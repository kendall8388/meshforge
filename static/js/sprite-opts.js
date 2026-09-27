// Sprite renderer settings: views, directions, saved options and naming helpers.
import { store } from './util.js';

export const DEG = Math.PI / 180;

// Directions are screen-relative: "down" faces the camera, "right" faces screen-right.
// Value = yaw (degrees) that turns a model whose front is +Z to face that way.
export const YAW = { down: 0, down_right: 45, right: 90, up_right: 135, up: 180, up_left: 225, left: 270, down_left: 315 };
export const EIGHT = ['down', 'down_left', 'left', 'up_left', 'up', 'up_right', 'right', 'down_right'];  // clockwise
export const VIEWS = {
  side: {
    label: 'Side-scroller', pitch: 0, min: 0, max: 30,
    dirs: { 1: ['right'], 2: ['right', 'left'] },
    dirLabels: { 1: 'Right only — flip in engine', 2: 'Right + left' }, defDirs: '1',
  },
  top: {
    label: 'Top-down', pitch: 50, min: 30, max: 90,
    dirs: { 1: ['down'], 4: ['down', 'left', 'right', 'up'], 8: EIGHT },
    dirLabels: { 1: '1 direction — props, single view', 4: '4 directions', 8: '8 directions' }, defDirs: '4',
  },
  iso: {
    label: 'Isometric', pitch: 30, min: 20, max: 45,
    dirs: { 1: ['down_right'], 4: ['down_right', 'down_left', 'up_left', 'up_right'], 8: EIGHT },
    dirLabels: { 1: '1 direction — props, grid-aligned', 4: '4 diagonal directions', 8: '8 directions' }, defDirs: '8',
  },
};
export const VIEW_ORDER = ['side', 'top', 'iso'];
export const FOLDER = { side: 'side_scroller', top: 'top_down', iso: 'isometric' };

export function pitchHint(view, p) {
  if (view === 'iso') {
    if (Math.abs(p - 30) < 0.3) return '30° = classic 2:1 pixel isometric (tiles twice as wide as tall).';
    if (Math.abs(p - 35.26) < 0.3) return '35.26° = true isometric.';
    return '30° matches 2:1 pixel-art tiles; 35.26° is true isometric.';
  }
  if (view === 'side') return p ? 'A slight tilt shows the top of the character (2.5D brawler style).' : 'Flat side view, as in a platformer.';
  return p >= 85 ? 'Straight down (bird\'s-eye), as in a twin-stick shooter.' : 'Angled top-down, as in a Zelda-style RPG. Lower = more of the front visible.';
}

export const DEFAULTS = {
  view: 'top', dirs: { side: '1', top: '4', iso: '8' }, pitch: { side: 0, top: 50, iso: 30 },
  facing: 0, frames: 8, inPlace: true, sizes: [128], shade: 'lit', pixel: false, palette: 0,
  outline: false, pad: 6, shadow: false,
  split: 'objects', scaleMode: 'shared',  // static models with several props
  pack: [],                                // views in the zip; 0-1 ticked = the view being edited
  layout: 'grid',                          // 'grid' sheets or a trimmed, packed 'atlas'
  normals: false, collision: false, previewImg: true,
  variants: [],                            // [{ name, hue, sat, light, only, target, range }]
};
// one live options object shared by the sprite modules (mutated in place)
export const o = structuredClone(DEFAULTS);
export function loadPrefs() {
  const saved = store.get('sprites');
  for (const k of Object.keys(o)) delete o[k];
  Object.assign(o, structuredClone(DEFAULTS));
  if (saved && typeof saved === 'object') for (const k of Object.keys(DEFAULTS)) if (k in saved) o[k] = saved[k];
  if (!VIEWS[o.view]) o.view = 'top';
  if (!Array.isArray(o.variants)) o.variants = [];
}
export const savePrefs = () => store.set('sprites', o);

export const dirsOf = v => VIEWS[v].dirs[o.dirs[v]] || VIEWS[v].dirs[VIEWS[v].defDirs];
export const dirList = () => dirsOf(o.view);
// several ticked = an asset pack (each view keeps its own directions + tilt)
export function packViews() {
  const p = VIEW_ORDER.filter(v => (o.pack || []).includes(v));
  return p.length > 1 ? p : [o.view];
}

export const slug = s => String(s).toLowerCase().replace(/\.(png|jpe?g|webp|gif|avif|glb)$/, '')
  .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'sprite';
// "Armature|Walking|baselayer" → "walking"
export function clipNames(clips) {
  const used = new Set();
  return clips.map((c, i) => {
    const parts = String(c.name || '').split('|').filter(p => p && !/^(armature|baselayer)$/i.test(p));
    const n = slug(parts[parts.length - 1] || `clip_${i + 1}`);
    let u = n, k = 2;
    while (used.has(u)) u = `${n}_${k++}`;
    used.add(u);
    return u;
  });
}
