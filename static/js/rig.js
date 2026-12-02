// Rigging in the browser: a skeleton template fitted to the model, joints you (or an agent) can
// move, automatic skin weights, prop bones (an axe or shield that moves rigidly with a hand) and
// weight painting. Works on unrigged models and on rigs from Meshy or elsewhere.
//
// Positions in this module's public functions are in CHARACTER space, as in pose.js:
// +x the character's right, +y up (0 = the floor under the model), +z the way it faces; metres
// of the model's own units.
import * as THREE from 'three';
import { S } from './state.js';
import { describe, fitClip, rememberRest, usableClips } from './anim-import.js';
import { forgetRig, rigInfo } from './pose.js';
import { boneHeat, components, laplacian, spreadAlongSurface } from './heat.js';
import { run } from './work.js';
import { sliceGeometry } from './slice.js';

const need = (ok, msg) => { if (!ok) throw new Error(msg); };
const r3 = x => Math.round(x * 1000) / 1000;
const UP = new THREE.Vector3(0, 1, 0);

// ---------- templates ----------
// [name, parent, end?] — end joints are tips (no bone of their own is skinned to them). Names follow
// MeshForge's own rigs (and the Sprite Puppeteer orc), so clips move between them by name.
const SIDE = (list, s) => list.map(([n, p, e]) => [n.replace('#', s), p && p.replace('#', s), e]);
export const TEMPLATES = {
  humanoid: {
    label: 'Humanoid (biped)',
    joints: [
      ['hips', null], ['spine', 'hips'], ['spine1', 'spine'], ['spine2', 'spine1'], ['neck', 'spine2'], ['head', 'neck'], ['head_end', 'head', true],
      ...['L', 'R'].flatMap(s => SIDE([
        ['shoulder#', 'spine2'], ['upper_arm#', 'shoulder#'], ['forearm#', 'upper_arm#'], ['hand#', 'forearm#'], ['hand#_end', 'hand#', true],
        ['thigh#', 'hips'], ['shin#', 'thigh#'], ['foot#', 'shin#'], ['toe#', 'foot#'], ['toe#_end', 'toe#', true],
      ], s)),
    ],
  },
  humanoid_tail: {
    label: 'Humanoid with a tail (lizard, shark, dragon folk)',
    joints: [
      ['hips', null], ['spine', 'hips'], ['spine1', 'spine'], ['spine2', 'spine1'], ['neck', 'spine2'], ['head', 'neck'], ['head_end', 'head', true],
      ['tail', 'hips'], ['tail1', 'tail'], ['tail2', 'tail1'], ['tail_end', 'tail2', true],
      ...['L', 'R'].flatMap(s => SIDE([
        ['shoulder#', 'spine2'], ['upper_arm#', 'shoulder#'], ['forearm#', 'upper_arm#'], ['hand#', 'forearm#'], ['hand#_end', 'hand#', true],
        ['thigh#', 'hips'], ['shin#', 'thigh#'], ['foot#', 'shin#'], ['toe#', 'foot#'], ['toe#_end', 'toe#', true],
      ], s)),
    ],
  },
  quadruped: {
    label: 'Quadruped (four legs, tail)',
    joints: [
      ['hips', null], ['spine', 'hips'], ['spine1', 'spine'], ['chest', 'spine1'], ['neck', 'chest'], ['head', 'neck'], ['head_end', 'head', true],
      ['tail', 'hips'], ['tail1', 'tail'], ['tail2', 'tail1'], ['tail_end', 'tail2', true],
      ...['L', 'R'].flatMap(s => SIDE([
        ['upper_arm#', 'chest'], ['forearm#', 'upper_arm#'], ['hand#', 'forearm#'], ['hand#_end', 'hand#', true],
        ['thigh#', 'hips'], ['shin#', 'thigh#'], ['foot#', 'shin#'], ['foot#_end', 'foot#', true],
      ], s)),
    ],
  },
  chain: {
    label: 'Simple chain (props, plants, tails — add bones as needed)',
    joints: [['root', null], ['bone1', 'root'], ['bone1_end', 'bone1', true]],
  },
};

// what each joint is, for people and vision models placing them
export const JOINT_HINTS = {
  hips: 'pelvis centre, between the two hip joints, inside the body (a little below the belt)',
  spine: 'lower back, inside the body', spine1: 'middle of the back, inside', spine2: 'upper chest, between the shoulders, inside', chest: 'chest, between the front legs, inside',
  neck: 'base of the neck, inside', head: 'base of the skull / top of the neck, inside', head_end: 'top of the head (inside the hat or helmet)',
  shoulder: 'inner end of the collarbone, beside the base of the neck', upper_arm: 'the shoulder ball joint (inside any shoulder pad)', forearm: 'the elbow', hand: 'the wrist', hand_end: 'the finger tips (the far end of the hand or fist)',
  thigh: 'the hip ball joint, inside the top of the leg', shin: 'the knee', foot: 'the ankle', toe: 'the ball of the foot', toe_end: 'the tip of the toes', foot_end: 'the tip of the foot',
  tail: 'base of the tail', tail1: 'along the tail', tail2: 'further along the tail', tail_end: 'tail tip', root: 'base of the object', bone1: 'middle', bone1_end: 'top',
};
export const jointHint = name => JOINT_HINTS[name] || JOINT_HINTS[name.replace(/[LR](?=$|_)/, '')] || '';

// ---------- the model's geometry, at rest, in root space ----------
function restMatrices(root) {
  // bones at their rest transforms while we measure, so a playing clip doesn't skew anything
  const saved = [];
  root.traverse(o => {
    if (o.isBone && o.userData.restLocal) {
      saved.push([o, o.position.clone(), o.quaternion.clone(), o.scale.clone()]);
      const r = o.userData.restLocal; o.position.copy(r.p); o.quaternion.copy(r.q); o.scale.copy(r.s);
    }
  });
  root.updateMatrixWorld(true);
  return () => { for (const [o, p, q, s] of saved) { o.position.copy(p); o.quaternion.copy(q); o.scale.copy(s); } root.updateMatrixWorld(true); };
}

/** Every mesh with its rest-pose vertex positions in root space, plus a welded vertex graph. */
function gatherGeometry(root) {
  const undo = restMatrices(root);
  const rootInv = root.matrixWorld.clone().invert();
  const meshes = [];
  root.traverse(o => { if (o.isMesh && !o.userData.bone && !o.userData.helper && o.geometry?.attributes.position) meshes.push(o); });
  need(meshes.length, 'This model has no mesh to rig');
  const parts = meshes.map(mesh => {
    const g = mesh.geometry, pos = g.attributes.position, n = pos.count;
    const M = rootInv.clone().multiply(mesh.matrixWorld);
    const out = new Float32Array(n * 3), v = new THREE.Vector3();
    // skinned meshes: where the skeleton (at rest) actually puts each vertex, as three.js draws it
    if (mesh.isSkinnedMesh) mesh.skeleton.update();
    for (let i = 0; i < n; i++) {
      if (mesh.isSkinnedMesh) mesh.getVertexPosition(i, v); else v.fromBufferAttribute(pos, i);
      v.applyMatrix4(M); out[i * 3] = v.x; out[i * 3 + 1] = v.y; out[i * 3 + 2] = v.z;
    }
    return { mesh, M, pos: out, count: n, skinned: !!mesh.isSkinnedMesh };
  });
  undo();
  // weld by position (UV seams split vertices) for connectivity
  const box = new THREE.Box3();
  for (const p of parts) for (let i = 0; i < p.count; i++) box.expandByPoint(new THREE.Vector3(p.pos[i * 3], p.pos[i * 3 + 1], p.pos[i * 3 + 2]));
  const size = box.getSize(new THREE.Vector3());
  const q = Math.max(size.x, size.y, size.z) * 1e-5 || 1e-6;
  const ids = new Map();
  const welded = [];  // [x, y, z]
  for (const p of parts) {
    p.weld = new Int32Array(p.count);
    for (let i = 0; i < p.count; i++) {
      const x = p.pos[i * 3], y = p.pos[i * 3 + 1], z = p.pos[i * 3 + 2];
      const key = `${Math.round(x / q)},${Math.round(y / q)},${Math.round(z / q)}`;
      let id = ids.get(key);
      if (id === undefined) { id = welded.length / 3; ids.set(key, id); welded.push(x, y, z); }
      p.weld[i] = id;
    }
  }
  const W = welded.length / 3;
  const nbr = Array.from({ length: W }, () => new Set());
  const tris = [];
  for (const p of parts) {
    const idx = p.mesh.geometry.index;
    const tri = idx ? idx.count / 3 : p.count / 3;
    for (let t = 0; t < tri; t++) {
      const a = p.weld[idx ? idx.getX(t * 3) : t * 3], b = p.weld[idx ? idx.getX(t * 3 + 1) : t * 3 + 1], c = p.weld[idx ? idx.getX(t * 3 + 2) : t * 3 + 2];
      nbr[a].add(b); nbr[a].add(c); nbr[b].add(a); nbr[b].add(c); nbr[c].add(a); nbr[c].add(b);
      if (a !== b && b !== c && a !== c) tris.push(a, b, c);
    }
  }
  return { parts, welded: new Float32Array(welded), W, nbr: nbr.map(s => Int32Array.from(s)), tris: Int32Array.from(tris), box };
}

// per-vertex normal matrix of a skinned mesh at its current (rest) pose, to root space
function skinNormalMatrices(mesh, M) {
  const sk = mesh.skeleton, si = mesh.geometry.attributes.skinIndex, sw = mesh.geometry.attributes.skinWeight;
  const bm = sk.bones.map((b, k) => new THREE.Matrix4().multiplyMatrices(b.matrixWorld, sk.boneInverses[k]));
  const pre = mesh.bindMatrixInverse.clone(), post = mesh.bindMatrix.clone();
  const acc = new THREE.Matrix4(), tmp = new THREE.Matrix4(), nm = new THREE.Matrix3();
  return i => {
    acc.set(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    for (let k = 0; k < 4; k++) {
      const w = sw.getComponent(i, k); if (!w) continue;
      const e = bm[si.getComponent(i, k)].elements, a = acc.elements;
      for (let j = 0; j < 16; j++) a[j] += e[j] * w;
    }
    tmp.multiplyMatrices(M, pre).multiply(acc).multiply(post);
    return nm.getNormalMatrix(tmp);
  };
}

// ---------- character frame ----------
function frameFor(root, facing = '+z') {
  // facing: which way the character looks in the model's own space
  const f = { '+z': [0, 0, 1], '-z': [0, 0, -1], '+x': [1, 0, 0], '-x': [-1, 0, 0] }[facing] || [0, 0, 1];
  const fwd = new THREE.Vector3(...f), right = fwd.clone().cross(UP).normalize();
  return { fwd, right, facing };
}
function charFrame(F, floor) {
  return {
    toChar: p => new THREE.Vector3(p.dot(F.right), p.y - floor, p.dot(F.fwd)),
    toRoot: c => F.right.clone().multiplyScalar(c.x).add(F.fwd.clone().multiplyScalar(c.z)).setY(c.y + floor),
  };
}

// ---------- fitting a template ----------
function quantile(arr, q) { if (!arr.length) return 0; const a = Float64Array.from(arr).sort(); return a[Math.min(a.length - 1, Math.max(0, Math.floor(q * (a.length - 1))))]; }

/**
 * How deep inside the model each point is: the surface rasterised into voxels, the outside flooded
 * from the borders, then a breadth-first distance from the outside into the solid. Thin parts (a fin,
 * a cape, a sword blade, spikes, claws) are only a cell or two deep; an arm or a leg is several.
 * Returns { depthAt(x, y, z), cell, points: thick voxel centres [x, y, z, depth] } or null for a
 * mesh that isn't closed enough to tell inside from outside.
 */
function solidDepth(pts, tris, H, res = 72) {
  if (!tris?.length) return null;
  const cell = H / res;
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pts.length; i += 3) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], pts[i + k]); mx[k] = Math.max(mx[k], pts[i + k]); }
  const o = mn.map(v => v - 2 * cell), D = [0, 1, 2].map(k => Math.ceil((mx[k] - mn[k]) / cell) + 5);
  if (D[0] * D[1] * D[2] > 6e6) return null;
  const idx = (x, y, z) => (z * D[1] + y) * D[0] + x;
  const g = new Uint8Array(D[0] * D[1] * D[2]);  // 1 surface, 2 outside, 0 inside (until flooded)
  const mark = (x, y, z) => { g[idx(Math.floor((x - o[0]) / cell), Math.floor((y - o[1]) / cell), Math.floor((z - o[2]) / cell))] = 1; };
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t] * 3, b = tris[t + 1] * 3, c = tris[t + 2] * 3;
    const e = Math.max(Math.hypot(pts[b] - pts[a], pts[b + 1] - pts[a + 1], pts[b + 2] - pts[a + 2]), Math.hypot(pts[c] - pts[a], pts[c + 1] - pts[a + 1], pts[c + 2] - pts[a + 2]), Math.hypot(pts[c] - pts[b], pts[c + 1] - pts[b + 1], pts[c + 2] - pts[b + 2]));
    const n = Math.max(1, Math.ceil(e / (cell * 0.6)));
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n - i; j++) {
      const u = i / n, v = j / n, w = 1 - u - v;
      mark(w * pts[a] + u * pts[b] + v * pts[c], w * pts[a + 1] + u * pts[b + 1] + v * pts[c + 1], w * pts[a + 2] + u * pts[b + 2] + v * pts[c + 2]);
    }
  }
  // thicken the shell by a voxel so small holes (generated meshes are rarely perfectly closed)
  // don't let the outside flood in
  {
    const sx = 1, sy = D[0], sz = D[0] * D[1], add = [];
    for (let i = 0; i < g.length; i++) if (g[i] === 1) for (const d of [sx, -sx, sy, -sy, sz, -sz]) { const j = i + d; if (j >= 0 && j < g.length && !g[j]) add.push(j); }
    for (const j of add) g[j] = 1;
  }
  // flood the outside from the box's border
  const q = new Int32Array(g.length);
  let qh = 0, qt = 0;
  const push = i => { if (g[i] === 0) { g[i] = 2; q[qt++] = i; } };
  for (let z = 0; z < D[2]; z++) for (let y = 0; y < D[1]; y++) for (let x = 0; x < D[0]; x++) if (!x || !y || !z || x === D[0] - 1 || y === D[1] - 1 || z === D[2] - 1) push(idx(x, y, z));
  const nb = [1, -1, D[0], -D[0], D[0] * D[1], -D[0] * D[1]];
  while (qh < qt) { const i = q[qh++]; for (const d of nb) { const j = i + d; if (j >= 0 && j < g.length) push(j); } }
  // depth: steps from the outside, through the solid (surface + inside)
  const depth = new Uint8Array(g.length);
  qh = qt = 0;
  for (let i = 0; i < g.length; i++) if (g[i] === 2) for (const d of nb) { const j = i + d; if (j >= 0 && j < g.length && g[j] !== 2 && !depth[j]) { depth[j] = 1; q[qt++] = j; } }
  while (qh < qt) {
    const i = q[qh++];
    for (const d of nb) { const j = i + d; if (j >= 0 && j < g.length && g[j] !== 2 && !depth[j]) { depth[j] = Math.min(250, depth[i] + 1); q[qt++] = j; } }
  }
  // the voxel the shell was thickened by doesn't count: depth from the true surface
  for (let i = 0; i < depth.length; i++) if (depth[i]) depth[i]--;
  let maxD = 0;
  for (let i = 0; i < depth.length; i++) if (depth[i] > maxD) maxD = depth[i];
  if (maxD < 3) return null;  // leaky: everything flooded
  const points = [];
  for (let z = 0; z < D[2]; z++) for (let y = 0; y < D[1]; y++) for (let x = 0; x < D[0]; x++) {
    const d = depth[idx(x, y, z)];
    if (d >= 2) points.push([o[0] + (x + 0.5) * cell, o[1] + (y + 0.5) * cell, o[2] + (z + 0.5) * cell, d]);
  }
  const depthAt = (x, y, z) => {
    const ix = Math.floor((x - o[0]) / cell), iy = Math.floor((y - o[1]) / cell), iz = Math.floor((z - o[2]) / cell);
    if (ix < 0 || iy < 0 || iz < 0 || ix >= D[0] || iy >= D[1] || iz >= D[2]) return 0;
    return depth[idx(ix, iy, iz)];
  };
  return { depthAt, cell, points, maxDepth: maxD };
}

