// Sprite sheet renderer: turns the model in the viewer into engine-ready 2D sprite
// sheets (side-scroller, top-down 4/8, isometric 4/8) with Godot / Unity / JSON metadata.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { zipSync, strToU8 } from 'three/addons/libs/fflate.module.js';
import { S } from './state.js';
import { $, esc, store, toast } from './util.js';
import { L, renderer } from './viewer.js';
import { jobsById } from './library.js';

const DEG = Math.PI / 180;

// ---------- views & directions ----------
// Directions are screen-relative: "down" faces the camera, "right" faces screen-right.
// Value = yaw (degrees) that turns a model whose front is +Z to face that way.
const YAW = { down: 0, down_right: 45, right: 90, up_right: 135, up: 180, up_left: 225, left: 270, down_left: 315 };
const EIGHT = ['down', 'down_left', 'left', 'up_left', 'up', 'up_right', 'right', 'down_right'];  // clockwise
const VIEWS = {
  side: {
    label: 'Side-scroller', pitch: 0, min: 0, max: 30,
    dirs: { 1: ['right'], 2: ['right', 'left'] },
    dirLabels: { 1: 'Right only — flip in engine', 2: 'Right + left' }, defDirs: '1',
  },
  top: {
    label: 'Top-down', pitch: 50, min: 30, max: 90,
    dirs: { 1: ['down'], 4: ['down', 'left', 'right', 'up'], 8: EIGHT },
    dirLabels: { 1: '1 direction — props, single view', 4: '4 directions', 8: '8 directions' }, defDirs: '4',
  },
  iso: {
    label: 'Isometric', pitch: 30, min: 20, max: 45,
    dirs: { 1: ['down_right'], 4: ['down_right', 'down_left', 'up_left', 'up_right'], 8: EIGHT },
    dirLabels: { 1: '1 direction — props, grid-aligned', 4: '4 diagonal directions', 8: '8 directions' }, defDirs: '8',
  },
};
function pitchHint(view, p) {
  if (view === 'iso') {
    if (Math.abs(p - 30) < 0.3) return '30° = classic 2:1 pixel isometric (tiles twice as wide as tall).';
    if (Math.abs(p - 35.26) < 0.3) return '35.26° = true isometric.';
    return '30° matches 2:1 pixel-art tiles; 35.26° is true isometric.';
  }
  if (view === 'side') return p ? 'A slight tilt shows the top of the character (2.5D brawler style).' : 'Flat side view, as in a platformer.';
  return p >= 85 ? 'Straight down (bird\'s-eye), as in a twin-stick shooter.' : 'Angled top-down, as in a Zelda-style RPG. Lower = more of the front visible.';
}

const DEFAULTS = {
  view: 'top', dirs: { side: '1', top: '4', iso: '8' }, pitch: { side: 0, top: 50, iso: 30 },
  facing: 0, frames: 8, inPlace: true, sizes: [128], shade: 'lit', pixel: false, palette: 0,
  outline: false, pad: 6, shadow: false,
  split: 'objects', scaleMode: 'shared',  // static models with several props
  pack: [],  // views in the zip; 0-1 ticked = the view being edited
};
let o = structuredClone(DEFAULTS);
function loadPrefs() {
  const saved = store.get('sprites');
  o = structuredClone(DEFAULTS);
  if (saved && typeof saved === 'object') for (const k of Object.keys(DEFAULTS)) if (k in saved) o[k] = saved[k];
  if (!VIEWS[o.view]) o.view = 'top';
}
const savePrefs = () => store.set('sprites', o);

// ---------- names ----------
const slug = s => String(s).toLowerCase().replace(/\.(png|jpe?g|webp|gif|avif|glb)$/, '')
  .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'sprite';
function modelSlug() {
  const j = jobsById[S.shownJobId];
  return slug(j ? (j.name || j.original_name || j.id) : 'model');
}
// "Armature|Walking|baselayer" → "walking"
function clipNames(clips) {
  const used = new Set();
  return clips.map((c, i) => {
    const parts = String(c.name || '').split('|').filter(p => p && !/^(armature|baselayer)$/i.test(p));
    let n = slug(parts[parts.length - 1] || `clip_${i + 1}`);
    let u = n, k = 2;
    while (used.has(u)) u = `${n}_${k++}`;
    used.add(u);
    return u;
  });
}

// ---------- posing ----------
function rootBone(model) {
  let r = null;
  model.traverse(x => { if (!r && x.isBone && !x.parent?.isBone) r = x; });
  return r;
}
// Poses the live model at a clip time; restore() puts the viewer's playback back.
// Split-out objects are static and never posed.
function makePoser(inPlace) {
  const mixer = S.mixer, root = inPlace ? rootBone(S.currentModel) : null;
  const prev = S.activeAction && { a: S.activeAction, time: S.activeAction.time, paused: S.activeAction.paused };
  const bases = new Map();
  let touched = false;
  function raw(clip, t) {
    touched = true;
    mixer.stopAllAction();
    const a = mixer.clipAction(clip);
    a.reset(); a.play(); a.time = t;
    mixer.update(0);
  }
  return {
    pose(subj, clip, t) {
      if (subj === S.currentModel && clip && mixer) {
        if (root && !bases.has(clip)) { raw(clip, 0); bases.set(clip, root.position.clone()); }
        raw(clip, t);
        if (root) { const b = bases.get(clip); root.position.x = b.x; root.position.z = b.z; }  // walk in place
      }
      subj.updateMatrixWorld(true);
    },
    restore() {
      if (!mixer || !touched) return;
      mixer.stopAllAction();
      if (prev) { prev.a.reset(); prev.a.play(); prev.a.time = prev.time; prev.a.paused = prev.paused; mixer.update(0); }
      else S.currentModel.traverse(x => { if (x.isSkinnedMesh) x.skeleton.pose(); });  // back to the rest pose
    },
  };
}
// frame list for one sheet: evenly spaced over one loop (a still = one frame)
function frameTimes(clip, n) {
  if (!clip) return [0];
  const d = clip.duration || 1;
  return Array.from({ length: n }, (_, i) => (i * d) / n);
}

// Samples a subject's surface over every frame that will be rendered. The points
// (relative to a ground pivot under it) are projected per view in framesFor(), so
// one fixed frame fits all directions and frames: same scale everywhere, and the
// feet / base land on the same pixel in every frame.
function measure(poser, subj, jobs) {
  const v = new THREE.Vector3(), pts = [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const { clip, t } of jobs) {
    poser.pose(subj, clip, t);
    subj.traverse(m => {
      if (!m.isMesh || !m.visible || m.userData.bone || !m.geometry?.attributes.position) return;
      const idx = m.geometry.index;
      const n = idx ? idx.count : m.geometry.attributes.position.count, step = Math.max(1, Math.floor(n / 3000));
      for (let k = 0; k < n; k += step) {
        m.getVertexPosition(idx ? idx.getX(k) : k, v).applyMatrix4(m.matrixWorld);
        pts.push(v.x, v.y, v.z);
        if (v.x < minX) minX = v.x; if (v.x > maxX) maxX = v.x;
        if (v.y < minY) minY = v.y; if (v.y > maxY) maxY = v.y;
        if (v.z < minZ) minZ = v.z; if (v.z > maxZ) maxZ = v.z;
      }
    });
  }
  const pivot = new THREE.Vector3((minX + maxX) / 2, minY, (minZ + maxZ) / 2);
  const rel = new Float32Array(pts.length);
  for (let i = 0; i < pts.length; i += 3) {
    rel[i] = pts[i] - pivot.x; rel[i + 1] = pts[i + 1] - pivot.y; rel[i + 2] = pts[i + 2] - pivot.z;
  }
  return { pivot, pts: rel, size: Math.max(maxX - minX, maxY - minY, maxZ - minZ) || 1 };
}
// Screen-space extent of the sampled points over the rendered directions (camera at +Z,
// tilted down by the pitch). x is kept symmetric around the pivot so flipped sprites line up.
function extents(m, pitch, dirs) {
  const cp = Math.cos(pitch), sp = Math.sin(pitch), p = m.pts;
  let halfW = 0, lo = Infinity, hi = -Infinity;
  for (const dir of dirs) {
    const a = (YAW[dir] + +o.facing) * DEG, ca = Math.cos(a), sa = Math.sin(a);
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i] * ca + p[i + 2] * sa, z = -p[i] * sa + p[i + 2] * ca;
      const y = p[i + 1] * cp - z * sp;
      if (Math.abs(x) > halfW) halfW = Math.abs(x);
      if (y < lo) lo = y;
      if (y > hi) hi = y;
    }
  }
  return { halfW: halfW || 0.5, lo, hi };
}

