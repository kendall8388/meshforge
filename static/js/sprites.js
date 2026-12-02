// Sprite sheet dialog + render pipeline: turns the viewer's model — and any library models
// added to the pack — into engine-ready 2D sprites (side-scroller, top-down, isometric),
// with normal maps, colour variants, collision shapes, packed atlases and a preview image.
import * as THREE from 'three';
import { zipSync, strToU8 } from 'three/addons/libs/fflate.module.js';
import { S } from './state.js';
import { $, esc, store, toast } from './util.js';
import { loader } from './viewer.js';
import { modelLoading } from './model.js';
import { rigInfo } from './pose.js';
import { fileBase, jobsById, refreshJobs } from './library.js';
import { refreshAnimSel } from './editor.js';
import { clipFromSaved, clipLabel, fitClip, fitSavedClip, loadAnimationSource, rememberRest, usableClips } from './anim-import.js';
import {
  ANGLE, FOLDER, VIEWS, YAW, clipNames, dirList, dirsOf, loadPrefs, o, packViews, pitchHint, savePrefs, slug,
} from './sprite-opts.js';
import {
  aim, clearMeasureCache, disposeObjects, disposeStage, drawCell, frameTimes, framesFor, getStage, makePoser,
  normalPass, renderDir, rootBone, spinDeg, splitObjects, superSample, swapTo, loadStageAO,
} from './sprite-render.js';
import {
  applyBackground, cellOutline, convexHull, maskNormals, packRects, postProcess, recolor, rowOutline, trimRect,
} from './sprite-post.js';
import { godotShape, godotTres, hex, packReadme, previewImage, readme, texturePackerJson, unityMeta } from './sprite-formats.js';

// ---------- models & items ----------
// models[0] is the viewer's model; the rest were added from the library for a pack.
// Each model yields items (one sheet each): its animations, the whole still model,
// or the objects split out of it.
let models = [];
let busy = false, cancelled = false, nameEdited = false, godotEdited = false;
let selDir = null, selItem = 0, playTimer = null, previewTimer = null, previewBase = null;

const jobSlug = j => slug(j ? (j.name || j.original_name || j.id) : 'model');
const diagOf = obj => new THREE.Box3().setFromObject(obj).getSize(new THREE.Vector3()).length() || 1;
const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });
const ctx2d = c => c.getContext('2d', { willReadFrequently: true });
const pause = () => new Promise(r => setTimeout(r));
async function pngBytes(c) {
  const blob = await new Promise(r => c.toBlob(r, 'image/png'));
  if (!blob) throw new Error(`The browser couldn't encode a ${c.width}×${c.height} image — it's too large. Use fewer frames or directions, a smaller size, or the packed atlas.`);
  return new Uint8Array(await blob.arrayBuffer());
}
// yaw a sheet is drawn at: its direction, plus the turn so far for spinning stills
const yawFor = (it, dir, t) => YAW[dir] + spinDeg(it, t);
const fpsOf = it => (it.clip ? it.frames / (it.clip.duration || 1) : it.spin ? it.frames / o.spinSecs : 1);
const bgFor = v => VIEWS[v].fit && o.bg !== 'none';
// Memory the render needs, in megabytes: every sheet canvas (+ variants, normal maps,
// backgrounds, atlas pages) at 4 bytes a pixel. Browsers fall over well before 2 GB.
function memoryMB(items, views) {
  let px = 0;
  for (const v of views) {
    const layers = 1 + o.variants.length + (o.normals ? 1 : 0) + (bgFor(v) ? 1 + o.variants.length : 0);
    for (const z of o.sizes) px += items.reduce((a, it) => a + it.frames * z * dirsOf(v).length * z, 0) * layers;
  }
  if (o.layout === 'atlas') px *= 1.6;  // pages are drawn next to the grids
  return (px * 4) / 1048576;
}
const MEMORY_LIMIT_MB = 1400;
// the viewer's model must still be the one this dialog was opened on
function liveModelOk() {
  if (!models[0] || models[0].root === S.currentModel) return true;
  toast('The model in the viewer changed — reopen the sprite dialog.');
  closeSpriteDialog();
  return false;
}

function makeModel({ jobId, root, live, clips = [], mixer = null }) {
  const m = { jobId, root, live, clips, mixer, slug: jobSlug(jobsById[jobId]), scale: 1, split: o.split, objects: [], items: [] };
  m.unit = 1 / diagOf(root);  // pack units: every model's diagonal = 1 × its size setting
  root.traverse(x => { if (x.isBone) m.rigged = true; });
  m.names = clipNames(clips);
  if (!clips.length) m.objects = splitObjects(root);
  buildItems(m);
  return m;
}
function buildItems(m) {
  const prev = new Map(m.items.map(i => [i.key, i]));  // keep names / ticks across rebuilds
  let items;
  if (m.clips.length) {
    const playing = m.live && S.activeAction ? m.clips.indexOf(S.activeAction.getClip()) : 0;
    items = m.clips.map((c, i) => ({ key: `clip${i}`, name: m.names[i], subj: m.root, clip: c, on: i === Math.max(0, playing) }));
  } else if (m.split === 'objects' && m.objects.length > 1) {
    items = m.objects.map((ob, i) => ({ key: `obj${i}`, name: ob.name, subj: ob.group, clip: null, on: true }));
  } else {
    items = [{ key: 'still', name: 'still', subj: m.root, clip: null, on: true }];
  }
  for (const it of items) {
    it.model = m;
    const p = prev.get(it.key);
    if (p) { it.name = p.name; it.on = p.on; }
  }
  m.items = items;
}
function disposeModel(m) {
  disposeObjects(m.objects || []);
  if (m.live || !m.root) return;
  m.root.traverse(x => {
    if (!x.isMesh) return;
    x.geometry.dispose();
    for (const mat of Array.isArray(x.material) ? x.material : [x.material]) {
      for (const v of Object.values(mat)) if (v?.isTexture) v.dispose();
      mat.dispose();
    }
  });
}
// every item with a unique file-safe id (model prefix once the pack has several models)
function allItems() {
  const multi = models.length > 1, used = new Set(), out = [];
  for (const m of models) for (const it of m.items || []) {
    it.spin = !it.clip && o.spin;
    it.frames = it.clip || it.spin ? +o.frames : 1;
    const id = slug(multi ? `${m.slug}_${it.name}` : it.name);
    let u = id, k = 2;
    while (used.has(u)) u = `${id}_${k++}`;
    used.add(u);
    it.id = u;
    out.push(it);
  }
  return out;
}
const onItems = () => allItems().filter(i => i.on);
const defaultName = () => (models.length > 1 ? 'asset_pack' : models[0]?.slug || 'sprites');
const itemLabel = it => (models.length > 1 ? `${it.model.slug} · ${it.name}` : it.name);
// the Godot folder follows the pack name until the user types their own
function syncGodotPath() {
  if (godotEdited) return;
  const root = store.get('spritesGodotRoot') || 'res://sprites/';
  $('spGodotPath').value = `${root}${slug($('spName').value || defaultName())}/`;
}

