// Bone heat: the automatic skin weights Blender ("With Automatic Weights") and Pinocchio use
// (Baran & Popović 2007). Each bone heats the skin it can see; the heat then spreads ALONG THE
// SURFACE until it settles:  (K + M·H) w = M·H·p
//   K  cotangent stiffness of the mesh (how heat flows between neighbouring vertices)
//   M  lumped vertex areas;  H = 1/d² where d is the distance to the nearest visible bone
//   p  1 where this bone is that nearest visible bone
// Heat can't jump through the air, so a hand hanging beside a foot doesn't take the foot, and
// joints blend smoothly because heat from both bones meets there. Pure math, no three.js.

/** Cotangent Laplacian (clamped so it stays well behaved on rough generated meshes) + lumped areas. */
export function laplacian(n, P, T) {
  const nb = Array.from({ length: n }, () => []);
  for (let t = 0; t < T.length; t += 3) {
    const a = T[t], b = T[t + 1], c = T[t + 2];
    nb[a].push(b, c); nb[b].push(a, c); nb[c].push(a, b);
  }
  const rowPtr = new Int32Array(n + 1);
  const rows = nb.map(l => Int32Array.from(new Set(l)).sort());
  for (let i = 0; i < n; i++) rowPtr[i + 1] = rowPtr[i] + rows[i].length;
  const col = new Int32Array(rowPtr[n]), val = new Float64Array(rowPtr[n]);
  for (let i = 0; i < n; i++) col.set(rows[i], rowPtr[i]);
  const at = (i, j) => {  // index of (i, j) in the CSR arrays
    let lo = rowPtr[i], hi = rowPtr[i + 1] - 1;
    while (lo <= hi) { const m = (lo + hi) >> 1, v = col[m]; if (v === j) return m; if (v < j) lo = m + 1; else hi = m - 1; }
    return -1;
  };
  const mass = new Float64Array(n);
  let meanLen = 0, edges = 0;
  const cot = (o, u, v) => {  // cotangent of the angle at o in triangle (o, u, v)
    const ux = P[u * 3] - P[o * 3], uy = P[u * 3 + 1] - P[o * 3 + 1], uz = P[u * 3 + 2] - P[o * 3 + 2];
    const vx = P[v * 3] - P[o * 3], vy = P[v * 3 + 1] - P[o * 3 + 1], vz = P[v * 3 + 2] - P[o * 3 + 2];
    const dot = ux * vx + uy * vy + uz * vz;
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    const cr = Math.hypot(cx, cy, cz);
    return cr > 1e-20 ? dot / cr : 0;
  };
  for (let t = 0; t < T.length; t += 3) {
    const a = T[t], b = T[t + 1], c = T[t + 2];
    const ex = P[b * 3] - P[a * 3], ey = P[b * 3 + 1] - P[a * 3 + 1], ez = P[b * 3 + 2] - P[a * 3 + 2];
    const fx = P[c * 3] - P[a * 3], fy = P[c * 3 + 1] - P[a * 3 + 1], fz = P[c * 3 + 2] - P[a * 3 + 2];
    const area = 0.5 * Math.hypot(ey * fz - ez * fy, ez * fx - ex * fz, ex * fy - ey * fx);
    mass[a] += area / 3; mass[b] += area / 3; mass[c] += area / 3;
    meanLen += Math.hypot(ex, ey, ez); edges++;
    for (const [o, u, v] of [[a, b, c], [b, c, a], [c, a, b]]) {
      // the edge opposite o gets half the cotangent; clamped (obtuse angles would go negative)
      const w = 0.5 * Math.min(50, Math.max(0, cot(o, u, v)));
      const k1 = at(u, v), k2 = at(v, u);
      if (k1 >= 0) val[k1] += w;
      if (k2 >= 0) val[k2] += w;
    }
  }
  // a whisper of uniform weight keeps every edge conducting (slivers have ~0 cotangents)
  for (let k = 0; k < val.length; k++) val[k] += 1e-3;
  const diag = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let k = rowPtr[i]; k < rowPtr[i + 1]; k++) s += val[k]; diag[i] = s; }
  // vertices on no triangle still need some mass
  const mMean = mass.reduce((s, x) => s + x, 0) / Math.max(1, n);
  for (let i = 0; i < n; i++) if (!(mass[i] > 0)) mass[i] = mMean || 1e-6;
  return { n, rowPtr, col, val, diag, mass, meanLen: meanLen / Math.max(1, edges) };
}

