# Third-party notices

The root MIT license covers MeshForge-authored application code, documentation
and owner-cleared original sample artwork. It does not replace vendor licenses.

## Browser libraries

| Component | Included files | Terms |
| --- | --- | --- |
| Three.js r160 | `static/vendor/three.module.js`, `static/vendor/jsm/` modules | MIT; `third-party/licenses/three-r160-MIT.txt` |
| fflate 0.6.9 | `static/vendor/jsm/libs/fflate.module.js` | MIT; `third-party/licenses/fflate-0.6.9-MIT.txt` |
| meshoptimizer 1.3 | `static/vendor/jsm/libs/meshopt_simplifier.module.js` and embedded WASM | MIT; `third-party/licenses/meshoptimizer-1.3-MIT.txt` |
| xatlas / xatlasjs 0.2.0 | `static/vendor/jsm/libs/xatlas*` | MIT; adjacent `xatlas.LICENSE.txt` and `third-party/licenses/xatlasjs-0.2.0-MIT.txt` |
| N8AO 2.0.1 | `static/vendor/jsm/libs/N8AO.module.js` | Upstream CC0 dedication; adjacent `N8AO.LICENSE.txt` and `third-party/licenses/N8AO-2.0.1-LICENSE.txt` |

Keep vendor headers and modification notices. The xatlas header records its
environment-neutral initialization/CSP adaptations; the N8AO header records the
stubbed unused postprocessing imports and its upstream CC0/ISC description.
Notice source URLs and file hashes are in `release/license-sources.json`.

## Composite quad remesher

`static/vendor/quadmesh/quadmesh.wasm` retains the component terms in the adjacent
`LICENSES.txt`: Instant Meshes BSD, xatlas MIT, Eigen 3.3.7 MPL-2.0 compiled with
`EIGEN_MPL2_ONLY`, pcg32 Apache-2.0, dset zlib, half 1.11.0 MIT, and Zig/WASI
MIT/Apache-2.0 with LLVM exception. Relevant full texts are included under
`third-party/licenses/`; the Eigen source archive is under `third-party/sources/`.

The original wrappers, upstream patches and serial shims are in `tools/quadmesh/`.
Its pinned recipe reproduced the shipped WASM byte-for-byte with Zig 0.16.0 on
Windows. See `tools/quadmesh/README.md`, `third-party/SOURCE-NOTICE.md` and
`release/remesher-source.json`. Patches to upstream code keep the applicable
upstream terms. Preserve notices when distributing modified binaries.

## Python dependencies

`requirements.lock` pins all runtime packages and archive hashes. The inventory
in `release/dependency-licenses.json` records their installed metadata, source
distribution links and collected license-file hashes. Full discovered notices
are in `third-party/python/`. Packages with separate terms include certifi
(MPL-2.0), alongside the MIT/BSD/Apache components named in their notices.

These packages are installed by the user; their Python modules are not copied
into this repository. When bundling an environment, executable or container,
retain the packages' own notices and meet any applicable source obligations.
Do not treat the metadata inventory as a substitute for those terms.

## Hosted providers and linked media

fal.ai, its hosted model providers and external animation/preview media are
separate services/content. The repository does not contain their model weights
or relicense them. The animation catalog records links and identifiers; see
`ASSETS_LICENSE.md`. User-generated output remains outside this source release.
