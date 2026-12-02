// MeshForge's heavy mesh work, off the main thread so the page never freezes: polygon reduction,
// bone-heat weights, and the free remeshes (even triangles or quads + new UVs + the texture baked across).
// Plain module worker: no three.js, no DOM. Talks to js/work.js:
//   in:  { id, job, data }      out: { id, progress: 0..1, label } … then { id, ok, result } or { id, error }
import { MeshoptSimplifier as MS } from '../vendor/jsm/libs/meshopt_simplifier.module.js';
import { boneHeat, laplacian } from './heat.js';

const jobs = { simplify, heat, retopo, quadRetopo };

self.onmessage = async e => {
  const { id, job, data } = e.data;
  const progress = (p, label) => self.postMessage({ id, progress: p, label });
  try {
    const { result, transfer } = await jobs[job](data, progress);
    self.postMessage({ id, ok: true, result }, transfer || []);
  } catch (err) {
    self.postMessage({ id, error: err?.message || String(err) });
  }
};

// ---------- polygon reduction ----------
// groups: [{ idx: Uint32Array, want }] over one shared vertex set (P positions, A attributes)
async function simplify({ P, A, W, Wp, groups }, progress) {
  await MS.ready;
  const out = [];
  let worst = 0, seams = false;
  for (let g = 0; g < groups.length; g++) {
    const { idx, want } = groups[g];
    if (want >= idx.length) { out.push(idx); continue; }
    // a small error budget first (best quality), keeping UV seams intact. Generated models often
    // have their texture cut into thousands of islands, which locks nearly every edge; then the
    // seams may collapse too ('Permissive'), with a heavier UV weight keeping the texture in place
    let res = null, err = 0, perm = false;
    for (const [e, flags] of [[0.01, []], [0.03, []], [0.01, ['Permissive']], [0.03, ['Permissive']], [0.08, ['Permissive']]]) {
      [res, err] = MS.simplifyWithAttributes(idx, P, 3, A, 5, flags.length ? Wp : W, null, want, e, flags);
      perm = flags.length > 0;
      if (res.length <= want * 1.15) break;
    }
    if (perm) seams = true;
    worst = Math.max(worst, err);
    out.push(res);
    progress((g + 1) / groups.length, 'Reducing');
  }
  return { result: { groups: out, error: worst, seams }, transfer: out.map(r => r.buffer) };
}

// ---------- bone heat ----------
async function heat({ n, P, T, source, dist, B, skip, nearest }, progress) {
  progress(0, 'Building the surface');
  const L = laplacian(n, P, T);
  const sk = boneHeat(L, source, dist, B, new Set(skip), nearest, (b, total) => progress(b / total, 'Spreading bone heat'));
  return { result: sk, transfer: [sk.idx.buffer, sk.w.buffer] };
}

// ---------- free remesh ----------
const VOXEL_MAX = 256;  // meshoptimizer's remesh refuses a finer grid ("Assertion failed")
let atlasApi = null;
async function xatlas() {
  if (!atlasApi) {
    // (reset on failure so a later try can load it again)
    atlasApi = (async () => {
      const [{ default: create }, { Api }] = await Promise.all([
        import('../vendor/jsm/libs/xatlas.module.js'), import('../vendor/jsm/libs/xatlas-api.module.js'),
      ]);
      const res = await fetch(new URL('../vendor/jsm/libs/xatlas.wasm', import.meta.url));
      if (!res.ok) throw new Error(`Couldn't load the UV unwrapper (${res.status})`);
      const mod = create({ wasmBinary: await res.arrayBuffer() });
      await mod;  // a failure surfaces here, not as a hang
      const XA = Api(() => mod);
      return new Promise(done => { const a = new XA(() => done(a), null, null); });
    })();
    atlasApi.catch(() => { atlasApi = null; });
  }
  return atlasApi;
}

