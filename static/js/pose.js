// Poses and animations from a plain description, for any rig MeshForge can load.
//
// The same spec is written by people (through the AI animator), by agents (window.meshforge)
// and by the language model behind the AI animator, so it avoids every rig's private axes:
//
//   { name, duration, loop, fps?, ground?: 'auto'|'none',
//     keys: [ { t, ease?, root?: { move: [right, up, forward], turn: {yaw, pitch, roll} },
//               hands?: { R: 'open'|'relaxed'|'grip'|'fist'|degrees, L: … },
//               bones: { <bone>: { aim: [right, up, forward], twist? } | { rot: {yaw, pitch, roll} } | { curl } } } ],
//     parts?: [names of the parts shown in this clip; the others are hidden] }
//
// Directions are in CHARACTER space: +x the character's right, +y up, +z the way it faces.
// aim points the bone (from its joint toward its child joint) along a direction in that space,
// whatever its parents are doing; twist turns it about its own length (degrees).
// rot turns the bone from its rest pose (degrees): yaw + = toward the character's left (seen from
// above, counter-clockwise), pitch + = forward/down (a nod, a bow), roll + = tilt toward the
// character's right. rot is carried along by the parent bones, like a joint.
// root.move is in metres from the rest position; with ground 'auto' (the default when the rig has
// feet) the hips are raised or lowered every frame so the lowest foot rests on the floor, and
// move[1] is then the height of the feet above it (a jump), not of the hips.
// A bone without keys stays in its rest pose; a keyed bone holds its first key before it and its
// last key after it ({ rest: true } keys the rest pose), and eases between keys. A key's ease shapes
// the motion INTO that key.
// curl bends a finger bone toward the palm (degrees, carried by the hand like rot); hands curls every
// finger of a hand at once (open 0, relaxed 25, grip 80, fist 100; the thumb half as much).
// parts: a model can carry several parts (an axe, a pickaxe, a bundle of logs); each clip shows only
// the ones it lists, by scaling the rest to nothing for that clip.
import * as THREE from 'three';
import { describe, facing, usableClips } from './anim-import.js';

const DEG = Math.PI / 180;
const EASES = {
  linear: x => x,
  easeIn: x => x * x * x,
  easeOut: x => 1 - (1 - x) ** 3,
  easeInOut: x => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2),
  step: x => (x < 1 ? 0 : 1),
};
const v3 = a => new THREE.Vector3(+a[0] || 0, +a[1] || 0, +a[2] || 0);
export const HAND_POSES = { open: 0, relaxed: 25, grip: 80, fist: 100 };
const r3 = x => Math.round(x * 1000) / 1000;
const need = (ok, msg) => { if (!ok) throw new Error(msg); };

