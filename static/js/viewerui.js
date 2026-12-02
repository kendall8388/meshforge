// Viewer toolbar and lighting-panel wiring.
import { S } from './state.js';
import { $, store } from './util.js';
import { L, L_DEFAULTS, applyLighting, setSurface, setView } from './viewer.js';
import { buildMapsPanel } from './inspect.js';

// ---------- lighting panel wiring ----------
$('lightBtn').onclick = () => {
  const p = $('lightPanel');
  p.hidden = !p.hidden;
  $('lightBtn').classList.toggle('on', !p.hidden);
  if (!p.hidden) { $('mapsPanel').hidden = true; $('mapsBtn').classList.remove('on'); }
};
$('mapsBtn').onclick = () => {
  const p = $('mapsPanel');
  p.hidden = !p.hidden;
  $('mapsBtn').classList.toggle('on', !p.hidden);
  if (!p.hidden) {
    buildMapsPanel();
    $('lightPanel').hidden = true; $('lightBtn').classList.remove('on');
  }
};
$('lightbox').onclick = () => $('lightbox').hidden = true;
$('statsBtn').onclick = () => {
  S.statsOn = !S.statsOn;
  $('statsBtn').classList.toggle('on', S.statsOn);
  if (S.currentModel) $('statsPanel').hidden = !S.statsOn;
};
const lpBind = [
  ['lp_preset', 'preset', 'value'], ['lp_env', 'env', 'number'], ['lp_exposure', 'exposure', 'number'],
  ['lp_key', 'key', 'number'], ['lp_keyAz', 'keyAz', 'number'], ['lp_keyEl', 'keyEl', 'number'],
  ['lp_keyColor', 'keyColor', 'value'], ['lp_fill', 'fill', 'number'], ['lp_bg', 'bg', 'value'],
  ['lp_shading', 'shading', 'value'], ['lp_tonemap', 'tonemap', 'value'], ['lp_shadows', 'shadows', 'checked'],
  ['lp_grid', 'grid', 'checked'], ['lp_spin', 'spin', 'checked'], ['lp_ao', 'ao', 'checked'], ['lp_aoStrength', 'aoStrength', 'number'],
  ['lp_view', 'view', 'value'], ['lp_wireOpacity', 'wireOpacity', 'number'],
];
for (const [id, key, kind] of lpBind) {
  $(id).oninput = e => {
    L[key] = kind === 'checked' ? e.target.checked
           : kind === 'number' ? parseFloat(e.target.value) : e.target.value;
    if (key === 'view' && L.view !== 'shaded') L.wireLast = L.view;
    applyLighting();
    store.set('lighting', L);
  };
}
function syncLightPanel() {
  for (const [id, key, kind] of lpBind) {
    if (kind === 'checked') $(id).checked = L[key]; else $(id).value = L[key];
  }
}
$('surfaceSel').onchange = e => setSurface(e.target.value);
$('wireBtn').onclick = () => setView(L.view === 'shaded' ? L.wireLast : 'shaded');
$('lp_reset').onclick = () => { Object.assign(L, L_DEFAULTS); syncLightPanel(); applyLighting(); store.set('lighting', null); };
syncLightPanel();

export { syncLightPanel };
