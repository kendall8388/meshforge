# MeshForge

An open-source, local 3D studio for images and prompts. You can generate models with your own fal.ai
account, then view, rig, animate, remesh and render sprite sheets in your browser.
Without a provider key, the server runs in free mock mode with a bundled sample.

[![MeshForge's bundled rigged orc walking in the real browser viewer](docs/media/meshforge-walk-preview.gif)](https://www.keyframe.it.com/meshforge)

[Try the browser edition](https://www.keyframe.it.com/meshforge) ·
[Keyframe.it Studio source](https://github.com/kendall8388/Keyframe-it) ·
[Feature guide](docs/FEATURES.md)

[Help build the tools](https://www.keyframe.it.com/contribute) ·
[Small first tasks](https://github.com/kendall8388/meshforge/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22good%20first%20issue%22)

## Run locally

Use Python **3.14**, the version checked for this release. Create a virtual
environment and install the checksum-locked runtime dependencies:

```sh
python -m venv .venv
```

Windows PowerShell:

```powershell
.\.venv\Scripts\python.exe -m pip install --require-hashes -r requirements.lock
.\.venv\Scripts\python.exe -m uvicorn app:app --host 127.0.0.1 --port 8000
```

macOS / Linux:

```sh
.venv/bin/python -m pip install --require-hashes -r requirements.lock
.venv/bin/python -m uvicorn app:app --host 127.0.0.1 --port 8000
```

Open http://127.0.0.1:8000. On Windows, `start-meshforge.bat` can start an already
configured virtual environment. The application does not need a JavaScript build.

To generate real models, copy `.env.example` to `.env` and add your own `FAL_KEY`.
Generation uses paid provider services; importing, editing and exporting your
own models does not require a provider key. An optional admin key is used only
to read your provider balance. Keys are kept on the local server and sent to
the relevant fal.ai API, never to the browser or to signed file/CDN endpoints.

This is a **local, single-user server**. It accepts localhost/127.0.0.1 hosts
and rejects cross-origin browser API requests. It does not implement accounts,
public-service authentication or per-user billing. Public hosting would require
those controls and an appropriate hosting configuration.

## What is included

- Python FastAPI server (`app.py`) and provider integration (`providers.py`).
- Browser viewer, local rigging/animation tools, model exports and sprite packs
  in `static/`; agent scripting is available as `window.meshforge`.
- Original sample models and artwork in `assets/`.
- Remesher C++ wrappers, patches, compatibility shims, build recipe and a
  byte-identical rebuild record in [tools/quadmesh](tools/quadmesh/README.md).
- An optional browser-storage edition under `static/js/web/`, used by the
  integrated Studio. The standalone server uses `static/js/main.js`.

Generated models, uploads, clips, job history and `.env` stay out of Git.
Runtime data defaults to `data/`; set `MESHFORGE_DATA_DIR` to choose another
directory. Run one server process for this file-backed local library.

The [feature guide](docs/FEATURES.md) preserves the original detailed workflow
notes. Its provider prices are historical estimates; check your provider before
starting a paid job. This repository does not include the hosted AI model weights
or grant rights to external animation packs/previews linked by the catalog.

## License and audit

MeshForge-authored code, documentation and owner-cleared original sample artwork
are **MIT licensed**. Third-party software retains its own terms, including the
composite remesher's BSD/MIT/Apache/MPL components.

See [LICENSE](LICENSE), [ASSETS_LICENSE.md](ASSETS_LICENSE.md),
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md),
[the source notice](third-party/SOURCE-NOTICE.md) and
[RELEASE-AUDIT.md](RELEASE-AUDIT.md). Private keys, local libraries, provider
accounts and user-generated projects are not part of the public release.

## Contribute

Fork this repository, make a branch and open a pull request. The maintainer
reviews proposed changes before merging them into the official project. You can
also maintain your own version under MIT; a fork does not become the official
MeshForge or imply endorsement.

```sh
python -m unittest discover -s tests -v
node tools/check-js.mjs
node tools/quadmesh/smoke-test.mjs
```

Use the virtual environment's Python for the first command. Tests use mock
providers and temporary data, with no paid generations. Node.js 24 is used for
the JavaScript checks. See [CONTRIBUTING.md](CONTRIBUTING.md) and
[SECURITY.md](SECURITY.md).
