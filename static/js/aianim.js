// ✨ Animate with AI: describe a move, a language model keyframes it on the open rig (as the
// spec in pose.js), MeshForge builds the clip. Refine in plain words; optionally let the model
// look at frames of its own result and fix them.
// Providers: the visitor's Anthropic key (called straight from the page, as Keyframe.it's AI
// tools do — the key is shared with them), or fal.ai's model router (POST /api/llm: the browser
// edition uses the visitor's fal key, the local edition the server's).
import { AnimationMixer } from 'three';
import { S } from './state.js';
import { $, esc, toast } from './util.js';
import { refreshAnimSel } from './editor.js';
import { playClip } from './anim.js';
import { buildClip, inspectClip, rigInfo, skeletonGuide } from './pose.js';
import { contactSheet, renderShots } from './shots.js';
import { saveModel } from './persist.js';
import { draftGrid, getDraft, jointHint, setJoints } from './rig.js';

/* ---------- the instructions ---------- */
export const ANIMATION_BRIEF = `You animate 3D game characters by writing keyframes as JSON.

SPACE: everything is in CHARACTER space: +x = the character's RIGHT, +y = UP, +z = FORWARD (the way it faces). Distances in metres.

SPEC:
{ "name": "chop", "duration": 1.2, "loop": false,
  "keys": [
    { "t": 0, "bones": { "<bone>": { "rest": true } } },
    { "t": 0.4, "ease": "easeOut", "root": { "move": [0, 0, -0.05], "turn": { "yaw": 10 } },
      "bones": { "<upper arm>": { "aim": [0.2, 1, -0.3] }, "<forearm>": { "aim": [0, 0.5, -1], "twist": 0 }, "<spine bone>": { "rot": { "pitch": -15 } } } } ] }

BONE TARGETS (one per bone per key):
- "aim": [x, y, z] points the bone (from its joint toward its child joint) in that direction, in character space, regardless of what its parents do. Best for arms, legs, hands, feet, tails, props. Each bone's rest aim is listed below: change it gradually from there.
- "twist": degrees about the bone's own length (with aim).
- "rot": { "yaw", "pitch", "roll" } degrees, turning the bone from its REST pose, carried by its parents like a joint: yaw + = toward the character's left (counter-clockwise from above); pitch + = forward/down (a nod, a bow), negative = back/up; roll + = tilt toward the character's right. Best for hips, spine, neck, head.
- "rest": true = the bone's rest pose (use at t=0 or to settle).
- "curl": degrees, for finger bones: bends the finger toward the palm (carried by the hand).
HANDS: on a key, "hands": { "R": "fist", "L": "relaxed" } curls every finger of a hand at once: "open", "relaxed", "grip" (holding a tool), "fist", or degrees (the thumb bends half as much). Use it on every key of a clip on rigs with finger bones.
A bone with no keys stays at rest. A keyed bone holds its first key before it and its last key after it.

ROOT: "root": { "move": [x, y, z], "turn": {yaw, pitch, roll} } moves/turns the whole body from rest (hips). The feet are kept on the floor automatically: move[1] is how high the FEET are above the floor (a jump), not the hips — crouching needs no root move, bend the legs and the body lowers itself. Leave move[0]/move[2] at 0 for in-place cycles (walk/run/idle loops for games are in place).

EASES: "ease" on a key shapes the motion INTO that key: linear, easeIn, easeOut, easeInOut (default), step.

ANATOMY (use the listed rest aims to stay plausible):
- Knees bend one way only: when a leg bends, the thigh aims forward-down and the shin aims back-down (shin z < thigh z). Feet stay roughly flat: aim feet/toes forward ([0,-0.2,1] or so).
- Elbows bend one way: the forearm folds toward the front/up side of the upper arm, never backward past straight.
- Spine: spread a bend over the spine bones (each 5–20°) instead of one big rotation. Head counter-balances.
- Keep hands near the body's reach; don't aim limbs through the torso.
- Arms swing opposite to legs in walks and runs.
- A rig whose rest pose has the arms out (a T- or A-pose): aim the upper arms and forearms down ([±0.17, -1, 0]) for a relaxed stance; don't leave them at rest.

MAKE IT FEEL ALIVE: anticipation (small opposite move before the action), a clear key pose, overshoot and settle, overlap (head, hands, props trail the body by a few frames), arcs, holds on strong poses. Typical: idles 2–4 s, walks 1–1.2 s per cycle, runs 0.6–0.8 s, attacks 0.6–1.4 s, hits 0.3–0.6 s.

PARTS: a model can carry parts (a tool, a load). The spec's "parts": ["part_axe"] shows only those in this clip and hides the rest; leave it out to show them all.

RULES: 4–10 keys for primary movers, fewer for subtle ones. Use only bone names from the list. For loops set "loop": true (the end returns to the first pose automatically). Return ONLY the JSON object, in a \`\`\`json block.`;

