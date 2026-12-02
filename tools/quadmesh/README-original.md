# Free quad remesher (WebAssembly)

`static/vendor/quadmesh/quadmesh.wasm` is [Instant Meshes](https://github.com/wjakob/instant-meshes)
(field-aligned quad remeshing, SIGGRAPH Asia 2015) and [xatlas](https://github.com/jpcy/xatlas)
(UV unwrapping) compiled together for the browser with Zig. `static/js/quadmesh.js` loads it;
`static/js/meshworker.js` (`quadRetopo`) runs it off the main thread.

Run `./build.sh` to rebuild (Zig 0.16: `pip install ziglang`, then `ZIG="python -m ziglang" ./build.sh`).

What differs from upstream:

- `instant-meshes.patch`: `IM_WASM` builds run single-threaded. The optimizer runs in place
  (`run_field` in `im_wasm.cpp` follows `Optimizer::run`), the save/load code and the GUI are left
  out, errors go to JavaScript instead of C++ exceptions, and the BVH is built serially.
- Adaptive sizing (also in `instant-meshes.patch` and `im_wasm.cpp`): a per-vertex target edge length.
  `sizing_field` measures how tightly the surface bends at the scale of the quads (PCA of the patch
  around each vertex, so fine wrinkles barely count and a finger's tube does), sharpens the contrast,
  limits how fast the size may change across the surface, then scales it to the requested face count.
  The field, the hierarchy, the position solver, the extraction and the input subdivision all use the
  local size instead of the one global scale. `im_set_sizing` tunes it.
- `shim/`: a single-threaded stand-in for the parts of TBB and pss that Instant Meshes uses.
- `xatlas.patch`: with pairing on, triangles 2k and 2k+1 (the two halves of one quad) are kept in
  the same UV chart, so every quad stays whole in the texture and exports as a real quad.
- `im_wasm.cpp` / `xa_wasm.cpp`: the C functions JavaScript calls (`im_run`, `xa_run` and their outputs).
