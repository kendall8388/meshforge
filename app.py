"""
MeshForge — image-to-3D generation studio.

Run:  uvicorn app:app --port 8000
Then open http://localhost:8000

Set FAL_KEY in your environment (or a .env file next to this script) to
generate for real; without it the app runs in MOCK mode with a sample model.
"""

import json
import os
import re
import threading
import time
import uuid
from pathlib import Path

from typing import Optional
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware

BASE = Path(__file__).parent

# --- tiny .env loader (no dependency) --------------------------------------
env_file = BASE / ".env"
if env_file.exists():
    for line in env_file.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, _, v = line.partition("=")
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))

import providers  # noqa: E402  (import after .env so FAL_KEY is visible)

DATA = Path(os.environ.get("MESHFORGE_DATA_DIR") or BASE / "data").resolve()
JOBS_DIR = DATA / "jobs"
JOBS_DIR.mkdir(parents=True, exist_ok=True)
JOBS_FILE = DATA / "jobs.json"
CLIPS_DIR = DATA / "clips"
CLIPS_DIR.mkdir(parents=True, exist_ok=True)

_lock = threading.Lock()


def _load_jobs() -> dict:
    if JOBS_FILE.exists():
        try:
            # utf-8-sig tolerates a BOM from external editors
            return json.loads(JOBS_FILE.read_text(encoding="utf-8-sig"))
        except Exception:
            # Never clobber an index we couldn't read — set it aside so it
            # can be recovered instead of being overwritten on first save.
            backup = JOBS_FILE.with_name(f"jobs.corrupt-{int(time.time())}.json")
            try:
                JOBS_FILE.replace(backup)
                print(f"WARNING: jobs.json unreadable, moved to {backup.name}")
            except OSError:
                pass
            return {}
    return {}


def _save_jobs(jobs: dict):
    tmp = JOBS_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(jobs, indent=2), encoding="utf-8")
    tmp.replace(JOBS_FILE)


jobs: dict = _load_jobs()
# Jobs that were mid-flight when the server died: if fal had already accepted
# them (we saved its queue URLs), they're paid for and still running there —
# reconnect instead of throwing the result away. Otherwise they're failed.
_resume_ids = []
for j in jobs.values():
    if "est_cost_usd" not in j:  # backfill for the library spend tally
        j["est_cost_usd"] = providers.estimate_cost(j["model"], j.get("options") or {})
    if j["status"] in ("queued", "generating"):
        if j.get("fal") and not providers.MOCK:
            j["status"] = "generating"
            j["message"] = "Reconnecting after restart…"
            _resume_ids.append(j["id"])
        else:
            j["status"] = "failed"
            j["message"] = "Server restarted before the job reached fal.ai — retry to run it again"
_save_jobs(jobs)

app = FastAPI(title="MeshForge")
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1"], www_redirect=False)


@app.middleware("http")
async def revalidate_static(request, call_next):
    """The front end is plain ES modules served as-is: make the browser
    revalidate them (cheap 304s) so an update never runs against stale JS."""
    if request.url.path.startswith("/api/"):
        # A local server can spend the owner's provider credits. Reject browser
        # calls from unrelated pages, including simple cross-origin form posts.
        origin = request.headers.get("origin")
        expected_origin = f"{request.url.scheme}://{request.headers.get('host', '')}"
        if request.headers.get("sec-fetch-site") == "cross-site" or (origin is not None and origin != expected_origin):
            return JSONResponse({"detail": "Use MeshForge from its own local page"}, status_code=403)
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    if not request.url.path.startswith("/api/"):
        response.headers.setdefault("Cache-Control", "no-cache")
    return response


def _update(job_id: str, **fields):
    with _lock:
        if job_id not in jobs:  # deleted while its worker was still running
            return
        jobs[job_id].update(fields)
        _save_jobs(jobs)


