// Bringing animations in from files and fitting them to a rig.
//
// Clips from the *same* skeleton (a model's own bonus walk/run files) are used as-is.
// Clips from any other skeleton — another Meshy rig, Mixamo, Unreal, Blender/Rigify, VRM —
// are retargeted: bones are matched by role (hips, spine, upper arm, …), the target's
// limbs are first turned to match the source's rest pose (T-pose vs A-pose), then every
// frame's rotation relative to rest is carried over and hip motion is scaled by height.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';

const gltfLoader = new GLTFLoader();
const fbxLoader = new FBXLoader();
const FPS = 30;

// ---------- loading ----------
// src: a URL or a File. Returns { root, clips, name }.
async function loadAnimationSource(src, name = src.name || String(src)) {
  const ext = (name.split('?')[0].match(/\.(\w+)$/)?.[1] || 'glb').toLowerCase();
  const buf = src instanceof Blob ? await src.arrayBuffer() : await (async () => {
    const res = await fetch(src);
    if (!res.ok) throw new Error(`Could not download ${name} (${res.status})`);
    return res.arrayBuffer();
  })();
  let root, clips;
  if (ext === 'fbx') {
    root = fbxLoader.parse(buf, '');
    clips = root.animations || [];
  } else if (ext === 'glb' || ext === 'gltf') {
    const gltf = await gltfLoader.parseAsync(buf, '');
    root = gltf.scene;
    clips = gltf.animations || [];
  } else {
    throw new Error(`"${name}" isn't a GLB, glTF or FBX file`);
  }
  rememberRest(root);
  root.updateMatrixWorld(true);
  return { root, clips, name };
}

// ---------- skeletons ----------
// Semantic role of a bone from its name, across common naming schemes:
// Meshy (LeftUpLeg), Mixamo (mixamorig:LeftUpLeg), Unreal (thigh_l), Rigify (thigh.L), VRM (leftUpperLeg).
const ROLES = [
  [/^(hips?|pelvis)$/, 'hips'], [/^(spine\d*|chest|upperchest)$/, 'spine'], [/^neck\d*$/, 'neck'], [/^head$/, 'head'],
  [/^(shoulder|clavicle)$/, 'shoulder'], [/^(arm|upperarm)$/, 'upperarm'], [/^(forearm|lowerarm)$/, 'forearm'], [/^hand$/, 'hand'],
  [/^(upleg|upperleg|thigh)$/, 'thigh'], [/^(leg|lowerleg|calf|shin)$/, 'calf'], [/^foot$/, 'foot'], [/^(toebase|toes?|ball)$/, 'toe'],
];
const CENTRAL = new Set(['hips', 'spine', 'neck', 'head']);
function roleOf(raw) {
  // loaders strip ':' from names, so Mixamo's "mixamorig:Hips" arrives as "mixamorigHips"
  let bare = String(raw).replace(/^.*[:|]/, '');
  // Blender-style suffix with no separator: "upper_armR", "thighL" (MeshForge's own rigs too)
  const suffix = /[a-z0-9]([LR])$/.exec(bare);
  if (suffix) bare = bare.slice(0, -1) + '_' + suffix[1];
  const n = bare.toLowerCase().replace(/^(mixamorig\d*|bip0?\d*[\s_]|def-|j_bip_)/, '');
  const tok = side => new RegExp(`(^|[._\\-\\s])${side}($|[._\\-\\s])`).test(n);
  let side = '';
  if (/left/.test(n) || tok('l')) side = 'l';
  else if (/right/.test(n) || tok('r')) side = 'r';
  const base = n.replace(/left|right/g, '').replace(/(^|[._\-\s])[lrc](?=$|[._\-\s])/g, '$1').replace(/[^a-z0-9]/g, '');
  for (const [re, role] of ROLES) {
    if (!re.test(base)) continue;
    if (CENTRAL.has(role)) return role;
    return side ? `${side}_${role}` : null;
  }
  return null;
}
// limbs are aimed at their child during rest matching (arms and legs differ most between T- and A-poses)
const AIM = {
  l_shoulder: 'l_upperarm', l_upperarm: 'l_forearm', l_forearm: 'l_hand', l_thigh: 'l_calf', l_calf: 'l_foot', l_foot: 'l_toe',
  r_shoulder: 'r_upperarm', r_upperarm: 'r_forearm', r_forearm: 'r_hand', r_thigh: 'r_calf', r_calf: 'r_foot', r_foot: 'r_toe',
};

