// Sprite renderer settings: views, directions, saved options and naming helpers.
import { store } from './util.js';

export const DEG = Math.PI / 180;

// ---------- directions ----------
// Directions are screen-relative. ANGLE = degrees clockwise on screen from "down"
// (facing the camera): 90 = left, 180 = up (away), 270 = right. YAW is the model
// rotation that makes a +Z-facing model face that way.
export const ANGLE = { down: 0, down_left: 45, left: 90, up_left: 135, up: 180, up_right: 225, right: 270, down_right: 315, front: 0, back: 180 };  // front/back: the side-scroller's names for down/up
export const EIGHT = ['down', 'down_left', 'left', 'up_left', 'up', 'up_right', 'right', 'down_right'];  // clockwise
// Denser rings and hex sets are named by angle: a000, a022_5, a045 ... (clockwise from down)
function angleName(t) {
  const whole = Math.floor(t + 1e-9), frac = Math.round((t - whole) * 100) / 100;
  return `a${String(whole).padStart(3, '0')}${frac ? `_${String(frac).slice(2)}` : ''}`;
}
function named(angles) {
  return angles.map(t => { const n = angleName(t); ANGLE[n] = t; return n; });
}
const ring = n => named(Array.from({ length: n }, (_, i) => (i * 360) / n));
const HEX_POINTY = named([30, 90, 150, 210, 270, 330]);  // pointy-top hexes: neighbours left/right + 4 diagonals
const HEX_FLAT = named([0, 60, 120, 180, 240, 300]);     // flat-top hexes: neighbours up/down + 4 diagonals
const RING16 = ring(16), RING32 = ring(32);
export const YAW = Object.fromEntries(Object.entries(ANGLE).map(([k, t]) => [k, (360 - t) % 360]));

const GRID_DIRS = {
  1: null, 4: ['down', 'left', 'right', 'up'], '6p': HEX_POINTY, '6f': HEX_FLAT, 8: EIGHT, 16: RING16, 32: RING32,
};
const GRID_LABELS = {
  1: '1 direction — props, single view', 4: '4 directions', '6p': '6 directions — hex grid, pointy-top',
  '6f': '6 directions — hex grid, flat-top', 8: '8 directions', 16: '16 directions — smooth turning', 32: '32 directions — vehicles, RTS units',
};
const GRID_ORDER = ['1', '4', '6p', '6f', '8', '16', '32'];

export const VIEWS = {
  side: {
    label: 'Side-scroller', pitch: 0, min: 0, max: 30, order: ['1', '2', '4'],
    dirs: { 1: ['right'], 2: ['right', 'left'], 4: ['right', 'left', 'front', 'back'] },
    dirLabels: { 1: 'Right only — flip in engine', 2: 'Right + left', 4: 'Right, left, front + back (ladders, doors, idle facing you)' }, defDirs: '1',
  },
  top: {
    label: 'Top-down', pitch: 50, min: 30, max: 90, order: GRID_ORDER,
    dirs: { ...GRID_DIRS, 1: ['down'] }, dirLabels: GRID_LABELS, defDirs: '4',
  },
  iso: {
    label: 'Isometric', pitch: 30, min: 20, max: 45, order: GRID_ORDER,
    dirs: { ...GRID_DIRS, 1: ['down_right'], 4: ['down_right', 'down_left', 'up_left', 'up_right'] },
    dirLabels: { ...GRID_LABELS, 1: '1 direction — props, grid-aligned', 4: '4 diagonal directions' }, defDirs: '8',
  },
  icon: {
    label: 'Item icons', pitch: 25, min: 0, max: 60, order: ['q', 'f', 'l'], fit: true,
    dirs: { q: ['down_right'], f: ['down'], l: ['down_left'] },
    dirLabels: { q: '3/4 view, turned right', f: 'Front', l: '3/4 view, turned left' }, defDirs: 'q',
  },
  portrait: {
    label: 'Portraits', pitch: 5, min: 0, max: 30, order: ['f', 'q', 'l'], fit: true, crop: true,
    dirs: { f: ['down'], q: ['down_right'], l: ['down_left'] },
    dirLabels: { f: 'Front', q: '3/4 view, turned right', l: '3/4 view, turned left' }, defDirs: 'f',
  },
};
export const VIEW_ORDER = ['side', 'top', 'iso', 'icon', 'portrait'];
export const FOLDER = { side: 'side_scroller', top: 'top_down', iso: 'isometric', icon: 'icons', portrait: 'portraits' };
export const SIZES = [32, 48, 64, 128, 256, 512];
const FRAMES = [4, 6, 8, 12, 16, 24];

