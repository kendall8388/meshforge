# Contributing

Create a fork and a branch, then open a pull request against `main`. Describe the
problem, the resulting behavior and your checks; include screenshots for visual
changes. The owner reviews changes to the official project. A pull request does
not publish changes to the official Studio or run a paid provider job.

Start with the [contribution hub](https://www.keyframe.it.com/contribute) or
[open MeshForge starter tasks](https://github.com/kendall8388/meshforge/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22good%20first%20issue%22).
Documentation, keyboard/accessibility reviews and small regression checks are
welcome. Each starter issue names its starting files and acceptance checks.
Leave a comment before starting to avoid overlapping work.

The maintainer reviews contributor changes and passing automated checks are
required for merges. Use an issue to agree on larger changes first. Merged work
is credited in GitHub's public history; tell us if you want a specific name used
in any additional release-note credit.

Use Python 3.14 in a virtual environment and install `requirements.lock` with
`pip install --require-hashes -r requirements.lock`. The app is served directly
from `static/`; there is no frontend build step. Node.js 24 runs the JavaScript
checks. Keep the standalone API and browser edition compatible when changing
shared front-end code.

Run the following using your virtual environment's Python:

```sh
python -m unittest discover -s tests -v
node tools/check-js.mjs
node tools/quadmesh/smoke-test.mjs
```

Run the app in mock mode for manual checks: `MESHFORGE_MOCK=1`, with blank provider
keys and a temporary `MESHFORGE_DATA_DIR`. Do not use real provider billing for
automated checks. Never contribute `.env`, generated libraries, uploads, API
keys, account data or private audit reports. Use GitHub's private vulnerability
reporting for security issues; see `SECURITY.md`.

Edit the C++ remesher under `tools/quadmesh/`; preserve its upstream terms and
notices. Do not replace the checked-in WASM until the new build passes checks.
The ordinary app does not recompile WASM at startup.

When changing dependencies, update `requirements.txt`, regenerate the hash lock
with `pip-compile --generate-hashes --no-emit-index-url --no-emit-trusted-host
--output-file=requirements.lock requirements.txt`, audit the locked packages and
refresh the license inventory. Use patched compatible versions and preserve
vendor modification notices.

By submitting a contribution, you confirm you can contribute it under the
applicable project license. Third-party code and artwork must retain their
own notices and redistribution permissions.
