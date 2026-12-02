// Browser edition on keyframe.it.com: "Then open in Sprite Puppeteer / PixelForge" for the sprite
// dialog. The rendered sheets go over through the same IndexedDB hand-over Keyframe.it uses
// (database "keyframe-handoff", see Sprite Puppeteer's js/app/bridge.js): one PNG + JSON per sheet
// page under "<name>/<camera set>/", with a frame tag "<move>_<compass>" for every move and direction.
//   Sprite Puppeteer (kind 'sheets'): side, top-down and isometric sets, to play-test as a character
//   PixelForge (kind 'pixelforge'): every view, to turn into pixel art on one palette
const PREF = 'meshforge.openSpritesIn';
const TARGETS = {
  puppeteer: { name: 'Sprite Puppeteer', kind: 'sheets', url: '/sprite-puppeteer#from-keyframe' },
  pixelforge: { name: 'PixelForge', kind: 'pixelforge', url: '/pixelforge#from-studio' },
};
const COMPASS = { down: 'S', down_left: 'SW', left: 'W', up_left: 'NW', up: 'N', up_right: 'NE', right: 'E', down_right: 'SE' };
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'move';

function putHandoff(h) {
  return new Promise((resolve, reject) => {
    const q = indexedDB.open('keyframe-handoff', 1);
    q.onupgradeneeded = () => { if (!q.result.objectStoreNames.contains('bundles')) q.result.createObjectStore('bundles'); };
    q.onerror = () => reject(q.error);
    q.onsuccess = () => {
      const d = q.result, tx = d.transaction('bundles', 'readwrite');
      tx.objectStore('bundles').put(h, 'next');
      tx.oncomplete = () => { d.close(); resolve(); };
      tx.onerror = tx.onabort = () => { d.close(); reject(tx.error || new Error('Could not hand the sheets over (storage full?)')); };
    };
  });
}

/** Sprite Puppeteer's camera set for a MeshForge view and its direction list (null = not supported) */
function setFor(v, dirs) {
  const compass = dirs.filter(d => COMPASS[d]);
  if (!compass.length) return null;
  if (v === 'side') return 'side';
  if (v === 'top') return compass.length >= 8 ? 'topdown8' : compass.length >= 4 ? 'topdown4' : 'topdown';
  if (v === 'iso') return 'iso8';
  return null;  // icons and portraits are stills, not characters
}

function buildFiles(name, captures, everyView = false) {
  const files = [], sets = new Set();
  // one size per view: the largest up to 256 px, else the smallest
  const byView = new Map();
  for (const c of captures) (byView.get(c.v) || byView.set(c.v, []).get(c.v)).push(c);
  for (const [v, list] of byView) {
    const pick = list.filter(c => c.cell <= 256).sort((a, b) => b.cell - a.cell)[0] || list.sort((a, b) => a.cell - b.cell)[0];
    const set = setFor(v, pick.dirs) || (everyView ? slug(v) : null);
    if (!set) continue;
    sets.add(set);
    pick.pages.forEach((pg, pi) => {
      const recs = pick.recs.filter(r => r.page === pi && (COMPASS[pick.dirs[r.row]] || everyView));
      if (!recs.length) return;
      // frames grouped by sheet and direction, in column order, each group one tag
      const groups = new Map();
      for (const r of recs) {
        const k = `${r.sheet}|${r.row}`;
        (groups.get(k) || groups.set(k, []).get(k)).push(r);
      }
      const frames = {}, frameTags = [];
      let i = 0, fps = 0;
      for (const [k, list] of groups) {
        list.sort((a, b) => a.col - b.col);
        const [sheet, row] = k.split('|');
        const tag = `${slug(sheet)}_${COMPASS[pick.dirs[+row]] || slug(pick.dirs[+row] || 'E')}`;
        frameTags.push({ name: tag, from: i, to: i + list.length - 1, direction: 'forward' });
        fps ||= Math.round(list[0].fps) || 12;
        for (const r of list) {
          frames[`${tag}_${String(r.col).padStart(3, '0')}`] = {
            frame: { x: r.x, y: r.y, w: r.w, h: r.h }, rotated: false, trimmed: !!(r.sx || r.sy || r.w !== r.cell || r.h !== r.cell),
            spriteSourceSize: { x: r.sx, y: r.sy, w: r.w, h: r.h }, sourceSize: { w: r.cell, h: r.cell }, duration: Math.round(1000 / (r.fps || 12)),
          };
          i++;
        }
      }
      const p0 = recs[0];
      const stem = pg.file.replace(/\.png$/i, '');
      const json = { frames, meta: { app: 'MeshForge', image: pg.file, size: { w: pg.w, h: pg.h }, scale: '1', fps,
        pivot_px: { x: +(p0.pivot.x * p0.cell).toFixed(2), y: +((1 - p0.pivot.y) * p0.cell).toFixed(2) }, frameTags } };
      files.push({ path: `${name}/${set}/${pg.file}`, type: 'image/png', data: new Blob([pg.bytes], { type: 'image/png' }) });
      files.push({ path: `${name}/${set}/${stem}.json`, type: 'application/json', data: new Blob([JSON.stringify(json)], { type: 'application/json' }) });
    });
  }
  return { files, sets: [...sets] };
}

