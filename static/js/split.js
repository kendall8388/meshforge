// Split a model into the separate objects it is made of: a generation of "an axe, a pickaxe, a bundle
// of logs and a sack" usually comes back as one mesh holding four unconnected pieces. Each piece can be
// saved as its own library model, filed under the original (source_job), ready to be added as a part
// or rigged on its own.
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { S } from './state.js';
import { errText, esc, toast } from './util.js';
import { gatherGeometry } from './rig.js';
import { components } from './heat.js';
import { jobsById, refreshJobs, unfoldGroup } from './library.js';
import { renderShots } from './shots.js';

// how close two loose pieces may be and still count as one object (fraction of the model's size)
export const GAPS = { touching: 0.004, close: 0.015, loose: 0.04 };
const COLORS = ['#ff6b6b', '#4dabf7', '#51cf66', '#fcc419', '#cc5de8', '#ff922b', '#22b8cf', '#f06595', '#94d82d', '#845ef7'];

/**
 * Find the objects in the open model.
 * gap: 'touching' | 'close' | 'loose' or a number (fraction of the model's diagonal).
 * Returns { objects: [{ index, triangles, center, size, min, max }], geo, objOf } — objOf maps a welded
 * vertex to its object. Objects are ordered left to right as seen from the front.
 */