function rigPrompt() {
  const g = skeletonGuide(S.currentModel, S.animClips);
  const lines = g.bones.map(b => `- ${b.name}${b.role ? ` [${b.role}]` : ''}: parent=${b.parent || '—'}, joint=[${b.joint.join(', ')}], rest aim=[${b.aim.join(', ')}]`);
  return `${ANIMATION_BRIEF}\n\nTHIS CHARACTER: height ${g.height} m, hips bone "${g.hips}", feet ${g.feet.join(', ') || '(none: no automatic grounding)'}.\nSKELETON (character space):\n${lines.join('\n')}`;
}

/* ---------- providers ---------- */
const AKEY = 'spine-studio:anthropic-key', APREF = 'spine-studio:anthropic-key-remember';  // shared with Keyframe.it
const safe = (fn, d) => { try { return fn(); } catch { return d; } };
const loadAKey = () => safe(() => localStorage.getItem(AKEY) ?? sessionStorage.getItem(AKEY) ?? '', '');
function saveAKey(k, remember) {
  safe(() => {
    localStorage.removeItem(AKEY); sessionStorage.removeItem(AKEY);
    remember ? localStorage.removeItem(APREF) : localStorage.setItem(APREF, '0');
    if (k) (remember ? localStorage : sessionStorage).setItem(AKEY, k.trim());
  });
}
const ANTHROPIC_MODELS = [
  ['claude-opus-5-5', 'Claude Opus 5.5 — best', 4, 20],
  ['claude-sonnet-5-5', 'Claude Sonnet 5.5 — balanced', 2, 10],
  ['claude-haiku-4-5-20251001', 'Claude Haiku 4.5 — fastest, cheapest', 1, 5],
];

async function callAnthropic(key, model, system, messages, onText) {
  let res;
  try { res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true', 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: 32000, stream: true, system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }], messages }),
  }); } catch { throw new Error("Couldn't reach Anthropic — check your connection (a VPN, firewall or ad blocker can block api.anthropic.com)."); }
  if (!res.ok) {
    let msg = `${res.status}`;
    try { const b = await res.json(); msg = b.error?.message || msg; } catch { /* keep status */ }
    if (res.status === 401) throw new Error('Anthropic rejected the API key. Check it and try again.');
    throw new Error(`Anthropic: ${msg}`);
  }
  // server-sent events: collect the text, ignore thinking
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = '', text = '', stop = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
      const data = chunk.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('');
      if (!data) continue;
      let ev; try { ev = JSON.parse(data); } catch { continue; }
      if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') { text += ev.delta.text; onText?.(text.length); }
      else if (ev.type === 'message_delta') stop = ev.delta?.stop_reason || stop;
      else if (ev.type === 'error') throw new Error(`Anthropic: ${ev.error?.message || 'stream error'}`);
    }
  }
  if (stop === 'refusal') throw new Error('The request was declined by the safety system.');
  return { text, cutoff: stop === 'max_tokens' };
}