// ---------- splitting a static model into separate objects ----------
// Generated models usually arrive as one mesh even when they show several props.
// Pieces are found by connectivity (welded by position), then pieces that touch or
// nearly touch are merged (a coin pile stays one pile), and tiny strays join their
// nearest object. Returns [] when there's only one object.
function splitObjects(model) {
  model.updateMatrixWorld(true);
  const v = new THREE.Vector3(), nm = new THREE.Matrix3(), parts = [];
  const box = new THREE.Box3();
  model.traverse(m => {
    if (!m.isMesh || !m.visible || m.userData.bone) return;
    const shown = m.geometry, g = m.userData.origGeo || m.geometry;
    if (!g.attributes.position) return;
    m.geometry = g;  // measure the real topology, not a shading variant
    const n = g.attributes.position.count, pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      m.getVertexPosition(i, v).applyMatrix4(m.matrixWorld);
      pos[i * 3] = v.x; pos[i * 3 + 1] = v.y; pos[i * 3 + 2] = v.z;
      box.expandByPoint(v);
    }
    m.geometry = shown;
    let nor = null;
    if (g.attributes.normal) {
      nm.getNormalMatrix(m.matrixWorld);
      nor = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        v.fromBufferAttribute(g.attributes.normal, i).applyMatrix3(nm).normalize();
        nor[i * 3] = v.x; nor[i * 3 + 1] = v.y; nor[i * 3 + 2] = v.z;
      }
    }
    const index = g.index ? g.index.array : null;
    parts.push({ mesh: m, g, pos, nor, index, tris: (index ? index.length : n) / 3,
      posAttr: new THREE.BufferAttribute(pos, 3), norAttr: nor && new THREE.BufferAttribute(nor, 3) });
  });
  const size = box.getSize(new THREE.Vector3()).length() || 1;
  const q = size * 1e-4;

  // union-find over welded vertices
  const par = [];
  const find = a => { while (par[a] !== a) { par[a] = par[par[a]]; a = par[a]; } return a; };
  const union = (a, b) => { a = find(a); b = find(b); if (a !== b) par[b] = a; };
  const ids = new Map();
  for (const p of parts) {
    const n = p.pos.length / 3;
    p.vid = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const k = `${Math.round(p.pos[i * 3] / q)},${Math.round(p.pos[i * 3 + 1] / q)},${Math.round(p.pos[i * 3 + 2] / q)}`;
      let id = ids.get(k);
      if (id === undefined) { id = par.length; par.push(id); ids.set(k, id); }
      p.vid[i] = id;
    }
    const V = t => (p.index ? p.index[t] : t);
    for (let t = 0; t < p.tris; t++) {
      union(p.vid[V(t * 3)], p.vid[V(t * 3 + 1)]);
      union(p.vid[V(t * 3)], p.vid[V(t * 3 + 2)]);
    }
  }
  // connected pieces with bounding boxes
  const compOf = new Map(), comps = [];
  for (const p of parts) {
    p.comp = new Int32Array(p.tris);
    const V = t => (p.index ? p.index[t] : t);
    for (let t = 0; t < p.tris; t++) {
      const r = find(p.vid[V(t * 3)]);
      let c = compOf.get(r);
      if (c === undefined) { c = comps.length; compOf.set(r, c); comps.push({ min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity], tris: 0 }); }
      p.comp[t] = c;
      const cc = comps[c];
      cc.tris++;
      for (let k = 0; k < 3; k++) {
        const vi = V(t * 3 + k) * 3;
        for (let a = 0; a < 3; a++) {
          const x = p.pos[vi + a];
          if (x < cc.min[a]) cc.min[a] = x;
          if (x > cc.max[a]) cc.max[a] = x;
        }
      }
    }
  }
  // merge pieces that touch or nearly touch (sweep along x)
  const gap = size * 0.015;
  const cpar = comps.map((_, i) => i);
  const cfind = a => { while (cpar[a] !== a) { cpar[a] = cpar[cpar[a]]; a = cpar[a]; } return a; };
  const cunion = (a, b) => { a = cfind(a); b = cfind(b); if (a !== b) cpar[b] = a; };
  const order = comps.map((_, i) => i).sort((a, b) => comps[a].min[0] - comps[b].min[0]);
  for (let i = 0; i < order.length; i++) {
    const A = comps[order[i]];
    for (let j = i + 1; j < order.length && comps[order[j]].min[0] <= A.max[0] + gap; j++) {
      const B = comps[order[j]];
      if (B.min[1] <= A.max[1] + gap && A.min[1] <= B.max[1] + gap &&
          B.min[2] <= A.max[2] + gap && A.min[2] <= B.max[2] + gap) cunion(order[i], order[j]);
    }
  }
  const clusterOf = new Map(), clusters = [];
  comps.forEach((c, i) => {
    const r = cfind(i);
    let k = clusterOf.get(r);
    if (k === undefined) { k = clusters.length; clusterOf.set(r, k); clusters.push({ min: [...c.min], max: [...c.max], tris: 0, into: k }); }
    const cl = clusters[k];
    cl.tris += c.tris;
    for (let a = 0; a < 3; a++) { cl.min[a] = Math.min(cl.min[a], c.min[a]); cl.max[a] = Math.max(cl.max[a], c.max[a]); }
    c.cluster = k;
  });
  // tiny strays (dust, a lone far-off coin) join the nearest real object
  const biggest = Math.max(...clusters.map(c => c.tris));
  const ext = c => Math.max(c.max[0] - c.min[0], c.max[1] - c.min[1], c.max[2] - c.min[2]);
  const real = clusters.filter(c => c.tris >= biggest * 0.02 || ext(c) >= size * 0.08);
  if (real.length < 2) return [];
  const centre = c => [0, 1, 2].map(a => (c.min[a] + c.max[a]) / 2);
  for (const c of clusters) {
    if (real.includes(c)) continue;
    const cc = centre(c);
    let best = null, bd = Infinity;
    for (const r of real) {
      const rc = centre(r), d = (rc[0] - cc[0]) ** 2 + (rc[1] - cc[1]) ** 2 + (rc[2] - cc[2]) ** 2;
      if (d < bd) { bd = d; best = r; }
    }
    c.into = clusters.indexOf(best);
  }
  // name in reading order as seen from the front: back row first, left to right
  const rowTol = size * 0.12;
  const sorted = [...real].sort((a, b) => {
    const za = centre(a)[2], zb = centre(b)[2];
    return Math.abs(za - zb) > rowTol ? za - zb : centre(a)[0] - centre(b)[0];
  });
  const objects = sorted.map((c, i) => ({ name: `object_${i + 1}`, on: true, key: clusters.indexOf(c), group: new THREE.Group() }));
  const byKey = new Map(objects.map(ob => [ob.key, ob]));
  for (const p of parts) {
    // triangles per (object, material slot)
    const lists = new Map();
    const matOf = t => {
      if (!Array.isArray(p.mesh.material)) return -1;
      const gr = p.g.groups.find(G => t * 3 >= G.start && t * 3 < G.start + G.count);
      return gr ? gr.materialIndex : 0;
    };
    const V = t => (p.index ? p.index[t] : t);
    for (let t = 0; t < p.tris; t++) {
      const ob = byKey.get(clusters[comps[p.comp[t]].cluster].into);
      const key = `${ob.key}|${matOf(t)}`;
      let l = lists.get(key);
      if (!l) { l = { ob, mat: matOf(t), idx: [] }; lists.set(key, l); }
      l.idx.push(V(t * 3), V(t * 3 + 1), V(t * 3 + 2));
    }
    for (const { ob, mat, idx } of lists.values()) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', p.posAttr);
      if (p.norAttr) geo.setAttribute('normal', p.norAttr);
      for (const [name, attr] of Object.entries(p.g.attributes))
        if (!['position', 'normal', 'tangent', 'skinIndex', 'skinWeight'].includes(name)) geo.setAttribute(name, attr);
      geo.setIndex(new THREE.BufferAttribute(new Uint32Array(idx), 1));
      const mesh = new THREE.Mesh(geo, mat < 0 ? p.mesh.material : p.mesh.material[mat]);
      mesh.castShadow = true;
      ob.group.add(mesh);
    }
  }
  for (const ob of objects) ob.tris = ob.group.children.reduce((s, m) => s + m.geometry.index.count / 3, 0);
  return objects;
}
function disposeObjects(list) {
  for (const ob of list) ob.group.traverse(m => { if (m.isMesh) m.geometry.dispose(); });
}

