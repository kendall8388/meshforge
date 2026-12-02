// MeshForge browser edition: serves library files to <img>, texture loads and download links
// straight from IndexedDB (js/web/db.js), under the same URLs the local server uses:
//   /api/jobs/<id>/file/<name>[?dl=<download name>]   and   /api/concepts/file/<name>
// Everything else passes through untouched. API calls made with fetch() are answered in the
// page itself (js/web/boot.js), so this worker never runs jobs and holds no state.
'use strict';
const DB_NAME = 'meshforge-web';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

function openDb() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME);
    r.onupgradeneeded = () => { r.transaction.abort(); reject(new Error('no library yet')); };  // never create it here
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function read(store, key) {
  const d = await openDb();
  try {
    if (!d.objectStoreNames.contains(store)) return undefined;
    return await new Promise((resolve, reject) => {
      const q = d.transaction(store, 'readonly').objectStore(store).get(key);
      q.onsuccess = () => resolve(q.result);
      q.onerror = () => reject(q.error);
    });
  } finally { d.close(); }
}
const TYPES = { glb: 'model/gltf-binary', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', obj: 'text/plain', stl: 'model/stl', usdz: 'model/vnd.usdz+zip' };
function respond(blob, name, method, dl) {
  if (!blob) return new Response(JSON.stringify({ detail: 'No such file' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
  const ext = (name.toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || '';
  const headers = { 'Content-Type': blob.type || TYPES[ext] || 'application/octet-stream', 'Content-Length': String(blob.size), 'Cache-Control': 'no-cache' };
  if (dl != null) {
    const stem = dl.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^[ .]+|[ .]+$/g, '').slice(0, 150) || name.replace(/\.[^.]+$/, '');
    const fname = stem + (ext ? '.' + ext : '');
    headers['Content-Disposition'] = `attachment; filename="${fname.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(fname)}`;
  }
  return new Response(method === 'HEAD' ? null : blob, { status: 200, headers });
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' && req.method !== 'HEAD') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  let m = url.pathname.match(/^\/api\/jobs\/([0-9a-f]{12})\/file\/([^/]+)$/);
  if (m) {
    const name = decodeURIComponent(m[2]);
    e.respondWith(read('files', `${m[1]}/${name}`).catch(() => undefined).then(b => respond(b, name, req.method, url.searchParams.get('dl'))));
    return;
  }
  m = url.pathname.match(/^\/api\/concepts\/file\/(concept-\d+-\d\.(?:png|jpg|jpeg|webp))$/);
  if (m) e.respondWith(read('concepts', m[1]).catch(() => undefined).then(c => respond(c && c.blob, m[1], req.method, null)));
});
