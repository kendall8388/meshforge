// Animation editor: trim/retime, pose mode, keyframes, morphs, attachments, clip library, export.
import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { S } from './state.js';
import { cfg } from './generate.js';
import { openModal, closeModal } from './actions.js';
import { $, errText, esc, toast, money } from './util.js';
import { animScrubEl, animTimeEl, camera, canvas, loader, scene, tc } from './viewer.js';
import { playClip } from './anim.js';
import { downloadName, jobsById, refreshJobs, buildJobBar } from './library.js';
import { clipLabel, fitClip, loadAnimationSource, usableClips } from './anim-import.js';

// ---------- animation editor ----------
let skelHelper = null, selBone = null, boneBase = null, editKeys = [], customCount = 0;

function refreshAnimSel(selected) {
  $('animSel').innerHTML = S.animClips
    .map((c, i) => `<option value="${i}" ${i === selected ? 'selected' : ''}>${esc(c.name || 'clip ' + (i + 1))}</option>`)
    .join('');
}

function getBones() {
  const bones = [];
  if (S.currentModel) S.currentModel.traverse(o => { if (o.isBone) bones.push(o); });
  return bones;
}

let jointProxies = [];
function resetEditor() {
  $('editPanel').hidden = true;
  S.poseMode = false;
  $('epPose').checked = false;
  $('epSkel').checked = false;
  tc.detach(); tc.enabled = false;
  if (skelHelper) { scene.remove(skelHelper); skelHelper = null; }
  jointProxies.forEach(s => s.parent?.remove(s));
  jointProxies = [];
  selBone = null; boneBase = null; editKeys = []; customCount = 0;
  attachments = [];
  $('epKeys').innerHTML = '';
  $('epTimeline').innerHTML = '';
}

function selectBone(bone) {
  selBone = bone || null;
  boneBase = bone ? bone.quaternion.clone() : null;
  for (const id of ['epRX', 'epRY', 'epRZ']) $(id).value = 0;
  if (bone) {
    tc.enabled = true;
    tc.attach(bone);
    tc.setMode('rotate');
    syncGizmoButtons();
    const bones = getBones();
    $('epBone').value = String(bones.indexOf(bone));
  } else { tc.detach(); tc.enabled = false; }
}

$('editBtn').onclick = () => {
  const p = $('editPanel');
  p.hidden = !p.hidden;
  if (!p.hidden) {
    $('statsPanel').hidden = true;
    $('rigPanel').hidden = true; $('aiPanel').hidden = true;
    const dur = S.activeAction ? S.activeAction.getClip().duration : 1;
    $('epOut').value = dur.toFixed(1);
    refreshLib();
    renderMorphs();
    renderItems();
    const bones = getBones();
    const depth = b => { let d = 0, n = b; while (n.parent && n.parent.isBone) { d++; n = n.parent; } return d; };
    $('epBone').innerHTML = '<option value="">— select bone —</option>' + bones
      .map((b, i) => `<option value="${i}">${' '.repeat(depth(b) * 2)}${esc(b.name)}</option>`).join('');
  } else {
    resetEditorVisibility();
  }
};
function resetEditorVisibility() {
  if (S.statsOn && S.currentModel) $('statsPanel').hidden = false;
}
$('epClose').onclick = () => { $('editPanel').hidden = true; S.poseMode = false; $('epPose').checked = false; resetEditorVisibility(); };