def _worker(job_id: str, resume: bool = False):
    job = jobs[job_id]
    job_dir = JOBS_DIR / job_id
    try:
        if not resume:
            _update(job_id, status="generating", message="Starting…")
        result = providers.generate(
            job["model"],
            str(job_dir / job["input_image"]) if job["input_image"] else "",
            job.get("options", {}),
            str(job_dir),
            progress_cb=lambda m: _update(job_id, message=m),
            on_submit=lambda info: _update(job_id, fal=info),
            resume=job.get("fal") if resume else None,
            views={v: str(job_dir / f) for v, f in (job.get("views") or {}).items()},
        )
        files = {"glb": Path(result.glb_path).name} if result.glb_path else {}
        if result.thumbnail_path:
            files["thumbnail"] = Path(result.thumbnail_path).name
        for k, p in result.extra_files.items():
            files[k] = Path(p).name
        _update(job_id, status="done", message="Complete",
                files=files, finished_at=time.time())
    except Exception as e:
        _update(job_id, status="failed", message=str(e)[:500])


def _start(job_id: str, resume: bool = False):
    threading.Thread(target=_worker, args=(job_id, resume), daemon=True).start()


for _jid in _resume_ids:
    _start(_jid, resume=True)


@app.get("/api/config")
def config():
    return {
        "mock": providers.MOCK,
        "models": [
            {"key": k, **{f: v[f] for f in ("label", "description", "est_cost", "kind")},
             "price": providers.PRICES.get(k, {}), "prompt_limit": v.get("prompt_limit"),
             # extra reference photos: None = not supported
             "views": ({"positional": bool(providers.VIEW_SUPPORT[k].get("positional"))}
                       if k in providers.VIEW_SUPPORT else None)}
            for k, v in providers.MODELS.items()
        ],
        "animations": providers.ANIMATIONS,
        "animations_full": providers.ANIMATIONS_FULL,
        "llm_models": [{"id": k, "label": v} for k, v in providers.LLM_MODELS.items()],
    }


@app.post("/api/llm")
def llm(payload: dict):
    """The AI animator's text model, through fal.ai with the server's key."""
    try:
        return providers.ask_llm(str(payload.get("model", "")), str(payload.get("system", "")),
                                 str(payload.get("prompt", "")), int(payload.get("max_tokens") or 16000))
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:  # noqa: BLE001 — surface fal's message to the page
        raise HTTPException(502, str(e)[:500])


_balance_cache = {"at": 0.0, "data": None}


@app.get("/api/balance")
def balance(refresh: bool = False):
    """fal wallet balance, cached briefly so page polls don't hammer fal
    (its Platform API rate-limits hard)."""
    if refresh or time.time() - _balance_cache["at"] > 60 or _balance_cache["data"] is None:
        _balance_cache["data"] = providers.get_balance()
        _balance_cache["at"] = time.time()
    return {**_balance_cache["data"], "checked_at": _balance_cache["at"]}


IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif")
MAX_IMAGE_BYTES = 20 * 1024 * 1024
MAX_MODEL_BYTES = 200 * 1024 * 1024
MAX_THUMBNAIL_BYTES = 2 * 1024 * 1024


async def _read_upload(upload: UploadFile, limit: int, what: str) -> bytes:
    data = await upload.read(limit + 1)
    if len(data) > limit:
        raise HTTPException(400, f"{what} too large (max {limit // (1024 * 1024)} MB)")
    return data


async def _read_image(upload: UploadFile, what: str) -> tuple[bytes, str]:
    ext = Path(upload.filename or "upload.png").suffix.lower() or ".png"
    if ext not in IMAGE_EXTS:
        raise HTTPException(400, f"Unsupported {what} type '{ext}'")
    data = await _read_upload(upload, MAX_IMAGE_BYTES, what.capitalize())
    return data, ext


