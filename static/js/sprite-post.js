// Sprite post-processing on 2D canvases: pixel art (hard alpha, shared palette, outline),
// normal-map masking, colour variants, collision outlines, and atlas packing.
import { o } from './sprite-opts.js';

// ---------- pixel-art post-processing ----------
function hardAlpha(d) {
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] >= 128) d[i + 3] = 255;
    else { d[i] = d[i + 1] = d[i + 2] = d[i + 3] = 0; }
  }
}
// median-cut palette over opaque pixels (sampled), shared by every sheet of a size
function medianCut(datas, k) {
  const px = [];
  let total = 0;
  for (const d of datas) for (let i = 3; i < d.length; i += 4) if (d[i]) total++;
  const every = Math.max(1, Math.floor(total / 60000));
  let c = 0;
  for (const d of datas) for (let i = 0; i < d.length; i += 4) if (d[i + 3] && (c++ % every === 0)) px.push([d[i], d[i + 1], d[i + 2]]);
  if (!px.length) return [];
  let boxes = [px];
  while (boxes.length < k) {
    let bi = -1, best = 0, ch = 0;
    boxes.forEach((b, i) => {
      if (b.length < 2) return;
      for (let cc = 0; cc < 3; cc++) {
        let lo = 255, hi = 0;
        for (const p of b) { if (p[cc] < lo) lo = p[cc]; if (p[cc] > hi) hi = p[cc]; }
        if (hi - lo > best) { best = hi - lo; bi = i; ch = cc; }
      }
    });
    if (bi < 0) break;
    const b = boxes[bi].sort((p, q) => p[ch] - q[ch]);
    const mid = b.length >> 1;
    boxes.splice(bi, 1, b.slice(0, mid), b.slice(mid));
  }
  return boxes.map(b => [0, 1, 2].map(cc => Math.round(b.reduce((s, p) => s + p[cc], 0) / b.length)));
}
function applyPalette(d, pal) {
  const cache = new Map();
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3]) continue;
    const key = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
    let best = cache.get(key);
    if (!best) {
      let bd = Infinity;
      for (const p of pal) {
        const e = (p[0] - d[i]) ** 2 + (p[1] - d[i + 1]) ** 2 + (p[2] - d[i + 2]) ** 2;
        if (e < bd) { bd = e; best = p; }
      }
      cache.set(key, best);
    }
    d[i] = best[0]; d[i + 1] = best[1]; d[i + 2] = best[2];
  }
}
// 1px dark outline around the silhouette, kept inside each cell
function outline(d, w, h, cell) {
  const src = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) src[i] = d[i * 4 + 3] ? 1 : 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (src[i]) continue;
    const cx = x % cell, cy = y % cell;
    const near = (cx > 0 && src[i - 1]) || (cx < cell - 1 && src[i + 1]) || (cy > 0 && src[i - w]) || (cy < cell - 1 && src[i + w]);
    if (near) { d[i * 4] = 18; d[i * 4 + 1] = 16; d[i * 4 + 2] = 22; d[i * 4 + 3] = 255; }
  }
}
function postProcess(canvases, cell) {
  if (!o.pixel) return;
  const ctxs = canvases.map(c => c.getContext('2d', { willReadFrequently: true }));
  const imgs = ctxs.map((g, i) => g.getImageData(0, 0, canvases[i].width, canvases[i].height));
  imgs.forEach(im => hardAlpha(im.data));
  if (+o.palette) {
    const pal = medianCut(imgs.map(im => im.data), +o.palette);
    imgs.forEach(im => applyPalette(im.data, pal));
  }
  if (o.outline) imgs.forEach(im => outline(im.data, im.width, im.height, cell));
  imgs.forEach((im, i) => ctxs[i].putImageData(im, 0, 0));
}


const OUTLINE = [18, 16, 22];
const ctx2d = c => c.getContext('2d', { willReadFrequently: true });

