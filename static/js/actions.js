// 3D-to-3D actions (rig / animate, remesh, retexture) and their dialog.
import { S } from './state.js';
import { $, errText, toast } from './util.js';
import { frontGroup } from './viewer.js';
import { creatureTemplates } from './generator-options.js';
import { cfg } from './generate.js';
import { refreshJobs } from './library.js';

// ---------- 3D-to-3D actions (rig / animate / retexture) ----------
let modalAction = null;
function openModal(title, desc, bodyHtml, onGo) {
  $('modalTitle').textContent = title;
  $('modalDesc').textContent = desc;
  $('modalBody').innerHTML = bodyHtml;
  modalAction = onGo;
  $('modalGo').disabled = false;
  $('modalGo').textContent = 'Start';  // callers may relabel it after opening
  $('modal').classList.remove('side');
  $('modal').hidden = false;
}
function closeModal() {
  $('modal').hidden = true;
  $('clipPreview') && ($('clipPreview').hidden = true);
  $('modal').classList.remove('side');
  frontGroup.visible = false;
  if (S.currentModel) S.currentModel.rotation.y = 0;  // undo facing preview
}
$('modalCancel').onclick = closeModal;
$('modal').onclick = e => { if (e.target.id === 'modal') closeModal(); };
$('modalGo').onclick = async () => {
  if (!modalAction) return;
  $('modalGo').disabled = true;
  try { await modalAction(); } finally { $('modalGo').disabled = false; }
};

async function derive(jobId, model, options) {
  const res = await fetch(`/api/jobs/${jobId}/derive`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, options }),
  });
  if (!res.ok) { toast('Failed to start: ' + await errText(res)); return; }
  S.selectedJob = (await res.json()).id;
  closeModal();
  await refreshJobs();
}