function fitHumanoid(pts, H, tris = null) {
  // pts: Float32Array of character-space x,y,z (y from the floor); heuristics from cross-sections
  const n = pts.length / 3, step = Math.max(1, Math.floor(n / 60000));
  const X = [], Y = [], Z = [];
  for (let i = 0; i < n; i += step) { X.push(pts[i * 3]); Y.push(pts[i * 3 + 1]); Z.push(pts[i * 3 + 2]); }
  // the centre line: the median of three guesses — the middle of the bounds (skewed by a shield
  // or a weapon held out to one side), the middle of the top of the head (wrong under a raised
  // weapon) and the middle of the feet (wrong beside a staff planted on the ground)
  const clusters = (xs, gap) => {
    xs.sort((a, b) => a - b);
    const out = []; let lo = xs[0], prev = xs[0], n = 1;
    for (let k = 1; k < xs.length; k++) { if (xs[k] - prev > gap) { out.push({ lo, hi: prev, n }); lo = xs[k]; n = 0; } prev = xs[k]; n++; }
    if (xs.length) out.push({ lo, hi: prev, n });
    return out;
  };
  const top = Math.max(...Y), guesses = [(Math.min(...X) + Math.max(...X)) / 2];
  {
    const hx = []; let topX = 0;
    for (let i = 0; i < X.length; i++) if (Y[i] > top - 0.06 * H) { hx.push(X[i]); if (Y[i] === top) topX = X[i]; }
    const c = clusters(hx, 0.03 * H).find(q => topX >= q.lo && topX <= q.hi);
    if (c) guesses.push((c.lo + c.hi) / 2);
    const fx = []; for (let i = 0; i < X.length; i++) if (Y[i] < 0.05 * H) fx.push(X[i]);
    const feet = clusters(fx, 0.03 * H).sort((a, b) => b.n - a.n).slice(0, 2);
    if (feet.length === 2) guesses.push(((feet[0].lo + feet[0].hi) / 2 + (feet[1].lo + feet[1].hi) / 2) / 2);
    else if (feet.length === 1) guesses.push((feet[0].lo + feet[0].hi) / 2);
  }
  guesses.sort((a, b) => a - b);
  const cx = guesses.length === 3 ? guesses[1] : guesses.reduce((a, b) => a + b, 0) / guesses.length;
  const band = (y0, y1) => { const o = []; for (let i = 0; i < X.length; i++) if (Y[i] >= y0 && Y[i] < y1) o.push(i); return o; };
  const zMid = idx => quantile(idx.map(i => Z[i]), 0.5);
  // the cluster of a slice that contains the centre line: its half-width
  const centreHalf = idx => {
    const xs = idx.map(i => X[i]).sort((a, b) => a - b);
    if (!xs.length) return 0;
    let lo = cx, hi = cx;
    const gap = 0.025 * H;
    let k = xs.findIndex(x => x >= cx); if (k < 0) k = xs.length - 1;
    for (let j = k; j < xs.length; j++) { if (xs[j] - hi > gap) break; hi = Math.max(hi, xs[j]); }
    for (let j = k; j >= 0; j--) { if (lo - xs[j] > gap) break; lo = Math.min(lo, xs[j]); }
    return (hi - lo) / 2;
  };
  // crotch: lowest height where the legs join
  let crotch = 0.45 * H;
  const solid = solidDepth(pts, tris, H);
  // with a solid: follow the two legs up from the ankles, one voxel layer at a time, through their
  // deep core only (three voxels in, so a skirt, a tabard, a cape or a loincloth doesn't count);
  // the crotch is where one piece of the layer takes in both legs. A tail is never one of them.
  let found = false;
  if (solid) {
    const c = solid.cell, layers = new Map();
    for (const v of solid.points) if (v[3] >= 3) { const k = Math.floor(v[1] / c); let l = layers.get(k); if (!l) layers.set(k, l = []); l.push(v); }
    const comps = l => {
      const cells = new Map(); for (const v of l) cells.set(`${Math.floor(v[0] / c)},${Math.floor(v[2] / c)}`, v);
      const seen = new Set(), out = [];
      for (const [k0] of cells) {
        if (seen.has(k0)) continue;
        const keys = [], stack = [k0]; seen.add(k0);
        let lo = Infinity, hi = -Infinity, sx = 0;
        while (stack.length) {
          const kk = stack.pop(), [ix, iz] = kk.split(',').map(Number), v = cells.get(kk);
          keys.push(kk); lo = Math.min(lo, v[0]); hi = Math.max(hi, v[0]); sx += v[0];
          for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) { const n = `${ix + dx},${iz + dz}`; if (cells.has(n) && !seen.has(n)) { seen.add(n); stack.push(n); } }
        }
        out.push({ keys: new Set(keys), lo, hi, mx: sx / keys.length, n: keys.length });
      }
      return out;
    };
    const near = (A, B) => { for (const k of A) { const [x, z] = k.split(',').map(Number); for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) if (B.has(`${x + dx},${z + dz}`)) return true; } return false; };
    let legL = null, legR = null;
    for (let k = Math.floor(0.06 * H / c); k * c < 0.65 * H && !found; k++) {
      const l = layers.get(k);
      if (!l) continue;
      const cs = comps(l).filter(q => q.n >= 2);
      if (!legL || !legR) {
        // the legs: the biggest piece wholly on each side of the centre
        legR = cs.filter(q => q.lo > cx).sort((x, y) => y.n - x.n)[0] || null;
        legL = cs.filter(q => q.hi < cx).sort((x, y) => y.n - x.n)[0] || null;
        continue;
      }
      const nl = cs.filter(q => near(q.keys, legL.keys)), nr = cs.filter(q => near(q.keys, legR.keys));
      const both = nl.find(q => nr.includes(q));
      if (both) { crotch = k * c; found = true; break; }
      // carry each leg up (its biggest continuation); lost legs end the search
      legL = nl.sort((x, y) => y.n - x.n)[0] || null; legR = nr.sort((x, y) => y.n - x.n)[0] || null;
      if (!legL || !legR) break;
    }
  }
  // without a solid (an open mesh): the lowest height where the centre line has BODY (something with
  // depth: a loincloth or skirt hanging between the legs is thin front-to-back and doesn't count)
  for (let y = 0.12 * H; y < 0.62 * H && !found; y += 0.01 * H) {
    const idx = band(y, y + 0.012 * H);
    const mid = idx.filter(i => Math.abs(X[i] - cx) < 0.015 * H);
    if (mid.length < 3) continue;
    const zs = mid.map(i => Z[i]), all = idx.map(i => Z[i]);
    const depth = Math.max(...zs) - Math.min(...zs), full = Math.max(...all) - Math.min(...all);
    if (depth > 0.45 * full) { crotch = y; found = true; break; }
  }
  // arms held out (T- or A-pose): skin far out to the sides above the waist. The chest slice there
  // takes in the arms, so the neck is searched above them, and the arm search reaches up to them.
  let armTop = -Infinity, armBottom = Infinity;
  {
    const far = [];
    for (let i = 0; i < X.length; i++) if (Math.abs(X[i] - cx) > 0.3 * H && Y[i] > crotch + 0.1 * H) far.push(Y[i]);
    if (far.length > 40) { armTop = quantile(far, 0.9); armBottom = quantile(far, 0.1); }
  }
  const tPose = Number.isFinite(armTop) && armTop - armBottom < 0.15 * H;  // arms held out level
  if (!tPose) { armTop = -Infinity; armBottom = Infinity; }  // otherwise the arm search is as before
  // neck: the narrowest centre slice between the chest and the head
  let neckY = 0.82 * H, best = Infinity;
  for (let y = Math.max(crotch + 0.2 * H, 0.6 * H, armTop - 0.01 * H); y < 0.93 * H; y += 0.01 * H) {
    const w = centreHalf(band(y, y + 0.012 * H));
    if (w > 0 && w < best) { best = w; neckY = y; }
  }
  const topY = Math.max(...Y);
  // the chest's width: just under level arms (a slice through them takes them in), else below the neck
  const chestIdx = tPose ? band(armBottom - 0.08 * H, armBottom - 0.02 * H) : band(neckY - 0.12 * H, neckY - 0.06 * H);
  const torsoHalf = centreHalf(chestIdx) || 0.12 * H;
  const shoulderY = neckY - 0.04 * H;
  const zc = idx => (idx.length ? zMid(idx) : 0);
  const hipsY = crotch + 0.04 * H;
  const P = {};
  P.hips = [cx, hipsY, zc(band(hipsY - 0.03 * H, hipsY + 0.03 * H))];
  P.neck = [cx, neckY, zc(band(neckY - 0.02 * H, neckY + 0.02 * H))];
  for (const [k, f] of [['spine', 0.25], ['spine1', 0.5], ['spine2', 0.78]]) {
    const y = hipsY + (neckY - hipsY) * f;
    P[k] = [cx, y, zc(band(y - 0.03 * H, y + 0.03 * H))];
  }
  P.head = [cx, neckY + 0.035 * H, P.neck[2]];
  P.head_end = [cx, topY, P.neck[2]];
  // the solid's depth: arms are found in its thick part, so fins, spikes, capes, bags and
  // weapons (only a few voxels deep) can't pass for an arm
  const core = solid ? solid.points : null;
  for (const [s, sign] of [['R', 1], ['L', -1]]) {
    // arm: the end of this side's arm furthest from the shoulder, within an arm's reach (so a weapon
    // held up past the shoulder doesn't count) — T-, A- or I-pose
    const shoulderLat = Math.max(torsoHalf * 0.8, 0.06 * H);
    const sh = [cx + sign * shoulderLat, shoulderY - 0.02 * H, P.spine2[2]];
    const reach = 0.42 * H;
    const search = (list, maxReach = reach) => {
      let best = null, far = -Infinity;
      for (const [x, y, z] of list) {
        if (y < (tPose ? armBottom - 0.08 * H : crotch * 0.8 * (maxReach > reach ? 0.5 : 1)) || y > Math.max(shoulderY, armTop) + 0.02 * H) continue;
        const lat = (x - cx) * sign;
        if (lat < shoulderLat * 0.9) continue;
        const d = Math.hypot(x - sh[0], y - sh[1], z - sh[2]);
        if (d > maxReach) continue;
        const score = d + 0.3 * (lat - shoulderLat);  // prefer the far end, slightly outward
        if (score > far) { far = score; best = [x, y, z]; }
      }
      return best;
    };
    const surface = X.map((x, i) => [x, Y[i], Z[i]]);
    // in the thick core: the arm's centre line, slice by slice along its main direction (each slice
    // weighted to its deepest voxels, so a fin or spike on the forearm doesn't pull it); the arm ends
    // where the core does, at the fist. Fingers or claws past it come from the surface.
    let fist = null, medial = null;
    if (core) {
      // "thick" relative to this arm: under half its deepest point is a fin, a spike or a strap
      const region = core.filter(([x, y]) => (x - cx) * sign > shoulderLat * 0.9 && y > (tPose ? armBottom - 0.08 * H : crotch * 0.4) && y < Math.max(shoulderY, armTop) + 0.05 * H && Math.hypot(x - sh[0], y - sh[1]) < 0.62 * H);
      const dTop = region.reduce((m, v) => Math.max(m, v[3]), 0);
      const vox = region.filter(v => v[3] >= Math.max(2, Math.floor(dTop * 0.45)));
      if (vox.length > 30) {
        const far = search(vox.filter(([x, y, z]) => Math.hypot(x - sh[0], y - sh[1], z - sh[2]) < 0.6 * H), 0.6 * H);
        if (far) {
          const a0 = new THREE.Vector3(...sh), dir = new THREE.Vector3(...far).sub(a0).normalize();
          const slice = 0.02 * H, bins = new Map();
          for (const v of vox) {
            const p = new THREE.Vector3(v[0], v[1], v[2]), t = p.clone().sub(a0).dot(dir);
            if (t < 0) continue;
            const k = Math.floor(t / slice); let b = bins.get(k); if (!b) bins.set(k, b = []); b.push(v);
          }
          // follow the arm slice by slice, each slice only near the last centre (so a leg the hand
          // hangs beside, or a held weapon, can't pull the line off the arm); stop at the first gap
          medial = [];
          let prev = null, lastK = null;
          for (const k of [...bins.keys()].sort((x, y) => x - y)) {
            if (lastK !== null && k - lastK > 2) break;
            let b = bins.get(k);
            b = prev ? b.filter(v => Math.hypot(v[0] - prev.x, v[1] - prev.y, v[2] - prev.z) < 0.09 * H)
              : b.filter(v => Math.hypot(v[0] - sh[0], v[1] - sh[1], v[2] - sh[2]) < 0.15 * H);
            if (b.length < 3) { if (prev) break; continue; }
            const top = Math.max(...b.map(v => v[3]));
            let wx = 0, wy = 0, wz = 0, ws = 0;
            for (const v of b) if (v[3] >= top * 0.5) { const w = v[3] * v[3]; wx += v[0] * w; wy += v[1] * w; wz += v[2] * w; ws += w; }
            prev = new THREE.Vector3(wx / ws, wy / ws, wz / ws);
            medial.push({ t: (k + 0.5) * slice, p: prev });
            lastK = k;
          }
          // an arm is a good part of the body long; a short stub means the line got lost
          if (medial.length >= 4 && medial[medial.length - 1].t - medial[0].t > 0.22 * H) fist = medial[medial.length - 1].p.toArray();
          else medial = null;
        }
      }
    }
    let tip = null;
    if (fist && Math.hypot(fist[0] - sh[0], fist[1] - sh[1], fist[2] - sh[2]) > 0.15 * H) {
      const a = new THREE.Vector3(...sh), f = new THREE.Vector3(...fist), dir = f.clone().sub(a).normalize();
      let best = -Infinity;
      for (const p of surface) {
        const v = new THREE.Vector3(...p).sub(f), along = v.dot(dir);
        if (along <= 0 || v.length() > 0.16 * H) continue;
        if (along / v.length() < Math.cos(40 * Math.PI / 180)) continue;  // within a cone along the arm
        if (along > best) { best = along; tip = p; }
      }
      if (!tip) tip = fist;
    } else { fist = null; tip = search(surface); }
    const far0 = tip ? Math.hypot(tip[0] - sh[0], tip[1] - sh[1], tip[2] - sh[2]) : 0;
    P[`shoulder${s}`] = [cx + sign * 0.035 * H, shoulderY, P.spine2[2]];
    // with a centre line, the shoulder ball sits where the arm's thick core begins
    if (fist && medial?.length >= 4 && medial[0].p.y < sh[1]) { sh[0] = medial[0].p.x; sh[1] = medial[0].p.y; sh[2] = medial[0].p.z; P[`shoulder${s}`][1] = Math.max(sh[1], Math.min(shoulderY, sh[1] + 0.04 * H)); }
    P[`upper_arm${s}`] = sh;
    if (!tip || far0 < 0.15 * H) { tip = [sh[0] + sign * 0.02 * H, crotch, sh[2]]; fist = null; }  // no arm found: guess hanging down
    const a = new THREE.Vector3(...sh), t = new THREE.Vector3(...tip);
    // the wrist: a little back from the fist's far end (or from the finger tips without a core)
    let wrist = t.clone().add(a.clone().sub(t).normalize().multiplyScalar(0.085 * H));
    if (fist && medial?.length >= 4) {
      // a hand's length back from the end of the fist, along the arm's centre line
      const end = medial[medial.length - 1];
      wrist = (medial.slice().reverse().find(m => end.t - m.t >= 0.07 * H) || medial[0]).p.clone();
    }
    // the elbow: on the arm's centre line halfway to the wrist, where there is one (follows a bent arm)
    let elbow = a.clone().lerp(wrist, 0.5).add(new THREE.Vector3(0, 0, -0.015 * H));
    if (fist && medial) {
      const half = wrist.clone().sub(a).length() / 2;
      const m = medial.reduce((b, x) => (Math.abs(x.p.clone().sub(a).length() - half) < Math.abs(b.p.clone().sub(a).length() - half) ? x : b), medial[0]);
      elbow = m.p.clone();
    }
    P[`forearm${s}`] = elbow.toArray(); P[`hand${s}`] = wrist.toArray(); P[`hand${s}_end`] = tip;
    // leg: centre of this side's geometry at knee and ankle heights
    const side = idx => idx.filter(i => (X[i] - cx) * sign > 0.01 * H);
    const kneeY = crotch * 0.5, ankleY = Math.min(0.07 * H, crotch * 0.2);
    const kIdx = side(band(kneeY - 0.02 * H, kneeY + 0.02 * H)), aIdx = side(band(ankleY - 0.015 * H, ankleY + 0.015 * H));
    const xMed = (idx, d) => (idx.length ? quantile(idx.map(i => X[i]), 0.5) : cx + sign * d);
    const legX = xMed(side(band(crotch - 0.06 * H, crotch - 0.02 * H)), 0.08 * H);
    P[`thigh${s}`] = [legX, crotch - 0.015 * H, P.hips[2]];
    P[`shin${s}`] = [xMed(kIdx, 0.08 * H), kneeY, zc(kIdx) + 0.01 * H];
    // the ankle sits over the back of the foot: its depth from the leg just above the foot (a slice at
    // ankle height takes in the toes of a big boot or shoe and lands too far forward)
    const shaft = side(band(ankleY + 0.025 * H, ankleY + 0.055 * H));
    P[`foot${s}`] = [xMed(aIdx, 0.08 * H), ankleY, shaft.length >= 6 ? zc(shaft) : zc(aIdx)];
    const sole = side(band(0, 0.03 * H));
    const toeZ = sole.length ? quantile(sole.map(i => Z[i]), 0.98) : P[`foot${s}`][2] + 0.1 * H;
    const footZ = P[`foot${s}`][2];
    P[`toe${s}`] = [P[`foot${s}`][0], 0.02 * H, footZ + (toeZ - footZ) * 0.6];
    P[`toe${s}_end`] = [P[`foot${s}`][0], 0.015 * H, toeZ];
  }
  return P;
}

