// Sprite output formats: TexturePacker JSON, Unity .meta, Godot 4 resources, READMEs
// and the store preview image.
//
// Every writer takes the same frame records:
//   { name, page, x, y, w, h,   rect in its page (top-left origin)
//     sx, sy, cell,             trim offset inside the untrimmed square cell (0 for grid sheets)
//     pivot: { x, y },          feet / base as a fraction of the CELL, from the bottom-left
//     shapes }                  optional collision outlines in cell pixels (top-left origin)
import { VIEWS, FOLDER, o } from './sprite-opts.js';

const hex = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => b.toString(16).padStart(2, '0')).join('');
const r2 = v => Math.round(v * 100) / 100;
const trimmed = f => !!(f.sx || f.sy || f.w !== f.cell || f.h !== f.cell);

// ---------- TexturePacker JSON (hash) — Phaser, Defold, PixiJS, TexturePacker importers ----------
function texturePackerJson(image, pageW, pageH, frames) {
  const out = { frames: {}, meta: { app: 'MeshForge', version: '2', image, format: 'RGBA8888', size: { w: pageW, h: pageH }, scale: '1' } };
  for (const f of frames) {
    out.frames[f.name] = {
      frame: { x: f.x, y: f.y, w: f.w, h: f.h }, rotated: false, trimmed: trimmed(f),
      spriteSourceSize: { x: f.sx, y: f.sy, w: f.w, h: f.h }, sourceSize: { w: f.cell, h: f.cell },
      pivot: { x: f.pivot.x, y: +(1 - f.pivot.y).toFixed(4) },  // TexturePacker pivots are from the top-left
    };
  }
  return JSON.stringify(out, null, 1);
}

// ---------- Unity TextureImporter .meta ----------
// kind 'sprite': Sprite (Multiple), pre-sliced, pivot at the feet, optional custom physics
// shapes and a _NormalMap secondary texture. kind 'normal': plain linear texture.
function unityMeta({ guid, kind = 'sprite', pageH = 0, frames = [], cell = 64, normalGuid = null }) {
  const sprite = kind === 'sprite';
  const filter = o.pixel ? 0 : 1;
  const sprites = frames.map((f, i) => {
    const px = (f.cell * f.pivot.x - f.sx) / f.w;
    const py = (f.cell * f.pivot.y - (f.cell - f.sy - f.h)) / f.h;  // from the rect's bottom
    const cx = f.sx + f.w / 2, cy = f.sy + f.h / 2;
    const shapes = (f.shapes || []).map(path => path.map(([x, y], j) =>
      `${j ? '        -' : '      - -'} {x: ${r2(x - cx)}, y: ${r2(cy - y)}}`).join('\n')).join('\n');
    return `    - serializedVersion: 2
      name: ${f.name}
      rect:
        serializedVersion: 2
        x: ${f.x}
        y: ${pageH - f.y - f.h}
        width: ${f.w}
        height: ${f.h}
      alignment: 9
      pivot: {x: ${px.toFixed(4)}, y: ${py.toFixed(4)}}
      border: {x: 0, y: 0, z: 0, w: 0}
      outline: []
      physicsShape:${shapes ? '\n' + shapes : ' []'}
      tessellationDetail: 0
      bones: []
      spriteID: ${hex(16)}
      internalID: ${21300000 + i * 2}
      vertices: []
      indices:
      edges: []
      weights: []`;
  }).join('\n');
  const ids = frames.map((f, i) => `      ${f.name}: ${21300000 + i * 2}`).join('\n');
  const secondary = normalGuid
    ? `\n    - name: _NormalMap\n      texture: {fileID: 2800000, guid: ${normalGuid}, type: 3}` : ' []';
  return `fileFormatVersion: 2
guid: ${guid}
TextureImporter:
  internalIDToNameTable: []
  externalObjects: {}
  serializedVersion: 12
  mipmaps:
    mipMapMode: 0
    enableMipMap: 0
    sRGBTexture: ${sprite ? 1 : 0}
    linearTexture: 0
    fadeOut: 0
    borderMipMap: 0
    mipMapsPreserveCoverage: 0
    alphaTestReferenceValue: 0.5
    mipMapFadeDistanceStart: 1
    mipMapFadeDistanceEnd: 3
  bumpmap:
    convertToNormalMap: 0
    externalNormalMap: 0
    heightScale: 0.25
    normalMapFilter: 0
  isReadable: 0
  streamingMipmaps: 0
  streamingMipmapsPriority: 0
  grayScaleToAlpha: 0
  generateCubemap: 6
  cubemapConvolution: 0
  seamlessCubemap: 0
  textureFormat: 1
  maxTextureSize: 8192
  textureSettings:
    serializedVersion: 2
    filterMode: ${filter}
    aniso: 1
    mipBias: 0
    wrapU: 1
    wrapV: 1
    wrapW: 1
  nPOTScale: 0
  lightmap: 0
  compressionQuality: 50
  spriteMode: ${sprite ? 2 : 0}
  spriteExtrude: 1
  spriteMeshType: 0
  alignment: 9
  spritePivot: {x: 0.5, y: 0}
  spritePixelsToUnits: ${cell}
  spriteBorder: {x: 0, y: 0, z: 0, w: 0}
  spriteGenerateFallbackPhysicsShape: 1
  alphaUsage: 1
  alphaIsTransparency: ${sprite ? 1 : 0}
  spriteTessellationDetail: -1
  textureType: ${sprite ? 8 : 0}
  textureShape: 1
  singleChannelComponent: 0
  maxTextureSizeSet: 0
  compressionQualitySet: 0
  textureFormatSet: 0
  ignorePngGamma: 0
  applyGammaDecoding: 0
  platformSettings:
  - serializedVersion: 3
    buildTarget: DefaultTexturePlatform
    maxTextureSize: 8192
    resizeAlgorithm: 0
    textureFormat: -1
    textureCompression: ${o.pixel || !sprite ? 0 : 1}
    compressionQuality: 50
    crunchedCompression: 0
    allowsAlphaSplitting: 0
    overridden: 0
    androidETC2FallbackOverride: 0
    forceMaximumCompressionQuality_BC6H_BC7: 0
  spriteSheet:
    serializedVersion: 2
    sprites:${sprites ? '\n' + sprites : ' []'}
    outline: []
    physicsShape: []
    bones: []
    spriteID:
    internalID: 0
    vertices: []
    indices:
    edges: []
    weights: []
    secondaryTextures:${secondary}
    nameFileIdTable:${ids ? '\n' + ids : ' {}'}
  spritePackingTag:
  pSDRemoveMatte: 0
  pSDShowRemoveMatteOption: 0
  userData:
  assetBundleName:
  assetBundleVariant:
`;
}

