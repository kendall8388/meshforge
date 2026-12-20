"""
Provider layer: talks to fal.ai's queue API to run 3D generation models.

Model kinds:
  image : image file in -> textured 3D model out  (image-to-3D)
  mesh  : GLB model in  -> transformed model out  (rigging, animation, retexture)

Mesh inputs are first uploaded to fal's CDN storage (free) because fal's
workers fetch inputs by URL and can't reach localhost.

fal queue API pattern:
  submit : POST https://queue.fal.run/<model-id>          (body = model input JSON)
  status : GET  <status_url returned by submit>
  result : GET  <response_url returned by submit>
Auth header: "Authorization: Key <FAL_KEY>"
"""

import base64
import json
import math
import os
import re
import shutil
import struct
import time
from contextlib import closing
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlparse

import httpx

FAL_KEY = os.environ.get("FAL_KEY", "").strip()
# Optional: fal's billing API only accepts Admin-scoped keys, so the wallet
# balance needs its own key. Read-only use here; never sent to generation.
FAL_ADMIN_KEY = os.environ.get("FAL_ADMIN_KEY", "").strip()
MOCK = os.environ.get("MESHFORGE_MOCK", "").strip() == "1" or not FAL_KEY

ASSETS_DIR = Path(__file__).parent / "assets"

QUEUE_BASE = "https://queue.fal.run"
REST_BASE = "https://rest.fal.ai"
PLATFORM_BASE = "https://api.fal.ai/v1"

# Full Meshy motion library (671 clips), scraped from
# https://docs.meshy.ai/en/api/animation-library into assets/animations.json:
# [{id, label, category, sub, gif}, ...]
try:
    ANIMATIONS_FULL = json.loads(
        (ASSETS_DIR / "animations.json").read_text(encoding="utf-8"))
except Exception:
    ANIMATIONS_FULL = []

# Curated picks shown first in the clip browser
ANIMATIONS = [
    {"id": 0,   "label": "Idle"},
    {"id": 1,   "label": "Walk"},
    {"id": 30,  "label": "Casual walk"},
    {"id": 14,  "label": "Run"},
    {"id": 16,  "label": "Sprint"},
    {"id": 466, "label": "Jump"},
    {"id": 452, "label": "Backflip"},
    {"id": 22,  "label": "Funny dance"},
    {"id": 591, "label": "Hip-hop dance"},
    {"id": 28,  "label": "Wave hello"},
    {"id": 4,   "label": "Attack"},
    {"id": 96,  "label": "Kung-fu punch"},
    {"id": 8,   "label": "Death"},
]

