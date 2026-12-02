// Exercise the actual Studio wrapper against the shipped or a freshly built module.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadQuadMesh, quadsToTriangles } from '../../static/js/quadmesh.js'

const binary = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL('../../static/vendor/quadmesh/quadmesh.wasm', import.meta.url))
const qm = await loadQuadMesh(await readFile(binary))
// A curved, welded surface: enough detail to exercise hierarchy, sizing and boundaries.
const positions = [], indices = [], side = 21
for (let y = 0; y < side; y++) {
  for (let x = 0; x < side; x++) {
    const u = x / (side - 1), v = y / (side - 1)
    positions.push(u, v, 0.2 * Math.sin(u * Math.PI) * Math.sin(v * Math.PI))
  }
}
for (let y = 0; y < side - 1; y++) {
  for (let x = 0; x < side - 1; x++) {
    const a = y * side + x, b = a + 1, c = a + side, d = c + 1
    indices.push(a, b, d, a, d, c)
  }
}
qm.setSizing({ R: 1, lo: 6, hi: 2, grade: 0.4, gamma: 1.6 })
for (const adapt of [0, 1]) {
  const output = qm.remesh(Float32Array.from(positions), Uint32Array.from(indices), { faces: 80, adapt })
  assert(output.faces > 0, 'remesher must produce faces')
  assert(output.positions.length >= 12 && output.positions.every(Number.isFinite), 'positions must be finite')
  assert.equal(output.quads.length, output.faces * 4)
  assert(output.quads.every(i => i < output.positions.length / 3), 'quad indices must reference output vertices')
  const triangles = quadsToTriangles(output.positions, output.quads)
  const uv = qm.unwrap(output.positions, triangles, { resolution: 256, padding: 2, pairs: true })
  assert.equal(uv.index.length, triangles.length, 'UV unwrapping must preserve all input triangles')
  assert.equal(uv.uv.length, uv.xref.length * 2)
  assert(uv.uv.every(n => Number.isFinite(n) && n >= 0 && n <= 1), 'UVs must be finite and inside the atlas')
  assert(uv.xref.every(i => i < output.positions.length / 3), 'UV vertices must map to remesher vertices')
  assert(uv.index.every(i => i < uv.xref.length), 'UV triangle indices must be valid')
  assert(uv.size > 0)
  console.log(`PASS adapt=${adapt}: ${output.faces} faces, ${output.positions.length / 3} vertices, ${uv.xref.length} UV vertices`)
}
console.log(`Validated ${binary}`)