function openRigModal(j) {
  const lib = (cfg.animations_full?.length ? cfg.animations_full : cfg.animations) || [];
  const featured = new Set(cfg.animations.map(a => a.id));
  const cats = [...new Set(lib.map(a => a.category).filter(Boolean))].sort();
  const selClips = new Set();
  const mh = S.modelHeightUnits;
  const preHeight = mh > 0.5 && mh < 3 ? mh.toFixed(2) : '1.7';
  const heightHint = mh
    ? `Model measures ${mh.toFixed(2)} units tall — enter the character's real-world height.`
    : '';
  openModal('Rig / Animate',
    'Face the character toward the yellow FRONT arrow. Meshy includes humanoid clips. Hyper3D also rigs creatures and custom anatomy.',
    `<label class="mrow">Rigging service
       <select id="rigService"><option value="meshy">Meshy · Humanoid</option><option value="hyper">Hyper3D · Any body</option></select>
     </label>
     <div id="hyperPanel" hidden>
       <label class="mrow">Skeleton <select id="boneTemplate">
         ${Object.entries(creatureTemplates).map(([v, name]) => `<option value="${v}">${name}</option>`).join('')}
         <option value="custom">Custom anatomy</option>
       </select></label>
       <textarea hidden id="rigAnatomy" aria-label="Custom anatomy" placeholder="Four legs, two wings and a long jointed tail"></textarea>
       <label class="mrow">Skin weights <select id="rigSkin"><option value="shell">Shell · smooth</option><option value="core">Core · precise</option></select></label>
     </div>
     <div id="meshyHeight"><div class="mrow">Character height (m) <input type="number" id="rigHeight" value="${preHeight}" step="0.1" min="0.1"></div>
     <div style="font-size:11.5px;color:var(--muted)">${heightHint}</div></div>
     <div class="mrow">Facing
       <select id="rigFacing">
         <option value="0">faces the arrow already</option>
         <option value="90">rotate 90°</option>
         <option value="180">rotate 180°</option>
         <option value="270">rotate 270°</option>
       </select>
     </div>
     <div style="font-size:11.5px;color:var(--muted)">Rotation previews live in the viewer and is baked in before rigging.</div>
     <div id="meshyClips">
     <div style="font-size:12px;color:var(--muted);margin-top:8px">Animation clips (optional, +$0.12 each) — hover a clip to preview:</div>
     <div class="clipTools">
       <input type="text" id="clipSearch" placeholder="Search ${lib.length} clips…">
       <select id="clipCat"><option value="">All categories</option>
         ${cats.map(c => `<option>${c}</option>`).join('')}</select>
     </div>
     <div id="clipPreview" hidden><img id="clipPreviewImg" alt=""></div>
     <div id="clipList"></div></div>`,
    async () => {
      const ids = [...selClips];
      const options = { height_meters: parseFloat($('rigHeight').value) || 1.7 };
      const yaw = parseInt($('rigFacing').value);
      if (yaw) options.facing_yaw = yaw;
      if ($('rigService').value === 'hyper') {
        const template = $('boneTemplate').value, anatomy = $('rigAnatomy').value.trim();
        if (template === 'custom' && !anatomy) return toast('Describe the anatomy first');
        return derive(j.id, 'hyper-rig', { template, skinning: $('rigSkin').value, facing_yaw: yaw,
          ...(template === 'custom' ? { anatomy } : {}) });
      }
      if (ids.length) options.animation_action_ids = ids;
      await derive(j.id, ids.length ? 'meshy-rig-anim' : 'meshy-rig', options);
    });
  $('modal').classList.add('side');
  frontGroup.visible = true;
  $('rigFacing').onchange = e => {
    if (S.currentModel) S.currentModel.rotation.y = parseInt(e.target.value) * Math.PI / 180;
  };
  const cost = () => {
    const n = $('rigService').value === 'hyper' ? 0 : selClips.size;
    if (cfg.mock) { $('modalCost').textContent = 'Demo · sample model only'; return; }
    $('modalCost').textContent = `Estimated cost: $${(0.20 + 0.12 * n).toFixed(2)}`
      + (n ? ` ($0.20 rig + ${n} clip${n > 1 ? 's' : ''} × $0.12)` : ' (rig only)');
  };
  const renderClips = () => {
    hidePreview();  // the rows are about to be replaced
    const q = $('clipSearch').value.trim().toLowerCase();
    const cat = $('clipCat').value;
    let items = lib.filter(a => (!cat || a.category === cat)
      && (!q || a.label.toLowerCase().includes(q)));
    if (!q && !cat) items = [...items].sort((a, b) =>
      (featured.has(b.id) - featured.has(a.id)) || (a.id - b.id));
    const shown = items.slice(0, 250);
    $('clipList').innerHTML = shown.map(a => `
      <label class="clipRow" data-gif="${a.gif || ''}">
        <input type="checkbox" value="${a.id}" ${selClips.has(a.id) ? 'checked' : ''}>
        <span class="cl">${a.label}</span>
        <span class="cc">${!q && !cat && featured.has(a.id) ? '★ popular' : (a.category || '')}</span>
      </label>`).join('')
      + (items.length > shown.length
        ? `<div class="clipMore">…${items.length - shown.length} more — refine your search</div>` : '');
    $('clipList').querySelectorAll('input').forEach(cb => cb.onchange = () => {
      cb.checked ? selClips.add(parseInt(cb.value)) : selClips.delete(parseInt(cb.value));
      cost();
    });
    $('clipList').querySelectorAll('.clipRow').forEach(r => {
      r.onmouseenter = () => showPreview(r);
    });
  };
  // The preview floats beside the dialog, level with the hovered row. (It used to sit above the
  // list, so showing it pushed the list down under the pointer: a different row got hovered, the
  // preview swapped, and the dialog jumped about.) It appears once its GIF has loaded.
  const pv = $('clipPreview'), pvImg = $('clipPreviewImg');
  let pvRow = null;
  const placePreview = () => {
    if (!pvRow || !pvRow.isConnected) return;
    const box = $('modalBox').getBoundingClientRect(), row = pvRow.getBoundingClientRect();
    const w = pv.offsetWidth || 150, h = pv.offsetHeight || 150;
    const left = box.left - w - 10 >= 8 ? box.left - w - 10 : Math.min(box.right + 10, innerWidth - w - 8);
    pv.style.left = `${left}px`;
    pv.style.top = `${Math.max(8, Math.min(innerHeight - h - 8, row.top + row.height / 2 - h / 2))}px`;
  };
  function showPreview(r) {
    pvRow = r;
    if (!r.dataset.gif) { pv.hidden = true; return; }
    if (pvImg.getAttribute('src') === r.dataset.gif && pvImg.complete && pvImg.naturalWidth) { pv.hidden = false; placePreview(); return; }
    pv.hidden = true;
    pvImg.onload = () => { if (pvRow === r) { pv.hidden = false; placePreview(); } };
    pvImg.onerror = () => { if (pvRow === r) pv.hidden = true; };
    pvImg.src = r.dataset.gif;
  }
  const hidePreview = () => { pvRow = null; pv.hidden = true; };
  $('clipSearch').oninput = renderClips;
  $('clipCat').onchange = renderClips;
  $('clipList').onmouseleave = hidePreview;
  $('rigService').onchange = () => {
    const hyper = $('rigService').value === 'hyper';
    $('hyperPanel').hidden = !hyper;
    $('meshyHeight').hidden = $('meshyClips').hidden = hyper;
    hidePreview();
    cost();
  };
  $('boneTemplate').onchange = () => { $('rigAnatomy').hidden = $('boneTemplate').value !== 'custom'; };
  $('clipList').onscroll = hidePreview;
  renderClips();
  cost();
}

