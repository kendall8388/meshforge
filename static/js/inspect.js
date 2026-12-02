// Texture-map inspector, model stats, and external PBR maps.
import * as THREE from 'three';
import { S } from './state.js';
import { renderer } from './viewer.js';

// ---------- texture map inspector ----------
const MAP_INSPECT = {
  map: 'Color', normalMap: 'Normal', metalnessMap: 'Metallic',
  roughnessMap: 'Roughness', aoMap: 'AO', emissiveMap: 'Emissive',
};

function forEachMaterial(fn) {
  if (!S.currentModel) return;
  S.currentModel.traverse(o => {
    if (!o.isMesh || !o.material) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (m) fn(m);
  });
}

function drawTexThumb(canvas, tex, size) {
  const img = tex && tex.image;
  if (!img || !img.width) return false;
  canvas.width = canvas.height = size;
  try {
    canvas.getContext('2d').drawImage(img, 0, 0, size, size);
    return true;
  } catch { return false; }
}

// Per-slot influence multiplier (1 = as authored). Each slot maps to the
// uniform three.js uses to weight that texture's contribution.
let mapInf = {};
function applyMapInfluence(slot, v) {
  mapInf[slot] = v;
  forEachMaterial(m => {
    const o = m.userData._mapOrig;
    if (!o) return;
    if (!(m[slot] || m.userData._mapStash?.[slot])) return;
    switch (slot) {
      case 'map': if (o.color) m.color.copy(o.color).multiplyScalar(v); break;
      case 'normalMap': if (o.normalScale) m.normalScale.copy(o.normalScale).multiplyScalar(v); break;
      case 'metalnessMap': m.metalness = Math.min(o.metalness * v, 1); break;
      case 'roughnessMap': m.roughness = Math.min(o.roughness * v, 1); break;
      case 'aoMap': m.aoMapIntensity = o.aoMapIntensity * v; break;
      case 'emissiveMap': m.emissiveIntensity = o.emissiveIntensity * v; break;
    }
  });
}

function setMapEnabled(slot, on) {
  forEachMaterial(m => {
    m.userData._mapStash = m.userData._mapStash || {};
    if (!on && m[slot]) {
      m.userData._mapStash[slot] = m[slot];
      m[slot] = null;
      m.needsUpdate = true;
    } else if (on && m.userData._mapStash[slot]) {
      m[slot] = m.userData._mapStash[slot];
      delete m.userData._mapStash[slot];
      m.needsUpdate = true;
    }
  });
}

function buildMapsPanel() {
  const panel = document.getElementById('mapsPanel');
  panel.innerHTML = '';
  // first texture per slot, whether currently active or toggled off
  const slotTex = {}, slotOff = {};
  forEachMaterial(m => {
    for (const slot of Object.keys(MAP_INSPECT)) {
      const t = m[slot] || m.userData._mapStash?.[slot];
      if (t && !slotTex[slot]) { slotTex[slot] = t; slotOff[slot] = !m[slot]; }
    }
  });
  const slots = Object.keys(MAP_INSPECT).filter(s => slotTex[s]);
  if (!S.currentModel || !slots.length) {
    panel.innerHTML = '<div class="mapsEmpty">No texture maps on this model</div>';
    return;
  }
  for (const slot of slots) {
    const tex = slotTex[slot], label = MAP_INSPECT[slot];
    const inf = mapInf[slot] ?? 1;
    const row = document.createElement('div');
    row.className = 'mprow';
    row.innerHTML = `
      <div class="mpleft">
        <div class="mphead">
          <label><input type="checkbox" class="mpck" ${slotOff[slot] ? '' : 'checked'}> ${label}</label>
          <span class="mpval">${inf.toFixed(2)}×</span>
        </div>
        <input type="range" class="minf" min="0" max="2" step="0.05" value="${inf}" title="Influence (1 = as authored)">
      </div>
      <div class="mpright">
        <canvas class="mthumb" title="Click to examine"></canvas>
        <span class="dims"></span>
      </div>`;
    row.querySelector('.mpck').onchange = e => setMapEnabled(slot, e.target.checked);
    const slider = row.querySelector('.minf'), val = row.querySelector('.mpval');
    slider.oninput = () => {
      const v = parseFloat(slider.value);
      val.textContent = v.toFixed(2) + '×';
      applyMapInfluence(slot, v);
    };
    const thumb = row.querySelector('.mthumb'), dims = row.querySelector('.dims');
    (function tryDraw(tries) {
      if (drawTexThumb(thumb, tex, 44)) {
        dims.textContent = `${tex.image.width}×${tex.image.height}`;
        thumb.onclick = () => openLightbox(tex, label);
      } else if (tries > 0) setTimeout(() => tryDraw(tries - 1), 300);
      else dims.textContent = 'n/a';
    })(20);
    panel.appendChild(row);
  }
  const reset = document.createElement('button');
  reset.id = 'mapsReset';
  reset.textContent = 'Reset maps';
  reset.onclick = () => {
    for (const slot of slots) { setMapEnabled(slot, true); applyMapInfluence(slot, 1); }
    buildMapsPanel();
  };
  panel.appendChild(reset);
}

