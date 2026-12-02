// Builds assets/examples/orc.glb (see README.md). Paste into the browser console on a page that
// serves MeshForge's vendor/ folder (e.g. the local MeshForge at http://localhost:8000/), with
// orc_animated.fbx, tex_base_color.jpg (2048px) and tex_normal.jpg (1024px) served next to it;
// set SRC to that folder. It downloads orc.glb when done.
const SRC = '/examples-src/';
const THREE = await import('/vendor/three.module.js');
const { FBXLoader } = await import('/vendor/jsm/loaders/FBXLoader.js');
const { GLTFExporter } = await import('/vendor/jsm/exporters/GLTFExporter.js');
const BGU = await import('/vendor/jsm/utils/BufferGeometryUtils.js');
const fbx = await new FBXLoader().loadAsync(SRC + 'orc_animated.fbx');
const tl = new THREE.TextureLoader();
const [base, nrm] = await Promise.all([tl.loadAsync(SRC + 'tex_base_color.jpg'), tl.loadAsync(SRC + 'tex_normal.jpg')]);
base.colorSpace = THREE.SRGBColorSpace;
for (const t of [base, nrm]) t.userData.mimeType = 'image/jpeg';  // keep JPEG in the GLB
fbx.traverse(n => {
  if (!n.isSkinnedMesh) return;
  const g = n.geometry;
  for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv', 'skinIndex', 'skinWeight'].includes(k)) g.deleteAttribute(k);
  g.clearGroups();
  n.geometry = BGU.mergeVertices(g, 1e-4);  // FBX is one vertex per corner: 171k -> 42k
  n.material = new THREE.MeshStandardMaterial({ name: 'Orc', map: base, normalMap: nrm, roughness: 0.75, metalness: 0 });
});
const ORDER = ['idle', 'walk', 'run', 'attack', 'chop', 'whirlwind', 'axe_throw', 'jump', 'dodge', 'hurt', 'stunned', 'death',
  'celebrate', 'crouch', 'crouch_walk', 'walk_back', 'shuffle_left', 'shuffle_right'];
const rank = c => (ORDER.indexOf(c.name) + 1 || 99);
const clips = fbx.animations.map(c => { c.name = c.name.replace(/^.*\|/, ''); return c.optimize(); }).sort((a, b) => rank(a) - rank(b));
const root = new THREE.Group(); root.name = 'Orc'; root.scale.setScalar(0.01); root.add(fbx);  // Blender cm -> m
const glb = await new GLTFExporter().parseAsync(root, { binary: true, animations: clips });
Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([glb])), download: 'orc.glb' }).click();
