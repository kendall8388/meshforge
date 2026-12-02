// The "Rig it yourself" panel: place a skeleton, drag joints, bind with automatic weights, then
// test, paint weights and add prop bones (weapons, shields) — no Blender, no API key.
import * as THREE from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { S } from './state.js';
import { $, esc, toast } from './util.js';
import { applyLighting, camera, canvas, controls, scene } from './viewer.js';
import { refreshAnimSel, resetEditor } from './editor.js';
import { playClip } from './anim.js';
import {
  TEMPLATES, addJoint, addPropBone, bindRig, cancelRig, checkWeights, draftProp, fixWeights, freeArm, restoreArm, gatherGeometry, getDraft, liveFrame, onDraftChange,
  paintWeights, removeJoint, setJoints, smoothSpot, startRig, stretchReport, weightColors, weightSummary,
} from './rig.js';
import { rigInfo } from './pose.js';
import { saveModel } from './persist.js';
import { clipFrom, flexSpec, presetSpec } from './motions.js';
import { countTriangles } from './simplify.js';
import { jobsById } from './library.js';

const panel = () => $('rigPanel');
let helpers = null;      // Group of joint dots + bone lines (on the model, so they follow it)
let jtc = null;          // gizmo for dragging joints
let selJoint = null;
let mode = null;         // null | 'select' (prop region) | 'add' | 'sub' | 'smooth' (weights)
let selection = new Set();  // welded vertex ids picked for a prop
let geoCache = null;     // gatherGeometry of the model being painted
let overlay = null;      // { mesh -> original material } while showing weights / selection

/* ---------- applying a new skeleton to the viewer ---------- */
export function applyNewRig(clips) {
  resetEditor();
  S.mixer = new THREE.AnimationMixer(S.currentModel);
  S.activeAction = null;
  S.animClips = clips;
  $('animBar').hidden = false;
  if (clips.length) { refreshAnimSel(0); playClip(0); } else { refreshAnimSel(-1); $('animTime').textContent = ''; }
}

/* ---------- joint helpers in the viewer ---------- */
function clearHelpers() {
  if (jtc) { jtc.detach(); }
  if (helpers) { helpers.parent?.remove(helpers); helpers.traverse(o => { o.geometry?.dispose?.(); }); helpers = null; }
  selJoint = null;
}
function drawHelpers() {
  const d = getDraft();
  if (!d) { clearHelpers(); return; }
  const root = S.currentModel;
  if (!helpers) { helpers = new THREE.Group(); helpers.userData.helper = true; helpers.userData.helperParent = root; root.add(helpers); }
  helpers.clear();
  const r = d.H * 0.018 / 1;
  const geo = new THREE.SphereGeometry(r, 10, 8);
  const mats = {
    core: new THREE.MeshBasicMaterial({ color: 0xfbbf24, depthTest: false, transparent: true, opacity: 0.95 }),
    L: new THREE.MeshBasicMaterial({ color: 0x60a5fa, depthTest: false, transparent: true, opacity: 0.95 }),
    R: new THREE.MeshBasicMaterial({ color: 0xf87171, depthTest: false, transparent: true, opacity: 0.95 }),
    prop: new THREE.MeshBasicMaterial({ color: 0xa78bfa, depthTest: false, transparent: true, opacity: 0.95 }),
    sel: new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false }),
  };
  const pts = [];
  for (const j of d.joints) {
    const kind = j.prop ? 'prop' : /R(_end)?$/.test(j.name) ? 'R' : /L(_end)?$/.test(j.name) ? 'L' : 'core';
    const s = new THREE.Mesh(geo, j === selJoint ? mats.sel : mats[kind]);
    s.renderOrder = 999;
    s.position.copy(d.CF.toRoot(j.p));
    if (j.end) s.scale.setScalar(0.6);
    s.userData.joint = j; s.userData.helper = true;
    helpers.add(s);
    const p = d.joints.find(x => x.name === j.parent);
    if (p) pts.push(d.CF.toRoot(p.p), d.CF.toRoot(j.p));
  }
  const lines = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.7 }));
  lines.renderOrder = 998; lines.userData.helper = true;
  helpers.add(lines);
  if (selJoint && jtc) {
    const dot = helpers.children.find(o => o.userData.joint === selJoint);
    if (dot && jtc.object !== dot) jtc.attach(dot);
  }
}
function ensureGizmo() {
  if (jtc) return;
  jtc = new TransformControls(camera, canvas);
  jtc.setMode('translate'); jtc.setSize(0.6);
  jtc.addEventListener('dragging-changed', e => { controls.enabled = !e.value; });
  jtc.addEventListener('objectChange', () => {
    const d = getDraft(), dot = jtc.object;
    if (!d || !dot?.userData.joint) return;
    const c = d.CF.toChar(dot.position.clone());
    setJoints({ [dot.userData.joint.name]: c.toArray() }, { mirror: $('rgMirror').checked });
  });
  scene.add(jtc);
}
function pickJoint(j) {
  selJoint = j;
  ensureGizmo();
  drawHelpers();
  const dot = helpers?.children.find(o => o.userData.joint === j);
  if (dot) jtc.attach(dot); else jtc.detach();
  $('rgJoint').value = j ? j.name : '';
}
function fillJointSelect() {
  const d = getDraft();
  if (!d) return;
  $('rgJoint').innerHTML = '<option value="">— pick a joint —</option>' + d.joints.map(j => `<option value="${esc(j.name)}">${esc(j.name)}${j.end ? ' (tip)' : ''}</option>`).join('');
  if (selJoint) $('rgJoint').value = selJoint.name;
}