// ---------- free reduce / remesh: shown in the viewer first, kept as a copy or discarded ----------
const fmt = n => n.toLocaleString('en-US');
const baseName = j => (j.name || j.original_name || 'model').replace(/\.(png|jpe?g|webp|gif|avif|glb)$/i, '').replace(/ \((\d+k tris|remeshed[^)]*)\)$/, '');
async function viewerChanged() {
  (await import('./viewer.js')).applyLighting();  // rebuild the viewer's shading variants
  (await import('./inspect.js')).refreshCounts(S.currentModel);
}
async function animUiReset() {
  const { refreshAnimSel } = await import('./editor.js');
  const has = S.animClips?.length;
  if (has) { (await import('./anim.js')).playClip(0); refreshAnimSel(0); } else refreshAnimSel(-1);
  $('animBar').hidden = !has && !S.mixer;
}
async function saveCopy(name, label) {
  const { saveModel } = await import('./persist.js');
  return saveModel({ name, label, asNew: true });
}

/** Free reduce with a preview: resolves with the kept library job, or null if discarded. */
async function previewReduce(j, { triangles = 0, maxTexture = 0 } = {}) {
  const { reduceModel } = await import('./simplify.js');
  const { busy } = await import('./busy.js');
  const b = busy('Reducing');
  let r;
  try { r = await reduceModel({ triangles, maxTexture, onProgress: (p, l) => b.set(p, l) }); } finally { b.done(); }
  await viewerChanged();
  const k = Math.max(1, Math.round(r.after / 1000));
  const bits = [];
  if (triangles) bits.push(`${fmt(r.before)} → ${fmt(r.after)} triangles`);
  if (r.textures) bits.push(`texture${r.textures > 1 ? 's' : ''} scaled to ${maxTexture}px`);
  const { showPreview } = await import('./preview.js');
  return new Promise(resolve => {
    showPreview({
      title: 'Reduced: check it, then keep or discard',
      detail: bits.join(' · '),
      note: r.seams ? 'Some texture seams were merged to reach this count; look over the texture where pieces meet.' : '',
      onKeep: async () => {
        r.commit();
        const job = await saveCopy(triangles ? `${baseName(j)} (${k}k tris)` : `${baseName(j)} (${maxTexture}px)`, 'Reduced in MeshForge');
        toast(`Saved as "${job.name}"`, 'ok');
        resolve(job);
      },
      onDiscard: () => { r.undo(); S.dirty = false; viewerChanged(); resolve(null); },
    });
  });
}

