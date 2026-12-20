// Input image, model picker + options, cost estimate, and starting a generation.
import { setupGenerator, generatorOptions } from './generator-options.js';
import { quote } from './quote.js';
import { S } from './state.js';
import { $, confirmDlg, errText, esc, money, store, toast } from './util.js';
import { balanceInfo, refreshBalance } from './header.js';
import { refreshJobs } from './library.js';

// ---------- app state ----------
let cfg = null, selectedModel = 'trellis-2';

// model -> options panel (model families share one)
const OPT_DIVS = {
  'trellis-2': 'optTrellis', 'pixal3d': 'optPixal',
  'hunyuan3d-v3': 'optHunyuan', 'hunyuan-31-pro': 'optHunyuan', 'hunyuan-31-rapid': 'optHunyuan',
  'meshy-6': 'optMeshy', 'meshy-71': 'optMeshy',
  'rodin-fast': 'optRodin', 'rodin-v25': 'optRodin',
  'tripo-h31': 'optTripo', 'tripo-p2': 'optTripoP2',
};
// option controls remembered between sessions (seed deliberately isn't)
const OPT_CTRLS = ['trellisRes', 'texSize', 'pixRes', 'pixTex', 'pixDetail', 'pixRemesh', 'pbr', 'meshyPbr', 'meshyTopo', 'rodinPbr', 'rodinHd',
  'tripoHd', 'tripoGeo', 'tripoQuad', 'p2Tex', 'p2Quad'];

function selectModel(key) {
  selectedModel = key;
  if (inputMode === 'direct') directChoice = key;
  else imageChoice = key;
  $('seed').parentElement.hidden = !!modelCfg()?.prompt_limit && key !== 'tripo-h35';
  let selCard = null;
  document.querySelectorAll('.modelCard').forEach(c => {
    const on = c.dataset.key === key;
    c.classList.toggle('sel', on);
    c.setAttribute('aria-checked', on);
    c.tabIndex = on ? 0 : -1;  // roving tabindex: arrow keys move within the group
    if (on) selCard = c;
  });
  for (const id of new Set(Object.values(OPT_DIVS))) $(id).style.display = id === OPT_DIVS[key] ? '' : 'none';
  // move this model's options panel into its card
  const panel = OPT_DIVS[key] && $(OPT_DIVS[key]);
  if (panel && selCard && panel.parentElement !== selCard.querySelector('.optSlot'))
    selCard.querySelector('.optSlot').appendChild(panel);
  saveGenPrefs();
  renderViews();  // which extra views this model can use
  updateGenerateBtn();
}
// Keep existing projects and saved preferences working, including legacy versions.
const TIERS = [
  { label: 'Recommended', hint: 'Start here', keys: ['trellis-2', 'meshy-t3', 'tripo-h35'] },
  { label: 'Budget', hint: 'Fast drafts', keys: ['rodin-fast', 'hunyuan-31-rapid'] },
  { label: 'Game Ready', hint: 'Lighter meshes', keys: ['hyper-low', 'meshy-t25'] },
  { label: 'High Detail', hint: 'Final artwork', keys: ['meshy-75', 'hunyuan-36', 'pixal3d', 'rodin-v25', 'tripo-p2'] },
  { label: 'Legacy', hint: 'Previous versions', keys: ['meshy-71', 'meshy-6', 'tripo-h31', 'hunyuan-31-pro', 'hunyuan3d-v3'] },
];
let inputMode = 'image', imageChoice, directChoice = 'meshy-t3', submitting = false;
function filterCards() {
  const direct = inputMode === 'direct';
  for (const el of $('modelList').children) {
    el.hidden = direct && !el.dataset.direct;
  }
  const key = direct ? directChoice : imageChoice;
  if (key) selectModel(key);
}
function saveGenPrefs() {
  const o = {};
  for (const id of OPT_CTRLS) o[id] = $(id).type === 'checkbox' ? $(id).checked : $(id).value;
  store.set('generate', { model: imageChoice, direct: directChoice, opts: o });
}