MODELS = {
    "trellis-2": {
        "label": "TRELLIS 2 (Microsoft)",
        "fal_id": "fal-ai/trellis-2",
        "kind": "image",
        "description": "Excellent geometry + baked textures. Fast and inexpensive.",
        "est_cost": "$0.25 / $0.30 / $0.35 at 512 / 1024 / 1536 resolution",
    },
    "rodin-fast": {
        "label": "Rodin v2.5 Fast (Hyper3D)",
        "fal_id": "fal-ai/hyper3d/rodin/v2.5/fast",
        "kind": "image",
        "description": "Cheapest option on the menu — great for quick drafts and iteration.",
        "est_cost": "$0.10 / generation",
    },
    "pixal3d": {
        "label": "Pixal3D",
        "fal_id": "fal-ai/pixal3d",
        "kind": "image",
        "description": "High-fidelity geometry and realistic textures from one image; optional clean remesh and vertex budget.",
        "est_cost": "$0.30 at 1024 · $0.42 at 1536 resolution",
    },
    "hunyuan-31-rapid": {
        "label": "Hunyuan 3D v3.1 Rapid (Tencent)",
        "fal_id": "fal-ai/hunyuan-3d/v3.1/rapid/image-to-3d",
        "kind": "image",
        "description": "Faster, cheaper Hunyuan 3.1 — good drafts with optional PBR.",
        "est_cost": "$0.225 base, +$0.15 with PBR",
    },
    "tripo-h31": {
        "label": "Tripo H3.1",
        "fal_id": "tripo3d/h3.1/image-to-3d",
        "kind": "image",
        "description": "Strong all-rounder with PBR by default; optional HD textures, detailed geometry and quad mesh.",
        "est_cost": "$0.30 / gen · +$0.10 HD textures · +$0.20 detailed geometry · +$0.05 quad",
    },
    "hunyuan-31-pro": {
        "label": "Hunyuan 3D v3.1 Pro (Tencent)",
        "fal_id": "fal-ai/hunyuan-3d/v3.1/pro/image-to-3d",
        "kind": "image",
        "description": "Premium quality, optional true PBR materials.",
        "est_cost": "$0.375 base, +$0.15 with PBR",
    },
    "hunyuan3d-v3": {
        "label": "Hunyuan3D v3 (Tencent)",
        "fal_id": "fal-ai/hunyuan3d-v3/image-to-3d",
        "kind": "image",
        "description": "Previous-generation Hunyuan, same price as v3.1 Pro. Optional PBR.",
        "est_cost": "$0.375 base, +$0.15 with PBR",
    },
    "rodin-v25": {
        "label": "Rodin v2.5 (Hyper3D)",
        "fal_id": "fal-ai/hyper3d/rodin/v2.5",
        "kind": "image",
        "description": "Full-quality Rodin (High tier, ~500K tris) — detailed, production-ready meshes.",
        "est_cost": "$0.40 / generation",
    },
    "meshy-6": {
        "label": "Meshy 6",
        "fal_id": "fal-ai/meshy/v6/image-to-3d",
        "kind": "image",
        "description": "The same engine Meshy.ai runs — production-ready assets, optional PBR.",
        "est_cost": "$0.80 / generation",
    },
    "tripo-p2": {
        "label": "Tripo P2",
        "fal_id": "tripo3d/p2/image-to-3d",
        "kind": "image",
        "description": "Tripo's flagship — PBR by default, texture quality up to extreme, free quad mesh.",
        "est_cost": "$1.10 / gen · $1.20 detailed · $1.30 extreme textures",
    },
    "meshy-71": {
        "label": "Meshy 7.1",
        "fal_id": "meshy/v7.1/image-to-3d",
        "kind": "image",
        "description": "Detailed assets, optional PBR and quad topology.",
        "est_cost": "$1.20 / generation (textured)",
    },
    # ---- 3D-to-3D (run on an existing library model) ----
    "meshy-rig": {
        "label": "Meshy Rigging",
        "fal_id": "fal-ai/meshy/rigging",
        "kind": "mesh",
        "description": "Auto-rig a humanoid model: skeleton + skin weights. Outputs GLB + FBX.",
        "est_cost": "$0.20 / rig",
        "timeout": 1800,
    },
    "meshy-rig-anim": {
        "label": "Meshy Rig + Animate",
        "fal_id": "fal-ai/meshy/rigging/multi-animation",
        "kind": "mesh",
        "description": "Auto-rig, then apply clips from Meshy's motion library.",
        "est_cost": "$0.20 + $0.12 per clip",
        "timeout": 1800,
    },
    "meshy-remesh": {
        "label": "Meshy Remesh",
        "fal_id": "fal-ai/meshy/v5/remesh",
        "kind": "mesh",
        "description": "Retopologize (quad) or decimate (triangle) to a target polycount, preserving shape and textures.",
        "est_cost": "$0.20 / run",
        "timeout": 1800,
    },
    "meshy-retexture": {
        "label": "Meshy Retexture",
        "fal_id": "fal-ai/meshy/v5/retexture",
        "kind": "mesh",
        "description": "Repaint an existing model's textures from a text prompt. Optional PBR.",
        "est_cost": "$0.30 / run",
        "timeout": 1800,
    },
}

# Approximate USD per run, used for the Generate-button estimate and the
# library spend tally. "base" is always charged; any other key is added when
# that option is truthy, or — for a dict — looked up by the option's value;
# "per_clip" multiplies the requested animation clips.
# These mirror the est_cost strings above (list prices from fal.ai model
# pages, checked 2026-09) — estimates, not fal's invoice.
PRICES = {
    "trellis-2":        {"base": 0.30, "resolution": {"512": -0.05, "1536": 0.05}},
    "rodin-fast":       {"base": 0.10},
    "pixal3d":          {"base": 0.30, "resolution": {"1536": 0.12}},
    "hunyuan-31-rapid": {"base": 0.225, "pbr": 0.15},
    "tripo-h31":        {"base": 0.30, "hd_texture": 0.10, "detailed_geometry": 0.20, "quad": 0.05},
    "hunyuan-31-pro":   {"base": 0.375, "pbr": 0.15, "multiview": 0.15},
    "hunyuan3d-v3":     {"base": 0.375, "pbr": 0.15, "multiview": 0.15},
    "rodin-v25":        {"base": 0.40},
    "meshy-6":          {"base": 0.80},
    "tripo-p2":         {"base": 1.10, "texture_quality": {"detailed": 0.10, "extreme": 0.20}},
    "meshy-71":         {"base": 1.20},
    "meshy-rig":        {"base": 0.20},
    "meshy-rig-anim":   {"base": 0.20, "per_clip": 0.12},
    "meshy-remesh":     {"base": 0.20},
    "meshy-retexture":  {"base": 0.30},
}


# Extra reference photos (besides the main front image) a model can use.
# "fal_id" switches to the model's multi-image endpoint when views are given;
# "positional" models read [front, left, back, right] by position, so a
# missing view ends the list (e.g. no left → back and right are dropped).
VIEW_ORDER = ["left", "back", "right"]
VIEW_SUPPORT = {
    "meshy-71":       {"fal_id": "meshy/v7.1/multi-image-to-3d"},
    "tripo-h31":      {"fal_id": "tripo3d/h3.1/multiview-to-3d", "positional": True},
    "rodin-fast":     {},
    "rodin-v25":      {},
    "hunyuan-31-pro": {},
    "hunyuan3d-v3":   {},
}