// ---------- fingers ----------
// The hand between the wrist (P.hand#) and the finger tips (P.hand#_end), read off the surface:
// slices across the fingers show how many there are (gaps between them), a branch near the wrist on
// the forward edge is the thumb. Separate fingers get a two-bone chain each (thumb, index, middle,
// ring, pinky); fingers fused into a mitten get one chain for all four. Returns extra joints
// [name, parent, end, [x, y, z]] or [] when the hand can't be read (a fist, a glove, a claw).
const FINGER_NAMES = ['index', 'middle', 'ring', 'pinky'];
function fitFingers(pts, H, P, s) {
  const W = new THREE.Vector3(...P[`hand${s}`]), E = new THREE.Vector3(...P[`hand${s}_end`]);
  const d = E.clone().sub(W), L = d.length();
  if (L < 0.03 * H) return [];
  d.normalize();
  const n = pts.length / 3, p = new THREE.Vector3();
  const gather = () => {
    const out = [];
    for (let i = 0; i < n; i++) {
      p.set(pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]);
      const v = p.clone().sub(W), along = v.dot(d);
      if (along < -0.1 * L || along > L * 1.08) continue;
      const rad = v.clone().addScaledVector(d, -along).length();
      if (rad > 0.75 * L) continue;
      out.push({ p: p.clone(), along, v });
    }
    return out;
  };
  let hand = gather();
  if (hand.length < 60) return [];
  // the hand tip is one far point (often a fingertip off to one side): aim down the middle of the tips instead
  { const outer = hand.filter(h => h.along > 0.85 * L); if (outer.length >= 8) { const c = new THREE.Vector3(); outer.forEach(h => c.add(h.p)); c.divideScalar(outer.length); const nd = c.sub(W); if (nd.length() > 0.5 * L) { d.copy(nd.normalize()); hand = gather(); } } }
  if (hand.length < 60) return [];
  // the hand's frame: d along it, s across the fingers (its width), m through the palm
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const h of hand) { const r = h.v.clone().addScaledVector(d, -h.along); const a = r.toArray(); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i][j] += a[i] * a[j]; }
  // power iteration for the main sideways axis
  let sv = new THREE.Vector3(0, 0, 1).addScaledVector(d, -d.z).normalize();
  if (sv.lengthSq() < 1e-6) sv = new THREE.Vector3(0, 1, 0).addScaledVector(d, -d.y).normalize();
  for (let it = 0; it < 30; it++) { const a = sv.toArray(); sv = new THREE.Vector3(...[0, 1, 2].map(i => C[i][0] * a[0] + C[i][1] * a[1] + C[i][2] * a[2])).addScaledVector(d, 0); sv.addScaledVector(d, -sv.dot(d)).normalize(); }
  // the thumb's side: forward on a palm-down hand, up on a palm-forward one (tried the other way if no thumb shows)
  if (Math.abs(sv.y) > Math.abs(sv.z) ? sv.y < 0 : sv.z < 0) sv.negate();
  const run = sv => {
    const mv = d.clone().cross(sv).normalize();
    const S = h => h.v.dot(sv), Mv = h => h.v.dot(mv);
    // clusters across a slice: runs of the s coordinate with gaps between them
    const clustersAt = (a0, a1) => {
      const xs = hand.filter(h => h.along >= a0 * L && h.along < a1 * L).map(S).sort((a, b) => a - b);
      if (xs.length < 8) return [];
      const width = xs[xs.length - 1] - xs[0], gap = Math.max(0.0035 * H, 0.06 * width);
      const out = []; let lo = xs[0], prev = xs[0], c = 1;
      for (let k = 1; k < xs.length; k++) { if (xs[k] - prev > gap) { out.push({ lo, hi: prev, c }); lo = xs[k]; c = 0; } prev = xs[k]; c++; }
      out.push({ lo, hi: prev, c });
      return out.filter(q => q.c >= 3);
    };
    const extra = [];
    const centre = (list) => { const c = new THREE.Vector3(); list.forEach(h => c.add(h.p)); return c.divideScalar(Math.max(1, list.length)); };
    const pick = (a0, a1, slo, shi) => hand.filter(h => h.along >= a0 * L && h.along < a1 * L && S(h) >= slo && S(h) <= shi);
    // the fingers: the most separate pieces across the outer part of the hand
    let best = [];
    for (const a of [0.66, 0.74, 0.82, 0.58]) { const c = clustersAt(a, a + 0.06); if (c.length > best.length) best = c; }
    // the thumb: a piece on the forward edge part-way up, apart from the rest of the hand
    let thumb = null;
    for (const a of [0.3, 0.38, 0.46, 0.22, 0.54]) {
      const c = clustersAt(a, a + 0.07);
      if (c.length >= 2) { const t = c[c.length - 1]; if (!best.length || t.lo > best[best.length - 1].hi - 0.01 * H || best.length <= 4) { thumb = { ...t, a }; break; } }
    }
    // a thumb counted among the finger pieces (it reaches as far): drop it from the fingers
    let fingers = best;
    if (fingers.length >= 5 || (thumb && fingers.length >= 2 && fingers[fingers.length - 1].lo >= thumb.lo - 0.005 * H)) fingers = fingers.slice(0, -1);
    const hb = `hand${s}`;
    const taken = new Set();  // points of the fingers already found (never the thumb's)
    // where the fingers start: going back toward the wrist, the first slice where they've merged
    let knuckle = 0.55;
    if (fingers.length >= 3) {
      for (let a = 0.66; a >= 0.3; a -= 0.03) { if (clustersAt(a, a + 0.04).length < Math.min(3, fingers.length)) { knuckle = a + 0.03; break; } }
      knuckle = Math.min(0.72, Math.max(0.42, knuckle));
      // four fingers at most, ordered from the thumb side: index, middle, ring, pinky
      const fs = fingers.slice(-4).reverse();
      fs.forEach((f, i) => {
        const nm = fs.length === 4 ? FINGER_NAMES[i] : ['index', 'middle', 'ring'][i] || `finger${i}`;
        const own = pick(knuckle - 0.02, 1.1, f.lo - 0.004 * H, f.hi + 0.004 * H);
        own.forEach(h => taken.add(h));
        if (own.length < 6) return;
        const tipBand = own.filter(h => h.along > Math.max(...own.map(o => o.along)) - 0.06 * L);
        const base = centre(own.filter(h => h.along < (knuckle + 0.08) * L)), tip = centre(tipBand);
        if (base.distanceTo(tip) < 0.15 * L) return;
        const mid = base.clone().lerp(tip, 0.5);
        extra.push([`hand_${nm}1${s}`, hb, false, base.toArray()], [`hand_${nm}2${s}`, `hand_${nm}1${s}`, false, mid.toArray()], [`hand_${nm}${s}_end`, `hand_${nm}2${s}`, true, tip.toArray()]);
      });
    } else {
      // one mitten of fingers
      const own = pick(0.5, 1.1, -Infinity, thumb ? thumb.lo - 0.003 * H : Infinity);
      if (own.length >= 10) {
        const base = centre(own.filter(h => h.along < 0.6 * L)), tip = centre(own.filter(h => h.along > Math.max(...own.map(o => o.along)) - 0.06 * L));
        if (base.distanceTo(tip) > 0.15 * L) extra.push([`hand_fingers1${s}`, hb, false, base.toArray()], [`hand_fingers2${s}`, `hand_fingers1${s}`, false, base.clone().lerp(tip, 0.5).toArray()], [`hand_fingers${s}_end`, `hand_fingers2${s}`, true, tip.toArray()]);
      }
    }
    if (thumb) {
      // follow the thumb's piece outward slice by slice, until it ends (or runs into a finger)
      let cur = thumb, last = pick(thumb.a, thumb.a + 0.07, thumb.lo, thumb.hi).filter(h => !taken.has(h));
      const own = [...last];
      for (let a = thumb.a + 0.07; a < 1.05; a += 0.035) {
        const c = clustersAt(a, a + 0.035).filter(q => q.hi >= cur.lo - 0.004 * H && q.lo <= cur.hi + 0.004 * H);
        if (!c.length) break;
        const q = c[c.length - 1], got = pick(a, a + 0.035, q.lo, q.hi).filter(h => !taken.has(h));
        if (got.length < 3) break;
        cur = q; last = got; own.push(...got);
      }
      if (own.length >= 8) {
        const tip = centre(last);
        const base = W.clone().addScaledVector(d, 0.2 * L).addScaledVector(sv, Math.max(0, thumb.lo) * 0.8 + 0.02 * L).add(mv.clone().multiplyScalar(centre(own).clone().sub(W).dot(mv) * 0.5));
        if (base.distanceTo(tip) > 0.2 * L) {
          const mid = base.clone().lerp(tip, 0.5);
          extra.push([`hand_thumb1${s}`, hb, false, base.toArray()], [`hand_thumb2${s}`, `hand_thumb1${s}`, false, mid.toArray()], [`hand_thumb${s}_end`, `hand_thumb2${s}`, true, tip.toArray()]);
        }
      }
    }
    return { extra, thumb: extra.some(e => /thumb/.test(e[0])) };
  };
  let r = run(sv);
  if (!r.thumb) { const r2 = run(sv.clone().negate()); if (r2.thumb) r = r2; }
  return r.extra;
}

// a tail behind a biped: the part of the model behind the small of the back, below the waist;
// its tip is the point furthest from the base, the middle joints follow its curve
function fitTail(pts, H, P) {
  const n = pts.length / 3, step = Math.max(1, Math.floor(n / 80000));
  const [cx, hy, hz] = P.hips;
  // the seat beside the tail's root (the root itself sticks out of the middle)
  const back = [];
  for (let i = 0; i < n; i += step) {
    const lat = Math.abs(pts[i * 3] - cx);
    if (Math.abs(pts[i * 3 + 1] - hy) < 0.04 * H && lat > 0.04 * H && lat < 0.12 * H) back.push(pts[i * 3 + 2]);
  }
  const zBack = back.length ? quantile(back, 0.03) : hz - 0.08 * H;
  const base = new THREE.Vector3(cx, hy - 0.01 * H, Math.min(hz, zBack + 0.04 * H));
  const cand = [];
  for (let i = 0; i < n; i += step) {
    const x = pts[i * 3], y = pts[i * 3 + 1], z = pts[i * 3 + 2];
    if (z < zBack - 0.02 * H && y < hy + 0.15 * H && Math.abs(x - cx) < 0.45 * H) cand.push(new THREE.Vector3(x, y, z));
  }
  let tip = null;
  if (cand.length >= 20) { let far = -1; for (const c of cand) { const d = c.distanceTo(base); if (d > far) { far = d; tip = c; } } }
  if (!tip || tip.distanceTo(base) < 0.08 * H) tip = base.clone().add(new THREE.Vector3(0, -0.12 * H, -0.22 * H));  // none found: a short tail down and back
  tip = base.clone().lerp(tip, 0.97);
  const axis = tip.clone().sub(base), len2 = axis.lengthSq();
  const along = f => {
    const acc = new THREE.Vector3(); let k = 0;
    for (const c of cand) { const t = c.clone().sub(base).dot(axis) / len2; if (Math.abs(t - f) < 0.08 && c.distanceTo(base.clone().addScaledVector(axis, f)) < 0.35 * Math.sqrt(len2)) { acc.add(c); k++; } }
    return k >= 5 ? acc.multiplyScalar(1 / k) : base.clone().addScaledVector(axis, f);
  };
  P.tail = base.toArray(); P.tail1 = along(1 / 3).toArray(); P.tail2 = along(2 / 3).toArray(); P.tail_end = tip.toArray();
  return P;
}

function fitQuadruped(pts, H) {
  const n = pts.length / 3;
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (let i = 0; i < n; i++) { x0 = Math.min(x0, pts[i * 3]); x1 = Math.max(x1, pts[i * 3]); z0 = Math.min(z0, pts[i * 3 + 2]); z1 = Math.max(z1, pts[i * 3 + 2]); }
  const cx = (x0 + x1) / 2, W = x1 - x0, Lz = z1 - z0, zAt = f => z0 + Lz * f;
  const P = {
    hips: [cx, 0.62 * H, zAt(0.25)], spine: [cx, 0.64 * H, zAt(0.4)], spine1: [cx, 0.65 * H, zAt(0.55)], chest: [cx, 0.66 * H, zAt(0.7)],
    neck: [cx, 0.74 * H, zAt(0.8)], head: [cx, 0.84 * H, zAt(0.88)], head_end: [cx, 0.86 * H, z1],
    tail: [cx, 0.62 * H, zAt(0.12)], tail1: [cx, 0.6 * H, zAt(0.07)], tail2: [cx, 0.57 * H, zAt(0.03)], tail_end: [cx, 0.54 * H, z0],
  };
  for (const [s, sign] of [['R', 1], ['L', -1]]) {
    const lx = cx + sign * W * 0.25;
    P[`upper_arm${s}`] = [lx, 0.58 * H, zAt(0.72)]; P[`forearm${s}`] = [lx, 0.33 * H, zAt(0.73)];
    P[`hand${s}`] = [lx, 0.07 * H, zAt(0.72)]; P[`hand${s}_end`] = [lx, 0.01 * H, zAt(0.76)];
    P[`thigh${s}`] = [lx, 0.58 * H, zAt(0.25)]; P[`shin${s}`] = [lx, 0.33 * H, zAt(0.2)];
    P[`foot${s}`] = [lx, 0.07 * H, zAt(0.24)]; P[`foot${s}_end`] = [lx, 0.01 * H, zAt(0.28)];
  }
  return P;
}

// ---------- the draft rig ----------
// The body's welded vertices: everything but separate pieces lying wholly outside the biggest
// piece's bounds (with a little margin). { keep: ids | null when nothing is apart, tris, box }
function bodyPoints(geo) {
  const { W, welded, tris } = geo;
  const comp = components(W, tris), count = new Map();
  for (let i = 0; i < W; i++) count.set(comp[i], (count.get(comp[i]) || 0) + 1);
  const main = [...count].sort((a, b) => b[1] - a[1])[0][0];
  const boxes = new Map();
  for (let i = 0; i < W; i++) {
    let b = boxes.get(comp[i]); if (!b) boxes.set(comp[i], b = new THREE.Box3());
    b.expandByPoint(new THREE.Vector3(welded[i * 3], welded[i * 3 + 1], welded[i * 3 + 2]));
  }
  // grow the body from the biggest piece: every piece touching its bounds joins (armour plates,
  // a separate head), until nothing more does; what's left stands apart
  const body = new Set([main]), mb = boxes.get(main).clone();
  for (let grew = true; grew;) {
    grew = false;
    const m = mb.clone().expandByVector(mb.getSize(new THREE.Vector3()).multiplyScalar(0.03));
    for (const [c, b] of boxes) if (!body.has(c) && b.intersectsBox(m)) { body.add(c); mb.union(b); grew = true; }
  }
  const apart = new Set([...boxes.keys()].filter(c => !body.has(c)));
  let apartCount = 0; for (const c of apart) apartCount += count.get(c);
  if (!apart.size || apartCount > 0.3 * W) return { keep: null, tris, box: geo.box };
  const keep = [], map = new Int32Array(W).fill(-1), box = new THREE.Box3();
  for (let i = 0; i < W; i++) if (!apart.has(comp[i])) { map[i] = keep.length; keep.push(i); box.expandByPoint(new THREE.Vector3(welded[i * 3], welded[i * 3 + 1], welded[i * 3 + 2])); }
  const t2 = [];
  for (let t = 0; t < tris.length; t += 3) if (map[tris[t]] >= 0 && map[tris[t + 1]] >= 0 && map[tris[t + 2]] >= 0) t2.push(map[tris[t]], map[tris[t + 1]], map[tris[t + 2]]);
  return { keep, tris: Int32Array.from(t2), box };
}
let draft = null;
export const getDraft = () => draft;

/** Start rigging the model in the viewer from a template. Returns the joints. */
export function startRig({ template = 'humanoid', facing = '+z', fingers = true } = {}) {
  const root = S.currentModel;
  need(root, 'No model is open');
  const T = TEMPLATES[template];
  need(T, `Unknown template "${template}". Templates: ${Object.keys(TEMPLATES).join(', ')}`);
  const geo = gatherGeometry(root);
  // pieces standing apart from the body (a lantern on the ground, a sword leaning beside it) would
  // pull the fit off centre: the skeleton is fitted to the body alone
  const body = bodyPoints(geo);
  const floor = body.box.min.y, H = body.box.max.y - body.box.min.y;
  const F = frameFor(root, facing), CF = charFrame(F, floor);
  // the welded points in character space
  const pts = new Float32Array(geo.W * 3), v = new THREE.Vector3();
  for (let i = 0; i < geo.W; i++) {
    const c = CF.toChar(v.set(geo.welded[i * 3], geo.welded[i * 3 + 1], geo.welded[i * 3 + 2]));
    pts[i * 3] = c.x; pts[i * 3 + 1] = c.y; pts[i * 3 + 2] = c.z;
  }
  const fp = body.keep ? Float32Array.from(body.keep.flatMap(i => [pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]])) : pts;
  const ft = body.keep ? body.tris : geo.tris;
  let P;
  if (template === 'humanoid') P = fitHumanoid(fp, H, ft);
  else if (template === 'humanoid_tail') P = fitTail(fp, H, fitHumanoid(fp, H, ft));
  else if (template === 'quadruped') P = fitQuadruped(fp, H);
  else {
    const n = fp.length / 3;
    let cx = 0, cz = 0; for (let i = 0; i < n; i++) { cx += fp[i * 3]; cz += fp[i * 3 + 2]; }
    cx /= n; cz /= n;
    P = { root: [cx, 0, cz], bone1: [cx, H * 0.5, cz], bone1_end: [cx, H, cz] };
  }
  const joints = T.joints.map(([name, parent, end]) => ({ name, parent, end: !!end, p: new THREE.Vector3(...P[name]) }));
  // finger bones, where the hands show fingers
  if (fingers && /^humanoid/.test(template)) {
    for (const sd of ['L', 'R']) {
      let ex = [];
      try { ex = fitFingers(fp, H, P, sd); } catch (e) { console.warn('fingers', e); }
      for (const [name, parent, end, at] of ex) joints.push({ name, parent, end, p: new THREE.Vector3(...at) });
    }
  }
  draft = {
    root, template, facing, F, CF, H, floor, geo, pts,
    joints,
    props: [],  // { bone, verts: Set of welded ids }
    listeners: new Set(),
  };
  changed();
  return jointList();
}
function changed() { draft?.listeners.forEach(f => f()); }
export function onDraftChange(f) { if (draft) draft.listeners.add(f); }
export function cancelRig() { draft = null; }

/**
 * Joints from a few markers clicked on the front view (Mixamo style). m holds character-space
 * [x, y] for chin, groin, elbowL/R, wristL/R, kneeL/R (and tailTip on a tailed template); any side
 * that's missing is mirrored from the other. Depth (z) comes from the model: each joint sits midway
 * through the body behind its marker. Feet, toes and the spine's bend keep their fitted places.
 */