function weldSoup(T) {
  const map = new Map(), P = [], I = new Uint32Array(T.length / 3);
  for (let i = 0; i < T.length / 3; i++) {
    const k = `${T[i * 3]},${T[i * 3 + 1]},${T[i * 3 + 2]}`;
    let id = map.get(k);
    if (id === undefined) { id = P.length / 3; map.set(k, id); P.push(T[i * 3], T[i * 3 + 1], T[i * 3 + 2]); }
    I[i] = id;
  }
  return { P: Float32Array.from(P), I };
}
// weld vertices that share a position exactly (UV and normal seams split them in a GLB)
function weldPositions(P, I) {
  const map = new Map(), out = [], ids = new Uint32Array(P.length / 3);
  for (let i = 0; i < ids.length; i++) {
    const k = `${P[i * 3]},${P[i * 3 + 1]},${P[i * 3 + 2]}`;
    let id = map.get(k);
    if (id === undefined) { id = out.length / 3; map.set(k, id); out.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); }
    ids[i] = id;
  }
  const J = [];
  for (let t = 0; t < I.length; t += 3) {
    const a = ids[I[t]], b = ids[I[t + 1]], c = ids[I[t + 2]];
    if (a !== b && b !== c && a !== c) J.push(a, b, c);
  }
  return { P: Float32Array.from(out), I: Uint32Array.from(J) };
}
// Fill the holes of a quad mesh (4 indices per face, a triangle repeats its last): a 3- or 4-sided
// hole gets one face, a longer one a centre point with quads (and one triangle if it's odd) around it.
function fillHoles(P, Q) {
  const key = (a, b) => a * 4294967296 + b;
  const half = new Set();
  const nF = Q.length / 4;
  for (let f = 0; f < nF; f++) for (let k = 0; k < 4; k++) {
    const a = Q[f * 4 + k], b = Q[f * 4 + (k + 1) % 4];
    if (a !== b) half.add(key(a, b));
  }
  // open edges, turned round: the way a face filling the hole runs (b -> a for a face edge a -> b)
  const out = new Map();
  let openEdges = 0;
  for (let f = 0; f < nF; f++) for (let k = 0; k < 4; k++) {
    const a = Q[f * 4 + k], b = Q[f * 4 + (k + 1) % 4];
    if (a === b || half.has(key(b, a))) continue;
    openEdges++;
    (out.get(b) || out.set(b, []).get(b)).push(a);
  }
  if (!openEdges) return { positions: P, quads: Q, holes: 0, unclosed: 0, openEdges: 0, maxLoop: 0 };
  const pos = Array.from(P), faces = Array.from(Q);
  let holes = 0, unclosed = 0, maxLoop = 0;
  for (const start of [...out.keys()]) {
    while (out.get(start)?.length) {
      const loop = [start];
      let v = out.get(start).pop();
      while (v !== start && loop.length < 400) {
        const nx = out.get(v);
        if (!nx?.length) { v = -1; break; }
        loop.push(v);
        v = nx.pop();
      }
      if (v !== start || loop.length < 3) { unclosed++; continue; }
      holes++;
      const n = loop.length;
      maxLoop = Math.max(maxLoop, n);
      if (n === 3) { faces.push(loop[0], loop[1], loop[2], loop[2]); continue; }
      if (n === 4) { faces.push(loop[0], loop[1], loop[2], loop[3]); continue; }
      const c = pos.length / 3;
      let cx = 0, cy = 0, cz = 0;
      for (const i of loop) { cx += P[i * 3]; cy += P[i * 3 + 1]; cz += P[i * 3 + 2]; }
      pos.push(cx / n, cy / n, cz / n);
      for (let i = 0; i + 2 <= n - (n % 2); i += 2) faces.push(loop[i], loop[i + 1], loop[(i + 2) % n], c);
      if (n % 2) faces.push(loop[n - 1], loop[0], c, c);
    }
  }
  return { positions: Float32Array.from(pos), quads: Uint32Array.from(faces), holes, unclosed, openEdges, maxLoop };
}
// share of edges that are open (one face) or shared by more than two faces
function surfaceHealth(I, n) {
  const cnt = new Map();
  for (let t = 0; t < I.length; t += 3) for (let k = 0; k < 3; k++) {
    const a = I[t + k], b = I[t + (k + 1) % 3], key = a < b ? a * n + b : b * n + a;
    cnt.set(key, (cnt.get(key) || 0) + 1);
  }
  let bad = 0; for (const c of cnt.values()) if (c !== 2) bad++;
  return { bad: bad / (cnt.size || 1), edges: cnt.size };
}
function compact(P, I) {
  const map = new Int32Array(P.length / 3).fill(-1), keep = [];
  for (const v of I) if (map[v] < 0) { map[v] = keep.length; keep.push(v); }
  const Q = new Float32Array(keep.length * 3);
  keep.forEach((v, i) => { Q[i * 3] = P[v * 3]; Q[i * 3 + 1] = P[v * 3 + 1]; Q[i * 3 + 2] = P[v * 3 + 2]; });
  return { P: Q, I: Uint32Array.from(I, v => map[v]) };
}
function vertexNormals(P, I) {
  const N = new Float32Array(P.length);
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const k of [a, b, c]) { N[k] += nx; N[k + 1] += ny; N[k + 2] += nz; }
  }
  for (let i = 0; i < N.length; i += 3) { const l = Math.hypot(N[i], N[i + 1], N[i + 2]) || 1; N[i] /= l; N[i + 1] /= l; N[i + 2] /= l; }
  return N;
}