CATALOG = json.loads((Path(__file__).parent / "static/js/web/catalog.json").read_text(encoding="utf-8"))
for _key, _model in CATALOG.items():
    MODELS[_key] = _model
    PRICES[_key] = _model["price"]
    if "views" in _model:
        VIEW_SUPPORT[_key] = _model["views"]


def endpoint(key, options, has_views):
    model = MODELS[key]
    if options.get("prompt"):
        prompt = options["prompt"]
        if not model.get("text_id") or not isinstance(prompt, str) or not prompt.strip() or len(prompt) > model["prompt_limit"]:
            raise ValueError("Unsupported or invalid 3D prompt")
        return model["text_id"]
    if has_views and VIEW_SUPPORT.get(key, {}).get("fal_id"):
        return VIEW_SUPPORT[key]["fal_id"]
    return model["fal_id"]


def _catalog_input(key, source, o, views, extra):
    image = {"prompt": o["prompt"]} if o.get("prompt") else {"image_url": source}
    multi = {"image_urls": [source, *extra]} if extra else image
    textured = o.get("finish") != "bare"
    if key == "hyper-rig":
        p = dict(model_url=source, geometry_file_format="glb", bone_template=o.get("template") or "auto",
                 skinning_method=o.get("skinning") or "shell")
        if p["bone_template"] == "custom":
            if not (o.get("anatomy") or "").strip():
                raise ValueError("Describe the custom skeleton")
            p["skeleton_description"] = o["anatomy"].strip()
        return p
    if key == "meshy-n1":
        if not views.get("style"):
            raise ValueError("Add a reference image")
        return dict(model_url=source, image_style_url=views["style"], enable_original_uv=o.get("original_uv") is not False)
    if key == "hyper-low":
        p = image if o.get("prompt") else {"image_urls": [source, *extra]}
        p.update(geometry_file_format="glb", face_count=o.get("faces") or 4000,
                 mesh_mode="Raw" if o.get("topology") == "triangle" else "Quad", material=o.get("material") or "Shaded")
        if o.get("template"):
            p.update(rigging=True, rigging_bone_template=o["template"])
        return p
    if key == "tripo-h35":
        p = dict(multi, texture=textured, pbr=textured,
                 geometry_quality="detailed" if o.get("detailed_geometry") else "standard")
        if textured:
            p["texture_quality"] = o.get("finish") or "standard"
        if o.get("faces"):
            p["face_limit"] = o["faces"]
        if o.get("seed"):
            p["model_seed"] = int(o["seed"])
        return p
    if key == "hunyuan-36":
        p = dict(image, generate_type="Normal" if textured else "Geometry",
                 face_count=o.get("faces") or 30000, face_strict_mode=bool(o.get("strict")))
        if extra:
            p["view_images"] = [{"view": v, "image_url": views[v]} for v in VIEW_ORDER if views.get(v)]
        if textured:
            p.update(enable_pbr=bool(o.get("pbr")), texture_resolution=o.get("finish") or "4k")
        return p
    # Meshy T2.5, T3 Preview and 7.5
    p = dict(multi, pose_mode=o.get("pose") or "", enable_pbr=textured and bool(o.get("pbr")))
    if o.get("prompt") and key != "meshy-t3":
        p["mode"] = "full" if textured else "preview"
    else:
        p["should_texture"] = textured
    if key == "meshy-75":
        p["should_remesh"] = bool(o.get("remesh") or o.get("rig"))
        if o.get("ultra"):
            p["geometry_resolution"] = "2k"
        if o.get("low_poly"):
            p["add_low_poly"] = True
    if key != "meshy-t25":
        if textured:
            p["texture_resolution"] = o.get("finish") or "2k"
        if key == "meshy-t3" or p.get("should_remesh"):
            p["topology"] = o.get("topology") or ("quad" if key == "meshy-t3" else "triangle")
    if o.get("faces") and p.get("should_remesh", True):
        p["target_polycount"] = o["faces"]
    if o.get("rig"):
        p["enable_rigging"] = True
        if o.get("skeleton"):
            p["skeleton_template"] = o["skeleton"]
        if o.get("animate"):
            p.update(enable_animation=True, animation_action_id=o.get("clip", 1))
    return p


def usable_views(model_key: str, views: dict | None) -> list[str]:
    """Names of the given views this model will actually receive, in order."""
    if not views or model_key not in VIEW_SUPPORT:
        return []
    names = []
    for v in VIEW_ORDER:
        if views.get(v):
            names.append(v)
        elif VIEW_SUPPORT[model_key].get("positional"):
            break
    return names


