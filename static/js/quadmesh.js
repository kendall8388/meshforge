// The free quad remesher's WebAssembly module (vendor/quadmesh/quadmesh.wasm), built with Zig from:
//  - Instant Meshes (Jakob, Panozzo, Tarini, Sorkine-Hornung, SIGGRAPH Asia 2015; BSD licence), the
//    field-aligned quad remesher, run single-threaded with a small TBB stand-in;
//  - xatlas (Jonathan Young; MIT), patched to keep the two halves of each quad in one UV chart.
// Works in a page, a worker or Node.
//
//   const qm = await loadQuadMesh(bytes or url)
//   const { positions, quads } = qm.remesh(positions, indices, { faces: 8000 })
//   const { xref, uv, index } = qm.unwrap(positions, triangles, { resolution: 2048, pairs: true })
//
// positions: Float32Array xyz, indices: Uint32Array of triangles (weld the mesh first).
// quads: Uint32Array, 4 per face. In quad-dominant mode a few faces are triangles (4th index = 3rd).

const WASI = 'wasi_snapshot_preview1';

export async function loadQuadMesh(source, { onProgress, log } = {}) {
  const bytes = source instanceof ArrayBuffer || ArrayBuffer.isView(source) ? source : await (await fetch(source)).arrayBuffer();
  const mod = await WebAssembly.compile(bytes);
  let mem = null, out = '', progress = onProgress || null, failure = null;
  const view = () => new DataView(mem.buffer);
  const td = new TextDecoder();
  const wasi = {
    fd_write(fd, iovs, n, written) {
      const v = view(); let total = 0;
      for (let i = 0; i < n; i++) {
        const p = v.getUint32(iovs + i * 8, true), len = v.getUint32(iovs + i * 8 + 4, true);
        out += td.decode(new Uint8Array(mem.buffer, p, len)); total += len;
      }
      let nl;
      while ((nl = out.indexOf('\n')) >= 0) { const line = out.slice(0, nl); out = out.slice(nl + 1); if (log && line.trim()) log(line); }
      v.setUint32(written, total, true);
      return 0;
    },
    clock_time_get(id, precision, at) { view().setBigUint64(at, BigInt(Math.round(performance.now() * 1e6)), true); return 0; },
    random_get(buf, len) { crypto.getRandomValues(new Uint8Array(mem.buffer, buf, len)); return 0; },
    environ_sizes_get(a, b) { const v = view(); v.setUint32(a, 0, true); v.setUint32(b, 0, true); return 0; },
    args_sizes_get(a, b) { const v = view(); v.setUint32(a, 0, true); v.setUint32(b, 0, true); return 0; },
    environ_get() { return 0; },
    args_get() { return 0; },
    fd_fdstat_get(fd, at) { new Uint8Array(mem.buffer, at, 24).fill(0); view().setUint8(at, 2); return 0; },
    fd_close() { return 0; },
    fd_seek() { return 70; },
    fd_prestat_get() { return 8; },
    fd_prestat_dir_name() { return 8; },
    proc_exit(code) { throw new Error(`Instant Meshes stopped (${code})`); },
  };
  const env = {
    progress(stage, frac) { progress?.(stage, frac); },
    fail(p) {
      const b = new Uint8Array(mem.buffer); let e = p; while (b[e]) e++;
      failure = td.decode(b.subarray(p, e));
      throw new Error(failure);
    },
  };
  const imports = { [WASI]: {}, env: {} };
  for (const imp of WebAssembly.Module.imports(mod)) {
    if (imp.kind !== 'function') continue;
    const table = imp.module === WASI ? wasi : imp.module === 'env' ? env : {};
    (imports[imp.module] ||= {})[imp.name] = table[imp.name] || (() => 52);  // ENOSYS
  }
  const inst = await WebAssembly.instantiate(mod, imports);
  const X = inst.exports;
  mem = X.memory;
  X._initialize?.();
  let broken = false;

  return {
    /**
     * opts: faces (target face count, default 1/16 of the input vertices), crease (degrees, -1 = off),
     * pureQuad (default true), boundaries (align to open edges, default true), smooth (passes, default 2),
     * extrinsic (default true), adapt (0 = even quads; 1 = smaller quads where the surface bends tightly,
     * larger on flat areas, same total), onProgress(stage 0..4, fraction).
     */
    remesh(positions, indices, opts = {}) {
      if (broken) throw new Error('Instant Meshes failed earlier; load it again');
      const nv = positions.length / 3, nf = indices.length / 3;
      const pv = X.im_malloc(positions.length * 4), pf = X.im_malloc(indices.length * 4);
      if (!pv || !pf) throw new Error('Not enough memory for this mesh');
      new Float32Array(mem.buffer, pv, positions.length).set(positions);
      new Uint32Array(mem.buffer, pf, indices.length).set(indices);
      progress = opts.onProgress || onProgress || null;
      failure = null;
      let n;
      try {
        n = X.im_run(pv, nv, pf, nf, Math.round(opts.faces || nv / 16), opts.crease ?? -1,
          opts.pureQuad === false ? 0 : 1, opts.boundaries === false ? 0 : 1, opts.smooth ?? 2, opts.extrinsic === false ? 0 : 1,
          opts.adapt ?? 0);
      } catch (e) {
        broken = true;  // the C++ state can't be trusted after an abort
        throw new Error(failure || e.message);
      } finally {
        if (!broken) { X.im_free(pv); X.im_free(pf); }
      }
      const vn = X.im_out_nv();
      const outPos = new Float32Array(mem.buffer, X.im_out_v(), vn * 3).slice();
      const quads = new Uint32Array(mem.buffer, X.im_out_f(), n * 4).slice();
      X.im_release();
      let tri = 0;
      for (let f = 0; f < n; f++) if (quads[f * 4 + 2] === quads[f * 4 + 3]) tri++;
      return { positions: outPos, quads, faces: n, triangles: tri, scale: X.im_scale() };
    },
    /** Tune the sizing field (multiples of the even quad size): R patch radius, lo/hi how much smaller/larger quads may get, grade how fast size may change. */
    setSizing({ R = 1, lo = 6, hi = 2, grade = 0.4, gamma = 1.6 } = {}) { X.im_set_sizing?.(R, lo, hi, grade, gamma); },
    /**
     * UV-unwrap triangles (xatlas). pairs: triangles 2k and 2k+1 (a quad) stay in one chart.
     * Returns { xref (output vertex -> input vertex), uv (0..1, v down the atlas), index }.
     */
    unwrap(positions, indices, opts = {}) {
      if (broken) throw new Error('The UV unwrapper failed earlier; load it again');
      const pv = X.im_malloc(positions.length * 4), pf = X.im_malloc(indices.length * 4);
      new Float32Array(mem.buffer, pv, positions.length).set(positions);
      new Uint32Array(mem.buffer, pf, indices.length).set(indices);
      progress = opts.onProgress || onProgress || null;
      let n;
      try { n = X.xa_run(pv, positions.length / 3, pf, indices.length, opts.resolution || 2048, opts.padding ?? 4, (opts.pairs === 3 ? 3 : opts.pairs ? 1 : 0), opts.maxCost || 0); }
      catch (e) { broken = true; throw e; }
      finally { if (!broken) { X.im_free(pv); X.im_free(pf); } }
      if (!n) throw new Error("Couldn't unwrap UVs for this mesh");
      const ni = X.xa_out_ni();
      const r = {
        xref: new Uint32Array(mem.buffer, X.xa_out_xref(), n).slice(),
        uv: new Float32Array(mem.buffer, X.xa_out_uv(), n * 2).slice(),
        index: new Uint32Array(mem.buffer, X.xa_out_index(), ni).slice(),
        size: X.xa_out_w(),
      };
      X.xa_release();
      return r;
    },
  };
}

/** Quads (4 per face) to triangles, splitting each along its shorter diagonal. */
export function quadsToTriangles(positions, quads) {
  const out = [];
  const d2 = (a, b) => { const x = positions[a * 3] - positions[b * 3], y = positions[a * 3 + 1] - positions[b * 3 + 1], z = positions[a * 3 + 2] - positions[b * 3 + 2]; return x * x + y * y + z * z; };
  for (let f = 0; f < quads.length; f += 4) {
    const a = quads[f], b = quads[f + 1], c = quads[f + 2], d = quads[f + 3];
    if (c === d) { out.push(a, b, c); continue; }
    if (d2(a, c) <= d2(b, d)) out.push(a, b, c, a, c, d);
    else out.push(a, b, d, b, c, d);
  }
  return Uint32Array.from(out);
}
