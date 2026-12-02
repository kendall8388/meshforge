// Parts: another library model put on this one — a tool in a hand, a pack on the back, a hat, a
// pouch at the belt — or, on a model with no rig, set beside it. A part on a joint rides that joint
// through every animation; it is saved with the model (as its own node, named "part_…"), so sprites,
// renders, exports and the next visit all have it. It starts at a size that suits where it goes,
// then the gizmo moves, turns and scales it.
import * as THREE from 'three';
import { S } from './state.js';
import { $, esc, toast } from './util.js';
import { applyLighting, loader, tc } from './viewer.js';
import { jobsById } from './library.js';
import { clipParts, rigInfo, setClipParts } from './pose.js';

const need = (ok, msg) => { if (!ok) throw new Error(msg); };
const r3 = x => Math.round(x * 1000) / 1000;

// where a part can go: the bone role it rides, and its starting size as a share of the model's height
export const SLOTS = {
  hand_r: { label: 'Right hand (tool, weapon)', role: 'r_hand', size: 0.42 },
  hand_l: { label: 'Left hand (tool, shield, lantern)', role: 'l_hand', size: 0.42 },
  back: { label: 'Back (pack, quiver, wings)', role: 'chest', size: 0.42 },
  head: { label: 'Head (hat, helmet, crown)', role: 'head', size: 0.3 },
  hip: { label: 'Belt (pouch, sheath, lantern)', role: 'hips', size: 0.22 },
  free: { label: 'Not attached (stands beside it)', role: null, size: 0.4 },
};
const SIZES = { small: 0.7, auto: 1, large: 1.4 };