// ---------- normal maps ----------
// The normal pass has no alpha cut-outs or outline; take the colour sheet's alpha so both
// line up exactly, and give outline pixels a flat "facing the viewer" normal.
function maskNormals(color, normal) {
  const cg = ctx2d(color), ng = ctx2d(normal);
  const c = cg.getImageData(0, 0, color.width, color.height), n = ng.getImageData(0, 0, normal.width, normal.height);
  const cd = c.data, nd = n.data;
  for (let i = 0; i < cd.length; i += 4) {
    if (!cd[i + 3]) { nd[i] = nd[i + 1] = nd[i + 2] = nd[i + 3] = 0; continue; }
    if (!nd[i + 3]) { nd[i] = 128; nd[i + 1] = 128; nd[i + 2] = 255; }
    nd[i + 3] = cd[i + 3];
  }
  ng.putImageData(n, 0, 0);
}

// ---------- colour variants ----------
function rgb2hsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l];
  const d = mx - mn, s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  let h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
function hsl2rgb(h, s, l) {
  h = ((h % 360) + 360) % 360 / 360;
  if (!s) { const v = Math.round(l * 255); return [v, v, v]; }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  const f = t => {
    t = (t + 1) % 1;
    const v = t < 1 / 6 ? p + (q - p) * 6 * t : t < 0.5 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
    return Math.round(Math.min(1, Math.max(0, v)) * 255);
  };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)];
}
const hueDist = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
// variant = { hue: degrees, sat: % (100 = same), light: % points, only: bool, target: '#rrggbb', range: degrees }
function recolor(src, v) {
  const out = document.createElement('canvas');
  out.width = src.width; out.height = src.height;
  const g = ctx2d(out);
  g.drawImage(src, 0, 0);
  const im = g.getImageData(0, 0, out.width, out.height), d = im.data;
  const th = v.only ? rgb2hsl(...[1, 3, 5].map(i => parseInt(v.target.slice(i, i + 2), 16)))[0] : 0;
  const cache = new Map();
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3] || (d[i] === OUTLINE[0] && d[i + 1] === OUTLINE[1] && d[i + 2] === OUTLINE[2])) continue;
    const key = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
    let res = cache.get(key);
    if (!res) {
      const [h, s, l] = rgb2hsl(d[i], d[i + 1], d[i + 2]);
      // "only colours near X": full effect inside the range, fading out over its last third
      let w = 1;
      if (v.only) {
        const dist = hueDist(h, th), r = +v.range || 40;
        w = s < 0.12 ? 0 : dist <= r * 0.67 ? 1 : dist >= r ? 0 : (r - dist) / (r * 0.33);
      }
      const nh = h + (+v.hue || 0) * w;
      const ns = Math.min(1, Math.max(0, s * (1 + ((+v.sat || 100) / 100 - 1) * w)));
      const nl = Math.min(1, Math.max(0, l + ((+v.light || 0) / 100) * w));
      res = hsl2rgb(nh, ns, nl);
      cache.set(key, res);
    }
    d[i] = res[0]; d[i + 1] = res[1]; d[i + 2] = res[2];
  }
  g.putImageData(im, 0, 0);
  return out;
}