// ---------- the rig, as the spec sees it ----------
// Everything is measured in the model's own space (the loaded file's units, normally metres),
// at rest, so nothing the viewer does (centring, scaling, playing a clip) changes the answers.
const cache = new WeakMap();
/** Call after changing a model's skeleton. */
export function forgetRig(root) { cache.delete(root); }
export function rigInfo(root, clips = []) {
  const hit = cache.get(root);
  if (hit && hit.clips === clips.length) return hit.info;
  const d = describe(root, usableClips(clips));
  need(d, 'This model has no skeleton. Rig it first: 🦴 Rig it yourself (rig.start) or Meshy Rig / Animate.');
  root.updateMatrixWorld(true);
  const rootInv = root.matrixWorld.clone().invert();
  const fwd = facing(d).normalize();
  const up = new THREE.Vector3(0, 1, 0);
  const right = fwd.clone().cross(up).normalize();  // the character's right
  // character space <-> root space
  const C = new THREE.Matrix4().makeBasis(right, up, fwd);
  const toRoot = a => v3(a).applyMatrix4(C);
  const fromRoot = v => { const m = C.clone().invert(); return v.clone().applyMatrix4(m); };
  const boneSet = new Set(d.bones);
  const info = { d, root, bones: d.bones, rest: d.rest, byName: new Map(), right, up, fwd, C, toRoot, fromRoot };
  // parents that are not bones (an "Armature" node): fixed, in root space
  const parentRot = new Map();
  for (const b of d.bones) {
    info.byName.set(b.name, b);
    if (!boneSet.has(b.parent)) {
      const q = new THREE.Quaternion();
      rootInv.clone().multiply(b.parent.matrixWorld).decompose(new THREE.Vector3(), q, new THREE.Vector3());
      parentRot.set(b, q);
    }
  }
  info.parentRot = parentRot;
  // each bone's direction in its own frame: toward its main child joint; a tip bone (hand, head,
  // toe) carries on its parent's direction
  const kids = b => b.children.filter(c => boneSet.has(c));
  const roleOfBone = new Map([...d.byRole].map(([r, b]) => [b, r]));
  const dirLocal = new Map();
  for (const b of d.bones) {
    const ks = kids(b);
    let child = ks.sort((x, y) => d.rest.get(y).lp.length() - d.rest.get(x).lp.length())[0];
    // the spine runs up the middle: hips, spine and neck aim at the next central bone, not a shoulder or leg
    const roleOf2 = c => roleOfBone.get(c) || (d.spine.includes(c) ? 'spine' : '');
    const role = roleOf2(b);
    const want = { hips: ['spine', 'neck'], spine: ['spine', 'neck', 'head'], neck: ['neck', 'head'], l_thigh: ['l_calf'], r_thigh: ['r_calf'] }[role];
    if (want) {
      const pref = ks.find(c => want.includes(roleOf2(c)));
      if (pref) child = pref;
    }
    if (child && d.rest.get(child).lp.length() > 1e-6) dirLocal.set(b, d.rest.get(child).lp.clone().normalize());
  }
  for (const b of d.bones) {
    if (dirLocal.has(b)) continue;
    // tip: the parent's segment direction (root space) seen from this bone at rest
    const p = boneSet.has(b.parent) ? b.parent : null;
    const pd = p && dirLocal.get(p) ? dirLocal.get(p).clone().applyQuaternion(d.rest.get(p).q) : up.clone();
    dirLocal.set(b, pd.applyQuaternion(d.rest.get(b).q.clone().invert()).normalize());
  }
  info.dirLocal = dirLocal;
  info.role = b => roleOfBone.get(b) || (d.spine.includes(b) ? 'spine' : null);
  // hands with finger bones: which bones curl, and which way the palm faces (root space)
  info.hands = {};
  const FINGER = /(thumb|index|middle|ring|pinky|finger)/i;
  for (const [side, role] of [['R', 'r_hand'], ['L', 'l_hand']]) {
    const hand = d.byRole.get(role);
    if (!hand) continue;
    const fingers = [];
    hand.traverse(o => { if (o !== hand && boneSet.has(o) && FINGER.test(o.name)) fingers.push(o); });
    if (!fingers.length) continue;
    const at = b => d.rest.get(b).p;
    const f = dirLocal.get(hand).clone().applyQuaternion(d.rest.get(hand).q).normalize();
    const find = re => fingers.find(b => re.test(b.name) && /1|proximal|base/i.test(b.name)) || fingers.find(b => re.test(b.name));
    const idx = find(/index/i), pin = find(/pinky|little/i), th = find(/thumb/i);
    let t = idx && pin ? at(idx).clone().sub(at(pin)) : th ? at(th).clone().sub(at(hand)) : fwd.clone();
    t.addScaledVector(f, -t.dot(f));
    if (t.lengthSq() < 1e-10) t = fwd.clone().addScaledVector(f, -fwd.dot(f));
    t.normalize();
    const palm = (side === 'R' ? t.clone().cross(f) : f.clone().cross(t)).normalize();
    info.hands[side] = { hand, fingers, palm, thumbs: new Set(fingers.filter(b => /thumb/i.test(b.name))) };
  }
  info.hips = d.hips;
  info.tops = d.bones.filter(b => !boneSet.has(b.parent));
  // feet for grounding: toes if the rig has them, else feet
  info.feet = ['l_toe', 'r_toe', 'l_foot', 'r_foot'].map(r => d.byRole.get(r)).filter(Boolean);
  // the floor and height come from the meshes at rest, as drawn, so they match what you see
  const box = new THREE.Box3();
  {
    const saved = [];
    root.traverse(o => { if (o.isBone && o.userData.restLocal) { saved.push([o, o.position.clone(), o.quaternion.clone(), o.scale.clone()]); const r = o.userData.restLocal; o.position.copy(r.p); o.quaternion.copy(r.q); o.scale.copy(r.s); } });
    root.updateMatrixWorld(true);
    const v = new THREE.Vector3();
    root.traverse(o => {
      if (!o.isMesh || o.userData.bone || o.userData.helper || !o.geometry?.attributes.position) return;
      const M = rootInv.clone().multiply(o.matrixWorld), n = o.geometry.attributes.position.count;
      if (o.isSkinnedMesh) o.skeleton.update();
      const step = Math.max(1, Math.floor(n / 20000));
      for (let i = 0; i < n; i += step) { if (o.isSkinnedMesh) o.getVertexPosition(i, v); else v.fromBufferAttribute(o.geometry.attributes.position, i); box.expandByPoint(v.applyMatrix4(M)); }
    });
    for (const [o, p, q, s] of saved) { o.position.copy(p); o.quaternion.copy(q); o.scale.copy(s); }
    root.updateMatrixWorld(true);
  }
  const lowest = box.isEmpty() ? Math.min(...d.bones.map(b => d.rest.get(b).p.y)) : box.min.y;
  const highest = box.isEmpty() ? Math.max(...d.bones.map(b => d.rest.get(b).p.y)) : box.max.y;
  info.floor = lowest;
  info.height = highest - lowest;
  cache.set(root, { clips: clips.length, info });
  return info;
}