const depth = b => { let d = 0; for (let p = b.parent; p; p = p.parent) d++; return d; };
// The bones animation actually drives. Tracks bind by name to the first match, and FBX files
// with several skins nest a same-named copy of each bone under the real one, so the
// skeleton whose bones are those first matches wins.
function findBones(root) {
  const first = new Map();
  root.traverse(o => { if (o.isBone && !first.has(o.name)) first.set(o.name, o); });
  const meshes = [];
  root.traverse(o => { if (o.isSkinnedMesh && o.skeleton) meshes.push(o); });
  const score = m => m.skeleton.bones.filter(b => first.get(b.name) === b).length - m.skeleton.bones.length;
  const mesh = meshes.sort((a, b) => score(b) - score(a) || b.skeleton.bones.length - a.skeleton.bones.length)[0];
  const ok = mesh && score(mesh) === 0;  // otherwise the pose as loaded is the rest pose
  const bones = ok ? [...mesh.skeleton.bones] : [...first.values()];
  return { skeleton: ok ? mesh.skeleton : null, mesh: ok ? mesh : null, bones: bones.sort((a, b) => depth(a) - depth(b)) };
}
// Keep each bone's transform as authored in the file, before any clip or pose() moves it.
// Call right after loading.
function rememberRest(root) {
  root.traverse(o => {
    // (a file's own extras can carry a plain-object restLocal: replace it)
    if (o.isBone && !o.userData.restLocal?.p?.isVector3) o.userData.restLocal = { p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.clone() };
  });
}
// matrix of an object relative to the character root
function rootSpace(root, obj, out = new THREE.Matrix4()) {
  return out.copy(root.matrixWorld).invert().multiply(obj.matrixWorld);
}
// Rest pose in root space. Nothing on the model is moved, so this is safe on the one in the
// viewer. `clips`: the model's own animations — when they scale the top bone (Meshy's rigs
// scale the hips to the height asked for), the rest pose takes that scale too, so added
// clips render the same size as the model's own.
function describe(root, clips = []) {
  const { skeleton, bones } = findBones(root);
  if (!bones.length) return null;
  root.updateMatrixWorld(true);
  // A bone's rest transform relative to its parent bone comes from the skin's bind matrices
  // (right even when the file was saved mid-animation). The bind pose can sit in another
  // frame than the animation (Meshy's hips carry the armature's cm → m scale), so the top
  // bones keep their transforms as authored in the file.
  const bind = new Map();
  skeleton?.bones.forEach((b, i) => bind.set(b, skeleton.boneInverses[i].clone().invert()));
  const keyedScale = b => {
    for (const c of clips) {
      const t = c.tracks.find(k => k.name === `${b.name}.scale` && k.values.length >= 3);
      if (t) return new THREE.Vector3().fromArray(t.values);
    }
    return null;
  };
  const rootInv = root.matrixWorld.clone().invert();
  const build = (scaled, lift = 0) => {
    const world = new Map(), rest = new Map();
    for (const b of bones) {
      const parentBone = world.has(b.parent);
      let local;
      if (parentBone && bind.has(b) && bind.has(b.parent)) local = bind.get(b.parent).clone().invert().multiply(bind.get(b));
      else {
        const r = b.userData.restLocal;
        local = new THREE.Matrix4().compose(r?.p || b.position, r?.q || b.quaternion, (scaled && keyedScale(b)) || r?.s || b.scale);
        if (lift) {  // raise in root space: local' = P⁻¹ · T · P · local, P = parent in root space
          const P = rootInv.clone().multiply(b.parent.matrixWorld);
          local = P.clone().invert().multiply(new THREE.Matrix4().makeTranslation(0, lift, 0)).multiply(P).multiply(local);
        }
      }
      const w = (parentBone ? world.get(b.parent) : b.parent.matrixWorld).clone().multiply(local);
      world.set(b, w);
      const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
      const lp = new THREE.Vector3(), lq = new THREE.Quaternion(), ls = new THREE.Vector3();
      rootInv.clone().multiply(w).decompose(p, q, s);
      local.decompose(lp, lq, ls);
      rest.set(b, { p, q, s, lq, lp, ls });
    }
    return rest;
  };
  const low = r => Math.min(...[...r.values()].map(v => v.p.y));
  let rest = build(false);
  const tops = bones.filter(b => !bones.includes(b.parent));
  if (tops.some(b => keyedScale(b)?.distanceTo(rest.get(b).ls) > 1e-3)) {
    const lift = low(rest) - low(build(true));  // keep the feet where they were
    rest = build(true, lift);
  }
  const byRole = new Map(), spine = [];
  // Hunyuan Motion uses the SMPL joint convention. Here Shoulder moves the
  // upper arm, and Foot is the toe. Keep other rigs' existing names intact.
  const smpl = bones.some(b => b.name === 'L_Collar') && bones.some(b => b.name === 'L_Ankle');
  const joints = { Hip: 'thigh', Knee: 'calf', Ankle: 'foot', Foot: 'toe',
    Collar: 'shoulder', Shoulder: 'upperarm', Elbow: 'forearm', Wrist: 'hand' };
  for (const b of bones) {
    const match = smpl && /^([LR])_(\w+)$/.exec(b.name);
    const r = match && Object.hasOwn(joints, match[2]) ? match[1].toLowerCase() + '_' + joints[match[2]] : roleOf(b.name);
    if (!r) continue;
    if (r === 'spine') spine.push(b);
    else if (!byRole.has(r)) byRole.set(r, b);
  }
  const hips = byRole.get('hips') || bones[0];
  byRole.set('hips', hips);
  return { root, bones, rest, byRole, spine, hips };
}
// target bone -> source bone, by role (spine chains of different lengths are resampled)
function mapBones(tgt, src) {
  const map = new Map();
  for (const [role, b] of tgt.byRole) if (src.byRole.has(role)) map.set(b, src.byRole.get(role));
  const nt = tgt.spine.length, ns = src.spine.length;
  if (nt && ns) tgt.spine.forEach((b, i) => map.set(b, src.spine[nt === 1 ? ns - 1 : Math.round((i * (ns - 1)) / (nt - 1))]));
  return map;
}
// the direction the character faces (horizontal), from its left/right limbs
function facing(d) {
  const L = d.byRole.get('l_thigh') || d.byRole.get('l_upperarm'), R = d.byRole.get('r_thigh') || d.byRole.get('r_upperarm');
  if (!L || !R) return new THREE.Vector3(0, 0, 1);
  const lr = d.rest.get(R).p.clone().sub(d.rest.get(L).p);  // the character's left → right
  const f = new THREE.Vector3(0, 1, 0).cross(lr).setY(0);
  return f.lengthSq() > 1e-10 ? f.normalize() : new THREE.Vector3(0, 0, 1);
}