// ---------- Godot 4 ----------
// SpriteFrames with one animation per <sheet>_<direction>. With normal maps each page is
// wrapped in a CanvasTexture so 2D lights use them; trimmed frames restore their cell
// size with AtlasTexture.margin so the pivot doesn't move.
function godotTres(folder, pages, anims) {
  const ext = [], subs = [], canvases = [];
  pages.forEach((pg, pi) => {
    const id = `${pi + 1}_${hex(3)}`;
    ext.push(`[ext_resource type="Texture2D" path="${folder}${pg.file}" id="${id}"]`);
    let ref = `ExtResource("${id}")`;
    if (pg.nfile) {
      const nid = `${pi + 1}n_${hex(3)}`;
      ext.push(`[ext_resource type="Texture2D" path="${folder}${pg.nfile}" id="${nid}"]`);
      const cid = `CanvasTexture_${pi + 1}`;
      canvases.push(`[sub_resource type="CanvasTexture" id="${cid}"]\ndiffuse_texture = ExtResource("${id}")\nnormal_texture = ExtResource("${nid}")`);
      ref = `SubResource("${cid}")`;
    }
    pg.ref = ref;
  });
  let sub = 0;
  const animText = anims.map(a => {
    const frames = a.frames.map(f => {
      const id = `AtlasTexture_${++sub}`;
      const margin = trimmed(f) ? `\nmargin = Rect2(${f.sx}, ${f.sy}, ${f.cell - f.w}, ${f.cell - f.h})` : '';
      subs.push(`[sub_resource type="AtlasTexture" id="${id}"]\natlas = ${pages[f.page].ref}\nregion = Rect2(${f.x}, ${f.y}, ${f.w}, ${f.h})${margin}`);
      return `{\n"duration": 1.0,\n"texture": SubResource("${id}")\n}`;
    });
    return `{\n"frames": [${frames.join(', ')}],\n"loop": ${a.loop},\n"name": &"${a.name}",\n"speed": ${a.fps.toFixed(1)}\n}`;
  });
  const steps = ext.length + canvases.length + subs.length + 1;
  return `[gd_resource type="SpriteFrames" load_steps=${steps} format=3]\n\n${ext.join('\n')}\n\n` +
    `${[...canvases, ...subs].join('\n\n')}\n\n[resource]\nanimations = [${animText.join(', ')}]\n`;
}
// convex collision shape, in pixels relative to the feet (the node origin once the sprite
// offset from the README is applied), y down
function godotShape(points) {
  return `[gd_resource type="ConvexPolygonShape2D" format=3]\n\n[resource]\npoints = PackedVector2Array(${points.map(([x, y]) => `${r2(x)}, ${r2(y)}`).join(', ')})\n`;
}