def estimate_cost(model_key: str, options: dict) -> float:
    p = PRICES.get(model_key)
    if not p:
        return 0.0
    total = p["base"]
    for k, v in p.items():
        if k == "multi_rate":
            if options.get("multiview") or options.get("prompt"):
                total += v["bare" if options.get("finish") == "bare" else "textured"]
        elif k == "per_clip":
            total += v * len(options.get("animation_action_ids") or [])
        elif isinstance(v, dict):
            total += v.get(str(options.get(k)), 0)
        elif k != "base" and options.get(k):
            total += v
    return round(total, 3)


def get_balance() -> dict:
    """Current fal credit balance via the Platform API (needs an Admin key).
    Returns {"available": True, "balance", "currency"} or
    {"available": False, "reason": "no_key" | "needs_admin_key" | "error", "detail"}."""
    key = FAL_ADMIN_KEY or FAL_KEY
    if not key:
        return {"available": False, "reason": "no_key"}
    try:
        r = httpx.get(f"{PLATFORM_BASE}/account/billing", params={"expand": "credits"},
                      headers={"Authorization": f"Key {key}"}, timeout=10)
    except httpx.HTTPError as e:
        return {"available": False, "reason": "error", "detail": str(e)[:200]}
    if r.status_code in (401, 403):
        return {"available": False, "reason": "needs_admin_key",
                "has_admin_key": bool(FAL_ADMIN_KEY)}
    if not r.is_success:
        return {"available": False, "reason": "error", "detail": f"HTTP {r.status_code}"}
    credits = r.json().get("credits") or {}
    if "current_balance" not in credits:
        return {"available": False, "reason": "error", "detail": "No credits in response"}
    return {"available": True, "balance": credits["current_balance"],
            "currency": credits.get("currency", "USD")}


# ---- text → concept image (the input for image-to-3D) ----
CONCEPT_MODELS = {
    "flux2-flash": {
        "label": "FLUX.2 [flash]", "fal_id": "fal-ai/flux-2/flash",
        "note": "fast drafts", "price": 0.0053,  # $0.005/MP × 1024² ≈ 1.05 MP
    },
    "nano-banana": {
        "label": "Nano Banana (Gemini)", "fal_id": "fal-ai/nano-banana",
        "note": "best prompt following", "price": 0.039,
    },
}
# Appended when "optimize for 3D" is on: image-to-3D models want one isolated,
# fully visible object on a plain background.
CONCEPT_SUFFIX = (". Single object, centered, entire object in frame, three-quarter front view, "
                  "plain white background, soft even studio lighting, no text, 3D model reference")


def _placeholder_png(path: Path, seed: int):
    """Mock-mode stand-in: a small gradient PNG with a coloured disc."""
    import zlib
    w = h = 256
    hue = [(230, 90, 90), (90, 170, 230), (120, 200, 120), (220, 180, 80)][seed % 4]
    rows = bytearray()
    for y in range(h):
        rows.append(0)
        for x in range(w):
            inside = (x - 128) ** 2 + (y - 128) ** 2 < 70 ** 2
            rows += bytes(hue if inside else (245, 245, 248))
    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(bytes(rows), 9)) + chunk(b"IEND", b"")
    path.write_bytes(png)


def generate_concepts(model_key: str, prompt: str, count: int, out_dir: str, optimize: bool = True) -> list[str]:
    """Text → 1–4 images via a fal text-to-image model (synchronous endpoint).
    Returns the saved file paths."""
    m = CONCEPT_MODELS[model_key]
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    stem = f"concept-{int(time.time() * 1000)}"
    if MOCK:
        time.sleep(1)
        paths = [out / f"{stem}-{i}.png" for i in range(count)]
        for i, p in enumerate(paths):
            _placeholder_png(p, i)
        return [str(p) for p in paths]
    full = prompt.strip() + (CONCEPT_SUFFIX if optimize else "")
    payload = {"prompt": full, "num_images": count, "output_format": "png"}
    if model_key == "flux2-flash":
        payload["image_size"] = "square_hd"
    else:
        payload["aspect_ratio"] = "1:1"
    with httpx.Client(headers={"Authorization": f"Key {FAL_KEY}"}, timeout=180) as client:
        r = client.post(f"https://fal.run/{m['fal_id']}", json=payload)
        _raise_for(r, "Image generation")
        images = r.json().get("images") or []
        if not images:
            raise RuntimeError("The image model returned no images")
        paths = []
        for i, im in enumerate(images[:count]):
            ext = _url_ext(im["url"]) or ".png"
            paths.append(_download(client, im["url"], out / f"{stem}-{i}{ext}"))
        return paths


@dataclass
class GenerationResult:
    glb_path: str | None
    thumbnail_path: str | None = None
    extra_files: dict = field(default_factory=dict)
    raw_response: dict = field(default_factory=dict)


def _image_to_data_uri(image_path: str) -> str:
    p = Path(image_path)
    ext = p.suffix.lower().lstrip(".")
    mime = {
        "jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png",
        "webp": "image/webp", "gif": "image/gif", "avif": "image/avif",
    }.get(ext, "image/png")
    b64 = base64.b64encode(p.read_bytes()).decode()
    return f"data:{mime};base64,{b64}"


