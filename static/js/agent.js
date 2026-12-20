// Scripting API for AI agents: window.meshforge.
// Everything an agent needs to drive MeshForge without clicking: open models, rig them (template,
// joints, automatic weights, prop bones, weight painting), animate them from keyframe specs, look
// at the result as images and numbers, save to the library and export. keyframe-mcp (the
// Keyframe.it MCP server) exposes these as meshforge_* tools; any browser automation can call
// them directly too. Every method is async and returns plain JSON; failures throw with a message
// that says what to do instead. Images come back as { dataUrl }; files as { artifact }.
import * as THREE from 'three';
import { S } from './state.js';
import { refreshJobs, jobsById } from './library.js';
import { quote } from './quote.js';
import { cfg } from './generate.js';
import { refreshAnimSel } from './editor.js';
import { playClip } from './anim.js';
import { buildClip, inspectClip, rigInfo, skeletonGuide } from './pose.js';
import { SHOT_VIEWS, contactSheet, png, renderShots } from './shots.js';
import { loadStageAO } from './sprite-render.js';
import { exportCurrentGlb, saveModel } from './persist.js';
import {
  TEMPLATES, addJoint, draftGrid, withPropTint, addPropBone, bindRig, cancelRig, checkWeights, draftProp, fixWeights, freeArm, restoreArm, getDraft, jointList, jointsFromMarkers, paintWeights, removeJoint, setJoints, smoothSpot, startRig, stretchReport, weightSummary,
} from './rig.js';
import { PRESETS, clipFrom, flexSpec, presetSpec } from './motions.js';
import { countTriangles } from './simplify.js';
import { applyNewRig } from './rigui.js';
import { ANIMATION_BRIEF } from './aianim.js';
import * as M from './model.js';

const wait = ms => new Promise(r => setTimeout(r, ms));
const need = (ok, msg) => { if (!ok) throw new Error(msg); };
const r3 = x => Math.round(x * 1000) / 1000;

async function settle(ms = 60000) {
  // the browser edition adds the example model on a first visit before the library shows it
  if (window.__meshforgeSeed) await Promise.race([window.__meshforgeSeed.catch(() => null), wait(ms)]);
  for (let t = 0; t < ms; t += 100) {
    const j = S.selectedJob && jobsById[S.selectedJob];
    if (S.libReady && !M.modelLoading && (!j || !j.files?.glb || j.status !== 'done' || (S.shownJobId === S.selectedJob && S.currentModel))) return;
    await wait(100);
  }
}
function model() { need(S.currentModel, 'No model is open. listModels() then openModel(id), or importModel(dataUrl).'); return S.currentModel; }
function rigged() { try { return rigInfo(S.currentModel, S.animClips); } catch { return null; } }
function findClip(name) {
  if (name == null || name === '') { need(S.activeAction, 'No animation is playing; name one'); return S.activeAction.getClip(); }
  const c = S.animClips.find(x => x.name === name) || S.animClips.find(x => x.name.toLowerCase() === String(name).toLowerCase());
  need(c, `Unknown animation "${name}". Animations: ${S.animClips.map(x => x.name).join(', ') || '(none)'}`);
  return c;
}
function addOrReplace(clip, replace) {
  if (!S.mixer) S.mixer = new THREE.AnimationMixer(S.currentModel);
  const i = S.animClips.findIndex(c => c.name === clip.name);
  if (i >= 0) {
    need(replace, `There is already an animation called "${clip.name}". Pass {replace:true} to overwrite it, or pick another name.`);
    S.mixer.stopAllAction(); S.mixer.uncacheClip(S.animClips[i]); S.animClips[i] = clip;
  } else S.animClips.push(clip);
  document.getElementById('animBar').hidden = false;
  const idx = S.animClips.indexOf(clip);
  refreshAnimSel(idx); playClip(idx);
  S.dirty = true;
}
const jobOut = j => j && ({ id: j.id, name: j.name || j.original_name, label: j.model_label, status: j.status, message: j.status === 'done' ? undefined : j.message, rigged: undefined, created: new Date(j.created_at * 1000).toISOString(), costUsd: j.est_cost_usd || 0, files: Object.keys(j.files || {}) });
async function jobs() { return (await fetch('/api/jobs')).json(); }
async function dataUrlBlob(dataUrl) {
  need(/^data:[\w/+.-]+;base64,/.test(String(dataUrl)), 'Pass the file as a data: URL (base64)');
  return (await fetch(dataUrl)).blob();
}

