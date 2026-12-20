// New generators share a compact options panel. Values are scoped to the card,
// so changing a provider never silently enables paid options on another one.
import { esc } from './util.js';

export const creatureTemplates = { auto: 'Auto-detect', human: 'Human', quadruped: 'Quadruped',
  bird: 'Bird', dragon: 'Dragon', kaiju: 'Kaiju' };

const select = (name, label, choices) => `<label class="opt">${label}
  <select name="${name}">${Object.entries(choices).map(([v, text]) =>
    `<option value="${esc(v)}">${esc(text)}</option>`).join('')}</select></label>`;
const check = (name, label) => `<label class="opt"><input name="${name}" type="checkbox"> ${label}</label>`;
const faces = (min, max, value) => `<label class="opt">Faces
  <input name="faces" type="number" min="${min}" max="${max}" value="${value}" required></label>`;
const topology = (quad = false) => select('topology', 'Topology', quad
  ? { quad: 'Quads', triangle: 'Triangles' } : { triangle: 'Triangles', quad: 'Quads' });
const resolutions = { '2k': '2K', '4k': '4K', '8k': '8K', bare: 'Geometry only' };

export function setupGenerator(slot, key, animations, changed) {
  const t3 = key === 'meshy-t3', pro = key === 'meshy-75';
  if (key === 'hyper-low') {
    slot.innerHTML = faces(200, 10000, 4000) + topology(true)
      + select('material', 'Material', { Shaded: 'Shaded', PBR: 'PBR', None: 'Geometry only' })
      + select('template', 'Auto-rig', { '': 'Off', ...creatureTemplates });
  } else if (key === 'tripo-h35') {
    slot.innerHTML = select('finish', 'Textures', { standard: 'Standard', detailed: 'Detailed', extreme: 'Extreme', bare: 'Geometry only' })
      + faces(1000, 2000000, 30000) + check('detailed_geometry', 'Detailed geometry (+$0.15)');
  } else if (key === 'hunyuan-36') {
    slot.innerHTML = select('finish', 'Textures', { '4k': '4K', ...resolutions }) + check('pbr', 'PBR materials')
      + faces(1000, 2000000, 30000) + check('strict', 'Exact face count');
  } else {
    const clips = animations.filter(a => a.id >= 0 && a.id <= 696);
    slot.innerHTML = select('finish', 'Textures', pro || t3 ? resolutions : { standard: 'Standard', bare: 'Geometry only' })
      + check('pbr', 'PBR materials')
      + (pro ? check('ultra', 'Ultra geometry (+$0.20)') + check('low_poly', 'Extra low-poly copy (+$0.40)') + check('remesh', 'Remesh') : '')
      + (t3 || pro ? topology(t3) : '')
      + faces(100, pro ? 300000 : t3 ? 15000 : 30000, pro ? 30000 : t3 ? 7500 : 15000)
      + select('pose', 'Pose', { '': 'As supplied', 'a-pose': 'A-pose', 't-pose': 'T-pose' })
      + select('workflow', 'Output', { model: 'Model only', rig: 'Rig (+$0.20)', animate: 'Rig + animate (+$0.32)' })
      + `<div data-rig hidden><div class="hint">Humanoids with separated limbs.${pro ? ' Includes remeshing.' : ''}</div>`
      + select('skeleton', 'Skeleton', { '': 'Meshy', mixamo: 'Mixamo', unity_humanoid: 'Unity', ue5_mannequin: 'Unreal 5', blender_rigify_basic_human: 'Blender Rigify' })
      + select('clip', 'Motion', Object.fromEntries(clips.map(a => [a.id, a.label]))) + '</div>';
  }
  const field = name => slot.querySelector('[name="' + name + '"]');
  if (field('clip')) field('clip').value = '1';
  function refresh() {
    const rig = field('workflow') && field('workflow').value !== 'model';
    if (field('pbr')) field('pbr').parentElement.hidden = field('finish').value === 'bare';
    if (field('workflow')) {
      slot.querySelector('[data-rig]').hidden = !rig;
      field('clip').parentElement.hidden = field('workflow').value !== 'animate';
    }
    if (pro) {
      field('remesh').parentElement.hidden = rig;
      field('faces').parentElement.hidden = field('topology').parentElement.hidden = !rig && !field('remesh').checked;
    }
    if (t3) field('faces').max = field('topology').value === 'quad' ? 15000 : 30000;
  }
  slot.addEventListener('input', () => { refresh(); changed(); });
  refresh();
}

export function generatorOptions(slot) {
  const opts = {};
  for (const el of slot.querySelectorAll('[name]')) {
    if (el.closest('[hidden]')) continue;
    opts[el.name] = el.type === 'checkbox' ? el.checked :
      el.type === 'number' || el.name === 'clip' ? Number(el.value) : el.value;
  }
  if (opts.workflow) {
    opts.rig = opts.workflow !== 'model';
    opts.animate = opts.workflow === 'animate';
    delete opts.workflow;
  }
  return opts;
}