// ---------- READMEs ----------
function readme(meta) {
  const pivots = [...new Set(meta.sheets.map(s => s.pivot.y))];
  const pv = pivots[0];
  const offsets = pivots.length === 1
    ? meta.sizes.map(z => `    ${z}px: offset = Vector2(0, ${-Math.round((0.5 - pv) * z)})`).join('\n')
    : '    (sheets have different pivots — per sheet: offset.y = -(0.5 - pivot.y) * size, see sprites.json)';
  const animated = meta.sheets.some(s => s.frames > 1);
  const kind = animated ? 'sheet' : 'object';
  const atlas = meta.layout === 'atlas';
  const lines = [
    `MeshForge sprites — ${meta.name}`, '='.repeat(40), '',
    `View: ${VIEWS[meta.view].label}, camera tilt ${meta.pitch}°, orthographic`,
    `Directions: ${meta.directions.join(', ')}  ("down" faces the camera, "right" faces screen-right)` +
      (meta.view === 'side' && meta.directions.length === 1 ? '\n  Only "right" is rendered — flip the sprite horizontally for "left".' : ''),
    meta.directions.some(d => d.startsWith('a'))
      ? '  Names like a022_5 are angles in degrees, clockwise on screen from facing the camera:\n' +
        '  a000 = down (towards you), a090 = left, a180 = up (away), a270 = right. Exact values: sprites.json "directionAngles".'
      : '',
    `Frame size(s): ${meta.sizes.map(z => z + 'px').join(', ')}`,
    VIEWS[meta.view].fit
      ? `Framing: every ${meta.view === 'portrait' ? `portrait (top ${meta.crop}% of the model)` : 'icon'} fills its own cell${meta.background !== 'none' ? `, on a ${meta.background} background tile` : ''}`
      : `Pivot (feet / base): ${pivots.length === 1 ? `x = 0.5, y = ${pv} from the bottom of each cell` : 'per sheet, see sprites.json'}`,
    meta.scale && !VIEWS[meta.view].fit ? `Scale: ${meta.scale === 'shared' ? 'same for every sheet (relative sizes kept)' : 'each sheet fitted to its cell'}` : '',
    `Sheets: ${meta.sheets.map(a => a.frames > 1 ? `${a.name} (${a.frames} frames @ ${a.fps} fps${a.spin ? ', spin' : ''})` : a.name).join('; ')}`,
    meta.variants.length ? `Colour variants: ${meta.variants.join(', ')} — each is its own sheet (<name>_<variant>)` : '',
    '', 'Files', '-----',
    atlas
      ? `<size>px/${meta.name}_atlas.png           packed atlas (trimmed sprites; _2, _3... if it needs more pages)\n<size>px/${meta.name}_atlas.json          TexturePacker JSON per page (trim offsets included)`
      : `<size>px/${meta.name}_<${kind}>.png          rows = directions (listed above), columns = frames\n<size>px/${meta.name}_<${kind}>.json         TexturePacker JSON (hash) — Phaser, Defold, PixiJS, ...`,
    `<size>px/*.png.meta                   Unity import settings: sliced, pivots at the feet${meta.collision ? ', physics shapes' : ''}${meta.normals ? ', _NormalMap' : ''}`,
    `<size>px/${meta.name}.tres                Godot 4 SpriteFrames: animations named <${kind}>_<direction>`,
    meta.normals ? '<size>px/*_n.png                      normal maps (OpenGL / Y+ convention), same layout as the colour images' : '',
    meta.collision ? '<size>px/collision/*.tres             Godot ConvexPolygonShape2D per sheet + direction (pixels, from the feet)' : '',
    'sprites.json                          everything above, plus collision outlines per direction',
    '', 'Godot 4', '-------',
    `1. Copy the <size>px folder to ${meta.godotFolder} (change "Godot folder" in MeshForge to match).`,
    `2. Add an AnimatedSprite2D, set Sprite Frames to ${meta.name}.tres, pick e.g. "${meta.sheets[0].name}_${meta.directions[0]}".`,
    '3. To put the feet on the node\'s origin, keep "Centered" on and set:', offsets,
    meta.normals ? '4. Normal maps are wired in through CanvasTexture (Godot 4.2+); add a PointLight2D to see them.' : '',
    meta.collision ? '5. Collision: add a CollisionShape2D and load collision/<sheet>_<direction>.tres as its Shape.' : '',
    meta.pixelArt ? 'Pixel art: Project Settings > Rendering > Textures > Default Texture Filter = Nearest.' : '',
    '', 'Unity', '-----',
    'Copy a <size>px folder (images + .meta files together) into Assets/. Sheets import as Sprite (Multiple),',
    `already sliced with the pivot at the feet${o.pixel ? ', Point filtering and no compression' : ''}; Pixels Per Unit = the frame size.`,
    meta.normals ? 'Each sprite has its normal map attached as the _NormalMap secondary texture (URP 2D lights).' : '',
    meta.collision ? 'Each sprite has a custom physics shape: add a PolygonCollider2D and it follows the silhouette.' : '',
    'If the slices don\'t appear (Unity versions differ), use the Sprite Editor: Slice > Grid By Cell Size.',
  ];
  return lines.filter(l => l !== '').join('\n').replace(/\n(Files|Godot 4|Unity)\n/g, '\n\n$1\n') + '\n';
}
// views: [{ key, dirs, pitch }]
function packReadme(name, views, sizes, models) {
  return [
    `MeshForge sprite asset pack — ${name}`, '='.repeat(40), '',
    models.length > 1 ? `Models: ${models.join(', ')}` : '',
    ...views.map(v => `${FOLDER[v.key]}/   ${VIEWS[v.key].label}: ${v.dirs.join(', ')} · camera tilt ${v.pitch}°`),
    '',
    `Every view folder has the same layout (<size>px/ folders for ${sizes.map(z => z + 'px').join(', ')}) and its own README`,
    'with Godot and Unity import steps. Each view is framed on its own, so pivots can differ between views.',
    'preview.png shows everything in the pack.',
  ].filter(Boolean).join('\n') + '\n';
}