/** The skeleton as an agent or a language model needs it: names, roles, parents, where each joint
 * sits and which way each bone points at rest, all in character space. */
export function skeletonGuide(root, clips = []) {
  const I = rigInfo(root, clips);
  const bones = I.bones.map(b => {
    const r = I.rest.get(b), p = I.fromRoot(r.p.clone().setY(r.p.y - I.floor));
    const dir = I.fromRoot(I.dirLocal.get(b).clone().applyQuaternion(r.q));
    return {
      name: b.name, parent: I.bones.includes(b.parent) ? b.parent.name : null, role: I.role(b),
      joint: [r3(p.x), r3(p.y), r3(p.z)], aim: [r3(dir.x), r3(dir.y), r3(dir.z)],
    };
  });
  return { height: r3(I.height), facing: 'character space: +x right, +y up, +z forward', hips: I.hips.name, feet: I.feet.map(b => b.name), bones };
}

// ---------- spec -> clip ----------
function eulerQuat(I, rot) {
  // yaw about up (+ = toward the character's left), pitch about the left axis (+ = forward/down),
  // roll about forward (+ = toward the character's right): all in root space
  const q = new THREE.Quaternion();
  const yaw = (+rot.yaw || 0) * DEG, pitch = (+rot.pitch || 0) * DEG, roll = (+rot.roll || 0) * DEG;
  const left = I.right.clone().negate();
  q.setFromAxisAngle(I.up, yaw)
    .multiply(new THREE.Quaternion().setFromAxisAngle(left, pitch))
    .multiply(new THREE.Quaternion().setFromAxisAngle(I.fwd, roll));
  return q;
}