// ---------- the render stage (own WebGL context, so output is tone-mapped sRGB like the viewer) ----------
let stage = null;
function getStage() {
  if (stage) return stage;
  const r = new THREE.WebGLRenderer({ alpha: true, antialias: false, preserveDrawingBuffer: true, premultipliedAlpha: false });
  r.setPixelRatio(1);
  r.outputColorSpace = THREE.SRGBColorSpace;
  r.shadowMap.enabled = true;
  r.shadowMap.type = THREE.PCFSoftShadowMap;
  r.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  const pm = new THREE.PMREMGenerator(r);
  scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
  pm.dispose();
  const pivot = new THREE.Group();
  const key = new THREE.DirectionalLight(0xffffff, 1.5);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.bias = -0.0005;
  const amb = new THREE.AmbientLight(0xffffff, 0.35);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.ShadowMaterial({ opacity: 0.32 }));
  ground.receiveShadow = true;
  scene.add(pivot, key, key.target, amb, ground);
  const cam = new THREE.OrthographicCamera();
  stage = { r, scene, pivot, key, amb, ground, cam, frame: null };
  return stage;
}
function disposeStage() {
  if (!stage) return;
  stage.scene.environment?.dispose();
  stage.r.dispose();
  stage.r.forceContextLoss();
  stage = null;
}

// One camera frame per subject. "Same scale" gives every subject the same frame
// (relative sizes kept, base on the same pixel row); "fit" fills each cell.
function makeFrame(halfW, lo, hi, size, pivotWorld) {
  const side = Math.max(2 * halfW, hi - lo) * (1 + (2 * o.pad) / 100);
  const cy = (lo + hi) / 2;
  return { pivotWorld, side, cy, size, pivot: { x: 0.5, y: (0 - (cy - side / 2)) / side } };
}
function framesFor(entries, poser) {
  const phi = o.pitch[o.view] * DEG, dirs = dirList();
  const subjects = [...new Set(entries.map(e => e.subj))];
  const per = subjects.map(subj => {
    const m = ensureMeasured(poser, subj, entries.filter(e => e.subj === subj));
    return { subj, m, ...extents(m, phi, dirs) };
  });
  const out = new Map();
  if (o.scaleMode === 'fit' || per.length === 1) {
    for (const p of per) out.set(p.subj, makeFrame(p.halfW, p.lo, p.hi, p.m.size, p.m.pivot));
  } else {
    const halfW = Math.max(...per.map(p => p.halfW)), lo = Math.min(...per.map(p => p.lo));
    const hi = Math.max(...per.map(p => p.hi)), size = Math.max(...per.map(p => p.m.size));
    for (const p of per) out.set(p.subj, makeFrame(halfW, lo, hi, size, p.m.pivot));
  }
  return out;
}

// Aim the ortho camera + lights for a subject's frame.
function aim(st, f) {
  const phi = o.pitch[o.view] * DEG, side = f.side, D = f.size * 10 + 10;
  const cam = st.cam;
  Object.assign(cam, { left: -side / 2, right: side / 2, top: f.cy + side / 2, bottom: f.cy - side / 2, near: 0.01, far: D * 3 });
  cam.position.set(0, D * Math.sin(phi), D * Math.cos(phi));
  cam.up.set(0, phi > 89.5 * DEG ? 0 : 1, phi > 89.5 * DEG ? -1 : 0);  // straight down: keep "up" = screen up
  cam.lookAt(0, 0, 0);
  cam.updateProjectionMatrix();
  // key light fixed to the screen (upper left, in front) so every direction is lit alike
  const dir = new THREE.Vector3(-0.55, 0.8, 0.65).normalize().applyQuaternion(cam.quaternion);
  st.key.position.copy(dir).multiplyScalar(D);
  st.key.target.position.set(0, 0, 0);
  const sc = st.key.shadow.camera;
  Object.assign(sc, { left: -side, right: side, top: side, bottom: -side, near: 0.1, far: D * 3 });
  sc.updateProjectionMatrix();
  st.key.color.set(L.keyColor);
  st.key.intensity = 0.6 + L.key * 0.9;
  st.amb.intensity = 0.25 + L.fill;
  st.r.toneMapping = renderer.toneMapping;
  st.r.toneMappingExposure = L.exposure;
  st.ground.scale.setScalar(side * 3);
  st.ground.visible = o.shadow;
  st.key.castShadow = o.shadow;
  st.frame = f;
  return f;
}

// Toon / flat shading: temporarily swap the subjects' materials (restored after).
let swapped = null, gradTex = null;
function toonGradient() {
  const t = new THREE.DataTexture(new Uint8Array([105, 185, 255]), 3, 1, THREE.RedFormat);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
}
function swapMaterials(mode, roots) {
  if (mode === 'lit' || swapped) return;
  swapped = new Map();
  const grad = gradTex = mode === 'toon' ? toonGradient() : null;
  const conv = m => {
    const base = { map: m.map || null, color: m.color?.clone() || new THREE.Color(1, 1, 1), transparent: m.transparent,
      opacity: m.opacity, alphaTest: m.alphaTest, side: m.side, vertexColors: m.vertexColors };
    return mode === 'toon' ? new THREE.MeshToonMaterial({ ...base, gradientMap: grad })
      : new THREE.MeshBasicMaterial({ ...base, toneMapped: false });
  };
  for (const root of new Set(roots)) root.traverse(x => {
    if (!x.isMesh || x.userData.bone || swapped.has(x)) return;
    swapped.set(x, x.material);
    x.material = Array.isArray(x.material) ? x.material.map(conv) : conv(x.material);
  });
}
function restoreMaterials() {
  if (!swapped) return;
  for (const [x, mat] of swapped) {
    (Array.isArray(x.material) ? x.material : [x.material]).forEach(m => m.dispose());
    x.material = mat;
  }
  swapped = null;
  gradTex?.dispose();
  gradTex = null;
}