async function loadConfig() {
  cfg = await (await fetch('/api/config')).json();
  if (cfg.mock) $('mockBadge').style.display = 'inline-block';
  for (const id of ['tabImage', 'tabDirect', 'tabText']) $(id).disabled = false;
  const list = $('modelList'); list.innerHTML = '';
  const imageModels = cfg.models.filter(x => x.kind === 'image');
  for (const tier of TIERS) {
    const inTier = tier.keys.map(k => imageModels.find(m => m.key === k)).filter(Boolean);
    if (!inTier.length) continue;
    const h = document.createElement('div');
    h.className = 'tierHead';
    if (inTier.some(m => m.prompt_limit)) h.dataset.direct = '1';
    h.innerHTML = `<span>${tier.label}</span><span>${tier.hint}</span>`;
    list.appendChild(h);
    for (const m of inTier) {
      const d = document.createElement('div');
      d.className = 'modelCard';
      d.dataset.key = m.key;
      d.setAttribute('role', 'radio');
      d.innerHTML = `<div class="mhead"><span class="name">${esc(m.label)}</span><span class="price">${money(m.price.base || 0)}</span></div>
        <div class="mbody"><div class="desc">${esc(m.description)}</div><div class="cost">${esc(m.est_cost)}</div><div class="optSlot"></div></div>`;
      if (m.prompt_limit) {
        d.dataset.direct = '1';
        setupGenerator(d.querySelector('.optSlot'), m.key, cfg.animations, updateGenerateBtn);
      }
      d.onclick = e => { if (!e.target.closest('.optSlot')) selectModel(m.key); };
      d.onkeydown = e => {
        if (e.target !== d) return;  // let option controls inside the card handle their own keys
        const cards = [...list.querySelectorAll('.modelCard:not([hidden])')], i = cards.indexOf(d);
        const next = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
        if (next) {
          e.preventDefault();
          const c = cards[(i + next + cards.length) % cards.length];
          selectModel(c.dataset.key); c.focus();
        } else if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); selectModel(m.key); }
      };
      list.appendChild(d);
    }
  }
  const prefs = store.get('generate');
  for (const [id, v] of Object.entries(prefs?.opts || {})) {
    if (!OPT_CTRLS.includes(id)) continue;
    if ($(id).type === 'checkbox') $(id).checked = !!v; else $(id).value = v;
  }
  imageChoice = imageModels.some(m => m.key === prefs?.model) ? prefs.model : 'trellis-2';
  if (imageModels.some(m => m.key === prefs?.direct && m.prompt_limit)) directChoice = prefs.direct;
  filterCards();
  document.querySelector('.modelCard.sel')?.scrollIntoView({ block: 'nearest' });
}
for (const id of OPT_CTRLS) $(id).addEventListener('change', () => { saveGenPrefs(); updateGenerateBtn(); });


// ---------- input: one image, a batch, or text → concept images ----------
const drop = $('drop'), fileInput = $('fileInput');
const IMAGE_RE = /\.(png|jpe?g|webp|gif|avif)$/i;
const isImage = f => f.type.startsWith('image/') || IMAGE_RE.test(f.name);
let images = [];  // 1 = normal run, 2+ = batch (one model per image)
const VIEW_NAMES = ['left', 'back', 'right'];
const views = { left: null, back: null, right: null };  // extra reference photos (single-image runs)

const blobUrls = new Map();
function urlFor(f) {
  if (!blobUrls.has(f)) blobUrls.set(f, URL.createObjectURL(f));
  return blobUrls.get(f);
}
function forget(f) {
  if (f && blobUrls.has(f)) { URL.revokeObjectURL(blobUrls.get(f)); blobUrls.delete(f); }
}

function setImages(files) {
  files = [...files];
  const ok = files.filter(isImage), bad = files.filter(f => !isImage(f));
  if (bad.length) toast(`${bad.length === 1 ? `"${bad[0].name}" isn't` : `${bad.length} files aren't`} a supported image — use PNG, JPG, WebP, GIF or AVIF.`);
  if (!ok.length) return;
  images.forEach(forget);
  VIEW_NAMES.forEach(v => { forget(views[v]); views[v] = null; });  // views belong to the old object
  images = ok;
  if (inputMode !== 'image') showTab('image');
  renderInput();
}
const setImage = f => setImages([f]);

