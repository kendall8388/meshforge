// Browser edition, before first paint (a file, not inline, so a strict CSP can forbid inline
// scripts): the saved theme, and a trailing slash on the page URL so the service worker
// (web-sw.js, scope = this folder) controls the page.
(function () {
  if (!/\/$/.test(location.pathname) && !/\.[a-z0-9]+$/i.test(location.pathname)) {
    location.replace(location.pathname + '/' + location.search + location.hash);
    return;
  }
  if (window.KeyframeTheme) return;  // keyframe.it.com: /theme.js already set the shared theme
  var t = null;
  try { t = JSON.parse(localStorage.getItem('meshforge.theme')); } catch (e) {}
  if (t !== 'light' && t !== 'dark') t = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  document.documentElement.dataset.theme = t;
})();