export function pitchHint(view, p) {
  if (view === 'iso') {
    if (Math.abs(p - 30) < 0.3) return '30° = classic 2:1 pixel isometric (tiles twice as wide as tall).';
    if (Math.abs(p - 35.26) < 0.3) return '35.26° = true isometric.';
    return '30° matches 2:1 pixel-art tiles; 35.26° is true isometric.';
  }
  if (view === 'side') return p ? 'A slight tilt shows the top of the character (2.5D brawler style).' : 'Flat side view, as in a platformer.';
  if (view === 'icon') return 'A little tilt shows the top of the item. Each item fills its own icon.';
  if (view === 'portrait') return 'Keep it low for a straight-on dialogue portrait.';
  return p >= 85 ? 'Straight down (bird\'s-eye), as in a twin-stick shooter.' : 'Angled top-down, as in a Zelda-style RPG. Lower = more of the front visible.';
}

export const DEFAULTS = {
  view: 'top',
  dirs: { side: '1', top: '4', iso: '8', icon: 'q', portrait: 'f' },
  pitch: { side: 0, top: 50, iso: 30, icon: 25, portrait: 5 },
  facing: 0, facingBy: {},                  // facing: the model being edited; facingBy: what each model was set to
  frames: 8, inPlace: true, sizes: [128], shade: 'lit', pixel: false, palette: 0,
  outline: false, pad: 6, shadow: false, ao: true,
  split: 'objects', scaleMode: 'shared',  // static models with several props
  pack: [],                                // views in the zip; 0-1 ticked = the view being edited
  layout: 'grid',                          // 'grid' sheets or a trimmed, packed 'atlas'
  normals: false, collision: false, previewImg: true,
  variants: [],                            // [{ name, hue, sat, light, only, target, range }]
  spin: false, spinSecs: 1.5,              // turntable animation for still objects
  crop: 35,                                // portraits: % of the height kept, from the top
  bg: 'none', bgColor: '#2b3142',          // icons / portraits: background tile
};
// one live options object shared by the sprite modules (mutated in place)
export const o = structuredClone(DEFAULTS);

// Saved settings come from older versions too: merge nested maps and clamp everything.
export function loadPrefs() {
  const saved = store.get('sprites');
  for (const k of Object.keys(o)) delete o[k];
  Object.assign(o, structuredClone(DEFAULTS));
  if (!saved || typeof saved !== 'object') return;
  for (const k of Object.keys(DEFAULTS)) {
    if (!(k in saved)) continue;
    const d = DEFAULTS[k], v = saved[k];
    if (d && typeof d === 'object' && !Array.isArray(d)) { if (v && typeof v === 'object') o[k] = { ...d, ...v }; }
    else if (Array.isArray(d)) { if (Array.isArray(v)) o[k] = v; }
    else if (typeof v === typeof d) o[k] = v;
  }
  if (!VIEWS[o.view]) o.view = 'top';
  for (const v of VIEW_ORDER) {
    if (!VIEWS[v].dirs[o.dirs[v]]) o.dirs[v] = VIEWS[v].defDirs;
    const p = +o.pitch[v];
    o.pitch[v] = Number.isFinite(p) ? Math.min(VIEWS[v].max, Math.max(VIEWS[v].min, p)) : VIEWS[v].pitch;
  }
  o.sizes = o.sizes.map(Number).filter(z => SIZES.includes(z));
  if (!o.sizes.length) o.sizes = [128];
  if (!FRAMES.includes(+o.frames)) o.frames = 8;
  o.pad = Math.min(20, Math.max(0, +o.pad || 0));
  o.crop = Math.min(80, Math.max(15, +o.crop || 35));
  o.spinSecs = [0.75, 1, 1.5, 2, 3].includes(+o.spinSecs) ? +o.spinSecs : 1.5;
  o.pack = o.pack.filter(v => VIEWS[v]);
  if (!['none', 'rounded', 'circle'].includes(o.bg)) o.bg = 'none';
  if (!/^#[0-9a-f]{6}$/i.test(o.bgColor)) o.bgColor = DEFAULTS.bgColor;
  o.variants = o.variants.filter(v => v && typeof v === 'object').map(v => ({
    name: String(v.name || 'variant'), hue: +v.hue || 0, sat: Number.isFinite(+v.sat) ? +v.sat : 100, light: +v.light || 0,
    only: !!v.only, target: /^#[0-9a-f]{6}$/i.test(v.target) ? v.target : '#d4a017', range: +v.range || 40,
  }));
}
export const savePrefs = () => store.set('sprites', o);

export const dirsOf = v => VIEWS[v].dirs[o.dirs[v]] || VIEWS[v].dirs[VIEWS[v].defDirs];
export const dirList = () => dirsOf(o.view);
// several ticked = an asset pack (each view keeps its own directions + tilt)
export function packViews() {
  const p = VIEW_ORDER.filter(v => (o.pack || []).includes(v));
  return p.length > 1 ? p : [o.view];
}
export const usesAngleNames = dirs => dirs.some(d => d.startsWith('a'));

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