function renderInput() {
  const img = $('preview'), f = images[0];
  drop.classList.toggle('has', !!f);
  if (!f) {
    img.removeAttribute('src');
    drop.title = '';
  } else if (images.length > 1) {
    img.onload = null;
    img.src = urlFor(f);
    $('imgName').textContent = `${images.length} images · batch`;
    $('imgMeta').textContent = 'One model per image';
    drop.title = 'Click, drop or paste to replace the batch';
  } else {
    const size = `${(f.size / 1048576).toFixed(1)} MB`;
    img.onload = () => { $('imgMeta').textContent = `${img.naturalWidth} × ${img.naturalHeight} · ${size}`; };
    img.src = urlFor(f);
    $('imgName').textContent = f.name;
    $('imgMeta').textContent = size;
    drop.title = `${f.name} — click, drop or paste to replace`;
  }
  const strip = $('batchStrip');
  strip.hidden = images.length < 2;
  strip.innerHTML = '';
  if (images.length > 1) images.forEach((im, i) => {
    const d = document.createElement('div');
    d.className = 'bthumb';
    d.title = im.name;
    const pic = document.createElement('img');
    pic.alt = '';
    pic.src = urlFor(im);
    const x = document.createElement('button');
    x.textContent = '✕';
    x.setAttribute('aria-label', `Remove ${im.name}`);
    x.onclick = () => { forget(im); images.splice(i, 1); renderInput(); };
    d.append(pic, x);
    strip.appendChild(d);
  });
  renderViews();
  updateGenerateBtn();
}

drop.onclick = () => fileInput.click();
drop.ondragover = e => { e.preventDefault(); drop.classList.add('drag'); };
drop.ondragleave = () => drop.classList.remove('drag');
drop.ondrop = e => { e.preventDefault(); drop.classList.remove('drag'); if (e.dataTransfer.files.length) setImages(e.dataTransfer.files); };
fileInput.onchange = () => { if (fileInput.files.length) setImages(fileInput.files); fileInput.value = ''; };
$('imgClear').onclick = e => {
  e.stopPropagation();  // don't open the file picker
  images.forEach(forget);
  images = [];
  VIEW_NAMES.forEach(v => { forget(views[v]); views[v] = null; });
  renderInput();
};
// paste an image from the clipboard (screenshots, "copy image" in a browser)
document.addEventListener('paste', e => {
  if (e.target.closest('input, textarea')) return;
  const f = [...(e.clipboardData?.files || [])].find(x => x.type.startsWith('image/'));
  if (!f) return;
  e.preventDefault();
  const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
  setImage(new File([f], `pasted-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.${ext}`, { type: f.type }));
});

// ---- extra reference views ----
const modelCfg = () => cfg?.models.find(m => m.key === selectedModel);
// mirrors providers.usable_views: positional models stop at the first missing view
function usableViews() {
  const mv = modelCfg()?.views;
  if (inputMode !== 'image' || !mv || images.length !== 1) return [];
  const out = [];
  for (const v of VIEW_NAMES) {
    if (views[v]) out.push(v);
    else if (mv.positional) break;
  }
  return out;
}
function renderViews() {
  const m = modelCfg(), given = VIEW_NAMES.filter(v => views[v]);
  const box = $('viewsBox');
  box.hidden = images.length !== 1 || (!m?.views && !given.length);
  if (box.hidden) return;
  const used = usableViews();
  for (const slot of box.querySelectorAll('.viewSlot')) {
    const v = slot.dataset.view, f = views[v], Label = v[0].toUpperCase() + v.slice(1);
    slot.classList.toggle('has', !!f);
    slot.classList.toggle('off', !!f && !used.includes(v));
    slot.setAttribute('aria-label', f ? `Replace ${v} view` : `Add ${v} view`);
    slot.innerHTML = f ? `<img alt=""><span class="vlabel">${Label}</span><button class="vclear" aria-label="Remove ${v} view">✕</button>`
      : `<span>+ ${Label}</span>`;
    if (f) {
      slot.querySelector('img').src = urlFor(f);
      slot.querySelector('.vclear').onclick = e => {
        e.stopPropagation();
        forget(views[v]);
        views[v] = null;
        renderViews();
        updateGenerateBtn();
      };
    }
  }
  let note;
  if (!m?.views) note = `${m?.label || 'This model'} only uses the front image — try Meshy 7.5, Tripo H3.5, Hyper3D Low Poly or Hunyuan 3.6 for extra views.`;
  else if (used.length < given.length) note = 'Tripo reads views in order left → back → right, so a missing view skips the ones after it (dimmed).';
  else if (m.price?.multi_rate) note = 'Extra views cost $0.20 more for geometry or $0.60 more with textures.';
  else if (m.price?.multiview) note = `Extra views add $${m.price.multiview.toFixed(2)} on ${m.label}.`;
  else note = 'Photos of the same object from the side and back — no extra cost.';
  $('viewsNote').textContent = note;
}
function setRefView(v, f) {
  if (!isImage(f)) { toast(`"${f.name}" isn't a supported image`); return; }
  forget(views[v]);
  views[v] = f;
  renderViews();
  updateGenerateBtn();
}
let viewTarget = null;
for (const slot of document.querySelectorAll('.viewSlot')) {
  const pick = () => { viewTarget = slot.dataset.view; $('viewInput').click(); };
  slot.onclick = pick;
  slot.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } };
  slot.ondragover = e => { e.preventDefault(); e.stopPropagation(); slot.classList.add('drag'); };
  slot.ondragleave = () => slot.classList.remove('drag');
  slot.ondrop = e => {
    e.preventDefault();
    e.stopPropagation();
    slot.classList.remove('drag');
    if (e.dataTransfer.files[0]) setRefView(slot.dataset.view, e.dataTransfer.files[0]);
  };
}
$('viewInput').onchange = () => {
  if ($('viewInput').files[0] && viewTarget) setRefView(viewTarget, $('viewInput').files[0]);
  $('viewInput').value = '';
};

