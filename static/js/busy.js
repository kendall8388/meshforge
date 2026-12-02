// A progress pill over the viewer for long jobs that run in the background worker
// (reduce, bind, remesh): the page stays usable while it shows.
let el = null;
export function busy(label) {
  if (!el) {
    el = document.createElement('div');
    el.id = 'busyPill';
    el.setAttribute('role', 'status');
    el.innerHTML = '<span class="bpLabel"></span><span class="bpBar"><i></i></span><span class="bpPct"></span>';
    (document.getElementById('viewerWrap') || document.body).appendChild(el);
  }
  el.hidden = false;
  const lab = el.querySelector('.bpLabel'), bar = el.querySelector('.bpBar i'), pct = el.querySelector('.bpPct');
  const set = (p, text) => {
    if (text) lab.textContent = text;
    const v = Math.max(0, Math.min(1, p || 0));
    bar.style.width = `${Math.round(v * 100)}%`;
    pct.textContent = `${Math.round(v * 100)}%`;
  };
  set(0, label);
  return { set, done() { el.hidden = true; } };
}
