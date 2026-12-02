# Contributing

Create a fork and a branch, then open a pull request against `main`. Describe the
problem, the resulting behavior and your checks; include screenshots for visual
changes. The owner reviews changes to the official project. A pull request does
not publish changes to the official Studio or run a paid provider job.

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