/** Validate and normalise a spec; returns { spec, warnings }. Throws with a fix-it message. */
export function checkSpec(I, input) {
  need(input && typeof input === 'object', 'The animation spec must be an object: { name, duration, loop, keys: [...] }');
  const warnings = [];
  const name = String(input.name || 'Animation').slice(0, 60).trim() || 'Animation';
  const duration = +input.duration;
  need(duration >= 0.05 && duration <= 60, 'duration must be between 0.05 and 60 seconds');
  need(Array.isArray(input.keys) && input.keys.length >= 1 && input.keys.length <= 500, 'keys must be an array of 1 to 500 keys');
  const fps = Math.max(5, Math.min(60, Math.round(+input.fps || 30)));
  const ground = input.ground === 'none' || !I.feet.length ? 'none' : 'auto';
  const unknown = new Set();
  const keys = input.keys.map((k, i) => {
    need(k && typeof k === 'object', `keys[${i}] must be an object`);
    let t = +k.t;
    if (!(t >= 0)) { t = +k.time; }
    need(t >= 0 && Number.isFinite(t), `keys[${i}].t must be a time in seconds (0 to duration)`);
    if (t > duration + 1e-6) { warnings.push(`keys[${i}] at ${t}s is past the end (${duration}s); clamped`); t = duration; }
    const ease = k.ease == null ? 'easeInOut' : String(k.ease);
    need(EASES[ease], `keys[${i}].ease "${ease}" — use one of ${Object.keys(EASES).join(', ')}`);
    const bones = {};
    // hands: every finger of a hand at once
    if (k.hands && typeof k.hands === 'object') {
      for (const [side, how] of Object.entries(k.hands)) {
        const H = I.hands[String(side).toUpperCase().slice(0, 1)];
        if (!H) { warnings.push(`keys[${i}].hands.${side}: this rig has no finger bones on that hand`); continue; }
        const deg = typeof how === 'number' ? how : HAND_POSES[String(how)];
        need(Number.isFinite(deg), `keys[${i}].hands.${side} must be ${Object.keys(HAND_POSES).join(', ')} or degrees`);
        for (const b of H.fingers) bones[b.name] = { curl: H.thumbs.has(b) ? deg * 0.45 : deg };
      }
    }
    for (const [bn, v] of Object.entries(k.bones || {})) {
      const b = I.byName.get(bn) || [...I.byName.values()].find(x => x.name.toLowerCase() === bn.toLowerCase());
      if (!b) { unknown.add(bn); continue; }
      need(v && typeof v === 'object', `keys[${i}].bones.${bn} must be { aim: [x,y,z], twist } or { rot: {yaw, pitch, roll} }`);
      if (v.aim != null) {
        need(Array.isArray(v.aim) && v.aim.length === 3 && v.aim.every(Number.isFinite) && v3(v.aim).lengthSq() > 1e-8,
          `keys[${i}].bones.${bn}.aim must be a non-zero [right, up, forward] direction`);
        bones[b.name] = { aim: v.aim.map(Number), twist: +v.twist || 0 };
      } else if (v.rot != null) {
        const rot = Array.isArray(v.rot) ? { yaw: v.rot[0], pitch: v.rot[1], roll: v.rot[2] } : v.rot;
        need(typeof rot === 'object' && ['yaw', 'pitch', 'roll'].every(a => rot[a] == null || Number.isFinite(+rot[a])),
          `keys[${i}].bones.${bn}.rot must be { yaw, pitch, roll } in degrees`);
        bones[b.name] = { rot: { yaw: +rot.yaw || 0, pitch: +rot.pitch || 0, roll: +rot.roll || 0 } };
      } else if (v.curl != null) {
        need(Number.isFinite(+v.curl), `keys[${i}].bones.${bn}.curl must be degrees`);
        bones[b.name] = { curl: +v.curl };
      } else if (v.rest) bones[b.name] = { rest: true };
      else throw new Error(`keys[${i}].bones.${bn} needs aim, rot, curl or rest:true`);
    }
    let root = null;
    if (k.root) {
      const mv = k.root.move, turn = k.root.turn;
      if (mv != null) need(Array.isArray(mv) && mv.length === 3 && mv.every(Number.isFinite), `keys[${i}].root.move must be [right, up, forward] in metres`);
      if (turn != null) need(typeof turn === 'object', `keys[${i}].root.turn must be { yaw, pitch, roll } in degrees`);
      root = { move: mv ? mv.map(Number) : null, turn: turn ? { yaw: +turn.yaw || 0, pitch: +turn.pitch || 0, roll: +turn.roll || 0 } : null };
    }
    return { t, ease, bones, root };
  }).sort((a, b) => a.t - b.t);
  if (unknown.size) warnings.push(`Unknown bones ignored: ${[...unknown].join(', ')}. Bones: ${I.bones.map(b => b.name).join(', ')}`);
  const loop = !!input.loop;
  let parts = null;
  if (input.parts != null) {
    need(Array.isArray(input.parts) && input.parts.every(x => typeof x === 'string'), 'parts must be a list of part names (listParts)');
    parts = input.parts;
  }
  return { spec: { name, duration, loop, fps, ground, keys, parts }, warnings };
}

