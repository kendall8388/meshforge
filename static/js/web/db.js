// The browser edition's "data/ folder": one IndexedDB database. web-sw.js reads the same stores
// to serve file URLs, so keep the names in step with it.
//   jobs     : job records, exactly the shape app.py keeps in jobs.json
//   files    : "<jobId>/<name>" -> Blob (models, textures, thumbnails, inputs)
//   clips    : saved animation clips (the clip library)
//   concepts : text-to-image concepts, { file, prompt, model, created_at, cost, blob }
export const DB_NAME = 'meshforge-web';
const VERSION = 1;

let opening = null;
export function db() {
  return opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('jobs')) d.createObjectStore('jobs', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('files')) d.createObjectStore('files');
      if (!d.objectStoreNames.contains('clips')) d.createObjectStore('clips', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('concepts')) d.createObjectStore('concepts', { keyPath: 'file' });
    };
    req.onsuccess = () => {
      const d = req.result;
      d.onversionchange = () => { d.close(); opening = null; };
      resolve(d);
    };
    req.onerror = () => { opening = null; reject(req.error || new Error('This browser blocks storage, so MeshForge cannot keep a library here')); };
    req.onblocked = () => reject(new Error('MeshForge is open in another tab with an older version; close it and reload'));
  });
}

function tx(store, mode, fn) {
  return db().then(d => new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    Promise.resolve(fn(s)).then(v => { out = v; });
    t.oncomplete = () => resolve(out && out instanceof IDBRequest ? out.result : out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error(t.error?.name === 'QuotaExceededError'
      ? 'This browser is out of storage for MeshForge. Delete some library items or download them first.'
      : 'Storage write was aborted'));
  }));
}
const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const get = (store, key) => tx(store, 'readonly', s => req(s.get(key)));
export const getAll = store => tx(store, 'readonly', s => req(s.getAll()));
export const put = (store, value, key) => tx(store, 'readwrite', s => { key === undefined ? s.put(value) : s.put(value, key); });
/** read-modify-write in ONE transaction, so a job update can't undo a rename made at the same
 * moment (and vice versa). fn gets the current value (or undefined) and returns the new one, or
 * undefined to leave it alone. Resolves to the stored value. */
export function modify(store, key, fn) {
  return db().then(d => new Promise((resolve, reject) => {
    const t = d.transaction(store, 'readwrite');
    const s = t.objectStore(store);
    let out;
    const g = s.get(key);
    g.onsuccess = () => { out = fn(g.result); if (out !== undefined) s.put(out); };
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Storage write was aborted'));
  }));
}
export const del = (store, key) => tx(store, 'readwrite', s => { s.delete(key); });

/** delete every file of a job */
export function delJobFiles(jobId) {
  return tx('files', 'readwrite', s => {
    s.delete(IDBKeyRange.bound(`${jobId}/`, `${jobId}/\uffff`));
  });
}
export const putFile = (jobId, name, blob) => put('files', blob, `${jobId}/${name}`);
export const getFile = (jobId, name) => get('files', `${jobId}/${name}`);
