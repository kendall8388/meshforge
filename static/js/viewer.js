// three.js scene, camera, lights, lighting settings, wireframe/shading and the render loop.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { S } from './state.js';
import { store } from './util.js';

// ---------- 3D viewer ----------
const canvas = document.getElementById('viewer');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer);

// Procedural IBL environments: emissive planes around the origin, baked with PMREM.
function envFromPlanes(planes) {
  const s = new THREE.Scene();
  s.background = new THREE.Color(0x000000);
  for (const p of planes) {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(p.w || 6, p.h || 6),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(p.color).multiplyScalar(p.i || 1), side: THREE.DoubleSide })
    );
    m.position.set(...p.pos);
    m.lookAt(0, 0, 0);
    s.add(m);
  }
  const tex = pmrem.fromScene(s, 0.04).texture;
  s.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
  return tex;
}
const ENVS = {
  studio: () => pmrem.fromScene(new RoomEnvironment(), 0.04).texture,
  soft: () => envFromPlanes([
    { color: 0xffffff, i: 4.0, pos: [0, 8, 0], w: 14, h: 14 },
    { color: 0xdfe8ff, i: 1.4, pos: [-8, 2, 4] },
    { color: 0xfff2df, i: 1.4, pos: [8, 2, 4] },
    { color: 0xbfc8dd, i: 0.7, pos: [0, 1, -8] },
  ]),
  sunset: () => envFromPlanes([
    { color: 0xffa94d, i: 5.0, pos: [-7, 3, 5], w: 8, h: 8 },
    { color: 0x5d7dff, i: 1.6, pos: [7, 4, -4] },
    { color: 0xff6d3d, i: 1.1, pos: [0, -1, 8], w: 10, h: 4 },
  ]),
  none: () => null,
};
const envCache = {};
function setEnvPreset(name) {
  if (!(name in envCache)) envCache[name] = ENVS[name]();
  scene.environment = envCache[name];
}

const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 100);
camera.position.set(2.2, 1.4, 2.2);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.autoRotateSpeed = 2.5;
const keyLight = new THREE.DirectionalLight(0xffffff, 1.2); scene.add(keyLight);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(2048, 2048);
Object.assign(keyLight.shadow.camera, { left: -2.5, right: 2.5, top: 2.5, bottom: -2.5, near: 0.5, far: 15 });
keyLight.shadow.normalBias = 0.02;
const fillLight = new THREE.AmbientLight(0xffffff, 0.25); scene.add(fillLight);
const grid = new THREE.GridHelper(10, 20, 0x2a3550, 0x1a2233); grid.position.y = -0.75; scene.add(grid);
const shadowPlane = new THREE.Mesh(
  new THREE.CircleGeometry(4, 48).rotateX(-Math.PI / 2),
  new THREE.ShadowMaterial({ opacity: 0.35 })
);
shadowPlane.receiveShadow = true;
shadowPlane.position.y = -0.749;
scene.add(shadowPlane);
// "FRONT" (+Z) indicator shown while the rig dialog is open — Meshy's pose
// estimation requires the character to face this direction.
const frontGroup = new THREE.Group();
frontGroup.add(new THREE.ArrowHelper(
  new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, 0), 1.8, 0xfbbf24, 0.35, 0.18));
{
  const c = document.createElement('canvas'); c.width = 256; c.height = 96;
  const ctx = c.getContext('2d');
  ctx.font = 'bold 56px Inter, "Segoe UI", sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fbbf24';
  ctx.fillText('FRONT', 128, 48);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  label.scale.set(0.7, 0.26, 1);
  label.position.set(0, 0.16, 2.15);
  frontGroup.add(label);
}
frontGroup.visible = false;
frontGroup.position.y = -0.75;
scene.add(frontGroup);
// bone rotate gizmo (animation editor)
const tc = new TransformControls(camera, canvas);
tc.setMode('rotate');
tc.setSpace('local');
tc.setSize(0.55);
tc.enabled = false;
scene.add(tc);
tc.addEventListener('dragging-changed', e => { controls.enabled = !e.value; });