/** Free remesh with a preview (even topology, new UVs, texture baked). */
async function previewRemesh(j, { triangles = 30000, quads = 0, even = false, texSize = 2048 } = {}) {
  const { remeshModel } = await import('./retopo.js');
  const { busy } = await import('./busy.js');
  const b = busy('Rebuilding the surface');
  let r;
  try { r = await remeshModel({ triangles, quads, even, texSize, onProgress: (p, l) => b.set(p, l) }); } finally { b.done(); }
  await viewerChanged(); await animUiReset();
  const { showPreview } = await import('./preview.js');
  return new Promise(resolve => {
    showPreview({
      title: 'Remeshed: check it, then keep or discard',
      detail: r.quads
        ? `${fmt(r.before)} triangles → ${fmt(r.quads)} quads${r.adaptive ? ' sized to the shape' : ''} · new UVs · ${r.texSize}px texture baked`
        : `${fmt(r.before)} → ${fmt(r.after)} even triangles · new UVs · ${r.texSize}px texture baked`,
      note: [r.source === 'voxels' ? 'Parts of this model are too thin or tangled for quads directly, so its surface was rebuilt first: very thin gaps (between fingers, under a brim) may close.' : '',
        r.wasRigged ? 'The rig and its animations were left out (they belong to the old surface): rig the new mesh after keeping it.' : ''].filter(Boolean).join(' '),
      onKeep: async () => {
        r.commit();
        const job = await saveCopy(r.quads ? `${baseName(j)} (quads ${Math.max(1, Math.round(r.quads / 1000))}k)` : `${baseName(j)} (remeshed ${Math.max(1, Math.round(r.after / 1000))}k)`, r.quads ? 'Quad remeshed in MeshForge' : 'Remeshed in MeshForge');
        toast(`Saved as "${job.name}"`, 'ok');
        resolve(job);
      },
      onDiscard: () => { r.undo(); S.dirty = false; viewerChanged(); animUiReset(); resolve(null); },
    });
  });
}