// ---------- store preview image ----------
// sections: [{ title, tiles: [{ label, sub, canvas }] }] — tiles are single cells.
function previewImage(name, sections, subtitle, tile = 128) {
  const cols = Math.min(8, Math.max(...sections.map(s => s.tiles.length)));
  const twoLines = sections.some(s => s.tiles.some(t => t.sub));
  const pad = 16, labelH = twoLines ? 30 : 18, headH = 54, secH = 30;
  const rows = sections.reduce((s, sec) => s + Math.ceil(sec.tiles.length / cols), 0);
  const W = pad * 2 + cols * (tile + pad) - pad;
  const H = headH + sections.length * secH + rows * (tile + labelH + pad) + pad;
  const c = document.createElement('canvas');
  c.width = Math.max(W, 420); c.height = H;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 0, H);
  grad.addColorStop(0, '#1d2230'); grad.addColorStop(1, '#12151d');
  g.fillStyle = grad; g.fillRect(0, 0, c.width, H);
  g.fillStyle = '#e8ecf4'; g.font = '600 22px system-ui, sans-serif';
  g.fillText(name.replace(/_/g, ' '), pad, 34);
  g.fillStyle = '#8b96ab'; g.font = '12px system-ui, sans-serif';
  g.fillText(`${subtitle} · made with MeshForge`, pad, 50);
  let y = headH;
  for (const sec of sections) {
    g.fillStyle = '#8f9fff'; g.font = '600 13px system-ui, sans-serif';
    g.fillText(sec.title.toUpperCase(), pad, y + 20);
    y += secH;
    sec.tiles.forEach((t, i) => {
      const cx = pad + (i % cols) * (tile + pad), cy = y + Math.floor(i / cols) * (tile + labelH + pad);
      g.fillStyle = '#262c3b';
      g.beginPath(); g.roundRect(cx, cy, tile, tile, 8); g.fill();
      g.imageSmoothingEnabled = !o.pixel;
      g.drawImage(t.canvas, cx, cy, tile, tile);
      const fit = (str, n) => (str.length > n ? str.slice(0, n - 1) + '…' : str);
      g.fillStyle = '#c9d1e0'; g.font = '11px system-ui, sans-serif';
      g.fillText(fit(t.label, 22), cx + 2, cy + tile + 13);
      if (t.sub) { g.fillStyle = '#7d879b'; g.font = '10px system-ui, sans-serif'; g.fillText(fit(t.sub, 24), cx + 2, cy + tile + 26); }
    });
    y += Math.ceil(sec.tiles.length / cols) * (tile + labelH + pad);
  }
  return c;
}

export { godotShape, godotTres, hex, packReadme, previewImage, readme, texturePackerJson, unityMeta };
