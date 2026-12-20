// The browser edition's copy of providers.py: models, prices, request payloads and the fal.ai
// queue client. Keep it in step with providers.py (same keys, prices and payload rules) so the
// local and web editions generate the same thing.
//
// fal queue API:
//   submit : POST https://queue.fal.run/<model-id>   (body = model input JSON)
//   status : GET  <status_url from submit>
//   result : GET  <response_url from submit>
// Auth header: "Authorization: Key <FAL_KEY>". fal accepts these calls straight from a web page
// (CORS), so the visitor's key goes from their browser to fal and nowhere else.

import catalog from './catalog.json' with { type: 'json' };
import { quote } from '../quote.js';

export const QUEUE_BASE = 'https://queue.fal.run';
export const REST_BASE = 'https://rest.fal.ai';

// Curated picks shown first in the clip browser (the full library is assets/animations.json)
export const ANIMATIONS = [
  { id: 0, label: 'Idle' }, { id: 1, label: 'Walk' }, { id: 30, label: 'Casual walk' },
  { id: 14, label: 'Run' }, { id: 16, label: 'Sprint' }, { id: 466, label: 'Jump' },
  { id: 452, label: 'Backflip' }, { id: 22, label: 'Funny dance' }, { id: 591, label: 'Hip-hop dance' },
  { id: 28, label: 'Wave hello' }, { id: 4, label: 'Attack' }, { id: 96, label: 'Kung-fu punch' },
  { id: 8, label: 'Death' },
];

export const MODELS = {
  'trellis-2': { label: 'TRELLIS 2 (Microsoft)', fal_id: 'fal-ai/trellis-2', kind: 'image',
    description: 'Excellent geometry + baked textures. Fast and inexpensive.',
    est_cost: '$0.25 / $0.30 / $0.35 at 512 / 1024 / 1536 resolution' },
  'rodin-fast': { label: 'Rodin v2.5 Fast (Hyper3D)', fal_id: 'fal-ai/hyper3d/rodin/v2.5/fast', kind: 'image',
    description: 'Cheapest option on the menu — great for quick drafts and iteration.', est_cost: '$0.10 / generation' },
  'pixal3d': { label: 'Pixal3D', fal_id: 'fal-ai/pixal3d', kind: 'image',
    description: 'High-fidelity geometry and realistic textures from one image; optional clean remesh and vertex budget.',
    est_cost: '$0.30 at 1024 · $0.42 at 1536 resolution' },
  'hunyuan-31-rapid': { label: 'Hunyuan 3D v3.1 Rapid (Tencent)', fal_id: 'fal-ai/hunyuan-3d/v3.1/rapid/image-to-3d', kind: 'image',
    description: 'Faster, cheaper Hunyuan 3.1 — good drafts with optional PBR.', est_cost: '$0.225 base, +$0.15 with PBR' },
  'tripo-h31': { label: 'Tripo H3.1', fal_id: 'tripo3d/h3.1/image-to-3d', kind: 'image',
    description: 'Strong all-rounder with PBR by default; optional HD textures, detailed geometry and quad mesh.',
    est_cost: '$0.30 / gen · +$0.10 HD textures · +$0.20 detailed geometry · +$0.05 quad' },
  'hunyuan-31-pro': { label: 'Hunyuan 3D v3.1 Pro (Tencent)', fal_id: 'fal-ai/hunyuan-3d/v3.1/pro/image-to-3d', kind: 'image',
    description: 'Premium quality, optional true PBR materials.', est_cost: '$0.375 base, +$0.15 with PBR' },
  'hunyuan3d-v3': { label: 'Hunyuan3D v3 (Tencent)', fal_id: 'fal-ai/hunyuan3d-v3/image-to-3d', kind: 'image',
    description: 'Previous-generation Hunyuan, same price as v3.1 Pro. Optional PBR.', est_cost: '$0.375 base, +$0.15 with PBR' },
  'rodin-v25': { label: 'Rodin v2.5 (Hyper3D)', fal_id: 'fal-ai/hyper3d/rodin/v2.5', kind: 'image',
    description: 'Full-quality Rodin (High tier, ~500K tris) — detailed, production-ready meshes.', est_cost: '$0.40 / generation' },
  'meshy-6': { label: 'Meshy 6', fal_id: 'fal-ai/meshy/v6/image-to-3d', kind: 'image',
    description: 'The same engine Meshy.ai runs — production-ready assets, optional PBR.', est_cost: '$0.80 / generation' },
  'tripo-p2': { label: 'Tripo P2', fal_id: 'tripo3d/p2/image-to-3d', kind: 'image',
    description: "Tripo's flagship — PBR by default, texture quality up to extreme, free quad mesh.",
    est_cost: '$1.10 / gen · $1.20 detailed · $1.30 extreme textures' },
  'meshy-71': { label: 'Meshy 7.1', fal_id: 'meshy/v7.1/image-to-3d', kind: 'image',
    description: "Detailed assets, optional PBR and quad topology.",
    est_cost: '$1.20 / generation (textured)' },
  // ---- 3D-to-3D (run on an existing library model) ----
  'meshy-rig': { label: 'Meshy Rigging', fal_id: 'fal-ai/meshy/rigging', kind: 'mesh',
    description: 'Auto-rig a humanoid model: skeleton + skin weights. Outputs GLB + FBX.', est_cost: '$0.20 / rig', timeout: 1800 },
  'meshy-rig-anim': { label: 'Meshy Rig + Animate', fal_id: 'fal-ai/meshy/rigging/multi-animation', kind: 'mesh',
    description: "Auto-rig, then apply clips from Meshy's motion library.", est_cost: '$0.20 + $0.12 per clip', timeout: 1800 },
  'meshy-remesh': { label: 'Meshy Remesh', fal_id: 'fal-ai/meshy/v5/remesh', kind: 'mesh',
    description: 'Retopologize (quad) or decimate (triangle) to a target polycount, preserving shape and textures.',
    est_cost: '$0.20 / run', timeout: 1800 },
  'meshy-retexture': { label: 'Meshy Retexture', fal_id: 'fal-ai/meshy/v5/retexture', kind: 'mesh',
    description: "Repaint an existing model's textures from a text prompt. Optional PBR.", est_cost: '$0.30 / run', timeout: 1800 },
};