export function findObjects(root = S.currentModel, gap = 'close') {
  if (!root) throw new Error('No model is open');
  const geo = gatherGeometry(root);
  const { welded, W, tris } = geo;
  const comp = components(W, tris);
  // islands: id -> { tris, box }
  const isl = new Map();
  for (let t = 0; t < tris.length; t += 3) {
    const c = comp[tris[t]];
    let e = isl.get(c);
    if (!e) isl.set(c, e = { id: c, tris: 0, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
    e.tris++;
    for (let k = 0; k < 3; k++) {
      const v = tris[t + k];
      for (let a = 0; a < 3; a++) { const x = welded[v * 3 + a]; if (x < e.min[a]) e.min[a] = x; if (x > e.max[a]) e.max[a] = x; }
    }
  }
  const list = [...isl.values()];
  const diag = geo.box.getSize(new THREE.Vector3()).length() || 1;
  const tol = (typeof gap === 'number' ? gap : GAPS[gap] ?? GAPS.close) * diag;
  // union-find over islands
  const idx = new Map(list.map((e, i) => [e.id, i]));
  const par = list.map((_, i) => i);
  const find = x => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
  const join = (a, b) => { a = find(a); b = find(b); if (a !== b) par[a] = b; };
  // 1) pieces within `tol` of each other: sample every triangle onto a grid of cells `tol` wide
  const cell = tol, cells = new Map();
  const key = (x, y, z) => `${x},${y},${z}`;
  const mark = (x, y, z, i) => {
    const k = key(Math.floor(x / cell), Math.floor(y / cell), Math.floor(z / cell));
    const s = cells.get(k);
    if (!s) cells.set(k, [i]); else if (!s.includes(i)) s.push(i);
  };
  const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3();
  for (let t = 0; t < tris.length; t += 3) {
    const i = idx.get(comp[tris[t]]);
    A.fromArray(welded, tris[t] * 3); B.fromArray(welded, tris[t + 1] * 3); C.fromArray(welded, tris[t + 2] * 3);
    const n = Math.min(24, Math.ceil(Math.max(A.distanceTo(B), B.distanceTo(C), C.distanceTo(A)) / cell));
    for (let u = 0; u <= n; u++) for (let v = 0; v <= n - u; v++) {
      const a = n ? u / n : 0, b = n ? v / n : 0, c = 1 - a - b;
      mark(A.x * c + B.x * a + C.x * b, A.y * c + B.y * a + C.y * b, A.z * c + B.z * a + C.z * b, i);
    }
  }
  for (const [k, s] of cells) {
    for (let j = 1; j < s.length; j++) join(s[0], s[j]);
    const [x, y, z] = k.split(',').map(Number);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      if (!dx && !dy && !dz) continue;
      const o = cells.get(key(x + dx, y + dy, z + dz));
      if (o) join(s[0], o[0]);
    }
  }
  // 2) a piece sitting inside another (eyes in a head, a cork in a bottle) belongs to it
  const vol = e => (e.max[0] - e.min[0]) * (e.max[1] - e.min[1]) * (e.max[2] - e.min[2]);
  const inside = (a, b) => {  // share of a's box inside b's box
    let v = 1;
    for (let k = 0; k < 3; k++) v *= Math.max(0, Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k]));
    return v / (vol(a) || 1e-12);
  };
  for (let i = 0; i < list.length; i++) for (let j = 0; j < list.length; j++) {
    if (i !== j && vol(list[i]) < vol(list[j]) * 0.5 && inside(list[i], list[j]) > 0.9) join(i, j);
  }
  // groups
  const groups = new Map();
  list.forEach((e, i) => {
    const r = find(i);
    let g = groups.get(r);
    if (!g) groups.set(r, g = { islands: [], triangles: 0, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
    g.islands.push(e.id); g.triangles += e.tris;
    for (let k = 0; k < 3; k++) { g.min[k] = Math.min(g.min[k], e.min[k]); g.max[k] = Math.max(g.max[k], e.max[k]); }
  });
  // 3) crumbs (stray specks a generator leaves) join the nearest object instead of being one
  let objs = [...groups.values()];
  const total = tris.length / 3;
  const crumb = g => g.triangles < Math.max(8, total * 0.004) && Math.max(...g.max.map((x, k) => x - g.min[k])) < diag * 0.03;
  if (objs.some(g => !crumb(g))) {
    for (const g of objs.filter(crumb)) {
      const c = g.min.map((x, k) => (x + g.max[k]) / 2);
      let best = null, bd = Infinity;
      for (const h of objs) {
        if (h === g || crumb(h)) continue;
        let d = 0;
        for (let k = 0; k < 3; k++) d += Math.max(0, h.min[k] - c[k], c[k] - h.max[k]) ** 2;
        if (d < bd) { bd = d; best = h; }
      }
      if (!best) continue;
      best.islands.push(...g.islands); best.triangles += g.triangles;
      for (let k = 0; k < 3; k++) { best.min[k] = Math.min(best.min[k], g.min[k]); best.max[k] = Math.max(best.max[k], g.max[k]); }
      g.gone = true;
    }
    objs = objs.filter(g => !g.gone);
  }
  objs.sort((a, b) => (a.min[0] + a.max[0]) - (b.min[0] + b.max[0]));
  const objOfIsland = new Map();
  objs.forEach((g, i) => g.islands.forEach(id => objOfIsland.set(id, i)));
  const objOf = new Int32Array(W);
  for (let v = 0; v < W; v++) objOf[v] = objOfIsland.get(comp[v]) ?? -1;
  const r3 = x => Math.round(x * 1000) / 1000;
  const objects = objs.map((g, i) => ({
    index: i, triangles: g.triangles,
    center: g.min.map((x, k) => r3((x + g.max[k]) / 2)), size: g.max.map((x, k) => r3(x - g.min[k])),
    min: g.min.slice(), max: g.max.slice(),
  }));
  return { objects, geo, objOf };
}

// one object as a stand-alone Group in root space, its own mesh per source mesh, materials shared
function buildObject(found, index) {
  const { geo, objOf } = found;
  const g = new THREE.Group();
  const nm = new THREE.Matrix3(), v = new THREE.Vector3();
  for (const p of geo.parts) {
    const src = p.mesh.geometry, ix = src.index, nTri = ix ? ix.count / 3 : p.count / 3;
    const corner = t => (ix ? ix.getX(t) : t);
    // the triangles of this mesh that belong to the object, by material group
    const mats = Array.isArray(p.mesh.material) ? p.mesh.material : [p.mesh.material];
    const groups = src.groups.length && Array.isArray(p.mesh.material) ? src.groups : [{ start: 0, count: nTri * 3, materialIndex: 0 }];
    const keep = [];  // [corner indices per material index]
    for (const gr of groups) {
      for (let c = gr.start; c < gr.start + gr.count; c += 3) {
        if (objOf[p.weld[corner(c)]] !== index) continue;
        (keep[gr.materialIndex] ||= []).push(corner(c), corner(c + 1), corner(c + 2));
      }
    }
    if (!keep.some(Boolean)) continue;
    // compact vertex list
    const remap = new Map(), order = [];
    const outIdx = [];
    const outGroups = [];
    keep.forEach((list, mi) => {
      if (!list) return;
      const start = outIdx.length;
      for (const c of list) {
        let n = remap.get(c);
        if (n === undefined) { n = order.length; remap.set(c, n); order.push(c); }
        outIdx.push(n);
      }
      outGroups.push({ start, count: outIdx.length - start, materialIndex: mi });
    });
    const out = new THREE.BufferGeometry();
    const pos = new Float32Array(order.length * 3);
    order.forEach((c, n) => { pos[n * 3] = p.pos[c * 3]; pos[n * 3 + 1] = p.pos[c * 3 + 1]; pos[n * 3 + 2] = p.pos[c * 3 + 2]; });
    out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    nm.getNormalMatrix(p.M);
    for (const [name, a] of Object.entries(src.attributes)) {
      if (name === 'position' || /^skin|^_/.test(name)) continue;
      const sz = a.itemSize, arr = new Float32Array(order.length * sz);
      order.forEach((c, n) => { for (let k = 0; k < sz; k++) arr[n * sz + k] = a.getComponent(c, k); });
      if (name === 'normal' || name === 'tangent') {
        for (let n = 0; n < order.length; n++) {
          v.set(arr[n * sz], arr[n * sz + 1], arr[n * sz + 2]);
          if (name === 'normal') v.applyMatrix3(nm).normalize(); else v.transformDirection(p.M);
          arr[n * sz] = v.x; arr[n * sz + 1] = v.y; arr[n * sz + 2] = v.z;
        }
      }
      out.setAttribute(name, new THREE.BufferAttribute(arr, sz, a.normalized));
    }
    out.setIndex(outIdx);
    const multi = outGroups.length > 1 || Array.isArray(p.mesh.material);
    if (multi) outGroups.forEach(x => out.addGroup(x.start, x.count, x.materialIndex));
    const mesh = new THREE.Mesh(out, multi ? mats : mats[outGroups[0].materialIndex] || mats[0]);
    mesh.name = p.mesh.name || 'mesh';
    g.add(mesh);
  }
  // stand it on the floor at the middle
  const box = new THREE.Box3().setFromObject(g);
  const c = box.getCenter(new THREE.Vector3());
  for (const m of g.children) m.geometry.translate(-c.x, -box.min.y, -c.z);
  return g;
}

function toGlb(group) {
  // colour maps without transparency go in as JPEG, as when saving a model (see persist.js)
  const marked = [];
  group.traverse(o => {
    if (!o.isMesh) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (!m) continue;
      const opaque = !m.transparent && !(m.alphaTest > 0) && !m.alphaMap;
      for (const k of ['map', 'emissiveMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap']) {
        const t = m[k];
        if (!t || (k === 'map' && !opaque) || t.userData.mimeType === 'image/jpeg' || marked.some(([x]) => x === t)) continue;
        marked.push([t, t.userData.mimeType]); t.userData.mimeType = 'image/jpeg';
      }
    }
  });
  const unmark = () => marked.forEach(([t, prev]) => { if (prev === undefined) delete t.userData.mimeType; else t.userData.mimeType = prev; });
  return new Promise((resolve, reject) => new GLTFExporter().parse(group,
    r => { unmark(); resolve(new Blob([r], { type: 'model/gltf-binary' })); },
    e => { unmark(); reject(e instanceof Error ? e : new Error(String(e))); }, { binary: true }));
}

