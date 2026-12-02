// Free, ready-made motion: walk, run and idle cycles, and the flex test, generated for whatever rig
// is open (MeshForge's own, Meshy, Mixamo…) from its bones' roles. Every motion is an ordinary
// pose.js spec, so it can be tweaked, rebuilt or handed to the AI animator afterwards.
//
// Angles swing each bone from its OWN rest direction, so a splayed stance, an A-pose or long
// dangling arms keep their character; ground: 'auto' keeps the lowest foot on the floor, which
// also gives the hips their natural bob.
import { S } from './state.js';
import { buildClip, rigInfo, skeletonGuide } from './pose.js';

const need = (ok, msg) => { if (!ok) throw new Error(msg); };
const DEG = Math.PI / 180;
const r3 = x => Math.round(x * 1000) / 1000;

/** Rotate a character-space direction about the character's left–right axis. Positive tips a
 * downward bone forward and a forward bone up (a leg swinging forward, toes lifting). */
function swing(v, deg) {
  const a = deg * DEG, c = Math.cos(a), s = Math.sin(a);
  return [r3(v[0]), r3(v[1] * c + v[2] * s), r3(-v[1] * s + v[2] * c)];
}

function rigParts(root, clips) {
  const I = rigInfo(root, clips);
  const G = skeletonGuide(root, clips);
  const byName = new Map(G.bones.map(b => [b.name, b]));
  const role = r => { const b = I.d.byRole.get(r); return b ? byName.get(b.name) : null; };
  const side = s => ({
    upper: role(`${s}_upperarm`), fore: role(`${s}_forearm`), hand: role(`${s}_hand`),
    thigh: role(`${s}_thigh`), shin: role(`${s}_calf`), foot: role(`${s}_foot`), toe: role(`${s}_toe`),
  });
  const L = side('l'), R = side('r');
  // arms held out at rest (a T- or A-pose): motion starts from arms hanging relaxed at the sides,
  // palms toward the legs, instead of swinging arms that stick out sideways
  for (const [arm, sg] of [[L, -1], [R, 1]]) {
    if (!arm.upper || Math.abs(arm.upper.aim[1]) > 0.6) continue;  // hanging already, or raised overhead
    const nrm = v => { const l = Math.hypot(...v) || 1; return v.map(x => r3(x / l)); };
    arm.upper.base = nrm([0.17 * sg, -1, 0]);
    if (arm.fore) arm.fore.base = nrm([0.1 * sg, -1, 0.06]);
    if (arm.hand) { arm.hand.base = nrm([0.06 * sg, -1, 0.08]); arm.hand.twist = 65 * sg; }
    if (arm.fore) arm.fore.twist = 30 * sg;
    arm.relaxed = true;
  }
  const hands = Object.keys(rigInfo(root, clips).hands || {});
  const spine = I.d.spine.map(b => byName.get(b.name));
  // tails: a chain of bones named tail…, base first
  const tail = G.bones.filter(b => /tail/i.test(b.name) && !/end$/i.test(b.name)).sort((a, b) => depth(G, a) - depth(G, b));
  const height = G.height;
  // four legs: the front ones are the "arms", standing on the floor
  const quad = !!(L.hand && R.hand && L.thigh && R.thigh && Math.max(L.hand.joint[1], R.hand.joint[1]) < 0.25 * height);
  const hipsB = role('hips') || byName.get(I.hips.name);
  return { I, G, L, R, spine, neck: role('neck'), head: role('head'), hips: hipsB, hipsY: hipsB ? hipsB.joint[1] : height * 0.5, tail, quad, height, hands };
}
function depth(G, b) { let d = 0, x = b; const m = new Map(G.bones.map(y => [y.name, y])); while (x?.parent) { d++; x = m.get(x.parent); } return d; }