def bake_yaw_rotation(glb_path: str, degrees: float):
    """Rotate a GLB around Y in place by wrapping its scene roots in a rotated
    parent node. Used to make a character face +Z before rigging (Meshy's
    pose estimation requires front = +Z)."""
    p = Path(glb_path)
    data = p.read_bytes()
    magic, version, _ = struct.unpack_from("<III", data, 0)
    if magic != 0x46546C67:
        raise ValueError("Not a GLB file")
    jlen, jtype = struct.unpack_from("<II", data, 12)
    if jtype != 0x4E4F534A:
        raise ValueError("GLB missing JSON chunk")
    gltf = json.loads(data[20:20 + jlen])
    rest = data[20 + jlen:]  # binary chunk(s), byte-for-byte

    scene = gltf["scenes"][gltf.get("scene", 0)]
    roots = scene.get("nodes", [])
    if not roots:
        return
    half = math.radians(degrees) / 2
    gltf.setdefault("nodes", []).append({
        "name": "meshforge_facing_fix",
        "children": roots,
        "rotation": [0.0, round(math.sin(half), 9), 0.0, round(math.cos(half), 9)],
    })
    scene["nodes"] = [len(gltf["nodes"]) - 1]

    payload = json.dumps(gltf, separators=(",", ":")).encode()
    payload += b" " * (-len(payload) % 4)
    out = struct.pack("<III", 0x46546C67, version, 12 + 8 + len(payload) + len(rest))
    out += struct.pack("<II", len(payload), 0x4E4F534A) + payload + rest
    p.write_bytes(out)


UPLOAD_TYPES = {
    ".glb": "model/gltf-binary", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif",
}


def _upload_to_fal(client: httpx.Client, path: str) -> str:
    """Upload a local file to fal's CDN storage (free); returns a public URL."""
    p = Path(path)
    ctype = UPLOAD_TYPES.get(p.suffix.lower(), "application/octet-stream")
    r = client.post(
        f"{REST_BASE}/storage/upload/initiate",
        params={"storage_type": "fal-cdn-v3"},
        json={"content_type": ctype, "file_name": p.name},
    )
    _raise_for(r, "Upload to fal storage")
    info = r.json()
    request = client.build_request("PUT",
        info["upload_url"],
        content=p.read_bytes(),
        headers={"Content-Type": ctype},
        timeout=300,
    )
    # This is a signed storage URL, not the API endpoint used above.
    request.headers.pop("authorization", None)
    request.headers.pop("cookie", None)
    up = client.send(request)
    _raise_for(up, "Upload to fal storage")
    return info["file_url"]


