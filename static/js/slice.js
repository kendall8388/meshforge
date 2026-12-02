// Cutting a mesh along part of a plane and closing both sides — used to free an arm that a
// generated model has fused to the body (rig.js freeArm). The cut is limited to a rectangle of
// the plane, so it can stop at the armpit: the arm stays joined at the shoulder and is only split
// from the body below it. Along the cut the surface is unzipped (the two sides get their own
// vertices, a hair apart) and each side is closed with a flat cap, so nothing looks hollow when
// the arm is lifted away.
import * as THREE from 'three';

/**
 * Slice one geometry. M: local → the space the cut is given in. cut: { origin, n (unit; its side
 * is "+"), u, v (unit axes in the plane), uRange: [a, b], vRange: [a, b], gap }.
 * Returns null when nothing in range crosses the plane, else { geometry, segments, capTriangles }.
 */
export function sliceGeometry(g0, M, cut) {
  const g = g0.index ? g0 : withIndex(g0);
  const pos = g.attributes.position, n = pos.count, idx = g.index.array;
  const { origin: o, n: N, u: U, v: V, uRange, vRange, gap } = cut;
  // positions in the cut's space, signed distances, plane coordinates
  const P = new Float32Array(n * 3), D = new Float64Array(n), p = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    p.fromBufferAttribute(pos, i).applyMatrix4(M);
    P[i * 3] = p.x; P[i * 3 + 1] = p.y; P[i * 3 + 2] = p.z;
    D[i] = (p.x - o.x) * N.x + (p.y - o.y) * N.y + (p.z - o.z) * N.z;
  }
  const side = i => (D[i] >= 0 ? 1 : -1);
  // geometric identity (UV seams split vertices that sit on the same spot)
  const box = new THREE.Box3().setFromBufferAttribute(pos);
  const q = Math.max(1e-9, box.getSize(new THREE.Vector3()).length() * 1e-6);
  const gid = new Int32Array(n), gmap = new Map();
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(P[i * 3] / q)},${Math.round(P[i * 3 + 1] / q)},${Math.round(P[i * 3 + 2] / q)}`;
    let id = gmap.get(k); if (id === undefined) { id = gmap.size; gmap.set(k, id); } gid[i] = id;
  }
  const inRange = x => {
    const a = (x.x - o.x) * U.x + (x.y - o.y) * U.y + (x.z - o.z) * U.z;
    const b = (x.x - o.x) * V.x + (x.y - o.y) * V.y + (x.z - o.z) * V.z;
    return a >= uRange[0] && a <= uRange[1] && b >= vRange[0] && b <= vRange[1];
  };
  // one record per crossed index edge
  const rec = new Map();
  const crossing = (i, j) => {
    const a = Math.min(i, j), b = Math.max(i, j), key = a * n + b;
    let r = rec.get(key);
    if (!r) {
      const t = D[a] / (D[a] - D[b]);
      const x = new THREE.Vector3(P[a * 3] + (P[b * 3] - P[a * 3]) * t, P[a * 3 + 1] + (P[b * 3 + 1] - P[a * 3 + 1]) * t, P[a * 3 + 2] + (P[b * 3 + 2] - P[a * 3 + 2]) * t);
      const ga = Math.min(gid[a], gid[b]), gb = Math.max(gid[a], gid[b]);
      r = { a, b, t, x, gkey: `${ga}_${gb}`, ok: inRange(x), copies: null };
      rec.set(key, r);
    }
    return r;
  };
  // the triangles: keep, split with a slit, or split only to meet a neighbour's cut point
  const tris = idx.length / 3;
  const groupOf = triGroups(g, tris);
  const plan = [];                 // { kind, t, ... }
  const segs = [];                 // [gkey1, gkey2, triIndex]
  for (let t = 0; t < tris; t++) {
    const v = [idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]];
    const s = v.map(side);
    if (s[0] === s[1] && s[1] === s[2]) continue;
    const k = s[0] !== s[1] && s[0] !== s[2] ? 0 : s[1] !== s[0] && s[1] !== s[2] ? 1 : 2;  // the lone corner
    const A = v[k], B = v[(k + 1) % 3], C = v[(k + 2) % 3];
    const r1 = crossing(A, B), r2 = crossing(C, A);
    if (r1.ok && r2.ok) { plan.push({ kind: 'slit', t, A, B, C, r1, r2, sA: s[k], sB: -s[k] }); segs.push([r1.gkey, r2.gkey, t]); }
    else if (r1.ok) plan.push({ kind: 'meet', t, A, B, C, r: r1, on: 'AB' });
    else if (r2.ok) plan.push({ kind: 'meet', t, A, B, C, r: r2, on: 'CA' });
  }
  if (!segs.length) return null;
  const degree = new Map();
  for (const [a, b] of segs) { degree.set(a, (degree.get(a) || 0) + 1); degree.set(b, (degree.get(b) || 0) + 1); }

  // new vertices: two copies (one per side, a hair apart) inside the cut, one where it ends
  const Minv = M.clone().invert(), lin = new THREE.Matrix3().setFromMatrix4(Minv);
  const offLocal = N.clone().multiplyScalar(gap).applyMatrix3(lin);
  const add = [];                  // { a, b, t, off: -1|0|1 }
  const newIndex = () => n + add.length;
  const copyOf = (r, s) => {
    if (!r.copies) {
      const inner = (degree.get(r.gkey) || 0) >= 2;
      const a = Math.min(r.a, r.b), b = Math.max(r.a, r.b);
      if (inner) { r.copies = { 1: newIndex() }; add.push({ a, b, t: r.t, off: 1 }); r.copies[-1] = newIndex(); add.push({ a, b, t: r.t, off: -1 }); }
      else { const i = newIndex(); add.push({ a, b, t: r.t, off: 0 }); r.copies = { 1: i, '-1': i }; }
    }
    return r.copies[s];
  };
  const out = [];                  // [i, j, k, group]
  const skip = new Uint8Array(tris);
  for (const pl of plan) {
    skip[pl.t] = 1;
    const gr = groupOf[pl.t];
    if (pl.kind === 'slit') {
      const x1a = copyOf(pl.r1, pl.sA), x2a = copyOf(pl.r2, pl.sA), x1b = copyOf(pl.r1, pl.sB), x2b = copyOf(pl.r2, pl.sB);
      out.push([pl.A, x1a, x2a, gr], [x1b, pl.B, pl.C, gr], [x1b, pl.C, x2b, gr]);
    } else {
      const x = copyOf(pl.r, 1);
      if (pl.on === 'AB') out.push([pl.A, x, pl.C, gr], [x, pl.B, pl.C, gr]);
      else out.push([pl.A, pl.B, x, gr], [x, pl.B, pl.C, gr]);
    }
  }

  // caps: walk the cut into chains, close each side with a flat face
  const chains = walkChains(segs);
  const pointOf = new Map();       // gkey → { x, rec }
  for (const r of rec.values()) if (!pointOf.has(r.gkey)) pointOf.set(r.gkey, r);
  const capVerts = [];             // { rec, off, normalSign }
  let capTriangles = 0;
  for (const ch of chains) {
    if (ch.keys.length < 3) continue;
    const recs = ch.keys.map(k => pointOf.get(k));
    const flat = recs.map(r => new THREE.Vector2((r.x.x - o.x) * U.x + (r.x.y - o.y) * U.y + (r.x.z - o.z) * U.z, (r.x.x - o.x) * V.x + (r.x.y - o.y) * V.y + (r.x.z - o.z) * V.z));
    let faces;
    try { faces = THREE.ShapeUtils.triangulateShape(flat, []); } catch { continue; }
    if (!faces.length) continue;
    const gr = groupOf[ch.tri];
    // one colour for the whole cap: the texture where the cut is deepest inside (a smear of
    // every colour along the rim would read as noise)
    const ref = recs[Math.floor(recs.length / 2)];
    for (const s of [1, -1]) {
      const base = n + add.length + capVerts.length;
      recs.forEach(r => capVerts.push({ rec: r, off: (degree.get(r.gkey) || 0) >= 2 ? s : 0, sign: -s, ref }));
      // the "+" piece's cap faces −n, the "−" piece's faces +n
      const want = N.clone().multiplyScalar(-s);
      for (const [a, b, c] of faces) {
        const pa = recs[a].x, pb = recs[b].x, pc = recs[c].x;
        const nn = pb.clone().sub(pa).cross(pc.clone().sub(pa));
        if (nn.dot(want) >= 0) out.push([base + a, base + b, base + c, gr]); else out.push([base + a, base + c, base + b, gr]);
        capTriangles++;
      }
    }
  }

  // build the new geometry
  const total = n + add.length + capVerts.length;
  const res = new THREE.BufferGeometry();
  const nrmLocal = N.clone().applyMatrix3(new THREE.Matrix3().setFromMatrix4(M).transpose()).normalize();  // a plane normal back to local
  for (const [name, attr] of Object.entries(g.attributes)) {
    const is = attr.itemSize, Arr = attr.array.constructor, arr = new Arr(total * is);
    const integer = /skinIndex|joint/i.test(name) || !(arr instanceof Float32Array || arr instanceof Float64Array) && !attr.normalized;
    for (let i = 0; i < n; i++) for (let c = 0; c < is; c++) arr[i * is + c] = attr.getComponent(i, c);
    const lerp = (dst, a, b, t, offset) => {
      for (let c = 0; c < is; c++) {
        const va = attr.getComponent(a, c), vb = attr.getComponent(b, c);
        arr[dst * is + c] = integer ? (t < 0.5 ? va : vb) : va + (vb - va) * t;
      }
      if (name === 'position' && offset) { arr[dst * is] += offLocal.x * offset; arr[dst * is + 1] += offLocal.y * offset; arr[dst * is + 2] += offLocal.z * offset; }
    };
    add.forEach((e, k) => lerp(n + k, e.a, e.b, e.t, e.off));
    capVerts.forEach((cv, k) => {
      const dst = n + add.length + k, r = cv.rec;
      lerp(dst, Math.min(r.a, r.b), Math.max(r.a, r.b), r.t, name === 'position' ? cv.off : 0);
      if (name === 'normal') { arr[dst * 3] = nrmLocal.x * cv.sign; arr[dst * 3 + 1] = nrmLocal.y * cv.sign; arr[dst * 3 + 2] = nrmLocal.z * cv.sign; }
      if (/^uv/.test(name)) {
        const f = cv.ref;
        for (let c = 0; c < is; c++) { const va = attr.getComponent(Math.min(f.a, f.b), c), vb = attr.getComponent(Math.max(f.a, f.b), c); arr[dst * is + c] = va + (vb - va) * f.t; }
      }
    });
    const na = new THREE.BufferAttribute(arr, is, attr.normalized);
    na.name = attr.name;
    res.setAttribute(name, na);
  }
  // morph targets: offsets carry over the same way (caps take their rim's)
  for (const [name, list] of Object.entries(g.morphAttributes || {})) {
    res.morphAttributes[name] = list.map(attr => {
      const is = attr.itemSize, arr = new Float32Array(total * is);
      for (let i = 0; i < n; i++) for (let c = 0; c < is; c++) arr[i * is + c] = attr.getComponent(i, c);
      const put = (dst, a, b, t) => { for (let c = 0; c < is; c++) { const va = attr.getComponent(a, c); arr[dst * is + c] = va + (attr.getComponent(b, c) - va) * t; } };
      add.forEach((e, k) => put(n + k, e.a, e.b, e.t));
      capVerts.forEach((cv, k) => put(n + add.length + k, Math.min(cv.rec.a, cv.rec.b), Math.max(cv.rec.a, cv.rec.b), cv.rec.t));
      return new THREE.BufferAttribute(arr, is);
    });
  }
  res.morphTargetsRelative = g.morphTargetsRelative;
  // triangles grouped by material, in the original order
  const byGroup = new Map();
  for (let t = 0; t < tris; t++) if (!skip[t]) { const gr = groupOf[t]; if (!byGroup.has(gr)) byGroup.set(gr, []); byGroup.get(gr).push(idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]); }
  for (const [a, b, c, gr] of out) { if (!byGroup.has(gr)) byGroup.set(gr, []); byGroup.get(gr).push(a, b, c); }
  const order = g.groups.length ? [...new Set(g.groups.map(x => x.materialIndex))] : [0];
  const all = [];
  for (const gr of order) {
    const list = byGroup.get(gr) || [];
    if (g.groups.length) res.addGroup(all.length, list.length, gr);
    for (const v of list) all.push(v);
  }
  res.setIndex(new THREE.BufferAttribute(total > 65535 ? new Uint32Array(all) : new Uint16Array(all), 1));
  res.name = g0.name;
  res.userData = { ...g0.userData };
  res.computeBoundingBox(); res.computeBoundingSphere();
  if (g !== g0) g.dispose();
  const ab = r => [(r.x.x - o.x) * U.x + (r.x.y - o.y) * U.y + (r.x.z - o.z) * U.z, (r.x.x - o.x) * V.x + (r.x.y - o.y) * V.y + (r.x.z - o.z) * V.z].map(x => Math.round(x * 1000) / 1000);
  const shape = chains.map(ch => ({ points: ch.keys.length, closed: ch.closed, ends: ch.closed ? null : [ab(pointOf.get(ch.keys[0])), ab(pointOf.get(ch.keys[ch.keys.length - 1]))] }));
  // which new vertices sit on which side (cap vertices included); the cut's two ends are shared
  const plus = [], minus = [], ends = [];
  add.forEach((e, k) => (e.off > 0 ? plus : e.off < 0 ? minus : ends).push(n + k));
  capVerts.forEach((cv, k) => (cv.off > 0 ? plus : cv.off < 0 ? minus : ends).push(n + add.length + k));
  return { geometry: res, segments: segs.length, capTriangles, chains: shape, plus, minus, ends };
}

function withIndex(g0) {
  const g = g0.clone();
  const n = g.attributes.position.count;
  g.setIndex(new THREE.BufferAttribute(n > 65535 ? Uint32Array.from({ length: n }, (_, i) => i) : Uint16Array.from({ length: n }, (_, i) => i), 1));
  return g;
}
function triGroups(g, tris) {
  const out = new Int32Array(tris);
  if (!g.groups.length) return out;
  for (const gr of g.groups) for (let t = Math.floor(gr.start / 3); t < Math.min(tris, Math.floor((gr.start + gr.count) / 3)); t++) out[t] = gr.materialIndex;
  return out;
}
// chain the cut's segments: open runs first (from an end), then closed loops
function walkChains(segs) {
  const adj = new Map();
  segs.forEach(([a, b, t], i) => {
    if (!adj.has(a)) adj.set(a, []); if (!adj.has(b)) adj.set(b, []);
    adj.get(a).push([b, i, t]); adj.get(b).push([a, i, t]);
  });
  const used = new Uint8Array(segs.length), chains = [];
  const walk = start => {
    const keys = [start]; let cur = start, tri = -1;
    for (;;) {
      const next = (adj.get(cur) || []).find(([, i]) => !used[i]);
      if (!next) break;
      used[next[1]] = 1; if (tri < 0) tri = next[2];
      cur = next[0];
      if (cur === start) return { keys, tri: Math.max(0, tri), closed: true };
      keys.push(cur);
    }
    return { keys, tri: Math.max(0, tri), closed: false };
  };
  for (const [k, list] of adj) if (list.length === 1 && list.some(([, i]) => !used[i])) chains.push(walk(k));
  for (const [k, list] of adj) if (list.some(([, i]) => !used[i])) chains.push(walk(k));
  return chains;
}