const set = (k, bone, v) => { if (bone) k.bones[bone.name] = v; };
// a bone swung from its starting direction (the relaxed one for arms held out at rest)
const aim = (bone, deg) => bone && { aim: swing(bone.base || bone.aim, deg), ...(bone.twist ? { twist: bone.twist } : {}) };
const restOf = bone => (bone.base ? { aim: bone.base, ...(bone.twist ? { twist: bone.twist } : {}) } : { rest: true });
// fingers: every key of a motion says how the hands are held (rigs with finger bones only)
const withHands = (R, keys, how = 'relaxed') => (R.hands.length ? keys.map(k => ({ ...k, hands: { ...Object.fromEntries(R.hands.map(h => [h, how])), ...(k.hands || {}) } })) : keys);

// one leg (thigh, shin, foot, toe) at a point of its stride; φ in [0, 1), 0 = heel strike
function legAt(leg, φ, o) {
  const S = o.stride, K = o.knee;
  // hip swing, knee bend, foot, toe (degrees, from rest)
  const P = [
    [S, 4 + 2 * o.bounce, 0.35 * S, 0.25 * S],              // contact: leg forward, toes up
    [0, 6 + 10 * o.bounce, 0, 0],                            // mid-stance: under the body
    [-0.9 * S, 12 + 4 * o.bounce, -1.1 * S, 0],              // push-off: leg back, heel up
    [0.55 * S, K, -0.4 * S, -0.2 * S],                       // swing: knee up, passing
  ];
  const i = Math.round(φ * 4) % 4, [h, k, f, t] = P[i];
  const out = {};
  if (leg.thigh) out[leg.thigh.name] = aim(leg.thigh, h);
  if (leg.shin) out[leg.shin.name] = aim(leg.shin, h - k);
  if (leg.foot) out[leg.foot.name] = aim(leg.foot, f);
  if (leg.toe) out[leg.toe.name] = aim(leg.toe, t);
  return out;
}

// arm swing opposite its own side's leg; bend: elbow bend (degrees)
function armAt(arm, φ, o) {
  const a = -o.arms * Math.cos(2 * Math.PI * φ);  // back when this side's leg is forward
  const bend = o.elbow + Math.max(0, a) * 0.6;
  const out = {};
  if (arm.upper) out[arm.upper.name] = aim(arm.upper, a);
  if (arm.fore) out[arm.fore.name] = aim(arm.fore, a + bend);
  if (arm.hand) out[arm.hand.name] = aim(arm.hand, a + bend * 0.8);
  return out;
}