async function addModels(ids) {
  for (const id of ids) {
    const j = jobsById[id];
    if (!j?.files?.glb) continue;
    const placeholder = { jobId: id, slug: jobSlug(j), loading: true, items: [] };
    models.push(placeholder);
    buildModelList();
    try {
      const gltf = await loader.loadAsync(`/api/jobs/${id}/file/${j.files.glb}`);
      const root = gltf.scene;
      rememberRest(root);
      root.updateMatrixWorld(true);
      root.traverse(x => { if (x.isMesh) x.castShadow = true; });
      const clips = gltf.animations || [];
      const m = makeModel({ jobId: id, root, live: false, clips, mixer: clips.length ? new THREE.AnimationMixer(root) : null });
      models[models.indexOf(placeholder)] = m;
    } catch (e) {
      models.splice(models.indexOf(placeholder), 1);
      toast(`Could not load ${placeholder.slug}: ${e.message || e}`);
    }
    if (!nameEdited) { $('spName').value = defaultName(); syncGodotPath(); }
    buildModelList(); summary(); schedulePreview();
  }
}

// ---------- form ----------
function buildForm() {
  for (const b of document.querySelectorAll('#spView button')) b.classList.toggle('on', b.dataset.v === o.view);
  const v = VIEWS[o.view];
  $('spDirs').innerHTML = (v.order || Object.keys(v.dirs)).map(k => `<option value="${k}">${v.dirLabels[k]}</option>`).join('');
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
  $('spAO').checked = o.ao !== false;
  $('spLayout').value = o.layout;
  $('spNormals').checked = o.normals;
  $('spCollision').checked = o.collision;
  $('spPrevImg').checked = o.previewImg;
  $('spCrop').value = o.crop;
  $('spCropVal').textContent = `${o.crop}%`;
  $('spBg').value = o.bg;
  $('spBgColor').value = o.bgColor;
  $('spSpin').checked = o.spin;
  $('spSpinSecs').value = String(o.spinSecs);
  syncRows();
  syncPackBoxes();
}
function readForm() {
  o.dirs[o.view] = $('spDirs').value;
  o.pitch[o.view] = +$('spPitch').value;
  if (+$('spFacing').value !== o.facing && S.shownJobId) o.facingBy[S.shownJobId] = +$('spFacing').value;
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
  o.ao = $('spAO').checked;
  o.layout = $('spLayout').value;
  o.normals = $('spNormals').checked;
  o.collision = $('spCollision').checked;
  o.previewImg = $('spPrevImg').checked;
  o.crop = +$('spCrop').value;
  o.bg = $('spBg').value;
  o.bgColor = $('spBgColor').value;
  o.spin = $('spSpin').checked;
  o.spinSecs = +$('spSpinSecs').value;
  savePrefs();
}
// rows that only apply to some views / models
function syncRows() {
  const anim = models.some(m => m.clips?.length), still = models.some(m => !m.loading && m.clips && !m.clips.length);
  const show = (id, on) => { $(id).style.display = on ? '' : 'none'; };
  show('spFramesRow', anim || (still && o.spin));
  show('spInPlaceRow', models.some(m => m.clips?.length && rootBone(m.root)));
  show('spSpinRow', still);
  show('spSpinSecsRow', still && o.spin);
  show('spCropRow', !!VIEWS[o.view].crop);
  show('spBgRow', !!VIEWS[o.view].fit);
}
function syncPackBoxes() {
  const views = packViews();
  for (const c of document.querySelectorAll('#spPack input')) c.checked = views.includes(c.value);
  $('spPackHint').textContent = views.length > 1
    ? `Asset pack: ${views.map(v => VIEWS[v].label).join(' + ')}, one folder each. Switch the view above to set its directions and tilt; the preview shows the view you're editing.`
    : 'Tick more views to build an asset pack in one go.';
}
function showPitch() {
  const p = +$('spPitch').value;
  $('spPitchVal').textContent = `${Number.isInteger(p) ? p : p.toFixed(2)}°`;
  $('spPitchHint').innerHTML = esc(pitchHint(o.view, p)) + (o.view === 'iso'
    ? ' <button class="spPreset" data-p="30">2:1 (30°)</button> <button class="spPreset" data-p="35.26">true (35.26°)</button>' : '');
}

// models & sheets list
function buildModelList() {
  const multi = models.length > 1;
  const anim = models.some(m => m.clips?.length);
  $('spAnimSec').textContent = multi ? 'Models & sheets' : anim ? 'Animation' : 'Objects';
  let html = '';
  models.forEach((m, mi) => {
    html += `<div class="spModel" data-mi="${mi}">`;
    if (multi || !m.live) {
      html += `<div class="spModelHead"><span class="spMName" title="${esc(m.slug)}">${esc(m.slug)}</span>` +
        (multi && !m.loading ? `<label class="spMScale" title="Relative size in the pack (1 = normalised to the same overall size)">size ×<input type="number" class="spMSize" min="0.05" max="20" step="0.05" value="${m.scale}"></label>` : '') +
        (m.live ? '<span class="hint">in viewer</span>' : '<button class="spMDel" title="Remove from the pack" aria-label="Remove">✕</button>') + '</div>';
    }
    if (m.loading) { html += '<div class="hint">Loading…</div></div>'; return; }
    if (!m.clips.length && m.objects.length > 1) {
      html += `<div class="seg spSeg2 spSplit"><button data-split="whole" class="${m.split === 'whole' ? 'on' : ''}">One sprite</button>` +
        `<button data-split="objects" class="${m.split === 'objects' ? 'on' : ''}">${m.objects.length} separate objects</button></div>`;
    }
    if (!m.clips.length && m.objects.length <= 1 && !multi) {
      html += m.rigged ? '<div class="hint">Rigged, but no animations yet — add some to render walk cycles and more.</div>'
        : '<div class="hint">A still model: each direction gets one frame. (Rig it with 🦴 Rig / Animate to render walk cycles and other animations.)</div>';
    } else {
      html += '<div class="spItems">' + m.items.map(it => `<label class="spItem"><input type="checkbox" data-key="${it.key}" ${it.on ? 'checked' : ''}>` +
        `<input type="text" class="spIName" data-key="${it.key}" value="${esc(it.name)}" spellcheck="false" aria-label="Sheet name">` +
        (it.clip ? `<span class="hint" title="${esc(fitNotes.get(it.clip) || '')}">${(it.clip.duration || 0).toFixed(1)}s${fitNotes.has(it.clip) ? ' ↺' : ''}</span>` : '') + '</label>').join('') + '</div>';
    }
    if (m.rigged) html += m.animBusy ? '<div class="hint spAnimBusy">Adding animations…</div>' : '<button class="spMini spAddAnim">+ Add animations</button>';
    html += '</div>';
  });
  html += '<button id="spAddModels" class="spMini">+ Add models from library</button>';
  const subjects = new Set(onItems().map(i => i.subj)).size;
  if (subjects > 1) {
    html += `<div class="spRow"><span>Scale</span><select id="spScale"><option value="shared">Same for all — keep relative sizes</option>` +
      `<option value="fit">Fit each to its cell</option></select></div>`;
  }
  $('spAnims').innerHTML = html;
  if ($('spScale')) $('spScale').value = o.scaleMode;
  syncRows();
}