export const PRICES = {
  'trellis-2': { base: 0.30, resolution: { 512: -0.05, 1536: 0.05 } },
  'rodin-fast': { base: 0.10 },
  'pixal3d': { base: 0.30, resolution: { 1536: 0.12 } },
  'hunyuan-31-rapid': { base: 0.225, pbr: 0.15 },
  'tripo-h31': { base: 0.30, hd_texture: 0.10, detailed_geometry: 0.20, quad: 0.05 },
  'hunyuan-31-pro': { base: 0.375, pbr: 0.15, multiview: 0.15 },
  'hunyuan3d-v3': { base: 0.375, pbr: 0.15, multiview: 0.15 },
  'rodin-v25': { base: 0.40 },
  'meshy-6': { base: 0.80 },
  'tripo-p2': { base: 1.10, texture_quality: { detailed: 0.10, extreme: 0.20 } },
  'meshy-71': { base: 1.20 },
  'meshy-rig': { base: 0.20 },
  'meshy-rig-anim': { base: 0.20, per_clip: 0.12 },
  'meshy-remesh': { base: 0.20 },
  'meshy-retexture': { base: 0.30 },
};

export const VIEW_ORDER = ['left', 'back', 'right'];
export const VIEW_SUPPORT = {
  'meshy-71': { fal_id: 'meshy/v7.1/multi-image-to-3d' },
  'tripo-h31': { fal_id: 'tripo3d/h3.1/multiview-to-3d', positional: true },
  'rodin-fast': {}, 'rodin-v25': {}, 'hunyuan-31-pro': {}, 'hunyuan3d-v3': {},
};

for (const [key, model] of Object.entries(catalog)) {
  MODELS[key] = model;
  PRICES[key] = model.price;
  if (model.views) VIEW_SUPPORT[key] = model.views;
}

export const CONCEPT_MODELS = {
  'flux2-flash': { label: 'FLUX.2 [flash]', fal_id: 'fal-ai/flux-2/flash', note: 'fast drafts', price: 0.0053 },
  'nano-banana': { label: 'Nano Banana (Gemini)', fal_id: 'fal-ai/nano-banana', note: 'best prompt following', price: 0.039 },
};
const CONCEPT_SUFFIX = '. Single object, centered, entire object in frame, three-quarter front view, ' +
  'plain white background, soft even studio lighting, no text, 3D model reference';

