// Library list (search, rename, delete, retry), downloads, GLB import, thumbnails.
import { S } from './state.js';
import { $, ago, confirmDlg, errText, esc, money, toast } from './util.js';
import { camera, renderer, scene } from './viewer.js';
import { clearViewer, modelLoading, setBanner, showModel } from './model.js';
import { refreshBalance } from './header.js';
import { IMAGE_RE, cfg, conceptSpend, setImages } from './generate.js';
import { openRemeshModal, openRetexModal, openRigModal } from './actions.js';
import { CAPTURE_ITEMS, EXPORT_ITEMS } from './export.js';
import { openSpriteDialog } from './sprites.js';

// banner for the selected job: progress while running, error if it failed
function updateJobBanner(j) {
  if (!j) { if (!modelLoading) setBanner(null, null); return; }
  if (j.status === 'queued' || j.status === 'generating') setBanner(j.message, 'busy');
  else if (j.status === 'failed') setBanner(j.message, 'error');
  else if (!modelLoading) setBanner(null, null);
}

const jobName = j => j.name || j.original_name || j.id;
let jobsById = {}, renamingId = null;

// swap a row's name for an input; Enter/blur saves, Esc cancels, empty restores the original name
function startRename(d, j) {
  renamingId = j.id;
  const input = document.createElement('input');
  input.className = 'nameInput';
  input.value = jobName(j);
  input.maxLength = 120;
  input.setAttribute('aria-label', 'New name (leave empty to restore the original)');
  d.querySelector('.name').replaceWith(input);
  input.focus();
  const dot = input.value.lastIndexOf('.');
  input.setSelectionRange(0, dot > 0 ? dot : input.value.length);  // select the stem, not ".png"
  let finished = false;
  const finish = async save => {
    if (finished) return;
    finished = true;
    const val = input.value.trim();
    if (save && val !== jobName(j)) {
      const res = await fetch(`/api/jobs/${j.id}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: val }),
      });
      if (!res.ok) toast('Rename failed: ' + await errText(res));
    }
    renamingId = null;
    refreshJobs._sig = null;
    await refreshJobs();
    $('jobList').querySelector(`.job[data-id="${j.id}"]`)?.focus();
  };
  input.onkeydown = e => {
    e.stopPropagation();  // keep row/global shortcuts out of the text box
    if (e.key === 'Enter') finish(true);
    else if (e.key === 'Escape') finish(false);
  };
  input.onblur = () => finish(true);
  input.onclick = e => e.stopPropagation();
}

const openGroups = new Set();  // library rows whose versions are unfolded
async function refreshJobs() {
  clearTimeout(refreshJobs._t);
  let jobsList;
  try {
    const res = await fetch('/api/jobs');
    if (!res.ok) throw new Error(res.status);
    jobsList = await res.json();
  } catch {
    // server restarting / stopped — keep what's on screen and try again
    refreshJobs._t = setTimeout(refreshJobs, 5000);
    return;
  }
  jobsById = Object.fromEntries(jobsList.map(j => [j.id, j]));
  S.libReady = true;
  const active =jobsList.some(j => j.status === 'queued' || j.status === 'generating');
  refreshJobs._t = setTimeout(refreshJobs, active ? 2500 : 10000);
  // a paid run just finished → the wallet changed (fal's ledger lags a little)
  const doneCount = jobsList.filter(j => j.status === 'done').length;
  if (refreshJobs._done !== undefined && doneCount > refreshJobs._done) setTimeout(() => refreshBalance(true), 5000);
  refreshJobs._done = doneCount;
  if (renamingId) return;  // don't rebuild the list under an open rename box
  if (S.selectedJob && !jobsList.some(j => j.id === S.selectedJob)) S.selectedJob = null;
  // skip the rebuild when nothing visible changed — avoids thumbnail flicker and lost hover/focus.
  // The minute bucket keeps "5m ago" labels fresh.
  const query = $('libSearch').value.trim().toLowerCase();
  // versions: copies made from a model (reduced, remeshed, rigged, edited) sit under it, folded
  const rootOf = j => { let r = j, guard = 0; while (r.source_job && jobsById[r.source_job] && guard++ < 50) r = jobsById[r.source_job]; return r; };
  const kids = new Map();
  for (const j of jobsList) { const r = rootOf(j); if (r !== j) { if (!kids.has(r.id)) kids.set(r.id, []); kids.get(r.id).push(j); } }
  const selRoot = S.selectedJob && jobsById[S.selectedJob] ? rootOf(jobsById[S.selectedJob]) : null;
  if (selRoot && selRoot.id !== S.selectedJob) openGroups.add(selRoot.id);
  const sig = JSON.stringify([jobsList, S.selectedJob, query, conceptSpend, Math.floor(Date.now() / 60000), [...openGroups]]);
  if (sig === refreshJobs._sig) return;
  refreshJobs._sig = sig;
  const focusedId = document.activeElement?.closest?.('.job')?.dataset.id;

  const wrap = $('jobList'); wrap.innerHTML = '';
  $('libSearch').hidden = jobsList.length < 6 && !query;
  const shown = query ? jobsList.filter(j =>
    `${jobName(j)} ${j.original_name || ''} ${j.model_label}`.toLowerCase().includes(query))
    : jobsList.filter(j => rootOf(j) === j).flatMap(j => [j, ...(kids.get(j.id) || [])]);
  $('emptyLib').style.display = shown.length ? 'none' : 'block';
  $('emptyLib').textContent = jobsList.length ? `No matches for "${query}"` : 'No generations yet';
  const runs = jobsList.filter(j => j.status === 'done').reduce((s, j) => s + (j.est_cost_usd || 0), 0);
  const spent = runs + conceptSpend;
  $('spend').hidden = !spent;
  $('spend').textContent = `≈ ${money(spent)} spent on models and motion` +
    (conceptSpend ? ` + concept images` : '');
  $('spend').title = `3D runs ~${money(runs)}` + (conceptSpend ? ` · concept images ~${money(conceptSpend)}` : '') +
    ' — estimated from list prices; check your fal.ai dashboard for exact billing';
  // the selected job drives the banner/viewer even when filtered out of the list
  const selJ = jobsList.find(j => j.id === S.selectedJob);
  if (selJ) {
    updateJobBanner(selJ);
    if (selJ.status === 'done' && (selJ.files?.glb || selJ.files?.source_fbx)) selectJobView(selJ);
  }
  for (const j of shown) {
    const busy = j.status === 'queued' || j.status === 'generating';
    const d = document.createElement('div');
    const root = query ? j : rootOf(j), child = root !== j, n = query ? 0 : (kids.get(j.id) || []).length;
    d.className = 'job' + (j.id === S.selectedJob ? ' sel' : '') + (child ? ' child' : '');
    if (child && !openGroups.has(root.id)) d.hidden = true;
    d.dataset.id = j.id;
    d.tabIndex = 0;
    d.setAttribute('role', 'button');
    const thumbSrc = j.files?.thumbnail
      ? `/api/jobs/${j.id}/file/${j.files.thumbnail}`
      : j.input_image && !j.input_image.endsWith('.glb') ? `/api/jobs/${j.id}/file/${j.input_image}` : '';
    const name = jobName(j);
    const sub = j.status === 'done' ? ago(j.created_at) : j.status === 'failed' ? 'failed' : j.message;
    d.title = [name, j.name && j.original_name && j.name !== j.original_name ? `from ${j.original_name}` : '',
      j.model_label,
      j.est_cost_usd ? `~${money(j.est_cost_usd)}` : '',
      new Date(j.created_at * 1000).toLocaleString(),
      j.status === 'failed' ? '⚠ ' + j.message : ''].filter(Boolean).join('\n');
    d.innerHTML = `
      <span class="dot ${j.status}"></span>
      <img class="thumb" ${thumbSrc ? `src="${thumbSrc}"` : ''} alt="">
      <div class="meta">
        <div class="name">${esc(name)}</div>
        <div class="sub">${esc(j.model_label)} · ${esc(sub)}</div>
      </div>
      ${j.status === 'failed' ? `<button class="retry" title="Retry — runs the job again (billed)" aria-label="Retry ${esc(name)}">↻</button>` : ''}
      ${n ? `<button class="ver" title="${n} version${n > 1 ? 's' : ''} made from this model" aria-expanded="${openGroups.has(j.id)}">${n} ${openGroups.has(j.id) ? '▴' : '▾'}</button>` : ''}
      <button class="ren" title="Rename (F2)" aria-label="Rename ${esc(name)}">✎</button>
      <button class="del" title="Delete" aria-label="Delete ${esc(name)}">✕</button>`;
    d.querySelector('.thumb').onerror = e => { e.target.style.visibility = 'hidden'; };  // not an attribute: CSP-safe
    d.querySelector('.ren').onclick = () => startRename(d, j);
    d.querySelector('.ver')?.addEventListener('click', () => { if (openGroups.has(j.id)) openGroups.delete(j.id); else openGroups.add(j.id); refreshJobs._sig = null; refreshJobs(); });
    d.querySelector('.name').ondblclick = () => startRename(d, j);
    d.onclick = e => {
      if (e.target.closest('button')) return;
      S.selectedJob = j.id;
      document.querySelectorAll('.job').forEach(x => x.classList.remove('sel'));
      d.classList.add('sel');
      updateJobBanner(j);
      if (j.status === 'done' && (j.files?.glb || j.files?.source_fbx)) selectJobView(j);
    };
    d.onkeydown = e => {
      if (e.target !== d) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); d.click(); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        (e.key === 'ArrowDown' ? d.nextElementSibling : d.previousElementSibling)?.focus();
      } else if (e.key === 'Delete') d.querySelector('.del').click();
      else if (e.key === 'F2') { e.preventDefault(); startRename(d, j); }
    };
    d.querySelector('.retry')?.addEventListener('click', async () => {
      const cost = cfg.mock ? 'mock mode, free' : `~${money(j.est_cost_usd || 0)}`;
      if (!await confirmDlg('Retry this job?', `Runs "${name}" through ${j.model_label} again (${cost}).`, { ok: 'Retry' })) return;
      const res = await fetch(`/api/jobs/${j.id}/retry`, { method: 'POST' });
      if (!res.ok) return toast('Retry failed: ' + await errText(res));
      S.selectedJob = j.id;
      refreshJobs();
    });
    d.querySelector('.del').onclick = async () => {
      const warn = busy ? '\n\nIt is still generating — fal.ai will still bill for the run.' : '';
      if (!await confirmDlg('Delete this model?',
        `"${name}" (${j.model_label}) and all its files will be removed. This can't be undone.${warn}`,
        { ok: 'Delete', danger: true })) return;
      const res = await fetch(`/api/jobs/${j.id}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 404) return toast('Delete failed: ' + await errText(res));
      if (S.selectedJob === j.id) { S.selectedJob = null; updateJobBanner(null); }
      if (S.shownJobId === j.id) clearViewer();
      toast(`Deleted "${name}"`, 'ok');
      refreshJobs();
    };
    wrap.appendChild(d);
  }
  if (focusedId) wrap.querySelector(`.job[data-id="${focusedId}"]`)?.focus();
}
$('libSearch').addEventListener('input', () => refreshJobs());

function fileLabel(key, filename, j) {
  const ext = (filename.split('.').pop() || '').toUpperCase();
  return `${fileBase(key, j)} (${ext})`;
}
// Friendly download name, e.g. "temple_snake - Meshy 6", "goblin - Meshy Rig + Animate - Clip Walk"
// (the server appends the real extension).
function downloadName(key, j) {
  const stem = jobName(j).replace(/\.(png|jpe?g|webp|gif|avif|glb)$/i, '');
  const model = (j.model_label || '').replace(/\s*\([^)]*\)\s*$/, '');  // "TRELLIS 2 (Microsoft)" → "TRELLIS 2"
  const part = fileBase(key, j);
  return [stem, model === 'Imported' ? '' : model, part === 'Model' ? '' : part.replace(/:\s*/, ' ')]
    .filter(Boolean).join(' - ');
}
function fileBase(key, j) {
  const k = key.replace(/_\d+$/, '');  // strip dedupe suffix; format comes from the real extension
  let base;
  const clip = k.match(/^animations_(\d+)/);
  if (key === 'glb' && j.options?.animate) base = 'Animated model';
  else if (k === 'glb' || k === 'file' || k === 'model' || /^model(_urls)?/.test(k)) base = 'Model';
  else if (key.startsWith('motion_')) base = 'Hunyuan Motion ' + key.slice(-5);
  else if (/^rigged_character/.test(k)) base = 'Rigged character';
  else if (clip) {
    const ids = j.options?.animation_action_ids || [];
    const lib = (cfg.animations_full?.length ? cfg.animations_full : cfg.animations) || [];
    const lbl = lib.find(a => a.id === ids[+clip[1]])?.label;
    base = 'Clip: ' + (lbl || `#${+clip[1] + 1}`);
  }
  else if (/^basic_animations_/.test(k)) base = 'Bonus: ' + k.replace(/^basic_animations_/, '').replace(/_/g, ' ');
  else if (/^tex_/.test(k)) base = 'Map: ' + (k.replace(/^tex_/, '').replace(/_/g, ' ') || 'texture');
  else base = k.replace(/_/g, ' ');
  return base;
}

document.addEventListener('click', e => {
  const menu = document.getElementById('dlMenu');
  if (menu && !menu.hidden && !e.target.closest('#dlMenuWrap')) menu.hidden = true;
});

// Tripo can return only an FBX. Keep that file even when a local conversion fails.
// Only convert the selected result, once, and never replace an existing GLB.
const converting = new Set();
async function convertFbx(j) {
  if (converting.has(j.id)) return;
  converting.add(j.id);
  setBanner('Converting FBX for the viewer…', 'busy');
  const url = '/api/jobs/' + j.id + '/file/' + j.files.source_fbx;
  let blob;
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error('FBX unavailable');
    blob = await res.blob();
    const { FBXLoader } = await import('three/addons/loaders/FBXLoader.js');
    const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
    const { LoadingManager } = await import('three');
    const manager = new LoadingManager();
    // Import embedded textures only. Ignore links to external disk paths.
    manager.setURLModifier(u => /^(blob:|data:)/.test(u) ? u : 'data:,');
    let loaded;
    const images = new Promise(resolve => { loaded = resolve; });
    manager.onLoad = loaded;
    manager.itemStart('fbx');
    const root = new FBXLoader(manager).parse(await blob.arrayBuffer(), '');
    manager.itemEnd('fbx');
    await images;
    const data = await new GLTFExporter().parseAsync(root, { binary: true, animations: root.animations });
    const fd = new FormData();
    fd.append('model_file', new Blob([data], { type: 'model/gltf-binary' }), 'model.glb');
    const put = await fetch('/api/jobs/' + j.id + '/model', { method: 'PUT', body: fd });
    if (!put.ok) throw new Error(await errText(put));
    await refreshJobs();
  } catch (error) {
    if (S.selectedJob !== j.id) return;
    setBanner('FBX preview unavailable. The original is saved in your library.', 'error');
    if (blob && await confirmDlg('Download original FBX?', 'Conversion failed. ' + error.message, { ok: 'Download' })) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'tripo.fbx'; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    }
  } finally { converting.delete(j.id); }
}