// colour variants
const VARIANT_PRESETS = [
  { name: 'silver', hue: 0, sat: 15, light: 8 }, { name: 'crimson', hue: -45, sat: 120, light: -4 },
  { name: 'emerald', hue: 100, sat: 110, light: 0 }, { name: 'shadow', hue: 200, sat: 60, light: -15 },
];
function renderVariants() {
  $('spVariants').innerHTML = o.variants.map((v, i) => `
    <div class="spVar" data-i="${i}">
      <div class="spVarTop"><input type="text" class="vName" value="${esc(v.name)}" spellcheck="false" aria-label="Variant name">
        <button class="vDel" aria-label="Remove variant">✕</button></div>
      <div class="spVarRow"><span>Hue</span><input type="range" class="vHue" min="-180" max="180" value="${v.hue}"><output>${v.hue}°</output></div>
      <div class="spVarRow"><span>Saturation</span><input type="range" class="vSat" min="0" max="200" value="${v.sat}"><output>${v.sat}%</output></div>
      <div class="spVarRow"><span>Lightness</span><input type="range" class="vLight" min="-50" max="50" value="${v.light}"><output>${v.light > 0 ? '+' : ''}${v.light}</output></div>
      <label class="spVarOnly"><input type="checkbox" class="vOnly" ${v.only ? 'checked' : ''}> Only colours near
        <input type="color" class="vTarget" value="${v.target}"> ±<input type="number" class="vRange" min="5" max="180" value="${v.range}">°</label>
    </div>`).join('');
  renderVariantStrip();
}
function renderVariantStrip() {
  const strip = $('spVarStrip');
  strip.innerHTML = '';
  if (!previewBase || !o.variants.length) return;
  strip.classList.toggle('pixelated', o.pixel);
  for (const v of [{ name: 'original' }, ...o.variants]) {
    const c = v.hue === undefined ? previewBase : recolor(previewBase, v);
    const d = document.createElement('div');
    d.className = 'spVarTile';
    d.append(c === previewBase ? cloneCanvas(c) : c, Object.assign(document.createElement('span'), { textContent: slug(v.name) }));
    strip.appendChild(d);
  }
}
const cloneCanvas = c => { const n = canvas(c.width, c.height); n.getContext('2d').drawImage(c, 0, 0); return n; };

// library picker
function openPicker() {
  const inPack = new Set(models.map(m => m.jobId));
  const jobs = Object.values(jobsById).filter(j => j.status === 'done' && j.files?.glb && !inPack.has(j.id))
    .sort((a, b) => b.created_at - a.created_at);
  $('spPickGrid').innerHTML = jobs.length ? jobs.map(j => `<button class="spPick" data-id="${j.id}">
      <img alt="" src="${j.files.thumbnail ? `/api/jobs/${j.id}/file/${j.files.thumbnail}` : ''}">
      <span>${esc(j.name || j.original_name || j.id)}</span><span class="hint">${esc(j.model_label || '')}</span></button>`).join('')
    : '<div class="hint">Every finished model is already in the pack.</div>';
  // (set here, not as an onerror attribute, so a CSP without inline handlers allows it)
  $('spPickGrid').querySelectorAll('img').forEach(im => { im.onerror = () => { im.style.visibility = 'hidden'; }; });
  $('spPickAdd').disabled = true;
  $('spPickAdd').textContent = 'Add';
  $('spPicker').hidden = false;
}

// ---------- animation picker ----------
// Animations for a rigged model: its own extra files (Meshy's bonus walk / run), other rigs'
// animations, saved clips, or a GLB / FBX from disk. Other skeletons are retargeted.
let animTarget = null, animChoices = [];
const fitNotes = new WeakMap();  // clip -> how it was fitted, shown on hover
// A rig job's animation files, one per animation: the armature-only GLB when there is one
// (smallest), else the GLB, else the FBX. For the model itself, the clip it loaded with is left out.
const animRank = f => (/_armature\.glb$/i.test(f) ? 0 : /\.glb$/i.test(f) ? 1 : 2);
function animFilesOf(j, own) {
  const main = j.model === 'meshy-rig-anim' ? 'animations_0_animation' : 'rigged_character';
  const groups = new Map();
  for (const [key, file] of Object.entries(j.files || {})) {
    if (!/\.(glb|fbx)$/i.test(file)) continue;
    const base = (key === 'glb' ? main : key.replace(/_\d+$/, '').replace(/_armature$/, '')).replace(/^(animations_\d+).*/, '$1_animation');
    if (!/^(animations_\d+_animation$|basic_animations_)/.test(base) || (own && base === main)) continue;
    const g = groups.get(base);
    if (!g || animRank(file) < animRank(g.fname)) groups.set(base, { base, fname: file });
  }
  return [...groups.values()].map(g => ({
    kind: 'url', url: `/api/jobs/${j.id}/file/${g.fname}`, fname: g.fname, label: fileBase(g.base, j),
    note: g.fname.split('.').pop().toUpperCase(),
  }));
}
function openAnimPicker(m) {
  if (busy || m.animBusy) return;
  animTarget = m;
  $('spAnimFor').textContent = m.slug;
  const groups = [];
  const own = jobsById[m.jobId];
  if (own) groups.push(['This model', animFilesOf(own, true)]);
  const rigs = Object.values(jobsById).filter(j => j.id !== m.jobId && j.status === 'done' && /^meshy-rig/.test(j.model || ''))
    .sort((a, b) => b.created_at - a.created_at);
  for (const j of rigs) groups.push([`From ${j.name || j.original_name || j.id}`, animFilesOf(j, false)]);
  const render = saved => {
    const ticked = new Set([...$('spAnimList').querySelectorAll('input:checked')].map(c => c.dataset.i));
    const all = saved?.length ? [...groups, ['Saved clips', saved]] : groups;
    animChoices = all.flatMap(([, list]) => list);
    let i = 0, html = '';
    for (const [title, list] of all) {
      if (!list.length) continue;
      html += `<div class="spAnimGroup">${esc(title)}</div>` + list.map(c => {
        const k = String(i++);
        return `<label class="spAnimRow"><input type="checkbox" data-i="${k}" ${ticked.has(k) ? 'checked' : ''}>` +
          `<span>${esc(c.label)}</span><span class="hint">${esc(c.note || '')}</span></label>`;
      }).join('');
    }
    $('spAnimList').innerHTML = html ||
      '<div class="hint">No animations in your library yet. Load one from your computer — a GLB, glTF or FBX (Mixamo downloads work).</div>';
    syncAnimAdd();
  };
  $('spAnimList').innerHTML = '';
  render(null);
  fetch('/api/clips').then(r => (r.ok ? r.json() : [])).then(list => {
    if (animTarget !== m || $('spAnimPicker').hidden) return;
    render(list.map(c => ({ kind: 'saved', id: c.id, label: c.name, note: c.duration ? `${(+c.duration).toFixed(1)}s` : '' })));
  }).catch(() => {});
  $('spAnimPicker').hidden = false;
}
function syncAnimAdd() {
  const n = $('spAnimList').querySelectorAll('input:checked').length;
  $('spAnimAdd').disabled = !n;
  $('spAnimAdd').textContent = n ? `Add ${n} animation${n > 1 ? 's' : ''}` : 'Add';
}
function disposeSource(s) {
  s.root.traverse(x => {
    x.geometry?.dispose();
    for (const mat of Array.isArray(x.material) ? x.material : x.material ? [x.material] : []) {
      for (const v of Object.values(mat)) if (v?.isTexture) { v.source?.data?.close?.(); v.dispose(); }
      mat.dispose();
    }
  });
}
async function addAnimations(m, sources) {
  m.animBusy = true;
  buildModelList();
  const notes = [], before = new Set(m.items.map(i => i.key));
  let added = 0, failed = 0;
  m.animSrc ||= new Set();
  for (const src of sources) {
    const key = src.kind === 'url' ? src.url : src.kind === 'saved' ? `clip:${src.id}` : null;
    if (key && m.animSrc.has(key)) { notes.push(`${src.label}: already added`); continue; }
    try {
      const fits = [];
      if (src.kind === 'saved') {
        const res = await fetch(`/api/clips/${src.id}`);
        if (!res.ok) throw new Error('clip not found');
        fits.push(fitSavedClip(m.root, clipFromSaved(await res.json())));
      } else {
        const fname = src.kind === 'file' ? src.blob.name : src.fname;
        const s = await loadAnimationSource(src.kind === 'file' ? src.blob : src.url, fname);
        try {
          const clips = usableClips(s.clips);
          if (!clips.length) {
            let bones = false;
            s.root.traverse(x => { if (x.isBone) bones = true; });
            throw new Error(bones ? 'no animations in this file' : 'no animations or skeleton in this file — it is a plain model');
          }
          for (const c of clips) {
            const f = fitClip(m.root, s, c, m.clips);
            f.clip.name = clips.length === 1 && src.kind === 'url' ? src.label.replace(/^(Bonus|Clip):\s*/, '') : clipLabel(c.name, fname);
            fits.push(f);
          }
        } finally { disposeSource(s); }
      }
      for (const f of fits) {
        if (f.mode === 'retargeted') fitNotes.set(f.clip, `Retargeted from another skeleton (${f.matched} of ${f.total} key bones matched)`);
        if (f.mode === 'resized') fitNotes.set(f.clip, "Resized to match this model's own animation");
        m.clips.push(f.clip);
        added++;
      }
      if (key) m.animSrc.add(key);
      const how = { exact: 'same rig', resized: 'same rig, resized to match', retargeted: 'retargeted', 'by-name': 'matched by bone names' }[fits[0].mode];
      notes.push(`${src.label}: ${fits.length > 1 ? `${fits.length} clips, ` : ''}${how}`);
    } catch (e) {
      failed++;
      notes.push(`${src.label}: ${e.message || e}`);
    }
    await pause();
  }
  m.animBusy = false;
  if (added) {
    if (!m.mixer) m.mixer = new THREE.AnimationMixer(m.root);
    if (m.live && m.root === S.currentModel) {  // the viewer's animation bar gets them too
      S.mixer = m.mixer;
      S.animClips = m.clips;
      document.getElementById('animBar').hidden = false;
      refreshAnimSel(S.activeAction ? S.animClips.indexOf(S.activeAction.getClip()) : -1);
    }
    m.names = clipNames(m.clips);
    buildItems(m);
    for (const it of m.items) if (!before.has(it.key)) it.on = true;
    clearMeasureCache();
  }
  if (!$('spriteDlg').hidden) { buildModelList(); summary(); if (added) schedulePreview(); }
  toast(`${added ? `Added ${added} animation${added > 1 ? 's' : ''}` : 'No animations added'} — ${notes.join(' · ')}`, failed ? 'error' : 'info');
}