export function jointsFromMarkers(m) {
  need(draft, 'No rig in progress. Start one with startRig({template}).');
  const d = draft, H = d.H, pts = d.pts, n = pts.length / 3;
  need(m.chin && m.groin, 'Place the chin and the groin markers');
  const cx = m.groin[0];
  for (const [a, b] of [['elbowL', 'elbowR'], ['wristL', 'wristR'], ['kneeL', 'kneeR']]) {
    if (!m[a] && m[b]) m[a] = [2 * cx - m[b][0], m[b][1]];
    if (!m[b] && m[a]) m[b] = [2 * cx - m[a][0], m[a][1]];
  }
  for (const k of ['elbowL', 'wristL', 'kneeL']) need(m[k], 'Place the elbow, wrist and knee markers (one side is enough)');
  const zAt = (x, y, fallback) => {
    for (const r of [0.012, 0.025, 0.05].map(f => f * H)) {
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < n; i++) if (Math.abs(pts[i * 3] - x) < r && Math.abs(pts[i * 3 + 1] - y) < r) { lo = Math.min(lo, pts[i * 3 + 2]); hi = Math.max(hi, pts[i * 3 + 2]); }
      if (lo < hi) return (lo + hi) / 2;
    }
    return fallback;
  };
  const J = name => d.joints.find(j => j.name === name);
  const at = (name, x, y, z) => { if (J(name)) moves[name] = [x, y, z ?? zAt(x, y, J(name).p.z)]; };
  const moves = {};
  const hipsY = m.groin[1] + 0.04 * H, neckY = m.chin[1] - 0.035 * H;
  at('hips', cx, hipsY);
  for (const [k, f] of [['spine', 0.25], ['spine1', 0.5], ['spine2', 0.78], ['chest', 0.7]]) at(k, cx, hipsY + (neckY - hipsY) * f);
  at('neck', cx, neckY);
  at('head', cx, m.chin[1] + 0.01 * H);
  const top = Math.max(...Array.from({ length: n }, (_, i) => pts[i * 3 + 1]));
  at('head_end', cx, top, moves.head?.[2]);
  for (const s of ['L', 'R']) {
    const el = m['elbow' + s], wr = m['wrist' + s], kn = m['knee' + s], sign = Math.sign(el[0] - cx) || (s === 'R' ? 1 : -1);
    const ez = zAt(el[0], el[1], 0), wz = zAt(wr[0], wr[1], ez);
    // shoulder: the upper arm about as long as the forearm, carried on up past the elbow; never
    // above the neck or inside the centre line
    const fx = el[0] - wr[0], fy = el[1] - wr[1], len = Math.hypot(fx, fy) || 0.15 * H;
    let shx = el[0] + (fx / len) * len * 1.05, shy = el[1] + (fy / len) * len * 1.05;
    shy = Math.min(shy, neckY - 0.01 * H);
    if ((shx - cx) * sign < 0.06 * H) shx = cx + sign * 0.06 * H;
    at('shoulder' + s, cx + sign * 0.035 * H, Math.min(neckY - 0.005 * H, shy + 0.02 * H));
    at('upper_arm' + s, shx, shy);
    at('forearm' + s, el[0], el[1], ez);
    at('hand' + s, wr[0], wr[1], wz);
    // finger tips: the furthest surface point past the wrist along the forearm, within a cone
    let tip = null, best = -Infinity;
    const dx = wr[0] - el[0], dy = wr[1] - el[1], dl = Math.hypot(dx, dy) || 1;
    for (let i = 0; i < n; i++) {
      const vx = pts[i * 3] - wr[0], vy = pts[i * 3 + 1] - wr[1], vz = pts[i * 3 + 2] - wz, vl = Math.hypot(vx, vy, vz);
      if (vl < 1e-6 || vl > 0.15 * H) continue;
      const along = (vx * dx + vy * dy) / dl;
      if (along / vl < 0.75) continue;
      if (along > best) { best = along; tip = [pts[i * 3], pts[i * 3 + 1], pts[i * 3 + 2]]; }
    }
    if (tip) at('hand' + s + '_end', ...tip);
    // legs: hip joint under the groin marker's height, over the knee
    const kz = zAt(kn[0], kn[1], 0);
    at('thigh' + s, cx + (kn[0] - cx) * 0.85, m.groin[1] - 0.015 * H, moves.hips?.[2]);
    at('shin' + s, kn[0], kn[1], kz + 0.01 * H);
    // quadrupeds name their front legs as arms: the template decides which joints exist
  }
  if (m.tailTip && J('tail_end')) {
    const t = m.tailTip, tz = zAt(t[0], t[1], J('tail_end').p.z);
    // the tip marker is seen from the front; the tail's far end is usually behind: the back-most surface there
    let back = Infinity;
    for (let i = 0; i < n; i++) if (Math.abs(pts[i * 3] - t[0]) < 0.02 * H && Math.abs(pts[i * 3 + 1] - t[1]) < 0.02 * H) back = Math.min(back, pts[i * 3 + 2]);
    const end = [t[0], t[1], Number.isFinite(back) ? back + 0.01 * H : tz];
    const base = J('tail').p;
    at('tail_end', ...end);
    at('tail1', base.x + (end[0] - base.x) / 3, base.y + (end[1] - base.y) / 3, base.z + (end[2] - base.z) / 3);
    at('tail2', base.x + (end[0] - base.x) * 2 / 3, base.y + (end[1] - base.y) * 2 / 3, base.z + (end[2] - base.z) * 2 / 3);
  }
  return setJoints(moves, { mirror: false });
}

function joint(name) {
  need(draft, 'No rig in progress. Start one with startRig({template}).');
  const j = draft.joints.find(x => x.name === name) || draft.joints.find(x => x.name.toLowerCase() === String(name).toLowerCase());
  need(j, `Unknown joint "${name}". Joints: ${draft.joints.map(x => x.name).join(', ')}`);
  return j;
}
/** Run fn() with the draft's prop parts tinted purple on the model (for renders). */
export function withPropTint(fn, select = null) {
  const d = draft;
  const extra = select && d ? selectVerts(d.geo, d.CF, select) : null;
  if (!d || (!d.props.length && !extra)) return fn();
  const all = new Set(); for (const p of d.props) for (const v of p.verts) all.add(v);
  const saved = [];
  for (const part of d.geo.parts) {
    const m = part.mesh, col = new Float32Array(part.count * 3);
    for (let i = 0; i < part.count; i++) col.set(extra?.has(part.weld[i]) ? [1, 0.55, 0.15] : all.has(part.weld[i]) ? [0.75, 0.45, 1] : [1, 1, 1], i * 3);
    const had = m.geometry.getAttribute('color');
    m.geometry.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const mats = Array.isArray(m.material) ? m.material : [m.material];
    saved.push([m, had, mats.map(x => x.vertexColors)]);
    mats.forEach(x => { x.vertexColors = true; x.needsUpdate = true; });
  }
  try { return fn(); } finally {
    for (const [m, had, vc] of saved) {
      if (had) m.geometry.setAttribute('color', had); else m.geometry.deleteAttribute('color');
      (Array.isArray(m.material) ? m.material : [m.material]).forEach((x, i) => { x.vertexColors = vc[i]; x.needsUpdate = true; });
    }
  }
}

/** A coordinate grid around the draft's model (character space), for shots.js renders. */
export function draftGrid(d = draft) {
  need(d, 'No rig in progress');
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < d.pts.length; i += 3) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], d.pts[i + k]); mx[k] = Math.max(mx[k], d.pts[i + k]); }
  const step = d.H > 4 ? 0.5 : d.H > 1.2 ? 0.1 : 0.05;
  return { toRoot: c => d.CF.toRoot(c), min: mn, max: mx, step };
}
export function jointList() {
  need(draft, 'No rig in progress. Start one with startRig({template}).');
  return {
    template: draft.template, facing: draft.facing, height: r3(draft.H),
    space: 'character space: +x right, +y up from the floor, +z forward (metres)',
    joints: draft.joints.map(j => ({ name: j.name, parent: j.parent, tip: j.end || undefined, at: j.p.toArray().map(r3), about: jointHint(j.name) || undefined })),
  };
}
const mirrorName = n => n.replace(/L(?=$|_)/, '\u0000').replace(/R(?=$|_)/, 'L').replace('\u0000', 'R');

/** Move joints: { name: [x, y, z] }. mirror (default true) moves the other side's twin too. */
export function setJoints(moves, { mirror = true } = {}) {
  need(moves && typeof moves === 'object', 'setJoints takes { jointName: [x, y, z] }');
  for (const [name, at] of Object.entries(moves)) {
    need(Array.isArray(at) && at.length === 3 && at.every(Number.isFinite), `${name}: give [x, y, z] in metres`);
    const j = joint(name);
    j.p.set(...at);
    if (mirror) {
      const twin = draft.joints.find(x => x.name === mirrorName(j.name) && x !== j);
      if (twin) twin.p.set(-at[0] + 2 * centreX(), at[1], at[2]);
    }
  }
  changed();
  return jointList();
}
function centreX() { const h = draft.joints.find(j => !j.parent); return h ? h.p.x : 0; }

export function addJoint({ name, parent, at, tip = false }) {
  need(draft, 'No rig in progress');
  need(/^[A-Za-z][\w.-]{0,40}$/.test(name || ''), 'Joint names: letters, digits, _ . - (start with a letter)');
  need(!draft.joints.some(j => j.name === name), `There is already a joint called ${name}`);
  const p = joint(parent);
  need(Array.isArray(at) && at.length === 3 && at.every(Number.isFinite), 'at: [x, y, z] in metres');
  if (p.end) p.end = false;  // a tip that gets a child becomes a bone
  draft.joints.push({ name, parent: p.name, end: !!tip, p: new THREE.Vector3(...at) });
  changed();
  return jointList();
}
export function removeJoint(name) {
  const j = joint(name);
  need(j.parent, 'The root joint stays; start over with another template instead');
  const gone = new Set([j.name]);
  let grew = true;
  while (grew) { grew = false; for (const x of draft.joints) if (!gone.has(x.name) && gone.has(x.parent)) { gone.add(x.name); grew = true; } }
  draft.joints = draft.joints.filter(x => !gone.has(x.name));
  changed();
  return jointList();
}

// ---------- automatic skin weights ----------
const segDist = (p, a, b) => {
  const ab = b.clone().sub(a), t = Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / Math.max(1e-12, ab.lengthSq())));
  return { d: p.distanceTo(a.clone().addScaledVector(ab, t)), t };
};
const kindOf = name => {
  if (/^tail/i.test(name)) return 'tail';
  const n = name.toLowerCase().replace(/[lr]$/, '');
  if (/^(upper_arm|forearm|hand)/.test(n)) return 'arm';
  if (/^(thigh|shin|foot|toe)/.test(n)) return 'leg';
  return 'core';
};
const sideOf = name => (/R$|R_end$/.test(name) ? 1 : /L$|L_end$/.test(name) ? -1 : 0);

/**
 * Which bones may own a vertex at all: arms and legs stay on their own side, legs below the hips,
 * arms no lower than a little under their own finger tips (so a hand hanging beside a leg can't
 * take the foot), and a tail only behind the hips.
 */
function weightRules(bones, H, cx, hips, pts = null) {
  const low = { 1: Infinity, '-1': Infinity };
  for (const b of bones) {
    const s = sideOf(b.name);
    if (s && kindOf(b.name) === 'arm') low[s] = Math.min(low[s], b.head.y, b.tail.y);
  }
  const kinds = bones.map(b => kindOf(b.name)), sides = bones.map(b => sideOf(b.name));
  // Arms hanging against the body (generated characters are often fused there): an arm bone only
  // takes skin from its own surface outward. Each arm bone's thickness is measured on its OUTER
  // half, which nothing else touches; skin further in than its inner surface is the body's.
  const radius = new Float32Array(bones.length).fill(Infinity);
  if (pts) {
    const n = pts.length / 3, step = Math.max(1, Math.floor(n / 60000)), p = new THREE.Vector3();
    const arms = bones.map((b, i) => (kinds[i] === 'arm' && sides[i] ? i : -1)).filter(i => i >= 0);
    const ds = arms.map(() => []);
    for (let v = 0; v < n; v += step) {
      p.set(pts[v * 3], pts[v * 3 + 1], pts[v * 3 + 2]);
      let best = -1, bd = Infinity;
      for (let b = 0; b < bones.length; b++) { if (bones[b].prop) continue; const d = segDist(p, bones[b].head, bones[b].tail).d; if (d < bd) { bd = d; best = b; } }
      const k = arms.indexOf(best);
      if (k < 0) continue;
      const bone = bones[best], { t } = segDist(p, bone.head, bone.tail);
      const bx = bone.head.x + t * (bone.tail.x - bone.head.x);
      if ((p.x - bx) * sides[best] > 0) ds[k].push(bd);
    }
    // a low quantile: fins, spikes and cuffs on the outer side would inflate a high one
    arms.forEach((b, k) => { if (ds[k].length >= 12) radius[b] = quantile(ds[k], 0.4) * 1.1 + 0.01 * H; });
  }
  // freed arms (freeArm): beside the cut, the arm's side belongs to that arm alone and the body's
  // side to anything but it — the cut is only worth making if the weights respect it
  const cuts = draft?.slices || [];
  return (b, x, y, z) => {
    if (bones[b].prop) return false;
    const s = sides[b], k = kinds[b];
    if (cuts.length) {
      const q = H * 1e-6, key = `${Math.round(x / q)},${Math.round(y / q)},${Math.round(z / q)}`;
      for (const c of cuts) {
        const sd = c.sideOf.get(key);
        if (sd === 1) return k === 'arm' && s === c.s;
        if (sd === -1 && k === 'arm' && s === c.s) return false;
      }
    }
    if (s && (x - cx) * s < -0.02 * H) return false;                 // wrong side of the body
    if (k === 'leg' && y > hips.y + 0.04 * H) return false;          // legs stay below the hips
    if (k === 'arm' && s && y < low[s] - 0.05 * H) return false;      // nothing well below the finger tips
    if (k === 'tail' && z > hips.z + 0.03 * H) return false;         // a tail stays behind
    if (k === 'arm' && s && radius[b] < Infinity) {                  // not the body's side beside a hanging arm
      const bone = bones[b], ab = bone.tail.clone().sub(bone.head);
      const t = Math.max(0, Math.min(1, ((x - bone.head.x) * ab.x + (y - bone.head.y) * ab.y + (z - bone.head.z) * ab.z) / Math.max(1e-12, ab.lengthSq())));
      const bx = bone.head.x + t * ab.x;
      if ((x - cx) * s < (bx - cx) * s - radius[b]) return false;
    }
    return true;
  };
}

/**
 * Each vertex's nearest bone it can SEE from inside the body (the straight line from the vertex to
 * the bone doesn't cross the surface — Baran & Popović's visibility test), among the bones the
 * rules allow; -1 where it sees none. Also the nearest allowed bone ignoring sight, as a fallback.
 * P, T: flat points and triangles (character space). Returns { source, dist, nearest }.
 */
function boneSources(bones, P, T, H, rules, propOwner = null) {
  const n = P.length / 3, B = bones.length;
  const source = new Int16Array(n).fill(-1), nearest = new Int16Array(n).fill(0), dist = new Float32Array(n);
  const cast = rayCaster(P, T, H);
  const p = new THREE.Vector3(), q = new THREE.Vector3();
  const d = new Float32Array(B), order = [];
  for (let v = 0; v < n; v++) {
    if (propOwner?.has(v)) { source[v] = -1; nearest[v] = propOwner.get(v); continue; }
    p.set(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]);
    order.length = 0;
    for (let b = 0; b < B; b++) { d[b] = segDist(p, bones[b].head, bones[b].tail).d; if (rules(b, p.x, p.y, p.z)) order.push(b); }
    if (!order.length) { let a = 0; for (let b = 1; b < B; b++) if (d[b] < d[a] && !bones[b].prop) a = b; nearest[v] = a; continue; }
    order.sort((a, b) => d[a] - d[b]);
    nearest[v] = order[0];
    for (let k = 0; k < Math.min(4, order.length); k++) {
      const bone = bones[order[k]];
      const ab = bone.tail.clone().sub(bone.head);
      const t = Math.max(0, Math.min(1, p.clone().sub(bone.head).dot(ab) / Math.max(1e-12, ab.lengthSq())));
      q.copy(bone.head).addScaledVector(ab, t);
      if (!cast(p, q, v)) { source[v] = order[k]; dist[v] = d[order[k]]; break; }
    }
  }
  return { source, dist, nearest };
}

const HEAT_MAX = 40000;  // vertices solved directly; denser meshes are solved on a lighter copy of themselves

/**
 * Bone heat weights (Blender's automatic weights) for every welded vertex:
 * { idx: Int16Array(W*4), w: Float32Array(W*4) } over `bones`.
 */