// closest point on triangle (Ericson, Real-Time Collision Detection 5.1.5): returns barycentrics
function closestBary(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz, out) {
  const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) { out[0] = 1; out[1] = 0; out[2] = 0; return; }
  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) { out[0] = 0; out[1] = 1; out[2] = 0; return; }
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); out[0] = 1 - v; out[1] = v; out[2] = 0; return; }
  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) { out[0] = 0; out[1] = 0; out[2] = 1; return; }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); out[0] = 1 - w; out[1] = 0; out[2] = w; return; }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); out[0] = 0; out[1] = 1 - w; out[2] = w; return; }
  const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
  out[0] = 1 - v - w; out[1] = v; out[2] = w;
}

// uniform grid over the original triangles, for "nearest surface point" lookups
function triGrid(P, I, cells = 96) {
  let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], P[i + k]); mx[k] = Math.max(mx[k], P[i + k]); }
  const size = Math.max(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) || 1, cell = size / cells;
  mn = mn.map(x => x - cell);
  const dim = [0, 1, 2].map(k => Math.ceil((mx[k] - mn[k]) / cell) + 2);
  const key = (x, y, z) => (z * dim[1] + y) * dim[0] + x;
  const counts = new Int32Array(dim[0] * dim[1] * dim[2] + 1);
  const span = t => {
    const lo = [], hi = [];
    for (let k = 0; k < 3; k++) {
      const a = P[I[t * 3] * 3 + k], b = P[I[t * 3 + 1] * 3 + k], c = P[I[t * 3 + 2] * 3 + k];
      lo.push(Math.floor((Math.min(a, b, c) - mn[k]) / cell)); hi.push(Math.floor((Math.max(a, b, c) - mn[k]) / cell));
    }
    return [lo, hi];
  };
  const T = I.length / 3;
  for (let t = 0; t < T; t++) { const [lo, hi] = span(t); for (let z = lo[2]; z <= hi[2]; z++) for (let y = lo[1]; y <= hi[1]; y++) for (let x = lo[0]; x <= hi[0]; x++) counts[key(x, y, z) + 1]++; }
  for (let i = 1; i < counts.length; i++) counts[i] += counts[i - 1];
  const items = new Int32Array(counts[counts.length - 1]), fill = counts.slice();
  for (let t = 0; t < T; t++) { const [lo, hi] = span(t); for (let z = lo[2]; z <= hi[2]; z++) for (let y = lo[1]; y <= hi[1]; y++) for (let x = lo[0]; x <= hi[0]; x++) items[fill[key(x, y, z)]++] = t; }
  return { mn, cell, dim, counts, items, key };
}

function sampleTex(tex, u, v, out) {
  // bilinear, repeat-wrapped; glTF uv (0,0) is the image's top-left
  const { w, h, data } = tex;
  let x = (u - Math.floor(u)) * w - 0.5, y = (v - Math.floor(v)) * h - 0.5;
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const at = (xx, yy) => (((yy % h) + h) % h * w + ((xx % w) + w) % w) * 4;
  const a = at(x0, y0), b = at(x0 + 1, y0), c = at(x0, y0 + 1), d = at(x0 + 1, y0 + 1);
  for (let k = 0; k < 4; k++) out[k] = (data[a + k] * (1 - fx) + data[b + k] * fx) * (1 - fy) + (data[c + k] * (1 - fx) + data[d + k] * fx) * fy;
}

/**
 * The free remesh: rebuild the surface as an even, watertight mesh of about `targetTris`, give it
 * fresh UVs (xatlas) and bake the original colours onto them.
 * data: { P, I, UV|null, M (material per triangle), textures: [{w,h,data}|null], colors: [[r,g,b,a]], targetTris, texSize, detail }
 */
