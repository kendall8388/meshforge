// Still pictures of the model in the viewer: one pose, or a clip sampled as a contact sheet,
// from named camera angles around the character. Used by the scripting API (agents judge their
// animation from these) and the AI animator's self-check.
import * as THREE from 'three';
import { S } from './state.js';
import { L, renderer } from './viewer.js';
import { getStage, stageRender } from './sprite-render.js';
import { rigInfo } from './pose.js';

const DEG = Math.PI / 180;
export const SHOT_VIEWS = ['front', 'threeQuarter', 'side', 'right', 'left', 'back', 'top'];

// camera direction (from the character toward the camera) in root space
function viewDir(view, fwd, right, up, elevation = 12) {
  const d = new THREE.Vector3();
  switch (view) {
    case 'back': d.copy(fwd).negate(); break;
    case 'side': case 'right': d.copy(right); break;
    case 'left': d.copy(right).negate(); break;
    case 'threeQuarter': d.copy(fwd).add(right.clone().multiplyScalar(0.85)).normalize(); break;
    case 'top': return up.clone().add(fwd.clone().multiplyScalar(0.02)).normalize();
    default: d.copy(fwd);
  }
  return d.add(up.clone().multiplyScalar(Math.tan(elevation * DEG))).normalize();  // a little above
}

function boneMarkers(root, on) {
  const list = [];
  root.traverse(x => { if ((x.userData.helper || (x.isMesh && x.userData.bone)) && x.visible !== on) { list.push(x); x.visible = on; } });
  return list;
}

/** Pose the model at clip times; returns a function that puts every bone back. */
function poser(root, clip) {
  const saved = [];
  root.traverse(o => { if (o.isBone) saved.push([o, o.position.clone(), o.quaternion.clone(), o.scale.clone()]); });
  const mixer = clip ? new THREE.AnimationMixer(root) : null;
  const action = clip ? mixer.clipAction(clip) : null;
  if (action) action.play();
  return {
    at(t) { if (action) { action.time = t; mixer.update(0); } root.updateMatrixWorld(true); },
    done() {
      if (mixer) { mixer.stopAllAction(); mixer.uncacheRoot(root); }
      for (const [o, p, q, s] of saved) { o.position.copy(p); o.quaternion.copy(q); o.scale.copy(s); }
      root.updateMatrixWorld(true);
    },
  };
}

/**
 * Render the model in the viewer.
 * opts: { clip (THREE.AnimationClip or null for the pose as shown), times: [seconds], views: [...SHOT_VIEWS],
 *         size: px per cell }
 * Returns [[canvas per time] per view].
 */
