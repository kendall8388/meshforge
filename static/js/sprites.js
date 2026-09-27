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
    dirs: { 4: ['down', 'left', 'right', 'up'], 8: EIGHT },
    dirLabels: { 4: '4 directions', 8: '8 directions' }, defDirs: '4',
  },
  iso: {
    label: 'Isometric', pitch: 30, min: 20, max: 45,
    dirs: { 4: ['down_right', 'down_left', 'up_left', 'up_right'], 8: EIGHT },
    dirLabels: { 4: '4 diagonal directions', 8: '8 directions' }, defDirs: '8',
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
function makePoser(inPlace) {
  const mixer = S.mixer, root = inPlace ? rootBone(S.currentModel) : null;
  const prev = S.activeAction && { a: S.activeAction, time: S.activeAction.time, paused: S.activeAction.paused };
  const bases = new Map();
  function raw(clip, t) {
    mixer.stopAllAction();
    const a = mixer.clipAction(clip);
    a.reset(); a.play(); a.time = t;
    mixer.update(0);
  }
  return {
    pose(clip, t) {
      if (clip && mixer) {
        if (root && !bases.has(clip)) { raw(clip, 0); bases.set(clip, root.position.clone()); }
        raw(clip, t);
        if (root) { const b = bases.get(clip); root.position.x = b.x; root.position.z = b.z; }  // walk in place
      }
      S.currentModel.updateMatrixWorld(true);
    },
    restore() {
      if (!mixer) return;
      mixer.stopAllAction();
      if (prev) { prev.a.reset(); prev.a.play(); prev.a.time = prev.time; prev.a.paused = prev.paused; mixer.update(0); }
      else S.currentModel.traverse(x => { if (x.isSkinnedMesh) x.skeleton.pose(); });  // back to the rest pose
    },
  };
}
// frame list for one animation: evenly spaced over one loop
function frameTimes(clip, n) {
  if (!clip) return [0];
  const d = clip.duration || 1;
  return Array.from({ length: n }, (_, i) => (i * d) / n);
}

// Samples the model's surface over every frame that will be rendered. The points
// (relative to a ground pivot under the character) are projected per view in aim(),
// so one fixed frame fits all directions and frames: same scale everywhere, and the
// feet land on the same pixel in every frame.
function measure(poser, jobs) {
  const v = new THREE.Vector3(), pts = [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const { clip, t } of jobs) {
    poser.pose(clip, t);
    S.currentModel.traverse(m => {
      if (!m.isMesh || !m.visible || m.userData.bone || !m.geometry?.attributes.position) return;
      const n = m.geometry.attributes.position.count, step = Math.max(1, Math.floor(n / 3000));
      for (let i = 0; i < n; i += step) {
        m.getVertexPosition(i, v).applyMatrix4(m.matrixWorld);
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
// tilted down by the pitch). x is kept symmetric around the feet so flipped sprites line up.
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

// Aim the ortho camera for the view; returns the frame geometry (pivot in 0..1 from the bottom-left).
function aim(st, m) {
  const phi = o.pitch[o.view] * DEG;
  const { halfW, lo, hi } = extents(m, phi, dirList());
  const side = Math.max(2 * halfW, hi - lo) * (1 + (2 * o.pad) / 100);
  const cy = (lo + hi) / 2, D = m.size * 10 + 10;
  const cam = st.cam;
  Object.assign(cam, { left: -side / 2, right: side / 2, top: cy + side / 2, bottom: cy - side / 2, near: 0.01, far: D * 3 });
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
  st.frame = { pivotWorld: m.pivot, side, pivot: { x: 0.5, y: (0 - (cy - side / 2)) / side } };
  return st.frame;
}

// Toon / flat shading: temporarily swap the model's materials (restored after).
let swapped = null, gradTex = null;
function toonGradient() {
  const t = new THREE.DataTexture(new Uint8Array([105, 185, 255]), 3, 1, THREE.RedFormat);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
}
function swapMaterials(mode) {
  if (mode === 'lit' || swapped) return;
  swapped = new Map();
  const grad = gradTex = mode === 'toon' ? toonGradient() : null;
  const conv = m => {
    const base = { map: m.map || null, color: m.color?.clone() || new THREE.Color(1, 1, 1), transparent: m.transparent,
      opacity: m.opacity, alphaTest: m.alphaTest, side: m.side, vertexColors: m.vertexColors };
    return mode === 'toon' ? new THREE.MeshToonMaterial({ ...base, gradientMap: grad })
      : new THREE.MeshBasicMaterial({ ...base, toneMapped: false });
  };
  S.currentModel.traverse(x => {
    if (!x.isMesh || x.userData.bone) return;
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

// Render one direction into the stage canvas (synchronously borrows the model from the viewer).
function renderDir(st, yaw, px) {
  const m = S.currentModel;
  const prev = { parent: m.parent, pos: m.position.clone() };
  const hidden = [], culled = [];
  m.traverse(x => {
    if (x.isMesh && x.userData.bone && x.visible) { x.visible = false; hidden.push(x); }  // joint markers
    if (x.isMesh && x.frustumCulled) { x.frustumCulled = false; culled.push(x); }
  });
  st.pivot.add(m);
  m.position.copy(prev.pos).sub(st.frame.pivotWorld);
  st.pivot.rotation.y = (yaw + +o.facing) * DEG;
  if (st.r.domElement.width !== px) st.r.setSize(px, px, false);
  try {
    st.r.render(st.scene, st.cam);
  } finally {
    prev.parent.add(m);
    m.position.copy(prev.pos);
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
  const pv = meta.pivot;
  const godotOffsets = meta.sizes.map(s => `    ${s}px: offset = Vector2(0, ${-Math.round((0.5 - pv.y) * s)})`).join('\n');
  return `MeshForge sprite sheets — ${meta.model}
${'='.repeat(40)}

View: ${VIEWS[meta.view].label}, camera tilt ${meta.pitch}°, orthographic
Directions (one row each, top to bottom): ${meta.directions.join(', ')}
  "down" faces the camera, "right" faces screen-right.${meta.view === 'side' && meta.directions.length === 1 ? '\n  Only "right" is rendered — flip the sprite horizontally for "left".' : ''}
Frame size(s): ${meta.sizes.map(s => s + 'px').join(', ')} (square cells, no gaps)
Pivot (feet): x = ${pv.x}, y = ${pv.y.toFixed(4)} from the bottom of each cell
Animations: ${meta.animations.map(a => `${a.name} (${a.frames} frames @ ${a.fps} fps${a.loop ? ', loop' : ''})`).join('; ')}

Folders
-------
<size>px/<model>_<animation>.png       sprite sheet: rows = directions, columns = frames
<size>px/<model>_<animation>.json      TexturePacker JSON (hash) — Phaser, Defold, PixiJS, ...
<size>px/<model>_<animation>.png.meta  Unity import settings, pre-sliced with pivots
<size>px/<model>.tres                  Godot 4 SpriteFrames with every animation
sprites.json                           everything above in one file

Godot 4
-------
1. Copy the <size>px folder to ${meta.godotFolder.replace(/<size>/, '<size>')}
   (the .tres expects the PNGs there; change "Godot folder" in MeshForge to match your project).
2. Add an AnimatedSprite2D and set Sprite Frames to <model>.tres.
   Animations are named <animation>_<direction>, e.g. ${meta.animations[0].name}_${meta.directions[0]}.
3. To put the feet on the node's origin, keep "Centered" on and set:
${godotOffsets}
${meta.pixel ? '4. Pixel art: Project Settings > Rendering > Textures > Default Texture Filter = Nearest.\n' : ''}
Unity
-----
Copy a <size>px folder (PNG + .png.meta together) into Assets/. The sheets import as
Sprite (Multiple), already sliced into <model>_<animation>_<direction>_<frame> with the pivot at the
feet and ${meta.pixel ? 'Point filtering, no compression' : 'Bilinear filtering'}; Pixels Per Unit = the frame size (1 cell = 1 unit).
If the slices don't appear (older/newer Unity versions can differ), open the Sprite Editor and use
Slice > Grid By Cell Size with the frame size, Pivot = Custom (${pv.x}, ${pv.y.toFixed(3)}).
Select a row of frames and drag them into the scene to create an animation clip.
`;
}

// ---------- the dialog ----------
let clips = [], names = [], busy = false, cancelled = false, measured = null, measureKey = '';
let selDir = null, playTimer = null, previewTimer = null;

function selectedClips() {
  if (!clips.length) return [{ clip: null, name: 'still', static: true }];
  const boxes = [...document.querySelectorAll('#spAnims input[type=checkbox]')];
  return boxes.filter(b => b.checked).map(b => ({ clip: clips[+b.value], name: names[+b.value] }));
}
function dirList() { return VIEWS[o.view].dirs[o.dirs[o.view]]; }
function frameCount(sel) { return sel.static ? 1 : +o.frames; }

function buildForm() {
  for (const b of document.querySelectorAll('#spView button')) b.classList.toggle('on', b.dataset.v === o.view);
  const v = VIEWS[o.view];
  $('spDirs').innerHTML = Object.keys(v.dirs).map(k => `<option value="${k}">${v.dirLabels[k]}</option>`).join('');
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
}
function buildAnimList() {
  const wrap = $('spAnims');
  if (!clips.length) {
    wrap.innerHTML = '<div class="hint">This model has no animations, so each direction gets one still frame. Rig it (🦴 Rig / Animate) to render walk cycles and other clips.</div>';
    return;
  }
  const playing = S.activeAction ? clips.indexOf(S.activeAction.getClip()) : 0;
  wrap.innerHTML = clips.map((c, i) => `<label title="${esc(c.name)}"><input type="checkbox" value="${i}" ${i === (playing < 0 ? 0 : playing) ? 'checked' : ''}>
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

function summary() {
  const sel = selectedClips(), dirs = dirList();
  const perSize = sel.reduce((s, a) => s + frameCount(a) * dirs.length, 0);
  const maxCols = Math.max(1, ...sel.map(frameCount));
  const big = Math.max(0, ...o.sizes);
  const w = maxCols * big, h = dirs.length * big;
  let html = `<b>${dirs.length}</b> direction${dirs.length > 1 ? 's' : ''} × <b>${sel.length}</b> animation${sel.length > 1 ? 's' : ''}` +
    (sel[0]?.static ? '' : ` × <b>${o.frames}</b> frames`) + ` = <b>${perSize}</b> frames per size`;
  html += `<br>Sizes: ${o.sizes.length ? o.sizes.map(s => `<b>${s}px</b>`).join(', ') : '<span class="warn">pick at least one</span>'}`;
  if (big) html += ` · largest sheet ${w}×${h}px`;
  if (w > 8192 || h > 8192) html += `<br><span class="warn">⚠ Over 8192px — too big for many GPUs and Unity's default import. Use fewer frames or a smaller size.</span>`;
  if (!sel.length) html += `<br><span class="warn">Pick at least one animation.</span>`;
  html += `<br>Zip: PNG sheets, Godot .tres, Unity .meta, TexturePacker JSON, README.`;
  $('spSummary').innerHTML = html;
  $('spGo').disabled = busy || !o.sizes.length || !sel.length || w > 16384 || h > 16384;
}

// bounds are shared by preview + final render; only re-measured when the frame set changes
function ensureMeasured(poser, sel) {
  const key = JSON.stringify([sel.map(s => s.name), o.frames, o.inPlace]);
  if (measured && key === measureKey) return measured;
  const jobs = sel.flatMap(s => frameTimes(s.clip, frameCount(s)).map(t => ({ clip: s.clip, t })));
  measured = measure(poser, jobs);
  measureKey = key;
  return measured;
}

function previewCell() { return o.pixel ? Math.min(...(o.sizes.length ? o.sizes : [64])) : 128; }
function renderPreview() {
  clearInterval(playTimer);
  const sel = selectedClips();
  const grid = $('spPreview');
  grid.classList.toggle('pixelated', o.pixel);
  $('spPlayCanvas').classList.toggle('pixelated', o.pixel);
  if (!sel.length || !S.currentModel) { grid.innerHTML = ''; return; }
  const st = getStage(), poser = makePoser(o.inPlace && !sel[0].static);
  swapMaterials(o.shade);
  try {
    const m = ensureMeasured(poser, sel);
    aim(st, m);
    const cell = previewCell(), ss = superSample(cell), dirs = dirList();
    if (!dirs.includes(selDir)) selDir = dirs[0];
    poser.pose(sel[0].clip, 0);
    const tiles = dirs.map(dir => {
      const c = document.createElement('canvas');
      c.width = c.height = cell;
      drawCell(c.getContext('2d', { willReadFrequently: true }), renderDir(st, YAW[dir], cell * ss), 0, 0, cell);
      return { dir, c };
    });
    postProcess(tiles.map(t => t.c), cell);
    grid.innerHTML = '';
    for (const t of tiles) {
      const d = document.createElement('button');
      d.className = 'spTile' + (t.dir === selDir ? ' on' : '');
      d.append(t.c, Object.assign(document.createElement('span'), { textContent: t.dir.replace('_', '-') }));
      d.onclick = () => { selDir = t.dir; renderPreview(); };
      grid.appendChild(d);
    }
    // animated preview of the chosen direction
    const clip = sel[0].clip, n = frameCount(sel[0]);
    const frames = frameTimes(clip, n).map(t => {
      poser.pose(clip, t);
      const c = document.createElement('canvas');
      c.width = c.height = cell;
      drawCell(c.getContext('2d', { willReadFrequently: true }), renderDir(st, YAW[selDir], cell * ss), 0, 0, cell);
      return c;
    });
    postProcess(frames, cell);
    const pc = $('spPlayCanvas');
    pc.width = pc.height = cell;
    const g = pc.getContext('2d');
    let i = 0;
    const fps = clip ? n / (clip.duration || 1) : 1;
    const draw = () => { g.clearRect(0, 0, cell, cell); g.drawImage(frames[i % frames.length], 0, 0); i++; };
    draw();
    if (frames.length > 1) playTimer = setInterval(draw, 1000 / Math.min(30, Math.max(2, fps)));
    $('spPlayLabel').innerHTML = `${esc(sel[0].name)} · ${selDir.replace('_', '-')}<br>${n} frame${n > 1 ? 's' : ''} @ ${fps.toFixed(1)} fps · ${cell}px`;
  } finally {
    restoreMaterials();
    poser.restore();
  }
}
function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => { if (!$('spriteDlg').hidden && !busy) renderPreview(); }, 120);
}

async function renderAll() {
  const sel = selectedClips(), dirs = dirList(), sizes = [...o.sizes].sort((a, b) => a - b);
  const base = modelSlug(), rootDir = `${base}_sprites`;
  const total = sizes.length * sel.reduce((s, a) => s + frameCount(a) * dirs.length, 0);
  let done = 0;
  busy = true; cancelled = false;
  clearInterval(playTimer);
  $('spProgress').hidden = false;
  $('spGo').disabled = true;
  $('spCancel').textContent = 'Stop';
  const files = {};
  const st = getStage(), poser = makePoser(o.inPlace && !sel[0].static);
  swapMaterials(o.shade);
  let frame;
  try {
    frame = aim(st, ensureMeasured(poser, sel));
    const godotFolder = ($('spGodotPath').value.trim() || `res://sprites/${base}/`).replace(/\/?$/, '/');
    store.set('spritesGodotRoot', godotFolder.replace(`${base}/`, ''));
    const metaAnims = sel.map(s => ({
      name: s.name, frames: frameCount(s), loop: !s.static,
      fps: s.clip ? +(frameCount(s) / (s.clip.duration || 1)).toFixed(2) : 1, sheets: {},
    }));
    for (const cell of sizes) {
      const ss = superSample(cell), sheets = [], canvases = [];
      for (const [ai, s] of sel.entries()) {
        const times = frameTimes(s.clip, frameCount(s));
        const cv = document.createElement('canvas');
        cv.width = times.length * cell; cv.height = dirs.length * cell;
        const g = cv.getContext('2d', { willReadFrequently: true });
        const frames = [];
        for (const [row, dir] of dirs.entries()) {
          for (const [col, t] of times.entries()) {
            if (cancelled) throw new Error('cancelled');
            poser.pose(s.clip, t);
            drawCell(g, renderDir(st, YAW[dir], cell * ss), col * cell, row * cell, cell);
            frames.push({ name: `${base}_${s.name}_${dir}_${col}`, x: col * cell, y: row * cell });
            done++;
            if (done % 2 === 0) {
              $('spBarFill').style.width = `${(100 * done / total).toFixed(1)}%`;
              $('spProgText').textContent = `Rendering ${done} / ${total} frames · ${cell}px`;
              await new Promise(r => setTimeout(r));  // let the page breathe
            }
          }
        }
        canvases.push(cv);
        sheets.push({ anim: s.name, file: `${base}_${s.name}.png`, cols: times.length, dirs, frames, loop: !s.static, fps: metaAnims[ai].fps, canvas: cv });
      }
      $('spProgText').textContent = `Finishing ${cell}px sheets…`;
      await new Promise(r => setTimeout(r));
      postProcess(canvases, cell);
      const dir = `${rootDir}/${cell}px`;
      for (const [ai, sh] of sheets.entries()) {
        const blob = await new Promise(r => sh.canvas.toBlob(r, 'image/png'));
        files[`${dir}/${sh.file}`] = [new Uint8Array(await blob.arrayBuffer()), { level: 0 }];
        files[`${dir}/${base}_${sh.anim}.json`] = strToU8(texturePackerJson(sh.file, sh.canvas.width, sh.canvas.height, cell, sh.frames, frame.pivot));
        files[`${dir}/${sh.file}.meta`] = strToU8(unityMeta(sh.canvas.height, cell, sh.frames, frame.pivot));
        metaAnims[ai].sheets[cell] = `${cell}px/${sh.file}`;
      }
      files[`${dir}/${base}.tres`] = strToU8(godotTres(godotFolder.replace(/\/$/, '') + `/${cell}px/`, sheets, cell));
    }
    const meta = {
      generator: 'MeshForge', model: base, view: o.view, pitch: o.pitch[o.view], projection: 'orthographic',
      directions: dirs, sizes, pivot: { x: 0.5, y: +frame.pivot.y.toFixed(4) }, pixelArt: o.pixel,
      palette: o.pixel && +o.palette ? +o.palette : null, shading: o.shade, animations: metaAnims,
      godotFolder: godotFolder + '<size>px/',
      layout: 'rows = directions (top to bottom, in "directions" order), columns = frames',
    };
    files[`${rootDir}/sprites.json`] = strToU8(JSON.stringify(meta, null, 2));
    files[`${rootDir}/README.txt`] = strToU8(readme(meta));
    const zip = zipSync(files);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }));
    a.download = `${base} - sprites.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 20000);
    toast(`Sprite sheets ready: ${total} frames across ${sizes.map(s => s + 'px').join(', ')}.`, 'ok');
  } catch (e) {
    if (e.message !== 'cancelled') { console.error(e); toast('Sprite rendering failed: ' + (e.message || e)); }
    else toast('Sprite rendering stopped.', 'info');
  } finally {
    restoreMaterials();
    poser.restore();
    busy = false;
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
  measured = null;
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
$('spAnims').addEventListener('change', () => { summary(); schedulePreview(); });
$('spGo').onclick = () => { readForm(); renderAll(); };
$('spCancel').onclick = closeSpriteDialog;
$('spClose').onclick = closeSpriteDialog;
$('spriteDlg').addEventListener('click', e => { if (e.target.id === 'spriteDlg') closeSpriteDialog(); });
$('spriteDlg').addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); closeSpriteDialog(); } });

export { closeSpriteDialog, openSpriteDialog };