/* ---------- overlays: weights or a prop selection drawn on the model ---------- */
function meshesOf(root) { const out = []; root.traverse(o => { if (o.isMesh && !o.userData.helper && !o.userData.bone) out.push(o); }); return out; }
function showOverlay(colorFor) {
  hideOverlay();
  overlay = new Map();
  for (const m of meshesOf(S.currentModel)) {
    const col = colorFor(m);
    if (!col) continue;
    m.geometry.setAttribute('color', new THREE.BufferAttribute(col, 3));
    overlay.set(m, m.material);
    const src = Array.isArray(m.material) ? m.material[0] : m.material;
    m.material = new THREE.MeshBasicMaterial({ vertexColors: true, map: $('rgTint')?.checked ? src.map || null : null });
  }
}
function hideOverlay() {
  if (!overlay) return;
  for (const [m, mat] of overlay) { m.material.dispose(); m.material = mat; m.geometry.deleteAttribute('color'); }
  overlay = null;
}
function selectionColors(m) {
  const part = geoCache?.parts.find(p => p.mesh === m);
  if (!part) return null;
  const col = new Float32Array(part.count * 3);
  for (let i = 0; i < part.count; i++) col.set(selection.has(part.weld[i]) ? [1, 0.45, 0.1] : [0.85, 0.85, 0.85], i * 3);
  return col;
}
function refreshOverlay() {
  if (mode === 'select') showOverlay(selectionColors);
  else if (mode || $('rgWView')?.checked) {
    const bone = $('rgWBone').value;
    showOverlay(m => (m.isSkinnedMesh ? weightColors(m, bone) : null));
  } else hideOverlay();
}

/* ---------- rest pose while editing ---------- */
function holdRest(on) {
  S.poseMode = on;
  if (on) {
    S.currentModel.traverse(o => { if (o.isBone && o.userData.restLocal) { const r = o.userData.restLocal; o.position.copy(r.p); o.quaternion.copy(r.q); o.scale.copy(r.s); } });
    S.animPaused = true; $('animPlay').textContent = '▶';
  }
}

