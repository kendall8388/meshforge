// Free remesh: rebuild the open model as one clean, even mesh at a triangle budget, with fresh
// UVs and its colours baked across — what a quad retopo is for (an even surface that deforms and
// unwraps well), done in the background worker (js/meshworker.js): voxel remesh + even-out
// (meshoptimizer), UV unwrap (xatlas), then a nearest-surface bake of the original textures.
// The result is unrigged (the old skeleton doesn't fit the new surface): rig it again after.
import * as THREE from 'three';
import { S } from './state.js';
import { forgetRig } from './pose.js';
import { gatherGeometry } from './rig.js';
import { run } from './work.js';

const need = (ok, msg) => { if (!ok) throw new Error(msg); };

function imageData(tex) {
  const im = tex?.image;
  if (!im || !(im.width || im.videoWidth)) return null;
  if (im.data && im.width) {  // a DataTexture
    const d = im.data instanceof Uint8Array || im.data instanceof Uint8ClampedArray ? im.data : null;
    return d ? { w: im.width, h: im.height, data: new Uint8ClampedArray(d) } : null;
  }
  const c = document.createElement('canvas');
  c.width = im.width; c.height = im.height;
  const g = c.getContext('2d', { willReadFrequently: true });
  // three keeps glTF images unflipped (flipY false): row 0 is v = 0, as the baker expects
  g.drawImage(im, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height);
  return { w: d.width, h: d.height, data: d.data };
}

/**
 * Remesh the open model in place (preview). opts: { triangles (default 30000), texSize (1024|2048|4096),
 * detail (voxel density ×), quads (a quad count: lay quads that follow the shape instead, with Instant
 * Meshes), onProgress }. Returns { before, after, quads?, texSize, wasRigged, undo(), commit() }.
 */
export async function remeshModel({ triangles = 30000, texSize = 2048, detail, quads = 0, even = false, voxel = false, surface = false, onProgress = null } = {}) {
  const root = S.currentModel;
  need(root, 'No model is open');
  const geo = gatherGeometry(root);  // rest-pose positions in root space, skinned or not
  const mats = [], matOf = m => { let i = mats.indexOf(m); if (i < 0) { mats.push(m); i = mats.length - 1; } return i; };
  let nV = 0, nT = 0;
  for (const p of geo.parts) { nV += p.count; const ix = p.mesh.geometry.index; nT += (ix ? ix.count : p.count) / 3; }
  need(nT >= 4, 'This model has no surface to remesh');
  const P = new Float32Array(nV * 3), UV = new Float32Array(nV * 2), I = new Uint32Array(nT * 3), M = new Uint16Array(nT);
  let hasUV = false, vo = 0, to = 0, before = 0;
  for (const p of geo.parts) {
    const g = p.mesh.geometry, ix = g.index, uv = g.attributes.uv;
    P.set(p.pos, vo * 3);
    if (uv) { hasUV = true; for (let i = 0; i < p.count; i++) { UV[(vo + i) * 2] = uv.getX(i); UV[(vo + i) * 2 + 1] = uv.getY(i); } }
    const tris = (ix ? ix.count : p.count) / 3;
    const list = Array.isArray(p.mesh.material) ? p.mesh.material : [p.mesh.material];
    const groups = g.groups.length && Array.isArray(p.mesh.material) ? g.groups : [{ start: 0, count: tris * 3, materialIndex: 0 }];
    for (let t = 0; t < tris; t++) {
      for (let k = 0; k < 3; k++) I[(to + t) * 3 + k] = vo + (ix ? ix.getX(t * 3 + k) : t * 3 + k);
      const gr = groups.find(x => t * 3 >= x.start && t * 3 < x.start + x.count) || groups[0];
      M[to + t] = matOf(list[gr.materialIndex] || list[0]);
    }
    vo += p.count; to += tris; before += tris;
  }
  const textures = mats.map(m => imageData(m?.map));
  const colors = mats.map(m => {
    const c = (m?.color || new THREE.Color(1, 1, 1)).clone().convertLinearToSRGB();
    return [c.r, c.g, c.b, m?.opacity ?? 1];
  });
  const transfer = [P.buffer, UV.buffer, I.buffer, M.buffer, ...textures.filter(Boolean).map(t => t.data.buffer)];
  const data = { P, I, UV: hasUV ? UV : null, M, textures, colors, texSize, detail };
  const r = quads
    ? await run('quadRetopo', { ...data, targetQuads: quads, even, voxel, surface }, { onProgress, transfer })
    : await run('retopo', { ...data, targetTris: triangles }, { onProgress, transfer });

  // the new mesh
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(r.P, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(r.N, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(r.UV, 2));
  g.setIndex(new THREE.BufferAttribute(r.I, 1));
  g.computeBoundingBox(); g.computeBoundingSphere();
  const tex = new THREE.DataTexture(r.tex.data, r.tex.w, r.tex.h, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = false;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  const first = mats[0] || {};
  const mat = new THREE.MeshStandardMaterial({
    map: tex, roughness: first.roughness ?? 0.8, metalness: Math.min(0.2, first.metalness ?? 0),
    envMapIntensity: first.envMapIntensity ?? 1,
  });
  mat.name = 'remeshed';
  const mesh = new THREE.Mesh(g, mat);
  // "_quads": its triangles come in quad pairs (2k, 2k+1), which OBJ — quads turns back into the quads
  mesh.name = r.quads ? 'remeshed_quads' : 'remeshed';
  mesh.castShadow = true; mesh.receiveShadow = true;

  // swap it in, keeping everything needed to put the original back
  const kids = root.children.filter(o => !o.userData.helper);
  const old = { kids, clips: S.animClips, mixer: S.mixer, action: S.activeAction };
  const wasRigged = kids.some(k => { let s = false; k.traverse(o => { if (o.isSkinnedMesh || o.isBone) s = true; }); return s; });
  S.mixer?.stopAllAction();
  for (const k of kids) root.remove(k);
  root.add(mesh);
  root.updateMatrixWorld(true);
  S.animClips = []; S.mixer = null; S.activeAction = null;
  forgetRig(root);
  S.dirty = true;
  return {
    ok: true, before, after: r.triangles, vertices: r.vertices, texSize: r.tex.w, wasRigged,
    ...(r.quads ? { quads: r.quads, regular: Math.round(r.regular * 1000) / 1000, source: r.source, why: r.why, holes: r.holes, adaptive: r.adaptive } : {}),
    undo() {
      root.remove(mesh);
      for (const k of old.kids) root.add(k);
      root.updateMatrixWorld(true);
      S.animClips = old.clips; S.mixer = old.mixer; S.activeAction = old.action;
      forgetRig(root);
      g.dispose(); tex.dispose(); mat.dispose();
    },
    commit() { /* the old meshes go with the old model when the library reloads */ },
  };
}