function state() {
  const j = jobsById[S.shownJobId];
  const I = S.currentModel ? rigged() : null;
  return {
    ok: true,
    model: S.currentModel ? { id: S.shownJobId, name: j ? j.name || j.original_name : null, label: j?.model_label || null, rigged: !!I, bones: I ? I.bones.length : 0, height: I ? r3(I.height) : null, triangles: countTriangles() } : null,
    animations: S.animClips.map(c => ({ name: c.name, duration: r3(c.duration) })),
    playing: S.activeAction ? { name: S.activeAction.getClip().name, time: r3(S.activeAction.time), paused: !!S.animPaused } : null,
    rigDraft: getDraft() ? { template: getDraft().template, joints: getDraft().joints.length } : null,
    dirty: !!S.dirty,
    generation: { demo: !!cfg?.mock, web: !!cfg?.web },
  };
}

const api = {
  async help() {
    return { ok: true, api: 'window.meshforge', methods: METHODS.map(([name, args, about]) => ({ name, args, about })), recipes: RECIPES,
      notes: 'Positions and directions are in CHARACTER space: +x the character\'s right, +y up (0 = floor), +z forward; metres. Call getState first. Animations: read animationGuide() once, then buildAnimation(spec) → renderContactSheet → refine with {replace:true}. Rigging: startRig → renderRig to check joints → setRigJoints → bindRig → test with an animation → saveProject.' };
  },
  async ready() { await settle(); return { ok: true, model: state().model }; },
  async sessionInfo() { return { ok: true, model: S.shownJobId, dirty: !!S.dirty }; },
  async getState() { await settle(); return state(); },

  // ---- library ----
  async listModels() { return { ok: true, models: (await jobs()).map(jobOut) }; },
  async openModel(id) {
    const list = await jobs();
    const j = list.find(x => x.id === id) || list.find(x => (x.name || x.original_name || '').toLowerCase() === String(id).toLowerCase());
    need(j, `No model "${id}" in the library. listModels() shows them.`);
    need(j.status === 'done' && j.files?.glb, `"${j.name || j.original_name}" isn't ready (${j.status}: ${j.message})`);
    if (getDraft()) cancelRig();
    S.selectedJob = j.id;
    await refreshJobs();
    await settle();
    need(S.shownJobId === j.id && S.currentModel, 'The model did not load; try again');
    S.dirty = false;
    return state();
  },
  async importModel(dataUrl, opts = {}) {
    const blob = await dataUrlBlob(dataUrl);
    const fd = new FormData();
    fd.append('model_file', new File([blob], String(opts.name || 'model.glb').replace(/[^\w. -]/g, '_').replace(/(\.glb)?$/i, '.glb'), { type: 'model/gltf-binary' }));
    const res = await fetch('/api/import', { method: 'POST', body: fd });
    if (!res.ok) throw new Error(`Import failed: ${(await res.json().catch(() => ({}))).detail || res.status}`);
    return api.openModel((await res.json()).id);
  },
  async listGenerators() {
    const generators = cfg.models.filter(m => m.kind === 'image').map(m => ({
      model: m.key, name: m.label, promptLimit: m.prompt_limit || 0, prices: m.price, description: m.description,
    }));
    return { ok: true, demo: cfg.mock, generators };
  },
  async generateModel(opts = {}) {
    // paid (the user's fal key) unless MeshForge is in demo mode
    const prompt = String(opts.prompt || '').trim();
    need(!prompt || !opts.image, 'Choose a prompt or an image.');
    const key = opts.model || (prompt ? 'meshy-t3' : 'trellis-2');
    const m = cfg?.models?.find(x => x.key === key);
    need(m?.kind === 'image', 'Choose a model from listGenerators().');
    if (prompt) need(m.prompt_limit && prompt.length <= m.prompt_limit, 'Use a text-capable model and check its promptLimit.');
    const options = { ...opts.options, prompt, multiview: false };
    if (options.animate) options.rig = true;
    const price = quote(m.price, options);
    need(cfg.mock || opts.confirmCost === true, `This runs ${m.label} on the user's fal.ai account (~$${price}). Ask the user first, then pass {confirmCost:true}.`);
    const fd = new FormData();
    if (prompt) fd.append('prompt', prompt);
    else {
      const blob = await dataUrlBlob(opts.image);
      fd.append('image', new File([blob], opts.name || 'input.png', { type: blob.type || 'image/png' }));
    }
    fd.append('model', key);
    fd.append('options', JSON.stringify(options));
    const res = await fetch('/api/jobs', { method: 'POST', body: fd });
    if (!res.ok) throw new Error(`Could not start: ${(await res.json().catch(() => ({}))).detail || res.status}`);
    const j = await res.json();
    S.selectedJob = j.id; refreshJobs();
    return { ok: true, job: jobOut(j), demo: !!cfg.mock, next: 'waitForModel(id) then openModel(id)' };
  },
  async waitForModel(id, opts = {}) {
    const until = Date.now() + Math.min(900, Math.max(5, +opts.timeout || 600)) * 1000;
    for (;;) {
      const j = (await jobs()).find(x => x.id === id);
      need(j, `No job ${id}`);
      if (j.status === 'done') return { ok: true, job: jobOut(j) };
      if (j.status === 'failed') throw new Error(`The job failed: ${j.message}`);
      if (Date.now() > until) return { ok: true, job: jobOut(j), stillRunning: true };
      await wait(3000);
    }
  },

  // ---- skeleton and animation ----
  async getSkeleton() { model(); await settle(); return { ok: true, ...skeletonGuide(S.currentModel, S.animClips) }; },
  async animationGuide() { model(); return { ok: true, brief: ANIMATION_BRIEF, skeleton: skeletonGuide(S.currentModel, S.animClips) }; },
  async listAnimations() { return { ok: true, animations: S.animClips.map(c => ({ name: c.name, duration: r3(c.duration), tracks: c.tracks.length })) }; },
  async buildAnimation(spec, opts = {}) {
    model();
    const { clip, warnings } = buildClip(S.currentModel, S.animClips, spec);
    addOrReplace(clip, !!opts.replace);
    const report = inspectClip(S.currentModel, S.animClips, clip, 24);
    return { ok: true, name: clip.name, duration: r3(clip.duration), warnings, inspect: report, next: 'renderContactSheet({animation: name}) to look at it' };
  },
  async applyPose(pose = {}) {
    model();
    const spec = { name: '__pose', duration: 0.1, keys: [{ t: 0, bones: pose.bones || pose, ...(pose.root ? { root: pose.root } : {}) }] };
    const { clip } = buildClip(S.currentModel, S.animClips, spec);
    const mixer = new THREE.AnimationMixer(S.currentModel);
    S.mixer?.stopAllAction();
    mixer.clipAction(clip).play(); mixer.update(0);
    S.poseMode = true; S.animPaused = true;
    return { ok: true, note: 'Posed (playback paused). renderFrame() shows it; playAnimation() resumes.' };
  },
  async playAnimation(name, opts = {}) {
    model();
    const c = findClip(name);
    S.poseMode = false;
    playClip(S.animClips.indexOf(c)); refreshAnimSel(S.animClips.indexOf(c));
    if (opts.time != null) { S.activeAction.time = +opts.time; S.mixer.update(0); }
    if (opts.pause) { S.animPaused = true; S.mixer.timeScale = 0; }
    return { ok: true, playing: c.name };
  },
  async deleteAnimation(name) {
    const c = findClip(name);
    S.mixer?.stopAllAction(); S.mixer?.uncacheClip(c);
    S.animClips.splice(S.animClips.indexOf(c), 1);
    if (S.activeAction?.getClip() === c) S.activeAction = null;
    refreshAnimSel(S.animClips.length ? 0 : -1);
    if (S.animClips.length) playClip(0);
    S.dirty = true;
    return { ok: true, animations: S.animClips.map(x => x.name) };
  },
  async renameAnimation(name, to) {
    const c = findClip(name);
    need(to && !S.animClips.some(x => x !== c && x.name === to), 'Pick a new, unused name');
    c.name = String(to).slice(0, 60); refreshAnimSel(S.animClips.indexOf(c)); S.dirty = true;
    return { ok: true, name: c.name };
  },
  async inspectAnimation(name, opts = {}) { model(); return { ok: true, ...inspectClip(S.currentModel, S.animClips, findClip(name), opts.samples || 24) }; },
  async renderFrame(opts = {}) {
    model();
    await loadStageAO();
    const clip = opts.animation ? findClip(opts.animation) : null;
    const view = opts.view || 'threeQuarter';
    const [[c]] = renderShots({ clip, times: [+opts.time || 0], views: [view], size: opts.size || 512 });
    return { ok: true, animation: clip?.name || null, time: +opts.time || 0, view, dataUrl: png(c) };
  },
  async renderContactSheet(opts = {}) {
    model();
    await loadStageAO();
    const clip = findClip(opts.animation);
    const n = Math.max(2, Math.min(16, Math.round(+opts.samples || 8)));
    const views = opts.views?.length ? opts.views : ['front', 'side'];
    const times = Array.from({ length: n }, (_, i) => (clip.duration * i) / (clip.loop === false ? n - 1 : n - 1));
    const rows = renderShots({ clip, times, views, size: opts.size || 192 });
    return { ok: true, animation: clip.name, duration: r3(clip.duration), times: times.map(r3), views, dataUrl: png(contactSheet(rows, times, views, { title: `${clip.name} — ${r3(clip.duration)} s` })) };
  },

  // ---- rigging ----
  async rigTemplates() { return { ok: true, templates: Object.fromEntries(Object.entries(TEMPLATES).map(([k, t]) => [k, { label: t.label, joints: t.joints.map(j => j[0]) }])) }; },
  async startRig(opts = {}) { model(); return { ok: true, ...startRig(opts), next: 'renderRig() to see the joints, setRigJoints({...}) to move them, bindRig() when they sit right' }; },
  async getRigJoints() { return { ok: true, ...jointList() }; },
  async setRigJoints(moves, opts = {}) { return { ok: true, ...setJoints(moves, opts) }; },
  async addRigJoint(opts) { return { ok: true, ...addJoint(opts) }; },
  async setRigMarkers(markers) { return { ok: true, ...jointsFromMarkers({ ...markers }) }; },
  async stretchCheck(name, opts = {}) { model(); return { ok: true, ...stretchReport(findClip(name), opts.samples || 16) }; },
  async smoothWeightsAt(opts) { model(); return smoothSpot(opts); },
  async removeRigJoint(name) { return { ok: true, ...removeJoint(name) }; },
  async addDraftProp(opts = {}) { const r = draftProp(opts); if (r.moved) await reshade(); return r; },
  async addPart(opts = {}) { model(); const P = await import('./parts.js'); const r = await P.addPart(opts); return { ...r, ...P.partInfo(P.findPart(r.part)) }; },
  async listParts() {
    model(); const P = await import('./parts.js'); const { clipParts } = await import('./pose.js');
    S.mixer?.stopAllAction();
    const shown = p => S.animClips.filter(c => { const l = clipParts(S.currentModel, c); return !l || l.includes(p.name); }).map(c => c.name);
    return { ok: true, parts: P.partsOf().map(p => ({ ...P.partInfo(p), shownIn: shown(p) })), slots: Object.fromEntries(Object.entries(P.SLOTS).map(([k, d]) => [k, d.label])) };
  },
  async setClipParts(animation, parts) {
    model();
    const c = S.animClips.find(x => x.name === animation);
    need(c, `No animation "${animation}". Animations: ${S.animClips.map(x => x.name).join(', ')}`);
    need(parts === null || Array.isArray(parts), 'parts: a list of part names (listParts), [] for none, or null to show them all');
    const { setClipParts } = await import('./pose.js');
    S.mixer?.stopAllAction(); S.mixer?.uncacheClip(c);
    const shown = setClipParts(S.currentModel, S.animClips, c, parts);
    S.dirty = true;
    const i = S.animClips.indexOf(c); playClip(i);
    return { ok: true, animation: c.name, parts: shown };
  },
  async adjustPart(name, change = {}) { model(); const P = await import('./parts.js'); const p = P.findPart(name); need(p, `No part "${name}" (listParts() names them)`); if (change.slot) P.moveToSlot(p, change.slot); P.adjustPart(p, change); return { ok: true, ...P.partInfo(p) }; },
  async splitObjects(opts = {}) {
    model();
    const X = await import('./split.js');
    const found = X.findObjects(undefined, opts.gap || 'close');
    const objects = found.objects.map(({ min, max, ...o }) => o);
    if (!opts.save) return { count: objects.length, objects, note: objects.length < 2 ? 'One connected piece: nothing to split' : 'Pass save:true (and names) to save them as library models under this one' };
    need(objects.length > 1, 'This model is one connected piece, so there is nothing to split');
    const which = opts.objects?.length ? opts.objects : objects.map(o => o.index);
    const picks = which.map((i, k) => { need(objects[i], `No object ${i} (there are ${objects.length})`); return { index: i, name: opts.names?.[k] }; });
    const jobs = await X.saveObjects(found, picks);
    return { count: objects.length, saved: jobs.map(j => ({ id: j.id, name: j.name || j.original_name })) };
  },
  async removePart(name) { model(); const P = await import('./parts.js'); const p = P.findPart(name); need(p, `No part "${name}"`); P.removePart(p); return { ok: true, removed: p.name }; },
  async freeArm(opts = {}) { model(); const r = freeArm(opts); if (r.cut) await reshade(); return r; },
  async restoreArm(opts = {}) { const r = restoreArm(opts); await reshade(); return r; },
  async renderRig(opts = {}) {
    // the model with its joints, from the front and the side (joints are drawn over the mesh)
    model();
    await loadStageAO();
    need(getDraft(), 'No rig in progress: startRig() first (a bound rig shows in renderFrame)');
    const views = opts.views?.length ? opts.views : ['front', 'side'];
    const d = getDraft();
    const overlay = d.joints.map(j => ({ name: j.name, parent: j.parent, tip: j.end, prop: j.prop, p: d.CF.toRoot(j.p) }));
    const rows = withPropTint(() => renderShots({ clip: null, times: [0], views, size: opts.size || 448, overlay, frame: d.F, elevation: 0, grid: opts.grid === false ? null : draftGrid(d) }), opts.select || null);
    const flat = [views.map((_, i) => rows[i][0])];
    return { ok: true, views, joints: jointList().joints, dataUrl: png(contactSheet(flat, views.map(() => 0), ['joints'], { title: 'Rig draft: ' + views.join(' · ') })) };
  },
  async bindRig(opts = {}) {
    model();
    const { summary, clips } = await bindRig(opts);
    applyNewRig(clips);
    let weights = null;
    try { weights = checkWeights(); } catch { /* no limbs to check */ }
    return { ...summary, weights, next: weights?.stray ? 'fixWeights() moves the stray skin to the bones it sits by; then flexTest()' : 'flexTest() bends each limb in turn; renderContactSheet({animation:"Flex test"}) shows it' };
  },
  async checkWeights() { model(); return checkWeights(); },
  async fixWeights() { model(); return fixWeights(); },
  async flexTest() {
    model();
    const { clip } = clipFrom(flexSpec(), { temporary: true });
    addOrReplace(clip, true);
    return { ok: true, name: clip.name, duration: r3(clip.duration), note: 'Not saved with the model. renderContactSheet({animation:"Flex test", samples:12}) to look at it.' };
  },
  async motionPresets() { return { ok: true, presets: PRESETS, options: { speed: '× (0.25–4, 1)', stride: '× (0–3, 1)', arms: '× arm swing', bounce: '× bounce / breathing', tail: '× tail sway' } }; },
  async buildPresetAnimation(opts = {}) {
    model();
    const spec = presetSpec(opts);
    const { clip, warnings } = clipFrom(spec);
    addOrReplace(clip, opts.replace !== false);
    return { ok: true, name: clip.name, duration: r3(clip.duration), warnings, inspect: inspectClip(S.currentModel, S.animClips, clip, 24), spec };
  },
  async reduceModel(opts = {}) {
    model();
    const { reduceModel } = await import('./simplify.js');
    const r = await reduceModel({ triangles: opts.triangles === 0 ? 0 : opts.triangles || 40000, maxTexture: opts.maxTexture || 0 });
    r.commit();
    (await import('./viewer.js')).applyLighting();
    (await import('./inspect.js')).refreshCounts(S.currentModel);
    const { undo, commit, ...out } = r;
    return { ...out, next: 'saveProject({name, asNew:true}) keeps it (the original stays in the library)' };
  },
  async remeshModel(opts = {}) {
    model();
    const { remeshModel } = await import('./retopo.js');
    const r = await remeshModel({ triangles: opts.triangles || 30000, quads: opts.quads || 0, even: !!opts.even, voxel: opts.source === 'voxels', surface: opts.source === 'surface', texSize: opts.texSize || 2048 });
    r.commit();
    (await import('./viewer.js')).applyLighting();
    (await import('./inspect.js')).refreshCounts(S.currentModel);
    const { refreshAnimSel: ras } = await import('./editor.js'); ras(-1);
    const { undo, commit, ...out } = r;
    return { ...out, next: 'renderFrame() to look, then saveProject({name, asNew:true}); rig it again with startRig' };
  },
  async cancelRig() { cancelRig(); return { ok: true }; },
  async addPropBone(opts) { model(); return addPropBone(opts); },
  async addProp(opts = {}) { model(); if (!getDraft()) return addPropBone(opts); const r = draftProp(opts); if (r.moved) await reshade(); return r; },
  async paintWeights(opts) { model(); return paintWeights(opts); },
  async weightSummary() { model(); return { ok: true, share: weightSummary() }; },

  // ---- saving and exporting ----
  async saveProject(opts = {}) {
    model();
    const job = await saveModel(opts);
    return { ok: true, model: jobOut(job), note: 'Saved in this browser\'s MeshForge library.' };
  },
  async exportFile(opts = {}) {
    model();
    const fmt = opts.format || 'glb';
    need(fmt === 'glb' || fmt === 'obj-quads', 'format: glb (with every animation) or obj-quads (the surface as quads, for Blender). Sprite sheets: the 🎞 Sprite sheet dialog.');
    if (fmt === 'obj-quads') {
      const { objQuads, bakedModel } = await import('./export.js');
      const r = objQuads(bakedModel());
      const j = jobsById[S.shownJobId];
      const name = `${(j?.name || j?.original_name || 'model').replace(/\.(glb|png|jpe?g|webp)$/i, '').replace(/[^\w. -]/g, '_')}-quads.obj`;
      const dataUrl = 'data:text/plain;base64,' + btoa(unescape(encodeURIComponent(r.text)));
      return { ok: true, artifact: { name, mimeType: 'text/plain', dataUrl }, detail: { quads: r.quads, triangles: r.tris } };
    }
    const blob = await exportCurrentGlb();
    const dataUrl = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(blob); });
    const j = jobsById[S.shownJobId];
    const name = `${(j?.name || j?.original_name || 'model').replace(/\.(glb|png|jpe?g|webp)$/i, '').replace(/[^\w. -]/g, '_')}.glb`;
    return { ok: true, artifact: { name, mimeType: 'model/gltf-binary', dataUrl }, detail: { animations: S.animClips.map(c => c.name), bytes: blob.size } };
  },
};