function thumbOf(group) {
  const prev = S.currentModel;
  try {
    S.currentModel = group;
    const [[c]] = renderShots({ views: ['threeQuarter'], size: 256, frame: { fwd: new THREE.Vector3(0, 0, 1), right: new THREE.Vector3(-1, 0, 0) } });
    return new Promise(r => c.toBlob(r, 'image/png'));
  } finally { S.currentModel = prev; }
}

/**
 * Save objects of the open model as new library models under it.
 * picks: [{ index, name }]. Returns the new library jobs.
 */
export async function saveObjects(found, picks, onStep, cur = jobsById[S.shownJobId]) {
  const base = cur ? (cur.name || cur.original_name || 'model').replace(/\.(png|jpe?g|webp|gif|avif|glb)$/i, '') : 'model';
  const out = [];
  for (const [n, pk] of picks.entries()) {
    onStep?.(n, picks.length);
    const group = buildObject(found, pk.index);
    if (!group.children.length) continue;
    const blob = await toGlb(group);
    const fd = new FormData();
    fd.append('model_file', new File([blob], 'model.glb', { type: 'model/gltf-binary' }));
    fd.append('name', (pk.name || `${base} — piece ${pk.index + 1}`).slice(0, 120));
    fd.append('label', `Split from ${base}`.slice(0, 120));
    if (cur) fd.append('source_job', cur.id);
    const res = await fetch('/api/import', { method: 'POST', body: fd });
    if (!res.ok) throw new Error('Save failed: ' + await errText(res));
    let job = await res.json();
    try {
      const png = await thumbOf(group);
      if (png) {
        const t = new FormData(); t.append('thumbnail', png, 'thumbnail.png');
        const r2 = await fetch(`/api/jobs/${job.id}/thumbnail`, { method: 'POST', body: t });
        if (r2.ok) job = await r2.json();
      }
    } catch { /* the library makes one when it's opened */ }
    group.traverse(o => o.geometry?.dispose());
    out.push(job);
  }
  if (cur) unfoldGroup(cur.id);
  await refreshJobs();
  return out;
}

// ---------- the panel ----------
let panel = null, boxes = null, watch = 0;