async function heatAutoWeights(bones, geo, pts, H, cx, hips, propOwner, onProgress = null) {
  const W = pts.length / 3, B = bones.length;
  const rules = weightRules(bones, H, cx, hips, pts);
  const skip = new Set(bones.map((b, i) => (b.prop ? i : -1)).filter(i => i >= 0));
  let P = pts, T = geo.tris, kept = null, props = propOwner;
  if (W > HEAT_MAX) {
    // a lighter copy of the surface: its vertices are a subset of the real ones
    const { MeshoptSimplifier: MS } = await import('three/addons/libs/meshopt_simplifier.module.js');
    await MS.ready;
    const want = Math.max(300, Math.floor((geo.tris.length / 3) * (HEAT_MAX / W))) * 3;
    const [res] = MS.simplify(Uint32Array.from(geo.tris), Float32Array.from(pts), 3, Math.min(want, geo.tris.length - geo.tris.length % 3), 0.05, []);
    const map = new Int32Array(W).fill(-1);
    kept = [];
    for (const v of res) if (map[v] < 0) { map[v] = kept.length; kept.push(v); }
    P = new Float32Array(kept.length * 3);
    kept.forEach((v, i) => { P[i * 3] = pts[v * 3]; P[i * 3 + 1] = pts[v * 3 + 1]; P[i * 3 + 2] = pts[v * 3 + 2]; });
    T = Int32Array.from(res, v => map[v]);
    if (propOwner?.size) { props = new Map(); kept.forEach((v, i) => { if (propOwner.has(v)) props.set(i, propOwner.get(v)); }); }
  }
  const n = P.length / 3;
  const src = boneSources(bones, P, T, H, rules, props);
  // a separate piece of mesh that sees no bone at all (a buckle, an eye) heats from its nearest one
  const comp = components(n, T), lit = new Set();
  for (let v = 0; v < n; v++) if (src.source[v] >= 0) lit.add(comp[v]);
  const pp = new THREE.Vector3();
  for (let v = 0; v < n; v++) {
    if (lit.has(comp[v]) || props?.has(v)) continue;
    src.source[v] = src.nearest[v];
    src.dist[v] = segDist(pp.set(P[v * 3], P[v * 3 + 1], P[v * 3 + 2]), bones[src.nearest[v]].head, bones[src.nearest[v]].tail).d;
  }
  // the solve runs in the background worker (js/meshworker.js); on the page if that can't start
  let sk;
  try {
    sk = await run('heat', { n, P: Float32Array.from(P), T: Int32Array.from(T), source: src.source, dist: src.dist, B, skip: [...skip], nearest: src.nearest }, { onProgress });
  } catch (e) {
    console.warn('Bone heat on the page (worker unavailable):', e.message);
    sk = boneHeat(laplacian(n, P, T), src.source, src.dist, B, skip, src.nearest);
  }
  // heat leaks through skin that's fused together (an arm resting on the body); the same rules
  // that choose the sources trim what leaked across them
  for (let v = 0; v < n; v++) {
    let s = 0;
    for (let k = 0; k < 4; k++) {
      const b = sk.idx[v * 4 + k];
      if (sk.w[v * 4 + k] > 0 && b !== src.source[v] && !rules(b, P[v * 3], P[v * 3 + 1], P[v * 3 + 2])) sk.w[v * 4 + k] = 0;
      s += sk.w[v * 4 + k];
    }
    if (s > 1e-6) for (let k = 0; k < 4; k++) sk.w[v * 4 + k] /= s;
    else { sk.idx[v * 4] = src.source[v] >= 0 ? src.source[v] : src.nearest[v]; sk.w[v * 4] = 1; for (let k = 1; k < 4; k++) sk.w[v * 4 + k] = 0; }
  }
  if (kept) {
    const spread = spreadAlongSurface(W, pts, geo.nbr, kept, sk);
    // the few vertices no kept vertex reaches (tiny loose pieces): their nearest allowed bone
    const p = new THREE.Vector3();
    for (let v = 0; v < W; v++) {
      if (spread.reached[v]) continue;
      p.set(pts[v * 3], pts[v * 3 + 1], pts[v * 3 + 2]);
      let best = -1, bd = Infinity;
      for (let b = 0; b < B; b++) { if (!rules(b, p.x, p.y, p.z)) continue; const dd = segDist(p, bones[b].head, bones[b].tail).d; if (dd < bd) { bd = dd; best = b; } }
      spread.idx[v * 4] = Math.max(0, best); spread.w[v * 4] = 1;
    }
    sk = { idx: spread.idx, w: spread.w };
  }
  // loose pieces (a helmet, a pauldron, a shield standing apart): one blend of weights for the
  // whole piece, so it moves as the solid thing it is instead of bending with the skin under it
  {
    const comp = components(W, geo.tris), size = new Map(), ext = new Map();
    for (let v = 0; v < W; v++) {
      size.set(comp[v], (size.get(comp[v]) || 0) + 1);
      let e = ext.get(comp[v]); if (!e) ext.set(comp[v], e = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity]);
      for (let k = 0; k < 3; k++) { e[k * 2] = Math.min(e[k * 2], pts[v * 3 + k]); e[k * 2 + 1] = Math.max(e[k * 2 + 1], pts[v * 3 + k]); }
    }
    // an arm that freeArm cut loose all the way round still bends at its joints
    const long = new Set();
    for (const c of draft?.slices || []) for (let v = 0; v < W; v++) {
      if (c.sideOf.get(posKey(pts, v, H)) !== 1) continue;
      const e = ext.get(comp[v]); if (Math.max(e[1] - e[0], e[3] - e[2], e[5] - e[4]) > 0.15 * H) long.add(comp[v]);
    }
    // a long, thin piece (a sleeve, a forearm and hand modelled apart from the shirt, a finger)
    // runs across joints and has to bend at them: it keeps its own weights
    for (const [c, e] of ext) {
      const dims = [e[1] - e[0], e[3] - e[2], e[5] - e[4]].sort((a, b) => b - a);
      if (dims[0] > 0.08 * H && dims[0] > 2 * dims[1]) long.add(c);
    }
    const avg = new Map();
    for (let v = 0; v < W; v++) {
      const c = comp[v];
      if (size.get(c) >= 0.15 * W || size.get(c) < 4 || propOwner?.has(v) || long.has(c)) continue;
      let m = avg.get(c); if (!m) avg.set(c, m = new Map());
      for (let k = 0; k < 4; k++) { const x = sk.w[v * 4 + k]; if (x > 0) m.set(sk.idx[v * 4 + k], (m.get(sk.idx[v * 4 + k]) || 0) + x); }
    }
    const top = new Map([...avg].map(([c, m]) => {
      const t = [...m].sort((a, b) => b[1] - a[1]).slice(0, 4), s2 = t.reduce((a, [, x]) => a + x, 0) || 1;
      return [c, t.map(([b, x]) => [b, x / s2])];
    }));
    for (let v = 0; v < W; v++) {
      const t = top.get(comp[v]);
      if (!t || propOwner?.has(v)) continue;
      for (let k = 0; k < 4; k++) { sk.idx[v * 4 + k] = t[k] ? t[k][0] : 0; sk.w[v * 4 + k] = t[k] ? t[k][1] : 0; }
    }
  }
  // props ride rigidly on their own bone
  if (propOwner) for (const [v, bi] of propOwner) { for (let k = 0; k < 4; k++) { sk.idx[v * 4 + k] = k ? 0 : bi; sk.w[v * 4 + k] = k ? 0 : 1; } }
  return sk;
}

/**
 * The older, quicker method: { idx, w } with each vertex owned rigidly by its nearest visible bone,
 * then soft blends across each joint. bindRig({method: 'nearest'}).
 */
function autoWeights(bones, pts, H, cx, hipsY, propOwner, tris, hipsZ = 0) {
  const W = pts.length / 3, B = bones.length;
  const idx = new Int16Array(W * 4), w = new Float32Array(W * 4);
  const p = new THREE.Vector3();
  // 1. Euclidean distance from every vertex to every bone segment
  const eu = Array.from({ length: B }, () => new Float32Array(W));
  for (let v = 0; v < W; v++) {
    p.set(pts[v * 3], pts[v * 3 + 1], pts[v * 3 + 2]);
    for (let b = 0; b < B; b++) eu[b][v] = segDist(p, bones[b].head, bones[b].tail).d;
  }
  const rule = weightRules(bones, H, cx, { y: hipsY, z: hipsZ }, pts);
  const allowed = (b, v) => rule(b, pts[v * 3], pts[v * 3 + 1], pts[v * 3 + 2]);
  // 2. each vertex to the nearest bone it can SEE from inside the body: the straight line from the
  //    vertex to the bone must not cross the surface. That keeps an arm hanging beside a wide belly,
  //    or a fist resting on a thigh, from taking the skin it touches (Baran & Popović's visibility test).
  const cast = rayCaster(pts, tris, H);
  const owner = new Int16Array(W);
  const order = new Int32Array(B);
  const q = new THREE.Vector3();
  for (let v = 0; v < W; v++) {
    if (propOwner?.has(v)) { owner[v] = propOwner.get(v); continue; }
    let n = 0;
    for (let b = 0; b < B; b++) if (allowed(b, v)) order[n++] = b;
    const cand = Array.from(order.subarray(0, n)).sort((a, b) => eu[a][v] - eu[b][v]);
    let pick = -1;
    p.set(pts[v * 3], pts[v * 3 + 1], pts[v * 3 + 2]);
    for (let k = 0; k < Math.min(4, cand.length); k++) {
      const bone = bones[cand[k]];
      const ab = bone.tail.clone().sub(bone.head);
      const t = Math.max(0, Math.min(1, p.clone().sub(bone.head).dot(ab) / Math.max(1e-12, ab.lengthSq())));
      q.copy(bone.head).addScaledVector(ab, t);
      if (!cast(p, q, v)) { pick = cand[k]; break; }
    }
    if (pick < 0) pick = cand.length ? cand[0] : (() => { let a = 0; for (let b = 1; b < B; b++) if (eu[b][v] < eu[a][v]) a = b; return a; })();
    owner[v] = pick;
  }
  // soft joints: blend parent and child across each joint, by distance along the child bone
  const blend = new Float32Array(W).fill(-1);  // child-weight where a blend applies
  const partner = new Int16Array(W).fill(-1);
  for (let c = 0; c < B; c++) {
    const child = bones[c], par = child.parentBone;
    if (!par || child.prop || par.prop) continue;
    const pi = bones.indexOf(par);
    const dir = child.tail.clone().sub(child.head);
    const len = dir.length(); dir.normalize();
    const r = 0.3 * Math.min(len, par.head.distanceTo(par.tail)) + 1e-6;
    const cs = sideOf(child.name);
    for (let v = 0; v < W; v++) {
      if (owner[v] !== c && owner[v] !== pi) continue;
      p.set(pts[v * 3], pts[v * 3 + 1], pts[v * 3 + 2]);
      if (cs && (p.x - cx) * cs < -0.01 * H) continue;  // never across the middle
      const s = p.clone().sub(child.head).dot(dir);
      if (Math.abs(s) >= r) continue;
      if (p.distanceTo(child.head) > 3 * r + len * 0.5) continue;
      const x = (s + r) / (2 * r), wc = x * x * (3 - 2 * x);
      owner[v] = c; partner[v] = pi; blend[v] = wc;  // child weight wc, parent 1 - wc
    }
  }
  for (let v = 0; v < W; v++) {
    idx[v * 4] = owner[v]; w[v * 4] = 1;
    if (blend[v] >= 0 && partner[v] >= 0) {
      w[v * 4] = blend[v]; idx[v * 4 + 1] = partner[v]; w[v * 4 + 1] = 1 - blend[v];
    }
  }
  return { idx, w };
}

// Does the segment from vertex `from` (index v) to point `to` cross the surface? A uniform grid
// of triangles, walked cell by cell (Amanatides & Woo), with Möller–Trumbore tests.
function rayCaster(pts, tris, H) {
  const cell = H / 48;
  let mn = [Infinity, Infinity, Infinity];
  for (let i = 0; i < pts.length; i += 3) for (let k = 0; k < 3; k++) mn[k] = Math.min(mn[k], pts[i + k]);
  mn = mn.map(x => x - cell);
  const key = (x, y, z) => `${x},${y},${z}`;
  const cells = new Map();
  const T = tris.length / 3;
  for (let t = 0; t < T; t++) {
    const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
    const lo = [0, 1, 2].map(k => Math.floor((Math.min(pts[a * 3 + k], pts[b * 3 + k], pts[c * 3 + k]) - mn[k]) / cell));
    const hi = [0, 1, 2].map(k => Math.floor((Math.max(pts[a * 3 + k], pts[b * 3 + k], pts[c * 3 + k]) - mn[k]) / cell));
    for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
      const kk = key(x, y, z); let l = cells.get(kk); if (!l) cells.set(kk, l = []); l.push(t);
    }
  }
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), pv = new THREE.Vector3(), tv = new THREE.Vector3(), qv = new THREE.Vector3();
  const A = new THREE.Vector3(), Bv = new THREE.Vector3(), Cv = new THREE.Vector3();
  const hit = (o, dir, maxT, t, vtx) => {
    const a = tris[t * 3], b = tris[t * 3 + 1], c = tris[t * 3 + 2];
    if (a === vtx || b === vtx || c === vtx) return false;  // the vertex's own faces
    A.fromArray(pts, a * 3); Bv.fromArray(pts, b * 3); Cv.fromArray(pts, c * 3);
    e1.subVectors(Bv, A); e2.subVectors(Cv, A); pv.crossVectors(dir, e2);
    const det = e1.dot(pv);
    if (Math.abs(det) < 1e-12) return false;
    const inv = 1 / det; tv.subVectors(o, A);
    const u = tv.dot(pv) * inv; if (u < 0 || u > 1) return false;
    qv.crossVectors(tv, e1);
    const w = dir.dot(qv) * inv; if (w < 0 || u + w > 1) return false;
    const d = e2.dot(qv) * inv;
    return d > 0.02 * maxT && d < maxT * 0.995;
  };
  const dir = new THREE.Vector3();
  return (from, to, vtx) => {
    dir.subVectors(to, from);
    const len = dir.length();
    if (len < 1e-9) return false;
    dir.multiplyScalar(1 / len);
    const pos = [0, 1, 2].map(k => (from.getComponent(k) - mn[k]) / cell);
    const c = pos.map(Math.floor);
    const end = [0, 1, 2].map(k => Math.floor((to.getComponent(k) - mn[k]) / cell));
    const step = [0, 1, 2].map(k => (dir.getComponent(k) > 0 ? 1 : -1));
    const tMax = [0, 1, 2].map(k => { const dk = dir.getComponent(k); if (Math.abs(dk) < 1e-12) return Infinity; const nb = c[k] + (dk > 0 ? 1 : 0); return ((nb - pos[k]) * cell) / dk; });
    const tDelta = [0, 1, 2].map(k => { const dk = Math.abs(dir.getComponent(k)); return dk < 1e-12 ? Infinity : cell / dk; });
    const seen = new Set();
    for (let guard = 0; guard < 512; guard++) {
      const l = cells.get(key(c[0], c[1], c[2]));
      if (l) for (const t of l) { if (seen.has(t)) continue; seen.add(t); if (hit(from, dir, len, t, vtx)) return true; }
      if (c[0] === end[0] && c[1] === end[1] && c[2] === end[2]) break;
      const k = tMax[0] < tMax[1] ? (tMax[0] < tMax[2] ? 0 : 2) : (tMax[1] < tMax[2] ? 1 : 2);
      if (tMax[k] > len) break;
      c[k] += step[k]; tMax[k] += tDelta[k];
    }
    return false;
  };
}

// Laplacian smoothing of weights along the mesh, a few rings around borders (props excluded)
function smoothWeights(sk, nbr, iterations = 2, frozen = null) {
  const W = nbr.length;
  for (let it = 0; it < iterations; it++) {
    const next = [];
    for (let v = 0; v < W; v++) {
      if (frozen?.has(v)) continue;
      const own = sk.idx[v * 4];
      let border = false;
      for (const u of nbr[v]) if (sk.idx[u * 4] !== own || sk.w[u * 4] < 0.999) { border = true; break; }
      if (!border) continue;
      const acc = new Map();
      const add = (u, f) => { for (let k = 0; k < 4; k++) { const wt = sk.w[u * 4 + k]; if (wt > 0) acc.set(sk.idx[u * 4 + k], (acc.get(sk.idx[u * 4 + k]) || 0) + wt * f); } };
      add(v, 1);
      for (const u of nbr[v]) if (!frozen?.has(u)) add(u, 1 / Math.max(1, nbr[v].length));
      next.push([v, acc]);
    }
    for (const [v, acc] of next) writeTop4(sk, v, acc);
  }
}
function writeTop4(sk, v, acc) {
  const top = [...acc].sort((a, b) => b[1] - a[1]).slice(0, 4);
  const sum = top.reduce((s, [, x]) => s + x, 0) || 1;
  for (let k = 0; k < 4; k++) {
    sk.idx[v * 4 + k] = top[k] ? top[k][0] : 0;
    sk.w[v * 4 + k] = top[k] ? top[k][1] / sum : 0;
  }
}

// ---------- selecting vertices (props, painting) ----------
/**
 * sel: { sphere: {center, radius} } | { box: {min, max} } | { capsule: {a, b, radius} } | { piece: [x,y,z] }
 *      with optional { minus: <another selection> }. Character space. Returns a Set of welded ids.
 */