// -- clip surgery --
$('epTrim').onclick = () => {
  if (!S.activeAction) return toast('No clip playing');
  const src = S.activeAction.getClip();
  const fps = 30;
  const inT = parseFloat($('epIn').value) || 0;
  const outT = Math.min(parseFloat($('epOut').value) || src.duration, src.duration);
  if (outT - inT < 0.05) return toast('Trim range is empty');
  const sub = THREE.AnimationUtils.subclip(src, `${src.name} [${inT}-${outT}s]`,
    Math.round(inT * fps), Math.round(outT * fps), fps);
  S.animClips.push(sub);
  refreshAnimSel(S.animClips.length - 1);
  playClip(S.animClips.length - 1);
};
$('epSpeedBake').onclick = () => {
  if (!S.activeAction) return toast('No clip playing');
  const src = S.activeAction.getClip();
  const sp = parseFloat($('epSpeed').value) || 1;
  const c = src.clone();
  c.tracks.forEach(tr => { tr.times = tr.times.map(t => t / sp); });
  c.duration = src.duration / sp;
  c.name = `${src.name} ${sp}×`;
  S.animClips.push(c);
  refreshAnimSel(S.animClips.length - 1);
  playClip(S.animClips.length - 1);
};

// -- pose editing --
$('epSkel').onchange = e => {
  if (e.target.checked && S.currentModel) {
    skelHelper = new THREE.SkeletonHelper(S.currentModel);
    skelHelper.material.depthTest = false;
    scene.add(skelHelper);
    // clickable joint proxies, parented to each bone
    const r = 0.02 / (S.currentModel.scale.x || 1);
    const geo = new THREE.SphereGeometry(r, 8, 6);
    const mat = new THREE.MeshBasicMaterial({ color: 0xfbbf24, depthTest: false, transparent: true, opacity: 0.85 });
    for (const b of getBones()) {
      const s = new THREE.Mesh(geo, mat);
      s.userData.bone = b;
      b.add(s);
      jointProxies.push(s);
    }
  } else {
    if (skelHelper) { scene.remove(skelHelper); skelHelper = null; }
    jointProxies.forEach(s => s.parent?.remove(s));
    jointProxies = [];
  }
};

// click a joint in the viewport to select its bone
const _ray = new THREE.Raycaster();
canvas.addEventListener('pointerdown', e => {
  if (!jointProxies.length || tc.dragging || $('editPanel').hidden) return;
  const rect = canvas.getBoundingClientRect();
  const p = new THREE.Vector2(
    ((e.clientX - rect.left) / rect.width) * 2 - 1,
    -((e.clientY - rect.top) / rect.height) * 2 + 1);
  _ray.setFromCamera(p, camera);
  const hit = _ray.intersectObjects(jointProxies, false)[0];
  if (hit) selectBone(hit.object.userData.bone);
});

tc.addEventListener('objectChange', () => {
  // freeze playback only when editing bones — item offsets don't fight the mixer
  if (!S.poseMode && tc.object && tc.object.isBone) { S.poseMode = true; $('epPose').checked = true; }
});
tc.addEventListener('mouseUp', () => {
  if (selBone) {
    boneBase = selBone.quaternion.clone();
    for (const id of ['epRX', 'epRY', 'epRZ']) $(id).value = 0;
  }
});

$('epPose').onchange = e => {
  S.poseMode = e.target.checked;
  if (S.poseMode && S.mixer) { S.animPaused = true; $('animPlay').textContent = '▶'; }
};
$('epBone').onchange = e => {
  const bones = getBones();
  selectBone(bones[parseInt(e.target.value)] || null);
};
const _poseEuler = () => new THREE.Euler(
  parseFloat($('epRX').value) * Math.PI / 180,
  parseFloat($('epRY').value) * Math.PI / 180,
  parseFloat($('epRZ').value) * Math.PI / 180);
for (const id of ['epRX', 'epRY', 'epRZ']) $(id).oninput = () => {
  if (!selBone || !boneBase) return;
  if (!S.poseMode) { S.poseMode = true; $('epPose').checked = true; }
  selBone.quaternion.copy(boneBase)
    .multiply(new THREE.Quaternion().setFromEuler(_poseEuler()));
};
$('epBoneReset').onclick = () => {
  if (!selBone || !boneBase) return;
  selBone.quaternion.copy(boneBase);
  for (const id of ['epRX', 'epRY', 'epRZ']) $(id).value = 0;
};