// ---- Photos, direct generation and concept images ----
function showTab(t) {
  inputMode = t;
  for (const [id, name] of [['tabImage', 'image'], ['tabDirect', 'direct'], ['tabText', 'text']]) {
    $(id).classList.toggle('on', t === name);
    $(id).setAttribute('aria-selected', t === name);
  }
  $('imagePane').hidden = t !== 'image';
  $('textPane').hidden = t !== 'text';
  $('directPane').hidden = t !== 'direct';
  if (cfg) filterCards();
  if (t === 'direct') $('directPrompt').focus();
  if (t === 'text') { loadConcepts(); $('conceptPrompt').focus(); }
}
$('tabImage').onclick = () => showTab('image');
$('tabDirect').onclick = () => showTab('direct');
$('directPrompt').addEventListener('input', updateGenerateBtn);
$('tabText').onclick = () => showTab('text');

// ---- text → concept images (the input for image-to-3D) ----
let conceptInfo = null;  // { models, items, total_cost }
let conceptSpend = 0;    // shown in the library's spend tally
async function loadConcepts() {
  try { conceptInfo = await (await fetch('/api/concepts')).json(); } catch { return; }
  conceptSpend = conceptInfo.total_cost || 0;
  const sel = $('conceptModel');
  if (!sel.options.length) {
    for (const [k, m] of Object.entries(conceptInfo.models)) sel.add(new Option(`${m.label} · ${m.note}`, k));
    const saved = store.get('concept');
    if (saved?.model in conceptInfo.models) sel.value = saved.model;
    if (saved?.count) $('conceptCount').value = saved.count;
  }
  renderConcepts();
  updateConceptBtn();
}
function updateConceptBtn() {
  const m = conceptInfo?.models[$('conceptModel').value], n = +$('conceptCount').value;
  const what = `Create ${n} image${n > 1 ? 's' : ''}`;
  $('conceptGo').textContent = !m ? 'Create images' : cfg?.mock ? `${what} · demo (free)` : `${what} · ~${money(m.price * n)}`;
}
for (const id of ['conceptModel', 'conceptCount']) $(id).addEventListener('change', () => {
  store.set('concept', { model: $('conceptModel').value, count: $('conceptCount').value });
  updateConceptBtn();
});
function renderConcepts(fresh = []) {
  const grid = $('conceptGrid');
  grid.innerHTML = '';
  const items = conceptInfo?.items || [];
  const isNew = c => fresh.includes(c.url);
  const groups = [['New', items.filter(isNew)], ['Recent', items.filter(c => !isNew(c)).slice(0, fresh.length ? 4 : 8)]];
  for (const [title, list] of groups) {
    if (!list.length) continue;
    if (fresh.length || title === 'Recent') {
      const h = document.createElement('div');
      h.className = 'conceptSec';
      h.textContent = title;
      grid.appendChild(h);
    }
    for (const c of list) {
      const b = document.createElement('button');
      b.className = 'concept';
      b.title = c.prompt;
      b.innerHTML = '<img alt=""><span class="use">Use as input</span>';
      b.querySelector('img').src = c.url;
      b.onclick = () => useConcept(c, b);
      grid.appendChild(b);
    }
  }
}
async function useConcept(c, el) {
  const blob = await (await fetch(c.url)).blob();
  const slug = c.prompt.replace(/[^\w\s-]/g, '').trim().split(/\s+/).slice(0, 6).join(' ') || 'concept';
  const ext = (blob.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
  document.querySelectorAll('.concept.picked').forEach(x => x.classList.remove('picked'));
  el.classList.add('picked');
  setImage(new File([blob], `${slug}.${ext}`, { type: blob.type || 'image/png' }));
  showTab('image');
  toast('Concept set as the input image — pick a model and generate.', 'ok');
}
$('conceptGo').onclick = async () => {
  let prompt = $('conceptPrompt').value.trim();
  if (!prompt) { toast('Describe the object first'); $('conceptPrompt').focus(); return; }
  // a pose that rigs cleanly: limbs apart, so the generated surface doesn't fuse arm to body
  if ($('conceptRigReady').checked) prompt += ', full body, standing in a relaxed A-pose, arms held out and away from the body, hands open, legs slightly apart, nothing held, front view';
  const b = $('conceptGo');
  b.disabled = true;
  b.textContent = 'Creating…';
  try {
    const res = await fetch('/api/concepts', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, model: $('conceptModel').value, count: +$('conceptCount').value,
        optimize: $('conceptOptimize').checked }),
    });
    if (!res.ok) { toast('Image generation failed: ' + await errText(res)); return; }
    conceptInfo = { ...conceptInfo, ...await res.json() };
    conceptSpend = conceptInfo.total_cost || 0;
    renderConcepts(conceptInfo.new || []);
    if (!cfg?.mock) setTimeout(() => refreshBalance(true), 4000);
  } catch (e) {
    toast('Could not reach the MeshForge server — is it still running?\n' + e);
  } finally {
    b.disabled = false;
    updateConceptBtn();
  }
};
// Ctrl+Enter in the prompt creates images (instead of the global "generate 3D")
$('conceptPrompt').addEventListener('keydown', e => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.stopPropagation(); $('conceptGo').click(); }
});