def _build_input(model_key: str, source_url: str, options: dict, view_urls: dict | None = None) -> dict:
    """source_url: image data URI / URL for kind=image, fal storage URL for kind=mesh.
    view_urls: {"left"|"back"|"right": url} extra reference photos (already
    filtered by usable_views)."""
    view_urls = view_urls or {}
    extra = [view_urls[v] for v in VIEW_ORDER if v in view_urls]
    if model_key in CATALOG:
        return _catalog_input(model_key, source_url, options, view_urls, extra)
    if model_key == "trellis-2":
        payload = {"image_url": source_url}
        if options.get("resolution") in ("512", "1024", "1536"):
            payload["resolution"] = int(options["resolution"])
        if options.get("texture_size") in ("1024", "2048", "4096"):
            payload["texture_size"] = int(options["texture_size"])
        if options.get("seed"):
            payload["seed"] = int(options["seed"])
        return payload
    if model_key == "pixal3d":
        payload = {"image_url": source_url}
        if options.get("resolution") in ("1024", "1536"):
            payload["resolution"] = int(options["resolution"])
        if options.get("texture_size") in ("1024", "2048", "4096"):
            payload["texture_size"] = int(options["texture_size"])
        if str(options.get("decimation_target", "")).isdigit():
            payload["decimation_target"] = max(5000, min(1586021, int(options["decimation_target"])))
        if "remesh" in options:
            payload["remesh"] = bool(options["remesh"])
        if options.get("seed"):
            payload["seed"] = int(options["seed"])
        return payload
    if model_key in ("rodin-fast", "rodin-v25"):
        # full v2.5 defaults to material "All" (PBR + Shaded variants); pin it
        # to one so the result has a single main mesh, as with Fast
        payload = {"image_urls": [source_url, *extra],
                   "material": "PBR" if options.get("pbr") else "Shaded"}
        if options.get("hd_texture"):
            payload["hd_texture"] = True
        if options.get("seed"):
            payload["seed"] = int(options["seed"])
        return payload
    if model_key == "tripo-h31":
        # multiview endpoint takes [front, left, back, right] positionally
        payload = {"image_urls": [source_url, *extra]} if extra else {"image_url": source_url}
        if options.get("hd_texture"):
            payload["texture_quality"] = "detailed"
        if options.get("detailed_geometry"):
            payload["geometry_quality"] = "detailed"
        if options.get("quad"):
            payload["quad"] = True
        if options.get("seed"):
            payload["model_seed"] = int(options["seed"])
        return payload
    if model_key == "tripo-p2":
        payload = {"image_url": source_url}
        if options.get("texture_quality") in ("standard", "detailed", "extreme"):
            payload["texture_quality"] = options["texture_quality"]
        if options.get("quad"):
            payload["quad"] = True
        if options.get("seed"):
            payload["model_seed"] = int(options["seed"])
        return payload
    if model_key in ("hunyuan3d-v3", "hunyuan-31-pro", "hunyuan-31-rapid"):
        payload = {"input_image_url": source_url}
        if model_key != "hunyuan-31-rapid":
            for v, url in view_urls.items():
                payload[f"{v}_image_url"] = url
        if options.get("pbr"):
            payload["enable_pbr"] = True
        if options.get("seed") and model_key != "hunyuan-31-rapid":  # Rapid has no seed
            payload["seed"] = int(options["seed"])
        return payload
    if model_key in ("meshy-6", "meshy-71"):
        payload = {"image_url": source_url, "should_texture": True}
        if extra and model_key == "meshy-71":  # multi-image endpoint: 1–4 photos
            payload = {"image_urls": [source_url, *extra], "should_texture": True}
        if options.get("pbr"):
            payload["enable_pbr"] = True
        if options.get("topology") in ("quad", "triangle"):
            payload["topology"] = options["topology"]
        return payload
    if model_key == "meshy-rig":
        return {
            "model_url": source_url,
            "height_meters": float(options.get("height_meters") or 1.7),
        }
    if model_key == "meshy-rig-anim":
        ids = [int(i) for i in options.get("animation_action_ids", [])]
        if not ids:
            raise ValueError("Pick at least one animation clip")
        return {
            "model_url": source_url,
            "animation_action_ids": ids,
            "height_meters": float(options.get("height_meters") or 1.7),
        }
    if model_key == "meshy-remesh":
        payload = {"model_url": source_url, "target_formats": ["glb"]}
        if options.get("topology") in ("quad", "triangle"):
            payload["topology"] = options["topology"]
        if options.get("target_polycount"):
            payload["target_polycount"] = int(options["target_polycount"])
        return payload
    if model_key == "meshy-retexture":
        prompt = (options.get("text_style_prompt") or "").strip()
        if not prompt:
            raise ValueError("Retexture needs a text style prompt")
        return {
            "model_url": source_url,
            "text_style_prompt": prompt,
            "enable_pbr": bool(options.get("pbr")),
        }
    raise ValueError(f"Unknown model: {model_key}")


def _raise_for(resp: httpx.Response, what: str):
    """raise_for_status, but with fal's error detail in the message so the
    user sees e.g. 'invalid key' / 'no object found' instead of a bare 4xx."""
    if resp.is_success:
        return
    try:
        body = resp.json()
        detail = body.get("detail", body) if isinstance(body, dict) else body
        if isinstance(detail, list):  # pydantic-style [{msg: ...}, ...]
            detail = "; ".join(str(d.get("msg", d)) if isinstance(d, dict) else str(d)
                               for d in detail)
    except ValueError:
        detail = resp.text[:300]
    raise RuntimeError(f"{what} failed ({resp.status_code}): {detail}")


def _download(client: httpx.Client, url: str, dest: Path) -> str:
    # The API client carries the owner's provider key. Result files are public
    # or signed CDN URLs and must not receive API authorization or cookies.
    request = client.build_request("GET", url, timeout=300)
    request.headers.pop("authorization", None)
    request.headers.pop("cookie", None)
    with closing(client.send(request, stream=True, follow_redirects=True)) as r:
        r.raise_for_status()
        with open(dest, "wb") as f:
            for chunk in r.iter_bytes(chunk_size=1 << 16):
                f.write(chunk)
    return str(dest)


MODEL_EXTS = (".glb", ".fbx", ".obj", ".usdz", ".stl")
IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".webp")


def _walk_files(node, path="") -> list:
    """Collect every (dotted_key, url) pair anywhere in a fal response."""
    out = []
    if isinstance(node, dict):
        u = node.get("url")
        if isinstance(u, str):
            out.append((path or "file", u))
        for k, v in node.items():
            if k != "url":
                out.extend(_walk_files(v, f"{path}_{k}" if path else k))
    elif isinstance(node, list):
        for i, v in enumerate(node):
            out.extend(_walk_files(v, f"{path}_{i}" if path else str(i)))
    elif isinstance(node, str) and node.startswith("http"):
        out.append((path or "file", node))
    return out


def _url_ext(url: str) -> str:
    return Path(urlparse(url).path).suffix.lower()


