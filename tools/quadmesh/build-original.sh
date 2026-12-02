#!/usr/bin/env bash
# Rebuild static/vendor/quadmesh/quadmesh.wasm. Needs Zig 0.16 (pip install ziglang) and internet.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
W="${WORK:-$HERE/.build}"
mkdir -p "$W" && cd "$W"
get() { [ -d "$2" ] || { curl -sL "$1" -o x.zip && unzip -q x.zip && rm x.zip; }; }
get https://codeload.github.com/wjakob/instant-meshes/zip/refs/heads/master instant-meshes-master
get https://codeload.github.com/jpcy/xatlas/zip/refs/heads/master xatlas-master
get https://codeload.github.com/wjakob/pcg32/zip/refs/heads/master pcg32-master
get https://codeload.github.com/wjakob/dset/zip/refs/heads/master dset-master
[ -d eigen-git-mirror-3.3.7 ] || curl -sL https://codeload.github.com/eigenteam/eigen-git-mirror/tar.gz/refs/tags/3.3.7 | tar xz
rm -rf src shim && cp -r instant-meshes-master/src src && cp xatlas-master/source/xatlas/xatlas.{h,cpp} src/
(cd src && patch -p1 < "$HERE/instant-meshes.patch" >/dev/null && patch -p1 < "$HERE/xatlas.patch" >/dev/null)
cp "$HERE"/im_wasm.cpp "$HERE"/xa_wasm.cpp src/
cp -r "$HERE/shim" shim && cp dset-master/dset.h pcg32-master/pcg32.h shim/
Z="${ZIG:-zig}"
FLAGS="-target wasm32-wasi -O3 -std=c++17 -fno-exceptions -DIM_WASM -DNDEBUG -DEIGEN_NO_DEBUG -DEIGEN_MPL2_ONLY -Ishim -Ieigen-git-mirror-3.3.7 -Iinstant-meshes-master/ext/half -w"
mkdir -p obj
for f in xa_wasm xatlas im_wasm dedge subdivide meshstats hierarchy field normal extract adjacency bvh reorder cleanup; do
  X=""; case $f in xa*) X="-DXA_MULTITHREADED=0";; esac
  $Z c++ $FLAGS $X -c src/$f.cpp -o obj/$f.o &
done
wait
$Z c++ -target wasm32-wasi -O3 -fno-exceptions obj/*.o -o quadmesh.wasm -mexec-model=reactor -Wl,--no-entry \
  -Wl,-z,stack-size=8388608 -Wl,--max-memory=2147483648 -Wl,--strip-all
cp quadmesh.wasm "$HERE/../../static/vendor/quadmesh/quadmesh.wasm"
echo "built $(wc -c < quadmesh.wasm) bytes"