// ---------- one-shot actions (two-legged rigs) ----------
const norm = v => { const l = Math.hypot(...v) || 1; return v.map(x => r3(x / l)); };
const restKeys = (R, extra = []) => {
  const bones = {};
  for (const b of [R.L.upper, R.L.fore, R.L.hand, R.R.upper, R.R.fore, R.R.hand, R.L.thigh, R.L.shin, R.L.foot, R.R.thigh, R.R.shin, R.R.foot, R.hips, R.neck, R.head, ...R.spine, ...R.tail, ...extra]) if (b) bones[b.name] = restOf(b);
  return bones;
};
const spineRot = (R, rot) => Object.fromEntries(R.spine.map(b => [b.name, { rot: Object.fromEntries(Object.entries(rot).map(([k, v]) => [k, r3(v / R.spine.length)])) }]));
const mirrorAim = v => [-v[0], v[1], v[2]];
const ACTIONS = {
  punch: { label: 'Punch', duration: 0.7, loop: false, keys: (R, a) => [
    { t: 0, bones: restKeys(R) },
    { t: 0.2, bones: { ...b(R.R.upper, aim(R.R.upper, -35)), ...b(R.R.fore, aim(R.R.fore, 95)), ...b(R.L.upper, aim(R.L.upper, 35)), ...b(R.L.fore, aim(R.L.fore, 125)), ...spineRot(R, { yaw: -14 }), ...b(R.hips, { rot: { yaw: -5 } }) } },
    { t: 0.32, ease: 'easeIn', bones: { ...b(R.R.upper, { aim: norm([0.12 * a, 0.08, 1]) }), ...b(R.R.fore, { aim: norm([0.02, 0.05, 1]) }), ...b(R.R.hand, { aim: norm([0, 0, 1]) }), ...b(R.L.upper, aim(R.L.upper, 30)), ...b(R.L.fore, aim(R.L.fore, 130)), ...spineRot(R, { yaw: 22, pitch: 6 }), ...b(R.hips, { rot: { yaw: 7 } }) } },
    { t: 0.45, ease: 'easeOut', bones: { ...b(R.R.upper, { aim: norm([0.15 * a, 0.0, 1]) }), ...b(R.R.fore, { aim: norm([0.05, 0.0, 1]) }), ...spineRot(R, { yaw: 18, pitch: 5 }) } },
    { t: 0.7, bones: restKeys(R) },
  ] },
  swipe: { label: 'Claw swipe', duration: 1.1, loop: false, keys: (R, a) => [
    { t: 0, bones: restKeys(R) },
    { t: 0.38, bones: { ...b(R.R.upper, { aim: norm([0.75, 0.45 * a, -0.45]) }), ...b(R.R.fore, { aim: norm([0.35, 0.9, -0.15]) }), ...b(R.R.hand, { aim: norm([0.2, 0.95, 0.15]) }), ...b(R.L.upper, { aim: norm([-0.45, -0.75, 0.45]) }), ...b(R.L.fore, { aim: norm([-0.2, -0.45, 0.85]) }), ...spineRot(R, { yaw: -18, pitch: -4 }), ...b(R.hips, { rot: { yaw: -4 } }), ...b(R.head, { rot: { yaw: 10, pitch: 4 } }) } },
    { t: 0.52, ease: 'easeIn', bones: { ...b(R.R.upper, { aim: norm([-0.2, 0.15, 0.97]) }), ...b(R.R.fore, { aim: norm([-0.65, -0.1, 0.75]) }), ...b(R.R.hand, { aim: norm([-0.8, -0.3, 0.5]) }), ...b(R.L.upper, { aim: norm([-0.55, -0.8, -0.2]) }), ...spineRot(R, { yaw: 20, pitch: 12 }), ...b(R.hips, { rot: { yaw: 4 } }), ...b(R.head, { rot: { yaw: -6, pitch: 8 } }) } },
    { t: 0.66, ease: 'easeOut', bones: { ...b(R.R.upper, { aim: norm([-0.45, -0.45, 0.77]) }), ...b(R.R.fore, { aim: norm([-0.6, -0.65, 0.45]) }), ...b(R.R.hand, { aim: norm([-0.55, -0.8, 0.25]) }), ...spineRot(R, { yaw: 24, pitch: 18 }), ...b(R.hips, { rot: { yaw: 5 } }) } },
    { t: 1.1, bones: restKeys(R) },
  ] },
  kick: { label: 'Kick', duration: 0.9, loop: false, keys: (R, a) => [
    { t: 0, bones: restKeys(R) },
    { t: 0.25, bones: { ...b(R.R.thigh, aim(R.R.thigh, 75 * a)), ...b(R.R.shin, aim(R.R.shin, -15)), ...b(R.R.foot, aim(R.R.foot, -10)), ...guard(R), ...spineRot(R, { pitch: -8 }) } },
    { t: 0.4, ease: 'easeIn', bones: { ...b(R.R.thigh, aim(R.R.thigh, 85 * a)), ...b(R.R.shin, aim(R.R.shin, 85 * a)), ...b(R.R.foot, aim(R.R.foot, 70)), ...spineRot(R, { pitch: -14 }) } },
    { t: 0.55, ease: 'easeOut', bones: { ...b(R.R.thigh, aim(R.R.thigh, 70 * a)), ...b(R.R.shin, aim(R.R.shin, 10)) } },
    { t: 0.9, bones: restKeys(R) },
  ] },
  hit: { label: 'Hit reaction', duration: 0.6, loop: false, keys: (R, a) => [
    { t: 0, bones: restKeys(R) },
    { t: 0.1, ease: 'easeOut', root: { move: [0, 0, r3(-0.04 * R.height * a)] }, bones: { ...spineRot(R, { pitch: -18 * a, yaw: 8 }), ...b(R.head, { rot: { pitch: -22 * a, yaw: 12 } }), ...b(R.R.upper, aim(R.R.upper, -25)), ...b(R.L.upper, aim(R.L.upper, -15)), ...b(R.R.fore, aim(R.R.fore, 20)), ...b(R.L.fore, aim(R.L.fore, 25)) } },
    { t: 0.25, root: { move: [0, 0, r3(-0.05 * R.height * a)] }, bones: { ...spineRot(R, { pitch: -10 * a, yaw: 4 }), ...b(R.head, { rot: { pitch: -8, yaw: 6 } }) } },
    { t: 0.6, root: { move: [0, 0, 0] }, bones: restKeys(R) },
  ] },
  death: { label: 'Death', duration: 1.8, loop: false, ground: 'none', keys: (R, a) => {
    const drop = -Math.max(0, R.hipsY - 0.12 * R.height);
    return [
      { t: 0, root: { move: [0, 0, 0], turn: { pitch: 0 } }, bones: restKeys(R) },
      { t: 0.35, ease: 'easeOut', root: { move: [0, r3(-0.08 * R.height), r3(-0.03 * R.height)], turn: { pitch: 8 } }, bones: { ...b(R.L.thigh, aim(R.L.thigh, 35)), ...b(R.L.shin, aim(R.L.shin, -30)), ...b(R.R.thigh, aim(R.R.thigh, 25)), ...b(R.R.shin, aim(R.R.shin, -35)), ...spineRot(R, { pitch: 25 }), ...b(R.head, { rot: { pitch: 25 } }), ...b(R.R.upper, aim(R.R.upper, 20)), ...b(R.L.upper, aim(R.L.upper, 15)) } },
      // aims are in the upright character's space: on the ground the legs point the way the body lies
      { t: 1.15, ease: 'easeIn', root: { move: [0, r3(drop), r3(-0.35 * R.height * a)], turn: { pitch: -82 } }, bones: lying(R, 82, { ...b(R.L.thigh, aim(R.L.thigh, 12)), ...b(R.L.shin, aim(R.L.shin, -2)), ...b(R.R.thigh, aim(R.R.thigh, 30)), ...b(R.R.shin, aim(R.R.shin, -4)), ...b(R.L.foot, aim(R.L.foot, 0)), ...b(R.R.foot, aim(R.R.foot, 0)), ...b(R.R.upper, aim(R.R.upper, -60)), ...b(R.L.upper, aim(R.L.upper, -50)), ...b(R.R.fore, aim(R.R.fore, -40)), ...b(R.L.fore, aim(R.L.fore, -30)) }, { ...spineRot(R, { pitch: -5 }), ...b(R.head, { rot: { pitch: -15, yaw: 20 } }) }) },
      { t: 1.3, ease: 'easeOut', root: { move: [0, r3(drop + 0.015 * R.height), r3(-0.36 * R.height * a)], turn: { pitch: -86 } }, bones: {} },
      { t: 1.8, root: { move: [0, r3(drop), r3(-0.36 * R.height * a)], turn: { pitch: -88 } }, bones: {} },
    ];
  } },
  jump: { label: 'Jump', duration: 1.1, loop: false, keys: (R, a) => [
    { t: 0, root: { move: [0, 0, 0] }, bones: restKeys(R) },
    { t: 0.28, root: { move: [0, 0, 0] }, bones: { ...legs(R, 45, -50), ...b(R.R.upper, aim(R.R.upper, -40)), ...b(R.L.upper, aim(R.L.upper, -40)), ...spineRot(R, { pitch: 18 }) } },
    { t: 0.48, ease: 'easeOut', root: { move: [0, r3(0.22 * R.height * a), 0] }, bones: { ...legs(R, -5, -8), ...b(R.R.upper, aim(R.R.upper, 150)), ...b(R.L.upper, aim(R.L.upper, 150)), ...b(R.R.fore, aim(R.R.fore, 160)), ...b(R.L.fore, aim(R.L.fore, 160)), ...spineRot(R, { pitch: -6 }) } },
    { t: 0.66, ease: 'easeOut', root: { move: [0, r3(0.28 * R.height * a), 0] }, bones: { ...legs(R, 40, -40), ...b(R.R.upper, aim(R.R.upper, 60)), ...b(R.L.upper, aim(R.L.upper, 60)) } },
    { t: 0.86, ease: 'easeIn', root: { move: [0, 0, 0] }, bones: { ...legs(R, 45, -55), ...b(R.R.upper, aim(R.R.upper, 20)), ...b(R.L.upper, aim(R.L.upper, 20)), ...spineRot(R, { pitch: 20 }) } },
    { t: 1.1, root: { move: [0, 0, 0] }, bones: restKeys(R) },
  ] },
  taunt: { label: 'Taunt (flex)', duration: 2.0, loop: true, keys: (R, a) => {
    const flex = { ...b(R.R.upper, { aim: norm([1, 0.25, 0.1]) }), ...b(R.L.upper, { aim: norm([-1, 0.25, 0.1]) }), ...b(R.R.fore, { aim: norm([0.15, 1, 0.1]) }), ...b(R.L.fore, { aim: norm([-0.15, 1, 0.1]) }), ...spineRot(R, { pitch: -8 }) };
    return [
      { t: 0, bones: restKeys(R) },
      { t: 0.45, bones: { ...flex, ...b(R.head, { rot: { pitch: -15, yaw: 0 } }) } },
      { t: 0.9, bones: { ...flex, ...b(R.head, { rot: { pitch: -12, yaw: 18 * a } }), ...spineRot(R, { pitch: -10, yaw: 8 }) } },
      { t: 1.3, bones: { ...flex, ...b(R.head, { rot: { pitch: -12, yaw: -18 * a } }), ...spineRot(R, { pitch: -10, yaw: -8 }) } },
      { t: 2.0, bones: restKeys(R) },
    ];
  } },
};
function b(bone, v) { return bone && v ? { [bone.name]: v } : {}; }
// limbs given as aims for a body standing upright, turned to a body tipped back by `deg` (lying on its back)
function lying(R, deg, aims, rest) {
  const out = { ...rest };
  for (const [n, v] of Object.entries(aims)) out[n] = v.aim ? { ...v, aim: swing(v.aim, deg) } : v;
  return out;
}
function guard(R) { return { ...b(R.R.upper, aim(R.R.upper, 35)), ...b(R.R.fore, aim(R.R.fore, 125)), ...b(R.L.upper, aim(R.L.upper, 35)), ...b(R.L.fore, aim(R.L.fore, 125)) }; }
function legs(R, hip, knee) { const o = {}; for (const L of [R.L, R.R]) { Object.assign(o, b(L.thigh, aim(L.thigh, hip)), b(L.shin, aim(L.shin, hip + knee)), b(L.foot, aim(L.foot, 0))); } return o; }