async function retopo(data, progress) {
  await MS.ready;
  const { P: P0, I: I0 } = data;
  const targetTris = Math.max(1000, Math.min(100000, data.targetTris | 0));
  const texSize = [512, 1024, 2048, 4096].includes(data.texSize) ? data.texSize : 2048;
  // 1. an even, closed surface from voxels; resolution follows the triangle budget
  progress(0.02, 'Rebuilding the surface');
  const res = Math.max(96, Math.min(VOXEL_MAX, Math.round(Math.sqrt(targetTris) * (data.detail || 1.25))));
  const soup = MS.remesh(I0, P0, 3, res, ['Solve']);
  const w = weldSoup(soup);
  progress(0.15, 'Evening out the triangles');
  const [r] = MS.simplify(w.I, w.P, 3, Math.min(w.I.length - w.I.length % 3, targetTris * 3), 0.02, ['Regularize']);
  let { P, I } = compact(w.P, r);
  if (P.length / 3 > 65000) throw new Error('Too many vertices for the UV unwrapper; pick a lower triangle count');
  // 2. fresh UVs
  progress(0.25, 'Unwrapping UVs');
  const xa = await xatlas();
  xa.createAtlas();
  xa.addMesh(Uint16Array.from(I), P, null, null, 'm', false, false, 1);
  const atlas = xa.generateAtlas({}, { resolution: texSize, padding: 4, bilinear: true }, true);
  const am = atlas.meshes[0];
  xa.destroyAtlas();
  const V = am.vertex.vertices, UV = am.vertex.coords1, IX = Uint32Array.from(am.index);
  const N = vertexNormals(V, IX);
  const img = bake(data, V, N, UV, IX, texSize, progress, 0.4, 0.9);
  progress(1, 'Done');
  return {
    result: { P: V, N, UV, I: IX, tex: { w: texSize, h: texSize, data: img }, triangles: IX.length / 3, vertices: V.length / 3 },
    transfer: [V.buffer, N.buffer, UV.buffer, IX.buffer, img.buffer],
  };
}