const loader = new GLTFLoader();
const clock = new THREE.Clock();

const animScrubEl = document.getElementById('animScrub');
const animTimeEl = document.getElementById('animTime');

// ---------- lighting state ----------
const BGS = {
  space: 'radial-gradient(1200px 700px at 50% 30%, #141a28, #0a0d13)',
  charcoal: '#15181e',
  light: 'radial-gradient(1200px 700px at 50% 30%, #f2f4f8, #c9ced8)',
  black: '#000',
};
const L_DEFAULTS = {
  preset: 'studio', env: 1.0, exposure: 1.0,
  key: 1.2, keyAz: 55, keyEl: 55, keyColor: '#ffffff',
  fill: 0.25, bg: 'auto', grid: true, spin: false,
  shading: 'original', shadows: true, tonemap: 'aces',
  ao: true, aoStrength: 1.0,  // ambient occlusion (ao.js): contact shadows in creases, like Eevee
  view: 'shaded',        // 'shaded' | 'overlay' (wires over the model) | 'wire' (wires only, x-ray)
  wireLast: 'overlay',   // what the ▦ button turns on
  wireOpacity: 0.35,
  surface: 'textured',   // 'textured' | 'clay' | 'normals' | 'uv' (inspection materials)
};
const VIEWS = ['shaded', 'overlay', 'wire'];
const SURFACES = ['textured', 'clay', 'normals', 'uv'];
const TONEMAPS = { aces: THREE.ACESFilmicToneMapping, agx: THREE.AgXToneMapping, linear: THREE.LinearToneMapping };
const L = { ...L_DEFAULTS };
for (const [k, v] of Object.entries(store.get('lighting') || {}))
  if (k in L_DEFAULTS && typeof v === typeof L_DEFAULTS[k]) L[k] = v;
if (!(L.preset in ENVS)) L.preset = L_DEFAULTS.preset;
if (!VIEWS.includes(L.view)) L.view = 'shaded';
if (!SURFACES.includes(L.surface)) L.surface = 'textured';
if (store.get('lighting')?.wire === true && !store.get('lighting').view) L.view = 'wire';

function applyLighting() {
  setEnvPreset(L.preset);
  renderer.toneMappingExposure = L.exposure;
  if (renderer.toneMapping !== TONEMAPS[L.tonemap]) {
    renderer.toneMapping = TONEMAPS[L.tonemap];
    // tone mapping is baked into shader programs — force a recompile
    if (S.currentModel) S.currentModel.traverse(o => {
      if (o.isMesh) (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => m && (m.needsUpdate = true));
    });
  }
  keyLight.castShadow = L.shadows;
  shadowPlane.visible = L.shadows;
  keyLight.intensity = L.key;
  keyLight.color.set(L.keyColor);
  const az = L.keyAz * Math.PI / 180, el = L.keyEl * Math.PI / 180, r = 6;
  keyLight.position.set(r * Math.cos(el) * Math.sin(az), r * Math.sin(el), r * Math.cos(el) * Math.cos(az));
  fillLight.intensity = L.fill;
  grid.visible = L.grid;
  controls.autoRotate = L.spin;
  const bg = bgKey();
  document.getElementById('viewerWrap').style.background = BGS[bg] || BGS.space;
  // the dark grid lines are heavy on a light backdrop — fade them there
  grid.material.transparent = true;
  grid.material.opacity = bg === 'light' ? 0.35 : 1;
  // wires: dark on light backdrops, pale blue on dark ones; x-ray mode is always strong
  wireMat.color.set(bg === 'light' ? 0x1f2a44 : 0xb4c3ff);
  wireMat.opacity = L.view === 'wire' ? Math.min(1, L.wireOpacity + 0.35) : L.wireOpacity;
  const wb = document.getElementById('wireBtn');  // (`$` isn't declared yet on the first call)
  wb.classList.toggle('on', L.view !== 'shaded');
  wb.textContent = L.view === 'wire' ? '▦ Wires only' : '▦ Wireframe';
  document.getElementById('surfaceSel').value = L.surface;
  document.getElementById('surfaceSel').classList.toggle('on', L.surface !== 'textured');
  // inspection surfaces sit under overlay wires the same way the model's own materials do
  for (const m of Object.values(surfaceMats)) m.polygonOffset = L.view === 'overlay';
  if (S.currentModel) S.currentModel.traverse(o => {
    if (!o.isMesh || !o.material) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if ('envMapIntensity' in m) m.envMapIntensity = L.env;
      if ('wireframe' in m) m.wireframe = false;  // wires are drawn as an overlay pass instead
      // push surfaces back a hair so overlay wires don't z-fight with them
      m.polygonOffset = L.view === 'overlay';
      m.polygonOffsetFactor = 1; m.polygonOffsetUnits = 1;
    }
  });
  applyShading();
}