// -- keyframes -> new clip --
function renderKeys() {
  $('epKeys').innerHTML = editKeys.map((k, i) =>
    `<div class="kf"><span>t = ${k.time.toFixed(2)}s · ${k.pose.length} bones</span>
     <button data-i="${i}" title="Delete">✕</button></div>`).join('');
  $('epKeys').querySelectorAll('button').forEach(b => b.onclick = () => {
    editKeys.splice(parseInt(b.dataset.i), 1); renderKeys();
  });
  renderTimeline();
}

function renderTimeline() {
  const tl = $('epTimeline');
  const maxT = Math.max(0.001, ...editKeys.map(k => k.time),
    S.activeAction ? S.activeAction.getClip().duration : 0);
  tl.innerHTML = editKeys.map((k, i) =>
    `<div class="epDot" data-i="${i}" title="t=${k.time.toFixed(2)}s — click to load this pose"
      style="left:${(k.time / maxT) * 100}%"></div>`).join('');
  tl.querySelectorAll('.epDot').forEach(d => d.onclick = () => {
    const k = editKeys[parseInt(d.dataset.i)];
    S.poseMode = true; $('epPose').checked = true;
    const byName = new Map(getBones().map(b => [b.name, b]));
    for (const p of k.pose) {
      const b = byName.get(p.n);
      if (b) { b.quaternion.fromArray(p.q); b.position.fromArray(p.p); }
    }
    if (k.morphs) {
      const entries = morphEntries();
      for (const km of k.morphs) {
        const e = entries.find(x => x.meshName === km.mesh && x.target === km.target);
        if (e) e.mesh.morphTargetInfluences[e.idx] = km.v;
      }
      renderMorphs();
    }
    $('epKTime').value = k.time;
  });
}

// splice the current pose into an existing clip as a keyframe at time t
function withPoseKey(clip, t) {
  const trackMap = new Map(clip.tracks.map(tr => [tr.name, tr]));
  const tracks = [];
  const eps = 1 / 120;
  const mk = (name, Type, size, vals) => {
    const old = trackMap.get(name);
    const nt = [], nv = [];
    if (old) for (let i = 0; i < old.times.length; i++) {
      if (Math.abs(old.times[i] - t) > eps) {
        nt.push(old.times[i]);
        for (let c = 0; c < size; c++) nv.push(old.values[i * size + c]);
      }
    }
    let idx = nt.findIndex(tt => tt > t);
    if (idx < 0) idx = nt.length;
    nt.splice(idx, 0, t);
    nv.splice(idx * size, 0, ...vals);
    trackMap.delete(name);
    return new Type(name, nt, nv);
  };
  for (const b of getBones()) {
    tracks.push(mk(b.name + '.quaternion', THREE.QuaternionKeyframeTrack, 4, b.quaternion.toArray()));
    tracks.push(mk(b.name + '.position', THREE.VectorKeyframeTrack, 3, b.position.toArray()));
  }
  for (const e of morphEntries()) {
    tracks.push(mk(`${e.meshName}.morphTargetInfluences[${e.target}]`,
      THREE.NumberKeyframeTrack, 1, [e.mesh.morphTargetInfluences[e.idx]]));
  }
  tracks.push(...trackMap.values());  // untouched tracks (scale…)
  return new THREE.AnimationClip(clip.name, -1, tracks);
}
$('epKeyInto').onclick = () => {
  if (!S.activeAction) return toast('No clip playing');
  const old = S.activeAction.getClip();
  const t = parseFloat(animScrubEl.value) || 0;
  const idx = S.animClips.indexOf(old);
  const next = withPoseKey(old, t);
  S.mixer.stopAllAction();
  S.mixer.uncacheClip(old);
  S.animClips[idx] = next;
  S.poseMode = false; $('epPose').checked = false;
  refreshAnimSel(idx);
  playClip(idx);
};

