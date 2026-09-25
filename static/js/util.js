// Small shared helpers: DOM lookup, escaping, storage, toasts, confirm dialog, formatting.

// per-browser preferences (lighting, last model + options); storage can be
// unavailable (private mode, blocked site data), so never let it throw
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem('meshforge.' + k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem('meshforge.' + k, JSON.stringify(v)); } catch {} },
};  // old checkbox

// escape text from files/users (names, bone names, errors) before innerHTML
const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
async function errText(res) {
  try { const j = await res.json(); return typeof j.detail === 'string' ? j.detail : JSON.stringify(j.detail ?? j); }
  catch { return `${res.status} ${res.statusText}`; }
}

// non-blocking notice; kind: 'error' | 'info' | 'ok'. Click to dismiss.
function toast(msg, kind = 'error') {
  const t = document.createElement('div');
  t.className = 'toast ' + kind;
  t.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  t.textContent = msg;
  const close = () => { t.classList.add('out'); setTimeout(() => t.remove(), 200); };
  t.onclick = close;
  setTimeout(close, Math.max(kind === 'error' ? 7000 : 3500, msg.length * 70));  // long ones stay readable
  $('toasts').appendChild(t);
  while ($('toasts').children.length > 4) $('toasts').firstChild.remove();
}

// in-app replacement for confirm(); resolves true/false
let confirmResolve = null;
function confirmDlg(title, msg, { ok = 'OK', danger = false } = {}) {
  if (confirmResolve) confirmResolve(false);
  $('confirmTitle').textContent = title;
  $('confirmMsg').textContent = msg;
  $('confirmYes').textContent = ok;
  $('confirmYes').classList.toggle('danger', danger);
  $('confirmDlg').hidden = false;
  $('confirmYes').focus();
  return new Promise(res => { confirmResolve = res; });
}
function closeConfirm(answer) {
  $('confirmDlg').hidden = true;
  const r = confirmResolve; confirmResolve = null;
  if (r) r(answer);
}
// (wired with getElementById: `$` is declared further down)
document.getElementById('confirmYes').onclick = () => closeConfirm(true);
document.getElementById('confirmNo').onclick = () => closeConfirm(false);
document.getElementById('confirmDlg').onclick = e => { if (e.target.id === 'confirmDlg') closeConfirm(false); };

const $ = id => document.getElementById(id);
const money = v => '$' + (Math.round(v * 1000) % 10 ? v.toFixed(3) : v.toFixed(2));

// library + polling
function ago(ts) {
  const s = Date.now() / 1000 - ts;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`;
  return new Date(ts * 1000).toLocaleDateString();
}

export { $, ago, closeConfirm, confirmDlg, errText, esc, money, store, toast };