// ---------- wireframe view ----------
// A second render pass draws just the model with every material swapped for
// this one (scene.overrideMaterial). three.js applies skinning and morphs to
// override materials too, so wires follow animation and pose edits, and the
// model's own materials are never touched.
const wireMat = new THREE.MeshBasicMaterial({
  wireframe: true, transparent: true, depthWrite: false, toneMapped: false, fog: false,
});
// "Wires only" is hidden-line: the model is written to depth (no colour) so back
// edges are occluded — an x-ray of a 50K-triangle mesh is just a solid blob.
const depthOnlyMat = new THREE.MeshBasicMaterial({
  colorWrite: false, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
});
// ---------- inspection surfaces ----------
// Clay (neutral lit grey), normals, and a UV checker — drawn with the same
// override-pass trick as the wireframe, so they follow skinning too.
function uvCheckerTexture() {
  const c = document.createElement('canvas'), n = 8, px = 64;
  c.width = c.height = n * px;
  const g = c.getContext('2d');
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    g.fillStyle = `hsl(${(x * 45 + y * 20) % 360} 55% ${(x + y) % 2 ? 62 : 38}%)`;
    g.fillRect(x * px, y * px, px, px);
    g.fillStyle = (x + y) % 2 ? '#111' : '#fff';
    g.font = 'bold 20px sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(String.fromCharCode(65 + y) + (x + 1), x * px + px / 2, y * px + px / 2);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
const OFFSET = { polygonOffsetFactor: 1, polygonOffsetUnits: 1 };
const surfaceMats = {
  clay: new THREE.MeshStandardMaterial({ color: 0xc8c4bc, roughness: 0.7, metalness: 0, ...OFFSET }),
  normals: new THREE.MeshNormalMaterial({ ...OFFSET }),
  uv: new THREE.MeshBasicMaterial({ map: uvCheckerTexture(), ...OFFSET }),
};
function setSurface(v) {
  L.surface = v;
  applyLighting();
  store.set('lighting', L);
}

// what the backdrop currently is (resolving "match theme")
function bgKey() {
  return L.bg === 'auto' ? (document.documentElement.dataset.theme === 'light' ? 'light' : 'space') : L.bg;
}
// the backdrop as colour stops, for captures that need it baked into pixels
const BG_STOPS = { space: ['#141a28', '#0a0d13'], charcoal: ['#15181e', '#15181e'], light: ['#f2f4f8', '#c9ced8'], black: ['#000', '#000'] };
const bgStops = () => BG_STOPS[bgKey()] || BG_STOPS.space;

// ambient occlusion for the plain shaded view: loaded the first time it's needed
let ao = null, aoState = 'off';  // off | loading | ready | failed
function viewerAO() {
  if (!L.ao || aoState === 'failed') return null;
  if (aoState === 'off') {
    aoState = 'loading';
    import('./ao.js').then(m => {
      ao = m.createAO(renderer, scene, camera, { quality: 'Medium', halfRes: true, smaa: true });
      aoState = 'ready'; resize();
    }).catch(e => { console.warn('Ambient occlusion unavailable:', e); aoState = 'failed'; });
  }
  return aoState === 'ready' ? ao : null;
}
function renderView() {
  const surf = S.currentModel && surfaceMats[L.surface];
  if ((L.view === 'shaded' && !surf) || !S.currentModel) {
    const a = S.currentModel && viewerAO();
    if (a) {
      try { a.render({ radius: 0.09, intensity: 3.2 * L.aoStrength }); return; } catch (e) { console.warn('AO render failed:', e); aoState = 'failed'; }
    }
    renderer.render(scene, camera);
    return;
  }
  const wireOnly = L.view === 'wire';
  // pass 1: the normal scene (without the model in wires-only mode). The model
  // stays in for other modes so its shadow is still cast.
  if (wireOnly) S.currentModel.visible = false;
  renderer.render(scene, camera);
  S.currentModel.visible = true;
  // next passes draw only the model, over pass 1's colour + depth
  // (lights stay on: toggling them would change the light state every frame and
  // make three.js re-validate every lit material's shader program)
  const hidden = scene.children.filter(o => o !== S.currentModel && o.visible && !o.isLight);
  hidden.forEach(o => { o.visible = false; });
  renderer.autoClear = false;
  renderer.shadowMap.autoUpdate = false;
  try {
    if (wireOnly) { scene.overrideMaterial = depthOnlyMat; renderer.render(scene, camera); }
    else if (surf) {
      // redraw the model on a fresh depth buffer with the inspection material
      renderer.clearDepth();
      scene.overrideMaterial = surf;
      renderer.render(scene, camera);
    }
    if (L.view !== 'shaded') {
      scene.overrideMaterial = wireMat;
      // a quad-remeshed model shows its quads, not the triangles they're stored as
      const swaps = [];
      S.currentModel.traverse(o => { const w = o.isMesh && quadWire(o); if (w) { swaps.push([o, o.geometry]); o.geometry = w; } });
      try { renderer.render(scene, camera); } finally { swaps.forEach(([o, g]) => { o.geometry = g; }); }
    }
  } finally {
    renderer.autoClear = true;
    renderer.shadowMap.autoUpdate = true;
    scene.overrideMaterial = null;
    hidden.forEach(o => { o.visible = true; });
  }
}
// Wires for a mesh whose triangles come in quad pairs (2k, 2k+1; named "…_quads", made by the quad
// remesh): the same vertex buffers (so skinning still applies) with an index of degenerate triangles
// [a, b, b], one per quad edge, which wireframe draws as just that edge.
const quadWires = new WeakMap();
function quadWire(o) {
  const g = o.geometry;
  if (!/_quads$/.test(o.name || '') || !g?.index) return null;
  if (quadWires.has(g)) return quadWires.get(g);
  const ix = g.index.array, T = ix.length / 3, out = [];
  const seen = new Set(), edge = (a, b) => { const k = a < b ? a * 4294967296 + b : b * 4294967296 + a; if (!seen.has(k)) { seen.add(k); out.push(a, b, b); } };
  let paired = 0;
  for (let t = 0; t < T; t += 2) {
    const v = [ix[t * 3], ix[t * 3 + 1], ix[t * 3 + 2]];
    const w = t + 1 < T ? [ix[t * 3 + 3], ix[t * 3 + 4], ix[t * 3 + 5]] : null;
    let diag = -1;
    if (w) for (let k = 0; k < 3; k++) if (w.includes(v[k]) && w.includes(v[(k + 1) % 3])) { diag = k; break; }
    if (diag < 0) {  // not a pair after all: plain triangles
      edge(v[0], v[1]); edge(v[1], v[2]); edge(v[2], v[0]);
      if (w) { edge(w[0], w[1]); edge(w[1], w[2]); edge(w[2], w[0]); }
      continue;
    }
    paired++;
    const a = v[diag], b = v[(diag + 1) % 3];
    for (let k = 0; k < 3; k++) { const p = v[k], q = v[(k + 1) % 3]; if (!((p === a && q === b) || (p === b && q === a))) edge(p, q); }
    for (let k = 0; k < 3; k++) { const p = w[k], q = w[(k + 1) % 3]; if (!((p === a && q === b) || (p === b && q === a))) edge(p, q); }
  }
  let wg = null;
  if (paired > T / 4) {
    wg = new THREE.BufferGeometry();
    for (const [k, attr] of Object.entries(g.attributes)) wg.setAttribute(k, attr);
    wg.morphAttributes = g.morphAttributes;
    wg.morphTargetsRelative = g.morphTargetsRelative;
    wg.setIndex(new THREE.BufferAttribute(g.attributes.position.count > 65535 ? Uint32Array.from(out) : Uint16Array.from(out), 1));
    if (!g.boundingSphere) g.computeBoundingSphere();
    wg.boundingSphere = g.boundingSphere; wg.boundingBox = g.boundingBox;
  }
  quadWires.set(g, wg);
  return wg;
}
function setView(v) {
  L.view = v;
  if (v !== 'shaded') L.wireLast = v;
  applyLighting();
  document.getElementById('lp_view').value = v;
  store.set('lighting', L);
}

// Swap between the GLB's own normals, recomputed smooth normals (vertices
// merged so shared edges average), and flat per-face normals. Variants are
// cached per mesh; the original geometry is never mutated.
function applyShading() {
  if (!S.currentModel) return;
  S.currentModel.traverse(o => {
    if (!o.isMesh || !o.geometry) return;
    if (!o.userData.origGeo) o.userData.origGeo = o.geometry;
    const mode = L.shading;
    if (mode === 'original') { o.geometry = o.userData.origGeo; return; }
    o.userData.shadeCache = o.userData.shadeCache || {};
    if (!o.userData.shadeCache[mode]) {
      let g = o.userData.origGeo.clone();
      if (mode === 'smooth') {
        g.deleteAttribute('normal');
        g = mergeVertices(g);
        g.computeVertexNormals();
      } else {
        if (g.index) g = g.toNonIndexed();
        g.deleteAttribute('normal');
        g.computeVertexNormals();
      }
      o.userData.shadeCache[mode] = g;
    }
    o.geometry = o.userData.shadeCache[mode];
  });
}
applyLighting();

function resize() {
  const w = canvas.parentElement.clientWidth, h = canvas.parentElement.clientHeight;
  renderer.setSize(w, h, false); renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  camera.aspect = w / h; camera.updateProjectionMatrix();
  ao?.setSize(w, h, renderer.getPixelRatio());
}
new ResizeObserver(resize).observe(canvas.parentElement);
resize();
(function loop() {
  requestAnimationFrame(loop);
  const dt = clock.getDelta();
  if (S.mixer && !S.scrubbing && !S.poseMode) S.mixer.update(dt);
  if (S.mixer && S.activeAction && !S.scrubbing && !S.poseMode) {
    const d = S.activeAction.getClip().duration;
    const t = S.activeAction.time % d;
    animScrubEl.value = t;
    animTimeEl.textContent = `${t.toFixed(1)} / ${d.toFixed(1)}s`;
  }
  S.frameHook?.(dt);  // e.g. the turntable recorder driving the camera
  controls.update();
  renderView();
})();

export { L, L_DEFAULTS, SURFACES, VIEWS, animScrubEl, animTimeEl, applyLighting, bgStops, camera, canvas, controls, frontGroup, grid, loader, renderView, renderer, scene, setSurface, setView, shadowPlane, tc };
