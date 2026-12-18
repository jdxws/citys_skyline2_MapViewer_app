// Build injects a content hash and precache list. Let a new worker activate
// when the last old tab closes so long-running imports keep their original code.
importScripts('inflate.js','archive.js','library.js')
const scope = self.registration.scope
const prefix = 'atlas-shell:' + scope + ':'
const version = prefix + '04606b8c060e35588037'
const shell = ["LICENSE.txt","android-mobile.css","app.webmanifest","archive.js","assets/index-BQoudQmF.css","assets/index-D7ITdX9e.js","assets/land-use.worker-BT4UNl7y.js","assets/maplibre-gl-worker-Ceb832pW.js","assets/network-boundary-lod.worker.js","assets/routing.worker-B8mGiyHX.js","export/camera-controls.mjs","export/export-model.mjs","export/export-renderer.mjs","export/export-ui.mjs","export/export.css","export/metro-core.mjs","export/metro-worker.mjs","export/proj4.js","export/snapshot-3d.mjs","export/snapshot-buildings.mjs","export/snapshot-city-statistics.mjs","export/snapshot-economy.mjs","export/snapshot-roads-3d.mjs","export/snapshot-terrain.mjs","export/snapshot-traffic.mjs","home.css","home.js","icon-192.png","icon-512.png","import-worker.js","index.html","inflate.js","insights.css","insights.js","library.js","notices.txt","view.css","view.js","viewer.html","zoning-summary.worker.js"]
// Publish completed cache writes. The installing worker does not control the
// first page yet, so include clients that are still waiting for activation.
let completed = 0, state = 'downloading'
const status = () => ({type:'atlas-cache', state, completed, total:shell.length})
const inScope = client => client?.url?.startsWith(scope)
self.addEventListener('message', event => {
  if (event.data?.type === 'atlas-cache-status' && inScope(event.source))
    event.source.postMessage(status())
})
async function announce() {
  // A tab can close in the middle of a download. UI updates must not fail install.
  try {
    const clients = await self.clients.matchAll({type:'window',includeUncontrolled:true})
    for (const client of clients) if (inScope(client)) client.postMessage(status())
  } catch {}
}
async function installShell() {
  const cache = await caches.open(version)
  let cursor = 0, failure = null
  // Limit parallel requests on phones. Activate only after all writes succeed.
  async function download() {
    while (!failure && cursor < shell.length) {
      const url = new URL(shell[cursor++],scope)
      for (let attempt=0; attempt<2; attempt++) {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(),45000)
        try {
          const req = new Request(url,{cache:'reload',signal:controller.signal})
          const res = await fetch(req)
          if (!res.ok) throw Error('HTTP '+res.status)
          await cache.put(req,res)
          completed++
          await announce()
          break
        } catch (error) {
          if (attempt || error.name === 'QuotaExceededError') { failure = error; break }
        } finally { clearTimeout(timer) }
      }
    }
  }
  await announce()
  await Promise.all(Array.from({length:6},download))
  if (failure) {
    state = failure.name === 'QuotaExceededError' ? 'space' : 'failed'
    await announce()
    // Leave the previously active version and the IndexedDB library untouched.
    await caches.delete(version)
    throw failure
  }
  state = 'cached'
  await announce()
}
self.addEventListener('install', e => e.waitUntil(installShell()))
self.addEventListener('activate', e => e.waitUntil((async () => {
  await Promise.all((await caches.keys()).filter(k => k.startsWith(prefix) && k !== version).map(k => caches.delete(k)))
  await self.clients.claim()
})()))
const missing = () => new Response(null,{status:404})
async function serve(event, name) {
  if (name === 'session.json') {
    const client = event.clientId && await clients.get(event.clientId)
    const id = new URL(client?.url || event.request.referrer || scope).searchParams.get('city')
    if (!AtlasZip.idOK(id) || !await AtlasDB.get(id)) return missing()
    return new Response(JSON.stringify({snapshotId:id,dataRoot:'snapshots/'+id+'/'}),
      {headers:{'Content-Type':'application/json','Cache-Control':'no-store'}})
  }
  if (name.startsWith('snapshots/')) {
    const id = name.split('/')[1], key = name.slice(11+id.length)
    if (!AtlasZip.idOK(id) || !AtlasZip.allowed.has(key)) return missing()
    const entry = await AtlasDB.file(id,key)
    if (!entry) return missing()
    const type = key.endsWith('.json') ? 'application/json' : key.endsWith('.png') ? 'image/png' : 'image/tiff'
    return new Response(AtlasZip.decode(entry),{headers:{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})
  }
  if (name === '') name = 'index.html'
  if (shell.includes(name)) return await (await caches.open(version)).match(new URL(name,scope)) || fetch(event.request)
  return fetch(event.request)
}
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || !url.href.startsWith(scope)) return
  url.search = url.hash = ''
  event.respondWith(serve(event,url.href.slice(scope.length)))
})