// Render one direction of a subject into the stage canvas. The live model is borrowed
// from the viewer for this synchronous call; split-out objects live outside any scene.
function renderDir(st, subj, yaw, px) {
  const live = subj === S.currentModel;
  const prev = { parent: subj.parent, pos: subj.position.clone() };
  const hidden = [], culled = [];
  subj.traverse(x => {
    if (x.isMesh && x.userData.bone && x.visible) { x.visible = false; hidden.push(x); }  // joint markers
    if (x.isMesh && x.frustumCulled) { x.frustumCulled = false; culled.push(x); }
  });
  st.pivot.add(subj);
  subj.position.copy(prev.pos).sub(st.frame.pivotWorld);
  st.pivot.rotation.y = (yaw + +o.facing) * DEG;
  if (st.r.domElement.width !== px) st.r.setSize(px, px, false);
  try {
    st.r.render(st.scene, st.cam);
  } finally {
    if (live) prev.parent.add(subj); else st.pivot.remove(subj);
    subj.position.copy(prev.pos);
    hidden.forEach(x => { x.visible = true; });
    culled.forEach(x => { x.frustumCulled = true; });
  }
  return st.r.domElement;
}

// ---------- pixel-art post-processing ----------
function hardAlpha(d) {
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] >= 128) d[i + 3] = 255;
    else { d[i] = d[i + 1] = d[i + 2] = d[i + 3] = 0; }
  }
}
// median-cut palette over opaque pixels (sampled), shared by every sheet of a size
function medianCut(datas, k) {
  const px = [];
  let total = 0;
  for (const d of datas) for (let i = 3; i < d.length; i += 4) if (d[i]) total++;
  const every = Math.max(1, Math.floor(total / 60000));
  let c = 0;
  for (const d of datas) for (let i = 0; i < d.length; i += 4) if (d[i + 3] && (c++ % every === 0)) px.push([d[i], d[i + 1], d[i + 2]]);
  if (!px.length) return [];
  let boxes = [px];
  while (boxes.length < k) {
    let bi = -1, best = 0, ch = 0;
    boxes.forEach((b, i) => {
      if (b.length < 2) return;
      for (let cc = 0; cc < 3; cc++) {
        let lo = 255, hi = 0;
        for (const p of b) { if (p[cc] < lo) lo = p[cc]; if (p[cc] > hi) hi = p[cc]; }
        if (hi - lo > best) { best = hi - lo; bi = i; ch = cc; }
      }
    });
    if (bi < 0) break;
    const b = boxes[bi].sort((p, q) => p[ch] - q[ch]);
    const mid = b.length >> 1;
    boxes.splice(bi, 1, b.slice(0, mid), b.slice(mid));
  }
  return boxes.map(b => [0, 1, 2].map(cc => Math.round(b.reduce((s, p) => s + p[cc], 0) / b.length)));
}
function applyPalette(d, pal) {
  const cache = new Map();
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3]) continue;
    const key = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
    let best = cache.get(key);
    if (!best) {
      let bd = Infinity;
      for (const p of pal) {
        const e = (p[0] - d[i]) ** 2 + (p[1] - d[i + 1]) ** 2 + (p[2] - d[i + 2]) ** 2;
        if (e < bd) { bd = e; best = p; }
      }
      cache.set(key, best);
    }
    d[i] = best[0]; d[i + 1] = best[1]; d[i + 2] = best[2];
  }
}
// 1px dark outline around the silhouette, kept inside each cell
function outline(d, w, h, cell) {
  const src = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) src[i] = d[i * 4 + 3] ? 1 : 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (src[i]) continue;
    const cx = x % cell, cy = y % cell;
    const near = (cx > 0 && src[i - 1]) || (cx < cell - 1 && src[i + 1]) || (cy > 0 && src[i - w]) || (cy < cell - 1 && src[i + w]);
    if (near) { d[i * 4] = 18; d[i * 4 + 1] = 16; d[i * 4 + 2] = 22; d[i * 4 + 3] = 255; }
  }
}
function postProcess(canvases, cell) {
  if (!o.pixel) return;
  const ctxs = canvases.map(c => c.getContext('2d', { willReadFrequently: true }));
  const imgs = ctxs.map((g, i) => g.getImageData(0, 0, canvases[i].width, canvases[i].height));
  imgs.forEach(im => hardAlpha(im.data));
  if (+o.palette) {
    const pal = medianCut(imgs.map(im => im.data), +o.palette);
    imgs.forEach(im => applyPalette(im.data, pal));
  }
  if (o.outline) imgs.forEach(im => outline(im.data, im.width, im.height, cell));
  imgs.forEach((im, i) => ctxs[i].putImageData(im, 0, 0));
}

// supersampling for smooth sprites; pixel art renders at the exact size
const superSample = cell => (o.pixel ? 1 : Math.max(1, Math.min(4, Math.floor(2048 / cell))));
function drawCell(ctx, src, x, y, cell) {
  ctx.imageSmoothingEnabled = !o.pixel;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, src.width, src.height, x, y, cell, cell);
}