function selectVerts(geo, CF, sel) {
  need(sel && typeof sel === 'object', 'select: { sphere: {center, radius} } | { box: {min, max} } | { capsule: {a, b, radius} } | { piece: [x,y,z] } | { any: [several of these] }, each with optional minus');
  const W = geo.W, out = new Set(), p = new THREE.Vector3();
  const at = i => CF.toChar(p.set(geo.welded[i * 3], geo.welded[i * 3 + 1], geo.welded[i * 3 + 2]));
  const vec = (a, what) => { need(Array.isArray(a) && a.length === 3 && a.every(Number.isFinite), `${what} must be [x, y, z]`); return new THREE.Vector3(...a); };
  if (sel.sphere) {
    const c = vec(sel.sphere.center, 'sphere.center'), r = +sel.sphere.radius;
    need(r > 0, 'sphere.radius must be > 0');
    for (let i = 0; i < W; i++) if (at(i).distanceTo(c) <= r) out.add(i);
  } else if (sel.box) {
    const b = new THREE.Box3(vec(sel.box.min, 'box.min'), vec(sel.box.max, 'box.max'));
    for (let i = 0; i < W; i++) if (b.containsPoint(at(i))) out.add(i);
  } else if (sel.capsule) {
    const a = vec(sel.capsule.a, 'capsule.a'), b = vec(sel.capsule.b, 'capsule.b'), r = +sel.capsule.radius;
    need(r > 0, 'capsule.radius must be > 0');
    for (let i = 0; i < W; i++) if (segDist(at(i).clone(), a, b).d <= r) out.add(i);
  } else if (sel.piece) {
    // the connected piece of mesh nearest the point
    const c = vec(sel.piece, 'piece');
    let start = -1, bd = Infinity;
    for (let i = 0; i < W; i++) { const d = at(i).distanceTo(c); if (d < bd) { bd = d; start = i; } }
    const stack = [start]; out.add(start);
    while (stack.length) { const v = stack.pop(); for (const u of geo.nbr[v]) if (!out.has(u)) { out.add(u); stack.push(u); } }
  } else if (Array.isArray(sel.any)) {
    for (const part of sel.any) for (const i of selectVerts(geo, CF, part)) out.add(i);
  } else if (sel.ids) {
    for (const i of sel.ids) if (i >= 0 && i < W) out.add(i);
  } else throw new Error('select needs sphere, box, capsule or piece');
  if (sel.minus) for (const i of selectVerts(geo, CF, sel.minus)) out.delete(i);
  return out;
}

// ---------- prop bones ----------
/** Grow a prop selection along the prop: neighbours that sit within the prop's own thickness at
 * that point of its length (plus a little past either end) join it — so a pommel or a handle end
 * the selection just missed comes along, but the hand and body beside it don't. */
function growProp(geo, CF, verts) {
  const P = i => CF.toChar(new THREE.Vector3(geo.welded[i * 3], geo.welded[i * 3 + 1], geo.welded[i * 3 + 2]));
  const list = [...verts].map(P);
  const c = list.reduce((a, x) => a.add(x), new THREE.Vector3()).multiplyScalar(1 / list.length);
  const cov = [0, 0, 0, 0, 0, 0];
  for (const x of list) { const d = x.clone().sub(c); cov[0] += d.x * d.x; cov[1] += d.x * d.y; cov[2] += d.x * d.z; cov[3] += d.y * d.y; cov[4] += d.y * d.z; cov[5] += d.z * d.z; }
  let a = new THREE.Vector3(1, 1, 1).normalize();
  for (let k = 0; k < 30; k++) a = new THREE.Vector3(cov[0] * a.x + cov[1] * a.y + cov[2] * a.z, cov[1] * a.x + cov[3] * a.y + cov[4] * a.z, cov[2] * a.x + cov[4] * a.y + cov[5] * a.z).normalize();
  const ts = list.map(x => x.clone().sub(c).dot(a));
  const lo = Math.min(...ts), hi = Math.max(...ts), L = Math.max(1e-6, hi - lo), N = 24;
  const slice = t => Math.max(0, Math.min(N - 1, Math.floor(((t - lo) / L) * N)));
  const rad = new Float32Array(N);
  list.forEach((x, i) => { const r = x.clone().sub(c).addScaledVector(a, -ts[i]).length(); const k = slice(ts[i]); rad[k] = Math.max(rad[k], r); });
  for (let k = 1; k < N; k++) if (!rad[k]) rad[k] = rad[k - 1];
  for (let k = N - 2; k >= 0; k--) if (!rad[k]) rad[k] = rad[k + 1];
  const out = new Set(verts), queue = [...verts];
  while (queue.length) {
    const v = queue.pop();
    for (const u of geo.nbr[v]) {
      if (out.has(u)) continue;
      const x = P(u), t = x.clone().sub(c).dot(a);
      if (t < lo - 0.15 * L || t > hi + 0.15 * L) continue;
      const k = slice(t), allow = Math.max(rad[Math.max(0, k - 1)], rad[k], rad[Math.min(N - 1, k + 1)]) * 1.3;
      if (x.clone().sub(c).addScaledVector(a, -t).length() > allow) continue;
      out.add(u); queue.push(u);
    }
  }
  return out;
}

function propAxis(geo, CF, verts, grip) {
  // principal axis of the selected points; the bone runs from the grip along it to the far end
  const P = [...verts].map(i => CF.toChar(new THREE.Vector3(geo.welded[i * 3], geo.welded[i * 3 + 1], geo.welded[i * 3 + 2])));
  const c = P.reduce((s, x) => s.add(x), new THREE.Vector3()).multiplyScalar(1 / P.length);
  const cov = [0, 0, 0, 0, 0, 0];
  for (const x of P) { const d = x.clone().sub(c); cov[0] += d.x * d.x; cov[1] += d.x * d.y; cov[2] += d.x * d.z; cov[3] += d.y * d.y; cov[4] += d.y * d.z; cov[5] += d.z * d.z; }
  let a = new THREE.Vector3(1, 1, 1).normalize();
  for (let k = 0; k < 30; k++) {  // power iteration
    a = new THREE.Vector3(cov[0] * a.x + cov[1] * a.y + cov[2] * a.z, cov[1] * a.x + cov[3] * a.y + cov[4] * a.z, cov[2] * a.x + cov[4] * a.y + cov[5] * a.z).normalize();
  }
  const g = grip ? grip.clone() : c.clone();
  const tg = g.clone().sub(c).dot(a);
  const ts = P.map(x => x.clone().sub(c).dot(a));
  const lo = Math.min(...ts), hi = Math.max(...ts);
  const head = c.clone().addScaledVector(a, Math.max(lo, Math.min(hi, tg)));
  const tail = c.clone().addScaledVector(a, Math.abs(hi - tg) >= Math.abs(lo - tg) ? hi : lo);
  return { head, tail, count: P.length };
}

/** In a draft rig: make a prop bone under `parent` that owns the selected vertices rigidly. */
export function draftProp({ name = 'prop', parent, select, grow = true, hold = null, holdAt = null }) {
  need(draft, 'No rig in progress. On a model that is already rigged, use addPropBone.');
  const par = joint(parent);
  need(!par.end, `${parent} is a tip; pick a bone (for a weapon, the hand)`);
  let verts = selectVerts(draft.geo, draft.CF, select);
  if (grow && verts.size >= 3) verts = growProp(draft.geo, draft.CF, verts);
  need(verts.size >= 3, 'The selection caught no part of the model; check the coordinates (character space)');
  need(verts.size < draft.geo.W * 0.6, `The selection caught ${Math.round(verts.size / draft.geo.W * 100)}% of the model — too much for a prop. If the prop is fused to the body, select it with a box, sphere or capsule instead of piece`);
  // put it in the hand first: a lantern or bag standing beside the character hangs from the fist
  let grip = par.p, moved = null;
  if (hold || holdAt) {
    need(!hold || hold === 'hang', 'hold: "hang" (the top of the prop goes into the fist; it hangs below) — or give holdAt: [x,y,z], the point of the prop to put in the fist');
    const tipJ = draft.joints.find(j => j.parent === par.name);
    const fist = tipJ ? par.p.clone().lerp(tipJ.p, 0.45) : par.p.clone();
    let grab;
    if (Array.isArray(holdAt)) { need(holdAt.length === 3 && holdAt.every(Number.isFinite), 'holdAt must be [x, y, z]'); grab = new THREE.Vector3(...holdAt); }
    else {
      const P = [...verts].map(i => new THREE.Vector3(draft.pts[i * 3], draft.pts[i * 3 + 1], draft.pts[i * 3 + 2]));
      const top = Math.max(...P.map(p => p.y)), bot = Math.min(...P.map(p => p.y));
      const band = P.filter(p => p.y >= top - 0.06 * (top - bot));
      grab = band.reduce((a, p) => a.add(p), new THREE.Vector3()).multiplyScalar(1 / band.length);
      grab.y = top - Math.min(0.012 * draft.H, 0.08 * (top - bot));  // the handle's top, just inside the fingers
    }
    const delta = fist.clone().sub(grab);
    moveDraftVerts(verts, delta);
    grip = fist; moved = delta.toArray().map(r3);
  }
  const ax = propAxis(draft.geo, draft.CF, verts, grip);
  const nm = draft.joints.some(j => j.name === name) ? `${name}${draft.joints.length}` : name;
  draft.joints.push({ name: nm, parent: par.name, end: false, p: ax.head, prop: true });
  draft.joints.push({ name: `${nm}_end`, parent: nm, end: true, p: ax.tail });
  draft.props.push({ bone: nm, verts });
  changed();
  return { ok: true, bone: nm, vertices: verts.size, from: ax.head.toArray().map(r3), to: ax.tail.toArray().map(r3), ...(moved ? { moved } : {}) };
}

// ---------- changing the mesh while rigging: freeing a fused arm, moving a prop into a hand ----------
// Both edit the model's own meshes (the viewer shows the change at once), then re-read the draft's
// geometry so binding sees the new surface. Props already made keep their vertices.
function realGeo(m) { return m.userData.origGeo || m.geometry; }
function setGeo(m, g) { m.geometry = g; m.userData.origGeo = g; delete m.userData.shadeCache; }
function refreshDraftGeo() {
  const q = draft.H * 1e-5, key = (a, i) => `${Math.round(a[i * 3] / q)},${Math.round(a[i * 3 + 1] / q)},${Math.round(a[i * 3 + 2] / q)}`;
  const props = draft.props.map(pr => ({ ...pr, keys: new Set([...pr.verts].map(i => key(draft.geo.welded, i))) }));
  const geo = gatherGeometry(draft.root);
  const pts = new Float32Array(geo.W * 3), v = new THREE.Vector3();
  for (let i = 0; i < geo.W; i++) {
    const c = draft.CF.toChar(v.set(geo.welded[i * 3], geo.welded[i * 3 + 1], geo.welded[i * 3 + 2]));
    pts[i * 3] = c.x; pts[i * 3 + 1] = c.y; pts[i * 3 + 2] = c.z;
  }
  draft.geo = geo; draft.pts = pts;
  draft.props = props.map(({ keys, ...pr }) => { const verts = new Set(); for (let i = 0; i < geo.W; i++) if (keys.has(key(geo.welded, i))) verts.add(i); return { ...pr, verts }; });
}
const rootDir = c => draft.CF.toRoot(c).sub(draft.CF.toRoot(new THREE.Vector3()));  // a character-space direction in root space

/**
 * Free an arm that the model has fused to its body (a sleeve grown into the robe, an arm resting
 * on the side): the surface is cut along the crease between them, from the armpit down, and both
 * sides are closed, so the arm can be lifted without dragging the body's skin along. Run it on
 * the draft, after the joints are in place and before binding. side: 'L' | 'R'; from: where the
 * cut starts, as a fraction down the upper arm (0.35).
 */
export function freeArm({ side = 'R', from = 0.35 } = {}) {
  need(draft, 'Place a skeleton first (startRig); free the arm before binding');
  side = /^l/i.test(String(side)) ? 'L' : 'R';
  const s = side === 'R' ? 1 : -1, sideName = side === 'R' ? 'right' : 'left';
  const J = n => draft.joints.find(j => j.name === n)?.p;
  const sh = J(`upper_arm${side}`), el = J(`forearm${side}`), wr = J(`hand${side}`), tip = J(`hand${side}_end`);
  need(sh && el && wr && tip, `This skeleton has no ${sideName} arm (upper_arm${side} … hand${side}_end)`);
  need(!draft.slices?.some(x => x.side === side), `The ${sideName} arm is already freed (undo it with restoreArm first)`);
  need(!draft.geo.parts.some(p => p.skinned), 'Free the arm on the model before it is rigged (this one is already skinned)');
  const { H } = draft;
  const solid = solidDepth(draft.pts, draft.geo.tris, H, 140) || solidDepth(draft.pts, draft.geo.tris, H, 90);
  need(solid, 'Couldn\'t tell the inside of this model from the outside (its surface has holes), so there is no crease to cut along');
  const cell = solid.cell, cx = centreX();
  // the solid's run along z through (x, y) around z: [lo, hi], or null where it's empty
  const run = (x, y, z) => {
    let z0 = z;
    if (!solid.depthAt(x, y, z0)) { z0 = [z - cell, z + cell, z - 2 * cell, z + 2 * cell].find(t => solid.depthAt(x, y, t)); if (z0 === undefined) return null; }
    let lo = z0, hi = z0;
    while (solid.depthAt(x, y, lo - cell)) lo -= cell;
    while (solid.depthAt(x, y, hi + cell)) hi += cell;
    return [lo - cell / 2, hi + cell / 2];
  };
  // points down the arm, from where the cut starts to the finger tips
  const start = sh.clone().lerp(el, Math.max(0, Math.min(0.9, from)));
  const path = [start, el, wr, tip], lens = [0];
  for (let k = 1; k < path.length; k++) lens.push(lens[k - 1] + path[k].distanceTo(path[k - 1]));
  const along = f => { const t = f * lens[lens.length - 1]; let k = 1; while (k < lens.length - 1 && lens[k] < t) k++; return path[k - 1].clone().lerp(path[k], (t - lens[k - 1]) / Math.max(1e-9, lens[k] - lens[k - 1])); };
  const d = tip.clone().sub(start).setZ(0).normalize();
  const lat = new THREE.Vector3(d.y, -d.x, 0); if (lat.x * s < 0) lat.negate();
  // at each point, walk from the arm's middle toward the body: the crease is where the solid is
  // thinnest front-to-back (two round shapes meeting), or an empty gap if they don't touch there
  const N = 18, samples = [];
  for (let i = 0; i < N; i++) {
    const Q = along(i / (N - 1));
    const own = run(Q.x, Q.y, Q.z);
    if (!own) continue;
    const reach = Math.max(3 * cell, 0.85 * Math.abs(Q.x - cx));
    const prof = [];
    for (let c = cell / 2; c <= reach; c += cell / 2) { const r = run(Q.x - lat.x * c, Q.y - lat.y * c, Q.z); prof.push([c, r ? r[1] - r[0] : 0]); }
    if (!prof.length) continue;
    const gap = prof.findIndex(([, t]) => t === 0);
    let crease, fused;
    if (gap >= 0) {
      let e = gap; while (e + 1 < prof.length && prof[e + 1][1] === 0) e++;
      crease = (prof[gap][0] + prof[e][0]) / 2;
      // a gap at the joint's depth, but the sleeve may still touch the body further front or back
      const x = Q.x - lat.x * crease, y = Q.y - lat.y * crease;
      fused = false;
      for (let z = own[0]; z <= own[1]; z += cell / 2) if (solid.depthAt(x, y, z)) { fused = true; break; }
    } else {
      // the thinnest place, but not the arm's own outline next to its middle
      let best = Infinity; for (const [c, t] of prof) if (c >= cell && t < best) best = t;
      const at = prof.filter(([c, t]) => c >= cell && t <= best + cell * 0.5).map(([c]) => c);
      crease = at.length ? at[Math.floor(at.length / 2)] : prof[prof.length - 1][0];
      fused = true;  // no gap anywhere between the arm and the body's middle
    }
    samples.push({ Q, c: crease, fused, z: own, half: (own[1] - own[0]) / 2 });
  }
  const glued = samples.filter(x => x.fused);
  if (!glued.length) return { ok: true, cut: false, side, note: `The ${sideName} arm is already clear of the body: nothing to cut` };
  // a straight line through the crease points (front view), refitted without stragglers
  const fit = list => {
    const P = list.map(x => new THREE.Vector2(x.Q.x - lat.x * x.c, x.Q.y - lat.y * x.c));
    const m = P.reduce((a, p) => a.add(p), new THREE.Vector2()).multiplyScalar(1 / P.length);
    let sxx = 0, sxy = 0, syy = 0; for (const p of P) { const dx = p.x - m.x, dy = p.y - m.y; sxx += dx * dx; sxy += dx * dy; syy += dy * dy; }
    const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    let e = new THREE.Vector2(Math.cos(ang), Math.sin(ang));
    if (P.length < 3 || e.x * d.x + e.y * d.y < 0.5) e = new THREE.Vector2(d.x, d.y);  // too few points, or a crooked fit: follow the arm
    if (e.x * d.x + e.y * d.y < 0) e.negate();
    const off = P.map(p => Math.abs((p.x - m.x) * -e.y + (p.y - m.y) * e.x));
    return { m, e, off };
  };
  // (only where the arm touches: a wide gap's middle says little about where the crease runs)
  const base = glued.length >= 3 ? glued : samples;
  let F = fit(base);
  const tol = 2 * cell + 0.3 * (quantile(glued.map(x => x.half), 0.5) || cell);
  const kept = base.filter((x, i) => F.off[i] <= tol);
  if (kept.length >= 3 && kept.length < base.length) F = fit(kept);
  const U = new THREE.Vector3(F.e.x, F.e.y, 0).normalize();
  const n = new THREE.Vector3(-U.y, U.x, 0); if (n.x * s < 0) n.negate();
  const zMid = glued.reduce((a, x) => a + (x.z[0] + x.z[1]) / 2, 0) / glued.length;
  const o = new THREE.Vector3(F.m.x, F.m.y, zMid);
  const V = new THREE.Vector3(0, 0, 1);
  const ua = start.clone().sub(o).dot(U);
  const zs = glued.flatMap(x => x.z);
  const vRange = [Math.min(...zs) - zMid - cell, Math.max(...zs) - zMid + cell];
  // the cut runs on past the last touching point until the plane is clear of the model across
  // the arm's whole depth — stopping inside it would leave the arm hinged there too
  const clear = u => { for (let b = vRange[0]; b <= vRange[1]; b += cell / 2) { const p = o.clone().addScaledVector(U, u).addScaledVector(V, b); if (solid.depthAt(p.x, p.y, p.z)) return false; } return true; };
  const uMax = tip.clone().sub(o).dot(U) + 0.03 * H;
  let ub = glued[glued.length - 1].Q.clone().sub(o).dot(U) + cell / 2;
  while (ub < uMax && !clear(ub)) ub += cell / 2;
  ub = Math.min(ub + cell / 2, uMax);
  const r = quantile(glued.map(x => x.half), 0.5) || 4 * cell;
  // cut each mesh (in root space)
  const cutRoot = { origin: draft.CF.toRoot(o), n: rootDir(n).normalize(), u: rootDir(U).normalize(), v: rootDir(V).normalize(), uRange: [ua, ub], vRange, gap: 0.0006 * H };
  const undo = [], done = [];
  let segments = 0, caps = 0;
  const chains = [];
  for (const part of draft.geo.parts) {
    const m = part.mesh, g0 = realGeo(m);
    const res = sliceGeometry(g0, part.M, cutRoot);
    if (!res) continue;
    const before = { geometry: m.geometry, origGeo: m.userData.origGeo, shade: m.userData.shadeCache };
    setGeo(m, res.geometry);
    undo.push(() => { res.geometry.dispose(); m.geometry = before.geometry; m.userData.origGeo = before.origGeo; m.userData.shadeCache = before.shade; });
    done.push({ mesh: m, res });
    segments += res.segments; caps += res.capTriangles; chains.push(...res.chains);
  }
  const rollback = note => { for (const f of undo.reverse()) f(); return { ok: true, cut: false, side, note }; };
  if (!segments) return rollback(`Nothing to cut along the ${sideName} arm's crease`);
  // a clean cut is one loop round the arm's inner side, open only at the armpit (where the arm
  // stays on); if it also stops somewhere else, something sits in the way (a shield, a cape,
  // a hand on a hip) and the arm would stay hinged there too: leave the model as it was
  const stray = chains.filter(c => !c.closed && c.ends.some(([u]) => Math.abs(u - ua) > 3 * cell));
  if (stray.length) return rollback(`The ${sideName} arm couldn't be cut cleanly (something else touches it lower down: a shield, a cape or the hand on the body). Its weights already keep the body's skin apart; for a clean cut, pose the model with the arm clear.`);
  refreshDraftGeo();
  // which skin is the arm's and which the body's, beside the cut: walk the surface from each side
  // of it (it no longer joins there), staying near the cut
  const geo = draft.geo, P = draft.pts, W = geo.W;
  const inWin = v => {
    const rx = P[v * 3] - o.x, ry = P[v * 3 + 1] - o.y, rz = P[v * 3 + 2] - o.z;
    const a = rx * U.x + ry * U.y, dn = rx * n.x + ry * n.y;
    return a >= ua - cell && a <= ub + 2 * cell && Math.abs(dn) <= 6 * r && rz >= vRange[0] - 2 * r && rz <= vRange[1] + 2 * r;
  };
  const seeds = { plus: [], minus: [], ends: new Set() };
  for (const { mesh, res } of done) {
    const part = geo.parts.find(p => p.mesh === mesh);
    for (const k of ['plus', 'minus']) for (const i of res[k]) seeds[k].push(part.weld[i]);
    for (const i of res.ends) seeds.ends.add(part.weld[i]);
  }
  const flood = list => {
    const seen = new Uint8Array(W), stack = [];
    for (const v of list) if (!seen[v] && !seeds.ends.has(v)) { seen[v] = 1; stack.push(v); }
    while (stack.length) { const v = stack.pop(); for (const u of geo.nbr[v]) if (!seen[u] && !seeds.ends.has(u) && inWin(u)) { seen[u] = 1; stack.push(u); } }
    return seen;
  };
  const A = flood(seeds.plus), B = flood(seeds.minus);
  const sideOf = new Map();
  let armN = 0, bodyN = 0;
  for (let v = 0; v < W; v++) {
    let sd = 0;
    if (A[v] && !B[v]) sd = 1;
    else if (B[v] && !A[v]) sd = -1;
    else if (A[v] && B[v]) {
      // the two sides still meet somewhere further off (a hand resting on a bag or on the skirt):
      // near the cut, which side of it a point lies on decides
      const rx = P[v * 3] - o.x, ry = P[v * 3 + 1] - o.y, a = rx * U.x + ry * U.y, dn = rx * n.x + ry * n.y;
      if (a >= ua && a <= ub) sd = dn >= 0 && dn < 3 * r ? 1 : dn < 0 && dn > -2 * r ? -1 : 0;
    }
    if (sd) { sideOf.set(posKey(P, v, H), sd); if (sd > 0) armN++; else bodyN++; }
  }
  (draft.slices ||= []).push({ side, s, sideOf, undo });
  S.dirty = true;
  changed();
  return {
    ok: true, cut: true, side, segments, capTriangles: caps,
    from: start.toArray().map(r3), to: o.clone().addScaledVector(U, ub).toArray().map(r3),
    glued: `${glued.length} of ${samples.length} points down the arm touch the body`,
    split: { arm: armN, body: bodyN },
  };
}
const posKey = (P, v, H) => { const q = H * 1e-6; return `${Math.round(P[v * 3] / q)},${Math.round(P[v * 3 + 1] / q)},${Math.round(P[v * 3 + 2] / q)}`; };