async function callFal(model, system, messages) {
  // the router takes one prompt: fold the conversation into it (images can't go this way)
  const prompt = messages.map(m => {
    const t = typeof m.content === 'string' ? m.content : m.content.filter(c => c.type === 'text').map(c => c.text).join('\n');
    return `${m.role === 'assistant' ? 'YOUR PREVIOUS ANSWER' : 'USER'}:\n${t}`;
  }).join('\n\n');
  const res = await fetch('/api/llm', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, system, prompt, max_tokens: 32000 }) });
  if (!res.ok) {
    let msg = res.status; try { msg = (await res.json()).detail || msg; } catch { /* status */ }
    throw new Error(String(msg));
  }
  return { text: (await res.json()).output || '', cutoff: false };
}

function parseSpec(text, cutoff) {
  const m = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  let body = m ? m[1] : text;
  const a = body.indexOf('{'), b = body.lastIndexOf('}');
  if (a >= 0 && b > a) body = body.slice(a, b + 1);
  try { return JSON.parse(body); } catch {
    throw new Error(cutoff ? 'The answer ran out of room before finishing — try a simpler description.' : 'Could not read the animation the model returned — try again.');
  }
}

/* ---------- the session ---------- */
let convo = null;   // { system, messages, clipName }

function provider() { return $('aiProvider').querySelector('.on')?.dataset.v || 'anthropic'; }
async function ask(messages) {
  const system = convo.system;
  if (provider() === 'anthropic') {
    const key = $('aiKey').value.trim();
    if (!key) throw new Error('Enter your Anthropic API key first');
    saveAKey(key, $('aiRemember').checked);
    return callAnthropic(key, $('aiModel').value, system, messages, n => setStatus(`Writing keyframes… ${n} characters`));
  }
  return callFal($('aiModel').value, system, messages);
}

function setStatus(t, err = false) { $('aiStatus').textContent = t; $('aiStatus').classList.toggle('err', err); }

function applySpec(spec, replaceName) {
  if (replaceName) spec.name = replaceName;
  const { clip, warnings } = buildClip(S.currentModel, S.animClips, spec);
  if (!S.mixer) S.mixer = new AnimationMixer(S.currentModel);
  const i = S.animClips.findIndex(c => c.name === clip.name);
  if (i >= 0 && replaceName) { S.mixer?.stopAllAction(); S.mixer?.uncacheClip(S.animClips[i]); S.animClips[i] = clip; }
  else {
    let n = clip.name, k = 2;
    while (S.animClips.some(c => c.name === n)) n = `${clip.name} ${k++}`;
    clip.name = n; S.animClips.push(clip);
  }
  $('animBar').hidden = false;
  const idx = S.animClips.indexOf(clip);
  refreshAnimSel(idx); playClip(idx);
  S.dirty = true;
  return { clip, warnings };
}

async function review(clip) {
  // numbers always; pictures too when the provider can take them
  const report = inspectClip(S.currentModel, S.animClips, clip, 24);
  const n = 8, times = Array.from({ length: n }, (_, i) => (clip.duration * i) / (n - 1));
  const content = [{ type: 'text', text: `This is your animation as built on the rig. Measurements: ${JSON.stringify(report)}\nLook for: limbs bending the wrong way or through the body, feet sliding or off the floor, poses that don't read, a loop that doesn't close, motion that is too stiff or too small. Fix what is wrong and return the FULL corrected JSON (keep the name). If it is already good, return it unchanged.` }];
  if (provider() === 'anthropic') {
    const views = ['front', 'side'];
    const sheet = contactSheet(renderShots({ clip, times, views, size: 192 }), times, views, { title: clip.name });
    content.unshift({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: sheet.toDataURL('image/png').split(',')[1] } });
  }
  return content;
}