// -- face / morph targets (mouth, eyes, expressions) --
let morphMeshes = [];
function collectMorphs() {
  morphMeshes = [];
  if (!S.currentModel) return;
  S.currentModel.traverse(o => {
    if (o.isMesh && o.morphTargetInfluences && o.morphTargetInfluences.length) morphMeshes.push(o);
  });
}
function morphEntries() {
  // [{mesh, meshName, target, idx}] for every named target on every mesh
  const out = [];
  for (const m of morphMeshes) {
    if (!m.name) continue;
    const dict = m.morphTargetDictionary || {};
    for (const [n, i] of Object.entries(dict)) out.push({ mesh: m, meshName: m.name, target: n, idx: i });
  }
  return out;
}
function renderMorphs() {
  const wrap = $('epMorphs');
  const targets = new Map();  // display name -> entries
  for (const e of morphEntries()) {
    if (!targets.has(e.target)) targets.set(e.target, []);
    targets.get(e.target).push(e);
  }
  if (!targets.size) {
    wrap.innerHTML = '<div class="epHint2">No morph targets on this model. Generated models don\'t ship blendshapes — sculpt some in Blender (shape keys) and re-import, and mouth/eye/expression sliders appear here, keyframable like bones.</div>';
    return;
  }
  const names = [...targets.keys()];
  wrap.innerHTML = names.map((n, i) => `
    <div class="lrow"><span title="${esc(n)}">${esc(n)}</span>
    <input type="range" class="morphSl" data-i="${i}" min="0" max="1" step="0.01"
      value="${targets.get(n)[0].mesh.morphTargetInfluences[targets.get(n)[0].idx].toFixed(2)}"></div>`).join('');
  wrap.querySelectorAll('.morphSl').forEach(sl => sl.oninput = () => {
    for (const e of targets.get(names[+sl.dataset.i])) e.mesh.morphTargetInfluences[e.idx] = parseFloat(sl.value);
  });
}

// -- items / attachments (props socketed to bones) --
let attachments = [];
function renderItems() {
  $('epItems').innerHTML = attachments.length ? attachments.map((a, i) =>
    `<div class="libRow"><span class="ln" title="${esc(a.label)}">${esc(a.label)} → ${esc(a.bone.name)}</span>
     <button class="ap" data-i="${i}">Gizmo</button>
     <button class="del" data-i="${i}" title="Detach">✕</button></div>`).join('')
    : '<div class="epHint2">Nothing attached. Click a hand joint, then attach a GLB — it rides that bone through every clip and is included in exports.</div>';
  $('epItems').querySelectorAll('.ap').forEach(b => b.onclick = () => selectItem(parseInt(b.dataset.i)));
  $('epItems').querySelectorAll('.del').forEach(b => b.onclick = () => {
    const i = parseInt(b.dataset.i), a = attachments[i];
    if (tc.object === a.node) tc.detach();
    a.bone.remove(a.node);
    attachments.splice(i, 1);
    renderItems();
  });
}
function selectItem(i) {
  const a = attachments[i];
  if (!a) return;
  tc.enabled = true;
  tc.attach(a.node);
  tc.setMode('translate');
  syncGizmoButtons();
}
$('epAttach').onclick = () => {
  if (!selBone) return toast('Select a bone first — turn on Skeleton and click a joint (e.g. a hand)');
  $('itemGlbInput').click();
};
$('itemGlbInput').onchange = async () => {
  const f = $('itemGlbInput').files[0];
  $('itemGlbInput').value = '';
  if (!f || !selBone) return;
  const buf = await f.arrayBuffer();
  loader.parse(buf, '', gltf => {
    const item = gltf.scene;
    item.name = 'attach_' + f.name.replace(/\.glb$/i, '').replace(/[^A-Za-z0-9_-]/g, '_');
    const size = new THREE.Box3().setFromObject(item).getSize(new THREE.Vector3()).length() || 1;
    item.scale.setScalar(((S.modelHeightUnits || 1.5) * 0.3) / size);
    item.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    selBone.add(item);
    attachments.push({ node: item, bone: selBone, label: f.name });
    renderItems();
    selectItem(attachments.length - 1);
  }, err => toast('Could not read GLB: ' + (err && err.message || err)));
};