@app.post("/api/jobs")
async def create_job(
    image: UploadFile | None = File(None),
    prompt: str = Form(""),
    model: str = Form(...),
    options: str = Form("{}"),
    view_left: UploadFile | None = File(None),
    view_back: UploadFile | None = File(None),
    view_right: UploadFile | None = File(None),
):
    if model not in providers.MODELS:
        raise HTTPException(400, f"Unknown model '{model}'")
    if providers.MODELS[model].get("kind", "image") != "image":
        raise HTTPException(400, f"'{model}' works on an existing 3D model — run it from the library")
    prompt = prompt.strip()
    if prompt:
        limit = providers.MODELS[model].get("prompt_limit", 0)
        if len(prompt) > limit or image or view_left or view_back or view_right:
            raise HTTPException(400, "Choose a supported 3D prompt or photos")
    elif image:
        data, ext = await _read_image(image, "image")
    else:
        raise HTTPException(400, "Add a prompt or image")
    view_data = {}
    for name, up in (("left", view_left), ("back", view_back), ("right", view_right)):
        if up is not None and up.filename:
            view_data[name] = await _read_image(up, f"{name} view")

    job_id = uuid.uuid4().hex[:12]
    job_dir = JOBS_DIR / job_id
    job_dir.mkdir(parents=True)
    input_name = None if prompt else f"input{ext}"
    if input_name:
        (job_dir / input_name).write_bytes(data)
    # keep only the views this model will actually use
    views = {}
    for name in providers.usable_views(model, {k: True for k in view_data}):
        vdata, vext = view_data[name]
        (job_dir / f"view_{name}{vext}").write_bytes(vdata)
        views[name] = f"view_{name}{vext}"

    try:
        opts = json.loads(options)
    except json.JSONDecodeError:
        opts = {}
    if not isinstance(opts, dict):
        opts = {}
    opts.pop("prompt", None)
    if prompt:
        opts["prompt"] = prompt
    opts["multiview"] = bool(views)  # priced by some models; set from what was actually sent

    with _lock:
        jobs[job_id] = {
            "id": job_id,
            "status": "queued",
            "message": "Queued",
            "model": model,
            "model_label": providers.MODELS[model]["label"],
            "options": opts,
            "input_image": input_name,
            **({"views": views} if views else {}),
            "original_name": prompt[:70] if prompt else image.filename,
            "created_at": time.time(),
            "est_cost_usd": 0 if providers.MOCK else providers.estimate_cost(model, opts),
            "files": {},
        }
        _save_jobs(jobs)

    _start(job_id)
    return jobs[job_id]


# ---- concept images: text → image, used as the input for image-to-3D ----
CONCEPTS_DIR = DATA / "concepts"
CONCEPTS_FILE = DATA / "concepts.json"


def _load_concepts() -> list:
    try:
        return json.loads(CONCEPTS_FILE.read_text(encoding="utf-8-sig"))
    except Exception:
        return []


def _concepts_summary(items: list) -> dict:
    return {
        "items": [{**c, "url": f"/api/concepts/file/{c['file']}"} for c in reversed(items[-24:])],
        "total_cost": round(sum(c.get("cost", 0) for c in items), 3),
        "models": {k: {f: v[f] for f in ("label", "note", "price")} for k, v in providers.CONCEPT_MODELS.items()},
    }


@app.get("/api/concepts")
def list_concepts():
    return _concepts_summary(_load_concepts())


@app.post("/api/concepts")
def create_concepts(payload: dict):
    """Generate 1–4 concept images from a prompt (blocking; runs in FastAPI's
    threadpool). They're kept under data/concepts so picks survive a reload."""
    prompt = (payload.get("prompt") or "").strip()
    model = payload.get("model") or "flux2-flash"
    if not prompt:
        raise HTTPException(400, "Describe the object first")
    if model not in providers.CONCEPT_MODELS:
        raise HTTPException(400, f"Unknown image model '{model}'")
    count = max(1, min(4, int(payload.get("count") or 1)))
    try:
        paths = providers.generate_concepts(model, prompt[:1000], count, str(CONCEPTS_DIR),
                                            optimize=bool(payload.get("optimize", True)))
    except Exception as e:
        raise HTTPException(502, str(e)[:500])
    cost = 0 if providers.MOCK else providers.CONCEPT_MODELS[model]["price"]
    with _lock:
        items = _load_concepts()
        new = [{"file": Path(p).name, "prompt": prompt[:1000], "model": model,
                "created_at": time.time(), "cost": cost} for p in paths]
        items.extend(new)
        CONCEPTS_FILE.write_text(json.dumps(items, indent=1), encoding="utf-8")
    out = _concepts_summary(items)
    out["new"] = [f"/api/concepts/file/{c['file']}" for c in new]
    return out


@app.get("/api/concepts/file/{name}")
def concept_file(name: str):
    if not re.fullmatch(r"concept-\d+-\d\.(png|jpg|jpeg|webp)", name) or not (CONCEPTS_DIR / name).exists():
        raise HTTPException(404, "No such image")
    return FileResponse(CONCEPTS_DIR / name)


# ---- clip library: reusable animations (Meshy rigs share one skeleton, so a
# ---- clip saved from one rigged model replays on any other for free) ----