/** Connected pieces of the mesh: an Int32Array of component ids. */
export function components(n, T) {
  const parent = new Int32Array(n); for (let i = 0; i < n; i++) parent[i] = i;
  const find = x => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  for (let t = 0; t < T.length; t += 3) {
    const a = find(T[t]), b = find(T[t + 1]), c = find(T[t + 2]);
    if (a !== b) parent[a] = b;
    const b2 = find(b);
    if (find(c) !== b2) parent[find(c)] = b2;
  }
  const out = new Int32Array(n);
  for (let i = 0; i < n; i++) out[i] = find(i);
  return out;
}

/** Preconditioned conjugate gradients for (K + diag(extra)) x = b. x is the start guess, updated in place. */
function pcg(L, extra, b, x, tol = 1e-5, maxIt = 800) {
  const { n, rowPtr, col, val, diag } = L;
  const r = new Float64Array(n), z = new Float64Array(n), p = new Float64Array(n), Ap = new Float64Array(n);
  const D = new Float64Array(n);
  for (let i = 0; i < n; i++) D[i] = diag[i] + extra[i] || 1e-12;
  const mul = (v, out) => {
    for (let i = 0; i < n; i++) {
      let s = (diag[i] + extra[i]) * v[i];
      for (let k = rowPtr[i]; k < rowPtr[i + 1]; k++) s -= val[k] * v[col[k]];
      out[i] = s;
    }
  };
  mul(x, Ap);
  let bn = 0;
  for (let i = 0; i < n; i++) { r[i] = b[i] - Ap[i]; bn += b[i] * b[i]; }
  bn = Math.sqrt(bn) || 1;
  let rz = 0;
  for (let i = 0; i < n; i++) { z[i] = r[i] / D[i]; p[i] = z[i]; rz += r[i] * z[i]; }
  let it = 0;
  for (; it < maxIt; it++) {
    mul(p, Ap);
    let pAp = 0; for (let i = 0; i < n; i++) pAp += p[i] * Ap[i];
    if (!(pAp > 0)) break;
    const alpha = rz / pAp;
    let rn = 0;
    for (let i = 0; i < n; i++) { x[i] += alpha * p[i]; r[i] -= alpha * Ap[i]; rn += r[i] * r[i]; }
    if (Math.sqrt(rn) < tol * bn) break;
    let rz2 = 0;
    for (let i = 0; i < n; i++) { z[i] = r[i] / D[i]; rz2 += r[i] * z[i]; }
    const beta = rz2 / rz; rz = rz2;
    for (let i = 0; i < n; i++) p[i] = z[i] + beta * p[i];
  }
  return it;
}

/**
 * Solve bone heat on a mesh.
 *   L       laplacian(n, P, T)
 *   source  Int16Array(n): the nearest visible bone of each vertex (-1 = sees none)
 *   dist    Float32Array(n): distance to it
 *   B       number of bones; skip: Set of bone indices that never take heat (props)
 *   nearest Int16Array(n): a bone for any vertex the heat never reaches
 * Returns { idx: Int16Array(n*4), w: Float32Array(n*4) } — up to four bones per vertex, normalised.
 */