/* ---------- brushing on the model ---------- */
const ray = new THREE.Raycaster();
function hitModel(e) {
  const rect = canvas.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1), camera);
  return ray.intersectObjects(meshesOf(S.currentModel), false)[0] || null;
}
function brushIds(hit) {
  // welded vertices within the brush radius (rest positions) of the hit triangle
  if (!geoCache) geoCache = gatherGeometry(S.currentModel);
  const part = geoCache.parts.find(p => p.mesh === hit.object);
  if (!part) return [];
  const w = part.weld[hit.face.a];
  const H = (getDraft()?.H) || rigInfo(S.currentModel, S.animClips).height;
  const r = +(getDraft() ? $('rgBrushR') : $('rgBrushR2')).value * H;
  const c = new THREE.Vector3(geoCache.welded[w * 3], geoCache.welded[w * 3 + 1], geoCache.welded[w * 3 + 2]);
  const out = [];
  for (let i = 0; i < geoCache.W; i++) {
    const dx = geoCache.welded[i * 3] - c.x, dy = geoCache.welded[i * 3 + 1] - c.y, dz = geoCache.welded[i * 3 + 2] - c.z;
    if (dx * dx + dy * dy + dz * dz <= r * r) out.push(i);
  }
  return { ids: out, center: c, r };
}
let painting = false;
function brushAt(e) {
  const hit = hitModel(e);
  if (!hit) return;
  const b = brushIds(hit);
  if (!b.ids?.length) return;
  if (mode === 'select') {
    for (const i of b.ids) { if (e.altKey) selection.delete(i); else selection.add(i); }
    refreshOverlay();
    $('rgSelCount').textContent = `${selection.size} vertices selected`;
    return;
  }
  const { CF } = liveFrame(S.currentModel);
  const center = CF.toChar(b.center.clone()).toArray();
  const k = +$('rgBrushK').value * 0.25;
  paintWeights({ bone: $('rgWBone').value, center, radius: b.r, amount: mode === 'sub' ? -k : k, mode: mode === 'smooth' ? 'smooth' : 'add' });
  refreshOverlay();
}
canvas.addEventListener('pointerdown', e => {
  if (panel().hidden || !S.currentModel || e.button !== 0) return;
  if (jtc?.dragging || jtc?.axis) return;
  // joints: click a dot
  if (getDraft() && helpers && !mode) {
    const rect = canvas.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1), camera);
    const hit = ray.intersectObjects(helpers.children.filter(o => o.userData.joint), false)[0];
    if (hit) { pickJoint(hit.object.userData.joint); return; }
  }
  if (mode && e.shiftKey === false && hitModel(e)) {
    painting = true; controls.enabled = false;
    brushAt(e);
  }
});
canvas.addEventListener('pointermove', e => { if (painting && mode !== 'pieceClick') brushAt(e); });
window.addEventListener('pointerup', () => { if (painting) { painting = false; controls.enabled = true; } });