// ---------- generate ----------
function collectOpts() {
  const opts = modelCfg()?.prompt_limit ? generatorOptions(document.querySelector('.modelCard.sel .optSlot')) : {};
  if (inputMode === 'direct') opts.prompt = $('directPrompt').value.trim();
  const panel = OPT_DIVS[selectedModel];
  if (panel === 'optTrellis') { opts.resolution = $('trellisRes').value; opts.texture_size = $('texSize').value; }
  if (panel === 'optPixal') {
    opts.resolution = $('pixRes').value; opts.texture_size = $('pixTex').value;
    opts.decimation_target = $('pixDetail').value; opts.remesh = $('pixRemesh').checked;
  }
  if (panel === 'optHunyuan') opts.pbr = $('pbr').checked;
  if (panel === 'optMeshy') { opts.pbr = $('meshyPbr').checked; opts.topology = $('meshyTopo').value; }
  if (panel === 'optRodin') { opts.pbr = $('rodinPbr').checked; opts.hd_texture = $('rodinHd').checked; }
  if (panel === 'optTripo') {
    opts.hd_texture = $('tripoHd').checked; opts.detailed_geometry = $('tripoGeo').checked; opts.quad = $('tripoQuad').checked;
  }
  if (panel === 'optTripoP2') { opts.texture_quality = $('p2Tex').value; opts.quad = $('p2Quad').checked; }
  if (!$('seed').parentElement.hidden && $('seed').value) opts.seed = $('seed').value;
  if (usableViews().length) opts.multiview = true;  // (the server re-derives this from the uploaded views)
  return opts;
}
function estimateCost(key, opts) {
  return quote(cfg?.models.find(m => m.key === key)?.price, opts);
}
function updateGenerateBtn() {
  const b = $('generateBtn'), direct = inputMode === 'direct', n = direct ? 1 : images.length;
  if (!cfg) return;
  const opts = collectOpts(), per = estimateCost(selectedModel, opts);
  const limit = modelCfg()?.prompt_limit;
  const length = opts.prompt?.length || 0;
  const invalid = document.querySelector('.modelCard.sel input[name=faces]');
  const badFaces = invalid && !invalid.closest('[hidden]') && !invalid.validity.valid;
  if (direct) {
    $('directHint').textContent = 'One model from text · ' + length + ' / ' + limit;
    $('directHint').classList.toggle('over', length > limit);
  }
  const blocked = inputMode === 'text' ? 'Pick a concept image' :
    direct && !length ? 'Describe a model first' : direct && length > limit ? 'Shorten the prompt' :
    !n ? 'Add an image to generate' : badFaces ? 'Choose a valid face count' : '';
  b.disabled = submitting || !!blocked;
  b.title = blocked || 'Ctrl+Enter';
  const chip = document.querySelector('.modelCard.sel .price');
  if (chip) chip.textContent = money(per);
  for (const c of document.querySelectorAll('.modelCard:not(.sel) .price'))
    c.textContent = money(estimateCost(c.closest('.modelCard').dataset.key, direct ? { prompt: 'text' } : {}));
  const what = n > 1 ? `Generate ${n} models` : opts.animate ? 'Generate → Rig → Animate' :
    opts.rig || opts.template ? 'Generate → Rig' : 'Generate 3D model';
  const qty = n || 1;
  const detail = opts.rig ? money(estimateCost(selectedModel, { ...opts, rig: false, animate: false })) +
    ' + $0.20 rig' + (opts.animate ? ' + $0.12 clip' : '') : money(per) + ' per model';
  $('runQuote').textContent = inputMode === 'text' ? '' : badFaces ? `Enter ${invalid.min}–${invalid.max} faces.` :
    detail + (qty > 1 ? ' × ' + qty : '') + (cfg.mock ? ' · Demo uses a sample' : '');
  b.textContent = submitting ? 'Starting…' : blocked || (cfg.mock ? what + ' · Demo' : what + ' · ~' + money(per * qty));
}