export function initPuppeteerSink() {
  if (!/^\/meshforge\/?$/.test(location.pathname)) return;  // only where the other tools are next door
  const foot = document.querySelector('#spriteDlg .spFoot');
  if (!foot) return;
  const label = document.createElement('label');
  label.id = 'spToPP';
  label.title = 'After rendering, open the sheets in Sprite Puppeteer (play-test side-scroller, top-down and isometric characters in its arena) or in PixelForge (turn them into pixel art on one palette)';
  label.innerHTML = 'Then open in <select><option value="">nothing else</option><option value="puppeteer">Sprite Puppeteer</option><option value="pixelforge">PixelForge</option></select>';
  const sel = label.querySelector('select');
  try { const v = localStorage.getItem(PREF) ?? (localStorage.getItem('meshforge.toPuppeteer') === '1' ? 'puppeteer' : ''); sel.value = TARGETS[v] ? v : ''; } catch {}
  sel.onchange = () => { try { localStorage.setItem(PREF, sel.value); } catch {} };
  foot.insertBefore(label, document.getElementById('spCancel'));

  globalThis.MESHFORGE_SPRITE_SINK = {
    wanted: () => !!TARGETS[sel.value],
    begin() {
      const T = TARGETS[sel.value];
      const tab = window.open('', '_blank');
      try { tab.document.title = T.name; const light = document.documentElement.dataset.theme === 'light'; tab.document.body.style.cssText = `margin:0;display:grid;place-items:center;height:100vh;background:${light ? '#e9edf2' : '#141a23'};color:${light ? '#24303d' : '#c9d4e0'};font:16px system-ui,sans-serif`; tab.document.body.textContent = `Rendering sprites for ${T.name}…`; } catch {}
      const captures = [];
      let done = false;
      return {
        capture: c => captures.push(c),
        async finish(name) {
          const { toast } = await import('../util.js');
          const { files, sets } = buildFiles(slug(name), captures, T.kind === 'pixelforge');
          if (!files.length) { if (tab && !tab.closed) tab.close(); done = true; toast('Sprite Puppeteer plays side-scroller, top-down and isometric sheets in up to 8 directions. Tick one of those views to open it there.', 'info'); return; }
          await putHandoff({ kind: T.kind, from: 'meshforge', name, files, createdAt: Date.now() });
          done = true;
          if (tab && !tab.closed) tab.location.replace(T.url);
          else toast(`Your browser blocked the new tab for ${T.name}. Allow pop-ups for this site and render again.`, 'info');
          toast(`Sent to ${T.name}: ${sets.join(', ')}.`, 'ok');
        },
        abort() { if (!done && tab && !tab.closed) tab.close(); done = true; },
        settle() { if (!done && tab && !tab.closed) tab.close(); },
      };
    },
  };
}
