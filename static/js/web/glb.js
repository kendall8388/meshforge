// GLB helpers for the browser edition (ports of providers.py's file handling).

/** Rotate a GLB around Y by wrapping its scene roots in a rotated parent node (Meshy rigging
 * needs the character to face +Z). Binary chunks are copied byte for byte. */
export async function bakeYawRotation(blob, degrees) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  const dv = new DataView(buf.buffer);
  if (dv.getUint32(0, true) !== 0x46546C67) throw new Error('Not a GLB file');
  const version = dv.getUint32(4, true);
  const jlen = dv.getUint32(12, true);
  if (dv.getUint32(16, true) !== 0x4E4F534A) throw new Error('GLB missing JSON chunk');
  const gltf = JSON.parse(new TextDecoder().decode(buf.subarray(20, 20 + jlen)));
  const rest = buf.subarray(20 + jlen);
  const scene = gltf.scenes[gltf.scene ?? 0];
  const roots = scene.nodes || [];
  if (!roots.length) return blob;
  const half = (degrees * Math.PI / 180) / 2;
  (gltf.nodes ??= []).push({ name: 'meshforge_facing_fix', children: roots, rotation: [0, +Math.sin(half).toFixed(9), 0, +Math.cos(half).toFixed(9)] });
  scene.nodes = [gltf.nodes.length - 1];
  let json = new TextEncoder().encode(JSON.stringify(gltf));
  const pad = (4 - (json.length % 4)) % 4;
  if (pad) { const p = new Uint8Array(json.length + pad); p.set(json); p.fill(0x20, json.length); json = p; }
  const head = new DataView(new ArrayBuffer(20));
  head.setUint32(0, 0x46546C67, true);
  head.setUint32(4, version, true);
  head.setUint32(8, 20 + json.length + rest.length, true);
  head.setUint32(12, json.length, true);
  head.setUint32(16, 0x4E4F534A, true);
  return new Blob([head.buffer, json, rest], { type: 'model/gltf-binary' });
}

export const TYPES = {
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.fbx': 'application/octet-stream', '.obj': 'text/plain',
  '.usdz': 'model/vnd.usdz+zip', '.stl': 'model/stl', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif',
};
export const typeOf = name => TYPES[(name.toLowerCase().match(/\.[a-z0-9]+$/) || [''])[0]] || 'application/octet-stream';