function openLightbox(tex, label) {
  const img = tex.image;
  const c = document.getElementById('lbCanvas');
  c.width = img.width; c.height = img.height;
  try { c.getContext('2d').drawImage(img, 0, 0); } catch { return; }
  document.getElementById('lbTitle').textContent = `${label} — ${img.width}×${img.height}`;
  document.getElementById('lightbox').hidden = false;
}

// ---------- model stats ----------

async function updateStats(gltf, url, sizeV) {
  let verts = 0, tris = 0, meshCount = 0;
  const mats = new Set(), texs = new Set(), usedMaps = new Set();
  const MAP_LABELS = {
    map: 'color', normalMap: 'normal', metalnessMap: 'metal',
    roughnessMap: 'rough', aoMap: 'ao', emissiveMap: 'emissive',
  };
  gltf.scene.traverse(o => {
    if (!o.isMesh) return;
    meshCount++;
    const g = o.userData.origGeo || o.geometry;
    const pos = g.attributes.position;
    if (pos) verts += pos.count;
    tris += Math.round((g.index ? g.index.count : pos ? pos.count : 0) / 3);
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (!m) continue;
      mats.add(m);
      for (const k of Object.keys(MAP_LABELS))
        if (m[k]) { texs.add(m[k]); usedMaps.add(MAP_LABELS[k]); }
    }
  });
  const fmt = n => n.toLocaleString('en-US');
  const dim = v => v.toFixed(2).replace(/\.?0+$/, '');
  const rows = [
    ['Triangles', fmt(tris)],
    ['Vertices', fmt(verts)],
    ['Meshes', fmt(meshCount)],
    ['Materials', `${mats.size} · ${texs.size} tex`],
    ['Maps', usedMaps.size ? [...usedMaps].join(' · ') : 'none'],
    ['Size', `${dim(sizeV.x)} × ${dim(sizeV.y)} × ${dim(sizeV.z)} m`],
  ];
  if ((gltf.animations || []).length) rows.push(['Clips', `${gltf.animations.length} animation${gltf.animations.length > 1 ? 's' : ''}`]);
  let morphCount = 0;
  gltf.scene.traverse(o => { if (o.morphTargetInfluences) morphCount += o.morphTargetInfluences.length; });
  if (morphCount) rows.push(['Morphs', `${morphCount} targets`]);
  const panel = document.getElementById('statsPanel');
  panel.innerHTML = rows.map(([k, v]) => `<span class="k">${k}</span><span>${v}</span>`).join('');
  panel.hidden = !S.statsOn;
  try {
    const head = await fetch(url, { method: 'HEAD' });
    const bytes = parseInt(head.headers.get('content-length'));
    if (bytes) panel.innerHTML += `<span class="k">File</span><span>${(bytes / 1048576).toFixed(bytes > 10485760 ? 0 : 1)} MB</span>`;
  } catch {}
}