def _score_glb(name: str) -> int:
    """Rank candidate main GLBs: requested animation > rigged > bonus
    animations > pbr > plain model. Meshy bundles free 'basic_animations'
    walk/run cycles with every rig — those must not outrank the clips the
    user actually asked (and paid) for."""
    n = name.lower()
    score = 0
    if "armature" in n:
        score -= 10
    if "low_poly" in n:
        score -= 5
    if "animation" in n:
        score += 4
    if "basic" in n:
        score -= 3
    if "rigged" in n:
        score += 3
    if "pbr" in n:
        score += 2
    if "model" in n or "mesh" in n:
        score += 1
    return score


def generate_motion(prompt: str, duration: float, dest: Path):
    """Generate an FBX clip. Only the motion description goes to fal."""
    endpoint_id = MODELS["hunyuan-motion"]["fal_id"]
    with httpx.Client(headers={"Authorization": f"Key {FAL_KEY}"}, timeout=300) as client:
        result = client.post(f"https://fal.run/{endpoint_id}",
                             json={"prompt": prompt, "duration": duration, "output_format": "fbx"})
        _raise_for(result, "Motion")
        url = (result.json().get("fbx_file") or {}).get("url")
        if not url:
            raise RuntimeError("Motion returned no FBX file")
        _download(client, url, dest)


def generate(model_key: str, input_path: str, options: dict, out_dir: str,
             progress_cb=None, on_submit=None, resume: dict | None = None,
             views: dict | None = None) -> GenerationResult:
    """Blocking call: submits to fal queue, polls until done, downloads files.

    views: {"left"|"back"|"right": local image path} extra reference photos.

    on_submit(info) is called with {status_url, response_url, submitted_at}
    as soon as fal accepts the job, so the caller can persist it. Passing that
    dict back as `resume` skips the (paid) submit and just picks up polling —
    used to recover jobs that were in flight when the server restarted."""
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)

    def report(msg):
        if progress_cb:
            progress_cb(msg)

    if MOCK:
        report("MOCK mode: pretending to generate (set FAL_KEY to go live)")
        for i in range(5):
            time.sleep(1.5)
            report(f"MOCK generating… step {i + 1}/5")
        glb = out / "model.glb"
        shutil.copy(ASSETS_DIR / "sample.glb", glb)
        return GenerationResult(glb_path=str(glb), raw_response={"mock": True})

    model = MODELS[model_key]
    headers = {"Authorization": f"Key {FAL_KEY}"}

    with httpx.Client(headers=headers, timeout=120) as client:
        if resume:
            status_url, response_url = resume["status_url"], resume["response_url"]
            started = resume.get("submitted_at") or time.time()
            report("Reconnecting to fal.ai job…")
        else:
            use_views = usable_views(model_key, views)
            view_urls = {}
            if model.get("kind") == "mesh":
                report("Uploading model to fal storage…")
                source_url = _upload_to_fal(client, input_path)
                if model_key == "meshy-n1":
                    view_urls["style"] = _upload_to_fal(client, views["style"])
            elif options.get("prompt"):
                source_url = None
            elif use_views:
                # several photos would make a huge inline request — upload them instead
                report(f"Uploading {len(use_views) + 1} photos to fal storage…")
                source_url = _upload_to_fal(client, input_path)
                view_urls = {v: _upload_to_fal(client, views[v]) for v in use_views}
            else:
                source_url = _image_to_data_uri(input_path)
            payload = _build_input(model_key, source_url, options, view_urls)
            fal_id = endpoint(model_key, options, use_views)

            report("Submitting job to fal.ai…")
            resp = client.post(f"{QUEUE_BASE}/{fal_id}", json=payload)
            _raise_for(resp, "Submit")
            sub = resp.json()
            status_url = sub.get("status_url")
            response_url = sub.get("response_url")
            if not status_url or not response_url:
                raise RuntimeError(f"Unexpected submit response: {sub}")
            started = time.time()
            if on_submit:
                on_submit({"status_url": status_url, "response_url": response_url,
                           "submitted_at": started})

        # Poll. The job is already paid for at this point, so a network blip
        # or a fal 5xx must not throw the result away — retry for ~2 minutes.
        max_wait = model.get("timeout", 900)
        errors = 0
        while True:
            time.sleep(3)
            elapsed = int(time.time() - started)
            try:
                s = client.get(status_url, params={"logs": "1"})
                if s.status_code >= 500:
                    raise httpx.HTTPStatusError("server error", request=s.request, response=s)
                _raise_for(s, "Status check")
                status = s.json()
                errors = 0
            except (httpx.TransportError, httpx.HTTPStatusError) as e:
                errors += 1
                if errors >= 40:
                    raise RuntimeError(f"Lost contact with fal.ai: {e}") from e
                report(f"Connection hiccup, retrying… ({elapsed}s)")
                continue
            state = status.get("status")
            if state == "COMPLETED":
                break
            if state in ("FAILED", "CANCELLED", "ERROR"):
                raise RuntimeError(f"Generation failed: {status.get('error') or state}")
            queue_pos = status.get("queue_position")
            if state == "IN_QUEUE" and queue_pos is not None:
                report(f"Queued at position {queue_pos} ({elapsed}s)")
            else:
                report(f"Generating on GPU… ({elapsed}s)")
            if elapsed > max_wait:
                raise RuntimeError(f"Timed out after {max_wait // 60} minutes")

        report("Downloading result…")
        for attempt in range(5):
            try:
                r = client.get(response_url)
                if r.status_code < 500:
                    break
            except httpx.TransportError:
                if attempt == 4:
                    raise
            time.sleep(3)
        # fal reports model errors (bad input, no object found…) here
        _raise_for(r, "Generation")
        result = r.json()

        files = _walk_files(result)
        glbs = [(n, u) for n, u in files if _url_ext(u) == ".glb"]
        if not glbs and model_key == "tripo-h35":
            fbx = next((url for _, url in files if _url_ext(url) == ".fbx"), None)
            if fbx:
                original = _download(client, fbx, out / "source.fbx")
                return GenerationResult(glb_path=None, extra_files={"source_fbx": original})
        if not glbs:
            raise RuntimeError(f"No GLB in response: {list(result.keys())}")
        main_name, main_url = max(glbs, key=lambda f: _score_glb(f[0]))
        if model_key == "hyper-rig":
            main_url = next((u for n, u in glbs if n == "model_mesh"), main_url)
        glb_path = _download(client, main_url, out / "model.glb")

        thumb_path = None
        for n, u in files:
            low = n.lower()
            if ("thumbnail" in low or "rendered_image" in low) and \
                    _url_ext(u) in (".png", ".jpg", ".jpeg", ".webp"):
                try:
                    thumb_path = _download(client, u, out / "thumbnail.png")
                except Exception:
                    pass
                break

        extra = {}
        for n, u in files:
            ext = _url_ext(u)
            low = n.lower()
            # PBR texture maps (Meshy et al. ship base_color/metallic/roughness/normal
            # as separate files) — kept so the viewer and FBX/OBJ users can apply them.
            is_tex = ext in IMAGE_EXTS and "texture" in low and "thumbnail" not in low
            if (ext not in MODEL_EXTS and not is_tex) or u == main_url:
                continue
            if is_tex:
                base = re.sub(r"^textures?(_urls)?_?\d*_?", "tex_", n, flags=re.I).strip("_")
                if not base.startswith("tex"):
                    base = "tex_" + base
            else:
                base = re.sub(r"_(glb|fbx|obj|usdz|stl)$", "", n, flags=re.I) or "file"
            base = re.sub(r"[^A-Za-z0-9_-]", "_", base)
            key, i = base, 1
            while key in extra or key == "glb":
                i += 1
                key = f"{base}_{i}"
            try:
                extra[key] = _download(client, u, out / f"{key}{ext}")
            except Exception:
                pass

        return GenerationResult(
            glb_path=glb_path,
            thumbnail_path=thumb_path,
            extra_files=extra,
            raw_response={k: v for k, v in result.items() if k != "timings"},
        )


