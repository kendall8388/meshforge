"""Record locked runtime licenses and original assets; run in the app's venv."""
import hashlib
import importlib.metadata
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def canonical(path):
    data = path.read_bytes()
    return data.replace(b"\r\n", b"\n") if path.suffix in {".py", ".js", ".md", ".json", ".txt", ".lock"} else data


def digest(data):
    return hashlib.sha256(data).hexdigest()


def save(name, data):
    target = ROOT / "release" / name
    target.parent.mkdir(exist_ok=True)
    target.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8", newline="\n")


packages = []
for name, version in re.findall(r"^([A-Za-z0-9_.-]+)==([^\s\\]+)", (ROOT / "requirements.lock").read_text(), re.M):
    distribution = importlib.metadata.distribution(name)
    if distribution.version != version:
        raise RuntimeError(f"Install the lockfile before inventorying {name}: expected {version}, got {distribution.version}")
    notices = []
    for entry in distribution.files or []:
        relative = str(entry).replace("\\", "/")
        if ".dist-info/" not in relative:
            continue
        tail = relative.split(".dist-info/", 1)[1]
        if not (tail.startswith("licenses/") or tail.lower() in {"license", "license.txt", "license.md", "copying", "copying.txt"}):
            continue
        # Preserve notice content, normalizing only line endings for Git.
        target = ROOT / "third-party" / "python" / f"{name}-{version}" / tail
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(distribution.locate_file(entry).read_bytes().replace(b"\r\n", b"\n"))
        notices.append({"file": target.relative_to(ROOT).as_posix(), "sha256": digest(target.read_bytes())})
    metadata = distribution.metadata
    packages.append({"name": name, "version": version, "licenseExpression": metadata.get("License-Expression"), "licenseMetadata": metadata.get("License"), "notices": notices, "projectUrls": metadata.get_all("Project-URL") or [], "sourceDistributions": f"https://pypi.org/project/{name}/{version}/#files"})
save("dependency-licenses.json", {"checked": "2026-12-02", "python": "3.14", "scope": "All packages pinned in requirements.lock; auditing tools are not application dependencies.", "lockSha256": digest(canonical(ROOT / "requirements.lock")), "packages": packages})
assets = []
for path in sorted((ROOT / "assets").rglob("*")):
    if path.is_file():
        data = canonical(path)
        assets.append({"file": path.relative_to(ROOT).as_posix(), "bytes": len(data), "sha256": digest(data), "scope": "External catalog metadata/links; see ASSETS_LICENSE.md" if path.name == "animations.json" else "Owner-cleared original asset/documentation under MIT"})
save("asset-inventory.json", {"checked": "2026-12-02", "textNormalization": "LF for text; exact bytes for binary assets", "assets": assets})
print(f"Inventoried {len(packages)} locked runtime packages and {len(assets)} asset files.")
