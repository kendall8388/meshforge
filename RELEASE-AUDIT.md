# MeshForge MIT release audit — December 2, 2026

**Release decision:** publish MeshForge-authored code, documentation and
owner-cleared original assets under MIT; retain separate third-party terms.
This is a point-in-time release audit, not a legal opinion or a comprehensive
penetration test.

## Scope

- Baseline: `b84340eca6f0045fa21a7199a25d6afe46771f8f`. All **12** reachable
  commits across fetched refs were scanned with Gitleaks 8.30.1, whose official
  download checksum was verified during the Studio release audit.
- Included current local application changes and recovered build files in an
  isolated checkout. The owner's original working directory was not modified.
  Only application source, documentation, sample assets and build inputs were
  imported; `.env`, `data/`, local caches and generated/private libraries were
  excluded.
- Scanned the isolated source and final staged snapshot, with archive/decoding
  depth 2. Redacted raw reports remain outside the public checkout. No unresolved
  credential matches were found. Commit-author metadata remains in Git history.
- The owner confirmed ownership and authorized release of the original code
  and bundled artwork. Asset hashes and scope are in `release/asset-inventory.json`.
  External catalog links do not grant rights to provider media or model weights.
- GitHub account settings, old Actions logs, issue attachments, other repositories
  and third-party service accounts were not comprehensively security-audited.

## Release preparation and fixes

- Added MIT, asset scope, third-party notices, full discovered Python license
  files, source notices, contribution instructions and private security reporting.
- Added a portable virtual-environment launcher and setup instructions. The
  original detailed feature guide is preserved in `docs/FEATURES.md`, with
  historical-price and key-handling text corrected.
- Generated checksum-locked runtime dependencies. All **18** pinned packages
  were audited with pip-audit 2.10.1; zero known advisories were reported.
  A fresh environment installed only the lockfile and passed `pip check`.
- Added localhost host validation and browser-origin checks before API handlers,
  including simple form submissions that could otherwise spend local credits.
- Removed API authorization/cookies from signed uploads and CDN file downloads;
  provider API calls retain their required authentication.
- Bounded application upload reads and replaced filename-prefix containment with
  resolved path containment for downloaded job files.
- Added mocked backend/security checks and read-only GitHub CI; tests never use
  real provider keys, chargeable generations or the owner's private library.
- Preserved the original remesher recipe alongside a checksum-verified pinned
  adaptation. A full build in this standalone checkout reproduced the shipped
  **663,139-byte** WASM exactly:
  `9e90e3cfb5083ffc7aa7c20a3294240a8cf7490072499c7f0c086c6b496b654a`.

## Validation

| Check | Result |
| --- | --- |
| All fetched pre-release Git history | 12 commits; 0 credential matches |
| Isolated release source / staged snapshot | 0 unresolved credential matches |
| Runtime dependency advisory audit | 18 locked packages; 0 known advisories |
| Fresh hash-locked install and `pip check` | Passed |
| Backend/API/security suite | 15 passed, including in the clean runtime environment |
| Browser JavaScript syntax | 82 modules passed |
| Standalone browser smoke | Sample imported/opened in WebGL; agent API ready; no page errors |
| Full remesher source build | Byte-identical to original and shipped WASM |
| Ordinary/adaptive remesh and UV checks | Passed |

The shipped WASM was left unchanged. Build provenance and dependency/archive
hashes are in `release/remesher-source.json`, `tools/quadmesh/sources.lock`,
`release/dependency-licenses.json` and `release/license-sources.json`.

## Distribution boundaries

This server is designed for one user on localhost. Host/origin validation is
not Internet-service authentication, rate limiting, multi-user isolation or
billing control. Keep it bound to loopback unless those controls are added.

The audit does not establish that all dependencies are vulnerability-free or
that remesher output is deterministic across every host/compiler combination.
The current Starlette test client emits a deprecation notice for its HTTPX
compatibility adapter; the checked runtime and all tests pass with the pinned
versions. Refresh the lock, inventories and tests when updating dependencies.

MIT does not replace vendor terms or grant branding/endorsement rights. Provider
accounts, API keys, user projects and generated libraries remain private and
outside this source release. Hosting the official Studio is separate from
accepting changes to this standalone repository.