async function run(userText, { refine = false } = {}) {
  if (!S.currentModel) return toast('Open a model first');
  try { rigInfo(S.currentModel, S.animClips); } catch { setStatus('This model has no skeleton yet. Rig it first.', true); return; }
  $('aiGo').disabled = $('aiRefineGo').disabled = true;
  try {
    if (!refine || !convo) convo = { system: rigPrompt(), messages: [], clipName: null };
    convo.messages.push({ role: 'user', content: refine
      ? `Adjust the animation you produced: ${userText}\nKeep everything that wasn't asked to change. Return the FULL updated JSON.`
      : `Animate: "${userText}"\nPick a sensible duration. Return the JSON spec.` });
    setStatus('Asking the model…');
    let { text, cutoff } = await ask(convo.messages);
    let spec = parseSpec(text, cutoff);
    convo.messages.push({ role: 'assistant', content: '```json\n' + JSON.stringify(spec) + '\n```' });
    let { clip, warnings } = applySpec(spec, convo.clipName);
    convo.clipName = clip.name;
    if ($('aiReview').checked) {
      setStatus('Checking its own work…');
      convo.messages.push({ role: 'user', content: await review(clip) });
      ({ text, cutoff } = await ask(convo.messages));
      spec = parseSpec(text, cutoff);
      // keep the image out of later turns (cost): replace it with its text
      const last = convo.messages[convo.messages.length - 1];
      if (Array.isArray(last.content)) last.content = last.content.filter(c => c.type === 'text');
      convo.messages.push({ role: 'assistant', content: '```json\n' + JSON.stringify(spec) + '\n```' });
      ({ clip, warnings } = applySpec(spec, convo.clipName));
    }
    setStatus(`✓ "${clip.name}" — ${clip.duration.toFixed(2)} s. Refine it below, or save.${warnings.length ? ' Note: ' + warnings.join(' · ') : ''}`);
    $('aiRefineBox').hidden = false; $('aiSave').hidden = false;
  } catch (e) {
    convo?.messages.pop();
    setStatus(e.message, true);
  } finally { $('aiGo').disabled = $('aiRefineGo').disabled = false; }
}

/* ---------- panel ---------- */
const CHIPS = ['idle breathing', 'walk cycle', 'run cycle', 'overhead weapon chop', 'jump', 'wave hello', 'hit reaction', 'death fall', 'victory cheer', 'crouch and sneak'];
let cfg = null;
function fillModels() {
  const p = provider();
  $('aiAnthropicBox').hidden = p !== 'anthropic';
  $('aiFalBox').hidden = p !== 'fal';
  const list = p === 'anthropic' ? ANTHROPIC_MODELS.map(([id, label]) => ({ id, label })) : (cfg?.llm_models || []);
  $('aiModel').innerHTML = list.map(m => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join('');
  $('aiFalNote').textContent = cfg?.web
    ? (cfg.has_fal_key ? 'Uses the fal.ai key you added (🔑 top right). Billed by fal per token.' : 'Add your fal.ai key first (🔑 fal key, top right).')
    : 'Uses the server\'s FAL_KEY. Billed by fal per token.';
  const m = ANTHROPIC_MODELS.find(x => x[0] === $('aiModel').value);
  const per = m ? (8000 * m[2] + 5000 * m[3]) / 1e6 : 0.1;
  $('aiCost').textContent = p === 'anthropic' ? `About $${per.toFixed(2)} per animation${$('aiReview').checked ? ` ($${(per * 2.2).toFixed(2)} with self-check)` : ''}, billed to your key.` : 'About $0.02–0.20 per animation, depending on the model.';
}
export async function openAiPanel() {
  if (!S.currentModel) return toast('Open a model first');
  let rigged = true; try { rigInfo(S.currentModel, S.animClips); } catch { rigged = false; }
  if (!rigged) { toast('This model has no skeleton yet — rig it first (free), then animate it', 'info'); (await import('./rigui.js')).openRigPanel(); return; }
  $('editPanel').hidden = true; $('statsPanel').hidden = true; $('rigPanel').hidden = true;
  $('aiPanel').hidden = false;
  try { cfg = await (await fetch('/api/config')).json(); } catch { cfg = {}; }
  if (!$('aiKey').value) $('aiKey').value = loadAKey();
  $('aiRemember').checked = safe(() => localStorage.getItem(APREF) !== '0', true);
  if (!$('aiKey').value && cfg?.web && cfg.has_fal_key) {
    $('aiProvider').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === 'fal'));
  }
  fillModels();
  $('aiChips').innerHTML = CHIPS.map(c => `<button type="button">${esc(c)}</button>`).join('');
  $('aiChips').querySelectorAll('button').forEach(b => b.onclick = () => { $('aiPrompt').value = b.textContent; $('aiPrompt').focus(); });
  convo = null; $('aiRefineBox').hidden = true; $('aiSave').hidden = true; setStatus('');
}
$('aiClose').onclick = () => { $('aiPanel').hidden = true; if (S.statsOn && S.currentModel) $('statsPanel').hidden = false; };
$('aiProvider').querySelectorAll('button').forEach(b => b.onclick = () => {
  $('aiProvider').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
  fillModels();
});
$('aiModel').onchange = fillModels;
$('aiReview').onchange = fillModels;
$('aiGo').onclick = () => { const t = $('aiPrompt').value.trim(); if (!t) return toast('Describe the move first'); run(t); };
$('aiRefineGo').onclick = () => { const t = $('aiRefine').value.trim(); if (!t) return; run(t, { refine: true }); $('aiRefine').value = ''; };
$('aiRefine').onkeydown = e => { if (e.key === 'Enter') $('aiRefineGo').click(); };
$('aiSave').onclick = async () => {
  try { const job = await saveModel({ label: 'Animated in MeshForge' }); toast(`Saved to your library as "${job.name || job.original_name}"`, 'ok'); }
  catch (e) { toast(e.message); }
};