// 3. bake: every texel of the new atlas (V, N, UV, IX) takes the colour of the nearest point on the
// original surface (data: P, I, UV, M, textures, colors). Progress runs from p0 to p1.
function bake(data, V, N, UV, IX, size, progress, p0, p1) {
  const { P: P0, I: I0, UV: UV0, M, textures, colors } = data;
  progress(p0, 'Baking the texture');
  const img = new Uint8ClampedArray(size * size * 4);
  const hasTex = !!UV0;
  const G = triGrid(P0, I0);
  const FN = new Float32Array(I0.length);  // original face normals
  for (let t = 0; t < I0.length / 3; t++) {
    const a = I0[t * 3] * 3, b = I0[t * 3 + 1] * 3, c = I0[t * 3 + 2] * 3;
    const ux = P0[b] - P0[a], uy = P0[b + 1] - P0[a + 1], uz = P0[b + 2] - P0[a + 2], vx = P0[c] - P0[a], vy = P0[c + 1] - P0[a + 1], vz = P0[c + 2] - P0[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz) || 1;
    FN[t * 3] = nx / l; FN[t * 3 + 1] = ny / l; FN[t * 3 + 2] = nz / l;
  }
  const bary = [0, 0, 0], best = [0, 0, 0], col = [0, 0, 0, 0];
  const nearest = (qx, qy, qz, nx, ny, nz) => {
    const cx = Math.floor((qx - G.mn[0]) / G.cell), cy = Math.floor((qy - G.mn[1]) / G.cell), cz = Math.floor((qz - G.mn[2]) / G.cell);
    let bt = -1, bd = Infinity;
    for (let r2 = 0; r2 <= 3; r2++) {
      for (let z = cz - r2; z <= cz + r2; z++) for (let y = cy - r2; y <= cy + r2; y++) for (let x = cx - r2; x <= cx + r2; x++) {
        if (Math.max(Math.abs(x - cx), Math.abs(y - cy), Math.abs(z - cz)) !== r2) continue;  // this ring only
        if (x < 0 || y < 0 || z < 0 || x >= G.dim[0] || y >= G.dim[1] || z >= G.dim[2]) continue;
        const k = G.key(x, y, z);
        for (let s = G.counts[k]; s < G.counts[k + 1]; s++) {
          const t = G.items[s], a = I0[t * 3] * 3, b = I0[t * 3 + 1] * 3, c = I0[t * 3 + 2] * 3;
          closestBary(qx, qy, qz, P0[a], P0[a + 1], P0[a + 2], P0[b], P0[b + 1], P0[b + 2], P0[c], P0[c + 1], P0[c + 2], bary);
          const px = bary[0] * P0[a] + bary[1] * P0[b] + bary[2] * P0[c], py = bary[0] * P0[a + 1] + bary[1] * P0[b + 1] + bary[2] * P0[c + 1], pz = bary[0] * P0[a + 2] + bary[1] * P0[b + 2] + bary[2] * P0[c + 2];
          let d = Math.hypot(px - qx, py - qy, pz - qz);
          // the far side of a thin part (an ear, a fin) faces the other way: only as a last resort
          if (FN[t * 3] * nx + FN[t * 3 + 1] * ny + FN[t * 3 + 2] * nz < -0.2) d += G.cell * 2;
          if (d < bd) { bd = d; bt = t; best[0] = bary[0]; best[1] = bary[1]; best[2] = bary[2]; }
        }
      }
      if (bt >= 0 && bd <= r2 * G.cell) break;
    }
    return bt;
  };
  const filled = new Uint8Array(size * size);
  const triCount = IX.length / 3;
  for (let t = 0; t < triCount; t++) {
    const a = IX[t * 3], b = IX[t * 3 + 1], c = IX[t * 3 + 2];
    const ax = UV[a * 2] * size, ay = UV[a * 2 + 1] * size, bx = UV[b * 2] * size, by = UV[b * 2 + 1] * size, cx = UV[c * 2] * size, cy = UV[c * 2 + 1] * size;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(size - 1, Math.ceil(Math.max(ax, bx, cx)));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(size - 1, Math.ceil(Math.max(ay, by, cy)));
    const den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(den) < 1e-12) continue;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const px = x + 0.5, py = y + 0.5;
      let l0 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / den, l1 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / den, l2 = 1 - l0 - l1;
      const e = -0.02;  // a hair outside counts, so edges meet without gaps
      if (l0 < e || l1 < e || l2 < e) continue;
      l0 = Math.max(0, l0); l1 = Math.max(0, l1); l2 = Math.max(0, l2); const s = l0 + l1 + l2; l0 /= s; l1 /= s; l2 /= s;
      const qx = l0 * V[a * 3] + l1 * V[b * 3] + l2 * V[c * 3], qy = l0 * V[a * 3 + 1] + l1 * V[b * 3 + 1] + l2 * V[c * 3 + 1], qz = l0 * V[a * 3 + 2] + l1 * V[b * 3 + 2] + l2 * V[c * 3 + 2];
      const nx = l0 * N[a * 3] + l1 * N[b * 3] + l2 * N[c * 3], ny = l0 * N[a * 3 + 1] + l1 * N[b * 3 + 1] + l2 * N[c * 3 + 1], nz = l0 * N[a * 3 + 2] + l1 * N[b * 3 + 2] + l2 * N[c * 3 + 2];
      const ot = nearest(qx, qy, qz, nx, ny, nz);
      if (ot < 0) continue;
      const m = M ? M[ot] : 0, tex = textures[m];
      if (hasTex && tex) {
        const ia = I0[ot * 3], ib = I0[ot * 3 + 1], ic = I0[ot * 3 + 2];
        const u = best[0] * UV0[ia * 2] + best[1] * UV0[ib * 2] + best[2] * UV0[ic * 2], v = best[0] * UV0[ia * 2 + 1] + best[1] * UV0[ib * 2 + 1] + best[2] * UV0[ic * 2 + 1];
        sampleTex(tex, u, v, col);
        const tint = colors[m] || [1, 1, 1, 1];
        for (let k = 0; k < 4; k++) col[k] *= tint[k];
      } else { const c2 = colors[m] || [0.8, 0.8, 0.8, 1]; for (let k = 0; k < 4; k++) col[k] = c2[k] * 255; }
      const o = (y * size + x) * 4;
      img[o] = col[0]; img[o + 1] = col[1]; img[o + 2] = col[2]; img[o + 3] = 255;
      filled[y * size + x] = 1;
    }
    if ((t & 1023) === 0) progress(p0 + (p1 - p0) * (t / triCount), 'Baking the texture');
  }
  // 4. bleed colour a few texels past each island, so filtering never reads the empty background
  progress(p1 + 0.02, 'Padding the texture');
  for (let pass = 0; pass < 8; pass++) {
    const add = [];
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      if (filled[y * size + x]) continue;
      let r = 0, g = 0, b = 0, n = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= size || yy >= size || !filled[yy * size + xx]) continue;
        const o = (yy * size + xx) * 4; r += img[o]; g += img[o + 1]; b += img[o + 2]; n++;
      }
      if (n) add.push([y * size + x, r / n, g / n, b / n]);
    }
    for (const [p, r, g, b] of add) { img[p * 4] = r; img[p * 4 + 1] = g; img[p * 4 + 2] = b; img[p * 4 + 3] = 255; filled[p] = 1; }
  }
  return img;
}

