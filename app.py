"""
MeshForge — image-to-3D generation studio.

Run:  uvicorn app:app --port 8000
Then open http://localhost:8000

Set FAL_KEY in your environment (or a .env file next to this script) to
generate for real; without it the app runs in MOCK mode with a sample model.
"""

import json
import re
import threading
import time
import uuid
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

BASE = Path(__file__).parent

# --- tiny .env loader (no dependency) --------------------------------------
env_file = BASE / ".env"
if env_file.exists():
    import os
    for line in env_file.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, _, v = line.partition("=")
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))

import providers  # noqa: E402  (import after .env so FAL_KEY is visible)

DATA = BASE / "data"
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


@app.middleware("http")
async def revalidate_static(request, call_next):
    """The front end is plain ES modules served as-is: make the browser
    revalidate them (cheap 304s) so an update never runs against stale JS."""
    response = await call_next(request)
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
            str(job_dir / job["input_image"]),
            job.get("options", {}),
            str(job_dir),
            progress_cb=lambda m: _update(job_id, message=m),
            on_submit=lambda info: _update(job_id, fal=info),
            resume=job.get("fal") if resume else None,
        )
        files = {"glb": Path(result.glb_path).name}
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
             "price": providers.PRICES.get(k, {})}
            for k, v in providers.MODELS.items()
        ],
        "animations": providers.ANIMATIONS,
        "animations_full": providers.ANIMATIONS_FULL,
    }


_balance_cache = {"at": 0.0, "data": None}


@app.get("/api/balance")
def balance(refresh: bool = False):
    """fal wallet balance, cached briefly so page polls don't hammer fal
    (its Platform API rate-limits hard)."""
    if refresh or time.time() - _balance_cache["at"] > 60 or _balance_cache["data"] is None:
        _balance_cache["data"] = providers.get_balance()
        _balance_cache["at"] = time.time()
    return {**_balance_cache["data"], "checked_at": _balance_cache["at"]}


@app.post("/api/jobs")
async def create_job(
    image: UploadFile = File(...),
    model: str = Form(...),
    options: str = Form("{}"),
):
    if model not in providers.MODELS:
        raise HTTPException(400, f"Unknown model '{model}'")
    if providers.MODELS[model].get("kind", "image") != "image":
        raise HTTPException(400, f"'{model}' works on an existing 3D model — run it from the library")
    ext = Path(image.filename or "upload.png").suffix.lower() or ".png"
    if ext not in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif"):
        raise HTTPException(400, f"Unsupported image type '{ext}'")
    data = await image.read()
    if len(data) > 20 * 1024 * 1024:
        raise HTTPException(400, "Image too large (max 20 MB)")

    job_id = uuid.uuid4().hex[:12]
    job_dir = JOBS_DIR / job_id
    job_dir.mkdir(parents=True)
    input_name = f"input{ext}"
    (job_dir / input_name).write_bytes(data)

    try:
        opts = json.loads(options)
    except json.JSONDecodeError:
        opts = {}
    if not isinstance(opts, dict):
        opts = {}

    with _lock:
        jobs[job_id] = {
            "id": job_id,
            "status": "queued",
            "message": "Queued",
            "model": model,
            "model_label": providers.MODELS[model]["label"],
            "options": opts,
            "input_image": input_name,
            "original_name": image.filename,
            "created_at": time.time(),
            "est_cost_usd": providers.estimate_cost(model, opts),
            "files": {},
        }
        _save_jobs(jobs)

    _start(job_id)
    return jobs[job_id]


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


@app.post("/api/jobs/{job_id}/derive")
def derive_job(job_id: str, payload: dict):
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

    new_id = uuid.uuid4().hex[:12]
    new_dir = JOBS_DIR / new_id
    new_dir.mkdir(parents=True)
    import shutil
    shutil.copy(JOBS_DIR / job_id / src["files"]["glb"], new_dir / "input.glb")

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
            "source_job": job_id,
            "original_name": src.get("original_name"),
            **({"name": src["name"]} if src.get("name") else {}),  # keep a user rename
            "created_at": time.time(),
            "est_cost_usd": providers.estimate_cost(model, opts),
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
    if not j.get("input_image") or not (JOBS_DIR / job_id / j["input_image"]).exists():
        raise HTTPException(400, "The original input for this job is gone")
    with _lock:
        j.pop("fal", None)
        j.update(status="queued", message="Queued (retry)", files={}, created_at=time.time())
        _save_jobs(jobs)
    _start(job_id)
    return j


@app.post("/api/import")
async def import_model(model_file: UploadFile = File(...)):
    """Add an existing .glb (e.g. a previously downloaded model) to the library."""
    name = model_file.filename or "model.glb"
    if not name.lower().endswith(".glb"):
        raise HTTPException(400, "Only .glb files can be imported")
    data = await model_file.read()
    if len(data) > 200 * 1024 * 1024:
        raise HTTPException(400, "File too large (max 200 MB)")
    if not data.startswith(b"glTF"):
        raise HTTPException(400, "Not a valid GLB file (bad magic bytes)")

    job_id = uuid.uuid4().hex[:12]
    job_dir = JOBS_DIR / job_id
    job_dir.mkdir(parents=True)
    (job_dir / "model.glb").write_bytes(data)

    with _lock:
        jobs[job_id] = {
            "id": job_id,
            "status": "done",
            "message": "Imported",
            "model": "import",
            "model_label": "Imported",
            "options": {},
            "input_image": None,
            "original_name": name,
            "created_at": time.time(),
            "finished_at": time.time(),
            "est_cost_usd": 0,
            "files": {"glb": "model.glb"},
        }
        _save_jobs(jobs)
    return jobs[job_id]


@app.post("/api/jobs/{job_id}/thumbnail")
async def upload_thumbnail(job_id: str, thumbnail: UploadFile = File(...)):
    """Store a client-rendered preview snapshot for jobs that lack one."""
    if job_id not in jobs:
        raise HTTPException(404, "No such job")
    data = await thumbnail.read()
    if len(data) > 2 * 1024 * 1024:
        raise HTTPException(400, "Thumbnail too large (max 2 MB)")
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
    path = (JOBS_DIR / job_id / name).resolve()
    if not str(path).startswith(str((JOBS_DIR / job_id).resolve())) or not path.exists():
        raise HTTPException(404, "No such file")
    media = "model/gltf-binary" if path.suffix == ".glb" else None
    if dl is None:
        return FileResponse(path, media_type=media)
    stem = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", dl).strip(" .")[:150] or path.stem
    return FileResponse(path, media_type=media, filename=stem + path.suffix)


app.mount("/", StaticFiles(directory=BASE / "static", html=True), name="static")
