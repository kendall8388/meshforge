# Covered source availability

The remesher's shipped notice identifies **Eigen 3.3.7**, compiled with
`EIGEN_MPL2_ONLY`. A copy of the corresponding upstream source distribution is
included at [sources/eigen-3.3.7.tar.gz](sources/eigen-3.3.7.tar.gz). Eigen's files
retain their original notices and licenses; applicable MPL text is also available
in [licenses/Eigen-3.3.7-MPL-2.0.txt](licenses/Eigen-3.3.7-MPL-2.0.txt).

Upstream source:
https://github.com/eigenteam/eigen-git-mirror/tree/3.3.7

Archive SHA-256:
`a8d87c8df67b0404e97bcef37faf3b140ba467bc060e2b883192165b319cea8d`

## Recovered composite-remesher inputs

The original C++ wrappers, Instant Meshes/xatlas patches, serial compatibility
shims and build script were recovered from the original MeshForge project's
nested `tools/quadmesh/` directory on December 2, 2026. They are now included in
[tools/quadmesh/](../tools/quadmesh/README.md). The original project's binary
matches the Studio's shipped binary by SHA-256. File hashes and validation are
recorded in [release/remesher-source.json](../release/remesher-source.json).

The adapted Studio build pins immutable upstream commits and checks their archive
hashes; `sources.lock` lists the download URLs. It uses the included Eigen archive
and Zig 0.16.0. The original recipe is retained separately without modification.
That recipe used moving branches and identified only Zig 0.16, so its exact
historical environment was not recorded. The pinned Studio recipe nevertheless
reproduced the **663,139-byte shipped WASM byte-for-byte** using Zig 0.16.0
x86_64-windows and Git Bash. Its SHA-256 is
`9e90e3cfb5083ffc7aa7c20a3294240a8cf7490072499c7f0c086c6b496b654a`.
Both shipped and rebuilt modules passed ordinary/adaptive remesh and UV smoke
checks. Other host/compiler combinations were not tested. The existing WASM is
not automatically replaced by the build script and was left unchanged.
