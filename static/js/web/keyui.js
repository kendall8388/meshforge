// Browser edition: the "🔑 fal key" button and dialog in the header, and the demo-mode badge.
import { clearKey, getKey, keyRemembered, looksLikeKey, saveKey } from './key.js';

const $ = id => document.getElementById(id);

async function checkKey(key) {
  // a status lookup for a request that doesn't exist: 401/403 = bad key, anything else = fal knows the key
  try {
    const r = await fetch('https://queue.fal.run/fal-ai/trellis-2/requests/00000000-0000-0000-0000-000000000000/status', { headers: { Authorization: `Key ${key}` } });
    if (r.status === 401 || r.status === 403) return { ok: false, msg: 'fal.ai rejected this key. Copy it again from fal.ai/dashboard/keys (both parts, with the colon).' };
    return { ok: true, msg: 'fal.ai accepted this key.' };
  } catch { return { ok: null, msg: "Couldn't reach fal.ai to check the key. Check your connection, or save it and try a run." }; }
}

function dialog() {
  const wrap = document.createElement('div');
  wrap.id = 'keyDlg';
  wrap.hidden = true;
  wrap.innerHTML = `
    <div id="keyBox" role="dialog" aria-modal="true" aria-labelledby="keyTitle">
      <div id="keyTitle">Your fal.ai API key</div>
      <p class="keyLead">MeshForge runs on <b>fal.ai</b>'s GPUs. With your own key you pay fal directly for each model you make (from about $0.10), with no markup and no account here.</p>
      <ol class="keySteps">
        <li>Sign up at <a href="https://fal.ai" target="_blank" rel="noopener">fal.ai</a> and add a payment method.</li>
        <li>Create a key at <a href="https://fal.ai/dashboard/keys" target="_blank" rel="noopener">fal.ai/dashboard/keys</a> (scope: API).</li>
        <li>Paste it here. It looks like <code>key-id:secret</code>.</li>
      </ol>
      <div class="keyRow">
        <input id="keyInput" type="password" autocomplete="off" spellcheck="false" placeholder="key-id:secret" aria-label="fal.ai API key">
        <button id="keyShow" type="button" title="Show or hide the key">Show</button>
      </div>
      <label class="keyRemember"><input type="checkbox" id="keyRemember"> Remember on this device <span>(otherwise it's forgotten when you close the tab)</span></label>
      <div id="keyStatus" role="status"></div>
      <p class="keyNote">🔒 The key stays in this browser and is only sent to fal.ai, from this page. Keyframe.it never sees it. Tip: make a key just for MeshForge, and set a spending limit in fal's billing settings.</p>
      <div class="modalBtns">
        <button id="keyRemove" type="button">Remove key</button>
        <span class="keySpacer"></span>
        <button id="keyCancel" type="button">Cancel</button>
        <button id="keySave" type="button" class="keyPrimary">Save key</button>
      </div>
    </div>`;
  document.body.appendChild(wrap);
  return wrap;
}

export function initKeyUI() {
  const btn = document.createElement('button');
  btn.className = 'hbtn';
  btn.id = 'keyBtn';
  const sync = () => {
    const has = !!getKey();
    btn.innerHTML = has ? '🔑 <span class="lbl">fal key</span> <span class="keyOk">✓</span>' : '🔑 <span class="lbl">Add your fal key</span>';
    btn.title = has ? 'Your fal.ai key is set. Click to change or remove it.' : 'Add your own fal.ai API key to generate models for real';
    btn.classList.toggle('setup', !has);
  };
  sync();
  $('headRight').insertBefore(btn, $('themeBtn'));

  const badge = $('mockBadge');
  badge.textContent = 'DEMO MODE · add your fal key to generate for real';
  badge.title = 'Without a key, generating returns a sample model so you can try everything for free';
  badge.style.cursor = 'pointer';
  badge.setAttribute('role', 'button');
  badge.tabIndex = 0;

  const dlg = dialog();
  let lastFocus = null;
  const open = () => {
    lastFocus = document.activeElement;
    $('keyInput').value = getKey();
    $('keyInput').type = 'password'; $('keyShow').textContent = 'Show';
    $('keyRemember').checked = keyRemembered();
    $('keyStatus').textContent = ''; $('keyStatus').className = '';
    $('keyRemove').hidden = !getKey();
    dlg.hidden = false;
    $('keyInput').focus();
  };
  const close = () => { dlg.hidden = true; lastFocus?.focus?.(); };
  const status = (msg, kind) => { $('keyStatus').textContent = msg; $('keyStatus').className = kind || ''; };
  btn.onclick = open;
  badge.onclick = open;
  badge.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } };
  $('keyCancel').onclick = close;
  dlg.onclick = e => { if (e.target === dlg) close(); };
  dlg.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Escape') close(); if (e.key === 'Enter' && e.target.id === 'keyInput') $('keySave').click(); });
  $('keyShow').onclick = () => {
    const show = $('keyInput').type === 'password';
    $('keyInput').type = show ? 'text' : 'password';
    $('keyShow').textContent = show ? 'Hide' : 'Show';
  };
  $('keyRemove').onclick = () => { clearKey(); sync(); location.reload(); };
  $('keySave').onclick = async () => {
    const k = $('keyInput').value.trim();
    if (!k) { status('Paste your key first.', 'err'); return; }
    if (!looksLikeKey(k)) { status("That doesn't look like a fal key (key-id:secret). Check you copied both parts.", 'err'); return; }
    $('keySave').disabled = true; status('Checking with fal.ai…');
    const r = await checkKey(k);
    $('keySave').disabled = false;
    if (r.ok === false) { status(r.msg, 'err'); return; }
    saveKey(k, $('keyRemember').checked);
    sync();
    status(r.msg + ' Reloading…', 'ok');
    setTimeout(() => location.reload(), 500);  // the model list and prices switch out of demo mode
  };
}