// ---------- engine metadata ----------
const hex = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => b.toString(16).padStart(2, '0')).join('');
function texturePackerJson(file, sheetW, sheetH, cell, frames, pivot) {
  const out = { frames: {}, meta: { app: 'MeshForge', version: '1', image: file, format: 'RGBA8888', size: { w: sheetW, h: sheetH }, scale: '1' } };
  for (const f of frames) {
    out.frames[f.name] = {
      frame: { x: f.x, y: f.y, w: cell, h: cell }, rotated: false, trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w: cell, h: cell }, sourceSize: { w: cell, h: cell },
      pivot: { x: pivot.x, y: +(1 - pivot.y).toFixed(4) },  // TexturePacker pivots are from the top-left
    };
  }
  return JSON.stringify(out, null, 1);
}
// Unity TextureImporter .meta with the sheet pre-sliced into named sprites, pivot at the feet
function unityMeta(sheetH, cell, frames, pivot) {
  const sprites = frames.map((f, i) => `    - serializedVersion: 2
      name: ${f.name}
      rect:
        serializedVersion: 2
        x: ${f.x}
        y: ${sheetH - f.y - cell}
        width: ${cell}
        height: ${cell}
      alignment: 9
      pivot: {x: ${pivot.x}, y: ${pivot.y.toFixed(4)}}
      border: {x: 0, y: 0, z: 0, w: 0}
      outline: []
      physicsShape: []
      tessellationDetail: 0
      bones: []
      spriteID: ${hex(16)}
      internalID: ${21300000 + i * 2}
      vertices: []
      indices:
      edges: []
      weights: []`).join('\n');
  const ids = frames.map((f, i) => `      ${f.name}: ${21300000 + i * 2}`).join('\n');
  const filter = o.pixel ? 0 : 1;
  return `fileFormatVersion: 2
guid: ${hex(16)}
TextureImporter:
  internalIDToNameTable: []
  externalObjects: {}
  serializedVersion: 12
  mipmaps:
    mipMapMode: 0
    enableMipMap: 0
    sRGBTexture: 1
    linearTexture: 0
    fadeOut: 0
    borderMipMap: 0
    mipMapsPreserveCoverage: 0
    alphaTestReferenceValue: 0.5
    mipMapFadeDistanceStart: 1
    mipMapFadeDistanceEnd: 3
  bumpmap:
    convertToNormalMap: 0
    externalNormalMap: 0
    heightScale: 0.25
    normalMapFilter: 0
  isReadable: 0
  streamingMipmaps: 0
  streamingMipmapsPriority: 0
  grayScaleToAlpha: 0
  generateCubemap: 6
  cubemapConvolution: 0
  seamlessCubemap: 0
  textureFormat: 1
  maxTextureSize: 8192
  textureSettings:
    serializedVersion: 2
    filterMode: ${filter}
    aniso: 1
    mipBias: 0
    wrapU: 1
    wrapV: 1
    wrapW: 1
  nPOTScale: 0
  lightmap: 0
  compressionQuality: 50
  spriteMode: 2
  spriteExtrude: 1
  spriteMeshType: 0
  alignment: 9
  spritePivot: {x: ${pivot.x}, y: ${pivot.y.toFixed(4)}}
  spritePixelsToUnits: ${cell}
  spriteBorder: {x: 0, y: 0, z: 0, w: 0}
  spriteGenerateFallbackPhysicsShape: 1
  alphaUsage: 1
  alphaIsTransparency: 1
  spriteTessellationDetail: -1
  textureType: 8
  textureShape: 1
  singleChannelComponent: 0
  maxTextureSizeSet: 0
  compressionQualitySet: 0
  textureFormatSet: 0
  ignorePngGamma: 0
  applyGammaDecoding: 0
  platformSettings:
  - serializedVersion: 3
    buildTarget: DefaultTexturePlatform
    maxTextureSize: 8192
    resizeAlgorithm: 0
    textureFormat: -1
    textureCompression: ${o.pixel ? 0 : 1}
    compressionQuality: 50
    crunchedCompression: 0
    allowsAlphaSplitting: 0
    overridden: 0
    androidETC2FallbackOverride: 0
    forceMaximumCompressionQuality_BC6H_BC7: 0
  spriteSheet:
    serializedVersion: 2
    sprites:
${sprites}
    outline: []
    physicsShape: []
    bones: []
    spriteID:
    internalID: 0
    vertices: []
    indices:
    edges: []
    weights: []
    secondaryTextures: []
    nameFileIdTable:
${ids}
  spritePackingTag:
  pSDRemoveMatte: 0
  pSDShowRemoveMatteOption: 0
  userData:
  assetBundleName:
  assetBundleVariant:
`;
}
// Godot 4 SpriteFrames resource: one animation per <clip>_<direction>
function godotTres(folder, sheets, cell) {
  const ext = [], subs = [], anims = [];
  let sub = 0;
  sheets.forEach((sh, si) => {
    const eid = `${si + 1}_${hex(3)}`;
    ext.push(`[ext_resource type="Texture2D" path="${folder}${sh.file}" id="${eid}"]`);
    sh.dirs.forEach((dir, row) => {
      const frames = [];
      for (let col = 0; col < sh.cols; col++) {
        const id = `AtlasTexture_${++sub}`;
        subs.push(`[sub_resource type="AtlasTexture" id="${id}"]\natlas = ExtResource("${eid}")\nregion = Rect2(${col * cell}, ${row * cell}, ${cell}, ${cell})`);
        frames.push(`{\n"duration": 1.0,\n"texture": SubResource("${id}")\n}`);
      }
      anims.push(`{\n"frames": [${frames.join(', ')}],\n"loop": ${sh.loop},\n"name": &"${sh.anim}_${dir}",\n"speed": ${sh.fps.toFixed(1)}\n}`);
    });
  });
  return `[gd_resource type="SpriteFrames" load_steps=${ext.length + subs.length + 1} format=3]\n\n${ext.join('\n')}\n\n${subs.join('\n\n')}\n\n[resource]\nanimations = [${anims.join(', ')}]\n`;
}
function readme(meta) {
  const pivots = [...new Set(meta.sheets.map(s => s.pivot.y))];
  const pv = { x: 0.5, y: pivots[0] };
  const godotOffsets = pivots.length === 1
    ? meta.sizes.map(s => `    ${s}px: offset = Vector2(0, ${-Math.round((0.5 - pv.y) * s)})`).join('\n')
    : '    (each sheet has its own pivot — see "pivot" per sheet in sprites.json: offset.y = -(0.5 - pivot.y) * size)';
  const animated = meta.sheets.some(s => s.frames > 1);
  const kind = animated ? 'animation' : 'object';
  return `MeshForge sprite sheets — ${meta.model}
${'='.repeat(40)}

View: ${VIEWS[meta.view].label}, camera tilt ${meta.pitch}°, orthographic
Directions (one row each, top to bottom): ${meta.directions.join(', ')}
  "down" faces the camera, "right" faces screen-right.${meta.view === 'side' && meta.directions.length === 1 ? '\n  Only "right" is rendered — flip the sprite horizontally for "left".' : ''}
Frame size(s): ${meta.sizes.map(s => s + 'px').join(', ')} (square cells, no gaps)
Pivot (feet / base): ${pivots.length === 1 ? `x = 0.5, y = ${pv.y} from the bottom of each cell` : 'per sheet, see sprites.json'}
${meta.scale ? `Scale: ${meta.scale === 'shared' ? 'same for every object (relative sizes kept)' : 'each object fitted to its cell'}\n` : ''}Sheets: ${meta.sheets.map(a => a.frames > 1 ? `${a.name} (${a.frames} frames @ ${a.fps} fps, loop)` : `${a.name} (still)`).join('; ')}

Folders
-------
<size>px/<model>_<${kind}>.png       sprite sheet: rows = directions, columns = frames
<size>px/<model>_<${kind}>.json      TexturePacker JSON (hash) — Phaser, Defold, PixiJS, ...
<size>px/<model>_<${kind}>.png.meta  Unity import settings, pre-sliced with pivots
<size>px/<model>.tres                Godot 4 SpriteFrames with every sheet
sprites.json                         everything above in one file

Godot 4
-------
1. Copy the <size>px folder to ${meta.godotFolder}
   (the .tres expects the PNGs there; change "Godot folder" in MeshForge to match your project).
2. ${animated ? 'Add an AnimatedSprite2D and set Sprite Frames to <model>.tres.' : 'Use a PNG directly as a Sprite2D texture (one direction = one cell; set Hframes/Vframes to pick a cell),\n   or add an AnimatedSprite2D with <model>.tres to switch directions by name.'}
   Animations are named <${kind}>_<direction>, e.g. ${meta.sheets[0].name}_${meta.directions[0]}.
3. To put the ${animated ? 'feet' : 'base'} on the node's origin, keep "Centered" on and set:
${godotOffsets}
${meta.pixelArt ? '4. Pixel art: Project Settings > Rendering > Textures > Default Texture Filter = Nearest.\n' : ''}
Unity
-----
Copy a <size>px folder (PNG + .png.meta together) into Assets/. The sheets import as
Sprite (Multiple), already sliced into <model>_<${kind}>_<direction>${animated ? '_<frame>' : ''} with the pivot at the
${animated ? 'feet' : 'base'} and ${meta.pixelArt ? 'Point filtering, no compression' : 'Bilinear filtering'}; Pixels Per Unit = the frame size (1 cell = 1 unit).
If the slices don't appear (Unity versions differ), open the Sprite Editor and use
Slice > Grid By Cell Size with the frame size and a Custom pivot (values in sprites.json).
${animated ? 'Select a row of frames and drag them into the scene to create an animation clip.\n' : ''}`;
}

// ---------- the dialog ----------
let clips = [], names = [], busy = false, cancelled = false;
let objects = [], objectsFor = null;  // split-out objects of the current (static) model
let selDir = null, selObj = 0, playTimer = null, previewTimer = null;
const measureCache = new Map();  // subject -> { key, m }

const splitting = () => !clips.length && o.split === 'objects' && objects.length > 1;
// entry = one sheet: an animation of the model, the whole still model, or one split-out object
function entries() {
  if (clips.length) {
    return [...document.querySelectorAll('#spAnims input.spClip')].filter(b => b.checked)
      .map(b => ({ name: names[+b.value], subj: S.currentModel, clip: clips[+b.value], frames: +o.frames }));
  }
  if (splitting()) return objects.filter(ob => ob.on).map(ob => ({ name: ob.name, subj: ob.group, clip: null, frames: 1 }));
  return [{ name: 'still', subj: S.currentModel, clip: null, frames: 1 }];
}
function dirList() { return VIEWS[o.view].dirs[o.dirs[o.view]]; }
const frameName = (base, e, dir, col) => `${base}_${e.name}_${dir}${e.frames > 1 ? `_${col}` : ''}`;