// gizmo mode buttons (apply to whatever the gizmo is holding)
function syncGizmoButtons() {
  $('gzMove').classList.toggle('on', tc.mode === 'translate');
  $('gzRot').classList.toggle('on', tc.mode === 'rotate');
  $('gzScale').classList.toggle('on', tc.mode === 'scale');
}
$('gzMove').onclick = () => { tc.setMode('translate'); syncGizmoButtons(); };
$('gzRot').onclick = () => { tc.setMode('rotate'); syncGizmoButtons(); };
$('gzScale').onclick = () => { tc.setMode('scale'); syncGizmoButtons(); };

// -- clip management --
$('epRename').onclick = () => {
  if (!S.activeAction) return;
  const c = S.activeAction.getClip();
  const n = prompt('Clip name:', c.name);
  if (n) { c.name = n; refreshAnimSel(S.animClips.indexOf(c)); }
};
$('epDupe').onclick = () => {
  if (!S.activeAction) return;
  const c = S.activeAction.getClip().clone();
  c.name += ' copy';
  S.animClips.push(c);
  refreshAnimSel(S.animClips.length - 1);
  playClip(S.animClips.length - 1);
};
$('epDelete').onclick = () => {
  if (!S.activeAction) return;
  const c = S.activeAction.getClip();
  const i = S.animClips.indexOf(c);
  if (i < 0) return;
  S.mixer.stopAllAction();
  S.mixer.uncacheClip(c);
  S.animClips.splice(i, 1);
  S.activeAction = null;
  if (S.animClips.length) { refreshAnimSel(0); playClip(0); }
  else { refreshAnimSel(-1); animTimeEl.textContent = ''; }
};

// -- clip library (server-side, shared across all rigged models) --
function serializeClip(clip) {
  return {
    name: clip.name,
    duration: clip.duration,
    bones: new Set(clip.tracks.map(t => t.name.split('.')[0])).size,
    tracks: clip.tracks.map(tr => ({
      name: tr.name,
      type: tr instanceof THREE.QuaternionKeyframeTrack ? 'quaternion'
          : tr instanceof THREE.NumberKeyframeTrack ? 'number' : 'vector',
      times: Array.from(tr.times),
      values: Array.from(tr.values),
    })),
  };
}
function deserializeClip(data) {
  const C = {
    quaternion: THREE.QuaternionKeyframeTrack,
    number: THREE.NumberKeyframeTrack,
    vector: THREE.VectorKeyframeTrack,
  };
  const tracks = data.tracks.map(t => new (C[t.type] || THREE.VectorKeyframeTrack)(t.name, t.times, t.values));
  return new THREE.AnimationClip(data.name, data.duration ?? -1, tracks);
}
function addClipToModel(clip) {
  if (!S.currentModel) return;
  const boneNames = new Set(getBones().map(b => b.name));
  const trackBones = new Set(clip.tracks.map(t => t.name.split('.')[0]));
  const matched = [...trackBones].filter(n => boneNames.has(n)).length;
  if (trackBones.size && matched / trackBones.size < 0.5 &&
      !confirm(`Only ${matched}/${trackBones.size} bones match this model's skeleton — apply anyway?`)) return;
  S.animClips.push(clip);
  if (!S.mixer) S.mixer = new THREE.AnimationMixer(S.currentModel);
  document.getElementById('animBar').hidden = false;
  refreshAnimSel(S.animClips.length - 1);
  playClip(S.animClips.length - 1);
}
async function refreshLib() {
  const list = await (await fetch('/api/clips')).json();
  $('epLib').innerHTML = list.length ? list.map(c =>
    `<div class="libRow"><span class="ln" title="${esc(c.name)}">${esc(c.name)}</span>
     <span style="color:var(--muted)">${(c.duration || 0).toFixed(1)}s</span>
     <button class="ap" data-id="${c.id}">Apply</button>
     <button class="del" data-id="${c.id}" title="Delete from library">✕</button></div>`).join('')
    : '<div class="epHint2">Nothing saved yet — play a clip and hit Save.</div>';
  $('epLib').querySelectorAll('.ap').forEach(b => b.onclick = async () => {
    const data = await (await fetch('/api/clips/' + b.dataset.id)).json();
    addClipToModel(deserializeClip(data));
  });
  $('epLib').querySelectorAll('.del').forEach(b => b.onclick = async () => {
    await fetch('/api/clips/' + b.dataset.id, { method: 'DELETE' });
    refreshLib();
  });
}
$('epSaveLib').onclick = async () => {
  if (!S.activeAction) return toast('No clip playing');
  const res = await fetch('/api/clips', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(serializeClip(S.activeAction.getClip())),
  });
  if (res.ok) refreshLib(); else toast('Save failed: ' + await errText(res));
};