// ---------- fitting ----------
// targetClips: the target's own animations (see describe). Returns
// { clip, mode: 'exact' | 'resized' | 'retargeted' | 'by-name', matched, total } or throws with a reason.
function fitClip(targetRoot, source, clip, targetClips = []) {
  const plain = describe(targetRoot);
  if (!plain) throw new Error("this model has no skeleton — rig it first (🦴 Rig / Animate)");
  const src = describe(source.root);
  if (!src) throw new Error(`"${source.name}" has no skeleton to take the animation from`);
  const map = mapBones(plain, src);
  const roles = [...plain.byRole.keys()].length + plain.spine.length;
  if (!map.has(plain.hips) || map.size < Math.min(8, roles)) {
    throw new Error(`"${source.name}" uses a skeleton MeshForge can't match to this rig (${map.size} of ${roles} key bones recognised)`);
  }
  // same skeleton, same rest pose and size: the clip works as it is
  const byName = new Map(src.bones.map(b => [b.name, b]));
  const hipSrc = byName.get(plain.hips.name), hipLp = plain.rest.get(plain.hips).lp;
  const same = hipSrc && src.rest.get(hipSrc).lp.distanceTo(hipLp) <= 0.01 * Math.max(hipLp.length(), 1e-6) && plain.bones.every(b => {
    const s = byName.get(b.name);
    return s && plain.rest.get(b).lq.angleTo(src.rest.get(s).lq) < 0.01;
  });
  // …unless it's sized differently from the model's own animation (Meshy's bonus clips don't
  // carry the height its main clip is scaled to): then it's refitted like any other
  const ref = usableClips(targetClips)[0];
  const scaleIn = c => { const t = c?.tracks.find(k => k.name === `${plain.hips.name}.scale`); return t && new THREE.Vector3().fromArray(t.values); };
  const sRef = scaleIn(ref), sClip = scaleIn(clip) || plain.rest.get(plain.hips).ls;
  const resized = sRef && sRef.distanceTo(sClip) > 0.01 * sRef.length();
  if (same && !resized) return { clip: clip.clone(), mode: 'exact', matched: plain.bones.length, total: plain.bones.length };
  const tgt = targetClips.length ? describe(targetRoot, targetClips) : plain;
  return { clip: retarget(tgt, src, mapBones(tgt, src), clip, ref), mode: same ? 'resized' : 'retargeted', matched: map.size, total: roles };
}