// ---------- summary ----------
function summary() {
  const items = onItems(), views = packViews(), nVar = o.variants.length;
  const big = Math.max(0, ...o.sizes), maxCols = Math.max(1, ...items.map(i => i.frames));
  const per = views.map(v => ({ v, dirs: dirsOf(v), n: items.reduce((s2, i) => s2 + i.frames * dirsOf(v).length, 0) }));
  const renders = per.reduce((s2, q) => s2 + q.n, 0);
  const images = renders * (1 + nVar);
  const h = Math.max(...per.map(q => q.dirs.length)) * big, w = maxCols * big;
  const noun = models.some(m => m.clips?.length) ? 'sheet' : 'object';
  const framesTxt = maxCols > 1 ? ` × ${views.length > 1 ? 'up to ' : ''}<b>${o.frames}</b> ${items.some(i => i.spin) && !items.some(i => i.clip) ? 'spin frames' : 'frames'}` : '';
  let html = views.length > 1
    ? `<b>${views.length}</b> views × <b>${items.length}</b> ${noun}${items.length !== 1 ? 's' : ''}${framesTxt}` +
      `<br>${per.map(q => `${VIEWS[q.v].label}: ${q.dirs.length} dir${q.dirs.length > 1 ? 's' : ''}, ${o.pitch[q.v]}°`).join(' · ')}`
    : `<b>${per[0].dirs.length}</b> direction${per[0].dirs.length > 1 ? 's' : ''} × <b>${items.length}</b> ${noun}${items.length !== 1 ? 's' : ''}${framesTxt}`;
  if (models.length > 1) html += ` · <b>${models.length}</b> models`;
  html += `<br><b>${images}</b> sprite${images !== 1 ? 's' : ''} per size${nVar ? ` (incl. ${nVar} colour variant${nVar > 1 ? 's' : ''})` : ''}`;
  html += ` · sizes ${o.sizes.length ? o.sizes.map(z => `<b>${z}px</b>`).join(', ') : '<span class="warn">pick at least one</span>'}`;
  if (big && o.layout === 'grid') html += ` · largest sheet ${w}×${h}px`;
  const tooBig = o.layout === 'grid' && (w > 16384 || h > 16384);
  if (tooBig) html += `<br><span class="warn">⚠ A sheet would be over 16384px — browsers can't make images that large. Use fewer frames or directions, a smaller size, or the packed atlas.</span>`;
  else if (o.layout === 'grid' && (w > 8192 || h > 8192)) html += `<br><span class="warn">⚠ Over 8192px — too big for many GPUs and Unity's default import. Use fewer frames, a smaller size, or the packed atlas.</span>`;
  const mb = memoryMB(items, views);
  if (mb > MEMORY_LIMIT_MB) html += `<br><span class="warn">⚠ This needs about ${(mb / 1024).toFixed(1)} GB of memory — more than a browser tab can hold. Render fewer views or sizes at a time.</span>`;
  else if (mb > 500) html += `<br><span class="warn">Large render (about ${Math.round(mb)} MB of memory) — it may take a while.</span>`;
  if (!items.length) html += `<br><span class="warn">Tick at least one sheet.</span>`;
  const extras = [o.layout === 'atlas' ? 'packed atlas' : 'grid sheets', o.normals && 'normal maps', o.collision && 'collision shapes',
    o.previewImg && 'preview image', o.pixel && +o.palette && 'one palette across the pack'].filter(Boolean);
  html += `<br>Zip: ${extras.join(', ')}, Godot .tres, Unity .meta, TexturePacker JSON, README${views.length > 1 ? ' — a folder per view' : ''}.`;
  $('spSummary').innerHTML = html;
  $('spGo').textContent = views.length > 1 ? `Render ${views.length} views & download` : 'Render & download';
  $('spGo').disabled = busy || models.some(m => m.loading) || !o.sizes.length || !items.length || tooBig || mb > MEMORY_LIMIT_MB;
}