function selectJobView(j) {
  if (!j.files.glb && j.files.source_fbx) return convertFbx(j);
  if (S.shownJobId === j.id) return;
  if (!$('spriteDlg').hidden) return;  // the sprite dialog is using the model; picked up again when it closes
  S.shownJobId = j.id;
  showModel(`/api/jobs/${j.id}/file/${j.files.glb}`, () => {
    if (!j.files.thumbnail) captureThumbnail(j.id);
  }, j);
  buildJobBar(j);
}
// the downloads menu and actions under the viewer, for the job shown
function buildJobBar(j) {
  const bar = $('dlBar'); bar.style.display = 'flex'; bar.innerHTML = '';
  const entries = Object.entries(j.files).filter(([k]) => k !== 'thumbnail');
  const wrap = document.createElement('div');
  wrap.id = 'dlMenuWrap';
  const dlBtn = document.createElement('button');
  dlBtn.textContent = `⬇ Downloads (${entries.length})`;
  const menu = document.createElement('div');
  menu.id = 'dlMenu';
  menu.hidden = true;
  // group: main files first, then clips, bonus, maps
  const order = e => /^tex_/.test(e[0]) ? 3 : /^basic_/.test(e[0]) ? 2 : /^animations_/.test(e[0]) ? 1 : 0;
  entries.sort((a, b) => order(a) - order(b));
  let lastGroup = null;
  const GROUPS = ['Model', 'Requested clips', 'Bonus animations', 'Texture maps'];
  const heading = text => {
    const h = document.createElement('div');
    h.className = 'dlgroup'; h.textContent = text;
    menu.appendChild(h);
  };
  for (const e of entries) {
    if (GROUPS[order(e)] !== lastGroup) heading(lastGroup = GROUPS[order(e)]);
    const a = document.createElement('a');
    a.textContent = fileLabel(e[0], e[1], j);
    const url = `/api/jobs/${j.id}/file/${e[1]}`;
    a.href = url; a.download = '';
    // name resolved at click time so a rename after opening the model still applies. The file is
    // fetched by the page and saved from memory: in the browser edition the library lives in this
    // browser (the service worker answers the page's requests), and a plain download link would
    // ask the web server instead ("file wasn't available on site").
    a.addEventListener('click', async ev => {
      ev.preventDefault();
      menu.hidden = true;
      const stem = downloadName(e[0], jobsById[j.id] || j).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 150) || 'model';
      const ext = (e[1].match(/\.[a-z0-9]+$/i) || [''])[0];
      try {
        const r = await fetch(url);
        if (!r.ok) throw new Error(`${r.status}`);
        const blob = await r.blob();
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = stem + ext;
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 20000);
      } catch (err) { toast(`Couldn't get that file (${err.message})`); }
    });
    menu.appendChild(a);
  }
  // conversions and captures made in the browser from the model as shown
  for (const [title, items] of [['Export (converted here)', EXPORT_ITEMS], ['Capture', [...CAPTURE_ITEMS, ['🎞 Sprite sheet for game engines…', openSpriteDialog]]]]) {
    heading(title);
    for (const [label, fn] of items) {
      const a = document.createElement('a');
      a.href = '#';
      a.setAttribute('role', 'button');
      a.textContent = label;
      a.onclick = ev => { ev.preventDefault(); menu.hidden = true; fn(); };
      menu.appendChild(a);
    }
  }
  dlBtn.onclick = () => { menu.hidden = !menu.hidden; };
  wrap.append(dlBtn, menu);
  bar.appendChild(wrap);
  const acts = [
    ['🦴 Rig it', async () => (await import('./rigui.js')).openRigPanel()],
    ['🧩 Add part', async () => (await import('./parts.js')).openPartsDialog()],
    ['✂ Split objects', async () => (await import('./split.js')).openSplitPanel()],
    ['✨ AI animate', async () => (await import('./aianim.js')).openAiPanel()],
    ['☁ Rig / Animate', openRigModal],
    ['Motion', async j => (await import('./editor.js')).openMotionModal(j)],
    ['🔧 Remesh', openRemeshModal],
    ['🎨 Retexture', openRetexModal],
    ['🎞 Sprites', openSpriteDialog],
  ];
  for (const [label, fn] of acts) {
    const b = document.createElement('button');
    b.textContent = label;
    b.onclick = () => fn(j);
    bar.appendChild(b);
  }
}