export const isPart = o => /^part_/.test(o.name || '');
export function partsOf(root = S.currentModel) {
  const out = [];
  root?.traverse(o => { if (isPart(o) && !(o.parent && partOwner(o.parent))) out.push(o); });
  return out;
}
const slug = s => String(s || 'part').replace(/\.(png|jpe?g|webp|gif|avif|glb)$/i, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'part';

function rig(root) { try { return rigInfo(root, S.animClips || []); } catch { return null; } }
function boneFor(info, role) {
  if (!info) return null;
  if (role === 'chest') return info.d.spine[info.d.spine.length - 1] || info.d.byRole.get('neck')?.parent || info.d.hips;
  return info.d.byRole.get(role) || null;
}
// bones at their rest pose while a part is placed, so its offset from the joint is the rest offset
function atRest(root, fn) {
  const saved = [];
  root.traverse(o => { if (o.isBone && o.userData.restLocal) { saved.push([o, o.position.clone(), o.quaternion.clone(), o.scale.clone()]); const r = o.userData.restLocal; o.position.copy(r.p); o.quaternion.copy(r.q); o.scale.copy(r.s); } });
  root.updateMatrixWorld(true);
  try { return fn(); } finally { for (const [o, p, q, s] of saved) { o.position.copy(p); o.quaternion.copy(q); o.scale.copy(s); } root.updateMatrixWorld(true); }
}
// the model's own surface (no parts, no helpers), for finding its back, the top of its head, its side
function bodyMeshes(root) { const out = []; root.traverse(o => { if (o.isMesh && !o.userData.helper && !o.userData.bone && !partOwner(o)) out.push(o); }); return out; }
function partOwner(o) { for (let p = o; p; p = p.parent) if (isPart(p)) return p; return null; }
function bodyBox(root) {
  // from each mesh's own bounds (a skinned mesh's exact posed bounds would cost a pass over every vertex)
  const b = new THREE.Box3();
  for (const m of bodyMeshes(root)) { const g = m.geometry; if (!g.boundingBox) g.computeBoundingBox(); b.union(g.boundingBox.clone().applyMatrix4(m.matrixWorld)); }
  return b;
}
function surface(root, from, dir) {
  const ray = new THREE.Raycaster(from, dir.clone().normalize());
  return ray.intersectObjects(bodyMeshes(root), false)[0]?.point || null;
}

// Put a part's pivot on a slot: k = its world scale, psize = its own unscaled size; upright = turn it
// back upright in the character's frame (a new part), else keep its current world turn.
function place(root, info, pivot, slot, k, psize, upright) {
  const def = SLOTS[slot], bone = def.role ? boneFor(info, def.role) : null;
  const box = bodyBox(root), H = box.getSize(new THREE.Vector3()).y || 1;
  const rootQ = root.getWorldQuaternion(new THREE.Quaternion());
  // the character's own axes in world space (a rig knows its front; otherwise +z)
  const fwd = (info ? info.fwd.clone() : new THREE.Vector3(0, 0, 1)).applyQuaternion(rootQ).normalize();
  const up = new THREE.Vector3(0, 1, 0), right = fwd.clone().cross(up).normalize();
  const ext = psize.clone().multiplyScalar(k / 2);  // the part's half size, world units
  const bonePos = bone ? bone.getWorldPosition(new THREE.Vector3()) : null;
  let at;
  if (slot === 'hand_r' || slot === 'hand_l') {
    // the middle of the hand: halfway to its child joint, if it has one
    const kid = bone.children.find(c => c.isBone);
    at = kid ? bonePos.clone().lerp(kid.getWorldPosition(new THREE.Vector3()), 0.5) : bonePos;
  } else if (slot === 'back') {
    const hit = surface(root, bonePos.clone().addScaledVector(fwd, -H), fwd);
    at = (hit || bonePos.clone().addScaledVector(fwd, -0.12 * H)).addScaledVector(fwd, -ext.z * 0.6);  // pressed a little into the back
  } else if (slot === 'head') {
    const hit = surface(root, bonePos.clone().setY(box.max.y + H), new THREE.Vector3(0, -1, 0));
    at = (hit || new THREE.Vector3(bonePos.x, box.max.y, bonePos.z)).addScaledVector(up, ext.y * 0.6);
  } else if (slot === 'hip') {
    const hit = surface(root, bonePos.clone().addScaledVector(right, H), right.clone().negate());
    at = (hit || bonePos.clone().addScaledVector(right, 0.15 * H)).addScaledVector(right, ext.x * 0.8);
  } else {
    // beside the model, standing on the floor
    const c = box.getCenter(new THREE.Vector3());
    const reach = Math.abs(new THREE.Vector3().subVectors(box.max, c).dot(right)) + Math.abs(new THREE.Vector3().subVectors(box.min, c).dot(right));
    at = c.clone().addScaledVector(right, reach / 2 + ext.x + 0.05 * H).setY(box.min.y + ext.y);
  }
  const worldQ = upright ? rootQ : pivot.getWorldQuaternion(new THREE.Quaternion());
  const parent = bone || root;
  parent.add(pivot);
  parent.updateMatrixWorld(true);
  const ps = parent.getWorldScale(new THREE.Vector3()).x || 1;
  pivot.scale.setScalar(k / ps);
  pivot.position.copy(parent.worldToLocal(at.clone()));
  pivot.quaternion.copy(parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(worldQ));
  pivot.updateMatrixWorld(true);
  return bone;
}

/**
 * Put a library model on the open one. opts: { model: library id or name, slot: hand_r | hand_l |
 * back | head | hip | free (default: a hand on a rigged model, else free), size: small | auto | large
 * (or a share of the model's height, e.g. 0.35) }. Returns { ok, part, slot, bone }.
 */
export async function addPart({ model, slot, size = 'auto' } = {}) {
  const root = S.currentModel;
  need(root, 'Open a model first');
  S.mixer?.stopAllAction();  // parts are placed on the rest pose, at their real size
  const j = jobsById[model] || Object.values(jobsById).find(x => x.name === model || x.original_name === model);
  need(j, `No library model "${model}"`);
  need(j.files?.glb, `"${j.name || j.original_name}" has no 3D model yet`);
  need(j.id !== S.shownJobId, 'Pick a different model from the one that is open');
  const info = rig(root);
  slot = slot || (info ? 'hand_r' : 'free');
  need(SLOTS[slot], `slot: ${Object.keys(SLOTS).join(', ')}`);
  const def = SLOTS[slot];
  const bone = def.role ? boneFor(info, def.role) : null;
  need(!def.role || bone, info ? `This rig has no ${def.label.split(' (')[0].toLowerCase()} joint` : 'This model has no rig: only "Not attached" works here (rig it first to put things in its hands)');
  const gltf = await loader.loadAsync(`/api/jobs/${j.id}/file/${j.files.glb}`);
  const inner = gltf.scene;
  inner.updateMatrixWorld(true);
  const pbox = new THREE.Box3().setFromObject(inner), psize = pbox.getSize(new THREE.Vector3());
  inner.position.sub(pbox.getCenter(new THREE.Vector3()));  // the part turns about its own middle
  inner.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  const pivot = new THREE.Group();
  const taken = new Set(partsOf(root).map(p => p.name));
  let name = `part_${slug(j.name || j.original_name)}`;
  for (let k = 2; taken.has(name); k++) name = `part_${slug(j.name || j.original_name)}_${k}`;
  pivot.name = name;
  pivot.add(inner);

  atRest(root, () => {
    const H = bodyBox(root).getSize(new THREE.Vector3()).y || 1;
    const frac = (typeof size === 'number' ? size : def.size * (SIZES[size] || 1));
    place(root, info, pivot, slot, (frac * H) / (Math.max(psize.x, psize.y, psize.z) || 1), psize, true);
  });
  applyLighting();
  // animations that choose their parts don't show a new one until told to
  for (const c of S.animClips) if (clipParts(root, c)) c.tracks.push(new THREE.VectorKeyframeTrack(`${pivot.name}.scale`, [0, c.duration], [0, 0, 0, 0, 0, 0]));
  S.dirty = true;
  return { ok: true, part: pivot.name, slot, bone: bone?.name || null, size: r3(typeof size === 'number' ? size : def.size * (SIZES[size] || 1)) };
}

/** Move a part to another spot (a joint, or beside the model), keeping its size and its turn. */
export function moveToSlot(part, slot) {
  const root = S.currentModel, info = rig(root), def = SLOTS[slot];
  need(def, `slot: ${Object.keys(SLOTS).join(', ')}`);
  const bone = def.role ? boneFor(info, def.role) : null;
  need(!def.role || bone, 'This rig has no such joint');
  atRest(root, () => {
    const k = part.getWorldScale(new THREE.Vector3()).x || 1;
    const psize = new THREE.Box3().setFromObject(part.children[0] || part).getSize(new THREE.Vector3()).divideScalar(k);
    place(root, info, part, slot, k, psize, false);
  });
  S.dirty = true;
  return { ok: true, part: part.name, bone: bone?.name || null };
}
export function removePart(part) {
  if (tc.object === part) { tc.detach(); tc.enabled = false; }
  S.mixer?.stopAllAction();
  for (const c of S.animClips) c.tracks = c.tracks.filter(k => k.name !== `${part.name}.scale`);
  part.parent?.remove(part);
  part.traverse(o => { if (o.isMesh) { o.geometry?.dispose(); } });
  S.dirty = true;
}
/** Change a part by numbers: move (root-space offset), turn (degrees about x, y, z), scale (×). */
export function adjustPart(part, { move, turn, scale } = {}) {
  if (move) { const w = part.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(...move).multiplyScalar(S.currentModel.scale.x)); part.position.copy(part.parent.worldToLocal(w)); }
  if (turn) part.rotateOnWorldAxis(new THREE.Vector3(1, 0, 0), turn[0] * Math.PI / 180), part.rotateOnWorldAxis(new THREE.Vector3(0, 1, 0), turn[1] * Math.PI / 180), part.rotateOnWorldAxis(new THREE.Vector3(0, 0, 1), turn[2] * Math.PI / 180);
  if (scale) part.scale.multiplyScalar(scale);
  part.updateMatrixWorld(true);
  S.dirty = true;
  return { ok: true, part: part.name };
}
export function findPart(name) {
  const all = partsOf();
  return all.find(p => p.name === name || p.name === `part_${slug(name)}`) || null;
}