@app.get("/api/clips")
def list_clips():
    out = []
    for f in sorted(CLIPS_DIR.glob("*.json")):
        try:
            meta = json.loads(f.read_text(encoding="utf-8"))
            out.append({"id": f.stem, "name": meta.get("name", f.stem),
                        "duration": meta.get("duration"), "bones": meta.get("bones"),
                        "created_at": meta.get("created_at")})
        except Exception:
            continue
    return sorted(out, key=lambda c: -(c.get("created_at") or 0))


@app.post("/api/clips")
def save_clip(payload: dict):
    tracks = payload.get("tracks")
    if not isinstance(tracks, list) or not tracks:
        raise HTTPException(400, "Clip has no tracks")
    payload["name"] = (payload.get("name") or "Clip").strip()[:80]
    payload["created_at"] = time.time()
    cid = uuid.uuid4().hex[:12]
    (CLIPS_DIR / f"{cid}.json").write_text(json.dumps(payload), encoding="utf-8")
    return {"id": cid, "name": payload["name"]}


@app.get("/api/clips/{cid}")
def get_clip(cid: str):
    if not re.fullmatch(r"[0-9a-f]{12}", cid) or not (CLIPS_DIR / f"{cid}.json").exists():
        raise HTTPException(404, "No such clip")
    return json.loads((CLIPS_DIR / f"{cid}.json").read_text(encoding="utf-8"))


@app.delete("/api/clips/{cid}")
def delete_clip(cid: str):
    if not re.fullmatch(r"[0-9a-f]{12}", cid) or not (CLIPS_DIR / f"{cid}.json").exists():
        raise HTTPException(404, "No such clip")
    (CLIPS_DIR / f"{cid}.json").unlink()
    return {"ok": True}


@app.post("/api/jobs/{job_id}/motion")
def generate_motion(job_id: str, payload: dict):
    job = jobs.get(job_id)
    if not job or job["status"] != "done" or not job.get("files", {}).get("glb"):
        raise HTTPException(400, "Open a finished rigged model")
    if providers.MOCK:
        raise HTTPException(400, "Hunyuan Motion requires a fal key")
    prompt, duration = payload.get("prompt"), payload.get("duration")
    if (not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 800 or
            type(duration) not in (float, int) or not 0.5 <= duration <= 12):
        raise HTTPException(400, "Describe a motion and choose 0.5–12 seconds")
    key = "motion_" + uuid.uuid4().hex[:12]
    file = key + ".fbx"
    try:
        providers.generate_motion(prompt, duration, JOBS_DIR / job_id / file)
    except Exception as exc:
        raise HTTPException(502, str(exc)[:500]) from exc
    with _lock:
        if job_id not in jobs:
            raise HTTPException(404, "Model was removed")
        job["files"][key] = file
        job["est_cost_usd"] = round((job.get("est_cost_usd") or 0) + providers.PRICES["hunyuan-motion"]["base"], 3)
        _save_jobs(jobs)
    return {"file": file}


@app.post("/api/jobs/{job_id}/style")
async def style_job(job_id: str, style: UploadFile = File(...), original_uv: bool = Form(True)):
    data, ext = await _read_image(style, "reference")
    if not data or ext not in (".png", ".jpg", ".jpeg", ".webp"):
        raise HTTPException(400, "Choose PNG, JPEG or WebP reference artwork")
    return _derive(job_id, {"model": "meshy-n1", "options": {"original_uv": original_uv}}, (data, ext))


@app.post("/api/jobs/{job_id}/derive")
def derive_job(job_id: str, payload: dict):
    return _derive(job_id, payload)


