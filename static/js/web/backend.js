// The browser edition's "server": the same /api routes as app.py, answered in the page.
// boot.js routes the page's fetch('/api/…') calls here, and web-sw.js serves the file URLs
// (<img src>, download links) from the same IndexedDB. Jobs run in the page: they talk to fal.ai
// with the visitor's own key, and their state is saved after every step, so a closed tab picks
// a paid job back up on the next visit instead of losing it.
import * as DB from './db.js';
import * as P from './providers.js';
import { bakeYawRotation, typeOf } from './glb.js';
import { getKey } from './key.js';

const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
const fail = (status, detail) => json({ detail }, status);
const now = () => Date.now() / 1000;
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now()).replace(/[^0-9a-f]/g, '').slice(0, 12).padEnd(12, '0');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ASSETS = new URL('../../assets/', import.meta.url);

/** demo mode: no key (or forced), the full UI works and returns the sample model */
export const isMock = () => !getKey() || (() => { try { return localStorage.getItem('meshforge.forceMock') === '1'; } catch { return false; } })();

/* ---------------- jobs store ---------------- */
async function update(id, fields) {
  // deleted while running -> nothing to update
  return (await DB.modify('jobs', id, j => (j ? Object.assign(j, typeof fields === 'function' ? fields(j) : fields) : undefined))) ?? null;
}
const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif'];
const extOf = name => (String(name || '').toLowerCase().match(/\.[a-z0-9]+$/) || [''])[0];
function readImage(file, what) {
  const ext = extOf(file.name) || '.png';
  if (!IMAGE_EXTS.includes(ext)) throw new HttpError(400, `Unsupported ${what} type '${ext}'`);
  if (file.size > 20 * 1024 * 1024) throw new HttpError(400, `${what[0].toUpperCase() + what.slice(1)} too large (max 20 MB)`);
  return ext;
}
class HttpError extends Error { constructor(status, detail) { super(detail); this.status = status; } }

/* ---------------- downloads (fal's CDN allows CORS; anything else goes via the site's proxy) ---------------- */
async function fetchBlob(url) {
  let res;
  try { res = await fetch(url); }
  catch (e) {
    const proxy = globalThis.MESHFORGE_FETCH_PROXY;
    if (!proxy) throw e;
    res = await fetch(proxy + encodeURIComponent(url));
  }
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  return res.blob();
}
const blobToDataUri = blob => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(r.result);
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

/* ---------------- the job runner ---------------- */
const running = new Set();
async function withLock(id, fn) {
  // one runner per job across tabs: a second tab leaves it to the first
  if (navigator.locks) return navigator.locks.request('meshforge-job-' + id, { ifAvailable: true }, lock => (lock ? fn() : undefined));
  return fn();
}
export function startJob(id, resume = false) {
  if (running.has(id)) return;
  running.add(id);
  withLock(id, () => work(id, resume)).finally(() => running.delete(id));
}

async function work(id, resume) {
  const job = await DB.get('jobs', id);
  if (!job) return;
  const report = message => update(id, { message });
  try {
    if (!resume) await update(id, { status: 'generating', message: 'Starting…' });
    const files = isMock() && !job.fal ? await mockGenerate(job, report) : await falGenerate(job, report, resume);
    await update(id, { status: 'done', message: 'Complete', files, finished_at: now() });
  } catch (e) {
    await update(id, { status: 'failed', message: String(e?.message || e).slice(0, 500) });
  }
}

async function mockGenerate(job, report) {
  await report('DEMO mode: pretending to generate (add your fal.ai key to go live)');
  for (let i = 0; i < 4; i++) { await sleep(1200); await report(`DEMO generating… step ${i + 1}/4`); }
  const blob = await (await fetch(new URL('sample.glb', ASSETS))).blob();
  await DB.putFile(job.id, 'model.glb', new Blob([blob], { type: 'model/gltf-binary' }));
  return { glb: 'model.glb' };
}