// ---------- GLB import ----------
async function importGlb(f) {
  if (!f.name.toLowerCase().endsWith('.glb')) { toast('Only .glb files can be imported'); return; }
  const fd = new FormData();
  fd.append('model_file', f);
  const res = await fetch('/api/import', { method: 'POST', body: fd });
  if (!res.ok) { toast('Import failed: ' + await errText(res)); return; }
  S.selectedJob = (await res.json()).id;
  await refreshJobs();
}
$('importBtn').onclick = () => $('glbInput').click();
$('glbInput').onchange = () => {
  if ($('glbInput').files[0]) importGlb($('glbInput').files[0]);
  $('glbInput').value = '';
};
const vwrap = document.getElementById('viewerWrap');
vwrap.ondragover = e => e.preventDefault();
vwrap.ondrop = e => {
  e.preventDefault();
  const f = e.dataTransfer.files[0];
  if (!f) return;
  // images dropped on the viewer become the generation input (several = batch); anything else is an import
  const imgs = [...e.dataTransfer.files].filter(x => x.type.startsWith('image/') || IMAGE_RE.test(x.name));
  if (imgs.length) setImages(imgs); else importGlb(f);
};

// ---------- thumbnail capture (for imports / jobs without one) ----------
async function captureThumbnail(jobId) {
  renderer.render(scene, camera);  // fresh frame; WebGL buffer must be read same-task
  const src = renderer.domElement;
  const side = Math.min(src.width, src.height);
  const c = document.createElement('canvas'); c.width = c.height = 256;
  c.getContext('2d').drawImage(src, (src.width - side) / 2, (src.height - side) / 2, side, side, 0, 0, 256, 256);
  const blob = await new Promise(res => c.toBlob(res, 'image/png'));
  if (!blob) return;
  const fd = new FormData();
  fd.append('thumbnail', blob, 'thumbnail.png');
  const res = await fetch(`/api/jobs/${jobId}/thumbnail`, { method: 'POST', body: fd });
  if (res.ok) refreshJobs();
}

/** Show the versions filed under a model (e.g. after saving new ones under it). */
function unfoldGroup(id) {
  let r = jobsById[id], guard = 0;
  while (r?.source_job && jobsById[r.source_job] && guard++ < 50) r = jobsById[r.source_job];
  if (r) { openGroups.add(r.id); refreshJobs._sig = null; }
}

export { buildJobBar, downloadName, fileBase, jobsById, refreshJobs, unfoldGroup };