def _derive(job_id: str, payload: dict, style=None):
    """Run a 3D-to-3D model (rig / animate / retexture) on a finished job's GLB."""
    if job_id not in jobs:
        raise HTTPException(404, "No such job")
    src = jobs[job_id]
    if src["status"] != "done" or not src.get("files", {}).get("glb"):
        raise HTTPException(400, "Source job has no finished model")
    model = payload.get("model")
    if model not in providers.MODELS or providers.MODELS[model].get("kind") != "mesh":
        raise HTTPException(400, f"Unknown 3D-to-3D model '{model}'")
    opts = payload.get("options") or {}
    if not isinstance(opts, dict):
        raise HTTPException(400, "Invalid options")
    opts.pop("prompt", None)
    if model == "meshy-n1" and not style:
        raise HTTPException(400, "Add reference artwork")

    new_id = uuid.uuid4().hex[:12]
    new_dir = JOBS_DIR / new_id
    new_dir.mkdir(parents=True)
    import shutil
    shutil.copy(JOBS_DIR / job_id / src["files"]["glb"], new_dir / "input.glb")

    if style:
        (new_dir / ("style" + style[1])).write_bytes(style[0])

    # Facing correction: bake the chosen yaw into the copy before upload
    # (Meshy rigging requires the character to face +Z).
    yaw = int(opts.pop("facing_yaw", 0) or 0) % 360
    if yaw:
        try:
            providers.bake_yaw_rotation(str(new_dir / "input.glb"), yaw)
        except Exception as e:
            shutil.rmtree(new_dir, ignore_errors=True)
            raise HTTPException(400, f"Could not apply facing rotation: {e}")

    with _lock:
        jobs[new_id] = {
            "id": new_id,
            "status": "queued",
            "message": "Queued",
            "model": model,
            "model_label": providers.MODELS[model]["label"],
            "options": opts,
            "input_image": "input.glb",
            **({"views": {"style": "style" + style[1]}} if style else {}),
            "source_job": job_id,
            "original_name": src.get("original_name"),
            **({"name": src["name"]} if src.get("name") else {}),  # keep a user rename
            "created_at": time.time(),
            "est_cost_usd": 0 if providers.MOCK else providers.estimate_cost(model, opts),
            "files": {},
        }
        _save_jobs(jobs)

    _start(new_id)
    return jobs[new_id]


@app.post("/api/jobs/{job_id}/retry")
def retry_job(job_id: str):
    """Re-run a failed job in place with its original input and options.
    This submits a new (billed) generation to fal."""
    if job_id not in jobs:
        raise HTTPException(404, "No such job")
    j = jobs[job_id]
    if j["status"] != "failed":
        raise HTTPException(400, "Only failed jobs can be retried")
    if not j.get("options", {}).get("prompt") and (not j.get("input_image") or not (JOBS_DIR / job_id / j["input_image"]).exists()):
        raise HTTPException(400, "The original input for this job is gone")
    with _lock:
        j.pop("fal", None)
        j.update(status="queued", message="Queued (retry)", files={}, created_at=time.time())
        _save_jobs(jobs)
    _start(job_id)
    return j


@app.post("/api/import")
async def import_model(model_file: UploadFile = File(...), name: Optional[str] = Form(None),
                       label: Optional[str] = Form(None), source_job: Optional[str] = Form(None)):
    """Add an existing .glb (e.g. a previously downloaded model) to the library.
    Also how MeshForge saves a model edited, rigged or animated in the browser: then `label`
    is set (and optionally a display `name` and the `source_job` it came from)."""
    fname = model_file.filename or "model.glb"
    if not fname.lower().endswith(".glb"):
        raise HTTPException(400, "Only .glb files can be imported")
    data = await _read_upload(model_file, MAX_MODEL_BYTES, "Model")
    _check_glb(data)

    job_id = uuid.uuid4().hex[:12]
    job_dir = JOBS_DIR / job_id
    job_dir.mkdir(parents=True)
    (job_dir / "model.glb").write_bytes(data)
    edited = label is not None
    display = re.sub(r"[\x00-\x1f]", "", name or "").strip()[:120]

    with _lock:
        jobs[job_id] = {
            "id": job_id,
            "status": "done",
            "message": "Saved" if edited else "Imported",
            "model": "edit" if edited else "import",
            "model_label": (label or "Edited in MeshForge")[:60] if edited else "Imported",
            "options": {},
            "input_image": None,
            "original_name": fname,
            "created_at": time.time(),
            "finished_at": time.time(),
            "est_cost_usd": 0,
            "files": {"glb": "model.glb"},
        }
        if display:
            jobs[job_id]["name"] = display
        if source_job and re.fullmatch(r"[0-9a-f]{12}", source_job):
            jobs[job_id]["source_job"] = source_job
        _save_jobs(jobs)
    return jobs[job_id]


def _check_glb(data: bytes):
    if len(data) > MAX_MODEL_BYTES:
        raise HTTPException(400, "File too large (max 200 MB)")
    if not data.startswith(b"glTF"):
        raise HTTPException(400, "Not a valid GLB file (bad magic bytes)")