/* ---------- ✨ placing rig joints with a vision model ---------- */
/** Render the draft rig from the front and side over a coordinate grid and let Claude place every
 * joint. Needs an Anthropic key (fal's router can't take pictures). Returns the joints it set. */
export async function aiFitJoints({ model = 'claude-opus-5-5', status = () => {} } = {}) {
  const d = getDraft();
  if (!d) throw new Error('Place a skeleton first');
  const key = loadAKey();
  if (!key) throw new Error('Add your Anthropic key in ✨ AI animate first (it is shared with this)');
  const views = ['front', 'side'];
  const overlay = d.joints.map(j => ({ name: j.name, parent: j.parent, tip: j.end, prop: j.prop, p: d.CF.toRoot(j.p) }));
  const rows = renderShots({ clip: null, times: [0], views, size: 768, frame: d.F, elevation: 0, grid: draftGrid(d), overlay });
  const img = c => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: c.toDataURL('image/png').split(',')[1] } });
  const list = d.joints.map(j => `- ${j.name}${j.end ? ' (tip)' : ''}: ${jointHint(j.name)}; current guess [${j.p.toArray().map(v => Math.round(v * 100) / 100).join(', ')}]`).join('\n');
  const text = `You are rigging a 3D character for animation. Image 1 is the FRONT view, image 2 the SIDE view, both orthographic with a measuring grid in metres.
Coordinates: +x = the character's RIGHT (in the front view the character faces you, so its right is on the LEFT of the picture: read x from the grid labels, not from left/right of the image), +y = up from the floor, +z = forward (in the side view forward is to the RIGHT of the picture).
The coloured dots and labels are the current guesses (red = right side, blue = left side). Many are wrong. Place every joint where it belongs anatomically, INSIDE the body (the centre of the limb's cross-section, not on the surface), ignoring armour, clothing and held props. Read x from the front view and z from the side view; y from either. Keep left and right symmetric unless the pose isn't.
Joints:
${list}
Return ONLY JSON: {"joints": {"<name>": [x, y, z], ...}} with every joint.`;
  status('Looking at the model…');
  const { text: out, cutoff } = await callAnthropic(key, model, 'You place skeleton joints on 3D characters precisely.', [{ role: 'user', content: [img(rows[0][0]), img(rows[1][0]), { type: 'text', text }] }], n => status(`Placing joints… ${n}`));
  const spec = parseSpec(out, cutoff);
  const moves = {};
  for (const [name, at] of Object.entries(spec.joints || {})) {
    if (d.joints.some(j => j.name === name) && Array.isArray(at) && at.length === 3 && at.every(Number.isFinite)) moves[name] = at;
  }
  if (!Object.keys(moves).length) throw new Error('The model returned no usable joint positions');
  setJoints(moves, { mirror: false });
  return moves;
}
