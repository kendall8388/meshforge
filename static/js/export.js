// Browser-side exports: OBJ / USDZ / print-ready STL, PNG snapshots and turntable video.
import * as THREE from 'three';
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
import { USDZExporter } from 'three/addons/exporters/USDZExporter.js';
import { S } from './state.js';
import { $, toast } from './util.js';
import { L, bgStops, camera, controls, frontGroup, grid, renderView, renderer, scene, tc } from './viewer.js';
import { setBanner } from './model.js';
import { downloadName, jobsById } from './library.js';
import { openModal, closeModal } from './actions.js';

const safeName = s => s.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');
// "Goblin Warrior - Meshy Rig + Animate" for the model in the viewer
function baseName() {
  const j = jobsById[S.shownJobId];
  return safeName(j ? downloadName('glb', j) : 'model');
}
function save(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

// The model as currently shown (pose, morphs, attachments) baked into plain
// meshes in the model's own units: the OBJ and USDZ exporters don't know about
// skinning, and the viewer's display scale/centering shouldn't leak into files.
function bakedModel() {
  const root = S.currentModel;
  root.updateWorldMatrix(true, true);
  const toModel = root.matrixWorld.clone().invert();
  const out = new THREE.Group();
  const v = new THREE.Vector3();
  root.traverse(o => {
    if (!o.isMesh || !o.visible || o.userData.bone || !o.geometry?.attributes.position) return;  // skip joint markers
    const shown = o.geometry;
    if (o.userData.origGeo) o.geometry = o.userData.origGeo;  // export the real topology, not a shading variant
    const src = o.geometry, n = src.attributes.position.count;
    const g = src.clone();
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { o.getVertexPosition(i, v); pos.set([v.x, v.y, v.z], i * 3); }  // applies morphs + skinning
    o.geometry = shown;
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.deleteAttribute('skinIndex');
    g.deleteAttribute('skinWeight');
    g.morphAttributes = {};
    g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(toModel, o.matrixWorld));
    if (o.isSkinnedMesh || Object.keys(src.morphAttributes).length) g.computeVertexNormals();  // posed normals
    const m = new THREE.Mesh(g, o.material);
    m.name = o.name;
    out.add(m);
  });
  return out;
}

function requireModel() {
  if (!S.currentModel) { toast('Open a model from the library first'); return false; }
  return true;
}

async function exportOBJ() {
  if (!requireModel()) return;
  const text = new OBJExporter().parse(bakedModel());
  save(new Blob([text], { type: 'text/plain' }), `${baseName()}.obj`);
  toast('OBJ exported (geometry + UVs, current pose). Textures stay in the GLB.', 'ok');
}

async function exportUSDZ() {
  if (!requireModel()) return;
  setBanner('Building USDZ…', 'busy');
  try {
    const data = await new USDZExporter().parse(bakedModel(), { quickLookCompatible: true });
    save(new Blob([data], { type: 'model/vnd.usdz+zip' }), `${baseName()}.usdz`);
    toast('USDZ exported — opens in AR Quick Look on iPhone / iPad.', 'ok');
  } catch (e) {
    toast('USDZ export failed: ' + (e?.message || e));
  } finally {
    setBanner(null, null);
  }
}

// ---------- 3D printing ----------
// Watertightness check: weld vertices by position, then count how many
// triangles share each edge. 1 = open edge (a hole), >2 = non-manifold.
function meshCheck(group) {
  const box = new THREE.Box3().setFromObject(group);
  const q = (box.getSize(new THREE.Vector3()).length() || 1) * 1e-5;
  const ids = new Map();
  let next = 0, tris = 0;
  const edges = new Map();
  const vid = (x, y, z) => {
    const k = `${Math.round(x / q)},${Math.round(y / q)},${Math.round(z / q)}`;
    let id = ids.get(k);
    if (id === undefined) { id = next++; ids.set(k, id); }
    return id;
  };
  const addEdge = (a, b) => {
    const k = a < b ? a * 4294967296 + b : b * 4294967296 + a;
    edges.set(k, (edges.get(k) || 0) + 1);
  };
  for (const mesh of group.children) {
    const g = mesh.geometry, p = g.attributes.position, idx = g.index;
    const count = idx ? idx.count : p.count;
    for (let i = 0; i < count; i += 3) {
      const t = [0, 1, 2].map(k => { const n = idx ? idx.getX(i + k) : i + k; return vid(p.getX(n), p.getY(n), p.getZ(n)); });
      if (t[0] === t[1] || t[1] === t[2] || t[0] === t[2]) continue;  // degenerate
      tris++;
      addEdge(t[0], t[1]); addEdge(t[1], t[2]); addEdge(t[2], t[0]);
    }
  }
  let open = 0, nonManifold = 0;
  for (const c of edges.values()) { if (c === 1) open++; else if (c > 2) nonManifold++; }
  return { tris, open, nonManifold, size: box.getSize(new THREE.Vector3()) };
}