// Keep the original FBX in Downloads even if the model changes or the bones cannot be matched.
export function openMotionModal(job) {
  const target = S.currentModel;
  const rigged = !!getBones().length;
  const price = cfg.models.find(m => m.key === 'hunyuan-motion').price.base;
  openModal('Hunyuan Motion', 'Describe one human movement. MeshForge saves the FBX in Downloads and fits the clip to the open rig.',
    `<textarea id="motionPrompt" maxlength="800" aria-label="Motion description" placeholder="Take two steps forward, wave with the right hand, then stop."></textarea>
     <label class="mrow">Seconds <input id="motionDuration" type="number" min="0.5" max="12" step="0.5" value="5" required></label>`,
    async () => {
      const prompt = $('motionPrompt').value.trim(), duration = Number($('motionDuration').value);
      if (!prompt) return toast('Describe a movement first');
      if (!$('motionDuration').reportValidity()) return;
      if (S.currentModel !== target) return toast('Reopen Motion on the current model');
      closeModal();
      toast('Generating motion… Keep this tab open.', 'info');
      try {
        const res = await fetch('/api/jobs/' + job.id + '/motion', { method: 'POST',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, duration }) });
        if (!res.ok) return toast(await errText(res));
        const { file } = await res.json();
        await refreshJobs();
        if (S.currentModel !== target || !jobsById[job.id]) return toast('Motion saved with the original model in Downloads.', 'info');
        buildJobBar(jobsById[job.id]);
        const source = await loadAnimationSource('/api/jobs/' + job.id + '/file/' + file, file);
        if (S.currentModel !== target) return toast('Motion saved in Downloads.', 'info');
        const clip = usableClips(source.clips)[0];
        if (!clip) throw new Error('No animation tracks in the FBX');
        const fitted = fitClip(target, source, clip, S.animClips).clip;
        fitted.name = 'Motion · ' + prompt.slice(0, 42);
        addClipToModel(fitted);
        toast('Motion added. The original FBX is in Downloads.', 'ok');
      } catch (e) { toast('Motion could not be applied. ' + e.message + ' Check Downloads before retrying.'); }
    });
  $('modalCost').textContent = cfg.mock ? 'Add a fal key to generate motion.' :
    !rigged ? 'Rig the model first.' : 'Estimated cost · ' + money(price) + ' per clip';
  $('modalGo').textContent = 'Generate motion';
  $('modalGo').disabled = cfg.mock || !rigged;
  $('motionPrompt').focus();
}