function buildForm() {
  for (const b of document.querySelectorAll('#spView button')) b.classList.toggle('on', b.dataset.v === o.view);
  const v = VIEWS[o.view];
  $('spDirs').innerHTML = Object.keys(v.dirs).map(k => `<option value="${k}">${v.dirLabels[k]}</option>`).join('');
  if (!v.dirs[o.dirs[o.view]]) o.dirs[o.view] = v.defDirs;
  $('spDirs').value = o.dirs[o.view];
  Object.assign($('spPitch'), { min: v.min, max: v.max });
  $('spPitch').value = o.pitch[o.view];
  showPitch();
  $('spFacing').value = String(o.facing);
  $('spFrames').value = String(o.frames);
  $('spInPlace').checked = o.inPlace;
  for (const c of document.querySelectorAll('#spSizes input')) c.checked = o.sizes.includes(+c.value);
  $('spShade').value = o.shade;
  $('spPixel').checked = o.pixel;
  $('spPalette').value = String(o.palette);
  $('spOutline').checked = o.outline;
  $('spPixelRow').style.display = o.pixel ? '' : 'none';
  $('spPad').value = o.pad;
  $('spPadVal').textContent = `${o.pad}%`;
  $('spShadow').checked = o.shadow;
  const animated = clips.length > 0;
  $('spFramesRow').style.display = animated ? '' : 'none';
  $('spInPlaceRow').style.display = animated && rootBone(S.currentModel) ? '' : 'none';
  $('spAnimSec').textContent = animated ? 'Animation' : 'Objects';
  syncPackBoxes();
}
function buildAnimList() {
  const wrap = $('spAnims');
  if (!clips.length) {
    const n = objects.length;
    wrap.innerHTML = (n > 1 ? `
      <div class="seg spSeg2" id="spSplit" role="radiogroup" aria-label="Objects">
        <button data-split="whole">One sprite</button><button data-split="objects">${n} separate objects</button>
      </div>
      <div class="spRow" id="spScaleRow"><span>Scale</span>
        <select id="spScale"><option value="shared">Same for all — keep relative sizes</option><option value="fit">Fit each object to its cell</option></select>
      </div>
      <div class="hint">${n} objects found in this model. Rename or leave some out in the preview.</div>`
      : '<div class="hint">A still model: each direction gets one frame. (Rig it with 🦴 Rig / Animate to render walk cycles and other animations.)</div>');
    if (n > 1) {
      for (const b of wrap.querySelectorAll('#spSplit button')) {
        b.classList.toggle('on', b.dataset.split === o.split);
        b.onclick = () => { o.split = b.dataset.split; savePrefs(); buildAnimList(); summary(); schedulePreview(); };
      }
      $('spScale').value = o.scaleMode;
      $('spScaleRow').style.display = o.split === 'objects' ? '' : 'none';
      $('spScale').onchange = () => { o.scaleMode = $('spScale').value; savePrefs(); schedulePreview(); };
    }
    return;
  }
  const playing = S.activeAction ? clips.indexOf(S.activeAction.getClip()) : 0;
  wrap.innerHTML = clips.map((c, i) => `<label title="${esc(c.name)}"><input type="checkbox" class="spClip" value="${i}" ${i === (playing < 0 ? 0 : playing) ? 'checked' : ''}>
    <span>${esc(names[i])}</span><span class="hint">${(c.duration || 0).toFixed(1)}s</span></label>`).join('');
}

function readForm() {
  o.dirs[o.view] = $('spDirs').value;
  o.pitch[o.view] = +$('spPitch').value;
  o.facing = +$('spFacing').value;
  o.frames = +$('spFrames').value;
  o.inPlace = $('spInPlace').checked;
  o.sizes = [...document.querySelectorAll('#spSizes input:checked')].map(c => +c.value);
  o.shade = $('spShade').value;
  o.pixel = $('spPixel').checked;
  o.palette = +$('spPalette').value;
  o.outline = $('spOutline').checked;
  o.pad = +$('spPad').value;
  o.shadow = $('spShadow').checked;
  savePrefs();
}

// Views that go into the zip: several = an asset pack (each view keeps its own
// directions + tilt); none ticked = just the view being edited.
const VIEW_ORDER = ['side', 'top', 'iso'];
const FOLDER = { side: 'side_scroller', top: 'top_down', iso: 'isometric' };
function packViews() {
  const p = VIEW_ORDER.filter(v => (o.pack || []).includes(v));
  return p.length > 1 ? p : [o.view];
}
const dirsOf = v => VIEWS[v].dirs[o.dirs[v]] || VIEWS[v].dirs[VIEWS[v].defDirs];
function syncPackBoxes() {
  const views = packViews();
  for (const c of document.querySelectorAll('#spPack input')) c.checked = views.includes(c.value);
  $('spPackHint').textContent = views.length > 1
    ? `Asset pack: ${views.map(v => VIEWS[v].label).join(' + ')}, one folder each. Switch the view above to set its directions and tilt; the preview shows the view you're editing.`
    : 'Tick more views to build an asset pack in one go.';
}

function summary() {
  const es = entries(), views = packViews();
  const big = Math.max(0, ...o.sizes), maxCols = Math.max(1, ...es.map(e => e.frames));
  const per = views.map(v => ({ v, dirs: dirsOf(v), n: es.reduce((s, e) => s + e.frames * dirsOf(v).length, 0) }));
  const perSize = per.reduce((s, q) => s + q.n, 0);
  const h = Math.max(...per.map(q => q.dirs.length)) * big, w = maxCols * big;
  const what = clips.length ? 'animation' : splitting() ? 'object' : 'still model';
  let html;
  if (views.length > 1) {
    html = `<b>${views.length}</b> views × <b>${es.length}</b> ${what}${es.length > 1 ? 's' : ''}` + (clips.length ? ` × <b>${o.frames}</b> frames` : '') +
      ` = <b>${perSize}</b> images per size<br>` +
      per.map(q => `${VIEWS[q.v].label}: ${q.dirs.length} dir${q.dirs.length > 1 ? 's' : ''}, ${o.pitch[q.v]}°`).join(' · ');
  } else {
    const d = per[0].dirs.length;
    html = `<b>${d}</b> direction${d > 1 ? 's' : ''} × <b>${es.length}</b> ${what}${es.length > 1 ? 's' : ''}` +
      (clips.length ? ` × <b>${o.frames}</b> frames` : '') + ` = <b>${perSize}</b> image${perSize > 1 ? 's' : ''} per size`;
  }
  html += `<br>Sizes: ${o.sizes.length ? o.sizes.map(z => `<b>${z}px</b>`).join(', ') : '<span class="warn">pick at least one</span>'}`;
  if (big) html += ` · largest sheet ${w}×${h}px · <b>${perSize * o.sizes.length}</b> images in total`;
  if (w > 8192 || h > 8192) html += `<br><span class="warn">⚠ Over 8192px — too big for many GPUs and Unity's default import. Use fewer frames or a smaller size.</span>`;
  if (!es.length) html += `<br><span class="warn">Pick at least one ${clips.length ? 'animation' : 'object'}.</span>`;
  html += `<br>Zip: PNG sheets, Godot .tres, Unity .meta, TexturePacker JSON, README${views.length > 1 ? ' — per view folder' : ''}.`;
  $('spSummary').innerHTML = html;
  $('spGo').textContent = views.length > 1 ? `Render ${views.length} views & download` : 'Render & download';
  $('spGo').disabled = busy || !o.sizes.length || !es.length || w > 16384 || h > 16384;
}

