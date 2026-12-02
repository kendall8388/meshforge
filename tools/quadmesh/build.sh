#!/usr/bin/env bash
# Studio build adaptation. The recovered recipe is preserved in build-original.sh.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
if [[ $# -gt 1 || ($# -eq 1 && $1 != --prepare-only) ]]; then
  echo 'Usage: bash tools/quadmesh/build.sh [--prepare-only]' >&2
  exit 2
fi
JOBS="${JOBS:-2}"
if [[ ! $JOBS =~ ^[1-9][0-9]*$ ]]; then
  echo 'JOBS must be a positive integer' >&2
  exit 2
fi
# Each run gets its own directory. No existing sources or shipped binary are removed.
mkdir -p "$HERE/.build"
W="$(mktemp -d "$HERE/.build/run.XXXXXX")"
echo "Build directory: $W"
cd "$W"
while read -r name checksum url; do
  [[ -z $name || $name == \#* ]] && continue
  archive="$name.tar.gz"
  curl --fail --location --retry 3 --silent --show-error "$url" -o "$archive"
  printf '%s  %s\n' "$checksum" "$archive" | sha256sum --check --status
  mkdir "$name"
  tar -xzf "$archive" -C "$name" --strip-components=1
done < "$HERE/sources.lock"
EIGEN="$ROOT/third-party/sources/eigen-3.3.7.tar.gz"
printf '%s  %s\n' a8d87c8df67b0404e97bcef37faf3b140ba467bc060e2b883192165b319cea8d "$EIGEN" | sha256sum --check --status
mkdir eigen
tar -xzf "$EIGEN" -C eigen --strip-components=1
cp -R instant-meshes/src src
cp xatlas/source/xatlas/xatlas.h xatlas/source/xatlas/xatlas.cpp src/
# No fuzzy patching: an upstream mismatch must stop the build.
(cd src && patch --batch --fuzz=0 -p1 < "$HERE/instant-meshes.patch" && patch --batch --fuzz=0 -p1 < "$HERE/xatlas.patch")
cp "$HERE/im_wasm.cpp" "$HERE/xa_wasm.cpp" src/
cp -R "$HERE/shim" shim
cp dset/dset.h pcg32/pcg32.h shim/
if [[ ${1:-} == --prepare-only ]]; then
  echo 'Verified archives and applied both patches. Sources prepared; compilation not requested.'
  exit 0
fi
ZIG="${ZIG:-zig}"
version="$("$ZIG" version)"
if [[ $version != 0.16.0 ]]; then
  echo "Expected Zig 0.16.0; got $version. Set ZIG to the compiler executable path." >&2
  exit 2
fi
FLAGS=(-target wasm32-wasi -O3 -std=c++17 -fno-exceptions -DIM_WASM -DNDEBUG -DEIGEN_NO_DEBUG -DEIGEN_MPL2_ONLY -Ishim -Ieigen -Iinstant-meshes/ext/half -w)
mkdir obj
pids=()
wait_batch() {
  local failed=0 pid
  for pid in "${pids[@]}"; do wait "$pid" || failed=1; done
  pids=()
  return "$failed"
}
for f in xa_wasm xatlas im_wasm dedge subdivide meshstats hierarchy field normal extract adjacency bvh reorder cleanup; do
  echo "Compiling $f.cpp"
  extra=()
  case $f in xa*) extra=(-DXA_MULTITHREADED=0);; esac
  "$ZIG" c++ "${FLAGS[@]}" "${extra[@]}" -c "src/$f.cpp" -o "obj/$f.o" &
  pids+=("$!")
  if [[ ${#pids[@]} -ge $JOBS ]]; then wait_batch; fi
done
wait_batch
"$ZIG" c++ -target wasm32-wasi -O3 -fno-exceptions -w obj/*.o -o quadmesh.wasm -mexec-model=reactor -Wl,--no-entry \
  -Wl,-z,stack-size=8388608 -Wl,--max-memory=2147483648 -Wl,--strip-all
echo "Built $(wc -c < quadmesh.wasm) bytes: $W/quadmesh.wasm"
sha256sum quadmesh.wasm
echo 'The shipped binary was not replaced. See README.md for validation and installation.'