export function usableViews(modelKey, views) {
  if (!views || !(modelKey in VIEW_SUPPORT)) return [];
  const names = [];
  for (const v of VIEW_ORDER) {
    if (views[v]) names.push(v);
    else if (VIEW_SUPPORT[modelKey].positional) break;
  }
  return names;
}

export const estimateCost = (key, options) => quote(PRICES[key], options);

// Options here are also consumed by the standalone provider in providers.py.
export function endpoint(key, options, hasViews) {
  const model = MODELS[key];
  if (options.prompt) {
    if (!model.text_id || !options.prompt.trim() || options.prompt.length > model.prompt_limit)
      throw new Error('Unsupported or invalid 3D prompt');
    return model.text_id;
  }
  return (hasViews && VIEW_SUPPORT[key]?.fal_id) || model.fal_id;
}

function catalogInput(key, source, o, viewUrls, extra) {
  const image = o.prompt ? { prompt: o.prompt } : { image_url: source };
  const multi = extra.length ? { image_urls: [source, ...extra] } : image;
  const textured = o.finish !== 'bare';
  if (key === 'hyper-rig') {
    const p = { model_url: source, geometry_file_format: 'glb', bone_template: o.template || 'auto', skinning_method: o.skinning || 'shell' };
    if (p.bone_template === 'custom') {
      if (!o.anatomy?.trim()) throw new Error('Describe the custom skeleton');
      p.skeleton_description = o.anatomy.trim();
    }
    return p;
  }
  if (key === 'meshy-n1') {
    if (!viewUrls.style) throw new Error('Add a reference image');
    return { model_url: source, image_style_url: viewUrls.style, enable_original_uv: o.original_uv !== false };
  }
  if (key === 'hyper-low') {
    const p = { ...(o.prompt ? image : { image_urls: [source, ...extra] }), geometry_file_format: 'glb',
      face_count: o.faces || 4000, mesh_mode: o.topology === 'triangle' ? 'Raw' : 'Quad', material: o.material || 'Shaded' };
    if (o.template) Object.assign(p, { rigging: true, rigging_bone_template: o.template });
    return p;
  }
  if (key === 'tripo-h35') {
    const p = { ...multi, texture: textured, pbr: textured, geometry_quality: o.detailed_geometry ? 'detailed' : 'standard' };
    if (textured) p.texture_quality = o.finish || 'standard';
    if (o.faces) p.face_limit = o.faces;
    if (o.seed) p.model_seed = int(o.seed);
    return p;
  }
  if (key === 'hunyuan-36') {
    const p = { ...image, generate_type: textured ? 'Normal' : 'Geometry', face_count: o.faces || 30000, face_strict_mode: !!o.strict };
    if (extra.length) p.view_images = VIEW_ORDER.filter(v => viewUrls[v]).map(view => ({ view, image_url: viewUrls[view] }));
    if (textured) Object.assign(p, { enable_pbr: !!o.pbr, texture_resolution: o.finish || '4k' });
    return p;
  }
  // Meshy T2.5, T3 and 7.5 support a single paid request for the whole workflow.
  const p = { ...multi, pose_mode: o.pose || '', enable_pbr: textured && !!o.pbr };
  if (o.prompt && key !== 'meshy-t3') p.mode = textured ? 'full' : 'preview';
  else p.should_texture = textured;
  if (key === 'meshy-75') {
    p.should_remesh = !!(o.remesh || o.rig);
    if (o.ultra) p.geometry_resolution = '2k';
    if (o.low_poly) p.add_low_poly = true;
  }
  if (key !== 'meshy-t25') {
    if (textured) p.texture_resolution = o.finish || '2k';
    if (key === 'meshy-t3' || p.should_remesh) p.topology = o.topology || (key === 'meshy-t3' ? 'quad' : 'triangle');
  }
  if (o.faces && p.should_remesh !== false) p.target_polycount = o.faces;
  if (o.rig) {
    p.enable_rigging = true;
    if (o.skeleton) p.skeleton_template = o.skeleton;
    if (o.animate) Object.assign(p, { enable_animation: true, animation_action_id: o.clip ?? 1 });
  }
  return p;
}