// per-bone tracks of local rotations at the bone's own key times
function sampleTrack(track, t, rest) {
  if (!track || !track.length) return rest.clone();
  if (t <= track[0].t) return track[0].q.clone();
  const last = track[track.length - 1];
  if (t >= last.t) return last.q.clone();
  let i = 0;
  while (track[i + 1].t < t) i++;
  const a = track[i], b = track[i + 1];
  const x = EASES[b.ease]((t - a.t) / Math.max(1e-6, b.t - a.t));
  return a.q.clone().slerp(b.q, x);
}
function sampleVec(track, t, rest) {
  if (!track || !track.length) return rest.clone();
  if (t <= track[0].t) return track[0].v.clone();
  const last = track[track.length - 1];
  if (t >= last.t) return last.v.clone();
  let i = 0;
  while (track[i + 1].t < t) i++;
  const a = track[i], b = track[i + 1];
  return a.v.clone().lerp(b.v, EASES[b.ease]((t - a.t) / Math.max(1e-6, b.t - a.t)));
}

/** Turn a checked spec into per-bone tracks (local rotations), resolved parent-first. */
function resolve(I, spec) {
  const tracks = new Map();   // bone -> [{t, q, ease}]
  const restQ = b => I.rest.get(b).lq;
  const worldAt = new Map();  // memo: `${bone.id}@${t}` -> root-space rotation
  const parentWorld = (b, t) => {
    if (I.parentRot.has(b)) return I.parentRot.get(b).clone();
    return boneWorld(b.parent, t);
  };
  const boneWorld = (b, t) => {
    const key = `${b.id}@${t}`;
    if (worldAt.has(key)) return worldAt.get(key).clone();
    const w = parentWorld(b, t).multiply(sampleTrack(tracks.get(b), t, restQ(b)));
    worldAt.set(key, w);
    return w.clone();
  };
  for (const b of I.bones) {  // parents come first (bones are sorted by depth)
    const keyed = spec.keys.filter(k => k.bones[b.name] || (b === I.hips && k.root?.turn));
    if (!keyed.length) continue;
    const tr = [];
    for (const k of keyed) {
      const v = k.bones[b.name];
      const Wr = I.rest.get(b).q;  // rest rotation, root space
      let q;
      if (v?.aim) {
        const Wp = parentWorld(b, k.t);
        const cand = Wp.clone().multiply(restQ(b));
        const d0 = I.dirLocal.get(b).clone().applyQuaternion(cand).normalize();
        const d1 = I.toRoot(v.aim).normalize();
        let W = new THREE.Quaternion().setFromUnitVectors(d0, d1).multiply(cand);
        if (v.twist) W = new THREE.Quaternion().setFromAxisAngle(d1, v.twist * DEG).multiply(W);
        q = Wp.invert().multiply(W);
      } else if (v?.curl != null) {
        // bend toward the palm, about the axis across the finger, in the bone's own frame
        const side = Object.values(I.hands).find(h => h.fingers.includes(b));
        const dir = I.dirLocal.get(b).clone().applyQuaternion(Wr).normalize();
        const palm = side ? side.palm : I.up.clone().negate();
        let axis = dir.clone().cross(palm);
        if (axis.lengthSq() < 1e-8) axis = I.right.clone();
        axis.normalize().applyQuaternion(Wr.clone().invert());
        q = restQ(b).clone().multiply(new THREE.Quaternion().setFromAxisAngle(axis, v.curl * DEG));
      } else {
        let R = v?.rot ? eulerQuat(I, v.rot) : new THREE.Quaternion();  // rest:true = no turn
        if (b === I.hips && k.root?.turn) R = eulerQuat(I, k.root.turn).multiply(R);
        // rest * (Wr^-1 * R * Wr): a turn about character axes, from the bone's rest pose
        q = restQ(b).clone().multiply(Wr.clone().invert().multiply(R).multiply(Wr));
      }
      tr.push({ t: k.t, q: q.normalize(), ease: k.ease });
    }
    tracks.set(b, tr);
    worldAt.clear();  // this bone's posed rotations changed: later bones recompute through it
  }
  // root motion: hips offset in character metres
  const moves = spec.keys.filter(k => k.root?.move).map(k => ({ t: k.t, v: v3(k.root.move), ease: k.ease }));
  return { tracks, moves };
}