// ---------- free quad remesh ----------
let quadApi = null;
async function quadMesher() {
  if (!quadApi) {
    quadApi = (async () => {
      const { loadQuadMesh } = await import('./quadmesh.js');
      const res = await fetch(new URL('../vendor/quadmesh/quadmesh.wasm', import.meta.url));
      if (!res.ok) throw new Error(`Couldn't load the quad remesher (${res.status})`);
      return loadQuadMesh(await res.arrayBuffer());
    })();
    quadApi.catch(() => { quadApi = null; });
  }
  return quadApi;
}

/**
 * The free quad remesh: the model's own surface (or a voxel rebuild when it isn't one closed skin),
 * then Instant Meshes lays quads along the shape's flow, sized to the shape (MeshForge's sizing field), xatlas unwraps them (each quad kept whole in one UV island) and the
 * original colours are baked across. The triangles come in quad pairs (2k, 2k+1) for the OBJ export.
 * data: as retopo, with targetQuads instead of targetTris; even: true for same-size quads everywhere;
 * voxel: true to always rebuild the surface from voxels first.
 */
async function quadRetopo(data, progress) {
  await MS.ready;
  const { P: P0, I: I0 } = data;
  const targetQuads = Math.max(500, Math.min(60000, data.targetQuads | 0));
  const texSize = [512, 1024, 2048, 4096].includes(data.texSize) ? data.texSize : 2048;
  // 1. the surface to lay quads on: the model's own surface when it is one clean closed skin (so
  //    fingers, ears and gaps stay exactly as they are), else a voxel rebuild of it
  progress(0.02, 'Checking the surface');
  const welded = weldPositions(P0, I0);
  const health = surfaceHealth(welded.I, welded.P.length / 3);
  const voxels = () => { progress(0.04, 'Rebuilding the surface'); return weldSoup(MS.remesh(I0, P0, 3, VOXEL_MAX, ['Solve'])); };
  // adapt: smaller quads where the surface bends tightly (fingers, nose, ears), larger on broad areas
  const adapt = data.even ? 0 : 1;
  const STAGE = ['Laying out quads', 'Aligning the quad flow', 'Placing the quads', 'Building the quads', 'Building the quads'];
  const lay = async (src, p0, p1) => {
    // 2. light enough for the quad solver, still detailed where it matters (error-bounded, so a
    //    finger keeps its triangles and a flat panel gives them up first)
    const budget = Math.max(120000, Math.min(260000, targetQuads * 10));
    let clean = src;
    if (src.I.length / 3 > budget) {
      progress(p0, 'Simplifying the surface');
      const [r] = MS.simplify(src.I, src.P, 3, budget * 3, 0.002, ['Regularize']);
      clean = compact(src.P, r);
    }
    progress(p0 + 0.02, 'Laying out quads');
    let qm = await quadMesher();
    // pure-quad output splits every face of the field's mesh into four: ask for a quarter
    const opts = {
      faces: Math.max(64, Math.round(targetQuads / 4)), crease: -1, pureQuad: true, smooth: 2, adapt,
      onProgress: (st, f) => progress(p0 + 0.02 + (p1 - p0 - 0.02) * Math.min(1, (st + Math.max(0, Math.min(1, f))) / 4), STAGE[st] || STAGE[0]),
    };
    let q;
    try { q = qm.remesh(clean.P, clean.I, opts); } catch (e) { quadApi = null; throw e; }
    if (q.faces < 8) throw new Error("Couldn't lay quads over this shape; try the triangle remesh");
    // close the small holes the extraction can leave
    const filled = fillHoles(q.positions, q.quads);
    // too many, or ones that don't close: the surface has parts too thin for quads this size
    filled.ok = filled.unclosed === 0 && filled.holes <= Math.max(12, q.faces / 600) && filled.maxLoop <= 24;
    return filled;
  };
  let usedVoxels = !!data.voxel || (!data.surface && health.bad > 0.002), filled, why = usedVoxels ? (data.voxel ? 'asked' : `surface ${health.bad.toFixed(4)}`) : '';
  if (!usedVoxels) {
    try { filled = await lay(welded, 0.06, 0.3); } catch (e) { filled = null; why = 'error ' + (e?.message || e); }
    if (filled && !filled.ok) why = `holes ${filled.holes} (largest ${filled.maxLoop} edges) unclosed ${filled.unclosed}`;
    if (!filled?.ok && !(data.surface && filled)) usedVoxels = true;  // thin cloth, open or tangled surface: rebuild it closed and try again
  }
  if (usedVoxels) {
    filled = await lay(voxels(), 0.08, 0.32);
  }
  const qm = await quadMesher();
  const Q = filled.quads, QP = filled.positions, nFaces = Q.length / 4;
  // quads -> triangle pairs, keeping each quad's two triangles next to each other (triangles, from
  // odd holes, go last, so the pairs before them stay aligned)
  const d2 = (a, b) => (QP[a * 3] - QP[b * 3]) ** 2 + (QP[a * 3 + 1] - QP[b * 3 + 1]) ** 2 + (QP[a * 3 + 2] - QP[b * 3 + 2]) ** 2;
  const pairs = [], lone = [];
  for (let f = 0; f < nFaces; f++) {
    const a = Q[f * 4], b = Q[f * 4 + 1], c = Q[f * 4 + 2], d = Q[f * 4 + 3];
    if (c === d || a === b || b === c || d === a) { const v = [...new Set([a, b, c, d])]; if (v.length === 3) lone.push(...v); continue; }
    if (d2(a, c) <= d2(b, d)) pairs.push(a, b, c, a, c, d); else pairs.push(a, b, d, b, c, d);
  }
  const tris = Uint32Array.from([...pairs, ...lone]);
  const quadCount = pairs.length / 6;
  if (QP.length / 3 > 4e6) throw new Error('Too many vertices; pick fewer quads');
  // smooth normals on the welded quad mesh (so UV seams don't show as shading seams)
  const Nw = vertexNormals(QP, tris);
  progress(0.32, 'Unwrapping UVs');
  const u = qm.unwrap(QP, tris, { resolution: texSize, padding: 4, pairs: true });
  const n = u.xref.length;
  const V = new Float32Array(n * 3), N = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const s = u.xref[i];
    V[i * 3] = QP[s * 3]; V[i * 3 + 1] = QP[s * 3 + 1]; V[i * 3 + 2] = QP[s * 3 + 2];
    N[i * 3] = Nw[s * 3]; N[i * 3 + 1] = Nw[s * 3 + 1]; N[i * 3 + 2] = Nw[s * 3 + 2];
  }
  const UV = u.uv, IX = u.index;
  const img = bake(data, V, N, UV, IX, texSize, progress, 0.4, 0.92);
  // valence check: share of vertices with four quads around them (interior)
  const val = new Uint16Array(QP.length / 3);
  for (let f = 0; f < nFaces; f++) for (let k = 0; k < 4; k++) if (k < 3 || Q[f * 4 + 3] !== Q[f * 4 + 2]) val[Q[f * 4 + k]]++;
  let reg = 0; for (const x of val) if (x === 4) reg++;
  progress(1, 'Done');
  return {
    result: { P: V, N, UV, I: IX, tex: { w: texSize, h: texSize, data: img }, triangles: IX.length / 3, quads: quadCount, holes: filled.holes, vertices: V.length / 3, regular: reg / (val.length || 1), source: usedVoxels ? 'voxels' : 'surface', why, adaptive: !!adapt },
    transfer: [V.buffer, N.buffer, UV.buffer, IX.buffer, img.buffer],
  };
}
