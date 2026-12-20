// Price the request using the selected input, extra views and all paid options.
export function quote(p, options = {}) {
  if (!p) return 0;
  let total = p.base;
  for (const [k, v] of Object.entries(p)) {
    if (k === 'multi_rate') {
      if (options.multiview || options.prompt) total += options.finish === 'bare' ? v.bare : v.textured;
    } else if (k === 'per_clip') total += v * (options.animation_action_ids?.length || 0);
    else if (typeof v === 'object') total += v[String(options[k])] || 0;
    else if (k !== 'base' && options[k]) total += v;
  }
  return Math.round(total * 1000) / 1000;
}
