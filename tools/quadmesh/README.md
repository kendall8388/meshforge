# MeshForge quad remesher source and build

These are the recovered original C++ wrappers, Instant Meshes/xatlas patches,
single-threaded compatibility shims and build recipe for MeshForge's free quad
remesher. They were found in the original MeshForge project's nested
`meshforge/tools/quadmesh/` directory on December 2, 2026. The original and released
WASM files have the same SHA-256:

`9e90e3cfb5083ffc7aa7c20a3294240a8cf7490072499c7f0c086c6b496b654a`

`build-original.sh` and `README-original.md` preserve the recovered files exactly.
Use **`build.sh`** for the pinned recipe. The original recipe installs directly
into `static/` and downloads moving `master` branches; the pinned recipe leaves
the shipped module untouched until you choose to install a checked build.

## Build

Install [Zig 0.16.0](https://ziglang.org/download/), Bash, curl, tar, patch and
sha256sum. Git Bash supplies the shell utilities on Windows. Node.js is needed
only for the smoke check. No Python server, AI account or provider key is needed.

From the standalone MeshForge repository root:

```sh
# Optional: verify/download sources and apply patches without a compiler.
bash tools/quadmesh/build.sh --prepare-only

# Set ZIG to the executable path if it is not on PATH. Default JOBS is 2.
ZIG=/path/to/zig JOBS=2 bash tools/quadmesh/build.sh

# Use the exact output path printed by the build.
node tools/quadmesh/smoke-test.mjs tools/quadmesh/.build/run.XXXXXX/quadmesh.wasm
```

For Git Bash on Windows, the compiler path can be
`ZIG=/c/path/to/zig.exe`. `ZIG` is an executable path, not a shell command.
The build downloads immutable upstream revisions from `sources.lock`, checks
every archive hash, uses the included Eigen 3.3.7 archive and applies both patches
without fuzz. The selected upstream commits predate the recovered patches.
Each invocation has a fresh directory under `.build/`; it does not replace the
shipped binary. All compiler subprocesses must succeed before linking.

The smoke check runs the real standalone MeshForge loader, ordinary and adaptive remeshing,
quad triangulation and UV unwrapping, then checks the resulting coordinates and
indices. It can also check the existing binary:

```sh
node tools/quadmesh/smoke-test.mjs
```

On December 2, 2026, the pinned recipe built a **663,139-byte WASM file identical
to the shipped binary**, using Zig 0.16.0 x86_64-windows and Git Bash. Both the
shipped and rebuilt modules passed the ordinary/adaptive remesh and UV smoke
checks. The SHA-256 above covers all three: original project, shipped standalone MeshForge and
fresh rebuild. The checked-in application binary was left unchanged.

After reviewing a new build and testing it in MeshForge, deliberately copy its
`quadmesh.wasm` to `static/vendor/quadmesh/quadmesh.wasm` and run the
normal standalone MeshForge build. Preserve and update the adjacent `LICENSES.txt`.

## What the patches do

- `im_wasm.cpp`: C ABI, single-threaded field optimization, adaptive edge sizing,
  hierarchy/extraction, progress and error callbacks.
- `instant-meshes.patch`: WASM/no-exception paths, serial BVH and per-vertex sizing
  throughout the solver and mesh extraction.
- `xa_wasm.cpp` / `xatlas.patch`: UV unwrapping that keeps the two triangle halves
  of each quad in one chart.
- `shim/`: small serial substitutes for the TBB and parallel-sort interfaces used
  by Instant Meshes; this is not a bundled copy of Intel TBB.

## Provenance and licenses

See [the recovery/build record](../../release/remesher-source.json),
[third-party notices](../../THIRD_PARTY_NOTICES.md) and
[the source notice](../../third-party/SOURCE-NOTICE.md). The original recipe did
not record exact upstream commit IDs or the historical Zig patch version. The
pinned standalone MeshForge recipe makes its selected inputs explicit and reproduced the
historical binary byte-for-byte in the checked Windows environment. This does
not establish deterministic output across every host platform or compiler version.

Keyframe-authored wrappers, shims and build changes use the root MIT license.
Patches to upstream code retain its applicable terms: Instant Meshes BSD,
xatlas MIT, pcg32 Apache-2.0, dset zlib, half MIT, Eigen MPL-2.0 with
`EIGEN_MPL2_ONLY`, and Zig/WASI component terms. Do not replace these licenses
with the root MIT text.