function openPrintDialog() {
  if (!requireModel()) return;
  const baked = bakedModel();
  // STL is conventionally Z-up: rotate Y-up → Z-up and stand it on the bed
  baked.rotation.x = Math.PI / 2;
  baked.updateMatrixWorld(true);
  const flat = new THREE.Group();
  for (const m of baked.children) {
    const g = m.geometry.clone().applyMatrix4(m.matrixWorld);
    flat.add(new THREE.Mesh(g, m.material));
  }
  const box = new THREE.Box3().setFromObject(flat);
  const center = box.getCenter(new THREE.Vector3());
  for (const m of flat.children) m.geometry.translate(-center.x, -center.y, -box.min.z);
  const chk = meshCheck(flat);
  const dims = chk.size;  // x = width, y = depth, z = height (model units)
  const status = chk.open === 0 && chk.nonManifold === 0
    ? '<span style="color:var(--ok)">✓ Watertight — ready to slice</span>'
    : `<span style="color:var(--warn)">⚠ ${chk.open ? `${chk.open.toLocaleString()} open edges (holes)` : ''}${chk.open && chk.nonManifold ? ' · ' : ''}${chk.nonManifold ? `${chk.nonManifold.toLocaleString()} non-manifold edges` : ''}</span>
       <div class="hint" style="margin-top:4px">Most slicers repair small holes automatically (PrusaSlicer, Bambu Studio, Cura). A Meshy Remesh often closes them too.</div>`;
  const saved = (() => { try { return +localStorage.getItem('meshforge.printHeight') || 100; } catch { return 100; } })();
  openModal('Export for 3D printing',
    'Binary STL in millimetres, Z-up, centred on the bed at the current pose. Converted in your browser — no cost.',
    `<div class="mrow">Height <input type="number" id="prH" min="1" max="2000" step="1" value="${saved}"> mm</div>
     <div class="mrow" id="prDims" style="color:var(--muted)"></div>
     <div class="mrow" style="display:block;line-height:1.5">${chk.tris.toLocaleString()} triangles · ${status}</div>`,
    async () => {
      const h = Math.max(1, +$('prH').value || 100);
      try { localStorage.setItem('meshforge.printHeight', String(h)); } catch {}
      const s = h / (dims.z || 1);
      const scaled = new THREE.Group();
      for (const m of flat.children) scaled.add(new THREE.Mesh(m.geometry.clone().scale(s, s, s)));
      const data = new STLExporter().parse(scaled, { binary: true });
      save(new Blob([data], { type: 'model/stl' }), `${baseName()} - ${Math.round(h)}mm.stl`);
      closeModal();
      toast(`STL exported at ${Math.round(h)} mm tall.`, 'ok');
    });
  const upd = () => {
    const s = Math.max(1, +$('prH').value || 0) / (dims.z || 1);
    $('prDims').textContent = `${(dims.x * s).toFixed(1)} × ${(dims.y * s).toFixed(1)} × ${(dims.z * s).toFixed(1)} mm (W × D × H)`;
  };
  $('prH').oninput = upd;
  upd();
  $('modalGo').textContent = 'Download STL';
  $('modalCost').textContent = '';
}

// ---------- captures ----------
// Things drawn in the viewer that aren't part of the model
function hideHelpers() {
  const hidden = [grid, frontGroup, tc, ...scene.children.filter(o => o.isSkeletonHelper)].filter(o => o.visible);
  hidden.forEach(o => { o.visible = false; });
  return () => hidden.forEach(o => { o.visible = true; });
}