/** Undo freeArm on one side (while the draft is open). */
export function restoreArm({ side = 'R' } = {}) {
  need(draft, 'No rig in progress');
  side = /^l/i.test(String(side)) ? 'L' : 'R';
  const k = (draft.slices || []).findIndex(x => x.side === side);
  need(k >= 0, `The ${side === 'R' ? 'right' : 'left'} arm wasn't freed`);
  const [sl] = draft.slices.splice(k, 1);
  for (const f of sl.undo.reverse()) f();
  refreshDraftGeo();
  changed();
  return { ok: true, side };
}

// move welded vertices of the draft by a character-space offset, in the meshes too
function moveDraftVerts(verts, delta) {
  need(!draft.geo.parts.some(p => p.skinned), 'Moving a prop into the hand works on a model before it is rigged');
  const dr = rootDir(delta), lin = new THREE.Matrix3(), v = new THREE.Vector3();
  for (const part of draft.geo.parts) {
    const m = part.mesh, g = realGeo(m), pos = g.attributes.position;
    lin.setFromMatrix4(part.M.clone().invert());
    const dl = dr.clone().applyMatrix3(lin);
    let hit = false;
    for (let i = 0; i < part.count; i++) {
      if (!verts.has(part.weld[i])) continue;
      v.fromBufferAttribute(pos, i).add(dl); pos.setXYZ(i, v.x, v.y, v.z);
      part.pos[i * 3] += dr.x; part.pos[i * 3 + 1] += dr.y; part.pos[i * 3 + 2] += dr.z;
      hit = true;
    }
    if (!hit) continue;
    pos.needsUpdate = true;
    g.computeBoundingBox(); g.computeBoundingSphere();
    setGeo(m, g);
  }
  for (const i of verts) {
    draft.geo.welded[i * 3] += dr.x; draft.geo.welded[i * 3 + 1] += dr.y; draft.geo.welded[i * 3 + 2] += dr.z;
    draft.pts[i * 3] += delta.x; draft.pts[i * 3 + 1] += delta.y; draft.pts[i * 3 + 2] += delta.z;
  }
  S.dirty = true;
}

// ---------- binding: build the skinned model ----------
/** Build bones and skin weights from the draft; replaces the model's meshes and skeleton.
 * Existing animations are retargeted to the new skeleton where its bones can be matched. */
export async function bindRig({ smooth = 2, method = 'heat', onProgress = null } = {}) {
  need(draft, 'No rig in progress. Start one with startRig({template}).');
  const root = draft.root;
  need(root === S.currentModel, 'The model changed since the rig was started; start again');
  const { geo, CF } = draft;
  // bones (joints with children), in parent-first order
  const byName = new Map(draft.joints.map(j => [j.name, j]));
  const order = [];
  const visit = j => { order.push(j); for (const k of draft.joints) if (k.parent === j.name) visit(k); };
  draft.joints.filter(j => !j.parent).forEach(visit);
  const rootPos = j => CF.toRoot(j.p);  // root space
  const childOf = j => {
    const kids = draft.joints.filter(k => k.parent === j.name);
    if (!kids.length) return null;
    // the main child: a tip, or the one furthest along (spine over shoulders, shin over nothing)
    const pref = { hips: ['spine'], spine2: ['neck'], chest: ['neck'] }[j.name];
    return (pref && kids.find(k => pref.includes(k.name))) || kids.sort((a, b) => b.p.distanceTo(j.p) - a.p.distanceTo(j.p))[0];
  };
  // a hand with finger bones: its own bone runs from the wrist to the knuckles, not to the finger tips
  const knuckles = j => {
    const ks = draft.joints.filter(k => k.parent === j.name && /^hand_(index|middle|ring|pinky|fingers)1/.test(k.name));
    if (!ks.length) return null;
    const c = new THREE.Vector3(); ks.forEach(k => c.add(k.p)); return c.divideScalar(ks.length);
  };
  const weighted = order.filter(j => !j.end);
  const centre = draft.joints.find(j => !j.parent);
  const hipsJ = (byName.get('hips') || centre).p, hipsY = hipsJ.y;
  const bonesW = weighted.map(j => {
    const c = childOf(j), kn = knuckles(j);
    const tail = kn || (c ? c.p.clone() : j.p.clone().add(new THREE.Vector3(0, draft.H * 0.05, 0)));
    return { name: j.name, head: j.p.clone(), tail, prop: !!j.prop };
  });
  bonesW.forEach((b, i) => { const pj = byName.get(weighted[i].parent); b.parentBone = pj ? bonesW.find(x => x.name === pj.name) || null : null; });
  const propOwner = new Map();
  for (const pr of draft.props) { const bi = bonesW.findIndex(b => b.name === pr.bone); for (const v of pr.verts) propOwner.set(v, bi); }
  need(['heat', 'nearest'].includes(method), 'method: "heat" (bone heat, like Blender) or "nearest"');
  let sk;
  if (method === 'nearest') {
    sk = autoWeights(bonesW, draft.pts, draft.H, centre.p.x, hipsY, propOwner, geo.tris, hipsJ.z);
    smoothWeights(sk, geo.nbr, smooth, new Set(propOwner.keys()));
  } else sk = await heatAutoWeights(bonesW, geo, draft.pts, draft.H, centre.p.x, hipsJ, propOwner, onProgress);
  need(draft && draft.root === root, 'The rig was cancelled while binding');

  // keep the old skeleton and clips aside to retarget from
  const oldClips = usableClips(S.animClips || []);
  const old = new THREE.Group();
  const kids = [...root.children];
  const restore = restMatrices(root);
  // the bones: identity rotations, positions relative to the parent joint (root space)
  const armature = new THREE.Group(); armature.name = 'Armature';
  const boneOf = new Map();
  for (const j of order) {
    const b = new THREE.Bone(); b.name = j.name;
    const pj = byName.get(j.parent);
    b.position.copy(pj ? rootPos(j).sub(rootPos(pj)) : rootPos(j));
    (pj ? boneOf.get(pj.name) : armature).add(b);
    boneOf.set(j.name, b);
  }
  // the meshes, baked to root space, skinned
  const skinBones = order.map(j => boneOf.get(j.name));  // tips too (unweighted), so every bone has a direction
  const toSkin = weighted.map(j => order.indexOf(j));
  const meshes = [];
  for (const part of geo.parts) {
    const src = part.mesh, g = src.geometry.clone();
    for (const a of ['skinIndex', 'skinWeight', 'skinIndex1', 'skinWeight1']) if (g.attributes[a]) g.deleteAttribute(a);
    g.morphAttributes = {};
    g.setAttribute('position', new THREE.BufferAttribute(part.pos.slice(), 3));
    if (g.attributes.normal) {
      const n = g.attributes.normal, v = new THREE.Vector3(), out = new Float32Array(n.count * 3);
      const nm = new THREE.Matrix3().getNormalMatrix(part.M);
      const skin = part.skinned ? skinNormalMatrices(src, part.M) : null;
      for (let i = 0; i < n.count; i++) { v.fromBufferAttribute(n, i).applyMatrix3(skin ? skin(i) : nm).normalize(); out.set([v.x, v.y, v.z], i * 3); }
      g.setAttribute('normal', new THREE.BufferAttribute(out, 3));
    }
    if (g.attributes.tangent) g.deleteAttribute('tangent');
    const si = new Uint16Array(part.count * 4), sw = new Float32Array(part.count * 4);
    for (let i = 0; i < part.count; i++) {
      const wv = part.weld[i];
      for (let k = 0; k < 4; k++) { si[i * 4 + k] = toSkin[sk.idx[wv * 4 + k]]; sw[i * 4 + k] = sk.w[wv * 4 + k]; }
    }
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
    g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
    g.computeBoundingBox(); g.computeBoundingSphere();
    const m = new THREE.SkinnedMesh(g, src.material);
    m.name = src.name || 'mesh';
    m.castShadow = src.castShadow; m.receiveShadow = src.receiveShadow;
    meshes.push(m);
  }
  restore();
  for (const k of kids) { root.remove(k); old.add(k); }
  root.add(armature);
  for (const m of meshes) root.add(m);
  root.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(skinBones);
  for (const m of meshes) m.bind(skeleton);
  rememberRest(root);
  forgetRig(root);

  // carry the old animations over to the new skeleton
  const clips = [], dropped = [];
  if (oldClips.length) {
    old.updateMatrixWorld(true);
    for (const c of oldClips) {
      try { const f = fitClip(root, { root: old, name: 'previous rig', clips: oldClips }, c, []); f.clip.name = c.name; clips.push(f.clip); }
      catch (e) { dropped.push(`${c.name} (${e.message})`); }
    }
  }
  const summary = {
    ok: true, method, bones: skinBones.length, meshes: meshes.length, vertices: geo.W,
    props: draft.props.map(p => ({ bone: p.bone, vertices: p.verts.size })),
    animationsKept: clips.map(c => c.name), animationsDropped: dropped,
  };
  draft = null;
  S.dirty = true;
  return { summary, clips };
}

// ---------- on any skinned model: prop bones and weight painting ----------
function skinnedMeshes(root) { const out = []; root.traverse(o => { if (o.isSkinnedMesh) out.push(o); }); return out; }
function liveFrame(root) {
  const I = rigInfo(root, S.animClips);
  return { I, CF: charFrame({ fwd: I.fwd, right: I.right }, I.floor) };
}

/** Add a bone under `parent` (e.g. a hand) that moves the selected part rigidly: an axe, a sword, a shield. */
export function addPropBone({ name = 'prop', parent, select, grow = true }) {
  const root = S.currentModel;
  need(root, 'No model is open');
  const meshes = skinnedMeshes(root);
  need(meshes.length, 'This model is not rigged yet. Start a rig (startRig) and use draftProp, or rig it with Meshy first');
  const { I, CF } = liveFrame(root);
  const par = I.byName.get(parent) || [...I.byName.values()].find(b => b.name.toLowerCase() === String(parent).toLowerCase());
  need(par, `Unknown bone "${parent}". Bones: ${I.bones.map(b => b.name).join(', ')}`);
  need(!I.byName.has(name), `There is already a bone called ${name}`);
  const geo = gatherGeometry(root);
  let verts = selectVerts(geo, CF, select);
  need(verts.size >= 3, 'The selection caught no part of the model; check the coordinates (character space, as getSkeleton reports joints)');
  if (grow) verts = growProp(geo, CF, verts);
  need(verts.size < geo.W * 0.6, `The selection caught ${Math.round(verts.size / geo.W * 100)}% of the model — too much for a prop. Narrow it with a box, sphere or capsule`);
  const grip = CF.toChar(I.rest.get(par).p.clone());
  const ax = propAxis(geo, CF, verts, grip);
  const undo = restMatrices(root);
  try {
    const headW = CF.toRoot(ax.head).applyMatrix4(root.matrixWorld), tailW = CF.toRoot(ax.tail).applyMatrix4(root.matrixWorld);
    const bone = new THREE.Bone(); bone.name = name;
    bone.position.copy(headW.clone().applyMatrix4(par.matrixWorld.clone().invert()));
    par.add(bone); bone.updateMatrixWorld(true);
    const end = new THREE.Bone(); end.name = `${name}_end`;
    end.position.copy(tailW.clone().applyMatrix4(bone.matrixWorld.clone().invert()));
    bone.add(end); end.updateMatrixWorld(true);
    // extend each skeleton (shared skeletons once) with the new bones
    const done = new Map();
    for (const m of meshes) {
      if (!m.skeleton.bones.includes(par)) continue;
      let next = done.get(m.skeleton);
      if (!next) {
        const inv = b => b.matrixWorld.clone().invert().multiply(m.matrixWorld).multiply(m.bindMatrix.clone().invert());
        next = new THREE.Skeleton([...m.skeleton.bones, bone, end], [...m.skeleton.boneInverses.map(x => x.clone()), inv(bone), inv(end)]);
        done.set(m.skeleton, next);
      }
      const bi = next.bones.indexOf(bone);
      m.skeleton = next;
      const part = geo.parts.find(p => p.mesh === m);
      const si = m.geometry.attributes.skinIndex, sw = m.geometry.attributes.skinWeight;
      for (let i = 0; i < part.count; i++) {
        if (!verts.has(part.weld[i])) continue;
        si.setXYZW(i, bi, 0, 0, 0); sw.setXYZW(i, 1, 0, 0, 0);
      }
      si.needsUpdate = true; sw.needsUpdate = true;
    }
    for (const b of [bone, end]) b.userData.restLocal = { p: b.position.clone(), q: b.quaternion.clone(), s: b.scale.clone() };
  } finally { undo(); }
  forgetRig(root);
  S.dirty = true;
  return { ok: true, bone: name, parent: par.name, vertices: verts.size, from: ax.head.toArray().map(r3), to: ax.tail.toArray().map(r3) };
}

