// Sprite rendering core: posing, measuring, splitting props, the off-screen stage,
// framing, material swaps and drawing one direction of a subject.
//
// Terms: a *model* is a loaded GLB (the one in the viewer, or one added to a pack);
// an *item* is one sheet — an animation of a model, a still model, or an object
// split out of a model. item.subj is what gets rendered (a model root or a group).
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { S } from './state.js';
import { L, renderer } from './viewer.js';
import { DEG, VIEWS, YAW, o, dirList } from './sprite-opts.js';

// ---------- posing ----------
function rootBone(model) {
  let r = null;
  model.traverse(x => { if (!r && x.isBone && !x.parent?.isBone) r = x; });
  return r;
}
// Poses items at clip times. The viewer's model gets its playback back on restore();
// pack models are off-screen and simply left posed.
function makePoser(inPlace) {
  const prev = S.activeAction && { a: S.activeAction, time: S.activeAction.time, paused: S.activeAction.paused };
  const state = new Map();  // model -> { bone, bases }
  let touchedLive = false;
  function raw(mixer, clip, t) {
    mixer.stopAllAction();
    const a = mixer.clipAction(clip);
    a.reset(); a.play(); a.time = t;
    mixer.update(0);
  }
  return {
    pose(item, t) {
      const m = item.model;
      if (item.clip && m.mixer && item.subj === m.root) {
        let st = state.get(m);
        if (!st) { st = { bone: inPlace ? rootBone(m.root) : null, bases: new Map() }; state.set(m, st); }
        if (m.live) touchedLive = true;
        if (st.bone && !st.bases.has(item.clip)) { raw(m.mixer, item.clip, 0); st.bases.set(item.clip, st.bone.position.clone()); }
        raw(m.mixer, item.clip, t);
        if (st.bone) { const b = st.bases.get(item.clip); st.bone.position.x = b.x; st.bone.position.z = b.z; }  // walk in place
      }
      item.subj.updateMatrixWorld(true);
    },
    restore() {
      if (!touchedLive || !S.mixer) return;
      S.mixer.stopAllAction();
      if (prev) { prev.a.reset(); prev.a.play(); prev.a.time = prev.time; prev.a.paused = prev.paused; S.mixer.update(0); }
      else S.currentModel.traverse(x => { if (x.isSkinnedMesh) x.skeleton.pose(); });  // back to the rest pose
    },
  };
}
// frame list for one sheet, evenly spaced over one loop: clip seconds for animations,
// fractions of a turn (0..1) for spinning stills, [0] for a plain still
function frameTimes(clip, n) {
  const d = clip ? clip.duration || 1 : 1;
  return Array.from({ length: Math.max(1, n) }, (_, i) => (i * d) / Math.max(1, n));
}
// spin items turn about their vertical axis through the frames
const spinDeg = (item, t) => (item.spin ? 360 * t : 0);