// ---------- collision outlines ----------
// Outer outlines of the opaque blobs in one cell (alpha ≥ 128), simplified.
// Points are pixel coordinates inside the cell, origin top-left, y down.
function traceMask(mask, w, h, minArea) {
  const seen = new Uint8Array(w * h), paths = [];
  const DX = [-1, -1, 0, 1, 1, 1, 0, -1], DY = [0, -1, -1, -1, 0, 1, 1, 1];  // W, NW, N, NE, E, SE, S, SW
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || seen[start]) continue;
    // flood-fill the blob so it's only traced once
    const stack = [start];
    let area = 0;
    seen[start] = 1;
    const comp = new Set();
    while (stack.length) {
      const p = stack.pop();
      comp.add(p); area++;
      const x = p % w, y = (p / w) | 0;
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const q = ny * w + nx;
        if (mask[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    if (area < minArea) continue;
    // Moore-neighbour boundary trace from the blob's first (top-left) pixel
    const inside = (x, y) => x >= 0 && y >= 0 && x < w && y < h && comp.has(y * w + x);
    const sx = start % w, sy = (start / w) | 0;
    const pts = [[sx, sy]];
    let cx = sx, cy = sy, b = 0;
    for (let guard = 0; guard < area * 8 + 16; guard++) {
      let moved = false;
      for (let k = 1; k <= 8; k++) {
        const dd = (b + k) % 8, nx = cx + DX[dd], ny = cy + DY[dd];
        if (inside(nx, ny)) {
          const pd = (b + k - 1) % 8, bx = cx + DX[pd], by = cy + DY[pd];
          cx = nx; cy = ny;
          b = DX.findIndex((ddx, j) => ddx === bx - cx && DY[j] === by - cy);
          moved = true;
          break;
        }
      }
      if (!moved || (cx === sx && cy === sy)) break;
      pts.push([cx, cy]);
    }
    paths.push(pts.map(([x, y]) => [x + 0.5, y + 0.5]));
  }
  return paths;
}
// Ramer-Douglas-Peucker on an open polyline
function dpOpen(pts, eps) {
  if (pts.length < 3) return pts;
  const [x1, y1] = pts[0], [x2, y2] = pts[pts.length - 1];
  const L2 = (x2 - x1) ** 2 + (y2 - y1) ** 2 || 1e-9;
  let md = 0, mi = -1;
  for (let i = 1; i < pts.length - 1; i++) {
    const [x, y] = pts[i];
    const t = Math.max(0, Math.min(1, ((x - x1) * (x2 - x1) + (y - y1) * (y2 - y1)) / L2));
    const d = Math.hypot(x - (x1 + t * (x2 - x1)), y - (y1 + t * (y2 - y1)));
    if (d > md) { md = d; mi = i; }
  }
  if (md <= eps) return [pts[0], pts[pts.length - 1]];
  return [...dpOpen(pts.slice(0, mi + 1), eps).slice(0, -1), ...dpOpen(pts.slice(mi), eps)];
}
// simplify a closed loop: split it at the point farthest from the start
function simplify(loop, eps) {
  if (loop.length < 4) return loop;
  let far = 0, fd = 0;
  for (let i = 1; i < loop.length; i++) {
    const d = Math.hypot(loop[i][0] - loop[0][0], loop[i][1] - loop[0][1]);
    if (d > fd) { fd = d; far = i; }
  }
  const a = dpOpen(loop.slice(0, far + 1), eps), b = dpOpen([...loop.slice(far), loop[0]], eps);
  return [...a.slice(0, -1), ...b.slice(0, -1)];
}
function cellOutline(canvas, x0, y0, cell) {
  const d = ctx2d(canvas).getImageData(x0, y0, cell, cell).data, mask = new Uint8Array(cell * cell);
  for (let i = 0; i < mask.length; i++) mask[i] = d[i * 4 + 3] >= 128 ? 1 : 0;
  return outlineFromMask(mask, cell);
}
function outlineFromMask(mask, cell) {
  const eps = Math.max(0.75, cell / 96);
  return traceMask(mask, cell, cell, Math.max(6, cell * cell * 0.002)).map(p => simplify(p, eps)).filter(p => p.length >= 3);
}
// union of every frame's silhouette in one row (one direction) of a sheet
function rowOutline(canvas, row, cols, cell) {
  const mask = new Uint8Array(cell * cell), g = ctx2d(canvas);
  for (let c = 0; c < cols; c++) {
    const d = g.getImageData(c * cell, row * cell, cell, cell).data;
    for (let i = 0; i < mask.length; i++) if (d[i * 4 + 3] >= 128) mask[i] = 1;
  }
  return outlineFromMask(mask, cell);
}
function convexHull(points) {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o2, a, b) => (a[0] - o2[0]) * (b[1] - o2[1]) - (a[1] - o2[1]) * (b[0] - o2[0]);
  const lower = [], upper = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (const q of p.reverse()) { while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

// ---------- atlas packing ----------
// Opaque bounding box of a cell (for trimming); an empty cell keeps a 1×1 rect.
function trimRect(canvas, x0, y0, cell) {
  const d = ctx2d(canvas).getImageData(x0, y0, cell, cell).data;
  let minX = cell, minY = cell, maxX = -1, maxY = -1;
  for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) {
    if (d[(y * cell + x) * 4 + 3]) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
  }
  if (maxX < 0) return { x: 0, y: 0, w: 1, h: 1 };
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}
// Shelf packing, tallest first, into power-of-two-wide pages up to maxSize.
function packRects(rects, maxSize = 4096, pad = 2) {
  const area = rects.reduce((s, r) => s + (r.w + pad) * (r.h + pad), 0);
  const widest = Math.max(...rects.map(r => r.w + pad));
  let W = 64;
  while (W < Math.sqrt(area * 1.15) && W < maxSize) W *= 2;
  W = Math.min(maxSize, Math.max(W, widest));
  const pages = [];
  let page = null, x = 0, y = 0, shelf = 0;
  const newPage = () => { page = { w: W, h: 0, items: [] }; pages.push(page); x = pad; y = pad; shelf = 0; };
  newPage();
  for (const r of [...rects].sort((a, b) => b.h - a.h || b.w - a.w)) {
    if (x + r.w + pad > W) { x = pad; y += shelf + pad; shelf = 0; }
    if (y + r.h + pad > maxSize) newPage();
    page.items.push({ ...r, px: x, py: y });
    x += r.w + pad;
    shelf = Math.max(shelf, r.h);
    page.h = Math.max(page.h, y + r.h + pad);
  }
  for (const p of pages) p.h = Math.ceil(p.h / 4) * 4;
  return pages;
}

// ---------- icon / portrait backgrounds ----------
// A rounded tile or circle behind every cell of a sheet (returns a new canvas). The sprite
// is clipped to the tile, so a cropped portrait ends cleanly at the frame. Pixel art gets a
// pixel-exact shape with a 1px darker border; smooth sprites an anti-aliased one.
// clipOnly: just clip (used for the matching normal maps), no tile drawn.
function applyBackground(src, cell, shape, color, clipOnly = false) {
  if (shape === 'none') return src;
  const tile = document.createElement('canvas');
  tile.width = tile.height = cell;
  const tg = ctx2d(tile);
  const inset = Math.max(1, Math.round(cell * 0.04)), size = cell - 2 * inset;
  const rad = shape === 'circle' ? size / 2 : Math.round(cell * 0.18);
  const rgb = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
  const edge = rgb.map(c => Math.round(c * 0.72));
  if (o.pixel) {
    // point-in-rounded-rect test per pixel (a circle is a rounded rect with radius = half the size)
    const inside = (x, y) => {
      const px = x + 0.5 - inset, py = y + 0.5 - inset;
      if (px < 0 || py < 0 || px > size || py > size) return false;
      const cx = Math.min(Math.max(px, rad), size - rad), cy = Math.min(Math.max(py, rad), size - rad);
      return (px - cx) ** 2 + (py - cy) ** 2 <= rad * rad;
    };
    const im = tg.createImageData(cell, cell), d = im.data;
    for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) {
      if (!inside(x, y)) continue;
      const border = !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1);
      const c = border ? edge : rgb, i = (y * cell + x) * 4;
      d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255;
    }
    tg.putImageData(im, 0, 0);
  } else {
    const lw = Math.max(1, cell / 48);
    tg.beginPath();
    tg.roundRect(inset + lw / 2, inset + lw / 2, size - lw, size - lw, Math.max(0, rad - lw / 2));
    tg.fillStyle = color; tg.fill();
    tg.lineWidth = lw; tg.strokeStyle = `rgb(${edge.join(',')})`; tg.stroke();
  }
  const out = document.createElement('canvas');
  out.width = src.width; out.height = src.height;
  const g = ctx2d(out);
  const one = document.createElement('canvas');  // one cell of sprite, masked by the tile shape
  one.width = one.height = cell;
  const og = ctx2d(one);
  for (let y = 0; y < src.height; y += cell) for (let x = 0; x < src.width; x += cell) {
    if (!clipOnly) g.drawImage(tile, x, y);
    og.globalCompositeOperation = 'copy';
    og.drawImage(src, x, y, cell, cell, 0, 0, cell, cell);
    og.globalCompositeOperation = 'destination-in';
    og.drawImage(tile, 0, 0);
    g.drawImage(one, x, y);
  }
  return out;
}

export {
  OUTLINE, applyBackground, cellOutline, convexHull, maskNormals, packRects, postProcess, recolor, rowOutline, trimRect,
};