# ---------- text models (the AI animator) ----------
LLM_ENDPOINT = "openrouter/router"
LLM_MODELS = {
    "anthropic/claude-opus-5.5": "Claude Opus 5.5 — best",
    "anthropic/claude-sonnet-5.5": "Claude Sonnet 5.5 — balanced",
    "google/gemini-3.8-flash": "Gemini 3.8 Flash — cheapest",
    "openai/gpt-6.1-sol": "GPT-6.1 Sol",
}


def ask_llm(model: str, system: str, prompt: str, max_tokens: int = 16000) -> dict:
    """One chat completion through fal's OpenRouter router (queue API). Returns {output, usage}."""
    if MOCK:
        raise RuntimeError("Set FAL_KEY to use the AI animator through fal.ai")
    if model not in LLM_MODELS:
        raise ValueError(f"Unknown model '{model}'")
    payload = {"model": model, "system_prompt": system[:200000], "prompt": prompt[:200000],
               "max_tokens": max(256, min(int(max_tokens), 64000)), "temperature": 0.7}
    with httpx.Client(headers={"Authorization": f"Key {FAL_KEY}"}, timeout=60) as client:
        r = client.post(f"{QUEUE_BASE}/{LLM_ENDPOINT}", json=payload)
        _raise_for(r, "AI request")
        sub = r.json()
        status_url, response_url = sub["status_url"], sub["response_url"]
        t0 = time.time()
        while True:
            time.sleep(1.5)
            st = client.get(status_url)
            _raise_for(st, "AI status")
            if st.json().get("status") == "COMPLETED":
                break
            if time.time() - t0 > 600:
                raise RuntimeError("The AI model took too long (10 min)")
        res = client.get(response_url)
        _raise_for(res, "AI result")
        body = res.json()
        if body.get("error"):
            raise RuntimeError(str(body["error"])[:500])
        return {"output": body.get("output", ""), "usage": body.get("usage")}