// bounds are shared by preview + final render; only re-measured when a subject's frame set changes
function ensureMeasured(poser, subj, es) {
  const key = JSON.stringify([es.map(e => e.clip?.uuid || null), o.frames, o.inPlace]);
  const c = measureCache.get(subj);
  if (c && c.key === key) return c.m;
  const jobs = es.flatMap(e => frameTimes(e.clip, e.frames).map(t => ({ clip: e.clip, t })));
  const m = measure(poser, subj, jobs);
  measureCache.set(subj, { key, m });
  return m;
}

function previewCell() { return o.pixel ? Math.min(...(o.sizes.length ? o.sizes : [64])) : 128; }
function renderPreview() {
  clearInterval(playTimer);
  const es = entries(), grid = $('spPreview');
  grid.classList.toggle('pixelated', o.pixel);
  $('spPlayCanvas').classList.toggle('pixelated', o.pixel);
  const split = splitting();
  // with objects, show every object (even excluded ones, so they can be re-included)
  const shown = split ? objects.map(ob => ({ name: ob.name, subj: ob.group, clip: null, frames: 1, ob })) : es;
  if (!shown.length || !S.currentModel) { grid.innerHTML = ''; return; }
  const st = getStage(), poser = makePoser(o.inPlace && clips.length > 0);
  swapMaterials(o.shade, shown.map(e => e.subj));
  try {
    const frames = framesFor(es.length ? es : shown, poser);
    for (const e of shown) if (!frames.has(e.subj)) frames.set(e.subj, framesFor([e], poser).get(e.subj));
    const cell = previewCell(), ss = superSample(cell), dirs = dirList();
    if (!dirs.includes(selDir)) selDir = dirs[0];
    selObj = Math.min(selObj, shown.length - 1);
    const shot = (e, dir, t = 0) => {
      poser.pose(e.subj, e.clip, t);
      aim(st, frames.get(e.subj));
      const c = document.createElement('canvas');
      c.width = c.height = cell;
      drawCell(c.getContext('2d', { willReadFrequently: true }), renderDir(st, e.subj, YAW[dir], cell * ss), 0, 0, cell);
      return c;
    };
    // tiles: one per direction (animation / still) or one per object (split)
    const tiles = split ? shown.map((e, i) => ({ e, i, c: shot(e, dirs[0]) })) : dirs.map(dir => ({ dir, c: shot(shown[0], dir) }));
    postProcess(tiles.map(t => t.c), cell);
    grid.innerHTML = '';
    for (const t of tiles) {
      const d = document.createElement('div');
      d.className = 'spTile' + ((split ? t.i === selObj : t.dir === selDir) ? ' on' : '') + (split && !t.e.ob.on ? ' off' : '');
      d.tabIndex = 0;
      d.appendChild(t.c);
      if (split) {
        const row = document.createElement('div');
        row.className = 'spObjRow';
        row.innerHTML = `<input type="checkbox" ${t.e.ob.on ? 'checked' : ''} aria-label="Include ${esc(t.e.ob.name)}"><input type="text" value="${esc(t.e.ob.name)}" aria-label="Object name" spellcheck="false">`;
        const [chk, txt] = row.querySelectorAll('input');
        chk.onchange = () => { t.e.ob.on = chk.checked; d.classList.toggle('off', !chk.checked); summary(); };
        txt.onchange = () => { t.e.ob.name = slug(txt.value) || t.e.ob.name; txt.value = t.e.ob.name; };
        row.onclick = ev => ev.stopPropagation();
        d.appendChild(row);
        d.onclick = () => { selObj = t.i; renderPreview(); };
      } else {
        d.appendChild(Object.assign(document.createElement('span'), { textContent: t.dir.replace('_', '-') }));
        d.onclick = () => { selDir = t.dir; renderPreview(); };
      }
      d.onkeydown = ev => { if (ev.key === 'Enter' && ev.target === d) d.click(); };
      grid.appendChild(d);
    }
    // player: the chosen direction's animation, or the chosen object turning through its directions
    let seq, fps, label;
    if (split) {
      const e = shown[selObj];
      seq = dirs.map(dir => shot(e, dir));
      fps = 2;
      label = `${esc(e.name)} · all ${dirs.length} direction${dirs.length > 1 ? 's' : ''}`;
    } else {
      const e = shown[0], n = e.frames;
      seq = frameTimes(e.clip, n).map(t => shot(e, selDir, t));
      fps = e.clip ? n / (e.clip.duration || 1) : 1;
      label = `${esc(e.name)} · ${selDir.replace('_', '-')}<br>${n} frame${n > 1 ? 's' : ''}${n > 1 ? ` @ ${fps.toFixed(1)} fps` : ''}`;
    }
    postProcess(seq, cell);
    const pc = $('spPlayCanvas');
    pc.width = pc.height = cell;
    const g = pc.getContext('2d');
    let i = 0;
    const draw = () => { g.clearRect(0, 0, cell, cell); g.drawImage(seq[i % seq.length], 0, 0); i++; };
    draw();
    if (seq.length > 1) playTimer = setInterval(draw, 1000 / Math.min(30, Math.max(1, fps)));
    $('spPlayLabel').innerHTML = `${label}<br>${cell}px preview`;
    $('spPrevHint').textContent = split ? 'one tile per object · untick to leave one out · click to spin it'
      : 'first frame per direction · click one to play it';
  } finally {
    restoreMaterials();
    poser.restore();
  }
}
function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => { if (!$('spriteDlg').hidden && !busy) renderPreview(); }, 120);
}

function packReadme(base, views, sizes) {
  return `MeshForge sprite asset pack — ${base}
${'='.repeat(40)}

${views.map(v => `${FOLDER[v]}/   ${VIEWS[v].label}: ${dirsOf(v).join(', ')} · camera tilt ${o.pitch[v]}°`).join('\n')}

Every view folder has the same layout (<size>px/ folders with PNG sheets, Godot .tres,
Unity .meta and TexturePacker JSON) and its own README with engine import steps.
Frame sizes: ${sizes.map(z => z + 'px').join(', ')}. All views share the model's scale settings,
but each view is framed on its own, so pivots can differ between views (see each sprites.json).
`;
}