const int = v => parseInt(v, 10);
/** sourceUrl: image data URI / URL for kind=image, fal storage URL for kind=mesh. */
export function buildInput(modelKey, sourceUrl, options, viewUrls = {}) {
  const extra = VIEW_ORDER.filter(v => v in viewUrls).map(v => viewUrls[v]);
  const o = options;
  if (Object.hasOwn(catalog, modelKey)) return catalogInput(modelKey, sourceUrl, o, viewUrls, extra);
  if (modelKey === 'trellis-2') {
    const p = { image_url: sourceUrl };
    if (['512', '1024', '1536'].includes(String(o.resolution))) p.resolution = int(o.resolution);
    if (['1024', '2048', '4096'].includes(String(o.texture_size))) p.texture_size = int(o.texture_size);
    if (o.seed) p.seed = int(o.seed);
    return p;
  }
  if (modelKey === 'pixal3d') {
    const p = { image_url: sourceUrl };
    if (['1024', '1536'].includes(String(o.resolution))) p.resolution = int(o.resolution);
    if (['1024', '2048', '4096'].includes(String(o.texture_size))) p.texture_size = int(o.texture_size);
    if (/^\d+$/.test(String(o.decimation_target ?? ''))) p.decimation_target = Math.max(5000, Math.min(1586021, int(o.decimation_target)));
    if ('remesh' in o) p.remesh = !!o.remesh;
    if (o.seed) p.seed = int(o.seed);
    return p;
  }
  if (modelKey === 'rodin-fast' || modelKey === 'rodin-v25') {
    const p = { image_urls: [sourceUrl, ...extra], material: o.pbr ? 'PBR' : 'Shaded' };
    if (o.hd_texture) p.hd_texture = true;
    if (o.seed) p.seed = int(o.seed);
    return p;
  }
  if (modelKey === 'tripo-h31') {
    const p = extra.length ? { image_urls: [sourceUrl, ...extra] } : { image_url: sourceUrl };
    if (o.hd_texture) p.texture_quality = 'detailed';
    if (o.detailed_geometry) p.geometry_quality = 'detailed';
    if (o.quad) p.quad = true;
    if (o.seed) p.model_seed = int(o.seed);
    return p;
  }
  if (modelKey === 'tripo-p2') {
    const p = { image_url: sourceUrl };
    if (['standard', 'detailed', 'extreme'].includes(o.texture_quality)) p.texture_quality = o.texture_quality;
    if (o.quad) p.quad = true;
    if (o.seed) p.model_seed = int(o.seed);
    return p;
  }
  if (['hunyuan3d-v3', 'hunyuan-31-pro', 'hunyuan-31-rapid'].includes(modelKey)) {
    const p = { input_image_url: sourceUrl };
    if (modelKey !== 'hunyuan-31-rapid') for (const [v, url] of Object.entries(viewUrls)) p[`${v}_image_url`] = url;
    if (o.pbr) p.enable_pbr = true;
    if (o.seed && modelKey !== 'hunyuan-31-rapid') p.seed = int(o.seed);
    return p;
  }
  if (modelKey === 'meshy-6' || modelKey === 'meshy-71') {
    let p = { image_url: sourceUrl, should_texture: true };
    if (extra.length && modelKey === 'meshy-71') p = { image_urls: [sourceUrl, ...extra], should_texture: true };
    if (o.pbr) p.enable_pbr = true;
    if (['quad', 'triangle'].includes(o.topology)) p.topology = o.topology;
    return p;
  }
  if (modelKey === 'meshy-rig') return { model_url: sourceUrl, height_meters: parseFloat(o.height_meters) || 1.7 };
  if (modelKey === 'meshy-rig-anim') {
    const ids = (o.animation_action_ids || []).map(int);
    if (!ids.length) throw new Error('Pick at least one animation clip');
    return { model_url: sourceUrl, animation_action_ids: ids, height_meters: parseFloat(o.height_meters) || 1.7 };
  }
  if (modelKey === 'meshy-remesh') {
    const p = { model_url: sourceUrl, target_formats: ['glb'] };
    if (['quad', 'triangle'].includes(o.topology)) p.topology = o.topology;
    if (o.target_polycount) p.target_polycount = int(o.target_polycount);
    return p;
  }
  if (modelKey === 'meshy-retexture') {
    const prompt = String(o.text_style_prompt || '').trim();
    if (!prompt) throw new Error('Retexture needs a text style prompt');
    return { model_url: sourceUrl, text_style_prompt: prompt, enable_pbr: !!o.pbr };
  }
  throw new Error(`Unknown model: ${modelKey}`);
}

