// Saving what's in the viewer — an edited, rigged or animated model with all its clips — back
// into the library, and exporting it as a GLB.
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { S } from './state.js';
import { errText } from './util.js';
import { buildJobBar, jobsById, refreshJobs } from './library.js';
import { renderShots } from './shots.js';

/** The model as shown (rig, attachments, current pose reset) with every clip, as a GLB Blob. */
export function exportCurrentGlb() {
  const root = S.currentModel;
  if (!root) return Promise.reject(new Error('No model is open'));
  const prev = { pos: root.position.clone(), scale: root.scale.clone(), rotY: root.rotation.y };
  root.position.set(0, 0, 0); root.scale.setScalar(1); root.rotation.y = 0;
  // helpers that ride on bones (joint markers, rig handles) stay out of the file
  const helpers = [];
  root.traverse(o => { if (o.userData.bone || o.userData.helper) helpers.push(o); });
  helpers.forEach(h => h.parent?.remove(h));
  const restore = () => {
    root.position.copy(prev.pos); root.scale.copy(prev.scale); root.rotation.y = prev.rotY;
    helpers.forEach(h => (h.userData.bone || h.userData.helperParent)?.add(h));
  };
  // the rest pose goes in the file, whatever is playing
  const saved = [];
  root.traverse(o => { if (o.isBone && o.userData.restLocal) { saved.push([o, o.position.clone(), o.quaternion.clone(), o.scale.clone()]); const r = o.userData.restLocal; o.position.copy(r.p); o.quaternion.copy(r.q); o.scale.copy(r.s); } });
  const unpose = () => { for (const [o, p, q, s] of saved) { o.position.copy(p); o.quaternion.copy(q); o.scale.copy(s); } };
  // keep textures compact: colour maps without transparency go in as JPEG (GLTFExporter re-encodes
  // every image; as PNG a 2048px texture alone can be 8 MB+)
  const marked = [];
  root.traverse(o => {
    if (!o.isMesh) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (!m) continue;
      const opaque = !m.transparent && !(m.alphaTest > 0) && !m.alphaMap;
      for (const k of ['map', 'emissiveMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap']) {
        const t = m[k];
        if (!t || (k === 'map' && !opaque) || t.userData.mimeType === 'image/jpeg' || marked.some(([x]) => x === t)) continue;
        marked.push([t, t.userData.mimeType]); t.userData.mimeType = 'image/jpeg';
      }
    }
  });
  // userData would go into the file as glTF extras: keep MeshForge's working data (rest poses, shading
  // caches, helpers) out of it
  const stash = [];
  root.traverse(o => { stash.push([o, o.userData]); o.userData = {}; });
  const unmark = () => {
    marked.forEach(([t, prev]) => { if (prev === undefined) delete t.userData.mimeType; else t.userData.mimeType = prev; });
    stash.forEach(([o, u]) => { o.userData = u; });
  };
  return new Promise((resolve, reject) => {
    new GLTFExporter().parse(root, result => {
      unmark();
      unpose(); restore();
      resolve(new Blob([result], { type: 'model/gltf-binary' }));
    }, err => { unmark(); unpose(); restore(); reject(err instanceof Error ? err : new Error(String(err))); },
    { binary: true, animations: S.animClips.filter(c => c.tracks.length && !c.userData?.temporary) });  // the flex test stays out
  });
}

/**
 * Save the open model into the library.
 * opts: { name?, label?, asNew? } — by default a model saved from MeshForge before is saved over;
 * anything else (a generated or imported model) gets a new library entry, so nothing paid for is lost.
 * Returns the library job.
 */
export async function saveModel(opts = {}) {
  const root = S.currentModel;
  if (!root) throw new Error('No model is open');
  const cur = jobsById[S.shownJobId];
  const blob = await exportCurrentGlb();
  let job;
  const fd = new FormData();
  if (cur && cur.model === 'edit' && !opts.asNew) {
    fd.append('model_file', new File([blob], 'model.glb', { type: 'model/gltf-binary' }));
    const res = await fetch(`/api/jobs/${cur.id}/model`, { method: 'PUT', body: fd });
    if (!res.ok) throw new Error('Save failed: ' + await errText(res));
    job = await res.json();
    if (opts.name && opts.name !== cur.name) {
      const r2 = await fetch(`/api/jobs/${cur.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: opts.name }) });
      if (r2.ok) job = await r2.json();
    }
  } else {
    const base = (opts.name || (cur ? (cur.name || cur.original_name || 'model').replace(/\.(png|jpe?g|webp|gif|avif|glb)$/i, '') + ' (edited)' : 'model')).slice(0, 120);
    fd.append('model_file', new File([blob], 'model.glb', { type: 'model/gltf-binary' }));
    fd.append('name', base);
    fd.append('label', opts.label || 'Edited in MeshForge');
    if (cur) fd.append('source_job', cur.id);
    const res = await fetch('/api/import', { method: 'POST', body: fd });
    if (!res.ok) throw new Error('Save failed: ' + await errText(res));
    job = await res.json();
  }
  // a fresh thumbnail of the model as it is now
  try {
    const [[c]] = renderShots({ views: ['threeQuarter'], size: 256 });
    const png = await new Promise(r => c.toBlob(r, 'image/png'));
    if (png) {
      const t = new FormData(); t.append('thumbnail', png, 'thumbnail.png');
      const r3 = await fetch(`/api/jobs/${job.id}/thumbnail`, { method: 'POST', body: t });
      if (r3.ok) job = await r3.json();
    }
  } catch { /* the library makes one when the model is next opened */ }
  // the viewer already shows this model: point the library at it without reloading
  S.selectedJob = job.id;
  S.shownJobId = job.id;
  S.dirty = false;
  await refreshJobs();
  buildJobBar(jobsById[job.id] || job);
  try { (await import('./inspect.js')).refreshCounts(root, blob.size); } catch { /* stats are a nicety */ }
  return job;
}

export function markDirty() { S.dirty = true; }
