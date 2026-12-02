// Place a rig by clicking a few markers on a front view of the model (Mixamo style): chin, groin,
// elbow, wrist, knee (one side is enough; the other is mirrored) and the tail tip if there is one.
// rig.js jointsFromMarkers turns them into every joint, depth included.
import * as THREE from 'three';
import { getDraft, jointsFromMarkers } from './rig.js';
import { renderShots } from './shots.js';
import { getStage, loadStageAO } from './sprite-render.js';
import { toast } from './util.js';

const SIZE = 640;
const LIST = [
  ['chin', 'Chin', '#fbbf24'], ['groin', 'Groin (where the legs meet)', '#fbbf24'],
  ['elbow', 'Elbow', '#f87171'], ['wrist', 'Wrist', '#f87171'], ['knee', 'Knee', '#60a5fa'],
];

export async function openMarkers(onDone) {
  const d = getDraft();
  if (!d) return toast('Place a skeleton first');
  await loadStageAO();
  const hasTail = d.joints.some(j => j.name === 'tail_end');
  const list = hasTail ? [...LIST, ['tailTip', 'Tail tip', '#a78bfa']] : LIST;
  const [[shot]] = renderShots({ views: ['front'], size: SIZE, frame: d.F, elevation: 0 });
  const cam = getStage().cam.clone();
  const M = d.root.matrix.clone(), Minv = M.clone().invert();
  const toPx = c => { const w = d.CF.toRoot(new THREE.Vector3(c[0], c[1], 0)).applyMatrix4(M).project(cam); return [(w.x + 1) / 2 * SIZE, (1 - w.y) / 2 * SIZE]; };
  const fromPx = (px, py) => { const w = new THREE.Vector3(px / SIZE * 2 - 1, 1 - py / SIZE * 2, 0).unproject(cam).applyMatrix4(Minv); const c = d.CF.toChar(w); return [c.x, c.y]; };

  const el = document.createElement('div');
  el.id = 'markerDlg';
  el.innerHTML = `<div class="mkBox" role="dialog" aria-modal="true" aria-label="Place markers">
    <div class="mkHead"><b>Place markers</b><span>Click each spot on the model, in order. Drag a marker to move it.</span></div>
    <div class="mkMain"><div class="mkPic"><canvas width="${SIZE}" height="${SIZE}"></canvas></div>
      <div class="mkSide"><ol class="mkList"></ol>
        <label class="opt"><input type="checkbox" class="mkMirror" checked> One side is enough (mirror it)</label>
        <div class="mkHint">The model is shown from the front: its right side is on your left.</div>
        <div class="mkBtns"><button type="button" class="mkCancel">Cancel</button><button type="button" class="mkApply accent" disabled>Place joints</button></div>
      </div></div></div>`;
  document.body.appendChild(el);
  const cv = el.querySelector('canvas'), g = cv.getContext('2d');
  const marks = {};  // key -> [px, py]
  let current = 0, dragging = null;
  const keys = () => (el.querySelector('.mkMirror').checked ? list.map(x => x[0]) : list.flatMap(([k]) => (['elbow', 'wrist', 'knee'].includes(k) ? [k + 'R', k + 'L'] : [k])));
  const labelOf = k => {
    const base = list.find(x => k.startsWith(x[0]));
    const side = /R$/.test(k) && k !== base[0] ? ' (its right: your left)' : /L$/.test(k) && k !== base[0] ? ' (its left: your right)' : '';
    return base[1] + side;
  };
  const colorOf = k => list.find(x => k.startsWith(x[0]))[2];
  const draw = () => {
    g.clearRect(0, 0, SIZE, SIZE);
    g.fillStyle = '#1b2230'; g.fillRect(0, 0, SIZE, SIZE);
    g.drawImage(shot, 0, 0, SIZE, SIZE);
    for (const [k, [x, y]] of Object.entries(marks)) {
      g.beginPath(); g.arc(x, y, 7, 0, Math.PI * 2); g.fillStyle = colorOf(k); g.fill();
      g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke();
      g.font = '12px system-ui, sans-serif'; g.fillStyle = '#fff'; g.strokeStyle = '#000'; g.lineWidth = 3;
      const t = labelOf(k).split(' (')[0]; g.strokeText(t, x + 10, y + 4); g.fillText(t, x + 10, y + 4);
    }
    const ks = keys();
    el.querySelector('.mkList').innerHTML = ks.map((k, i) => `<li class="${i === current ? 'on' : ''} ${marks[k] ? 'done' : ''}" data-i="${i}"><i style="background:${colorOf(k)}"></i>${labelOf(k)}</li>`).join('');
    el.querySelectorAll('.mkList li').forEach(li => { li.onclick = () => { current = +li.dataset.i; draw(); }; });
    el.querySelector('.mkApply').disabled = !ks.filter(k => k !== 'tailTip').every(k => marks[k]);
  };
  const pos = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * SIZE / r.width, (e.clientY - r.top) * SIZE / r.height]; };
  cv.onpointerdown = e => {
    const [x, y] = pos(e);
    const hit = Object.entries(marks).find(([, [mx, my]]) => Math.hypot(mx - x, my - y) < 10);
    if (hit) { dragging = hit[0]; cv.setPointerCapture(e.pointerId); return; }
    const ks = keys();
    const k = ks[current] || ks.find(q => !marks[q]);
    if (!k) return;
    marks[k] = [x, y];
    current = Math.max(0, ks.findIndex(q => !marks[q]));
    if (ks.every(q => marks[q])) current = ks.length;
    draw();
  };
  cv.onpointermove = e => { if (dragging) { marks[dragging] = pos(e); draw(); } };
  cv.onpointerup = () => { dragging = null; };
  el.querySelector('.mkMirror').onchange = () => { for (const k of Object.keys(marks)) if (!keys().includes(k)) delete marks[k]; current = 0; draw(); };
  const close = () => { el.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = e => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  el.querySelector('.mkCancel').onclick = close;
  el.querySelector('.mkApply').onclick = () => {
    const m = {};
    const cx = marks.groin ? fromPx(...marks.groin)[0] : 0;
    for (const [k, p] of Object.entries(marks)) {
      const c = fromPx(...p);
      if (['elbow', 'wrist', 'knee'].includes(k)) m[k + (c[0] >= cx ? 'R' : 'L')] = c;  // which side it was clicked on
      else m[k] = c;
    }
    try { jointsFromMarkers(m); close(); toast('Joints placed from your markers: check them from the side, then bind', 'ok'); onDone?.(); }
    catch (e) { toast(e.message); }
  };
  // markers start where the fitted skeleton already is, so a good fit needs only a check
  const J = n => d.joints.find(j => j.name === n)?.p;
  const seed = { chin: J('head') && [J('head').x, J('head').y - 0.01 * d.H], groin: J('thighL') && J('hips') && [J('hips').x, J('thighL').y + 0.015 * d.H],
    elbow: J('forearmR') && [J('forearmR').x, J('forearmR').y], wrist: J('handR') && [J('handR').x, J('handR').y], knee: J('shinR') && [J('shinR').x, J('shinR').y],
    tailTip: hasTail && J('tail_end') && [J('tail_end').x, J('tail_end').y] };
  for (const [k, c] of Object.entries(seed)) if (c) marks[k] = toPx(c);
  current = 0;
  draw();
}