/* ---------- the panel ---------- */
function show(section) {
  for (const id of ['rgStart', 'rgJointsSec', 'rgSkinSec']) $(id).hidden = id !== section;
  if (section === 'rgStart') polyHint();
  updateSteps();
}
// the step bar: Reduce → Skeleton → Joints → Bind → Check → Animate → Sprites
let checkClean = false;
function updateSteps() {
  if (!S.currentModel) return;
  const rigged = isRigged(), drafting = !!getDraft(), heavy = countTriangles() > HEAVY;
  const anims = (S.animClips || []).some(c => !c.userData?.temporary);
  const state = {
    reduce: heavy ? (rigged || drafting ? 'skip' : 'now') : 'done',
    skeleton: rigged || drafting ? 'done' : heavy ? '' : 'now',
    joints: rigged ? 'done' : drafting ? 'now' : '',
    bind: rigged ? 'done' : '',
    check: rigged ? (checkClean ? 'done' : 'now') : '',
    animate: anims ? 'done' : rigged && checkClean ? 'now' : '',
    sprites: anims ? 'now' : '',
  };
  for (const li of $('rgSteps').querySelectorAll('li')) { li.className = state[li.dataset.step] || ''; }
}
$('rgSteps').onclick = async e => {
  const li = e.target.closest('li'); if (!li) return;
  const go = id => $(id)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  switch (li.dataset.step) {
    case 'reduce': { const j = jobsById[S.shownJobId]; if (j) (await import('./actions.js')).openRemeshModal(j); break; }
    case 'skeleton': if (!isRigged() && !getDraft()) show('rgStart'); go('rgPlace'); break;
    case 'joints': go(getDraft() ? 'rgMarkers' : 'rgPlace'); break;
    case 'bind': go(getDraft() ? 'rgBind' : 'rgPlace'); break;
    case 'check': go('rgCheck'); break;
    case 'animate': go('rgMotion'); break;
    case 'sprites': (await import('./sprites.js')).openSpriteDialog(); break;
  }
};
// a heavy mesh: offer the free reducer before rigging (binding, painting and saving all scale with it)
const HEAVY = 150000;
function polyHint() {
  const n = countTriangles();
  const heavy = n > HEAVY;
  $('rgPolyHint').hidden = !heavy; $('rgPolyGo').hidden = !heavy;
  if (heavy) $('rgPolyHint').textContent = `This model has ${n.toLocaleString('en-US')} triangles. Reducing it to about 40,000 first (free, keeps the texture) makes binding several times faster and the weights cleaner; it looks the same once rendered. Saved as a copy.`;
}
$('rgPolyGo').onclick = async () => {
  const j = jobsById[S.shownJobId];
  if (!j) return toast('Open a model from the library first');
  const b = $('rgPolyGo');
  b.disabled = true; b.textContent = 'Reducing…';
  try {
    const { previewReduce } = await import('./actions.js');
    await previewReduce(j, { triangles: 40000 });
  } catch (e) { toast('Reduce failed: ' + e.message); }
  finally { b.disabled = false; b.textContent = 'Reduce to 40k triangles first (free)'; polyHint(); }
};
function isRigged() { let r = false; S.currentModel?.traverse(o => { if (o.isSkinnedMesh) r = true; }); return r; }
export function openRigPanel() {
  if (!S.currentModel) return toast('Open a model first');
  $('editPanel').hidden = true; $('statsPanel').hidden = true;
  panel().hidden = false;
  $('rgTemplate').innerHTML = Object.entries(TEMPLATES).map(([k, t]) => `<option value="${k}">${esc(t.label)}</option>`).join('');
  if (getDraft()) { show('rgJointsSec'); fillJointSelect(); drawHelpers(); syncFree(); }
  else if (isRigged()) enterSkin();
  else show('rgStart');
}
function closePanel() {
  setMode(null);
  holdRest(false);
  clearHelpers();
  hideOverlay();
  panel().hidden = true;
  if (S.statsOn && S.currentModel) $('statsPanel').hidden = false;
}
function enterSkin() {
  show('rgSkinSec');
  const I = rigInfo(S.currentModel, S.animClips);
  $('rgMvTailRow').hidden = !I.bones.some(b => /tail/i.test(b.name));
  runCheck();
  $('rgWBone').innerHTML = I.bones.map(b => `<option>${esc(b.name)}</option>`).join('');
  const hand = I.d.byRole.get('r_hand') || I.d.byRole.get('l_hand');
  if (hand) $('rgWBone').value = hand.name;
  const kept = S.animClips.filter(c => !c.userData?.temporary).length;
  $('rgSummary').textContent = `${I.bones.length} bones · ${kept} animation${kept === 1 ? '' : 's'}`;
  geoCache = null;
}
function setMode(m) {
  mode = m;
  for (const [id, v] of [['rgPaintAdd', 'add'], ['rgPaintSub', 'sub'], ['rgPaintSmooth', 'smooth'], ['rgPropSel', 'select'], ['rgDPropSel', 'select']]) $(id)?.classList.toggle('on', mode === v);
  $('rgSelBox').hidden = mode !== 'select';
  $('rgDSelBox').hidden = mode !== 'select';
  if (mode) { holdRest(true); geoCache = gatherGeometry(S.currentModel); if (jtc) jtc.detach(); }
  refreshOverlay();
}