async function renderAll() {
  const es = entries(), sizes = [...o.sizes].sort((a, b) => a - b), views = packViews(), multi = views.length > 1;
  const base = modelSlug(), rootDir = `${base}_sprites`, editing = o.view;
  const total = views.reduce((s, v) => s + sizes.length * es.reduce((a, e) => a + e.frames * dirsOf(v).length, 0), 0);
  let done = 0;
  busy = true; cancelled = false;
  clearInterval(playTimer);
  $('spriteBox').classList.add('busy');
  $('spProgress').hidden = false;
  $('spGo').disabled = true;
  $('spCancel').textContent = 'Stop';
  const files = {};
  const st = getStage(), poser = makePoser(o.inPlace && clips.length > 0);
  swapMaterials(o.shade, es.map(e => e.subj));
  try {
    const godotRoot = ($('spGodotPath').value.trim() || `res://sprites/${base}/`).replace(/\/?$/, '/');
    store.set('spritesGodotRoot', godotRoot.replace(`${base}/`, ''));
    const viewMeta = {};
    for (const v of views) {
      o.view = v;  // directions, tilt and framing follow this view (restored in finally)
      const dirs = dirList(), frames = framesFor(es, poser);
      const vdir = multi ? `${rootDir}/${FOLDER[v]}` : rootDir;
      const godotFolder = multi ? `${godotRoot}${FOLDER[v]}/` : godotRoot;
      const metaSheets = es.map(e => ({
        name: e.name, frames: e.frames, loop: e.frames > 1,
        fps: e.clip ? +(e.frames / (e.clip.duration || 1)).toFixed(2) : 1,
        pivot: { x: 0.5, y: +frames.get(e.subj).pivot.y.toFixed(4) }, files: {},
      }));
      for (const cell of sizes) {
        const ss = superSample(cell), sheets = [], canvases = [];
        for (const [ei, e] of es.entries()) {
          const times = frameTimes(e.clip, e.frames), f = frames.get(e.subj);
          const cv = document.createElement('canvas');
          cv.width = times.length * cell; cv.height = dirs.length * cell;
          const g = cv.getContext('2d', { willReadFrequently: true });
          const cells = [];
          for (const [row, dir] of dirs.entries()) {
            for (const [col, t] of times.entries()) {
              if (cancelled) throw new Error('cancelled');
              poser.pose(e.subj, e.clip, t);
              aim(st, f);
              drawCell(g, renderDir(st, e.subj, YAW[dir], cell * ss), col * cell, row * cell, cell);
              cells.push({ name: frameName(base, e, dir, col), x: col * cell, y: row * cell });
              done++;
              if (done % 2 === 0) {
                $('spBarFill').style.width = `${(100 * done / total).toFixed(1)}%`;
                $('spProgText').textContent = `Rendering ${done} / ${total} · ${multi ? VIEWS[v].label + ' · ' : ''}${cell}px`;
                await new Promise(r => setTimeout(r));  // let the page breathe
              }
            }
          }
          canvases.push(cv);
          sheets.push({ anim: e.name, file: `${base}_${e.name}.png`, cols: times.length, dirs, frames: cells,
            loop: e.frames > 1, fps: metaSheets[ei].fps, canvas: cv, pivot: f.pivot });
        }
        $('spProgText').textContent = `Finishing ${multi ? VIEWS[v].label + ' ' : ''}${cell}px sheets…`;
        await new Promise(r => setTimeout(r));
        postProcess(canvases, cell);
        const dir = `${vdir}/${cell}px`;
        for (const [ei, sh] of sheets.entries()) {
          const blob = await new Promise(r => sh.canvas.toBlob(r, 'image/png'));
          files[`${dir}/${sh.file}`] = [new Uint8Array(await blob.arrayBuffer()), { level: 0 }];
          files[`${dir}/${base}_${sh.anim}.json`] = strToU8(texturePackerJson(sh.file, sh.canvas.width, sh.canvas.height, cell, sh.frames, sh.pivot));
          files[`${dir}/${sh.file}.meta`] = strToU8(unityMeta(sh.canvas.height, cell, sh.frames, sh.pivot));
          metaSheets[ei].files[cell] = `${cell}px/${sh.file}`;
        }
        files[`${dir}/${base}.tres`] = strToU8(godotTres(godotFolder.replace(/\/$/, '') + `/${cell}px/`, sheets, cell));
      }
      const meta = {
        generator: 'MeshForge', model: base, view: v, pitch: o.pitch[v], projection: 'orthographic',
        directions: dirs, sizes, pixelArt: o.pixel, palette: o.pixel && +o.palette ? +o.palette : null, shading: o.shade,
        scale: splitting() ? o.scaleMode : null, sheets: metaSheets,
        godotFolder: godotFolder + '<size>px/',
        layout: 'rows = directions (top to bottom, in "directions" order), columns = frames',
      };
      files[`${vdir}/sprites.json`] = strToU8(JSON.stringify(meta, null, 2));
      files[`${vdir}/README.txt`] = strToU8(readme(meta));
      viewMeta[FOLDER[v]] = meta;
    }
    if (multi) {
      files[`${rootDir}/sprites.json`] = strToU8(JSON.stringify({ generator: 'MeshForge', model: base, views: viewMeta }, null, 2));
      files[`${rootDir}/README.txt`] = strToU8(packReadme(base, views, sizes));
    }
    const zip = zipSync(files);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }));
    a.download = `${base} - ${multi ? 'sprite pack' : 'sprites'}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 20000);
    toast(`Sprites ready: ${total} image${total > 1 ? 's' : ''}${multi ? ` in ${views.length} views` : ''} across ${sizes.map(z => z + 'px').join(', ')}.`, 'ok');
  } catch (e) {
    if (e.message !== 'cancelled') { console.error(e); toast('Sprite rendering failed: ' + (e.message || e)); }
    else toast('Sprite rendering stopped.', 'info');
  } finally {
    o.view = editing;
    restoreMaterials();
    poser.restore();
    busy = false;
    $('spriteBox').classList.remove('busy');
    $('spProgress').hidden = true;
    $('spCancel').textContent = 'Cancel';
    summary();
    renderPreview();
  }
}

function openSpriteDialog() {
  if (!S.currentModel) { toast('Open a model from the library first'); return; }
  loadPrefs();
  clips = S.animClips || [];
  names = clipNames(clips);
  measureCache.clear();
  // static models: look for separate objects (cached per model)
  if (objectsFor !== S.currentModel) {
    disposeObjects(objects);
    objects = clips.length ? [] : splitObjects(S.currentModel);
    objectsFor = S.currentModel;
  }
  buildAnimList();
  buildForm();
  const root = store.get('spritesGodotRoot') || 'res://sprites/';
  $('spGodotPath').value = `${root}${modelSlug()}/`;
  $('spriteDlg').hidden = false;
  summary();
  renderPreview();
}
function closeSpriteDialog() {
  if (busy) { cancelled = true; return; }
  clearInterval(playTimer);
  $('spriteDlg').hidden = true;
  disposeStage();
}

// ---------- wiring ----------
for (const b of document.querySelectorAll('#spView button')) b.onclick = () => {
  readForm();
  o.view = b.dataset.v;
  savePrefs();
  buildForm(); summary(); schedulePreview();
};
function showPitch() {
  const p = +$('spPitch').value;
  $('spPitchVal').textContent = `${Number.isInteger(p) ? p : p.toFixed(2)}°`;
  $('spPitchHint').innerHTML = esc(pitchHint(o.view, p)) + (o.view === 'iso'
    ? ' <button class="spPreset" data-p="30">2:1 (30°)</button> <button class="spPreset" data-p="35.26">true (35.26°)</button>' : '');
}
$('spPitch').oninput = () => { showPitch(); readForm(); schedulePreview(); };
$('spPitchHint').addEventListener('click', e => {
  const b = e.target.closest('.spPreset');
  if (!b) return;
  $('spPitch').value = b.dataset.p;
  showPitch(); readForm(); schedulePreview();
});
$('spPad').oninput = () => { $('spPadVal').textContent = `${$('spPad').value}%`; readForm(); schedulePreview(); };
for (const id of ['spDirs', 'spFacing', 'spFrames', 'spInPlace', 'spShade', 'spPixel', 'spPalette', 'spOutline', 'spShadow'])
  $(id).addEventListener('change', () => {
    readForm();
    $('spPixelRow').style.display = o.pixel ? '' : 'none';
    summary(); schedulePreview();
  });
$('spSizes').addEventListener('change', () => { readForm(); summary(); schedulePreview(); });
$('spPack').addEventListener('change', () => {
  const ticked = [...document.querySelectorAll('#spPack input:checked')].map(c => c.value);
  o.pack = ticked.length > 1 ? ticked : [];
  // unticking down to one view that isn't the one being edited: switch to it
  if (ticked.length === 1 && ticked[0] !== o.view) { readForm(); o.view = ticked[0]; buildForm(); schedulePreview(); }
  savePrefs(); syncPackBoxes(); summary();
});
$('spAnims').addEventListener('change', () => { summary(); schedulePreview(); });
$('spGo').onclick = () => { readForm(); renderAll(); };
$('spCancel').onclick = closeSpriteDialog;
$('spClose').onclick = closeSpriteDialog;
$('spriteDlg').addEventListener('click', e => { if (e.target.id === 'spriteDlg') closeSpriteDialog(); });
$('spriteDlg').addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); closeSpriteDialog(); } });

export { closeSpriteDialog, openSpriteDialog };