/**
 * Paint weights on a skinned model: add (amount > 0) or take away (amount < 0) influence of `bone`
 * inside a sphere (character space), with a soft falloff. mode 'smooth' evens weights out instead.
 */
export function paintWeights({ bone, center, radius, amount = 0.5, mode = 'add', ids = null }) {
  const root = S.currentModel;
  need(root, 'No model is open');
  const meshes = skinnedMeshes(root);
  need(meshes.length, 'This model is not rigged');
  const { I, CF } = liveFrame(root);
  const b = I.byName.get(bone);
  need(b || mode === 'smooth', `Unknown bone "${bone}"`);
  const geo = gatherGeometry(root);
  const c = center ? new THREE.Vector3(...center) : null;
  const sel = ids ? new Set(ids) : selectVerts(geo, CF, { sphere: { center, radius } });
  let touched = 0;
  // taking a bone away from skin that only it moved: that skin goes to the nearest other bone
  // (a bone with a child, so not a tip), or it would be left with no bone at all
  const inSkel = new Set(I.bones);
  const segs = I.bones.filter(x => x !== b).flatMap(x => {
    const kids = x.children.filter(k => inSkel.has(k));
    if (!kids.length) return [];
    const a = CF.toChar(I.rest.get(x).p.clone());
    return kids.map(k => [x, a, CF.toChar(I.rest.get(k).p.clone())]);
  });
  const nearestOther = p => { let best = null, bd = Infinity; for (const [x, a, e] of segs) { const d = segDist(p, a, e).d; if (d < bd) { bd = d; best = x; } } return best; };
  for (const m of meshes) {
    const part = geo.parts.find(p => p.mesh === m);
    const bi = b ? m.skeleton.bones.indexOf(b) : -1;
    if (b && bi < 0) continue;
    const si = m.geometry.attributes.skinIndex, sw = m.geometry.attributes.skinWeight;
    const first = new Map();
    if (mode === 'smooth') for (let i = part.count - 1; i >= 0; i--) first.set(part.weld[i], i);
    for (let i = 0; i < part.count; i++) {
      const wv = part.weld[i];
      if (!sel.has(wv)) continue;
      const p = CF.toChar(new THREE.Vector3(geo.welded[wv * 3], geo.welded[wv * 3 + 1], geo.welded[wv * 3 + 2]));
      const fall = c && radius ? Math.max(0, 1 - p.distanceTo(c) / radius) : 1;
      const acc = new Map();
      for (let k = 0; k < 4; k++) { const x = sw.getComponent(i, k); if (x > 0) acc.set(si.getComponent(i, k), x); }
      if (mode === 'smooth') {
        // average with neighbours (same mesh)
        for (const u of geo.nbr[wv]) {
          const j = first.get(u);
          if (j === undefined) continue;
          for (let k = 0; k < 4; k++) { const x = sw.getComponent(j, k); if (x > 0) acc.set(si.getComponent(j, k), (acc.get(si.getComponent(j, k)) || 0) + x * 0.25 * fall); }
        }
      } else {
        const had = acc.get(bi) || 0, now = Math.max(0, had + amount * fall);
        acc.set(bi, now);
        let rest = 0; for (const [j, x] of acc) if (j !== bi) rest += x;
        if (amount < 0 && had > now && rest < 1e-4) {
          const o = nearestOther(p), oi = o ? m.skeleton.bones.indexOf(o) : -1;
          if (oi >= 0) acc.set(oi, (acc.get(oi) || 0) + (had - now));
        }
      }
      const top = [...acc].filter(([, x]) => x > 1e-4).sort((x, y) => y[1] - x[1]).slice(0, 4);
      const sum = top.reduce((s, [, x]) => s + x, 0);
      if (!sum) continue;
      for (let k = 0; k < 4; k++) { si.setComponent(i, k, top[k] ? top[k][0] : 0); sw.setComponent(i, k, top[k] ? top[k][1] / sum : 0); }
      touched++;
    }
    si.needsUpdate = true; sw.needsUpdate = true;
  }
  S.dirty = true;
  return { ok: true, verticesChanged: touched };
}

/** How much of the model each bone moves (share of vertices it leads), for a quick sanity check. */
export function weightSummary() {
  const root = S.currentModel;
  need(root, 'No model is open');
  const out = new Map();
  let total = 0;
  for (const m of skinnedMeshes(root)) {
    const si = m.geometry.attributes.skinIndex, sw = m.geometry.attributes.skinWeight;
    for (let i = 0; i < si.count; i++) {
      let best = 0, bk = 0;
      for (let k = 0; k < 4; k++) if (sw.getComponent(i, k) > best) { best = sw.getComponent(i, k); bk = k; }
      const name = m.skeleton.bones[si.getComponent(i, bk)]?.name || '?';
      out.set(name, (out.get(name) || 0) + 1); total++;
    }
  }
  return Object.fromEntries([...out].sort((a, b) => b[1] - a[1]).map(([n, c]) => [n, `${Math.round(c / total * 1000) / 10}%`]));
}

/** Per-vertex colour of one bone's weight (for the weight view). */
export function weightColors(mesh, boneName) {
  const si = mesh.geometry.attributes.skinIndex, sw = mesh.geometry.attributes.skinWeight;
  const bi = mesh.skeleton.bones.findIndex(b => b.name === boneName);
  const col = new Float32Array(si.count * 3);
  for (let i = 0; i < si.count; i++) {
    let w = 0;
    for (let k = 0; k < 4; k++) if (si.getComponent(i, k) === bi) w += sw.getComponent(i, k);
    // dark blue (0) -> green -> yellow -> red (1)
    const c = new THREE.Color().setHSL((1 - w) * 0.66, 0.9, 0.22 + 0.33 * w);
    col.set([c.r, c.g, c.b], i * 3);
  }
  return col;
}

// ---------- checking weights: skin that follows a limb it isn't part of ----------
/**
 * For each skinned vertex, compare the bones moving it with the bone it actually sits by. A vertex
 * pulled by a limb (an arm, a leg, a tail) while it sits much closer to a different limb is a
 * stray: the right hand moving part of the right foot, say. Works on any rig.
 */
function strayScan(root) {
  const I = rigInfo(root, S.animClips);
  const CORE = new Set(['hips', 'spine', 'neck', 'head']);
  const inSkel = new Set(I.bones);
  const isCore = b => CORE.has(I.role(b)) || /shoulder/.test(I.role(b) || '') || !inSkel.has(b.parent);  // collarbones carry capes and pauldrons
  const limbOf = new Map();
  for (const b of I.bones) {
    let x = b;
    if (isCore(x)) { limbOf.set(b, 'core'); continue; }
    while (inSkel.has(x.parent) && !isCore(x.parent)) x = x.parent;
    limbOf.set(b, x.name);
  }
  const kids = b => b.children.filter(c => inSkel.has(c));
  const out = [];
  for (const m of skinnedMeshes(root)) {
    const sk = m.skeleton, si = m.geometry.attributes.skinIndex, sw = m.geometry.attributes.skinWeight, pos = m.geometry.attributes.position;
    const bw = sk.bones.map((b, k) => new THREE.Vector3().setFromMatrixPosition(sk.boneInverses[k].clone().invert()));
    const segs = sk.bones.map((b, k) => {
      const ch = kids(b).map(c => sk.bones.indexOf(c)).filter(j => j >= 0);
      return ch.length ? ch.map(j => [bw[k], bw[j]]) : [[bw[k], bw[k]]];
    });
    const dist = (k, p) => { let d = Infinity; for (const [a, b] of segs[k]) d = Math.min(d, a.equals(b) ? p.distanceTo(a) : segDist(p, a, b).d); return d; };
    const limb = sk.bones.map(b => limbOf.get(b) || 'core');
    const live = sk.bones.map(b => inSkel.has(b));
    const bm = m.bindMatrix;
    let lo = Infinity, hi = -Infinity;
    const p = new THREE.Vector3();
    for (let i = 0; i < pos.count; i += Math.max(1, pos.count >> 12)) { p.fromBufferAttribute(pos, i).applyMatrix4(bm); lo = Math.min(lo, p.y); hi = Math.max(hi, p.y); }
    const Hb = Math.max(1e-6, hi - lo);
    const d = new Float32Array(sk.bones.length);
    for (let i = 0; i < pos.count; i++) {
      let suspect = false;
      for (let k = 0; k < 4; k++) if (sw.getComponent(i, k) >= 0.15 && limb[si.getComponent(i, k)] !== 'core') { suspect = true; break; }
      if (!suspect) continue;
      p.fromBufferAttribute(pos, i).applyMatrix4(bm);
      let nb = -1;
      for (let b = 0; b < d.length; b++) { d[b] = live[b] ? dist(b, p) : Infinity; if (nb < 0 || d[b] < d[nb]) nb = b; }
      for (let k = 0; k < 4; k++) {
        const w = sw.getComponent(i, k), b = si.getComponent(i, k);
        // limb against a DIFFERENT limb only: limbs blending into the body (hips, shoulders) is normal
        if (w < 0.15 || limb[b] === 'core' || limb[nb] === 'core' || limb[b] === limb[nb]) continue;
        if (d[b] > 2 * d[nb] + 0.03 * Hb) out.push({ m, i, k, bone: b, near: nb });
      }
    }
  }
  return { I, out };
}

/** Stray skin: [{ bone, near, vertices }] — "handR moves 605 vertices that sit by footR". */
export function checkWeights() {
  const root = S.currentModel;
  need(root, 'No model is open');
  need(skinnedMeshes(root).length, 'This model is not rigged');
  const { out } = strayScan(root);
  const groups = new Map();
  for (const s of out) {
    const key = `${s.m.skeleton.bones[s.bone].name}|${s.m.skeleton.bones[s.near].name}`;
    groups.set(key, (groups.get(key) || 0) + 1);
  }
  const issues = [...groups].map(([k, n]) => { const [bone, near] = k.split('|'); return { bone, near, vertices: n }; }).sort((a, b) => b.vertices - a.vertices);
  return { ok: true, stray: out.length, issues };
}

/** Hand every stray influence to the bone the vertex actually sits by (its parent if that's a tip). */
export function fixWeights() {
  const root = S.currentModel;
  need(root, 'No model is open');
  const { I, out } = strayScan(root);
  const inSkel = new Set(I.bones);
  const touched = new Set();
  for (const s of out) {
    const bones = s.m.skeleton.bones;
    let to = bones[s.near];
    if (!to.children.some(c => inSkel.has(c)) && inSkel.has(to.parent)) to = to.parent;  // tips carry no skin
    const ti = bones.indexOf(to);
    const si = s.m.geometry.attributes.skinIndex, sw = s.m.geometry.attributes.skinWeight;
    const acc = new Map();
    for (let k = 0; k < 4; k++) { const x = sw.getComponent(s.i, k); if (x > 0) acc.set(si.getComponent(s.i, k), (acc.get(si.getComponent(s.i, k)) || 0) + x); }
    const moved = acc.get(s.bone) || 0;
    acc.delete(s.bone);
    acc.set(ti, (acc.get(ti) || 0) + moved);
    const top = [...acc].filter(([, x]) => x > 1e-4).sort((a, b) => b[1] - a[1]).slice(0, 4);
    const sum = top.reduce((t, [, x]) => t + x, 0) || 1;
    for (let k = 0; k < 4; k++) { si.setComponent(s.i, k, top[k] ? top[k][0] : 0); sw.setComponent(s.i, k, top[k] ? top[k][1] / sum : 0); }
    touched.add(s.m);
  }
  for (const m of touched) { m.geometry.attributes.skinIndex.needsUpdate = true; m.geometry.attributes.skinWeight.needsUpdate = true; }
  if (out.length) S.dirty = true;
  return { ok: true, fixed: out.length, after: checkWeights() };
}

// ---------- stretch: where an animation pulls the skin out of shape ----------
/**
 * Play `clip` (samples times) and measure how much each triangle's edges stretch against the rest
 * pose. Returns { worst, share, spots: [{ center (character space), radius, stretch, bones, at }] }:
 * worst = the largest edge stretch (1.0 = none, 2.0 = doubled), share = fraction of triangles over
 * 1.6x, spots = the worst areas (up to 3), with the bones that move them and when.
 */
export function stretchReport(clip, samples = 16) {
  const root = S.currentModel;
  need(root && clip, 'Open a rigged model and name an animation');
  const meshes = skinnedMeshes(root);
  need(meshes.length, 'This model is not rigged');
  const { CF } = liveFrame(root);
  const undo = restMatrices(root);
  const restPos = meshes.map(m => {
    const n = m.geometry.attributes.position.count, out = new Float32Array(n * 3), v = new THREE.Vector3();
    m.skeleton.update();
    for (let i = 0; i < n; i++) { m.getVertexPosition(i, v); out[i * 3] = v.x; out[i * 3 + 1] = v.y; out[i * 3 + 2] = v.z; }
    return out;
  });
  undo();
  const mixer = new THREE.AnimationMixer(root), act = mixer.clipAction(clip); act.play();
  const saved = []; root.traverse(o => { if (o.isBone) saved.push([o, o.position.clone(), o.quaternion.clone(), o.scale.clone()]); });
  const worstTri = meshes.map(m => new Float32Array((m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3));
  const worstAt = meshes.map(a => new Float32Array(worstTri[meshes.indexOf(a)].length));
  const v = new THREE.Vector3();
  try {
    for (let s2 = 0; s2 < samples; s2++) {
      const t = (clip.duration * s2) / Math.max(1, samples - 1);
      act.time = t; mixer.update(0); root.updateMatrixWorld(true);
      meshes.forEach((m, mi) => {
        m.skeleton.update();
        const g = m.geometry, n = g.attributes.position.count, ix = g.index, P = new Float32Array(n * 3), R = restPos[mi];
        for (let i = 0; i < n; i++) { m.getVertexPosition(i, v); P[i * 3] = v.x; P[i * 3 + 1] = v.y; P[i * 3 + 2] = v.z; }
        const T = worstTri[mi].length;
        for (let tr = 0; tr < T; tr++) {
          const a = ix ? ix.getX(tr * 3) : tr * 3, b = ix ? ix.getX(tr * 3 + 1) : tr * 3 + 1, c = ix ? ix.getX(tr * 3 + 2) : tr * 3 + 2;
          let w = 1;
          for (const [p, q] of [[a, b], [b, c], [c, a]]) {
            const r0 = Math.hypot(R[p * 3] - R[q * 3], R[p * 3 + 1] - R[q * 3 + 1], R[p * 3 + 2] - R[q * 3 + 2]);
            if (r0 < 1e-7) continue;
            w = Math.max(w, Math.hypot(P[p * 3] - P[q * 3], P[p * 3 + 1] - P[q * 3 + 1], P[p * 3 + 2] - P[q * 3 + 2]) / r0);
          }
          if (w > worstTri[mi][tr]) { worstTri[mi][tr] = w; worstAt[mi][tr] = t; }
        }
      });
    }
  } finally {
    mixer.stopAllAction(); mixer.uncacheRoot(root);
    for (const [o, p, q, sc] of saved) { o.position.copy(p); o.quaternion.copy(q); o.scale.copy(sc); }
    root.updateMatrixWorld(true);
  }
  // the worst triangles, gathered into spots
  const bad = [];
  let total = 0, over = 0, worst = 1;
  meshes.forEach((m, mi) => {
    const g = m.geometry, ix = g.index, si = g.attributes.skinIndex, sw = g.attributes.skinWeight, R = restPos[mi];
    worstTri[mi].forEach((w, tr) => {
      total++; worst = Math.max(worst, w);
      if (w < 1.6) return;
      over++;
      const a = ix ? ix.getX(tr * 3) : tr * 3;
      const c0 = new THREE.Vector3(R[a * 3], R[a * 3 + 1], R[a * 3 + 2]).applyMatrix4(m.matrixWorld).applyMatrix4(root.matrixWorld.clone().invert());
      const bones = new Map();
      for (let k = 0; k < 4; k++) { const x = sw.getComponent(a, k); if (x > 0.05) bones.set(m.skeleton.bones[si.getComponent(a, k)].name, x); }
      bad.push({ p: CF.toChar(c0), w, t: worstAt[mi][tr], bones });
    });
  });
  bad.sort((x, y) => y.w - x.w);
  const H = rigInfo(root, S.animClips).height, spots = [];
  for (const b of bad) {
    if (spots.length >= 3) break;
    if (spots.some(sp => sp.c.distanceTo(b.p) < 0.12 * H)) continue;
    const near = bad.filter(x => x.p.distanceTo(b.p) < 0.08 * H);
    const c = near.reduce((acc, x) => acc.add(x.p), new THREE.Vector3()).multiplyScalar(1 / near.length);
    const bw = new Map(); for (const x of near) for (const [n, w] of x.bones) bw.set(n, (bw.get(n) || 0) + w);
    spots.push({ c, radius: Math.max(0.04 * H, Math.max(...near.map(x => x.p.distanceTo(c))) * 1.2), stretch: b.w, at: b.t, bones: [...bw].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([n]) => n), count: near.length });
  }
  return { worst: r3(worst), share: r3(over / Math.max(1, total)), spots: spots.map(sp => ({ center: sp.c.toArray().map(r3), radius: r3(sp.radius), stretch: r3(sp.stretch), at: r3(sp.at), bones: sp.bones, triangles: sp.count })) };
}

/** Soften the weights in one spot (several smoothing passes), the usual cure for a stretched joint. */
export function smoothSpot({ center, radius, passes = 4 }) {
  let changed = 0;
  for (let i = 0; i < passes; i++) changed = paintWeights({ center, radius, mode: 'smooth' }).verticesChanged;
  return { ok: true, verticesChanged: changed };
}

export { describe, selectVerts, gatherGeometry, charFrame, liveFrame, solidDepth };