function retarget(tgt, src, map, clip, refClip = null) {
  const Y = new THREE.Vector3(0, 1, 0);
  // turn the source's world axes into the target's (they may face different ways)
  const A = new THREE.Quaternion().setFromUnitVectors(facing(src), facing(tgt));
  if (Math.abs(facing(src).dot(facing(tgt)) + 1) < 1e-6) A.setFromAxisAngle(Y, Math.PI);
  const Ainv = A.clone().invert();
  const inTgt = q => A.clone().multiply(q).multiply(Ainv);  // conjugate a world rotation into target axes

  // root-space transform of each target bone's non-bone parent (constant: the armature etc.)
  const tgtRoot = tgt.root;
  const parentM = b => rootSpace(tgtRoot, b.parent);
  const staticParent = new Map();
  for (const b of tgt.bones) if (!b.parent?.isBone || !tgt.rest.has(b.parent)) staticParent.set(b, parentM(b));

  // 1. rest matching: pose the target's limbs and spine like the source's rest pose,
  // each bone aimed at the next one down the chain
  const aimAt = new Map();
  for (const [role, bone] of tgt.byRole) if (AIM[role] && tgt.byRole.has(AIM[role])) aimAt.set(bone, tgt.byRole.get(AIM[role]));
  const trunk = [...tgt.spine, tgt.byRole.get('neck'), tgt.byRole.get('head')].filter(Boolean);
  trunk.slice(0, -1).forEach((bone, i) => aimAt.set(bone, trunk[i + 1]));
  const restQ = new Map(), restW = new Map(), restLQ = new Map();
  for (const b of tgt.bones) {
    const r = tgt.rest.get(b);
    const pW = staticParent.get(b) || restW.get(b.parent);
    const pQ = new THREE.Quaternion(); pW.decompose(new THREE.Vector3(), pQ, new THREE.Vector3());
    let lq = r.lq.clone();
    const tChild = aimAt.get(b), s = map.get(b), sChild = tChild && map.get(tChild);
    if (tChild && s && sChild) {
      const wM = new THREE.Matrix4().multiplyMatrices(pW, new THREE.Matrix4().compose(r.lp, lq, r.ls));
      const bPos = new THREE.Vector3().setFromMatrixPosition(wM);
      // the child's offset in this bone's rest frame (through any twist / helper bones between)
      const rb = tgt.rest.get(b);
      const cPos = tgt.rest.get(tChild).p.clone().applyMatrix4(new THREE.Matrix4().compose(rb.p, rb.q, rb.s).invert()).applyMatrix4(wM);
      const dT = cPos.sub(bPos).normalize();
      const dS = src.rest.get(sChild).p.clone().sub(src.rest.get(s).p).applyQuaternion(A).normalize();
      if (dT.lengthSq() > 0.5 && dS.lengthSq() > 0.5) {
        const wq = pQ.clone().multiply(lq);
        const swung = new THREE.Quaternion().setFromUnitVectors(dT, dS).multiply(wq);
        lq = pQ.clone().invert().multiply(swung);
      }
    }
    restLQ.set(b, lq);
    const w = new THREE.Matrix4().multiplyMatrices(pW, new THREE.Matrix4().compose(r.lp, lq, r.ls));
    restW.set(b, w);
    restQ.set(b, pQ.clone().multiply(lq));
  }

  // hip motion is scaled by the ratio of hip heights (leg lengths)
  // (leg length: hip → knee → ankle, both sides; hip height above the lowest bone if there are no legs)
  const legOf = d => {
    const len = (a, b) => (d.byRole.has(a) && d.byRole.has(b) ? d.rest.get(d.byRole.get(a)).p.distanceTo(d.rest.get(d.byRole.get(b)).p) : NaN);
    const sides = ['l', 'r'].map(x => len(`${x}_thigh`, `${x}_calf`) + len(`${x}_calf`, `${x}_foot`)).filter(v => v > 0);
    return sides.length ? sides.reduce((a, v) => a + v, 0) / sides.length : d.rest.get(d.hips).p.y - Math.min(...[...d.rest.values()].map(v => v.p.y));
  };
  const k = legOf(src) > 1e-6 ? legOf(tgt) / legOf(src) : 1;
  const hipParentInv = (staticParent.get(tgt.hips) || restW.get(tgt.hips.parent)).clone().invert();
  const tgtHipRest = new THREE.Vector3().setFromMatrixPosition(restW.get(tgt.hips));
  const srcHipRest = src.rest.get(src.byRole.get('hips') || src.hips).p;
  // 2. sample the source clip and rebuild every target bone per frame
  const mixer = new THREE.AnimationMixer(src.root);
  const action = mixer.clipAction(clip);
  action.play();
  const duration = clip.duration || 1, n = Math.max(2, Math.round(duration * FPS) + 1);
  const times = new Float32Array(n), qv = new Map(tgt.bones.map(b => [b, new Float32Array(n * 4)]));
  const hipPos = new Float32Array(n * 3);
  const srcHipBone = map.get(tgt.hips);
  const m = new THREE.Matrix4(), tp = new THREE.Vector3(), tq = new THREE.Quaternion(), ts = new THREE.Vector3();
  const srcRestInv = new Map([...src.rest].map(([b, r]) => [b, r.q.clone().invert()]));
  for (let i = 0; i < n; i++) {
    const t = Math.min(duration, (i * duration) / (n - 1));
    times[i] = t;
    action.time = t;
    mixer.update(0);
    src.root.updateMatrixWorld(true);
    const worldQ = new Map();
    for (const b of tgt.bones) {
      const pQ = new THREE.Quaternion();
      (staticParent.get(b) || null)?.decompose(new THREE.Vector3(), pQ, new THREE.Vector3());
      if (!staticParent.has(b)) pQ.copy(worldQ.get(b.parent));
      const s = map.get(b);
      let wq;
      if (s) {
        rootSpace(src.root, s, m).decompose(tp, tq, ts);
        const delta = inTgt(tq.clone().multiply(srcRestInv.get(s)));  // this frame's rotation relative to rest
        wq = delta.multiply(restQ.get(b));
      } else {
        wq = pQ.clone().multiply(restLQ.get(b));  // follow the parent
      }
      worldQ.set(b, wq);
      pQ.invert().multiply(wq).toArray(qv.get(b), i * 4);
    }
    if (srcHipBone) {
      rootSpace(src.root, srcHipBone, m).decompose(tp, tq, ts);
      const d = tp.sub(srcHipRest).applyQuaternion(A).multiplyScalar(k);
      tgtHipRest.clone().add(d).applyMatrix4(hipParentInv).toArray(hipPos, i * 3);
    }
  }
  mixer.stopAllAction();
  mixer.uncacheRoot(src.root);

  // bone names normally identify bones; fall back to uuids if a rig repeats a name
  const names = tgt.bones.map(b => b.name);
  const unique = new Set(names).size === names.length && names.every(Boolean);
  const id = b => (unique ? b.name : b.uuid);
  // every bone's position and scale are keyed too (held at rest), so the clip plays the
  // same whatever pose the model was left in
  const ends = new Float32Array([0, duration]);
  const hold = v => new Float32Array([...v.toArray(), ...v.toArray()]);
  const tracks = [];
  for (const b of tgt.bones) {
    const r = tgt.rest.get(b);
    tracks.push(new THREE.QuaternionKeyframeTrack(`${id(b)}.quaternion`, times, qv.get(b)));
    if (b === tgt.hips && srcHipBone) tracks.push(new THREE.VectorKeyframeTrack(`${id(b)}.position`, times, hipPos));
    else tracks.push(new THREE.VectorKeyframeTrack(`${id(b)}.position`, ends, hold(r.lp)));
    tracks.push(new THREE.VectorKeyframeTrack(`${id(b)}.scale`, ends, hold(r.ls)));
  }
  const out = new THREE.AnimationClip(clip.name, duration, tracks);

  // 3. feet on the floor: the lowest point of the new clip over its cycle goes where the model's
  // own animation puts it (or its rest pose, without one). Rest poses and animations don't
  // always share a floor, and hip motion scaled between different legs drifts a little.
  if (srcHipBone) {
    const ref = refClip ? lowestOver(tgt, staticParent, refClip, sampleTimes(refClip)) : Math.min(...[...tgt.rest.values()].map(v => v.p.y));
    const lift = ref - lowestOver(tgt, staticParent, out, times);
    if (Number.isFinite(lift) && Math.abs(lift) <= 0.25 * legOf(tgt)) {  // a bigger gap: an airborne clip, leave it
      const o = new THREE.Vector3().applyMatrix4(hipParentInv), up = new THREE.Vector3(0, lift, 0).applyMatrix4(hipParentInv).sub(o);
      for (let i = 0; i < n; i++) { hipPos[i * 3] += up.x; hipPos[i * 3 + 1] += up.y; hipPos[i * 3 + 2] += up.z; }
    }
  }
  return out;
}