export function boneHeat(L, source, dist, B, skip = new Set(), nearest = null, onBone = null) {
  const n = L.n;
  const h = new Float64Array(n);
  // heat constant 1, as in Blender; the floor on d stops a vertex sitting on a bone from dominating
  const dMin = 0.25 * L.meanLen;
  for (let i = 0; i < n; i++) if (source[i] >= 0) { const d = Math.max(dist[i], dMin); h[i] = L.mass[i] / (d * d); }
  const top = new Float32Array(n * 4), topI = new Int16Array(n * 4).fill(-1);
  const x = new Float64Array(n), b = new Float64Array(n);
  for (let bone = 0; bone < B; bone++) {
    if (skip.has(bone)) continue;
    let any = false;
    for (let i = 0; i < n; i++) { const s = source[i] === bone; b[i] = s ? h[i] : 0; x[i] = s ? 1 : 0; if (s) any = true; }
    if (!any) continue;
    pcg(L, h, b, x);
    onBone?.(bone + 1, B);
    for (let i = 0; i < n; i++) {
      const w = x[i];
      if (!(w > 0.005)) continue;
      // insert into this vertex's top four
      let k = 3;
      if (w <= top[i * 4 + 3]) continue;
      while (k > 0 && top[i * 4 + k - 1] < w) { top[i * 4 + k] = top[i * 4 + k - 1]; topI[i * 4 + k] = topI[i * 4 + k - 1]; k--; }
      top[i * 4 + k] = w; topI[i * 4 + k] = bone;
    }
  }
  const idx = new Int16Array(n * 4), w = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = 0; k < 4; k++) if (topI[i * 4 + k] >= 0) s += top[i * 4 + k];
    if (s <= 1e-6) {  // nothing reached it: its own nearest bone, rigidly
      idx[i * 4] = source[i] >= 0 ? source[i] : nearest ? nearest[i] : 0; w[i * 4] = 1;
      continue;
    }
    // drop slivers under 2%, renormalise
    let s2 = 0;
    for (let k = 0; k < 4; k++) { const v = top[i * 4 + k] / s; if (topI[i * 4 + k] >= 0 && v >= 0.02) s2 += v; }
    for (let k = 0; k < 4; k++) {
      const v = top[i * 4 + k] / s;
      if (topI[i * 4 + k] >= 0 && v >= 0.02) { idx[i * 4 + k] = topI[i * 4 + k]; w[i * 4 + k] = v / s2; }
    }
  }
  return { idx, w };
}

/**
 * Carry weights from a subset of vertices (the ones a coarser proxy kept) to every vertex: each
 * vertex takes the weights of the nearest kept vertex ALONG THE SURFACE (Dijkstra over the edges),
 * so nothing crosses a gap. Vertices no kept vertex reaches come back with weight 0.
 */
export function spreadAlongSurface(N, P, nbr, kept, keptW) {
  const owner = new Int32Array(N).fill(-1), d = new Float64Array(N).fill(Infinity);
  // binary heap of [dist, vertex]
  const hv = [], hd = [];
  const push = (dv, v) => {
    let i = hv.length; hv.push(v); hd.push(dv);
    while (i > 0) { const p = (i - 1) >> 1; if (hd[p] <= hd[i]) break; [hv[p], hv[i]] = [hv[i], hv[p]]; [hd[p], hd[i]] = [hd[i], hd[p]]; i = p; }
  };
  const pop = () => {
    const v = hv[0], dv = hd[0], lv = hv.pop(), ld = hd.pop();
    if (hv.length) {
      hv[0] = lv; hd[0] = ld;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < hv.length && hd[l] < hd[m]) m = l;
        if (r < hv.length && hd[r] < hd[m]) m = r;
        if (m === i) break;
        [hv[m], hv[i]] = [hv[i], hv[m]]; [hd[m], hd[i]] = [hd[i], hd[m]]; i = m;
      }
    }
    return [dv, v];
  };
  kept.forEach((v, k) => { owner[v] = k; d[v] = 0; push(0, v); });
  while (hv.length) {
    const [dv, v] = pop();
    if (dv > d[v]) continue;
    for (const u of nbr[v]) {
      const nd = dv + Math.hypot(P[u * 3] - P[v * 3], P[u * 3 + 1] - P[v * 3 + 1], P[u * 3 + 2] - P[v * 3 + 2]);
      if (nd < d[u]) { d[u] = nd; owner[u] = owner[v]; push(nd, u); }
    }
  }
  const idx = new Int16Array(N * 4), w = new Float32Array(N * 4), reached = new Uint8Array(N);
  for (let v = 0; v < N; v++) {
    const k = owner[v];
    if (k < 0) continue;
    reached[v] = 1;
    for (let j = 0; j < 4; j++) { idx[v * 4 + j] = keptW.idx[k * 4 + j]; w[v * 4 + j] = keptW.w[k * 4 + j]; }
  }
  return { idx, w, reached };
}
