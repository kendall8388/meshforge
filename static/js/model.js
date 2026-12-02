// Loading, showing and disposing models in the viewer; the status banner.
import * as THREE from 'three';
import { S } from './state.js';
import { $ } from './util.js';
import { applyLighting, frontGroup, grid, loader, scene, shadowPlane } from './viewer.js';
import { applyPBRExtras, buildMapsPanel, updateStats } from './inspect.js';
import { playClip } from './anim.js';
import { collectMorphs, refreshAnimSel, resetEditor } from './editor.js';
import { closeModal } from './actions.js';
import { rememberRest } from './anim-import.js';

// Free the GPU buffers/textures of a model we're done with — without this,
// browsing the library leaks every model ever viewed into VRAM.
function disposeModel(root) {
  const TEX_SLOTS = ['map', 'normalMap', 'metalnessMap', 'roughnessMap', 'aoMap', 'emissiveMap',
    'alphaMap', 'bumpMap', 'displacementMap', 'lightMap'];
  root.traverse(o => {
    o.geometry?.dispose();
    o.userData.origGeo?.dispose();
    for (const g of Object.values(o.userData.shadeCache || {})) g.dispose();
    for (const m of Array.isArray(o.material) ? o.material : o.material ? [o.material] : []) {
      for (const k of TEX_SLOTS) m[k]?.dispose?.();
      for (const t of Object.values(m.userData._mapStash || {})) t?.dispose?.();
      m.dispose();
    }
  });
}

function clearViewer() {
  loadSeq++;  // cancel any in-flight load
  modelLoading = false;
  if (!$('modal').hidden) closeModal();
  resetEditor();
  if (S.currentModel) { scene.remove(S.currentModel); disposeModel(S.currentModel); S.currentModel = null; }
  S.mixer = null; S.activeAction = null; S.animClips = [];
  S.shownJobId = null;
  $('animBar').hidden = true;
  $('statsPanel').hidden = true;
  $('dlBar').style.display = 'none'; $('dlBar').innerHTML = '';
  if (!$('mapsPanel').hidden) buildMapsPanel();
  $('viewerEmpty').style.display = '';
}

// status pill at the top of the viewer: job progress, load progress, errors
function setBanner(text, kind) {  // kind: 'busy' | 'error' | null (hide)
  const st = $('viewerStatus');
  st.style.display = kind ? 'flex' : 'none';
  st.classList.toggle('err', kind === 'error');
  st.querySelector('.spinner').style.display = kind === 'busy' ? '' : 'none';
  $('statusText').textContent = kind === 'error' ? '⚠ ' + text : text;
}

let loadSeq = 0, modelLoading = false;
function showModel(url, onReady, job) {
  const seq = ++loadSeq;
  modelLoading = true;
  setBanner('Loading model…', 'busy');
  loader.load(url, gltf => {
    // a newer selection won the race — drop this one
    if (seq !== loadSeq) { disposeModel(gltf.scene); return; }
    modelLoading = false;
    setBanner(null, null);
    if (S.currentModel) { scene.remove(S.currentModel); disposeModel(S.currentModel); }
    S.currentModel = gltf.scene;
    rememberRest(S.currentModel);  // before any clip plays: retargeting needs the rest pose
    // normalize: center + scale to ~1.5 units. A rigged model is measured in its rest pose
    // (precise: skinned vertices), not by its raw geometry: Meshy's rigs keep the mesh lying in
    // centimetres under a 0.01-scaled, rotated armature, so the plain box was the wrong shape
    // and the model came out zoomed in.
    let skinned = false;
    S.currentModel.traverse(o => { if (o.isSkinnedMesh) skinned = true; });
    S.currentModel.updateMatrixWorld(true);  // bones first: skinned vertices are placed by them
    const box = new THREE.Box3().setFromObject(S.currentModel, skinned);
    const sizeV = box.getSize(new THREE.Vector3());
    const size = sizeV.length();
    const center = box.getCenter(new THREE.Vector3());
    const s = 1.8 / size; S.currentModel.scale.setScalar(s);
    S.currentModel.position.copy(center).multiplyScalar(-s);  // centre after scaling (scale applies about the origin)
    S.currentModel.updateMatrixWorld(true);
    const box2 = new THREE.Box3().setFromObject(S.currentModel, skinned);
    grid.position.y = box2.min.y - 0.02;
    shadowPlane.position.y = box2.min.y - 0.019;
    frontGroup.position.y = box2.min.y - 0.01;
    S.modelHeightUnits = sizeV.y;
    scene.add(S.currentModel);
    applyPBRExtras(job);
    applyLighting();
    // animation clips (rigged/animated models)
    S.mixer = null;
    S.activeAction = null;
    S.animClips = gltf.animations || [];
    const ab = document.getElementById('animBar');
    let hasBones = false;
    S.currentModel.traverse(o => { if (o.isBone) hasBones = true; });
    collectMorphs();
    if (S.animClips.length) {
      S.mixer = new THREE.AnimationMixer(S.currentModel);
      refreshAnimSel(0);
      playClip(0);
    } else refreshAnimSel(-1);
    ab.hidden = !(S.animClips.length || hasBones);
    resetEditor();
    updateStats(gltf, url, sizeV);
    if (!document.getElementById('mapsPanel').hidden) buildMapsPanel();
    document.getElementById('viewerEmpty').style.display = 'none';
    if (onReady) onReady();
  }, xhr => {
    if (seq === loadSeq && xhr.total)
      $('statusText').textContent = `Loading model… ${Math.round(100 * xhr.loaded / xhr.total)}%`;
  }, err => {
    if (seq !== loadSeq) return;
    modelLoading = false;
    S.shownJobId = null;  // allow clicking the job again to retry the load
    console.error('GLB load error', err);
    setBanner(`Couldn't load this model: ${err?.message || err}`, 'error');
  });
}

export { clearViewer, modelLoading, setBanner, showModel };