const sampleTimes = c => Array.from({ length: 31 }, (_, i) => ((c.duration || 0) * i) / 30);
// Lowest bone height (root space) over a clip's frames, by forward kinematics straight from its
// tracks — the model isn't moved. Bones without a track hold their rest pose.
function lowestOver(d, staticParent, clip, times) {
  const byId = new Map(d.bones.flatMap(b => [[b.name, b], [b.uuid, b]]));
  const interp = new Map();
  for (const t of clip.tracks) {
    const { nodeName, propertyName } = THREE.PropertyBinding.parseTrackName(t.name);
    const b = byId.get(nodeName);
    if (!b || !['position', 'quaternion', 'scale'].includes(propertyName)) continue;
    if (!interp.has(b)) interp.set(b, {});
    interp.get(b)[propertyName] = t.createInterpolant();
  }
  const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3(), m = new THREE.Matrix4();
  let low = Infinity;
  for (const t of times) {
    const world = new Map();
    for (const b of d.bones) {
      const r = d.rest.get(b), it = interp.get(b) || {};
      p.copy(r.lp); q.copy(r.lq); s.copy(r.ls);
      if (it.position) p.fromArray(it.position.evaluate(t));
      if (it.quaternion) q.fromArray(it.quaternion.evaluate(t)).normalize();
      if (it.scale) s.fromArray(it.scale.evaluate(t));
      const w = (staticParent.get(b) || world.get(b.parent)).clone().multiply(m.compose(p, q, s));
      world.set(b, w);
      low = Math.min(low, w.elements[13]);
    }
  }
  return low;
}

