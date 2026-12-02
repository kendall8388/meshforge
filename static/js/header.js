// Header controls: light/dark theme and the fal wallet balance.
import { $, store, toast } from './util.js';
import { L, applyLighting } from './viewer.js';
import { syncLightPanel } from './viewerui.js';

// ---------- theme ----------
function applyThemeUI() {
  const light = document.documentElement.dataset.theme === 'light';
  $('themeBtn').textContent = light ? '☾' : '☀';
  $('themeBtn').title = light ? 'Switch to dark theme' : 'Switch to light theme';
  $('themeBtn').setAttribute('aria-label', $('themeBtn').title);
  applyLighting();  // "Match theme" viewer background
}
// On keyframe.it.com one setting covers every tool (window.KeyframeTheme, /theme.js); it fires
// "keyframe:theme" when the theme changes here, in another tab or with the OS.
const shared = () => window.KeyframeTheme;
function setTheme(t, remember = true) {
  if (shared() && remember) { shared().set(t); return; }
  document.documentElement.dataset.theme = t;
  if (remember) store.set('theme', t);
  applyThemeUI();
}
window.addEventListener('keyframe:theme', applyThemeUI);
$('themeBtn').onclick = () => {
  // the stock dark/light viewer backdrops follow the theme from now on
  if (L.bg === 'space' || L.bg === 'light') { L.bg = 'auto'; store.set('lighting', L); syncLightPanel(); }
  setTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
};
// follow OS changes until the user picks a theme themselves
matchMedia('(prefers-color-scheme: light)').addEventListener('change', e => {
  if (!shared() && !store.get('theme')) setTheme(e.matches ? 'light' : 'dark', false);
});
applyThemeUI();

// ---------- fal wallet balance ----------
let balanceInfo = null;
async function refreshBalance(force = false) {
  try {
    const res = await fetch('/api/balance' + (force ? '?refresh=1' : ''));
    if (!res.ok) throw new Error(res.status);
    balanceInfo = await res.json();
  } catch { return; }  // server unreachable — keep the last value
  const b = $('balanceBtn'), info = balanceInfo;
  b.classList.remove('low', 'empty', 'setup');
  if (info.available) {
    const amt = info.balance;
    b.querySelector('.lbl').textContent = 'fal balance';
    b.querySelector('.bal').textContent = new Intl.NumberFormat(undefined,
      { style: 'currency', currency: info.currency || 'USD' }).format(amt);
    b.classList.toggle('low', amt < 5);
    b.classList.toggle('empty', amt < 1);
    b.title = `fal.ai credit balance · checked ${new Date(info.checked_at * 1000).toLocaleTimeString()} · click to refresh`;
    b.hidden = false;
  } else if (info.reason === 'needs_admin_key' || info.reason === 'no_key') {
    // offer setup rather than hiding the feature
    b.querySelector('.lbl').textContent = 'Show fal balance';
    b.querySelector('.bal').textContent = '';
    b.classList.add('setup');
    b.title = 'Needs a fal Admin API key — click for setup';
    b.hidden = false;
  } else {
    b.title = 'Could not read the fal balance: ' + (info.detail || 'unknown error') + ' · click to retry';
    b.hidden = !b.querySelector('.bal').textContent;  // keep a stale value visible if we had one
  }
}
$('balanceBtn').onclick = async () => {
  if (balanceInfo && !balanceInfo.available &&
      (balanceInfo.reason === 'needs_admin_key' || balanceInfo.reason === 'no_key')) {
    toast(balanceInfo.has_admin_key
      ? 'fal rejected FAL_ADMIN_KEY for billing. Check that the key has the Admin scope at fal.ai/dashboard/keys.'
      : 'fal only shares your balance with an Admin API key.\nCreate one at fal.ai/dashboard/keys (scope: Admin), add FAL_ADMIN_KEY=… to your .env, then restart MeshForge.',
      'info');
    return;
  }
  await refreshBalance(true);
  if (balanceInfo?.available) toast('Balance updated', 'ok');
};
setInterval(() => refreshBalance(), 5 * 60 * 1000);

export { balanceInfo, refreshBalance };