const restPositions = I => new Map(I.bones.map(b => [b, I.rest.get(b).lp.clone()]));

/** Build a THREE.AnimationClip from a spec. Returns { clip, warnings, spec }. */
export function buildClip(root, clips, input) {
  const I = rigInfo(root, clips);
  const { spec, warnings } = checkSpec(I, input);
  const { tracks, moves } = resolve(I, spec);
  if (spec.loop) {
    for (const [b, tr] of tracks) if (tr.length && Math.abs(tr[tr.length - 1].t - spec.duration) > 1e-6) {
      tr.push({ t: spec.duration, q: sampleTrack(tr, 0, I.rest.get(b).lq), ease: 'easeInOut' });
    }
    if (moves.length && Math.abs(moves[moves.length - 1].t - spec.duration) > 1e-6) moves.push({ t: spec.duration, v: sampleVec(moves, 0, new THREE.Vector3()), ease: 'easeInOut' });
  }
  const n = Math.max(2, Math.round(spec.duration * spec.fps) + 1);
  const times = Array.from({ length: n }, (_, i) => Math.min(spec.duration, i / spec.fps));
  times[n - 1] = spec.duration;
  const hips = I.hips, hipsRest = I.rest.get(hips);
  // hips offset: character metres -> the hips' parent space
  const hipsParentInv = new THREE.Matrix4();
  {
    const pm = I.parentRot.has(hips)
      ? new THREE.Matrix4().copy(root.matrixWorld).invert().multiply(hips.parent.matrixWorld)
      : new THREE.Matrix4().compose(I.rest.get(hips.parent).p, I.rest.get(hips.parent).q, I.rest.get(hips.parent).s);
    hipsParentInv.copy(pm).invert();
  }
  const toHipsLocal = vRoot => {
    const o = new THREE.Vector3().applyMatrix4(hipsParentInv);
    return vRoot.clone().applyMatrix4(hipsParentInv).sub(o);
  };
  // foot heights per frame (for grounding): a light FK pass over the posed bones
  const restFloor = I.feet.length ? Math.min(...I.feet.map(b => I.rest.get(b).p.y)) : 0;
  const values = new Map(I.bones.map(b => [b, []]));
  const hipsPos = [];
  const tmpM = new THREE.Matrix4(), one = new THREE.Vector3(1, 1, 1);
  for (const t of times) {
    const local = new Map();
    for (const b of I.bones) local.set(b, sampleTrack(tracks.get(b), t, I.rest.get(b).lq));
    const mv = sampleVec(moves, t, new THREE.Vector3());
    let off = I.toRoot([mv.x, mv.y, mv.z]);
    if (spec.ground === 'auto') {
      // FK with the move's sideways part only, then lift so the lowest foot sits at mv.y
      const world = new Map();
      const flat = I.toRoot([mv.x, 0, mv.z]);
      for (const b of I.bones) {
        const r = I.rest.get(b);
        let pos = r.lp;
        if (b === hips) pos = r.lp.clone().add(toHipsLocal(flat));
        const L = tmpM.clone().compose(pos, local.get(b), r.ls);
        const P = I.parentRot.has(b) || !world.has(b.parent)
          ? new THREE.Matrix4().copy(root.matrixWorld).invert().multiply(b.parent.matrixWorld)
          : world.get(b.parent);
        world.set(b, P.clone().multiply(L));
      }
      const low = Math.min(...I.feet.map(b => new THREE.Vector3().setFromMatrixPosition(world.get(b)).y));
      off = flat.add(new THREE.Vector3(0, restFloor - low + mv.y, 0));
    }
    for (const b of I.bones) values.get(b).push(...local.get(b).toArray());
    hipsPos.push(...hipsRest.lp.clone().add(toHipsLocal(off)).toArray());
  }
  const out = [];
  for (const b of I.bones) {
    if (!tracks.has(b) && b !== hips) {
      out.push(new THREE.QuaternionKeyframeTrack(`${b.name}.quaternion`, [0, spec.duration], [...I.rest.get(b).lq.toArray(), ...I.rest.get(b).lq.toArray()]));
      continue;
    }
    out.push(new THREE.QuaternionKeyframeTrack(`${b.name}.quaternion`, times, values.get(b)));
  }
  out.push(new THREE.VectorKeyframeTrack(`${hips.name}.position`, times, hipsPos));
  // keep the size the model's own clips give the top bones (Meshy scales its hips)
  for (const b of I.tops) {
    const s = I.rest.get(b).ls;
    if (s.distanceTo(one) > 1e-4 || clips.some(c => c.tracks.some(k => k.name === `${b.name}.scale`))) {
      out.push(new THREE.VectorKeyframeTrack(`${b.name}.scale`, [0, spec.duration], [...s.toArray(), ...s.toArray()]));
    }
  }
  if (spec.parts) out.push(...partTracks(root, clips, spec.parts, spec.duration));
  const clip = new THREE.AnimationClip(spec.name, spec.duration, out);
  clip.userData = { spec: input, madeBy: 'meshforge-pose', ...(spec.parts ? { parts: spec.parts } : {}) };
  return { clip, warnings, spec };
}