// the viewer's shading copies follow an edited mesh
async function reshade() { (await import('./viewer.js')).applyLighting(); (await import('./inspect.js')).refreshCounts(S.currentModel); }

const METHODS = [
  ['getState', '()', 'The open model (rigged? bones, height), its animations, what is playing, unsaved changes. Start here.'],
  ['listModels / openModel', '() / (id or name)', 'The library (this browser) and opening a model in the viewer. A first visit has the example orc.'],
  ['importModel', '(dataUrl, {name})', 'Add a .glb (base64 data URL) to the library and open it.'],
  ['listGenerators', '()', 'Available model keys, prices and prompt limits. A zero limit means image only.'],
  ['generateModel / waitForModel', '({image OR prompt, model, options, confirmCost}) / (id)', 'Image or prompt → 3D on the user\'s fal.ai key (paid unless demo mode: ask first, pass confirmCost:true).'],
  ['getSkeleton', '()', 'Bones with parent, role, joint position and rest aim, in character space.'],
  ['animationGuide', '()', 'How to write an animation spec (aim/rot/root/ease, anatomy tips) plus the skeleton. Read once before buildAnimation.'],
  ['buildAnimation', '(spec, {replace})', 'Keyframe spec → animation on this rig, played at once (spec.parts: the parts this clip shows; keys can set hands). Returns warnings and measurements (feet vs floor, sliding, loop gap).'],
  ['applyPose', '({bone: {aim|rot}, root})', 'Hold one pose (no clip) to test a pose idea; renderFrame shows it.'],
  ['renderContactSheet', '({animation, samples, views, size})', 'Frames of an animation from the front and side (or views: front, threeQuarter, side, right, left, back, top). The way to judge motion.'],
  ['renderFrame', '({animation, time, view, size})', 'One picture of the model.'],
  ['inspectAnimation', '(name, {samples})', 'Numbers: feet to floor, foot sliding, loop gap, which bones move, hips travel.'],
  ['listAnimations / playAnimation / deleteAnimation / renameAnimation', '…', 'Manage the open model\'s animations.'],
  ['rigTemplates / startRig', '() / ({template, facing, fingers})', 'Rig an unrigged model (or re-rig): humanoid, humanoid_tail, quadruped or chain; facing +z/-z/+x/-x. Joints are fitted to the mesh (T- and A-poses). Humanoids also get finger and thumb bones where the hands show them (fingers:false to skip); a spec key hands:{R:"fist",L:"open"} or a finger {curl:deg} poses them.'],
  ['renderRig', '({views, size, select})', 'The model with the draft joints and a measuring grid (front and side). Prop parts show purple; pass select (same shapes as addDraftProp) to preview a selection in orange before using it.'],
  ['getRigJoints / setRigJoints / addRigJoint / removeRigJoint', '() / ({name:[x,y,z]}, {mirror}) / ({name, parent, at, tip}) / (name)', 'Edit the draft. mirror (default true) moves the left/right twin too.'],
  ['setRigMarkers', '({chin:[x,y], groin:[x,y], elbowR, wristR, kneeR, (…L), tailTip})', 'Place every joint from a few front-view points (character x, y; depth is found from the model). One side is mirrored.'],
  ['stretchCheck / smoothWeightsAt', '(animation, {samples}) / ({center, radius, passes})', 'Where an animation stretches the skin most (spots with the bones involved) / smooth the weights in one spot.'],
  ['splitObjects', '({save?, gap?, objects?, names?})', 'Find the separate objects in the open model (a generation of several props in one mesh). Without save: lists them left to right as seen from the front (index, triangles, center, size). save:true saves each (or just the indices in objects) as its own library model filed under this one; names are their names in the same order. gap: touching | close (default) | loose — how near loose pieces must be to count as one object.'],
  ['setClipParts', '(animation, parts)', 'Which parts an animation shows: a list of part names (others are hidden in that clip only), [] for none, null for all. Lets one model carry an axe, a pickaxe and a load, each in its own clips. buildAnimation and buildPresetAnimation also take parts: [...] in the spec.'],
  ['addPart / listParts / adjustPart / removePart', '({model, slot, size}) / () / (name, {slot, move, turn, scale}) / (name)', 'Put another library model on the open one: slot hand_r | hand_l | back | head | hip (rides that joint in every animation) or free (beside it; the only choice on an unrigged model). size small | auto | large or a share of the height. adjustPart: move [x,y,z] in model units, turn [x,y,z] degrees, scale ×. Saved with the model (saveProject).'],
  ['freeArm / restoreArm', '({side:"L"|"R", from}) / ({side})', 'Draft, before binding: cut an arm the model has fused to its body (sleeve grown into a robe, arm resting on the side) free along the crease, from the armpit down, closing both sides — so the arm can be raised without dragging the body. from: where the cut starts, as a fraction down the upper arm (0.35).'],
  ['addDraftProp', '({name, parent, select, hold, holdAt})', 'Draft: a prop bone (axe, shield, lantern) under a joint; the selected part moves rigidly with it. hold:"hang" first moves the prop into the hand (its top into the fist, hanging below: a lantern, a bag); holdAt:[x,y,z] picks the point of the prop to put in the fist instead.'],
  ['bindRig', '({method})', 'Build bones and automatic skin weights from the draft: method "heat" (bone heat, as Blender; default) or "nearest". Existing animations are retargeted where possible. Returns a weight check.'],
  ['checkWeights / fixWeights', '() / ()', 'Find skin that follows the wrong limb (a hand moving part of a foot) / hand it to the bone it sits by.'],
  ['flexTest', '()', 'A clip bending each limb, the spine, head and tail in turn (not saved). The quickest way to see bad weights.'],
  ['motionPresets / buildPresetAnimation', '() / ({kind, speed, stride, arms, bounce, tail, name, parts})', 'Free ready-made motion fitted to this rig: walk, run, idle (bipeds, four-legged rigs, tails) and punch, swipe, kick, hit, jump, death, taunt (two-legged rigs).'],
  ['reduceModel', '({triangles, maxTexture})', 'Free polygon reduction in the browser (and optional texture downsizing); UVs, textures, weights and animations carry over. Then saveProject({asNew:true}).'],
  ['remeshModel', '({triangles, quads, even, texSize})', 'Free remesh: one clean mesh with fresh UVs and the texture baked across (drops any rig). quads (e.g. 12000) lays quads that follow the shape (Instant Meshes; edge loops around limbs and fingers; smaller quads where the surface bends tightly, larger on broad areas; even:true for one size everywhere; exportFile obj-quads recovers them); else even triangles. The result says source: surface (the model\'s own surface) or voxels (rebuilt first because parts were too thin for quads). Then saveProject({asNew:true}).'],
  ['addProp', '({name, parent, select, grow, hold, holdAt})', 'A rigid prop bone (axe, sword, shield, lantern) under parent: on the rig draft if one is open (where hold/holdAt can move it into the hand first), else on the bound rig.'],
  ['addPropBone', '({name, parent, select})', 'On a rigged model (MeshForge or Meshy): add a rigid prop bone. select: {box:{min,max}} | {sphere:{center,radius}} | {capsule:{a,b,radius}} | {piece:[x,y,z]}, optional minus.'],
  ['paintWeights / weightSummary', '({bone, center, radius, amount, mode}) / ()', 'Fix skinning by hand: add/remove a bone\'s influence in a sphere, or smooth.'],
  ['saveProject', '({name, asNew})', 'Save the model with its rig and animations to the library (a model saved from MeshForge is updated; others get a new entry).'],
  ['exportFile', '({format:"glb"|"obj-quads"})', 'The model with every animation as a GLB file, or obj-quads: the surface as an OBJ with quads (exact quads after a quad remesh).'],
  ['help', '()', 'This list.'],
];
const RECIPES = [
  'Look: getState() → listModels() → openModel(id) → getSkeleton() → renderFrame({view:"threeQuarter"}).',
  'Animate: animationGuide() → buildAnimation({name:"chop", duration:1, keys:[…]}) → renderContactSheet({animation:"chop"}) → fix → buildAnimation(spec, {replace:true}) → saveProject().',
  'Rig: (getState().model.triangles > 150000? reduceModel({triangles:40000}) → saveProject({asNew:true})) → startRig({template:"humanoid"}) → renderRig() → setRigJoints({elbowL…}) → (freeArm({side:"R"}) if an arm is fused to the body) → (addDraftProp({name:"axe", parent:"handR", select:{box:…}}) — or {name:"lantern", parent:"handL", select:{piece:[x,y,z]}, hold:"hang"} for something standing apart) → bindRig() → fixWeights() if it reports strays → flexTest() → buildPresetAnimation({kind:"walk"}) → saveProject({name:"Hero rigged"}).',
  'Weapon on a Meshy rig: getSkeleton() (find the hand) → addPropBone({name:"sword", parent:"RightHand", select:{capsule:{a:[…], b:[…], radius:0.06}}}) → renderContactSheet of an attack → saveProject().',
];

window.meshforge = Object.freeze(api);
export { api };
