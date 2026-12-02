// Phones and tablets in portrait: the three columns (Make, the viewer, the Library) are shown one at
// a time, picked from a tab bar along the bottom (css/app.css, max-width 900px). On wider screens
// the bar is hidden and nothing here changes the layout.
const narrow = window.matchMedia('(max-width: 900px)');
const TABS = [['make', '✦', 'Make'], ['view', '◇', 'View'], ['lib', '▤', 'Library']];

const bar = document.createElement('nav');
bar.id = 'mTabs';
bar.setAttribute('aria-label', 'Panels');
bar.innerHTML = TABS.map(([k, icon, label]) => `<button type="button" data-tab="${k}"><b aria-hidden="true">${icon}</b>${label}</button>`).join('');
document.body.appendChild(bar);

export function showTab(tab) {
  document.body.dataset.mtab = tab;
  for (const b of bar.querySelectorAll('button')) {
    const on = b.dataset.tab === tab;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on);
    if (on) b.querySelector('.dot')?.remove();
  }
  // the viewer was laid out under the other tabs; let three.js pick up its size again
  if (tab === 'view') requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
}
// a quiet nudge when something new lands on a tab you're not looking at
export function flagTab(tab) {
  if (!narrow.matches || document.body.dataset.mtab === tab) return;
  const b = bar.querySelector(`[data-tab="${tab}"]`);
  if (b && !b.querySelector('.dot')) b.insertAdjacentHTML('beforeend', '<i class="dot" aria-label="new"></i>');
}
bar.addEventListener('click', e => { const b = e.target.closest('button'); if (b) showTab(b.dataset.tab); });

// start where there's something to see: the viewer once a model is up, else Make
const empty = document.getElementById('viewerEmpty');
showTab(empty && empty.style.display === 'none' ? 'view' : 'make');
// a model opening (from the library, a finished generation, an import) shows the viewer
if (empty) new MutationObserver(() => { if (narrow.matches && empty.style.display === 'none') showTab('view'); })
  .observe(empty, { attributes: true, attributeFilter: ['style'] });
// picking a model in the library on a phone: go and look at it
document.getElementById('right')?.addEventListener('click', e => {
  if (!narrow.matches || e.target.closest('button, input, select, a, .ver')) return;
  if (e.target.closest('.job')) setTimeout(() => showTab('view'), 50);
});
// a new job in the library while you're elsewhere
const lib = document.getElementById('jobList') || document.getElementById('right');
if (lib) {
  let n = lib.querySelectorAll('.job').length;
  new MutationObserver(() => { const m = lib.querySelectorAll('.job').length; if (n && m > n) flagTab('lib'); n = m; })
    .observe(lib, { childList: true, subtree: true });
}
