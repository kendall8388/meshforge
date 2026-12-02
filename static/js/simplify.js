// Free polygon reduction, done in the browser with meshoptimizer (MIT, vendor/jsm/libs) in the
// background worker (js/meshworker.js). Edges collapse where the shape changes least, UV seams are
// kept as seams where possible, and every vertex that survives keeps its own UV, normal, skin
// weights and morph offsets — so the texture still fits with no re-bake, and a rigged, animated
// model stays rigged and animated. Optionally the textures are scaled down too.
//
// reduceModel() changes the open model in place and returns { ..., undo, commit }: the viewer shows
// the result at once; undo() puts the original back, commit() lets the old data go.
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { S } from './state.js';
import { forgetRig } from './pose.js';
import { run } from './work.js';

const need = (ok, msg) => { if (!ok) throw new Error(msg); };

function meshesOf(root) {
  const out = [];
  root.traverse(o => { if (o.isMesh && !o.userData.helper && !o.userData.bone && o.geometry?.attributes.position) out.push(o); });
  return out;
}
const realGeo = m => m.userData.origGeo || m.geometry;  // the viewer may be showing a shading variant
const triCount = g => Math.round((g.index ? g.index.count : g.attributes.position.count) / 3);

/** Triangles in the model as stored (not a shading variant). */
export function countTriangles(root = S.currentModel) {
  if (!root) return 0;
  return meshesOf(root).reduce((s, m) => s + triCount(realGeo(m)), 0);
}
/** The largest texture on the model, in pixels (0 = none). */
export function largestTexture(root = S.currentModel) {
  let px = 0;
  root?.traverse(o => {
    if (!o.isMesh) return;
    for (const m of [].concat(o.material)) for (const k of TEX_SLOTS) { const im = m?.[k]?.image; if (im) px = Math.max(px, im.width || 0, im.height || 0); }
  });
  return px;
}

// raw copy of the kept vertices of one attribute, same array type and normalisation
function subsetAttr(a, keep) {
  const is = a.itemSize, n = keep.length;
  if (a.isInterleavedBufferAttribute) {
    const src = a.data.array, stride = a.data.stride, off = a.offset;
    const out = new src.constructor(n * is);
    for (let i = 0; i < n; i++) { const b = keep[i] * stride + off; for (let c = 0; c < is; c++) out[i * is + c] = src[b + c]; }
    return new THREE.BufferAttribute(out, is, a.normalized);
  }
  const src = a.array, out = new src.constructor(n * is);
  for (let i = 0; i < n; i++) { const b = keep[i] * is; for (let c = 0; c < is; c++) out[i * is + c] = src[b + c]; }
  const r = new THREE.BufferAttribute(out, is, a.normalized);
  r.name = a.name;
  return r;
}

async function reduceGeometry(g0, ratio, minTris, onProgress) {
  let g = g0;
  if (!g.index) g = mergeVertices(g);  // a triangle soup has nothing to collapse
  const pos = g.attributes.position, n = pos.count;
  const P = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { P[i * 3] = pos.getX(i); P[i * 3 + 1] = pos.getY(i); P[i * 3 + 2] = pos.getZ(i); }
  // UVs and normals steer the collapses so the texture and shading drift as little as possible
  const uv = g.attributes.uv, nr = g.attributes.normal;
  const A = new Float32Array(n * 5);
  for (let i = 0; i < n; i++) {
    if (uv) { A[i * 5] = uv.getX(i); A[i * 5 + 1] = uv.getY(i); }
    if (nr) { A[i * 5 + 2] = nr.getX(i); A[i * 5 + 3] = nr.getY(i); A[i * 5 + 4] = nr.getZ(i); }
  }
  const W = [uv ? 0.5 : 0, uv ? 0.5 : 0, nr ? 0.15 : 0, nr ? 0.15 : 0, nr ? 0.15 : 0];
  const Wp = [uv ? 2 : 0, uv ? 2 : 0, nr ? 0.15 : 0, nr ? 0.15 : 0, nr ? 0.15 : 0];
  const idx = g.index.array;
  const groups = g.groups.length ? g.groups : [{ start: 0, count: idx.length, materialIndex: 0 }];
  const jobs = groups.map(gr => {
    const src = Uint32Array.from(idx.subarray(gr.start, gr.start + gr.count));
    return { idx: src, want: Math.max(minTris, Math.floor((src.length / 3) * ratio)) * 3 };
  });
  const res = await run('simplify', { P, A, W, Wp, groups: jobs }, { onProgress, transfer: [P.buffer, A.buffer, ...jobs.map(j => j.idx.buffer)] });
  const parts = groups.map((gr, i) => [gr, res.groups[i]]);
  // keep only the vertices still in use, renumbered in first-use order
  const map = new Int32Array(n).fill(-1), keep = [];
  for (const [, r] of parts) for (const v of r) if (map[v] < 0) { map[v] = keep.length; keep.push(v); }
  const out = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(g.attributes)) out.setAttribute(name, subsetAttr(a, keep));
  for (const [name, list] of Object.entries(g.morphAttributes || {})) out.morphAttributes[name] = list.map(a => subsetAttr(a, keep));
  out.morphTargetsRelative = g.morphTargetsRelative;
  const total = parts.reduce((s, [, r]) => s + r.length, 0);
  const I = keep.length > 65535 ? new Uint32Array(total) : new Uint16Array(total);
  let at = 0;
  for (const [gr, r] of parts) {
    const start = at;
    for (const v of r) I[at++] = map[v];
    if (g.groups.length) out.addGroup(start, r.length, gr.materialIndex);
  }
  out.setIndex(new THREE.BufferAttribute(I, 1));
  out.name = g0.name;
  out.userData = { ...g0.userData };
  out.computeBoundingBox(); out.computeBoundingSphere();
  if (g !== g0) g.dispose();
  return { geo: out, error: res.error, seams: res.seams };
}