const KINDS = {
  walk: { label: 'Walk', duration: 1.0, stride: 24, knee: 55, arms: 18, elbow: 12, lean: 3, yaw: 5, bob: 1.5, tail: 10 },
  run: { label: 'Run', duration: 0.66, stride: 36, knee: 90, arms: 26, elbow: 50, lean: 11, yaw: 8, bob: 2.5, tail: 14 },
  idle: { label: 'Idle', duration: 3.0, tail: 6 },
};
export const PRESETS = Object.fromEntries([...Object.entries(KINDS), ...Object.entries(ACTIONS)].map(([k, v]) => [k, v.label]));

/**
 * The spec of a ready-made motion for the open rig.
 * opts: { kind: walk|run|idle, speed (×, 1), stride (×, 1), arms (×, 1), bounce (×, 1), tail (×, 1), name }
 */
export function presetSpec(opts = {}) {
  const root = S.currentModel;
  need(root, 'No model is open');
  const kind = opts.kind || 'walk';
  const K = KINDS[kind];
  const A = ACTIONS[kind];
  need(K || A, `kind: ${Object.keys(PRESETS).join(', ')}`);
  const R = rigParts(root, S.animClips);
  if (A) {
    need(!R.quad, 'The action presets are for two-legged rigs; walk, run and idle work on four legs');
    need(R.R.upper || R.R.thigh, 'This rig has no arms or legs MeshForge recognises');
    const amt = Math.max(0, Math.min(3, opts.arms == null ? 1 : +opts.arms));  // "arm swing" doubles as how big
    const speed = Math.max(0.25, Math.min(4, +opts.speed || 1));
    const keys = withHands(R, A.keys(R, amt).map(k => ({ ...k, t: r3(k.t / speed) })), kind === 'punch' ? 'fist' : 'relaxed');
    // a tail sways through an action too
    if (R.tail.length) {
      const dur = A.duration / speed, amp = 8 * Math.max(0, Math.min(3, opts.tail == null ? 1 : +opts.tail));
      for (let i = 0; i <= 6; i++) keys.push({ t: r3((dur * i) / 6), ease: 'linear', bones: Object.fromEntries(R.tail.map((tb, j) => [tb.name, { rot: { yaw: r3(amp * (1 + 0.3 * j) * Math.sin(Math.PI * (i / 6) * 2 - j * 0.6) * (i === 0 || i === 6 ? 0 : 1)) } }])) });
    }
    return { name: String(opts.name || kind), duration: r3(A.duration / speed), loop: A.loop, ...(A.ground ? { ground: A.ground } : {}), keys, preset: { kind, speed, arms: amt }, ...(opts.parts ? { parts: opts.parts } : {}) };
  }
  need(R.L.thigh || R.L.upper || R.spine.length, 'This rig has no limbs or spine MeshForge recognises; name bones like thighL, upper_armR, spine');
  const x = (k, d = 1) => Math.max(0, Math.min(3, opts[k] == null ? d : +opts[k]));
  const speed = Math.max(0.25, Math.min(4, +opts.speed || 1));
  const duration = r3(K.duration / speed);
  const name = String(opts.name || kind);
  const keys = [];
  const T = f => r3(f * duration);
  if (kind === 'idle') {
    const breath = 2.5 * x('bounce');
    for (const [f, b] of [[0, 0], [0.5, 1], [1, 0]]) {
      const k = { t: T(f), bones: {} };
      if (R.spine[0]) set(k, R.spine[0], { rot: { pitch: b * breath * 0.6 } });
      if (R.spine.at(-1)) set(k, R.spine.at(-1), { rot: { pitch: -b * breath * 0.5, roll: b * 0.6 } });
      set(k, R.head, { rot: { pitch: -b * breath * 0.3, yaw: (b - 0.5) * 3 } });
      for (const arm of [R.L, R.R]) if (!R.quad && arm.upper) { set(k, arm.upper, aim(arm.upper, b * 3 * x('arms'))); set(k, arm.fore, aim(arm.fore, b * 5 * x('arms') + 6)); if (arm.relaxed) set(k, arm.hand, aim(arm.hand, b * 5 * x('arms') + 8)); }
      keys.push(k);
    }
  } else {
    const o = { stride: K.stride * x('stride'), knee: K.knee * Math.max(0.5, x('stride')), arms: K.arms * x('arms'), elbow: K.elbow, bounce: x('bounce') };
    // legs: biped R contacts at 0, L at 0.5; four legs trot in diagonal pairs
    const legs = R.quad
      ? [[{ thigh: R.R.thigh, shin: R.R.shin, foot: R.R.foot, toe: R.R.toe }, 0], [{ thigh: R.L.upper, shin: R.L.fore, foot: R.L.hand }, 0],
        [{ thigh: R.L.thigh, shin: R.L.shin, foot: R.L.foot, toe: R.L.toe }, 0.5], [{ thigh: R.R.upper, shin: R.R.fore, foot: R.R.hand }, 0.5]]
      : [[R.R, 0], [R.L, 0.5]];
    for (const f of [0, 0.25, 0.5, 0.75]) {
      const k = { t: T(f), bones: {} };
      for (const [leg, ph] of legs) Object.assign(k.bones, legAt(leg, (f + ph) % 1, o));
      if (!R.quad) { Object.assign(k.bones, armAt(R.R, f, o), armAt(R.L, (f + 0.5) % 1, o)); }
      const c = Math.cos(2 * Math.PI * f);  // +1 when the right leg leads
      const yaw = K.yaw * x('stride');
      set(k, R.hips, { rot: { yaw: r3(yaw * c), roll: r3(1.5 * Math.sin(2 * Math.PI * f) * x('bounce')) } });
      if (R.spine[0]) set(k, R.spine[0], { rot: { pitch: r3(K.lean + K.bob * x('bounce') * Math.abs(Math.sin(2 * Math.PI * f))) } });
      if (R.spine.at(-1) && R.spine.length > 1) set(k, R.spine.at(-1), { rot: { yaw: r3(-1.6 * yaw * c) } });
      set(k, R.head, { rot: { yaw: r3(0.6 * yaw * c), pitch: r3(-K.lean * 0.6) } });
      keys.push(k);
    }
  }
  // tail: a wave that runs from base to tip, opposite the hips
  if (R.tail.length) {
    const amp = K.tail * x('tail');
    for (let i = 0; i < 8; i++) {
      const f = i / 8, k = { t: T(f), ease: 'linear', bones: {} };
      R.tail.forEach((b, j) => set(k, b, { rot: { yaw: r3(-amp * (1 + 0.35 * j) * Math.cos(2 * Math.PI * (f - 0.12 * (j + 1)))), pitch: r3(kind === 'idle' ? 0 : 2 * Math.sin(4 * Math.PI * f)) } }));
      keys.push(k);
    }
  }
  return { name, duration, loop: true, ...(opts.parts ? { parts: opts.parts } : {}), keys: withHands(R, keys, kind === 'run' ? 'grip' : 'relaxed'), preset: { kind, speed, stride: x('stride'), arms: x('arms'), bounce: x('bounce'), tail: x('tail') } };
}