// ---------- parts shown per clip ----------
// The parts on a model (parts.js: groups named part_…). A clip shows the ones it lists and scales the
// others to nothing: one model can then carry an axe for chopping, a pickaxe for mining and a bundle
// of logs for carrying, each only in its own animations. Plain node scale tracks, so game engines
// play it as is.
const isPartNode = o => /^part_/.test(o.name || '') && !o.isBone;
export function modelParts(root) { const out = []; root.traverse(o => { if (isPartNode(o) && !(o.parent && isPartNode(o.parent))) out.push(o); }); return out; }
// the part's real size: from any clip that shows it, else as it stands (unless a clip has it hidden)
function partScale(part, clips) {
  for (const c of clips) {
    const t = c.tracks.find(k => k.name === `${part.name}.scale`);
    if (t && Math.abs(t.values[0]) > 1e-6) return new THREE.Vector3().fromArray(t.values);
  }
  return part.scale.lengthSq() > 1e-12 ? part.scale.clone() : new THREE.Vector3(1, 1, 1);
}
function partTracks(root, clips, shown, duration) {
  const want = new Set(shown);
  return modelParts(root).map(p => {
    const v = want.has(p.name) || want.has(p.name.replace(/^part_/, '')) ? partScale(p, clips) : new THREE.Vector3(0, 0, 0);
    return new THREE.VectorKeyframeTrack(`${p.name}.scale`, [0, duration], [...v.toArray(), ...v.toArray()]);
  });
}
/** Which parts a clip shows: a list of names, or null when it doesn't choose (all of them). */
export function clipParts(root, clip) {
  const tr = clip.tracks.filter(k => /^part_/.test(k.name) && k.name.endsWith('.scale'));
  if (!tr.length) return null;
  return tr.filter(k => Math.abs(k.values[0]) > 1e-6).map(k => k.name.replace(/\.scale$/, ''));
}
/** Set the parts a clip shows (null: stop choosing, show them all). Changes the clip in place. */
export function setClipParts(root, clips, clip, shown) {
  const sizes = new Map(modelParts(root).map(p => [p.name, partScale(p, clips)]));
  clip.tracks = clip.tracks.filter(k => !(/^part_/.test(k.name) && k.name.endsWith('.scale')));
  if (shown) {
    const want = new Set(shown);
    for (const p of modelParts(root)) {
      const v = want.has(p.name) || want.has(p.name.replace(/^part_/, '')) ? sizes.get(p.name) : new THREE.Vector3(0, 0, 0);
      clip.tracks.push(new THREE.VectorKeyframeTrack(`${p.name}.scale`, [0, clip.duration], [...v.toArray(), ...v.toArray()]));
    }
  }
  if (clip.userData) clip.userData.parts = shown || undefined;
  return clipParts(root, clip);
}

