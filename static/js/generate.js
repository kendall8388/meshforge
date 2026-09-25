// Input image, model picker + options, cost estimate, and starting a generation.
import { S } from './state.js';
import { $, confirmDlg, errText, esc, money, store, toast } from './util.js';
import { balanceInfo } from './header.js';
import { refreshJobs } from './library.js';

// ---------- app state ----------
let cfg = null, selectedModel = 'trellis-2', imageFile = null;

// model -> options panel (model families share one)
const OPT_DIVS = {
  'trellis-2': 'optTrellis',
  'hunyuan3d-v3': 'optHunyuan', 'hunyuan-31-pro': 'optHunyuan', 'hunyuan-31-rapid': 'optHunyuan',
  'meshy-6': 'optMeshy', 'meshy-71': 'optMeshy',
  'rodin-fast': 'optRodin', 'rodin-v25': 'optRodin',
  'tripo-h31': 'optTripo', 'tripo-p2': 'optTripoP2',
};
// option controls remembered between sessions (seed deliberately isn't)
const OPT_CTRLS = ['trellisRes', 'texSize', 'pbr', 'meshyPbr', 'meshyTopo', 'rodinPbr', 'rodinHd',
  'tripoHd', 'tripoGeo', 'tripoQuad', 'p2Tex', 'p2Quad'];

function selectModel(key) {
  selectedModel = key;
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
  updateGenerateBtn();
}
// price tiers for grouping the picker, by default-options price
const TIERS = [
  { max: 0.25, label: 'Drafts', hint: 'under $0.25' },
  { max: 0.60, label: 'Standard', hint: '$0.25–0.60' },
  { max: Infinity, label: 'Premium', hint: '$0.60+' },
];
function saveGenPrefs() {
  const o = {};
  for (const id of OPT_CTRLS) o[id] = $(id).type === 'checkbox' ? $(id).checked : $(id).value;
  store.set('generate', { model: selectedModel, opts: o });
}