/** A clip that bends each limb in turn, then the spine, head and tail — bad weights show up at once. */
export function flexSpec() {
  const root = S.currentModel;
  need(root, 'No model is open');
  const R = rigParts(root, S.animClips);
  const steps = [];
  const limb = (a, poses) => poses.every(([b]) => !b) ? null : Object.fromEntries(poses.filter(([b]) => b).map(([b, v]) => [b.name, v]));
  for (const arm of [R.L, R.R]) {
    if (R.quad) steps.push(limb(arm, [[arm.upper, aim(arm.upper, 45)], [arm.fore, aim(arm.fore, -40)], [arm.hand, aim(arm.hand, -60)]]));
    else steps.push(limb(arm, [[arm.upper, aim(arm.upper, 70)], [arm.fore, aim(arm.fore, 115)], [arm.hand, aim(arm.hand, 115)]]));
  }
  for (const leg of [R.L, R.R]) steps.push(limb(leg, [[leg.thigh, aim(leg.thigh, 65)], [leg.shin, aim(leg.shin, -25)], [leg.foot, aim(leg.foot, 25)]]));
  if (R.spine.length) steps.push(Object.fromEntries(R.spine.map(b => [b.name, { rot: { yaw: r3(40 / R.spine.length), pitch: r3(30 / R.spine.length) } }])));
  if (R.head) steps.push({ [R.head.name]: { rot: { yaw: 45, pitch: 20 } }, ...(R.neck ? { [R.neck.name]: { rot: { yaw: 15 } } } : {}) });
  if (R.tail.length) steps.push(Object.fromEntries(R.tail.map((b, j) => [b.name, { rot: { yaw: 25 + 5 * j, pitch: 10 } }])));
  const list = steps.filter(Boolean);
  need(list.length, 'This rig has no limbs MeshForge recognises');
  const keys = [], seg = 1.0;
  list.forEach((pose, i) => {
    const rest = Object.fromEntries(Object.keys(pose).map(n => [n, { rest: true }]));
    keys.push({ t: r3(i * seg), bones: rest }, { t: r3(i * seg + seg * 0.5), bones: pose }, { t: r3(i * seg + seg), bones: rest });
  });
  return { name: 'Flex test', duration: r3(list.length * seg), loop: true, ground: 'none', keys };
}

/** Build a spec into a clip on the open model (helper for the UI and the agent API). */
export function clipFrom(spec, { temporary = false } = {}) {
  const { clip, warnings } = buildClip(S.currentModel, S.animClips, spec);
  if (temporary) clip.userData.temporary = true;
  if (spec.preset) clip.userData.preset = spec.preset;
  return { clip, warnings };
}