function clearBoxes() {
  if (!boxes) return;
  boxes.removeFromParent();
  boxes.traverse(o => { o.geometry?.dispose(); o.material?.dispose?.(); });
  boxes = null;
}
function showBoxes(root, objects, hi = -1) {
  clearBoxes();
  boxes = new THREE.Group();
  boxes.userData.helper = true;
  boxes.userData.helperParent = root;
  objects.forEach((o, i) => {
    const pad = Math.max(...o.size) * 0.03;
    const b = new THREE.Box3(new THREE.Vector3(...o.min).subScalar(pad), new THREE.Vector3(...o.max).addScalar(pad));
    const h = new THREE.Box3Helper(b, new THREE.Color(COLORS[i % COLORS.length]));
    h.material.depthTest = false; h.material.transparent = true;
    h.material.opacity = hi < 0 || hi === i ? 1 : 0.18;
    h.renderOrder = 10;
    h.userData.helper = true;
    boxes.add(h);
  });
  root.add(boxes);
}

export function closeSplitPanel() { clearBoxes(); panel?.remove(); panel = null; clearInterval(watch); }

export function openSplitPanel() {
  const root = S.currentModel;
  if (!root) return toast('Open a model first');
  closeSplitPanel();
  const cur = jobsById[S.shownJobId];
  const base = cur ? (cur.name || cur.original_name || 'model').replace(/\.(png|jpe?g|webp|gif|avif|glb)$/i, '') : 'model';
  let gap = 'close', found;
  try { found = findObjects(root, gap); } catch (e) { return toast(e.message); }
  if (found.objects.length < 2) {
    return toast('This model is one connected piece, so there is nothing to split. (Objects that touch or overlap are joined into one mesh.)');
  }
  panel = document.createElement('div');
  panel.id = 'splitPanel';
  panel.className = 'sidePanel';
  const names = [];
  const render = () => {
    const objs = found.objects;
    panel.innerHTML = `<div class="epTitle">✂ Split into objects <button class="spClose" title="Close">✕</button></div>
      <div class="epHint2">Found <b>${objs.length}</b> separate objects. Each one you tick is saved as its own model, filed under this one in your library. This model stays as it is.</div>
      <div class="lrow"><span>Keep together</span><select class="slGap">
        <option value="touching" ${gap === 'touching' ? 'selected' : ''}>Only pieces that touch</option>
        <option value="close" ${gap === 'close' ? 'selected' : ''}>Pieces close together</option>
        <option value="loose" ${gap === 'loose' ? 'selected' : ''}>Pieces near each other</option></select></div>
      <div class="slList">${objs.map((o, i) => `<label class="slRow" data-i="${i}"><input type="checkbox" checked><i style="background:${COLORS[i % COLORS.length]}"></i><input type="text" value="${esc(names[i] ?? `${base} — piece ${i + 1}`)}" aria-label="Name of object ${i + 1}"><small>${o.triangles.toLocaleString()} tris</small></label>`).join('')}</div>
      <div class="epHint2 slNote"></div>
      <button class="epBtn accent slGo">Save ${objs.length} as new models</button>`;
    showBoxes(root, objs);
    panel.querySelector('.spClose').onclick = closeSplitPanel;
    panel.querySelector('.slGap').onchange = e => {
      gap = e.target.value;
      try { found = findObjects(root, gap); } catch (err) { return toast(err.message); }
      names.length = 0;
      render();
    };
    const go = panel.querySelector('.slGo');
    const recount = () => { const n = panel.querySelectorAll('.slRow input[type=checkbox]:checked').length; go.disabled = !n; go.textContent = n ? `Save ${n} as new model${n > 1 ? 's' : ''}` : 'Tick an object to save'; };
    panel.querySelectorAll('.slRow').forEach(row => {
      const i = +row.dataset.i;
      row.onmouseenter = () => showBoxes(root, found.objects, i);
      row.onmouseleave = () => showBoxes(root, found.objects);
      row.querySelector('input[type=text]').oninput = e => { names[i] = e.target.value; };
      row.querySelector('input[type=text]').onfocus = () => showBoxes(root, found.objects, i);
      row.querySelector('input[type=checkbox]').onchange = recount;
    });
    go.onclick = async () => {
      const picks = [...panel.querySelectorAll('.slRow')].filter(r => r.querySelector('input[type=checkbox]').checked)
        .map(r => ({ index: +r.dataset.i, name: r.querySelector('input[type=text]').value.trim() }));
      go.disabled = true;
      const note = panel.querySelector('.slNote');
      try {
        const jobs = await saveObjects(found, picks, (n, of) => { go.textContent = `Saving ${n + 1} of ${of}…`; }, cur);
        closeSplitPanel();
        toast(`Saved ${jobs.length} model${jobs.length > 1 ? 's' : ''} under "${base}" in your library`, 'ok');
      } catch (e) { note.textContent = e.message; recount(); }
    };
  };
  render();
  // another model opened: this panel was about the old one
  watch = setInterval(() => { if (S.currentModel !== root) closeSplitPanel(); }, 500);
  (document.getElementById('aiPanel')?.parentElement || document.getElementById('viewerWrap')).appendChild(panel);
}