$('generateBtn').onclick = async () => {
  if ($('generateBtn').disabled || submitting) return;
  const model = selectedModel, opts = collectOpts(), batch = opts.prompt ? [null] : [...images], n = batch.length;
  const used = usableViews(), refs = { ...views };
  const label = cfg.models.find(m => m.key === selectedModel)?.label || 'generation';
  const est = estimateCost(selectedModel, opts) * n;
  if (!cfg.mock && balanceInfo?.available && balanceInfo.balance < est) {
    const fmt = v => '$' + v.toFixed(2);
    if (!await confirmDlg('Low fal balance',
      `Your fal balance (${fmt(balanceInfo.balance)}) is below this run's estimate (~${money(est)}). fal may reject the job.\n\nTop up at fal.ai/dashboard/billing, or run it anyway?`,
      { ok: 'Run anyway' })) return;
  } else if (n > 1 && !await confirmDlg(`Generate ${n} models?`,
    `One ${label} run per image${cfg.mock ? ' (mock mode, free)' : `, ~${money(est)} in total`}.`, { ok: `Generate ${n}` })) return;
  const b = $('generateBtn');
  submitting = true;
  b.disabled = true;
  let started = 0, firstId = null;
  for (const [i, f] of batch.entries()) {
    if (n > 1) b.textContent = `Starting ${i + 1} / ${n}…`;
    const fd = new FormData();
    if (opts.prompt) fd.append('prompt', opts.prompt);
    else fd.append('image', f);
    fd.append('model', model);
    fd.append('options', JSON.stringify(opts));
    if (n === 1) for (const v of used) fd.append(`view_${v}`, refs[v]);
    try {
      const res = await fetch('/api/jobs', { method: 'POST', body: fd });
      if (!res.ok) { toast(`Could not start ${n > 1 ? `"${f.name}"` : 'generation'}: ` + await errText(res)); continue; }
      const job = await res.json();
      firstId ??= job.id;
      started++;
    } catch (e) {
      toast('Could not reach the MeshForge server — is it still running?\n' + e);
      break;
    }
  }
  if (firstId) S.selectedJob = firstId;
  if (started) toast(started > 1 ? `Started ${started} ${label} runs — they appear in the library as they finish.`
    : `Started ${label}${used.length ? ` with ${used.length + 1} photos` : ''} — progress shows in the viewer and library.`, 'info');
  submitting = false;
  updateGenerateBtn();
  await refreshJobs();
};

export { IMAGE_RE, cfg, conceptSpend, loadConfig, setImage, setImages };