async function falGenerate(job, report, resume) {
  const key = getKey();
  if (!key) throw new Error('Add your fal.ai API key (🔑 fal key, top right) to run this job');
  const model = P.MODELS[job.model];
  if (!model) throw new Error(`Unknown model '${job.model}'`);
  const H = P.authHeaders(key);
  let statusUrl, responseUrl, started;
  if (resume && job.fal) {
    ({ status_url: statusUrl, response_url: responseUrl } = job.fal);
    started = job.fal.submitted_at || now();
    await report('Reconnecting to fal.ai job…');
  } else {
    const input = job.input_image && await DB.getFile(job.id, job.input_image);
    if (!input && !job.options?.prompt) throw new Error('The input for this job is missing');
    const useViews = P.usableViews(job.model, job.views || {});
    let sourceUrl, viewUrls = {};
    if (model.kind === 'mesh') {
      await report('Uploading model to fal storage…');
      sourceUrl = await P.uploadToFal(key, input, job.input_image);
      if (job.model === 'meshy-n1') {
        const style = job.views.style;
        viewUrls.style = await P.uploadToFal(key, await DB.getFile(job.id, style), style);
      }
    } else if (job.options?.prompt) {
      sourceUrl = null;
    } else if (useViews.length) {
      await report(`Uploading ${useViews.length + 1} photos to fal storage…`);
      sourceUrl = await P.uploadToFal(key, input, job.input_image);
      for (const v of useViews) viewUrls[v] = await P.uploadToFal(key, await DB.getFile(job.id, job.views[v]), job.views[v]);
    } else {
      sourceUrl = await blobToDataUri(input);
    }
    const payload = P.buildInput(job.model, sourceUrl, job.options || {}, viewUrls);
    const falId = P.endpoint(job.model, job.options, useViews.length);
    await report('Submitting job to fal.ai…');
    const r = await fetch(`${P.QUEUE_BASE}/${falId}`, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    await P.raiseFor(r, 'Submit');
    const sub = await r.json();
    statusUrl = sub.status_url; responseUrl = sub.response_url;
    if (!statusUrl || !responseUrl) throw new Error('Unexpected submit response from fal.ai');
    started = now();
    // paid from here on: save the queue handle at once, so nothing can lose the result
    await update(job.id, { fal: { status_url: statusUrl, response_url: responseUrl, submitted_at: started } });
  }

  // poll; a network blip or a fal 5xx must not throw a paid job away
  const maxWait = model.timeout || 900;
  let errors = 0;
  for (;;) {
    await sleep(3000);
    const elapsed = Math.round(now() - started);
    let status;
    try {
      const s = await fetch(statusUrl + (statusUrl.includes('?') ? '&' : '?') + 'logs=1', { headers: H });
      if (s.status >= 500) throw new Error('server error ' + s.status);
      await P.raiseFor(s, 'Status check');
      status = await s.json();
      errors = 0;
    } catch (e) {
      if (e instanceof P.FalError) throw e;
      if (++errors >= 40) throw new Error(`Lost contact with fal.ai: ${e.message || e}. The job is still saved; reload to try reconnecting.`);
      await report(`Connection hiccup, retrying… (${elapsed}s)`);
      continue;
    }
    const state = status.status;
    if (state === 'COMPLETED') break;
    if (['FAILED', 'CANCELLED', 'ERROR'].includes(state)) throw new Error(`Generation failed: ${status.error || state}`);
    await report(state === 'IN_QUEUE' && status.queue_position != null ? `Queued at position ${status.queue_position} (${elapsed}s)` : `Generating on GPU… (${elapsed}s)`);
    if (elapsed > maxWait) throw new Error(`Timed out after ${Math.floor(maxWait / 60)} minutes`);
  }

  await report('Downloading result…');
  let r;
  for (let attempt = 0; attempt < 5; attempt++) {
    try { r = await fetch(responseUrl, { headers: H }); if (r.status < 500) break; }
    catch (e) { if (attempt === 4) throw e; }
    await sleep(3000);
  }
  await P.raiseFor(r, 'Generation');
  const result = await r.json();
  const plan = P.planDownloads(result, job.model);
  const files = {};
  for (const f of plan) {
    try {
      const blob = await fetchBlob(f.url);
      await DB.putFile(job.id, f.name, new Blob([blob], { type: typeOf(f.name) }));
      files[f.key] = f.name;
    } catch (e) {
      if (f.required) throw new Error(`Could not download the model: ${e.message || e}`);
    }
  }
  return files;
}

/** On page load: reconnect paid jobs, fail the ones that never reached fal (as app.py does). */
export async function resumeJobs() {
  for (const j of await DB.getAll('jobs')) {
    if (j.status !== 'queued' && j.status !== 'generating') continue;
    if (j.fal && !running.has(j.id)) { await update(j.id, { status: 'generating', message: 'Reconnecting after reload…' }); startJob(j.id, true); }
    else if (!j.fal && !running.has(j.id)) await update(j.id, { status: 'failed', message: 'The page closed before this job reached fal.ai, so nothing was charged. Retry to run it again.' });
  }
}

/* ---------------- the example model ---------------- */
// A first visit starts with one model in the library: the orc from the Sprite Puppeteer sample
// (a Meshy 6 model rigged and animated in Blender: 18 clips, idle to whirlwind; see
// assets/examples/README.md). It is added once per browser: delete it and it stays gone.
export const EXAMPLE_ID = 'ea0000000001';
const EXAMPLE_FLAG = 'meshforge.example.v1';
const EXAMPLE_VERSION = 2;  // bump when orc.glb changes: browsers that still have the example get the new file
const EXAMPLE_JOB = {
  id: EXAMPLE_ID, status: 'done', message: 'Example', model: 'import', model_label: 'Example (rigged in Blender, 18 clips)',
  options: {}, input_image: null, name: 'Orc', original_name: 'orc.glb', est_cost_usd: 0,
  files: { glb: 'model.glb', thumbnail: 'thumbnail.png' }, example: EXAMPLE_VERSION,
};
async function putExampleFiles() {
  const load = async name => {
    const r = await fetch(new URL(`../../assets/examples/${name}`, import.meta.url));
    if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
    return r.blob();
  };
  const [glb, thumb] = await Promise.all([load('orc.glb'), load('orc-thumb.png')]);
  await DB.putFile(EXAMPLE_ID, 'model.glb', new Blob([glb], { type: 'model/gltf-binary' }));
  await DB.putFile(EXAMPLE_ID, 'thumbnail.png', new Blob([thumb], { type: 'image/png' }));
}
/** Adds the example to a first-time library. Resolves to its id when it was added now, else null. */
export async function seedExample() {
  let seen;
  try { seen = localStorage.getItem(EXAMPLE_FLAG); } catch { return null; }  // no storage: no library either
  const mark = () => { try { localStorage.setItem(EXAMPLE_FLAG, '1'); } catch { /* ignore */ } };
  const cur = await DB.get('jobs', EXAMPLE_ID);
  if (seen || cur) {
    // already added: bring an older copy up to date, but never bring back a deleted one
    if (cur && (cur.example || 1) < EXAMPLE_VERSION) {
      await putExampleFiles();
      await DB.modify('jobs', EXAMPLE_ID, j => j && { ...j, model_label: EXAMPLE_JOB.model_label, files: EXAMPLE_JOB.files, example: EXAMPLE_VERSION });
    }
    mark();
    return null;
  }
  await putExampleFiles();
  await DB.put('jobs', { ...EXAMPLE_JOB, created_at: now(), finished_at: now() });
  mark();
  return EXAMPLE_ID;
}

/* ---------------- concepts (text → image) ---------------- */
async function conceptsSummary(fresh = []) {
  const items = (await DB.getAll('concepts')).sort((a, b) => a.created_at - b.created_at);
  return {
    items: items.slice(-24).reverse().map(({ blob, ...c }) => ({ ...c, url: `/api/concepts/file/${c.file}` })),
    total_cost: Math.round(items.reduce((s, c) => s + (c.cost || 0), 0) * 1000) / 1000,
    models: Object.fromEntries(Object.entries(P.CONCEPT_MODELS).map(([k, v]) => [k, { label: v.label, note: v.note, price: v.price }])),
    ...(fresh.length ? { new: fresh.map(f => `/api/concepts/file/${f}`) } : {}),
  };
}
function placeholderPng(seed) {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#f5f5f8'; g.fillRect(0, 0, 256, 256);
  g.fillStyle = ['#e65a5a', '#5aaae6', '#78c878', '#dcb450'][seed % 4];
  g.beginPath(); g.arc(128, 128, 70, 0, Math.PI * 2); g.fill();
  return new Promise(res => c.toBlob(res, 'image/png'));
}
async function createConcepts(payload) {
  const prompt = String(payload.prompt || '').trim();
  const model = payload.model || 'flux2-flash';
  if (!prompt) throw new HttpError(400, 'Describe the object first');
  if (!(model in P.CONCEPT_MODELS)) throw new HttpError(400, `Unknown image model '${model}'`);
  const count = Math.max(1, Math.min(4, parseInt(payload.count, 10) || 1));
  const stem = `concept-${Date.now()}`;
  let blobs;
  if (isMock()) { await sleep(800); blobs = await Promise.all(Array.from({ length: count }, (_, i) => placeholderPng(i))); }
  else {
    try { blobs = await Promise.all((await P.generateConcepts(getKey(), model, prompt.slice(0, 1000), count, payload.optimize !== false)).map(fetchBlob)); }
    catch (e) { throw new HttpError(502, String(e.message || e).slice(0, 500)); }
  }
  const cost = isMock() ? 0 : P.CONCEPT_MODELS[model].price;
  const fresh = [];
  for (const [i, b] of blobs.entries()) {
    const ext = (b.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
    const file = `${stem}-${i}.${['png', 'jpg', 'webp'].includes(ext) ? ext : 'png'}`;
    await DB.put('concepts', { file, prompt: prompt.slice(0, 1000), model, created_at: now(), cost, blob: b });
    fresh.push(file);
  }
  return conceptsSummary(fresh);
}

/* ---------------- files ---------------- */
async function fileResponse(blob, name, method, dl) {
  if (!blob) return fail(404, 'No such file');
  const headers = { 'Content-Type': blob.type || typeOf(name), 'Content-Length': String(blob.size), 'Cache-Control': 'no-cache' };
  if (dl != null) {
    const stem = dl.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^[ .]+|[ .]+$/g, '').slice(0, 150) || name.replace(/\.[^.]+$/, '');
    const fname = stem + extOf(name);
    headers['Content-Disposition'] = `attachment; filename="${fname.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(fname)}`;
  }
  return new Response(method === 'HEAD' ? null : blob, { status: 200, headers });
}

async function checkGlb(f) {
  if (f.size > 200 * 1024 * 1024) throw new HttpError(400, 'File too large (max 200 MB)');
  const magic = new TextDecoder().decode(new Uint8Array(await f.slice(0, 4).arrayBuffer()));
  if (magic !== 'glTF') throw new HttpError(400, 'Not a valid GLB file (bad magic bytes)');
  if (f.name && !f.name.toLowerCase().endsWith('.glb')) throw new HttpError(400, 'Only .glb files can be imported');
  return new Blob([f], { type: 'model/gltf-binary' });
}

/* ---------------- the router ---------------- */
let animationsFull = null;
const ROUTES = /^\/api\/(config|balance|jobs|concepts|clips|import|llm)(\/|$)/;
export const isApiPath = p => ROUTES.test(p);

export async function handle(request) {
  try { return await route(request); }
  catch (e) {
    if (e instanceof HttpError) return fail(e.status, e.message);
    console.error(e);
    return fail(500, String(e?.message || e));
  }
}

async function route(request) {
  const url = new URL(request.url);
  const path = url.pathname, method = request.method.toUpperCase();
  let m;

  if (path === '/api/config' && method === 'GET') {
    animationsFull ??= await fetch(new URL('animations.json', ASSETS)).then(r => (r.ok ? r.json() : [])).catch(() => []);
    return json({
      mock: isMock(), web: true,
      models: Object.entries(P.MODELS).map(([key, v]) => ({
        key, label: v.label, description: v.description, est_cost: v.est_cost, kind: v.kind, prompt_limit: v.prompt_limit, price: P.PRICES[key] || {},
        views: key in P.VIEW_SUPPORT ? { positional: !!P.VIEW_SUPPORT[key].positional } : null,
      })),
      animations: P.ANIMATIONS, animations_full: animationsFull,
      llm_models: Object.entries(P.LLM_MODELS).map(([id, label]) => ({ id, label })), has_fal_key: !!getKey(),
    });
  }
  if (path === '/api/llm' && method === 'POST') {
    // the AI animator's text model, through fal.ai with the visitor's key
    const key = getKey();
    if (!key) throw new HttpError(400, 'Add your fal.ai key (🔑 fal key, top right) to animate with it, or use an Anthropic key');
    const body = await request.json();
    try { return json(await P.askLlm(key, body)); } catch (e) { throw new HttpError(502, String(e.message || e).slice(0, 500)); }
  }
  if (path === '/api/balance') return json({ available: false, reason: 'web', checked_at: now() });

  // ---- jobs ----
  if (path === '/api/jobs' && method === 'GET') return json((await DB.getAll('jobs')).sort((a, b) => b.created_at - a.created_at));
  if (path === '/api/jobs' && method === 'POST') {
    const fd = await request.formData();
    const image = fd.get('image'), model = String(fd.get('model') || '');
    if (!(model in P.MODELS)) throw new HttpError(400, `Unknown model '${model}'`);
    if ((P.MODELS[model].kind || 'image') !== 'image') throw new HttpError(400, `'${model}' works on an existing 3D model — run it from the library`);
    const prompt = String(fd.get('prompt') || '').trim();
    if (prompt && (!P.MODELS[model].text_id || prompt.length > P.MODELS[model].prompt_limit || image))
      throw new HttpError(400, 'Choose a supported 3D prompt or one image input');
    if (!prompt && !(image instanceof Blob)) throw new HttpError(400, 'Add a prompt or image');
    const ext = prompt ? '' : readImage(image, 'image');
    const viewFiles = {};
    for (const v of P.VIEW_ORDER) { const f = fd.get(`view_${v}`); if (f instanceof Blob && f.size) viewFiles[v] = [f, readImage(f, `${v} view`)]; }
    let opts = {};
    try { opts = JSON.parse(String(fd.get('options') || '{}')); } catch {}
    if (!opts || typeof opts !== 'object' || Array.isArray(opts)) opts = {};
    const id = newId();
    delete opts.prompt;
    if (prompt) {
      if (Object.keys(viewFiles).length) throw new HttpError(400, 'Use either a prompt or photos');
      opts.prompt = prompt;
    }
    const input = prompt ? null : 'input' + ext;
    if (input) await DB.putFile(id, input, new Blob([image], { type: image.type || typeOf(input) }));
    const views = {};
    for (const v of P.usableViews(model, Object.fromEntries(Object.keys(viewFiles).map(k => [k, true])))) {
      const [f, vext] = viewFiles[v];
      views[v] = `view_${v}${vext}`;
      await DB.putFile(id, views[v], new Blob([f], { type: f.type || typeOf(views[v]) }));
    }
    opts.multiview = Object.keys(views).length > 0;
    const job = {
      id, status: 'queued', message: 'Queued', model, model_label: P.MODELS[model].label, options: opts,
      input_image: input, ...(Object.keys(views).length ? { views } : {}), original_name: prompt ? prompt.slice(0, 70) : image.name || 'image' + ext,
      created_at: now(), est_cost_usd: isMock() ? 0 : P.estimateCost(model, opts), files: {}, ...(isMock() ? { demo: true } : {}),
    };
    await DB.put('jobs', job);
    startJob(id);
    return json(job);
  }
  if ((m = path.match(/^\/api\/jobs\/([0-9a-f]{12})\/file\/([^/]+)$/)) && (method === 'GET' || method === 'HEAD')) {
    const name = decodeURIComponent(m[2]);
    return fileResponse(await DB.getFile(m[1], name), name, method, url.searchParams.get('dl'));
  }
  if ((m = path.match(/^\/api\/jobs\/([0-9a-f]{12})\/motion$/)) && method === 'POST') {
    const id = m[1], src = await DB.get('jobs', id);
    if (!src?.files?.glb || src.status !== 'done') throw new HttpError(400, 'Open a finished rigged model');
    if (isMock()) throw new HttpError(400, 'Hunyuan Motion requires a fal key');
    const { prompt, duration } = await request.json();
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 800 || !Number.isFinite(duration) || duration < 0.5 || duration > 12)
      throw new HttpError(400, 'Describe a motion and choose 0.5–12 seconds');
    const model = P.MODELS['hunyuan-motion'];
    const res = await fetch('https://fal.run/' + model.fal_id, {
      method: 'POST', headers: { ...P.authHeaders(getKey()), 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, duration, output_format: 'fbx' }),
    });
    await P.raiseFor(res, 'Motion');
    const url = (await res.json()).fbx_file?.url;
    if (!url) throw new HttpError(502, 'Motion returned no FBX file');
    const key = 'motion_' + newId(), file = key + '.fbx';
    await DB.putFile(id, file, await fetchBlob(url));
    await update(id, j => ({ files: { ...j.files, [key]: file }, est_cost_usd: (j.est_cost_usd || 0) + model.price.base }));
    return json({ file });
  }
  if ((m = path.match(/^\/api\/jobs\/([0-9a-f]{12})\/(derive|style)$/)) && method === 'POST') {
    const src = await DB.get('jobs', m[1]);
    if (!src) throw new HttpError(404, 'No such job');
    if (src.status !== 'done' || !src.files?.glb) throw new HttpError(400, 'Source job has no finished model');
    const ref = m[2] === 'style' ? await request.formData() : null;
    const payload = ref ? { model: 'meshy-n1', options: { original_uv: ref.get('original_uv') !== 'false' } } : await request.json();
    const model = payload.model;
    if (!(model in P.MODELS) || P.MODELS[model].kind !== 'mesh') throw new HttpError(400, `Unknown 3D-to-3D model '${model}'`);
    const opts = payload.options || {};
    delete opts.prompt;
    const style = ref?.get('style');
    let styleFile;
    if (model === 'meshy-n1') {
      if (!(style instanceof Blob) || !style.size || !['.jpg', '.jpeg', '.png', '.webp'].includes(readImage(style, 'reference')))
        throw new HttpError(400, 'Choose PNG, JPEG or WebP reference artwork');
      styleFile = 'style' + extOf(style.name);
    }
    let glb = await DB.getFile(src.id, src.files.glb);
    if (!glb) throw new HttpError(400, "The source model's file is missing");
    const yaw = (((parseInt(opts.facing_yaw, 10) || 0) % 360) + 360) % 360;
    delete opts.facing_yaw;
    if (yaw) {
      try { glb = await bakeYawRotation(glb, yaw); } catch (e) { throw new HttpError(400, `Could not apply facing rotation: ${e.message}`); }
    }
    const id = newId();
    if (styleFile) await DB.putFile(id, styleFile, style);
    await DB.putFile(id, 'input.glb', new Blob([glb], { type: 'model/gltf-binary' }));
    const job = {
      id, status: 'queued', message: 'Queued', model, model_label: P.MODELS[model].label, options: opts, input_image: 'input.glb',
      ...(styleFile ? { views: { style: styleFile } } : {}),
      source_job: src.id, original_name: src.original_name, ...(src.name ? { name: src.name } : {}),
      created_at: now(), est_cost_usd: isMock() ? 0 : P.estimateCost(model, opts), files: {}, ...(isMock() ? { demo: true } : {}),
    };
    await DB.put('jobs', job);
    startJob(id);
    return json(job);
  }
  if ((m = path.match(/^\/api\/jobs\/([0-9a-f]{12})\/retry$/)) && method === 'POST') {
    const j = await DB.get('jobs', m[1]);
    if (!j) throw new HttpError(404, 'No such job');
    if (j.status !== 'failed') throw new HttpError(400, 'Only failed jobs can be retried');
    if (!j.options?.prompt && (!j.input_image || !(await DB.getFile(j.id, j.input_image)))) throw new HttpError(400, 'The original input for this job is gone');
    delete j.fal;
    Object.assign(j, { status: 'queued', message: 'Queued (retry)', files: {}, created_at: now(), est_cost_usd: isMock() ? 0 : P.estimateCost(j.model, j.options || {}) });
    await DB.put('jobs', j);
    startJob(j.id);
    return json(j);
  }
  if ((m = path.match(/^\/api\/jobs\/([0-9a-f]{12})\/thumbnail$/)) && method === 'POST') {
    const j = await DB.get('jobs', m[1]);
    if (!j) throw new HttpError(404, 'No such job');
    const t = (await request.formData()).get('thumbnail');
    if (!(t instanceof Blob)) throw new HttpError(400, 'No thumbnail');
    if (t.size > 2 * 1024 * 1024) throw new HttpError(400, 'Thumbnail too large (max 2 MB)');
    await DB.putFile(j.id, 'thumbnail.png', new Blob([t], { type: 'image/png' }));
    return json(await update(j.id, cur => ({ files: { ...cur.files, thumbnail: 'thumbnail.png' } })));
  }
  if ((m = path.match(/^\/api\/jobs\/([0-9a-f]{12})$/))) {
    const j = await DB.get('jobs', m[1]);
    if (!j) throw new HttpError(404, 'No such job');
    if (method === 'GET') return json(j);
    if (method === 'PATCH') {
      const body = await request.json();
      if (typeof body.name !== 'string') throw new HttpError(400, 'Name must be a string');
      const name = body.name.replace(/[\x00-\x1f]/g, '').trim().slice(0, 120);
      return json(await DB.modify('jobs', j.id, cur => { if (!cur) return undefined; if (name) cur.name = name; else delete cur.name; return cur; }) ?? j);
    }
    if (method === 'DELETE') { await DB.del('jobs', j.id); await DB.delJobFiles(j.id); return json({ ok: true }); }
  }
  if (path === '/api/import' && method === 'POST') {
    // also how MeshForge saves an edited, rigged or animated model: optional name, label, source_job
    const form = await request.formData();
    const f = form.get('model_file');
    if (!(f instanceof Blob)) throw new HttpError(400, 'No file');
    const glb = await checkGlb(f);
    const name = f.name || 'model.glb';
    const id = newId();
    await DB.putFile(id, 'model.glb', glb);
    const edited = form.get('label') != null;
    const display = String(form.get('name') || '').replace(/[\x00-\x1f]/g, '').trim().slice(0, 120);
    const source = String(form.get('source_job') || '');
    const job = {
      id, status: 'done', message: edited ? 'Saved' : 'Imported', model: edited ? 'edit' : 'import',
      model_label: edited ? String(form.get('label')).slice(0, 60) || 'Edited in MeshForge' : 'Imported', options: {}, input_image: null,
      original_name: name, ...(display ? { name: display } : {}), ...(/^[0-9a-f]{12}$/.test(source) ? { source_job: source } : {}),
      created_at: now(), finished_at: now(), est_cost_usd: 0, files: { glb: 'model.glb' },
    };
    await DB.put('jobs', job);
    return json(job);
  }
  if ((m = path.match(/^\/api\/jobs\/([0-9a-f]{12})\/model$/)) && method === 'PUT') {
    // save over a model MeshForge saved before (never over a generated one: those cost money)
    const j = await DB.get('jobs', m[1]);
    if (!j) throw new HttpError(404, 'No such job');
    const converting = j.model === 'tripo-h35' && j.files?.source_fbx && !j.files.glb;
    if (j.model !== 'edit' && !converting) throw new HttpError(400, 'Only models saved from MeshForge can be replaced; save a new one instead');
    const f = (await request.formData()).get('model_file');
    if (!(f instanceof Blob)) throw new HttpError(400, 'No file');
    const name = converting ? 'converted-' + newId() + '.glb' : 'model.glb';
    await DB.putFile(j.id, name, await checkGlb(f));
    if (converting) return json(await DB.modify('jobs', j.id, cur => !cur || cur.files.glb ? cur :
      { ...cur, files: { ...cur.files, glb: name } }));
    return json(await DB.modify('jobs', j.id, cur => cur && { ...cur, finished_at: now(), files: { ...cur.files, glb: 'model.glb' } }));
  }

  // ---- concept images ----
  if (path === '/api/concepts' && method === 'GET') return json(await conceptsSummary());
  if (path === '/api/concepts' && method === 'POST') return json(await createConcepts(await request.json()));
  if ((m = path.match(/^\/api\/concepts\/file\/(concept-\d+-\d\.(?:png|jpg|jpeg|webp))$/)) && (method === 'GET' || method === 'HEAD')) {
    const c = await DB.get('concepts', m[1]);
    return fileResponse(c?.blob, m[1], method, null);
  }

  // ---- clip library ----
  if (path === '/api/clips' && method === 'GET') {
    return json((await DB.getAll('clips')).map(c => ({ id: c.id, name: c.name, duration: c.duration, bones: c.bones, created_at: c.created_at }))
      .sort((a, b) => (b.created_at || 0) - (a.created_at || 0)));
  }
  if (path === '/api/clips' && method === 'POST') {
    const payload = await request.json();
    if (!Array.isArray(payload.tracks) || !payload.tracks.length) throw new HttpError(400, 'Clip has no tracks');
    const id = newId();
    payload.name = String(payload.name || 'Clip').trim().slice(0, 80);
    payload.created_at = now();
    await DB.put('clips', { ...payload, id });
    return json({ id, name: payload.name });
  }
  if ((m = path.match(/^\/api\/clips\/([0-9a-f]{12})$/))) {
    const c = await DB.get('clips', m[1]);
    if (!c) throw new HttpError(404, 'No such clip');
    if (method === 'GET') { const { id, ...rest } = c; return json(rest); }
    if (method === 'DELETE') { await DB.del('clips', c.id); return json({ ok: true }); }
  }
  throw new HttpError(404, 'Not found');
}
