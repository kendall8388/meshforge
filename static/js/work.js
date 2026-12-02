// One shared worker for MeshForge's heavy mesh jobs (js/meshworker.js), so the page keeps
// drawing and responding while they run. run(job, data, { onProgress, transfer }) → Promise.
let worker = null, seq = 0;
const pending = new Map();

function getWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./meshworker.js', import.meta.url), { type: 'module' });
  worker.onmessage = e => {
    const { id, progress, label, ok, result, error } = e.data;
    const p = pending.get(id);
    if (!p) return;
    if (progress != null) { p.onProgress?.(progress, label); return; }
    pending.delete(id);
    if (ok) p.resolve(result); else p.reject(new Error(error));
  };
  worker.onerror = e => {
    // a worker that can't start (an old browser, a blocked script) fails every waiting job
    for (const p of pending.values()) p.reject(new Error(e.message || 'The background worker stopped'));
    pending.clear();
    worker = null;
  };
  return worker;
}

export function run(job, data, { onProgress = null, transfer = [] } = {}) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress });
    getWorker().postMessage({ id, job, data }, transfer);
  });
}