@app.put("/api/jobs/{job_id}/model")
async def replace_model(job_id: str, model_file: UploadFile = File(...)):
    """Save over a model MeshForge saved before (never over a generated one: those cost money)."""
    if job_id not in jobs:
        raise HTTPException(404, "No such job")
    job = jobs[job_id]
    converting = job["model"] == "tripo-h35" and job["files"].get("source_fbx") and not job["files"].get("glb")
    if job.get("model") != "edit" and not converting:
        raise HTTPException(400, "Only models saved from MeshForge can be replaced; save a new one instead")
    data = await _read_upload(model_file, MAX_MODEL_BYTES, "Model")
    _check_glb(data)
    if converting:
        with _lock:
            if not job["files"].get("glb"):
                (JOBS_DIR / job_id / "converted.glb").write_bytes(data)
                job["files"]["glb"] = "converted.glb"
                _save_jobs(jobs)
        return dict(job)
    (JOBS_DIR / job_id / "model.glb").write_bytes(data)
    with _lock:
        j = jobs[job_id]
        j["finished_at"] = time.time()
        j["files"]["glb"] = "model.glb"
        _save_jobs(jobs)
        return dict(j)


@app.post("/api/jobs/{job_id}/thumbnail")
async def upload_thumbnail(job_id: str, thumbnail: UploadFile = File(...)):
    """Store a client-rendered preview snapshot for jobs that lack one."""
    if job_id not in jobs:
        raise HTTPException(404, "No such job")
    data = await _read_upload(thumbnail, MAX_THUMBNAIL_BYTES, "Thumbnail")
    (JOBS_DIR / job_id / "thumbnail.png").write_bytes(data)
    with _lock:
        jobs[job_id].setdefault("files", {})["thumbnail"] = "thumbnail.png"
        _save_jobs(jobs)
    return jobs[job_id]


@app.get("/api/jobs")
def list_jobs():
    # shallow copies: workers mutate the live dicts while FastAPI serializes
    with _lock:
        return [dict(j) for j in sorted(jobs.values(), key=lambda j: -j["created_at"])]


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str):
    if job_id not in jobs:
        raise HTTPException(404, "No such job")
    with _lock:
        return dict(jobs[job_id])


@app.patch("/api/jobs/{job_id}")
def rename_job(job_id: str, payload: dict):
    """Set a job's display name. An empty name reverts to the original file name."""
    name = payload.get("name")
    if not isinstance(name, str):
        raise HTTPException(400, "Name must be a string")
    name = re.sub(r"[\x00-\x1f]", "", name).strip()[:120]
    with _lock:
        if job_id not in jobs:
            raise HTTPException(404, "No such job")
        if name:
            jobs[job_id]["name"] = name
        else:
            jobs[job_id].pop("name", None)
        _save_jobs(jobs)
        return dict(jobs[job_id])


@app.delete("/api/jobs/{job_id}")
def delete_job(job_id: str):
    with _lock:
        if job_id not in jobs:
            raise HTTPException(404, "No such job")
        jobs.pop(job_id)
        _save_jobs(jobs)
    import shutil
    shutil.rmtree(JOBS_DIR / job_id, ignore_errors=True)
    return JSONResponse({"ok": True})


# HEAD too: the viewer's stats panel HEADs the GLB for its file size
@app.api_route("/api/jobs/{job_id}/file/{name}", methods=["GET", "HEAD"])
def job_file(job_id: str, name: str, dl: str | None = None):
    """Serve a job file. With ?dl=<name>, send it as a download under that
    friendly name (the real extension is always kept)."""
    if job_id not in jobs:
        raise HTTPException(404, "No such job")
    directory = (JOBS_DIR / job_id).resolve()
    path = (directory / name).resolve()
    if not path.is_relative_to(directory) or not path.is_file():
        raise HTTPException(404, "No such file")
    media = "model/gltf-binary" if path.suffix == ".glb" else None
    if dl is None:
        return FileResponse(path, media_type=media)
    stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", dl).strip(" .")[:150] or path.stem
    return FileResponse(path, media_type=media, filename=stem + path.suffix)


app.mount("/", StaticFiles(directory=BASE / "static", html=True), name="static")