// Transparent PNG at twice the on-screen resolution, as currently shown
// (surface / wireframe modes included), without grid or helpers.
async function snapshot() {
  if (!requireModel()) return;
  const restore = hideHelpers();
  const prevRatio = renderer.getPixelRatio();
  renderer.setPixelRatio(Math.min(prevRatio * 2, 4));
  const w = renderer.domElement.clientWidth, h = renderer.domElement.clientHeight;
  renderer.setSize(w, h, false);
  try {
    renderView();
    const blob = await new Promise(res => renderer.domElement.toBlob(res, 'image/png'));
    save(blob, `${baseName()} - snapshot.png`);
    toast('Snapshot saved (transparent PNG).', 'ok');
  } finally {
    renderer.setPixelRatio(prevRatio);
    renderer.setSize(w, h, false);
    restore();
  }
}

// One 360° orbit around the model, recorded from the canvas. The backdrop is
// painted into the scene for the recording (the page's CSS background isn't
// part of the canvas pixels).
let recording = false;
async function recordTurntable(seconds = 6) {
  if (!requireModel() || recording) return;
  const mime = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm']
    .find(t => window.MediaRecorder?.isTypeSupported(t));
  if (!mime) { toast('This browser cannot record video from the viewer.'); return; }
  recording = true;
  const [inner, outer] = bgStops();
  const bgCanvas = document.createElement('canvas');
  bgCanvas.width = bgCanvas.height = 512;
  const g = bgCanvas.getContext('2d');
  const grad = g.createRadialGradient(256, 150, 0, 256, 150, 420);
  grad.addColorStop(0, inner); grad.addColorStop(1, outer);
  g.fillStyle = grad; g.fillRect(0, 0, 512, 512);
  const bgTex = new THREE.CanvasTexture(bgCanvas);
  bgTex.colorSpace = THREE.SRGBColorSpace;
  const prevBg = scene.background, prevAuto = controls.autoRotate, prevDamp = controls.enableDamping;
  scene.background = bgTex;
  controls.autoRotate = false;
  controls.enableDamping = false;
  const restoreHelpers = hideHelpers();
  if (L.grid) grid.visible = true;  // the floor grid reads nicely in a turntable

  const offset = camera.position.clone().sub(controls.target);
  const startCam = camera.position.clone();
  const stream = renderer.domElement.captureStream(30);
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000 });
  const chunks = [];
  rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  const done = new Promise(res => { rec.onstop = res; });
  let elapsed = 0;
  S.frameHook = dt => {
    elapsed += dt;
    const a = Math.min(elapsed / seconds, 1) * Math.PI * 2;
    camera.position.copy(controls.target).add(offset.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), a));
    setBanner(`Recording turntable… ${Math.max(0, Math.ceil(seconds - elapsed))}s`, 'busy');
    if (elapsed >= seconds && rec.state === 'recording') rec.stop();
  };
  rec.start(250);
  await done;
  S.frameHook = null;
  camera.position.copy(startCam);
  scene.background = prevBg;
  bgTex.dispose();
  controls.autoRotate = prevAuto;
  controls.enableDamping = prevDamp;
  restoreHelpers();
  setBanner(null, null);
  recording = false;
  const ext = mime.startsWith('video/mp4') ? 'mp4' : 'webm';
  save(new Blob(chunks, { type: mime.split(';')[0] }), `${baseName()} - turntable.${ext}`);
  toast(`Turntable saved (${ext.toUpperCase()}, ${seconds}s).`, 'ok');
}

// Entries for the Downloads menu (label, action)
const EXPORT_ITEMS = [
  ['OBJ — geometry, current pose', exportOBJ],
  ['USDZ — AR Quick Look (iPhone / iPad)', exportUSDZ],
  ['STL for 3D printing…', openPrintDialog],
];
const CAPTURE_ITEMS = [
  ['Snapshot — transparent PNG', snapshot],
  ['Turntable video (6 s)', () => recordTurntable(6)],
];

export { CAPTURE_ITEMS, EXPORT_ITEMS, meshCheck };