/* ---------------- fal.ai client ---------------- */

export class FalError extends Error {}

async function detailOf(res) {
  try {
    const body = await res.clone().json();
    let d = body && typeof body === 'object' && !Array.isArray(body) ? body.detail ?? body : body;
    if (Array.isArray(d)) d = d.map(x => (x && typeof x === 'object' ? x.msg ?? JSON.stringify(x) : String(x))).join('; ');
    return typeof d === 'string' ? d : JSON.stringify(d);
  } catch { return (await res.text().catch(() => '')).slice(0, 300) || res.statusText; }
}
/** throw with fal's own message (bad key, no object found…) instead of a bare status */
export async function raiseFor(res, what) {
  if (res.ok) return;
  const d = await detailOf(res);
  if (res.status === 401 || res.status === 403) throw new FalError(`${what} failed: fal.ai rejected the API key (${res.status}). Check it under 🔑 fal key.${d ? ' ' + d : ''}`);
  throw new FalError(`${what} failed (${res.status}): ${d}`);
}

export const authHeaders = key => ({ Authorization: `Key ${key}` });

/** Upload a blob to fal's CDN storage (free); returns its public URL. */
export async function uploadToFal(key, blob, fileName) {
  const type = blob.type || 'application/octet-stream';
  const r = await fetch(`${REST_BASE}/storage/upload/initiate?storage_type=fal-cdn-v3`, {
    method: 'POST', headers: { ...authHeaders(key), 'Content-Type': 'application/json' },
    body: JSON.stringify({ content_type: type, file_name: fileName }),
  });
  await raiseFor(r, 'Upload to fal storage');
  const info = await r.json();
  const up = await fetch(info.upload_url, { method: 'PUT', headers: { 'Content-Type': type }, body: blob });
  await raiseFor(up, 'Upload to fal storage');
  return info.file_url;
}