function openRemeshModal(j) {
  const shown = S.currentModel && S.shownJobId === j.id;
  let tris = 0, texPx = 0;
  if (shown) {
    S.currentModel.traverse(o => {
      if (!o.isMesh || o.userData.helper) return;
      const g = o.userData.origGeo || o.geometry;
      tris += Math.round((g.index ? g.index.count : g.attributes.position.count) / 3);
      for (const m of [].concat(o.material)) { const im = m?.map?.image; if (im) texPx = Math.max(texPx, im.width || 0, im.height || 0); }
    });
  }
  const presets = [[80000, 'High (80k)'], [40000, 'Medium (40k), good for rigging'], [15000, 'Game (15k)'], [5000, 'Low (5k)']].filter(([n]) => !tris || n < tris * 0.95);
  const def = presets.find(([n]) => n === 40000)?.[0] || presets[0]?.[0] || 20000;
  const texOpts = [[0, 'Keep as is'], [2048, '2048 px'], [1024, '1024 px'], [512, '512 px']].filter(([n]) => !n || !texPx || n < texPx);
  const rmPresets = {
    tris: [[60000, 'Detailed (60k)', 0], [30000, 'Medium (30k), good for rigging', 1], [12000, 'Game (12k)', 0], [5000, 'Low (5k)', 0]],
    quads: [[25000, 'Detailed (25k)', 0], [12000, 'Medium (12k), good for rigging', 1], [5000, 'Game (5k)', 0], [2000, 'Low (2k)', 0]],
  };
  const rmNotes = {
    quads: 'Lays clean quads over the surface that follow its shape (rings around arms, legs and fingers, like a hand retopo; Instant Meshes, run on this device), unwraps fresh UVs and bakes the original colours onto them. Quads are smaller where the shape needs them (fingers, face, ears) and larger on broad areas. The GLB stores each quad as two triangles; <b>OBJ — quads</b> in ⬇ Downloads gives you the quads back exactly. A rig has to be redone.',
    tris: 'Rebuilds the whole surface as one clean, even triangle mesh (like a voxel remesh in Blender), unwraps fresh UVs and bakes the original colours onto them. Fine details narrower than a triangle soften, and a rig has to be redone.',
  };
  let rtKind = 'quads';
  openModal('Remesh',
    'Make the model lighter or rebuild its surface. Both free options run on this device in the background, show the result first, and save a copy only if you keep it.',
    `<div class="seg" id="rmWho" role="radiogroup" aria-label="Remesh with">
       <button data-v="free" class="on">Reduce (free)</button><button data-v="retopo">Remesh (free)</button><button data-v="meshy">Meshy</button>
     </div>
     <div id="rmFree">
       <div class="rmNote">${tris ? `Now: <b>${fmt(tris)}</b> triangles${texPx ? `, ${texPx} px texture` : ''}. ` : ''}Collapses the edges that change the shape least. UVs, textures, rig weights and animations all carry over, so nothing is re-baked.</div>
       <div class="mrow">Triangles <select id="rmPreset">${presets.map(([n, l]) => `<option value="${n}" ${n === def ? 'selected' : ''}>${l}</option>`).join('')}<option value="custom">Custom…</option><option value="0">Keep (texture only)</option></select></div>
       <div class="mrow" id="rmCustomRow" hidden>Custom count <input type="number" id="rmCustom" value="${def}" step="1000" min="500"></div>
       <div class="mrow">Texture <select id="rmTex">${texOpts.map(([n, l]) => `<option value="${n}" ${texPx > 2048 && n === 2048 ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
     </div>
     <div id="rmRetopo" hidden>
       <div class="seg" id="rmRtKind" role="radiogroup" aria-label="Faces"><button data-v="quads" class="on">Quads</button><button data-v="tris">Triangles</button></div>
       <div class="rmNote" id="rmRtNote"></div>
       <div class="mrow"><span id="rmRtLabel">Quads</span> <select id="rmRtCount"></select></div>
       <div class="mrow" id="rmRtSpreadRow">Quad size <select id="rmRtSpread"><option value="fit" selected>Fit the shape (small on fingers and face)</option><option value="even">Even everywhere</option></select></div>
       <div class="mrow">Texture <select id="rmRtTex"><option value="1024">1024 px</option><option value="2048" selected>2048 px</option><option value="4096">4096 px (slow)</option></select></div>
     </div>
     <div id="rmMeshy" hidden>
       <div class="rmNote">Meshy rebuilds the surface as even quads (or decimates to a budget) on its servers and re-projects the texture. Runs on your fal key.</div>
       <div class="mrow">Topology
         <select id="rmTopo">
           <option value="quad" selected>quad (retopo)</option>
           <option value="triangle">triangle (decimate)</option>
         </select>
       </div>
       <div class="mrow">Target polycount <input type="number" id="rmCount" value="30000" step="1000" min="100"></div>
     </div>
     ${shown ? '' : '<div class="rmNote" style="color:var(--err)">Open this model in the viewer first for the free options.</div>'}`,
    async () => {
      const who = $('rmWho').querySelector('button.on').dataset.v;
      if (who === 'meshy') {
        await derive(j.id, 'meshy-remesh', { topology: $('rmTopo').value, target_polycount: parseInt($('rmCount').value) || 30000 });
        return;
      }
      if (!shown) { toast('Open this model in the viewer first'); return; }
      closeModal();
      try {
        if (who === 'free') {
          const t = $('rmPreset').value === 'custom' ? parseInt($('rmCustom').value) : parseInt($('rmPreset').value);
          await previewReduce(j, { triangles: t || 0, maxTexture: parseInt($('rmTex').value) || 0 });
        } else {
          const n = parseInt($('rmRtCount').value), quads = rtKind === 'quads';
          await previewRemesh(j, { ...(quads ? { quads: n, even: $('rmRtSpread').value === 'even' } : { triangles: n }), texSize: parseInt($('rmRtTex').value) });
        }
      } catch (e) { toast((who === 'free' ? 'Reduce' : 'Remesh') + ' failed: ' + e.message); }
    });
  const pick = v => {
    $('rmWho').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
    $('rmFree').hidden = v !== 'free'; $('rmRetopo').hidden = v !== 'retopo'; $('rmMeshy').hidden = v !== 'meshy';
    $('modalCost').textContent = v === 'meshy' ? 'Estimated cost: $0.20' : 'Free · runs on this device';
    $('modalGo').textContent = v === 'meshy' ? 'Start' : 'Preview';
  };
  $('rmWho').querySelectorAll('button').forEach(b => { b.onclick = () => pick(b.dataset.v); });
  $('rmPreset').onchange = () => { $('rmCustomRow').hidden = $('rmPreset').value !== 'custom'; };
  const kind = v => {
    rtKind = v;
    $('rmRtKind').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
    $('rmRtNote').innerHTML = rmNotes[v];
    $('rmRtLabel').textContent = v === 'quads' ? 'Quads' : 'Triangles';
    $('rmRtSpreadRow').hidden = v !== 'quads';
    $('rmRtCount').innerHTML = rmPresets[v].map(([n, l, on]) => `<option value="${n}" ${on ? 'selected' : ''}>${l}</option>`).join('');
  };
  $('rmRtKind').querySelectorAll('button').forEach(b => { b.onclick = () => kind(b.dataset.v); });
  kind('quads');
  pick('free');
}

function openRetexModal(j) {
  openModal('Retexture',
    'Create a retextured copy from a prompt or your own artwork.',
    `<label class="mrow">Source <select id="styleMode"><option value="text">Meshy 5 · Text</option>
       <option value="image">Meshy N1 · Reference image</option></select></label>
     <div id="styleImage" hidden>
       <label class="mrow">Artwork <input id="styleFile" type="file" accept="image/jpeg,image/png,image/webp"></label>
       <label class="opt"><input type="checkbox" id="originalUV" checked> Keep original UVs</label>
       <div class="hint">Use a PNG, JPEG or WebP front view. Meshy N1 creates a 2K base color texture.</div>
     </div>
     <div id="styleText"><textarea id="retexPrompt" placeholder="e.g. weathered bronze statue, verdigris patina&#10;or: pastel low-poly toy style"></textarea>
     <div class="mrow"><label class="opt" style="margin:0"><input type="checkbox" id="retexPbr"> PBR materials</label></div></div>`,
    async () => {
      if ($('styleMode').value === 'image') {
        const file = $('styleFile').files[0];
        if (!file) return toast('Add a reference image first');
        const data = new FormData();
        data.append('style', file);
        data.append('original_uv', String($('originalUV').checked));
        const res = await fetch('/api/jobs/' + j.id + '/style', { method: 'POST', body: data });
        if (!res.ok) return toast('Could not start retexturing. ' + await errText(res));
        S.selectedJob = (await res.json()).id;
        closeModal();
        return refreshJobs();
      }
      const prompt = $('retexPrompt').value.trim();
      if (!prompt) { toast('Describe the texture style first'); return; }
      await derive(j.id, 'meshy-retexture', { text_style_prompt: prompt, pbr: $('retexPbr').checked });
    });
  $('styleMode').onchange = () => {
    $('styleText').hidden = $('styleMode').value === 'image';
    $('styleImage').hidden = !$('styleText').hidden;
  };
  $('modalCost').textContent = cfg.mock ? 'Demo · sample model only' : 'Estimated cost · $0.30';
}

export { closeModal, openModal, openRemeshModal, openRetexModal, openRigModal, previewReduce, previewRemesh };