export function renderShots(opts = {}) {
  const root = S.currentModel;
  if (!root) throw new Error('No model is open. Open one first (openModel / the library).');
  const views = (opts.views?.length ? opts.views : ['front']).map(v => {
    if (!SHOT_VIEWS.includes(v)) throw new Error(`Unknown view "${v}". Views: ${SHOT_VIEWS.join(', ')}`);
    return v;
  });
  const size = Math.max(64, Math.min(1024, Math.round(+opts.size || 256)));
  const times = opts.times?.length ? opts.times : [0];
  let fwd = new THREE.Vector3(0, 0, 1), right = new THREE.Vector3(-1, 0, 0);
  const up = new THREE.Vector3(0, 1, 0);
  if (opts.frame) { fwd = opts.frame.fwd.clone(); right = opts.frame.right.clone(); }
  else try { const I = rigInfo(root, S.animClips); fwd = I.fwd.clone(); right = I.right.clone(); } catch { /* a still model: face +z */ }
  // root space -> world (the viewer centres and scales the model; ignore the facing preview turn)
  const rq = new THREE.Quaternion();
  root.updateMatrixWorld(true);
  root.matrixWorld.decompose(new THREE.Vector3(), rq, new THREE.Vector3());
  fwd.applyQuaternion(rq); right.applyQuaternion(rq);
  const P = poser(root, opts.clip || null);
  const st = getStage();
  const markers = boneMarkers(root, false);
  const prevParent = root.parent;
  const out = views.map(() => []);
  try {
    // one frame for the whole set, so motion reads true between cells
    const box = new THREE.Box3(), tmp = new THREE.Box3();
    for (const t of times) { P.at(t); tmp.setFromObject(root, true); box.union(tmp); }
    const center = box.getCenter(new THREE.Vector3());
    const corners = [];
    for (let i = 0; i < 8; i++) corners.push(new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z));
    const radius = box.getSize(new THREE.Vector3()).length() / 2 || 1;
    st.pivot.rotation.set(0, 0, 0);
    st.pivot.add(root);  // borrow the model (its transform is world-relative: the stage pivot is the origin)
    st.ground.position.y = box.min.y;
    st.ground.scale.setScalar(radius * 8);
    st.ground.visible = true;
    st.r.toneMapping = renderer.toneMapping;
    st.r.toneMappingExposure = L.exposure;
    st.r.outputColorSpace = THREE.SRGBColorSpace;
    if (st.r.domElement.width !== size || st.r.domElement.height !== size) st.r.setSize(size, size, false);  // a new canvas is 300×150
    views.forEach((view, vi) => {
      const dir = viewDir(view, fwd, right, up, opts.elevation ?? 12);
      const cam = st.cam, D = radius * 6;
      cam.position.copy(center).addScaledVector(dir, D);
      cam.up.copy(view === 'top' ? fwd : up);
      cam.lookAt(center);
      cam.updateMatrixWorld(true);
      // fit the box in view
      const inv = cam.matrixWorldInverse;
      let hw = 0, hh = 0;
      for (const c of corners) { const p = c.clone().applyMatrix4(inv); hw = Math.max(hw, Math.abs(p.x)); hh = Math.max(hh, Math.abs(p.y)); }
      const half = Math.max(hw, hh) * 1.08;
      Object.assign(cam, { left: -half, right: half, top: half, bottom: -half, near: 0.01, far: D * 3 });
      cam.updateProjectionMatrix();
      const kd = new THREE.Vector3(-0.55, 0.8, 0.65).normalize().applyQuaternion(cam.quaternion);
      st.key.position.copy(center).addScaledVector(kd, D);
      st.key.target.position.copy(center);
      const sc = st.key.shadow.camera;
      Object.assign(sc, { left: -radius * 2, right: radius * 2, top: radius * 2, bottom: -radius * 2, near: 0.1, far: D * 3 });
      sc.updateProjectionMatrix();
      st.key.color.set(L.keyColor);
      st.key.intensity = 0.6 + L.key * 0.9;
      st.amb.intensity = 0.25 + L.fill;
      for (const t of times) {
        P.at(t);
        stageRender(st, cam, radius * 0.1, true);
        const c = document.createElement('canvas'); c.width = c.height = size;
        const x = c.getContext('2d');
        x.drawImage(st.r.domElement, 0, 0);
        if (opts.grid) drawGrid(x, opts.grid, view, root, cam, size);
        if (opts.overlay) drawJoints(x, opts.overlay, root, cam, size);
        out[vi].push(c);
      }
    });
  } finally {
    if (prevParent) prevParent.add(root); else st.pivot.remove(root);
    markers.forEach(m => { m.visible = true; });
    P.done();
  }
  return out;
}

// a measuring grid in character space over a render, so a vision model (or a person) can read
// coordinates off the picture: horizontal lines are heights (y), vertical lines are x in front/back
// views and z (forward) in side views. grid: { toRoot(Vector3 char) -> root, min: [x,y,z], max: [x,y,z], step }
function drawGrid(x, g, view, root, cam, size) {
  const side = ['side', 'right', 'left'].includes(view);
  if (!['front', 'back', 'side', 'right', 'left'].includes(view)) return;
  const step = g.step || 0.1;
  const P = (cx, cy, cz) => { const v = g.toRoot(new THREE.Vector3(cx, cy, cz)).applyMatrix4(root.matrixWorld).project(cam); return [(v.x + 1) / 2 * size, (1 - v.y) / 2 * size]; };
  const [x0, y0, z0] = g.min, [x1, y1, z1] = g.max;
  const hc = side ? 'z' : 'x', h0 = side ? z0 : x0, h1 = side ? z1 : x1;
  const at = (h, y) => (side ? P((x0 + x1) / 2, y, h) : P(h, y, (z0 + z1) / 2));
  x.font = '10px monospace'; x.lineWidth = 1;
  const r = v => Math.round(v * 100) / 100;
  for (let y = Math.floor(y0 / step) * step; y <= y1 + 1e-9; y += step) {
    const a = at(h0, y), b = at(h1, y), major = Math.abs(Math.round(y / (2 * step)) * 2 * step - y) < 1e-6;
    x.strokeStyle = major ? 'rgba(120,220,255,0.55)' : 'rgba(120,220,255,0.22)';
    x.beginPath(); x.moveTo(a[0], a[1]); x.lineTo(b[0], b[1]); x.stroke();
    if (major) { x.fillStyle = 'rgba(160,230,255,0.95)'; x.fillText(`y=${r(y)}`, Math.min(a[0], b[0]) + 2, a[1] - 2); }
  }
  for (let h = Math.floor(h0 / step) * step; h <= h1 + 1e-9; h += step) {
    const a = at(h, y0), b = at(h, y1), major = Math.abs(Math.round(h / (2 * step)) * 2 * step - h) < 1e-6;
    x.strokeStyle = major ? 'rgba(255,200,120,0.5)' : 'rgba(255,200,120,0.2)';
    x.beginPath(); x.moveTo(a[0], a[1]); x.lineTo(b[0], b[1]); x.stroke();
    if (major) { x.fillStyle = 'rgba(255,215,150,0.95)'; x.fillText(`${hc}=${r(h)}`, a[0] + 2, Math.max(a[1], b[1]) - 3); }
  }
}