/** Text → 1–4 concept images (fal's synchronous endpoint). Returns image URLs. */
export async function generateConcepts(key, modelKey, prompt, count, optimize = true) {
  const m = CONCEPT_MODELS[modelKey];
  const payload = { prompt: prompt.trim() + (optimize ? CONCEPT_SUFFIX : ''), num_images: count, output_format: 'png' };
  if (modelKey === 'flux2-flash') payload.image_size = 'square_hd'; else payload.aspect_ratio = '1:1';
  const r = await fetch(`https://fal.run/${m.fal_id}`, {
    method: 'POST', headers: { ...authHeaders(key), 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  await raiseFor(r, 'Image generation');
  const images = (await r.json()).images || [];
  if (!images.length) throw new FalError('The image model returned no images');
  return images.slice(0, count).map(im => im.url);
}

/** Every (dotted_key, url) pair anywhere in a fal response. */
export function walkFiles(node, path = '') {
  const out = [];
  if (Array.isArray(node)) node.forEach((v, i) => out.push(...walkFiles(v, path ? `${path}_${i}` : String(i))));
  else if (node && typeof node === 'object') {
    if (typeof node.url === 'string') out.push([path || 'file', node.url]);
    for (const [k, v] of Object.entries(node)) if (k !== 'url') out.push(...walkFiles(v, path ? `${path}_${k}` : k));
  } else if (typeof node === 'string' && node.startsWith('http')) out.push([path || 'file', node]);
  return out;
}
export function urlExt(url) {
  try { const m = new URL(url).pathname.toLowerCase().match(/\.[a-z0-9]+$/); return m ? m[0] : ''; } catch { return ''; }
}
/** requested animation > rigged > bonus animations > pbr > plain model (as in providers.py) */
export function scoreGlb(name) {
  const n = name.toLowerCase();
  let s = 0;
  if (n.includes('armature')) s -= 10;
  if (n.includes('low_poly')) s -= 5;
  if (n.includes('animation')) s += 4;
  if (n.includes('basic')) s -= 3;
  if (n.includes('rigged')) s += 3;
  if (n.includes('pbr')) s += 2;
  if (n.includes('model') || n.includes('mesh')) s += 1;
  return s;
}
export const MODEL_EXTS = ['.glb', '.fbx', '.obj', '.usdz', '.stl'];
export const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp'];

/** The files of a finished result, named the way providers.generate names them. */
export function planDownloads(result, key) {
  const files = walkFiles(result);
  const glbs = files.filter(([, u]) => urlExt(u) === '.glb');
  if (!glbs.length && key === 'tripo-h35') {
    const fbx = files.find(([, url]) => urlExt(url) === '.fbx');
    if (fbx) return [{ key: 'source_fbx', name: 'source.fbx', url: fbx[1], required: true }];
  }
  if (!glbs.length) throw new FalError(`No GLB in response: ${Object.keys(result).join(', ')}`);
  // Hyper3D includes a separate, unanimated GLB alongside the complete model.
  const full = key === 'hyper-rig' && glbs.find(([name]) => name === 'model_mesh');
  const [, mainUrl] = full || glbs.reduce((a, b) => (scoreGlb(b[0]) > scoreGlb(a[0]) ? b : a));
  const plan = [{ key: 'glb', name: 'model.glb', url: mainUrl, required: true }];
  const thumb = files.find(([n, u]) => /thumbnail|rendered_image/i.test(n) && IMAGE_EXTS.includes(urlExt(u)));
  if (thumb) plan.push({ key: 'thumbnail', name: 'thumbnail.png', url: thumb[1] });
  const taken = new Set(['glb']);
  for (const [n, u] of files) {
    const ext = urlExt(u), low = n.toLowerCase();
    const isTex = IMAGE_EXTS.includes(ext) && low.includes('texture') && !low.includes('thumbnail');
    if ((!MODEL_EXTS.includes(ext) && !isTex) || u === mainUrl) continue;
    let base;
    if (isTex) {
      base = n.replace(/^textures?(_urls)?_?\d*_?/i, 'tex_').replace(/^_+|_+$/g, '');
      if (!base.startsWith('tex')) base = 'tex_' + base;
    } else base = n.replace(/_(glb|fbx|obj|usdz|stl)$/i, '') || 'file';
    base = base.replace(/[^A-Za-z0-9_-]/g, '_');
    let key = base, i = 1;
    while (taken.has(key)) key = `${base}_${++i}`;
    taken.add(key);
    plan.push({ key, name: key + ext, url: u });
  }
  return plan;
}

// ---------- text models (the AI animator) ----------
export const LLM_ENDPOINT = 'openrouter/router';
export const LLM_MODELS = {
  'anthropic/claude-opus-5.5': 'Claude Opus 5.5 — best',
  'anthropic/claude-sonnet-5.5': 'Claude Sonnet 5.5 — balanced',
  'google/gemini-3.8-flash': 'Gemini 3.8 Flash — cheapest',
  'openai/gpt-6.1-sol': 'GPT-6.1 Sol',
};
/** One chat completion through fal's OpenRouter router (queue API). Returns { output, usage }. */
export async function askLlm(key, { model, system, prompt, max_tokens = 16000 }) {
  if (!LLM_MODELS[model]) throw new FalError(`Unknown model '${model}'`);
  const H = authHeaders(key);
  const r = await fetch(`${QUEUE_BASE}/${LLM_ENDPOINT}`, {
    method: 'POST', headers: { ...H, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, system_prompt: String(system).slice(0, 200000), prompt: String(prompt).slice(0, 200000), max_tokens: Math.max(256, Math.min(64000, max_tokens | 0)), temperature: 0.7 }),
  });
  await raiseFor(r, 'AI request');
  const { status_url: statusUrl, response_url: responseUrl } = await r.json();
  const t0 = Date.now();
  for (;;) {
    await new Promise(res => setTimeout(res, 1500));
    const s = await fetch(statusUrl, { headers: H });
    await raiseFor(s, 'AI status');
    if ((await s.json()).status === 'COMPLETED') break;
    if (Date.now() - t0 > 600000) throw new FalError('The AI model took too long (10 min)');
  }
  const res = await fetch(responseUrl, { headers: H });
  await raiseFor(res, 'AI result');
  const body = await res.json();
  if (body.error) throw new FalError(String(body.error).slice(0, 500));
  return { output: body.output || '', usage: body.usage || null };
}