// ---------- textures ----------
const TEX_SLOTS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'alphaMap'];
function shrinkTexture(t, max) {
  const im = t.image, w = im?.width || 0, h = im?.height || 0;
  if (!w || Math.max(w, h) <= max) return null;
  const k = max / Math.max(w, h), c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(im, 0, 0, c.width, c.height);
  const n = new THREE.CanvasTexture(c);
  for (const key of ['flipY', 'colorSpace', 'wrapS', 'wrapT', 'magFilter', 'minFilter', 'anisotropy', 'channel', 'name']) n[key] = t[key];
  n.offset.copy(t.offset); n.repeat.copy(t.repeat); n.rotation = t.rotation; n.center.copy(t.center);
  n.userData = { ...t.userData };
  n.needsUpdate = true;
  return n;
}

/**
 * Reduce the open model to about `triangles` triangles (spread over its meshes by size), in place;
 * maxTexture (e.g. 2048) also scales larger textures down. The viewer shows the result at once.
 * Returns { before, after, meshes, error, seams, textures, undo(), commit() } — error is the
 * largest shape change as a fraction of the model's size (0.01 = 1%); seams is true when texture
 * seams had to be merged to reach the target (worth a look in the preview).
 */
export async function reduceModel({ triangles, maxTexture = 0, onProgress = null } = {}) {
  const root = S.currentModel;
  need(root, 'No model is open');
  const before = countTriangles(root);
  const target = triangles ? Math.round(+triangles) : 0;
  need(!target || target >= 500, 'Aim for at least 500 triangles');
  need(target || maxTexture, 'Nothing to do: give a triangle target or a texture size');
  need(!target || target < before * 0.95, `This model already has ${before.toLocaleString('en-US')} triangles; pick a lower target`);
  const meshes = meshesOf(root);
  const undo = [];      // functions that put the original back
  const release = [];   // old data to free once the result is kept
  let worst = 0, seams = false, texCount = 0;
  if (target) {
    const ratio = target / before;
    for (let i = 0; i < meshes.length; i++) {
      const m = meshes[i], g0 = realGeo(m);
      const { geo, error, seams: s } = await reduceGeometry(g0, ratio, 4, p => onProgress?.((i + p) / meshes.length, 'Reducing'));
      worst = Math.max(worst, error); seams = seams || s;
      const old = { geometry: m.geometry, origGeo: m.userData.origGeo, shade: m.userData.shadeCache };
      delete m.userData.shadeCache;
      m.geometry = geo;
      m.userData.origGeo = geo;
      undo.push(() => { geo.dispose(); m.geometry = old.geometry; m.userData.origGeo = old.origGeo; m.userData.shadeCache = old.shade; });
      release.push(() => { if (old.geometry !== g0) old.geometry.dispose(); g0.dispose(); for (const v of Object.values(old.shade || {})) v.dispose?.(); });
    }
  }
  if (maxTexture) {
    const done = new Map();
    for (const m of meshes) for (const mat of [].concat(m.material)) {
      if (!mat) continue;
      for (const k of TEX_SLOTS) {
        const t = mat[k];
        if (!t) continue;
        if (!done.has(t)) done.set(t, shrinkTexture(t, maxTexture));
        const n = done.get(t);
        if (!n) continue;
        mat[k] = n; mat.needsUpdate = true;
        undo.push(() => { mat[k] = t; mat.needsUpdate = true; });
      }
    }
    for (const [t, n] of done) if (n) { texCount++; undo.push(() => n.dispose()); release.push(() => t.dispose()); }
  }
  forgetRig(root);
  S.dirty = true;
  return {
    ok: true, before, after: countTriangles(root), meshes: meshes.length, error: Math.round(worst * 10000) / 10000, seams, textures: texCount,
    undo() { for (const f of undo.reverse()) f(); forgetRig(root); },
    commit() { for (const f of release) f(); },
  };
}