// ---------- preview ----------
function previewCell() { return o.pixel ? Math.min(...(o.sizes.length ? o.sizes : [64])) : 128; }
function renderPreview() {
  clearInterval(playTimer);
  const items = onItems(), grid = $('spPreview');
  grid.classList.toggle('pixelated', o.pixel);
  $('spPlayCanvas').classList.toggle('pixelated', o.pixel);
  if (!items.length || models.some(m => m.loading)) { grid.innerHTML = ''; previewBase = null; renderVariantStrip(); return; }
  if (!liveModelOk()) return;
  let poser = null, undo = () => {};
  try {
    const st = getStage();
    poser = makePoser(o.inPlace);
    undo = swapTo(o.shade, items.map(i => i.subj));
    const frames = framesFor(items, poser);
    const cell = previewCell(), ss = superSample(cell), dirs = dirList();
    if (!dirs.includes(selDir)) selDir = dirs[0];
    selItem = Math.min(selItem, items.length - 1);
    const shot = (it, dir, t = 0) => {
      poser.pose(it, t);
      aim(st, frames.get(it.subj));
      const c = canvas(cell, cell);
      drawCell(ctx2d(c), renderDir(st, it.subj, yawFor(it, dir, t), cell * ss), 0, 0, cell);
      return c;
    };
    // one sheet: a tile per direction; several: a tile per sheet
    const single = items.length === 1;
    const tiles = single ? dirs.map(dir => ({ dir, c: shot(items[0], dir) })) : items.map((it, i) => ({ it, i, c: shot(it, dirs[0]) }));
    const sel = single ? items[0] : items[selItem];
    const nice = d => d.replace('_', '-');
    let seq, fps, label;
    if (sel.frames > 1) {
      const d = single ? selDir : dirs[0];
      seq = frameTimes(sel.clip, sel.frames).map(t => shot(sel, d, t));
      fps = fpsOf(sel);
      label = `${esc(itemLabel(sel))} · ${nice(d)}<br>${sel.frames} ${sel.spin ? 'spin ' : ''}frames @ ${fps.toFixed(1)} fps`;
    } else if (single) {
      seq = [shot(sel, selDir)];
      fps = 1;
      label = `${esc(itemLabel(sel))} · ${nice(selDir)}`;
    } else {
      seq = dirs.map(dir => shot(sel, dir));
      fps = dirs.length > 8 ? 8 : 2;
      label = `${esc(itemLabel(sel))} · all ${dirs.length} direction${dirs.length > 1 ? 's' : ''}`;
    }
    postProcess([...tiles.map(t => t.c), ...seq], cell);
    const outlines = o.collision ? seq.map(c => cellOutline(c, 0, 0, cell)) : null;
    previewBase = seq[0];  // variants are previewed without the background tile
    if (bgFor(o.view)) {
      for (const t of tiles) t.c = applyBackground(t.c, cell, o.bg, o.bgColor);
      seq = seq.map(c => applyBackground(c, cell, o.bg, o.bgColor));
    }
    grid.innerHTML = '';
    for (const t of tiles) {
      const d = document.createElement('button');
      d.className = 'spTile' + ((single ? t.dir === selDir : t.i === selItem) ? ' on' : '');
      d.append(t.c, Object.assign(document.createElement('span'), { textContent: single ? nice(t.dir) : itemLabel(t.it) }));
      d.onclick = () => { if (single) selDir = t.dir; else selItem = t.i; renderPreview(); };
      grid.appendChild(d);
    }
    // player (+ the collision outline when that's on)
    const pc = $('spPlayCanvas');
    pc.width = pc.height = cell;
    const g = pc.getContext('2d');
    let i = 0;
    const draw = () => {
      const k = i % seq.length;
      g.clearRect(0, 0, cell, cell);
      g.drawImage(seq[k], 0, 0);
      if (outlines) {
        g.strokeStyle = '#ff3b6b'; g.lineWidth = Math.max(1, cell / 128);
        for (const path of outlines[k]) {
          g.beginPath();
          path.forEach(([x, y], j) => (j ? g.lineTo(x, y) : g.moveTo(x, y)));
          g.closePath(); g.stroke();
        }
      }
      i++;
    };
    draw();
    if (seq.length > 1) playTimer = setInterval(draw, 1000 / Math.min(30, Math.max(1, fps)));
    $('spPlayLabel').innerHTML = `${label}<br>${cell}px preview${o.collision ? ' · collision outline in red' : ''}`;
    $('spPrevHint').textContent = single ? 'first frame per direction · click one to play it' : 'one tile per sheet · click one to play or spin it';
    renderVariantStrip();
  } catch (e) {
    console.error(e);
    grid.innerHTML = `<div class="spPrevErr">Preview failed: ${esc(e.message || String(e))}</div>`;
    previewBase = null;
    renderVariantStrip();
  } finally {
    undo();
    poser?.restore();
  }
}
function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => { if (!$('spriteDlg').hidden && !busy) renderPreview(); }, 120);
}