// ---------- the dialog and the editing bar ----------
let editing = null, wasPose = false;
function holdRest(on) {
  const root = S.currentModel;
  if (on) {
    wasPose = S.poseMode;
    S.poseMode = true;
    root?.traverse(o => { if (o.isBone && o.userData.restLocal) { const r = o.userData.restLocal; o.position.copy(r.p); o.quaternion.copy(r.q); o.scale.copy(r.s); } });
  } else S.poseMode = wasPose;
}
export function editPart(part) {
  closeBar();
  S.mixer?.stopAllAction();  // a clip that hides this part would keep it at nothing
  editing = part;
  holdRest(true);
  tc.enabled = true;
  tc.setSpace('world');
  tc.setMode('translate');
  tc.attach(part);
  const info = rig(S.currentModel);
  const slots = Object.entries(SLOTS).filter(([, d]) => !d.role || boneFor(info, d.role));
  const cur = Object.entries(SLOTS).find(([, d]) => d.role && boneFor(info, d.role) === part.parent)?.[0] || 'free';
  const el = document.createElement('div');
  el.id = 'partBar';
  el.innerHTML = `<div class="pbText"><b>🧩 ${esc(part.name.replace(/^part_/, '').replace(/_/g, ' '))}</b>
      <label>on <select class="pbSlot">${slots.map(([k, d]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${esc(d.label.split(' (')[0])}</option>`).join('')}</select></label></div>
    <div class="pbBtns"><button type="button" data-m="translate" class="on">Move</button><button type="button" data-m="rotate">Turn</button><button type="button" data-m="scale">Size</button>
      <button type="button" class="pbDel" title="Take this part off">Remove</button><button type="button" class="pbSave" title="Save the model with its parts to your library">💾 Save</button><button type="button" class="pbDone accent">Done</button></div>`;
  (document.getElementById('viewerWrap') || document.body).appendChild(el);
  el.querySelectorAll('[data-m]').forEach(b => b.onclick = () => {
    tc.setMode(b.dataset.m);
    tc.setSpace(b.dataset.m === 'translate' ? 'world' : 'local');
    el.querySelectorAll('[data-m]').forEach(x => x.classList.toggle('on', x === b));
  });
  el.querySelector('.pbSlot').onchange = e => { try { moveToSlot(part, e.target.value); toast('Moved: drag it into place', 'ok'); } catch (err) { toast(err.message); } };
  el.querySelector('.pbDel').onclick = () => { removePart(part); closeBar(); toast('Part removed'); };
  el.querySelector('.pbDone').onclick = () => { closeBar(); toast('Part placed. Add part → 💾 Save keeps it with the model', 'ok'); };
  el.querySelector('.pbSave').onclick = async () => {
    const b = el.querySelector('.pbSave');
    b.disabled = true; b.textContent = 'Saving…';
    try {
      closeBar();
      const { saveModel } = await import('./persist.js');
      const job = await saveModel({ label: 'Parts added in MeshForge' });
      toast(`Saved as "${job.name || job.original_name}"`, 'ok');
    } catch (e) { toast(e.message); }
  };
}
function closeBar() {
  document.getElementById('partBar')?.remove();
  if (editing) { if (tc.object === editing) tc.detach(); tc.enabled = false; tc.setSpace('local'); tc.setMode('rotate'); holdRest(false); }
  editing = null;
}
tc.addEventListener('objectChange', () => { if (editing && tc.object === editing) S.dirty = true; });

export function openPartsDialog() {
  const root = S.currentModel;
  if (!root) return toast('Open a model first');
  const info = rig(root);
  const jobs = Object.values(jobsById).filter(x => x.id !== S.shownJobId && x.files?.glb && x.status !== 'error').sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
  const slots = Object.entries(SLOTS).filter(([, d]) => !d.role || boneFor(info, d.role));
  const have = partsOf(root);
  const el = document.createElement('div');
  el.id = 'partDlg';
  el.innerHTML = `<div class="ptBox" role="dialog" aria-modal="true" aria-label="Add a part">
    <div class="ptHead"><b>Add a part</b><button type="button" class="ptX" aria-label="Close">✕</button></div>
    <div class="ptHint">Put another model from your library on this one${info ? ': a tool in a hand, a pack on the back, a hat. It moves with that joint in every animation.' : '. This model has no rig, so the part stands beside it (rig it to put things in its hands).'}</div>
    ${have.length ? `<div class="ptSec">On this model</div><div class="ptHave">${have.map(p => `<div class="ptRow"><span>${esc(p.name.replace(/^part_/, '').replace(/_/g, ' '))}</span><span class="ptOn">${esc(p.parent?.isBone ? p.parent.name : 'beside it')}</span><button type="button" data-edit="${esc(p.name)}">Adjust</button><button type="button" data-del="${esc(p.name)}">Remove</button></div>${clipBoxes(root, p)}`).join('')}</div>` : ''}
    <div class="ptSec">From your library</div>
    <div class="ptGrid">${jobs.length ? jobs.map(x => `<button type="button" class="ptItem" data-id="${x.id}"><img alt="" loading="lazy" src="${x.files.thumbnail ? `/api/jobs/${x.id}/file/${x.files.thumbnail}` : ''}"><span>${esc(x.name || x.original_name || 'model')}</span></button>`).join('') : '<div class="ptHint">Your library has no other models yet. Generate the tool or pack as its own model first.</div>'}</div>
    <div class="ptOpts"><label>Put it <select class="ptSlot">${slots.map(([k, d], i) => `<option value="${k}" ${i === 0 ? 'selected' : ''}>${esc(d.label)}</option>`).join('')}</select></label>
      <label>Size <select class="ptSize"><option value="small">Smaller</option><option value="auto" selected>Suits the spot</option><option value="large">Bigger</option></select></label></div>
    <div class="ptBtns">${have.length ? '<button type="button" class="ptSave">💾 Save with its parts</button><span style="flex:1"></span>' : ''}<button type="button" class="ptCancel">Cancel</button><button type="button" class="ptAdd accent" disabled>Add part</button></div></div>`;
  document.body.appendChild(el);
  let pick = null;
  const close = () => el.remove();
  el.querySelector('.ptX').onclick = close;
  el.querySelector('.ptCancel').onclick = close;
  el.onclick = e => { if (e.target === el) close(); };
  el.querySelectorAll('.ptItem').forEach(b => b.onclick = () => {
    pick = b.dataset.id;
    el.querySelectorAll('.ptItem').forEach(x => x.classList.toggle('on', x === b));
    el.querySelector('.ptAdd').disabled = false;
  });
  el.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => { const p = findPart(b.dataset.edit); close(); if (p) editPart(p); });
  el.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { const p = findPart(b.dataset.del); if (p) removePart(p); const row = b.closest('.ptRow'); if (row.nextElementSibling?.classList.contains('ptClips')) row.nextElementSibling.remove(); row.remove(); toast('Part removed'); });
  // which animations show each part: one model can carry an axe for chopping and a load for carrying
  el.querySelectorAll('[data-clip]').forEach(b => b.onchange = () => {
    const clip = S.animClips[+b.dataset.clip];
    if (!clip) return;
    const cur = new Set(clipParts(root, clip) ?? partsOf(root).map(p => p.name));
    if (b.checked) cur.add(b.dataset.part); else cur.delete(b.dataset.part);
    S.mixer?.stopAllAction(); S.mixer?.uncacheClip(clip);
    setClipParts(root, S.animClips, clip, [...cur]);
    S.dirty = true;
  });
  el.querySelector('.ptSave')?.addEventListener('click', async () => {
    try { close(); const { saveModel } = await import('./persist.js'); const job = await saveModel({ label: 'Parts added in MeshForge' }); toast(`Saved as "${job.name || job.original_name}"`, 'ok'); }
    catch (e) { toast(e.message); }
  });
  el.querySelector('.ptAdd').onclick = async () => {
    const btn = el.querySelector('.ptAdd');
    btn.disabled = true; btn.textContent = 'Adding…';
    try {
      const r = await addPart({ model: pick, slot: el.querySelector('.ptSlot').value, size: el.querySelector('.ptSize').value });
      close();
      editPart(findPart(r.part));
      toast('Drag the arrows to place it; Turn and Size are in the bar', 'ok');
    } catch (e) { toast(e.message); btn.disabled = false; btn.textContent = 'Add part'; }
  };
}

function clipBoxes(root, part) {
  if (!S.animClips?.length) return '';
  return `<div class="ptClips"><span>Shown in</span>${S.animClips.map((c, i) => { const l = clipParts(root, c); return `<label><input type="checkbox" data-part="${esc(part.name)}" data-clip="${i}" ${!l || l.includes(part.name) ? 'checked' : ''}>${esc(c.name)}</label>`; }).join('')}</div>`;
}

// a camera-facing check for agents: where the part sits, in the model's own units
export function partInfo(part) {
  const root = S.currentModel;
  const p = root.worldToLocal(part.getWorldPosition(new THREE.Vector3()));
  const b = new THREE.Box3().setFromObject(part), s = b.getSize(new THREE.Vector3()).divideScalar(root.scale.x || 1);
  return { name: part.name, on: part.parent?.isBone ? part.parent.name : null, at: p.toArray().map(r3), size: s.toArray().map(r3) };
}
