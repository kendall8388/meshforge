// The visitor's own fal.ai key (browser edition). "Remember on this device" keeps it in
// localStorage; otherwise it lives in sessionStorage until the tab closes. It is only ever sent
// to fal.ai, in the Authorization header of calls made from this page.
const KEY = 'meshforge.falKey';
const PREF = 'meshforge.falKeyRemember';
const safe = (fn, fallback) => { try { return fn(); } catch { return fallback; } };

export const getKey = () => safe(() => localStorage.getItem(KEY) ?? sessionStorage.getItem(KEY) ?? '', '');
export const keyRemembered = () => safe(() => {
  if (localStorage.getItem(KEY) != null) return true;
  if (sessionStorage.getItem(KEY) != null) return false;
  return localStorage.getItem(PREF) !== '0';
}, false);
export function saveKey(key, remember) {
  const k = String(key || '').trim();
  safe(() => {
    remember ? localStorage.removeItem(PREF) : localStorage.setItem(PREF, '0');
    localStorage.removeItem(KEY); sessionStorage.removeItem(KEY);
    if (k) (remember ? localStorage : sessionStorage).setItem(KEY, k);
  });
}
export const clearKey = () => saveKey('', keyRemembered());
/** fal keys look like "<key id>:<secret>" */
export const looksLikeKey = k => /^[\w-]{8,}:[\w-]{16,}$/.test(String(k).trim());