async function loadConfig() {
  cfg = await (await fetch('/api/config')).json();
  if (cfg.mock) $('mockBadge').style.display = 'inline-block';
  const list = $('modelList'); list.innerHTML = '';
  const imageModels = cfg.models.filter(x => x.kind === 'image')
    .sort((a, b) => (a.price.base || 0) - (b.price.base || 0));
  for (const tier of TIERS) {
    const inTier = imageModels.filter(m => TIERS.find(t => (m.price.base || 0) < t.max) === tier);
    if (!inTier.length) continue;
    const h = document.createElement('div');
    h.className = 'tierHead';
    h.innerHTML = `<span>${tier.label}</span><span>${tier.hint}</span>`;
    list.appendChild(h);
    for (const m of inTier) {
      const d = document.createElement('div');
      d.className = 'modelCard';
      d.dataset.key = m.key;
      d.setAttribute('role', 'radio');
      d.innerHTML = `<div class="mhead"><span class="name">${esc(m.label)}</span><span class="price">${money(m.price.base || 0)}</span></div>
        <div class="mbody"><div class="desc">${esc(m.description)}</div><div class="cost">${esc(m.est_cost)}</div><div class="optSlot"></div></div>`;
      d.onclick = e => { if (!e.target.closest('.optSlot')) selectModel(m.key); };
      d.onkeydown = e => {
        if (e.target !== d) return;  // let option controls inside the card handle their own keys
        const cards = [...list.querySelectorAll('.modelCard')], i = cards.indexOf(d);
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
  selectModel(cfg.models.some(m => m.key === prefs?.model && m.kind === 'image') ? prefs.model : selectedModel);
  document.querySelector('.modelCard.sel')?.scrollIntoView({ block: 'nearest' });
}
for (const id of OPT_CTRLS) $(id).addEventListener('change', () => { saveGenPrefs(); updateGenerateBtn(); });

// upload widget
const drop = $('drop'), fileInput = $('fileInput');
drop.onclick = () => fileInput.click();
drop.ondragover = e => { e.preventDefault(); drop.classList.add('drag'); };
drop.ondragleave = () => drop.classList.remove('drag');
drop.ondrop = e => { e.preventDefault(); drop.classList.remove('drag'); if (e.dataTransfer.files[0]) setImage(e.dataTransfer.files[0]); };
fileInput.onchange = () => { if (fileInput.files[0]) setImage(fileInput.files[0]); fileInput.value = ''; };
const IMAGE_RE = /\.(png|jpe?g|webp|gif|avif)$/i;
function setImage(f) {
  if (!f.type.startsWith('image/') && !IMAGE_RE.test(f.name)) {
    toast(`"${f.name}" isn't a supported image — use PNG, JPG, WebP, GIF or AVIF.`);
    return;
  }
  imageFile = f;
  const img = $('preview');
  if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src);
  img.onload = () => {
    $('imgMeta').textContent = `${img.naturalWidth} × ${img.naturalHeight} · ${(f.size / 1024 / 1024).toFixed(1)} MB`;
  };
  img.src = URL.createObjectURL(f);
  $('imgName').textContent = f.name;
  $('imgMeta').textContent = '';
  drop.title = `${f.name} — click, drop or paste to replace`;
  drop.classList.add('has');
  updateGenerateBtn();
}
$('imgClear').onclick = e => {
  e.stopPropagation();  // don't open the file picker
  imageFile = null;
  const img = $('preview');
  if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src);
  img.removeAttribute('src');
  drop.classList.remove('has');
  drop.title = '';
  updateGenerateBtn();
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

// generate
function collectOpts() {
  const opts = {};
  const panel = OPT_DIVS[selectedModel];
  if (panel === 'optTrellis') { opts.resolution = $('trellisRes').value; opts.texture_size = $('texSize').value; }
  if (panel === 'optHunyuan') opts.pbr = $('pbr').checked;
  if (panel === 'optMeshy') { opts.pbr = $('meshyPbr').checked; opts.topology = $('meshyTopo').value; }
  if (panel === 'optRodin') { opts.pbr = $('rodinPbr').checked; opts.hd_texture = $('rodinHd').checked; }
  if (panel === 'optTripo') {
    opts.hd_texture = $('tripoHd').checked; opts.detailed_geometry = $('tripoGeo').checked; opts.quad = $('tripoQuad').checked;
  }
  if (panel === 'optTripoP2') { opts.texture_quality = $('p2Tex').value; opts.quad = $('p2Quad').checked; }
  if ($('seed').value) opts.seed = $('seed').value;
  return opts;
}
// mirrors providers.estimate_cost
function estimateCost(modelKey, opts) {
  const p = cfg?.models.find(m => m.key === modelKey)?.price;
  if (!p) return 0;
  let total = p.base || 0;
  for (const [k, v] of Object.entries(p)) {
    if (k === 'per_clip') total += v * (opts.animation_action_ids?.length || 0);
    else if (typeof v === 'object') total += v[String(opts[k])] || 0;
    else if (k !== 'base' && opts[k]) total += v;
  }
  return total;
}  // $0.30, $0.375
function updateGenerateBtn() {
  const b = $('generateBtn');
  b.disabled = !imageFile;
  b.title = imageFile ? 'Ctrl+Enter' : '';
  if (!cfg) return;
  // selected card's chip shows the price with its current options
  const chip = document.querySelector('.modelCard.sel .price');
  if (chip) chip.textContent = money(estimateCost(selectedModel, collectOpts()));
  document.querySelectorAll('.modelCard:not(.sel) .price').forEach(c => {
    c.textContent = money(cfg.models.find(m => m.key === c.closest('.modelCard').dataset.key)?.price.base || 0);
  });
  b.textContent = !imageFile ? 'Add an image to generate'
    : cfg.mock ? 'Generate 3D model · mock (free)'
    : `Generate 3D model · ~${money(estimateCost(selectedModel, collectOpts()))}`;
}

$('generateBtn').onclick = async () => {
  if (!imageFile) return;
  const est = estimateCost(selectedModel, collectOpts());
  if (!cfg.mock && balanceInfo?.available && balanceInfo.balance < est) {
    const fmt = v => '$' + v.toFixed(2);
    if (!await confirmDlg('Low fal balance',
      `Your fal balance (${fmt(balanceInfo.balance)}) is below this run's estimate (~${money(est)}). fal may reject the job.\n\nTop up at fal.ai/dashboard/billing, or run it anyway?`,
      { ok: 'Run anyway' })) return;
  }
  const fd = new FormData();
  fd.append('image', imageFile);
  fd.append('model', selectedModel);
  fd.append('options', JSON.stringify(collectOpts()));
  $('generateBtn').disabled = true;
  try {
    const res = await fetch('/api/jobs', { method: 'POST', body: fd });
    if (!res.ok) { toast('Could not start generation: ' + await errText(res)); return; }
    S.selectedJob = (await res.json()).id;
    toast(`Started ${cfg.models.find(m => m.key === selectedModel)?.label || 'generation'} — progress shows in the viewer and library.`, 'info');
    await refreshJobs();
  } catch (e) {
    toast('Could not reach the MeshForge server — is it still running?\n' + e);
  } finally { $('generateBtn').disabled = !imageFile; }
};

export { IMAGE_RE, cfg, loadConfig, setImage };