// Samples a subject's surface over every frame that will be rendered. The points
// (relative to a ground pivot under it) are projected per view in framesFor(), so
// one fixed frame fits all directions and frames: same scale everywhere, and the
// feet / base land on the same pixel in every frame.
function measure(poser, subj, jobs) {
  const v = new THREE.Vector3(), pts = [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const { item, t } of jobs) {
    poser.pose(item, t);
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
  return { pivot, pts: rel, height: (maxY - minY) || 1, size: Math.max(maxX - minX, maxY - minY, maxZ - minZ) || 1 };
}
// bounds are shared by preview + final render; only re-measured when a subject's frame set changes
const measureCache = new Map();  // subject -> { key, m }
function ensureMeasured(poser, subj, items) {
  const key = JSON.stringify([items.map(i => i.clip?.uuid || null), o.frames, o.inPlace]);
  const c = measureCache.get(subj);
  if (c && c.key === key) return c.m;
  // stills (spinning or not) have one pose; animations are measured at every frame
  const jobs = items.flatMap(item => (item.clip ? frameTimes(item.clip, item.frames) : [0]).map(t => ({ item, t })));
  const m = measure(poser, subj, jobs);
  measureCache.set(subj, { key, m });
  return m;
}
const clearMeasureCache = () => measureCache.clear();

// Screen-space extent of the sampled points over every rendered yaw (camera at +Z,
// tilted down by the pitch). x is kept symmetric around the pivot so flipped sprites line up.
// minY drops points below a height (portrait crops).
function extents(m, pitch, yaws, minY = -Infinity) {
  const cp = Math.cos(pitch), sp = Math.sin(pitch), p = m.pts;
  let halfW = 0, lo = Infinity, hi = -Infinity;
  for (const yaw of yaws) {
    const a = (yaw + +o.facing) * DEG, ca = Math.cos(a), sa = Math.sin(a);
    for (let i = 0; i < p.length; i += 3) {
      if (p[i + 1] < minY) continue;
      const x = p[i] * ca + p[i + 2] * sa, z = -p[i] * sa + p[i + 2] * ca;
      const y = p[i + 1] * cp - z * sp;
      if (Math.abs(x) > halfW) halfW = Math.abs(x);
      if (y < lo) lo = y;
      if (y > hi) hi = y;
    }
  }
  if (!Number.isFinite(lo)) return { halfW: 0.5, lo: 0, hi: 1 };  // nothing sampled
  return { halfW: halfW || 0.5, lo, hi: hi > lo ? hi : lo + 1e-3 };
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
// ambient occlusion on the stage (ao.js), loaded with the stage; renders made before it arrives
// (the very first preview) are drawn without it
let aoMod = null;
function loadStageAO() { if (!aoMod) aoMod = import('./ao.js').then(m => (aoMod = m)).catch(() => (aoMod = 'none')); return aoMod; }
/** Draw the stage: with ambient occlusion when it's on (viewer's Lighting ▸ AO, and the sprite option). */
function stageRender(st, cam, radius, lit = o.ao !== false && o.shade === 'lit') {
  const want = L.ao && lit && st.r.outputColorSpace === THREE.SRGBColorSpace;
  if (want && aoMod && typeof aoMod === 'object' && !(aoMod instanceof Promise)) {
    try {
      if (!st.ao || st.aoCam !== cam) { st.ao?.dispose(); st.ao = aoMod.createAO(st.r, st.scene, cam, { quality: 'High' }); st.aoCam = cam; st.aoW = 0; st.aoH = 0; }
      const w = st.r.domElement.width;
      const h = st.r.domElement.height;
      if (st.aoW !== w || st.aoH !== h) { st.ao.setSize(w, h, 1); st.aoW = w; st.aoH = h; }
      st.ao.render({ radius, intensity: 3.2 * (L.aoStrength ?? 1) });
      return;
    } catch (e) { console.warn('AO render failed:', e); }
  }
  st.r.render(st.scene, cam);
}
function getStage() {
  loadStageAO();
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
  stage = { r, scene, pivot, key, amb, ground, cam, frame: null, lost: false };
  // the GPU can drop the context under memory pressure: fail loudly, rebuild next time
  const st = stage;
  r.domElement.addEventListener('webglcontextlost', e => { e.preventDefault(); st.lost = true; });
  return stage;
}
function disposeStage() {
  if (!stage) return;
  stage.ao?.dispose();
  stage.scene.environment?.dispose();
  stage.r.dispose();
  stage.r.forceContextLoss();
  stage = null;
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


// ---------- framing ----------
// One camera frame per subject, worked out in *pack units*: every model is normalised
// so its bounding-box diagonal is 1, times its "size ×" setting. "Same scale" gives every
// subject in the pack the same frame (relative sizes kept, base on the same pixel row);
// "fit" fills each cell. Frames are converted back to each subject's own world units.
function makeFrame(halfW, lo, hi) {
  const side = Math.max(2 * halfW, hi - lo) * (1 + (2 * o.pad) / 100);
  const cy = (lo + hi) / 2;
  return { side, cy, pivot: { x: 0.5, y: (0 - (cy - side / 2)) / side } };
}
function framesFor(items, poser) {
  const view = VIEWS[o.view], phi = o.pitch[o.view] * DEG, dirs = dirList();
  const subjects = [...new Set(items.map(i => i.subj))];
  const per = subjects.map(subj => {
    const its = items.filter(i => i.subj === subj);
    const k = its[0].model.unit * its[0].model.scale;
    const m = ensureMeasured(poser, subj, its);
    // every yaw this subject is drawn at: each direction, times each spin step
    const spinner = its.find(i => i.spin);
    const spins = spinner ? frameTimes(null, spinner.frames).map(t => 360 * t) : [0];
    const yaws = dirs.flatMap(d => spins.map(s => YAW[d] + s));
    const minY = view.crop ? m.height * (1 - o.crop / 100) : -Infinity;
    const e = extents(m, phi, yaws, minY);
    return { subj, m, k, halfW: e.halfW * k, lo: e.lo * k, hi: e.hi * k };
  });
  const toWorld = (p, fr) => ({ pivotWorld: p.m.pivot, side: fr.side / p.k, cy: fr.cy / p.k, size: p.m.size, pivot: fr.pivot });
  const out = new Map();
  // icons and portraits always fill their own cell
  if (view.fit || o.scaleMode === 'fit' || per.length === 1) {
    for (const p of per) out.set(p.subj, toWorld(p, makeFrame(p.halfW, p.lo, p.hi)));
  } else {
    const shared = makeFrame(Math.max(...per.map(p => p.halfW)), Math.min(...per.map(p => p.lo)), Math.max(...per.map(p => p.hi)));
    for (const p of per) out.set(p.subj, toWorld(p, shared));
  }
  return out;
}

// ---------- materials ----------
// Toon / flat / normal-map passes swap the subjects' materials; the returned function undoes it.
function toonGradient() {
  const t = new THREE.DataTexture(new Uint8Array([105, 185, 255]), 3, 1, THREE.RedFormat);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
}
function swapTo(mode, roots) {
  if (mode === 'lit') return () => {};
  const saved = new Map(), grad = mode === 'toon' ? toonGradient() : null;
  const conv = m => {
    if (mode === 'normal') {
      return new THREE.MeshNormalMaterial({ normalMap: m.normalMap || null, normalScale: m.normalScale?.clone(), side: m.side });
    }
    const base = { map: m.map || null, color: m.color?.clone() || new THREE.Color(1, 1, 1), transparent: m.transparent,
      opacity: m.opacity, alphaTest: m.alphaTest, side: m.side, vertexColors: m.vertexColors };
    return mode === 'toon' ? new THREE.MeshToonMaterial({ ...base, gradientMap: grad })
      : new THREE.MeshBasicMaterial({ ...base, toneMapped: false });
  };
  for (const root of new Set(roots)) root.traverse(x => {
    if (!x.isMesh || x.userData.bone || saved.has(x)) return;
    saved.set(x, x.material);
    x.material = Array.isArray(x.material) ? x.material.map(conv) : conv(x.material);
  });
  return () => {
    for (const [x, mat] of saved) {
      (Array.isArray(x.material) ? x.material : [x.material]).forEach(m => m.dispose());
      x.material = mat;
    }
    grad?.dispose();
  };
}
// Normal maps are data, not colour: no tone mapping or sRGB encoding, no ground shadow.
function normalPass(st, on) {
  st.r.outputColorSpace = on ? THREE.LinearSRGBColorSpace : THREE.SRGBColorSpace;
  if (on) { st.r.toneMapping = THREE.NoToneMapping; st.ground.visible = false; }
  else { st.r.toneMapping = renderer.toneMapping; st.ground.visible = o.shadow; }
}

// Render one direction of a subject into the stage canvas. The viewer's model is borrowed
// for this synchronous call; pack models and split-out objects live outside any scene.
function renderDir(st, subj, yaw, px) {
  if (st.lost) {
    if (stage === st) stage = null;  // a fresh context next time
    throw new Error('The graphics card dropped the render context (usually out of GPU memory). Try fewer or smaller sprites, or close other 3D tabs.');
  }
  const prev = { parent: subj.parent, pos: subj.position.clone() };
  const hidden = [], culled = [];
  subj.traverse(x => {
    if (x.isMesh && x.userData.bone && x.visible) { x.visible = false; hidden.push(x); }  // joint markers
    if (x.isMesh && x.frustumCulled) { x.frustumCulled = false; culled.push(x); }
  });
  st.pivot.add(subj);
  subj.position.copy(prev.pos).sub(st.frame.pivotWorld);
  st.pivot.rotation.y = (yaw + +o.facing) * DEG;
  if (st.r.domElement.width !== px || st.r.domElement.height !== px) st.r.setSize(px, px, false);
  try {
    stageRender(st, st.cam, st.frame.side * 0.05);
  } finally {
    if (prev.parent) prev.parent.add(subj); else st.pivot.remove(subj);
    subj.position.copy(prev.pos);
    hidden.forEach(x => { x.visible = true; });
    culled.forEach(x => { x.frustumCulled = true; });
  }
  return st.r.domElement;
}

// supersampling for smooth sprites; pixel art renders at the exact size
const superSample = cell => (o.pixel ? 1 : Math.max(1, Math.min(4, Math.floor(2048 / cell))));
function drawCell(ctx, src, x, y, cell) {
  ctx.imageSmoothingEnabled = !o.pixel;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, src.width, src.height, x, y, cell, cell);
}

export {
  aim, clearMeasureCache, disposeObjects, disposeStage, drawCell, frameTimes, framesFor, getStage, makePoser,
  loadStageAO, normalPass, renderDir, rootBone, spinDeg, splitObjects, stageRender, superSample, swapTo,
};