// joints drawn over a render: lines to the parent, dots coloured by side, names beside them
function drawJoints(x, joints, root, cam, size) {
  const scr = new Map();
  for (const j of joints) {
    const v = j.p.clone().applyMatrix4(root.matrixWorld).project(cam);
    scr.set(j.name, [(v.x + 1) / 2 * size, (1 - v.y) / 2 * size]);
  }
  x.lineWidth = 2; x.strokeStyle = 'rgba(255,255,255,0.85)';
  for (const j of joints) {
    if (!j.parent || !scr.has(j.parent)) continue;
    const [a, b] = [scr.get(j.parent), scr.get(j.name)];
    x.beginPath(); x.moveTo(a[0], a[1]); x.lineTo(b[0], b[1]); x.stroke();
  }
  x.font = '10px monospace';
  for (const j of joints) {
    const [px, py] = scr.get(j.name);
    x.fillStyle = j.prop ? '#a78bfa' : /R(_end)?$/.test(j.name) ? '#f87171' : /L(_end)?$/.test(j.name) ? '#60a5fa' : '#fbbf24';
    x.beginPath(); x.arc(px, py, j.tip ? 2.5 : 4, 0, Math.PI * 2); x.fill();
    if (!j.tip) {
      x.fillStyle = 'rgba(0,0,0,0.6)'; const w = x.measureText(j.name).width;
      x.fillRect(px + 5, py - 6, w + 4, 12);
      x.fillStyle = '#fff'; x.fillText(j.name, px + 7, py + 3);
    }
  }
}

/** A labelled grid: one row per view, one column per time. Returns a canvas. */
export function contactSheet(rows, times, views, { title = '' } = {}) {
  const cell = rows[0][0].width, lab = 18, gap = 6, head = title ? 22 : 0, side = views.length > 1 ? 84 : 0;
  const cols = times.length;
  const c = document.createElement('canvas');
  c.width = side + cols * (cell + gap) + gap;
  c.height = head + rows.length * (cell + lab + gap) + gap;
  const x = c.getContext('2d');
  x.fillStyle = '#15171B'; x.fillRect(0, 0, c.width, c.height);
  x.font = '12px monospace';
  if (title) { x.fillStyle = '#E6E8EC'; x.fillText(title, gap, 15); }
  rows.forEach((row, ri) => {
    const py = head + gap + ri * (cell + lab + gap);
    if (side) { x.fillStyle = '#9AA0AA'; x.fillText(views[ri], gap, py + lab + cell / 2); }
    row.forEach((img, ci) => {
      const px = side + gap + ci * (cell + gap);
      // light checker so a transparent background reads as one
      for (let yy = 0; yy < cell; yy += 16) for (let xx = 0; xx < cell; xx += 16) {
        x.fillStyle = ((xx + yy) / 16) % 2 ? '#2A2E36' : '#23262D';
        x.fillRect(px + xx, py + lab + yy, 16, 16);
      }
      x.drawImage(img, px, py + lab);
      x.fillStyle = '#C9CCD2';
      x.fillText(`#${ci}  ${(Math.round(times[ci] * 100) / 100).toFixed(2)}s`, px + 2, py + 13);
    });
  });
  return c;
}

export const png = c => c.toDataURL('image/png');