$('rgClose').onclick = closePanel;
$('rgPlace').onclick = () => {
  try {
    holdRest(true);
    startRig({ template: $('rgTemplate').value, facing: $('rgFacing').value, fingers: $('rgFingers').checked });
    onDraftChange(() => { drawHelpers(); });
    show('rgJointsSec'); fillJointSelect(); drawHelpers(); syncFree();
    toast('Skeleton placed — drag the dots to the right spots (mirroring keeps both sides even)', 'info');
  } catch (e) { toast(e.message); }
};
$('rgRestart').onclick = () => { cancelRig(); clearHelpers(); selection.clear(); setMode(null); show('rgStart'); };
$('rgJoint').onchange = e => pickJoint(getDraft()?.joints.find(j => j.name === e.target.value) || null);
$('rgAddBone').onclick = () => {
  const d = getDraft();
  if (!selJoint) return toast('Pick the joint the new bone grows from');
  const name = prompt('Name for the new bone (e.g. tail1, wingL, ponytail):', `${selJoint.name}_child`);
  if (!name) return;
  try {
    const at = selJoint.p.clone().add(new THREE.Vector3(0, d.H * 0.08, 0)).toArray();
    addJoint({ name, parent: selJoint.name, at });
    fillJointSelect(); pickJoint(getDraft().joints.find(j => j.name === name));
  } catch (e) { toast(e.message); }
};
$('rgDelBone').onclick = () => {
  if (!selJoint) return toast('Pick a joint first');
  try { removeJoint(selJoint.name); selJoint = null; fillJointSelect(); drawHelpers(); } catch (e) { toast(e.message); }
};
// props while drafting: paint the prop, then make it a bone of the picked joint
$('rgDPropSel').onclick = () => setMode(mode === 'select' ? null : 'select');
$('rgDPropClear').onclick = () => { selection.clear(); refreshOverlay(); $('rgDSelCount').textContent = ''; };
$('rgDPropMake').onclick = () => {
  if (!selJoint) return toast('Pick the joint that holds the prop (a hand)');
  if (selection.size < 3) return toast('Paint over the prop first');
  try {
    const r = draftProp({ name: $('rgDPropName').value.trim() || 'prop', parent: selJoint.name, select: { ids: [...selection] }, hold: $('rgDPropHold').value || null });
    selection.clear(); setMode(null); fillJointSelect(); drawHelpers();
    if (r.moved) { geoCache = null; applyLighting(); refreshOverlay(); }
    toast(`Prop bone ${r.bone}: ${r.vertices} vertices ride on ${selJoint.name}${r.moved ? ' (moved into the hand)' : ''}`, 'ok');
  } catch (e) { toast(e.message); }
};
// arms fused to the body: cut free along the crease (undo with the same button)
function syncFree() {
  const cut = getDraft()?.slices || [];
  for (const side of ['R', 'L']) {
    const on = cut.some(x => x.side === side), word = side === 'R' ? 'right' : 'left';
    $(`rgFree${side}`).textContent = on ? `↶ Undo ${word} arm cut` : `✂ Free ${word} arm`;
    $(`rgFree${side}`).classList.toggle('on', on);
  }
  if (!cut.length) $('rgFreeNote').textContent = '';
}
for (const side of ['R', 'L']) {
  const btn = $(`rgFree${side}`), word = side === 'R' ? 'right' : 'left';
  btn.onclick = async () => {
    const d = getDraft();
    if (!d) return;
    const { busy } = await import('./busy.js');
    const pill = busy(`Cutting the ${word} arm free`);
    await new Promise(r => setTimeout(r, 40));  // let the pill show: the cut runs on the page
    try {
      if (d.slices?.some(x => x.side === side)) {
        restoreArm({ side });
        btn.textContent = `✂ Free ${word} arm`; btn.classList.remove('on');
        $('rgFreeNote').textContent = '';
      } else {
        const r = freeArm({ side });
        if (!r.cut) { toast(r.note); $('rgFreeNote').textContent = r.note; return; }
        btn.textContent = `↶ Undo ${word} arm cut`; btn.classList.add('on');
        $('rgFreeNote').textContent = `${word[0].toUpperCase() + word.slice(1)} arm cut free (${r.glued}). Bind, then try the flex test.`;
        toast(`The ${word} arm is free of the body`, 'ok');
      }
      geoCache = null; selection.clear(); $('rgDSelCount').textContent = '';
      applyLighting(); refreshOverlay(); drawHelpers();
    } catch (e) { toast(e.message); } finally { pill.done(); }
  };
}
$('rgBind').onclick = async () => {
  try {
    $('rgBind').disabled = true; $('rgBind').textContent = $('rgMethod').value === 'heat' ? 'Binding: spreading bone heat…' : 'Binding…';
    await new Promise(r => setTimeout(r, 30));
    setMode(null);
    const t0 = performance.now();
    const { busy } = await import('./busy.js');
    const pill = busy('Binding');
    let summary, clips;
    try { ({ summary, clips } = await bindRig({ method: $('rgMethod').value, onProgress: (p, l) => pill.set(p, l) })); } finally { pill.done(); }
    clearHelpers(); holdRest(false);
    applyNewRig(clips);
    enterSkin();
    playFlex();
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    toast(`Rigged in ${secs}s: ${summary.bones} bones${summary.animationsKept.length ? ` · kept ${summary.animationsKept.length} animation(s)` : ''}. Playing the flex test; check the weights, then save.`, 'ok');
  } catch (e) { toast('Bind failed: ' + e.message); }
  finally { $('rgBind').disabled = false; $('rgBind').textContent = '✓ Bind skin (automatic weights)'; }
};
// weight check: skin that follows a limb it isn't part of
function runCheck() {
  try {
    const r = checkWeights();
    const box = $('rgCheck');
    box.classList.toggle('rgWarn', r.stray > 0); box.classList.toggle('rgOk', r.stray === 0);
    box.textContent = r.stray
      ? `${r.stray.toLocaleString('en-US')} vertices follow the wrong limb: ${r.issues.slice(0, 3).map(i => `${i.bone} moves ${i.vertices} by ${i.near}`).join('; ')}.`
      : 'Every limb moves only its own skin.';
    $('rgFix').hidden = !r.stray;
    checkClean = !r.stray;
    updateSteps();
  } catch (e) { $('rgCheck').textContent = e.message; $('rgFix').hidden = true; }
}
$('rgCheckBtn').onclick = runCheck;
$('rgFix').onclick = () => {
  try { const r = fixWeights(); toast(`Moved ${r.fixed} stray influences to the bones they sit by`, 'ok'); runCheck(); refreshOverlay(); } catch (e) { toast(e.message); }
};
// ready-made motion
function playClipNamed(clip) {
  const i = S.animClips.findIndex(c => c.name === clip.name);
  if (i >= 0) { S.mixer.stopAllAction(); S.mixer.uncacheClip(S.animClips[i]); S.animClips[i] = clip; } else S.animClips.push(clip);
  S.mixer.stopAllAction();
  refreshAnimSel(S.animClips.indexOf(clip)); playClip(S.animClips.indexOf(clip));
  $('animBar').hidden = false;
  const kept = S.animClips.filter(c => !c.userData?.temporary).length;
  $('rgSummary').textContent = `${rigInfo(S.currentModel, S.animClips).bones.length} bones · ${kept} animation${kept === 1 ? '' : 's'}`;
  updateSteps();
}
function playFlex() {
  try {
    holdRest(false);
    const { clip } = clipFrom(flexSpec(), { temporary: true });
    playClipNamed(clip);
    setTimeout(() => showStretch(clip), 50);
  } catch (e) { toast(e.message); }
}
// where the flex test pulls the skin out of shape most, with a one-click smooth
let stretchSpot = null;
function showStretch(clip) {
  const box = $('rgStretch');
  try {
    const r = stretchReport(clip, 24);
    const sp = r.spots[0];
    stretchSpot = sp && sp.stretch >= 1.8 ? { ...sp, clip } : null;
    box.hidden = false;
    box.classList.toggle('rgWarn', !!stretchSpot); box.classList.toggle('rgOk', !stretchSpot);
    box.textContent = stretchSpot
      ? `Most stretched: around ${sp.bones.join(', ')} (${sp.stretch.toFixed(1)}× at ${sp.at.toFixed(1)} s in the flex test). Smoothing the weights there usually evens it out.`
      : `Skin stretch looks fine (at most ${r.worst.toFixed(1)}×).`;
    $('rgStretchRow').hidden = !stretchSpot;
  } catch (e) { box.hidden = true; $('rgStretchRow').hidden = true; }
}
$('rgStretchShow').onclick = () => {
  if (!stretchSpot || !S.activeAction) return;
  S.activeAction.time = stretchSpot.at; S.animPaused = true; S.mixer.timeScale = 0; S.mixer.update(0); $('animPlay').textContent = '▶';
};
$('rgStretchFix').onclick = () => {
  if (!stretchSpot) return;
  try {
    const r = smoothSpot({ center: stretchSpot.center, radius: stretchSpot.radius * 1.3, passes: 5 });
    toast(`Smoothed ${r.verticesChanged} vertices around ${stretchSpot.bones[0]}`, 'ok');
    showStretch(stretchSpot.clip);
    refreshOverlay();
  } catch (e) { toast(e.message); }
};
let motionLive = null;  // the clip the sliders are editing
function motionOpts() {
  return { kind: $('rgMotion').value, speed: +$('rgMvSpeed').value, stride: +$('rgMvStride').value, arms: +$('rgMvArms').value, bounce: +$('rgMvBounce').value, tail: +$('rgMvTail').value };
}
function buildMotion() {
  holdRest(false);
  const { clip, warnings } = clipFrom(presetSpec(motionOpts()));
  playClipNamed(clip);
  S.dirty = true;
  motionLive = clip.name;
  return warnings;
}
$('rgMotionGo').onclick = () => {
  try { const w = buildMotion(); toast(w.length ? w.join(' · ') : `Added "${motionLive}" — tune it with the sliders, then save`, w.length ? 'info' : 'ok'); } catch (e) { toast(e.message); }
};
const CYCLES = new Set(['walk', 'run', 'idle']);
$('rgMotion').onchange = () => {
  motionLive = null;
  const cyc = CYCLES.has($('rgMotion').value);
  $('rgMvStrideRow').hidden = !cyc; $('rgMvBounceRow').hidden = !cyc;
  $('rgMvArmsLabel').textContent = cyc ? 'Arm swing' : 'Strength';
};
for (const id of ['rgMvSpeed', 'rgMvStride', 'rgMvArms', 'rgMvBounce', 'rgMvTail']) {
  $(id).oninput = () => { if (motionLive === $('rgMotion').value && S.animClips.some(c => c.name === motionLive)) { try { buildMotion(); } catch (e) { toast(e.message); } } };
}
// weights
for (const [id, m] of [['rgPaintAdd', 'add'], ['rgPaintSub', 'sub'], ['rgPaintSmooth', 'smooth']]) $(id).onclick = () => setMode(mode === m ? null : m);
$('rgWView').onchange = () => { holdRest($('rgWView').checked || !!mode); refreshOverlay(); };
$('rgTint').onchange = refreshOverlay;
$('rgWBone').onchange = refreshOverlay;
// props on a rigged model
$('rgPropSel').onclick = () => setMode(mode === 'select' ? null : 'select');
$('rgPropClear').onclick = () => { selection.clear(); refreshOverlay(); $('rgSelCount').textContent = ''; };
$('rgPropMake').onclick = () => {
  if (selection.size < 3) return toast('Paint over the prop first');
  try {
    const r = addPropBone({ name: $('rgPropName').value.trim() || 'prop', parent: $('rgWBone').value, select: { ids: [...selection] } });
    selection.clear(); setMode(null); enterSkin();
    toast(`Prop bone ${r.bone} added under ${r.parent}: ${r.vertices} vertices now move with it rigidly`, 'ok');
  } catch (e) { toast(e.message); }
};
$('rgTest').onclick = playFlex;
$('rgSave').onclick = async () => {
  try {
    setMode(null); holdRest(false); hideOverlay();
    const job = await saveModel({ label: 'Rigged in MeshForge' });
    toast(`Saved to your library as "${job.name || job.original_name}"`, 'ok');
  } catch (e) { toast(e.message); }
};
$('rgRedo').onclick = () => { setMode(null); hideOverlay(); show('rgStart'); };
$('rgSummaryBtn').onclick = () => {
  try { const s = weightSummary(); $('rgSummary').textContent = Object.entries(s).slice(0, 12).map(([k, v]) => `${k} ${v}`).join(' · '); } catch (e) { toast(e.message); }
};

$('rgMarkers').onclick = async () => {
  const { openMarkers } = await import('./markers.js');
  openMarkers(() => { fillJointSelect(); drawHelpers(); });
};
$('rgAiFit').onclick = async () => {
  const b = $('rgAiFit');
  b.disabled = true;
  try {
    const { aiFitJoints } = await import('./aianim.js');
    const moved = await aiFitJoints({ status: t => { $('rgAiStatus').textContent = t; } });
    drawHelpers();
    $('rgAiStatus').textContent = `Placed ${Object.keys(moved).length} joints — check them from a few angles and drag any that are off.`;
  } catch (e) { $('rgAiStatus').textContent = e.message; }
  finally { b.disabled = false; }
};