// -- import clips from any GLB (Mixamo-via-Blender, downloaded clip files, …) --
$('epImportClips').onclick = () => $('clipGlbInput').click();
// GLB / glTF / FBX: clips for another skeleton are retargeted to this rig; if the skeletons
// can't be matched, the clip is applied by bone name as before
$('clipGlbInput').onchange = async () => {
  const f = $('clipGlbInput').files[0];
  $('clipGlbInput').value = '';
  if (!f || !S.currentModel) return;
  const model = S.currentModel;
  let src;
  try { src = await loadAnimationSource(f); } catch (err) { return toast(`Could not read ${f.name}: ${err.message || err}`); }
  const clips = usableClips(src.clips);
  if (!clips.length) return toast(`No animations in ${f.name}`);
  if (S.currentModel !== model) return;
  let retargeted = 0;
  for (const c of clips) {
    let clip = c;
    try {
      const fit = fitClip(model, src, c, S.animClips);
      clip = fit.clip;
      if (fit.mode !== 'exact') retargeted++;
    } catch { /* fall back to matching bone names */ }
    clip.name = clipLabel(c.name, f.name);
    addClipToModel(clip);
  }
  if (retargeted) toast(`Retargeted ${retargeted} animation${retargeted > 1 ? 's' : ''} to this rig`, 'info');
};
$('epCapture').onclick = () => {
  const bones = getBones();
  if (!bones.length) return toast('This model has no skeleton');
  const t = Math.max(0, parseFloat($('epKTime').value) || 0);
  editKeys = editKeys.filter(k => Math.abs(k.time - t) > 1e-4);
  editKeys.push({
    time: t,
    pose: bones.map(b => ({ n: b.name, q: b.quaternion.toArray(), p: b.position.toArray() })),
    morphs: morphEntries().map(e => ({ mesh: e.meshName, target: e.target, v: e.mesh.morphTargetInfluences[e.idx] })),
  });
  editKeys.sort((a, b) => a.time - b.time);
  $('epKTime').value = (t + 0.5).toFixed(1);
  renderKeys();
};
$('epBuild').onclick = () => {
  if (editKeys.length < 2) return toast('Capture at least two keyframes first');
  const times = editKeys.map(k => k.time);
  const tracks = [];
  editKeys[0].pose.forEach((p0, bi) => {
    const q = [], pos = [];
    for (const k of editKeys) { q.push(...k.pose[bi].q); pos.push(...k.pose[bi].p); }
    tracks.push(new THREE.QuaternionKeyframeTrack(p0.n + '.quaternion', times, q));
    tracks.push(new THREE.VectorKeyframeTrack(p0.n + '.position', times, pos));
  });
  (editKeys[0].morphs || []).forEach((m0, mi) => {
    const vals = editKeys.map(k => (k.morphs && k.morphs[mi]) ? k.morphs[mi].v : 0);
    tracks.push(new THREE.NumberKeyframeTrack(
      `${m0.mesh}.morphTargetInfluences[${m0.target}]`, times, vals));
  });
  const clip = new THREE.AnimationClip(`Custom ${++customCount}`, -1, tracks);
  S.animClips.push(clip);
  if (!S.mixer) S.mixer = new THREE.AnimationMixer(S.currentModel);
  document.getElementById('animBar').hidden = false;
  S.poseMode = false; $('epPose').checked = false;
  refreshAnimSel(S.animClips.length - 1);
  playClip(S.animClips.length - 1);
};

// -- export --
$('epExport').onclick = () => {
  if (!S.currentModel) return;
  const prev = {
    pos: S.currentModel.position.clone(),
    scale: S.currentModel.scale.clone(),
    rotY: S.currentModel.rotation.y,
  };
  S.currentModel.position.set(0, 0, 0);
  S.currentModel.scale.setScalar(1);
  S.currentModel.rotation.y = 0;
  const proxies = jointProxies.slice();
  proxies.forEach(s => s.parent?.remove(s));  // keep helper spheres out of the file
  const restore = () => {
    S.currentModel.position.copy(prev.pos);
    S.currentModel.scale.copy(prev.scale);
    S.currentModel.rotation.y = prev.rotY;
    proxies.forEach(s => s.userData.bone.add(s));
  };
  new GLTFExporter().parse(S.currentModel, result => {
    restore();
    const blob = new Blob([result], { type: 'model/gltf-binary' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const src = jobsById[S.shownJobId];
    a.download = (src ? downloadName('glb', src) + ' - edited' : 'edited_model')
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') + '.glb';
    a.click();
    URL.revokeObjectURL(a.href);
  }, err => { restore(); toast('Export failed: ' + err); },
  { binary: true, animations: S.animClips });
};

export { collectMorphs, refreshAnimSel, resetEditor };