// ---------- render pipeline ----------
// sink: optional extra destination for the rendered sheets (the browser edition's "open in
// Sprite Puppeteer", js/web/puppeteer.js): capture() gets each view + size, finish() runs after the zip
async function renderAll(sink = null) {
  const items = onItems(), views = packViews(), multiView = views.length > 1;
  const sizes = [...o.sizes].sort((a, b) => a - b);
  const name = slug($('spName').value || defaultName()), rootDir = `${name}_sprites`, editing = o.view;
  const passes = o.normals ? 2 : 1;
  if (!liveModelOk()) return;
  if (memoryMB(items, views) > MEMORY_LIMIT_MB) { toast('This render needs more memory than a browser tab can hold — render fewer views or sizes at a time.'); return; }
  const total = passes * views.reduce((s, v) => s + sizes.length * items.reduce((a, it) => a + it.frames * dirsOf(v).length, 0), 0);
  let done = 0;
  busy = true; cancelled = false;
  clearInterval(playTimer);
  $('spriteBox').classList.add('busy');
  $('spProgress').hidden = false;
  $('spGo').disabled = true;
  $('spCancel').textContent = 'Stop';
  const status = text => { $('spProgText').textContent = text; };
  await loadStageAO();  // every frame of the sheet with ambient occlusion, not just the later ones
  const files = {}, st = getStage(), poser = makePoser(o.inPlace);
  try {
    const godotRoot = ($('spGodotPath').value.trim() || `res://sprites/${name}/`).replace(/\/?$/, '/');
    store.set('spritesGodotRoot', godotRoot.replace(`${name}/`, ''));

    // 1. render every sheet: colour (+ normal map) per view, size and item
    const R = [];
    for (const v of views) {
      o.view = v;  // directions, tilt and framing follow this view (restored in finally)
      const dirs = dirList(), frames = framesFor(items, poser);
      for (const cell of sizes) {
        const ss = superSample(cell);
        for (const it of items) {
          const times = frameTimes(it.clip, it.frames), f = frames.get(it.subj);
          const color = canvas(times.length * cell, dirs.length * cell);
          const normal = o.normals ? canvas(color.width, color.height) : null;
          for (const [pass, target] of [['color', color], ['normal', normal]]) {
            if (!target) continue;
            const undo = swapTo(pass === 'normal' ? 'normal' : o.shade, [it.subj]);
            try {
              const g = ctx2d(target);
              for (const [row, dir] of dirs.entries()) {
                for (const [col, t] of times.entries()) {
                  if (cancelled) throw new Error('cancelled');
                  if (models[0]?.live && models[0].root !== S.currentModel) throw new Error('The model in the viewer changed while rendering — reopen the sprite dialog.');
                  poser.pose(it, t);
                  aim(st, f);
                  if (pass === 'normal') normalPass(st, true);
                  drawCell(g, renderDir(st, it.subj, yawFor(it, dir, t), cell * ss), col * cell, row * cell, cell);
                  if (++done % 2 === 0) {
                    $('spBarFill').style.width = `${(100 * done / total).toFixed(1)}%`;
                    status(`Rendering ${done} / ${total} · ${multiView ? VIEWS[v].label + ' · ' : ''}${cell}px${pass === 'normal' ? ' · normals' : ''}`);
                    await pause();
                  }
                }
              }
            } finally {
              if (pass === 'normal') normalPass(st, false);
              undo();
            }
          }
          R.push({ v, cell, it, dirs, times, pivot: f.pivot, color, normal });
        }
      }
    }
    o.view = editing;

    // 2. per size across the whole pack: pixel art (one shared palette), normal-map masks
    status('Finishing: pixel art & normal maps…');
    await pause();
    for (const cell of sizes) {
      const rs = R.filter(r => r.cell === cell);
      postProcess(rs.map(r => r.color), cell);
      if (o.normals) rs.forEach(r => maskNormals(r.color, r.normal));
    }
    // 3. colour variants (after the palette, so pixel art keeps its colour count)
    const variants = o.variants.map(v => ({ ...v, name: slug(v.name) }));
    for (const r of R) {
      r.sheets = [{ id: r.it.id, canvas: r.color, variant: null },
        ...variants.map(v => ({ id: `${r.it.id}_${v.name}`, canvas: recolor(r.color, v), variant: v.name }))];
    }
    // 4. collision outlines: per frame (Unity) and per direction across frames (Godot, JSON)
    if (o.collision) {
      status('Finishing: collision shapes…');
      for (const r of R) {
        r.shapes = r.dirs.map((_, row) => r.times.map((_, col) => cellOutline(r.color, col * r.cell, row * r.cell, r.cell)));
        r.union = r.dirs.map((_, row) => rowOutline(r.color, row, r.times.length, r.cell));
        await pause();
      }
    }

    // icons / portraits: background tile behind every cell (after collision, which traces the sprite itself)
    for (const r of R) {
      if (!bgFor(r.v)) continue;
      for (const sh of r.sheets) sh.canvas = applyBackground(sh.canvas, r.cell, o.bg, o.bgColor);
      if (r.normal) r.normal = applyBackground(r.normal, r.cell, o.bg, o.bgColor, true);  // clipped the same way
    }

    // 5. lay out and write files, per view and size
    status('Writing files…');
    const viewMeta = {}, previewSections = [];
    const frameName = (sheetId, d, col, n) => `${name}_${sheetId}_${d}${n > 1 ? `_${col}` : ''}`;
    const previewSize = sizes.includes(128) ? 128 : [...sizes].reverse().find(z => z <= 256) || sizes[0];
    for (const v of views) {
      const vdir = multiView ? `${rootDir}/${FOLDER[v]}` : rootDir;
      const godotFolder = multiView ? `${godotRoot}${FOLDER[v]}/` : godotRoot;
      const vr = R.filter(r => r.v === v), dirs = dirsOf(v);
      const sheetMeta = new Map();  // sheet id -> metadata (filled across sizes)
      for (const cell of sizes) {
        const rs = vr.filter(r => r.cell === cell), dir = `${vdir}/${cell}px`;
        const recs = [], pages = [];
        const rec = (r, sh, row, col, extra) => ({
          name: frameName(sh.id, r.dirs[row], col, r.times.length), sheet: sh, r, row, col, cell, pivot: r.pivot,
          shapes: o.collision ? r.shapes[row][col] : null, ...extra,
        });
        if (o.layout === 'atlas') {
          // trim every frame to its opaque box and pack them all onto shared pages
          const rects = [];
          for (const r of rs) {
            const trims = r.dirs.map((_, row) => r.times.map((_, col) => trimRect(r.color, col * cell, row * cell, cell)));
            for (const sh of r.sheets) r.dirs.forEach((_, row) => r.times.forEach((_, col) => {
              const t = bgFor(v) ? { x: 0, y: 0, w: cell, h: cell } : trims[row][col];  // keep the whole tile
              rects.push({ w: t.w, h: t.h, r, sh, row, col, t });
            }));
          }
          packRects(rects, 4096).forEach((p, pi) => {
            const pc = canvas(p.w, p.h), pn = o.normals ? canvas(p.w, p.h) : null;
            for (const q of p.items) {
              const sx = q.col * cell + q.t.x, sy = q.row * cell + q.t.y;
              pc.getContext('2d').drawImage(q.sh.canvas, sx, sy, q.w, q.h, q.px, q.py, q.w, q.h);
              pn?.getContext('2d').drawImage(q.r.normal, sx, sy, q.w, q.h, q.px, q.py, q.w, q.h);
              recs.push(rec(q.r, q.sh, q.row, q.col, { page: pi, x: q.px, y: q.py, w: q.w, h: q.h, sx: q.t.x, sy: q.t.y }));
            }
            const base = `${name}_atlas${pi ? `_${pi + 1}` : ''}`;
            pages.push({ file: `${base}.png`, nfile: pn ? `${base}_n.png` : null, canvas: pc, ncanvas: pn });
          });
        } else {
          for (const r of rs) for (const sh of r.sheets) {
            const pi = pages.length;
            pages.push({ file: `${name}_${sh.id}.png`, nfile: r.normal ? `${name}_${r.it.id}_n.png` : null,
              canvas: sh.canvas, ncanvas: sh.variant ? null : r.normal });  // variants reuse the item's normal map
            r.dirs.forEach((_, row) => r.times.forEach((_, col) =>
              recs.push(rec(r, sh, row, col, { page: pi, x: col * cell, y: row * cell, w: cell, h: cell, sx: 0, sy: 0 }))));
          }
        }
        // images + Unity metas (the normal map's guid is referenced as _NormalMap) + TexturePacker JSON
        const normalGuids = new Map();
        for (const [pi, pg] of pages.entries()) {
          if (pg.nfile && !normalGuids.has(pg.nfile)) {
            const guid = hex(16);
            normalGuids.set(pg.nfile, guid);
            if (pg.ncanvas) {
              files[`${dir}/${pg.nfile}`] = [await pngBytes(pg.ncanvas), { level: 0 }];
              files[`${dir}/${pg.nfile}.meta`] = strToU8(unityMeta({ guid, kind: 'normal', cell }));
            }
          }
          const pr = recs.filter(x => x.page === pi);
          files[`${dir}/${pg.file}`] = [await pngBytes(pg.canvas), { level: 0 }];
          files[`${dir}/${pg.file}.meta`] = strToU8(unityMeta({ guid: hex(16), pageH: pg.canvas.height, frames: pr, cell,
            normalGuid: pg.nfile ? normalGuids.get(pg.nfile) : null }));
          files[`${dir}/${pg.file.replace(/\.png$/, '.json')}`] = strToU8(texturePackerJson(pg.file, pg.canvas.width, pg.canvas.height, pr));
        }
        sink?.capture({
          v, cell, dirs, pitch: o.pitch[v],
          pages: pages.map(pg => ({ file: pg.file, bytes: files[`${dir}/${pg.file}`][0], w: pg.canvas.width, h: pg.canvas.height })),
          recs: recs.map(x => ({ sheet: x.sheet.id, row: x.row, col: x.col, page: x.page, x: x.x, y: x.y, w: x.w, h: x.h,
            sx: x.sx, sy: x.sy, cell: x.cell, pivot: x.pivot, frames: x.r.it.frames, fps: fpsOf(x.r.it) })),
        });
        // Godot SpriteFrames: <sheet>_<direction> animations, frames in column order
        const anims = [];
        for (const r of rs) for (const sh of r.sheets) r.dirs.forEach((d, row) => {
          anims.push({ name: `${sh.id}_${d}`, loop: r.it.frames > 1, fps: fpsOf(r.it),
            frames: recs.filter(x => x.sheet === sh && x.row === row).sort((a, b) => a.col - b.col) });
        });
        files[`${dir}/${name}.tres`] = strToU8(godotTres(`${godotFolder}${cell}px/`, pages, anims));
        // Godot collision shapes (convex, around the feet) per item + direction
        if (o.collision) {
          for (const r of rs) r.dirs.forEach((d, row) => {
            const pts = r.union[row].flat();
            if (pts.length < 3) return;
            const hull = convexHull(pts).map(([x, y]) => [x - cell * r.pivot.x, y - cell * (1 - r.pivot.y)]);
            files[`${dir}/collision/${r.it.id}_${d}.tres`] = strToU8(godotShape(hull));
          });
        }
        // sprites.json bookkeeping
        for (const r of rs) for (const sh of r.sheets) {
          const m = sheetMeta.get(sh.id) || {
            name: sh.id, model: r.it.model.slug, source: r.it.name, variantOf: sh.variant ? r.it.id : null,
            frames: r.it.frames, loop: r.it.frames > 1, fps: +fpsOf(r.it).toFixed(2), spin: r.it.spin || undefined,
            pivot: { x: 0.5, y: +r.pivot.y.toFixed(4) }, files: {}, collision: o.collision ? {} : undefined,
          };
          m.files[cell] = o.layout === 'atlas' ? pages.map(p => `${cell}px/${p.file}`) : `${cell}px/${name}_${sh.id}.png`;
          if (o.collision && !sh.variant) m.collision[cell] = Object.fromEntries(r.dirs.map((d, row) => [d, r.union[row]]));
          sheetMeta.set(sh.id, m);
        }
        if (cell === previewSize) {
          previewSections.push({
            title: multiView || views.length ? VIEWS[v].label : '',
            tiles: rs.flatMap(r => r.sheets.map(sh => {
              const c = canvas(cell, cell);
              c.getContext('2d').drawImage(sh.canvas, 0, 0, cell, cell, 0, 0, cell, cell);
              return { label: r.it.name + (sh.variant ? ` · ${sh.variant}` : ''), sub: models.length > 1 ? r.it.model.slug : '', canvas: c };
            })),
          });
        }
      }
      const meta = {
        generator: 'MeshForge', name, view: v, pitch: o.pitch[v], projection: 'orthographic', directions: dirs, sizes,
        layout: o.layout, pixelArt: o.pixel, palette: o.pixel && +o.palette ? +o.palette : null, shading: o.shade,
        scale: new Set(items.map(i => i.subj)).size > 1 ? o.scaleMode : null, normals: o.normals, collision: o.collision,
        variants: variants.map(x => x.name), models: models.map(m => m.slug), sheets: [...sheetMeta.values()],
        godotFolder: `${godotFolder}<size>px/`,
        directionAngles: Object.fromEntries(dirs.map(d => [d, ANGLE[d]])),
        crop: VIEWS[v].crop ? o.crop : undefined, background: VIEWS[v].fit ? o.bg : undefined,
        layoutNote: o.layout === 'atlas' ? 'packed, trimmed frames (see the TexturePacker JSON per page)'
          : 'rows = directions (top to bottom, in "directions" order), columns = frames',
      };
      files[`${vdir}/sprites.json`] = strToU8(JSON.stringify(meta, null, 2));
      files[`${vdir}/README.txt`] = strToU8(readme(meta));
      viewMeta[FOLDER[v]] = meta;
    }
    if (multiView) {
      files[`${rootDir}/sprites.json`] = strToU8(JSON.stringify({ generator: 'MeshForge', name, views: viewMeta }, null, 2));
      files[`${rootDir}/README.txt`] = strToU8(packReadme(name, views.map(v => ({ key: v, dirs: dirsOf(v), pitch: o.pitch[v] })),
        sizes, models.map(m => m.slug)));
    }
    if (o.previewImg) {
      const count = R.filter(r => r.cell === sizes[0]).reduce((n, r) => n + r.sheets.length * r.dirs.length * r.times.length, 0);
      const sub = `${count} sprites per size` + (multiView ? ` · ${views.length} views` : '') + (models.length > 1 ? ` · ${models.length} models` : '');
      files[`${rootDir}/preview.png`] = [await pngBytes(previewImage(name, previewSections, sub)), { level: 0 }];
    }

    const zip = zipSync(files);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }));
    a.download = `${name} - ${multiView || models.length > 1 ? 'sprite pack' : 'sprites'}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 20000);
    const count = R.reduce((s, r) => s + r.sheets.length * r.dirs.length * r.times.length, 0);
    toast(`Sprites ready: ${count} sprite${count > 1 ? 's' : ''}${multiView ? ` in ${views.length} views` : ''} across ${sizes.map(z => z + 'px').join(', ')}.`, 'ok');
    await sink?.finish(name);
  } catch (e) {
    sink?.abort();
    if (e.message !== 'cancelled') { console.error(e); toast('Sprite rendering failed: ' + (e.message || e)); }
    else toast('Sprite rendering stopped.', 'info');
  } finally {
    o.view = editing;
    poser.restore();
    busy = false;
    $('spriteBox').classList.remove('busy');
    $('spProgress').hidden = true;
    $('spCancel').textContent = 'Cancel';
    summary();
    renderPreview();
  }
}

// ---------- open / close ----------
function facingOf(jobId, root) {
  const set = jobId && o.facingBy?.[jobId];
  if (set != null) return +set;
  try {
    // turn so the rig's front points at +Z: a front along +X needs 270°
    const { fwd } = rigInfo(root, S.animClips || []);
    const deg = Math.round(((-Math.atan2(fwd.x, fwd.z) * 180) / Math.PI) / 45) * 45;
    return ((deg % 360) + 360) % 360;
  } catch { return 0; }  // not rigged: as generated
}
function openSpriteDialog() {
  if (modelLoading) { toast('Wait for the model to finish loading, then open the sprite sheet.', 'info'); return; }
  if (!S.currentModel) { toast('Open a model from the library first'); return; }
  loadPrefs();
  // which way the model faces belongs to the model, not to the dialog: one turned for an earlier
  // model would turn every model after it (a rigged model knows its own front)
  o.facing = facingOf(S.shownJobId, S.currentModel);
  const live = models[0];
  if (live && live.root === S.currentModel) {
    // same model: pick up clips added in the editor since last time
    live.clips = S.animClips || []; live.mixer = S.mixer; live.names = clipNames(live.clips);
    buildItems(live);
  } else {
    if (live) disposeModel(live);
    const fresh = makeModel({ jobId: S.shownJobId, root: S.currentModel, live: true, clips: S.animClips || [], mixer: S.mixer });
    const rest = models.slice(1).filter(m => m.jobId !== S.shownJobId);
    models.slice(1).filter(m => m.jobId === S.shownJobId).forEach(disposeModel);
    models = [fresh, ...rest];
  }
  clearMeasureCache();
  if (!nameEdited) $('spName').value = defaultName();
  syncGodotPath();
  buildForm();
  buildModelList();
  renderVariants();
  $('spPicker').hidden = true;
  $('spAnimPicker').hidden = true;
  $('spriteDlg').hidden = false;
  summary();
  renderPreview();
}
function closeSpriteDialog() {
  if (busy) { cancelled = true; return; }
  if (!$('spPicker').hidden) { $('spPicker').hidden = true; return; }
  if (!$('spAnimPicker').hidden) { $('spAnimPicker').hidden = true; return; }
  clearInterval(playTimer);
  $('spriteDlg').hidden = true;
  disposeStage();
  refreshJobs._sig = null;  // the library holds back model switches while the dialog is open
  refreshJobs();
}

// ---------- wiring ----------
for (const b of document.querySelectorAll('#spView button')) b.onclick = () => {
  readForm();
  o.view = b.dataset.v;
  savePrefs();
  buildForm(); summary(); schedulePreview();
};
$('spPitch').oninput = () => { showPitch(); readForm(); schedulePreview(); };
$('spPitchHint').addEventListener('click', e => {
  const b = e.target.closest('.spPreset');
  if (!b) return;
  $('spPitch').value = b.dataset.p;
  showPitch(); readForm(); schedulePreview();
});
$('spPad').oninput = () => { $('spPadVal').textContent = `${$('spPad').value}%`; readForm(); schedulePreview(); };
$('spCrop').oninput = () => { $('spCropVal').textContent = `${$('spCrop').value}%`; readForm(); schedulePreview(); };
for (const id of ['spDirs', 'spFacing', 'spFrames', 'spInPlace', 'spShade', 'spPixel', 'spPalette', 'spOutline', 'spShadow', 'spAO',
  'spLayout', 'spNormals', 'spCollision', 'spPrevImg', 'spBg', 'spBgColor', 'spSpin', 'spSpinSecs'])
  $(id).addEventListener('change', () => {
    readForm();
    $('spPixelRow').style.display = o.pixel ? '' : 'none';
    syncRows(); summary(); schedulePreview();
  });
$('spSizes').addEventListener('change', () => { readForm(); summary(); schedulePreview(); });
$('spPack').addEventListener('change', () => {
  const ticked = [...document.querySelectorAll('#spPack input:checked')].map(c => c.value);
  o.pack = ticked.length > 1 ? ticked : [];
  // unticking down to one view that isn't the one being edited: switch to it
  if (ticked.length === 1 && ticked[0] !== o.view) { readForm(); o.view = ticked[0]; buildForm(); schedulePreview(); }
  savePrefs(); syncPackBoxes(); summary();
});
$('spName').addEventListener('input', () => { nameEdited = true; syncGodotPath(); });
$('spName').addEventListener('change', () => { $('spName').value = slug($('spName').value || defaultName()); syncGodotPath(); });
$('spGodotPath').addEventListener('input', () => { godotEdited = true; });

// models & sheets list (delegated: the list is rebuilt often)
const modelOf = el => models[+el.closest('.spModel')?.dataset.mi];
$('spAnims').addEventListener('change', e => {
  const t = e.target, m = modelOf(t);
  if (t.id === 'spScale') { o.scaleMode = t.value; savePrefs(); schedulePreview(); return; }
  if (!m) return;
  if (t.classList.contains('spMSize')) { m.scale = Math.max(0.05, +t.value || 1); t.value = m.scale; schedulePreview(); return; }
  const it = m.items.find(i => i.key === t.dataset.key);
  if (!it) return;
  if (t.type === 'checkbox') it.on = t.checked;
  else { it.name = slug(t.value) || it.name; t.value = it.name; }
  buildModelList(); summary(); schedulePreview();
});
$('spAnims').addEventListener('click', e => {
  const t = e.target;
  if (t.id === 'spAddModels') { openPicker(); return; }
  const m = modelOf(t);
  if (!m) return;
  if (t.closest('.spAddAnim')) { openAnimPicker(m); return; }
  if (t.closest('.spSplit button')) {
    m.split = t.closest('button').dataset.split;
    o.split = m.split; savePrefs();
    buildItems(m); buildModelList(); summary(); schedulePreview();
  } else if (t.closest('.spMDel')) {
    models.splice(models.indexOf(m), 1);
    disposeModel(m);
    if (!nameEdited) { $('spName').value = defaultName(); syncGodotPath(); }
    buildModelList(); summary(); schedulePreview();
  }
});

// colour variants
$('spAddVariant').onclick = () => {
  const p = VARIANT_PRESETS[o.variants.length % VARIANT_PRESETS.length];
  const taken = new Set(o.variants.map(v => v.name));
  let n = p.name, k = 2;
  while (taken.has(n)) n = `${p.name}_${k++}`;
  o.variants.push({ ...p, name: n, only: false, target: '#d4a017', range: 40 });
  savePrefs(); renderVariants(); summary();
};
$('spVariants').addEventListener('input', e => {
  const row = e.target.closest('.spVar');
  if (!row) return;
  const v = o.variants[+row.dataset.i], t = e.target;
  if (t.classList.contains('vName')) return;  // names apply on change
  if (t.classList.contains('vHue')) v.hue = +t.value;
  if (t.classList.contains('vSat')) v.sat = +t.value;
  if (t.classList.contains('vLight')) v.light = +t.value;
  if (t.classList.contains('vOnly')) v.only = t.checked;
  if (t.classList.contains('vTarget')) v.target = t.value;
  if (t.classList.contains('vRange')) v.range = Math.max(5, Math.min(180, +t.value || 40));
  const out = t.nextElementSibling;
  if (out?.tagName === 'OUTPUT') out.textContent = t.classList.contains('vHue') ? `${t.value}°` : t.classList.contains('vSat') ? `${t.value}%` : `${+t.value > 0 ? '+' : ''}${t.value}`;
  savePrefs(); renderVariantStrip();
});
$('spVariants').addEventListener('change', e => {
  const row = e.target.closest('.spVar');
  if (!row) return;
  if (e.target.classList.contains('vName')) {
    o.variants[+row.dataset.i].name = slug(e.target.value) || `variant_${+row.dataset.i + 1}`;
    e.target.value = o.variants[+row.dataset.i].name;
    savePrefs(); renderVariantStrip();
  }
});
$('spVariants').addEventListener('click', e => {
  const row = e.target.closest('.spVar');
  if (!row || !e.target.closest('.vDel')) return;
  o.variants.splice(+row.dataset.i, 1);
  savePrefs(); renderVariants(); summary();
});

// library picker
$('spPickGrid').addEventListener('click', e => {
  const b = e.target.closest('.spPick');
  if (!b) return;
  b.classList.toggle('sel');
  const n = $('spPickGrid').querySelectorAll('.spPick.sel').length;
  $('spPickAdd').disabled = !n;
  $('spPickAdd').textContent = n ? `Add ${n} model${n > 1 ? 's' : ''}` : 'Add';
});
$('spPickCancel').onclick = () => { $('spPicker').hidden = true; };
$('spPickAdd').onclick = () => {
  const ids = [...$('spPickGrid').querySelectorAll('.spPick.sel')].map(b => b.dataset.id);
  $('spPicker').hidden = true;
  addModels(ids);
};

// animation picker
$('spAnimList').addEventListener('change', syncAnimAdd);
$('spAnimCancel').onclick = () => { $('spAnimPicker').hidden = true; };
$('spAnimAdd').onclick = () => {
  const picks = [...$('spAnimList').querySelectorAll('input:checked')].map(c => animChoices[+c.dataset.i]).filter(Boolean);
  $('spAnimPicker').hidden = true;
  if (animTarget && picks.length) addAnimations(animTarget, picks);
};
$('spAnimFile').onchange = () => {
  const files = [...$('spAnimFile').files];
  $('spAnimFile').value = '';
  $('spAnimPicker').hidden = true;
  if (animTarget && files.length) addAnimations(animTarget, files.map(f => ({ kind: 'file', blob: f, label: f.name })));
};

$('spGo').onclick = () => {
  if (models.some(m => m.animBusy)) { toast('Wait for the animations to finish loading.', 'info'); return; }
  // the browser edition can also open the sheets in Sprite Puppeteer: its tab must open inside this click
  const sink = globalThis.MESHFORGE_SPRITE_SINK?.wanted() ? globalThis.MESHFORGE_SPRITE_SINK.begin() : null;
  readForm(); renderAll(sink).finally(() => sink?.settle());
};
$('spCancel').onclick = closeSpriteDialog;
$('spClose').onclick = closeSpriteDialog;
$('spriteDlg').addEventListener('click', e => { if (e.target.id === 'spriteDlg') closeSpriteDialog(); });
$('spriteDlg').addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); closeSpriteDialog(); } });

export { closeSpriteDialog, openSpriteDialog };