// ---------- checking a clip ----------
/** Numbers an agent can trust more than its eyes: feet against the floor, foot sliding, how well
 * a loop closes, and which bones move. */
export function inspectClip(root, clips, clip, samples = 24) {
  const I = rigInfo(root, clips);
  const mixer = new THREE.AnimationMixer(root);
  const a = mixer.clipAction(clip); a.play();
  const rootInv = new THREE.Matrix4();
  const n = Math.max(2, Math.min(120, samples | 0));
  const feet = I.feet;
  const restFloor = feet.length ? Math.min(...feet.map(b => I.rest.get(b).p.y)) : Math.min(...I.bones.map(b => I.rest.get(b).p.y));
  const frames = [];
  const savedPose = I.bones.map(b => [b, b.position.clone(), b.quaternion.clone(), b.scale.clone()]);
  try {
    for (let i = 0; i < n; i++) {
      const t = (clip.duration * i) / (n - 1);
      a.time = t; mixer.update(0);
      root.updateMatrixWorld(true);
      rootInv.copy(root.matrixWorld).invert();
      const pos = new Map(I.bones.map(b => [b, new THREE.Vector3().setFromMatrixPosition(rootInv.clone().multiply(b.matrixWorld))]));
      const q = new Map(I.bones.map(b => [b, b.quaternion.clone()]));
      frames.push({ t, pos, q });
    }
  } finally {
    mixer.stopAllAction(); mixer.uncacheRoot(root);
    for (const [b, p, q, s] of savedPose) { b.position.copy(p); b.quaternion.copy(q); b.scale.copy(s); }
    root.updateMatrixWorld(true);
  }
  const low = frames.map(f => (feet.length ? Math.min(...feet.map(b => f.pos.get(b).y)) : Math.min(...[...f.pos.values()].map(p => p.y))) - restFloor);
  const report = {
    clip: clip.name, duration: r3(clip.duration), samples: n,
    feetToFloor: { min: r3(Math.min(...low)), max: r3(Math.max(...low)), note: 'lowest foot joint above the rest floor, metres; negative = through the floor' },
  };
  // foot sliding: horizontal travel of a foot while it is the lowest and near the floor
  if (feet.length >= 2) {
    const slide = {};
    for (const b of feet.filter(x => /toe/.test(I.role(x) || '')).length ? feet.filter(x => /toe/.test(I.role(x) || '')) : feet) {
      let dist = 0;
      for (let i = 1; i < n; i++) {
        const p0 = frames[i - 1].pos.get(b), p1 = frames[i].pos.get(b);
        if (p0.y - restFloor < 0.03 * I.height && p1.y - restFloor < 0.03 * I.height) dist += Math.hypot(p1.x - p0.x, p1.z - p0.z);
      }
      slide[b.name] = r3(dist);
    }
    report.footSlide = { ...slide, note: 'metres a foot moves sideways while on the floor (in-place walks slide by design; feet that should be planted should be near 0)' };
  }
  // loop closure and movement
  const first = frames[0], last = frames[n - 1];
  const gap = I.bones.map(b => [b.name, first.q.get(b).angleTo(last.q.get(b)) / DEG]).filter(([, g]) => g > 2).sort((x, y) => y[1] - x[1]);
  report.loopGap = gap.length ? Object.fromEntries(gap.slice(0, 8).map(([n2, g]) => [n2, r3(g)])) : 'closes cleanly (start and end poses match within 2°)';
  const moving = I.bones.map(b => [b.name, Math.max(...frames.map(f => f.q.get(b).angleTo(first.q.get(b)))) / DEG]).filter(([, m]) => m > 3);
  report.bonesMoving = Object.fromEntries(moving.sort((x, y) => y[1] - x[1]).map(([n2, m]) => [n2, Math.round(m)]));
  const hips = frames.map(f => f.pos.get(I.hips));
  const travel = hips[n - 1].clone().sub(hips[0]);
  const tc = I.fromRoot(travel);
  report.hipsTravel = { right: r3(tc.x), up: r3(tc.y), forward: r3(tc.z) };
  return report;
}