// Shadows, max anisotropy, and any PBR maps that arrived as separate files
// (Meshy ships base_color / metallic / roughness / normal alongside the GLB).
// External maps are only applied to slots the GLB left empty.
const texLoader = new THREE.TextureLoader();
const MAP_SLOTS = ['map', 'normalMap', 'metalnessMap', 'roughnessMap', 'aoMap', 'emissiveMap'];
function applyPBRExtras(job) {
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const ext = {};
  if (job?.files) {
    for (const [k, name] of Object.entries(job.files)) {
      if (k === 'thumbnail' || !/\.(png|jpe?g|webp)$/i.test(name)) continue;
      const url = `/api/jobs/${job.id}/file/${name}`;
      if (k.includes('base_color')) ext.map = url;
      else if (k.includes('normal')) ext.normalMap = url;
      else if (k.includes('metal')) ext.metalnessMap = url;
      else if (k.includes('rough')) ext.roughnessMap = url;
    }
  }
  const loadTex = (url, srgb) => {
    const t = texLoader.load(url);
    t.flipY = false;  // glTF UV convention
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  S.currentModel.traverse(o => {
    if (!o.isMesh) return;
    o.castShadow = true;
    o.receiveShadow = true;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (!m) continue;
      let changed = false;
      for (const [slot, url] of Object.entries(ext)) {
        if (slot in m && !m[slot]) {
          m[slot] = loadTex(url, slot === 'map');
          // per-map factors multiply the map — 0 would zero it out entirely
          if (slot === 'metalnessMap') m.metalness = 1;
          if (slot === 'roughnessMap') m.roughness = 1;
          changed = true;
        }
      }
      for (const k of MAP_SLOTS) if (m[k]) m[k].anisotropy = maxAniso;
      if (changed) m.needsUpdate = true;
      // baseline factors for the map-influence sliders (captured after any
      // external-map fixups so 1.0 always means "as displayed on load")
      m.userData._mapOrig = {
        color: m.color ? m.color.clone() : null,
        normalScale: m.normalScale ? m.normalScale.clone() : null,
        metalness: m.metalness,
        roughness: m.roughness,
        aoMapIntensity: m.aoMapIntensity ?? 1,
        emissiveIntensity: m.emissiveIntensity ?? 1,
      };
    }
  });
  mapInf = {};
}

/** After the geometry changed in place (the free reducer): refresh the triangle and vertex rows. */
function refreshCounts(root, bytes = 0) {
  // after an in-place edit (reduce, remesh, rig): recount what the stats panel shows
  let tris = 0, verts = 0, meshes = 0;
  const mats = new Set(), texs = new Set(), maps = new Set();
  const LABEL = { map: 'color', normalMap: 'normal', metalnessMap: 'metal', roughnessMap: 'rough', aoMap: 'ao', emissiveMap: 'emissive' };
  root.traverse(o => {
    if (!o.isMesh || o.userData.helper) return;
    meshes++;
    const g = o.userData.origGeo || o.geometry, pos = g.attributes.position;
    if (pos) verts += pos.count;
    tris += Math.round((g.index ? g.index.count : pos ? pos.count : 0) / 3);
    for (const m of [].concat(o.material)) {
      if (!m) continue;
      mats.add(m);
      for (const k of Object.keys(LABEL)) if (m[k]) { texs.add(m[k]); maps.add(LABEL[k]); }
    }
  });
  const panel = document.getElementById('statsPanel');
  if (!panel) return;
  const row = (k, v) => {
    const e = [...panel.querySelectorAll('.k')].find(x => x.textContent === k);
    if (v == null) { if (e) { e.nextElementSibling?.remove(); e.remove(); } return; }
    if (e?.nextElementSibling) e.nextElementSibling.textContent = v;
    else panel.insertAdjacentHTML('beforeend', `<span class="k">${k}</span><span>${v}</span>`);
  };
  const fmt = n => n.toLocaleString('en-US');
  row('Triangles', fmt(tris)); row('Vertices', fmt(verts)); row('Meshes', fmt(meshes));
  row('Materials', `${mats.size} · ${texs.size} tex`);
  row('Maps', maps.size ? [...maps].join(' · ') : 'none');
  const clips = S.animClips?.length || 0;
  row('Clips', clips ? `${clips} animation${clips > 1 ? 's' : ''}` : null);
  // the file size: once the edited model is saved, its new size (not the one it was loaded with);
  // the File row stays last
  const f = [...panel.querySelectorAll('.k')].find(x => x.textContent === 'File');
  const size = bytes ? `${(bytes / 1048576).toFixed(bytes > 10485760 ? 0 : 1)} MB` : f?.nextElementSibling?.textContent;
  if (f) { f.nextElementSibling?.remove(); f.remove(); }
  const base = size?.replace(/ \(unsaved\)$/, '');
  if (base) panel.insertAdjacentHTML('beforeend', `<span class="k">File</span><span>${base}${S.dirty && !bytes ? ' (unsaved)' : ''}</span>`);
}

export { applyPBRExtras, buildMapsPanel, refreshCounts, updateStats };