// clips worth offering: skip empty "Take 001" stubs and single-frame rest poses
const usableClips = clips => clips.filter(c => c.tracks.length && c.duration > 0.05);
// "Armature|walking_man|baselayer" → "walking man"; Mixamo's "mixamo.com" → the file's name
function clipLabel(name, fileName = '') {
  const parts = String(name).split('|').filter(p => p && !/^(armature|baselayer|mixamo\.com|take \d+|clip\d*)$/i.test(p));
  const file = fileName.replace(/\.\w+$/, '').replace(/^.*[\\/]/, '');
  return (parts.pop() || file || 'clip').replace(/_/g, ' ').trim();
}

// Clips saved in MeshForge's clip library carry no skeleton, only bone names.
function clipFromSaved(data) {
  const C = { quaternion: THREE.QuaternionKeyframeTrack, number: THREE.NumberKeyframeTrack, vector: THREE.VectorKeyframeTrack };
  const tracks = data.tracks.map(t => new (C[t.type] || THREE.VectorKeyframeTrack)(t.name, t.times, t.values));
  return new THREE.AnimationClip(data.name, data.duration ?? -1, tracks);
}
function fitSavedClip(targetRoot, clip) {
  const { bones } = findBones(targetRoot);
  const names = new Set(bones.map(b => b.name));
  const used = new Set(clip.tracks.map(t => t.name.split('.')[0]));
  const matched = [...used].filter(x => names.has(x)).length;
  if (!used.size || matched / used.size < 0.5) throw new Error(`"${clip.name}" was made for a different skeleton (${matched} of ${used.size} bones match)`);
  return { clip, mode: 'by-name', matched, total: used.size };
}

export { clipFromSaved, clipLabel, describe, facing, findBones, fitClip, fitSavedClip, loadAnimationSource, rememberRest, roleOf, usableClips };
