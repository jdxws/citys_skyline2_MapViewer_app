// Build injects a content hash and precache list. Let a new worker activate
// when the last old tab closes so long-running imports keep their original code.
importScripts('inflate.js','archive.js','library.js')
const scope = self.registration.scope
const prefix = 'atlas-shell:' + scope + ':'
const version = prefix + 'e003a05ab51350ac3cc6'
const shell = ["LICENSE.txt","android-mobile.css","app.webmanifest","archive.js","assets/index-BQoudQmF.css","assets/index-D7ITdX9e.js","assets/land-use.worker-BT4UNl7y.js","assets/maplibre-gl-worker-Ceb832pW.js","assets/network-boundary-lod.worker.js","assets/routing.worker-B8mGiyHX.js","atlas-cover.png","export/atlas-charts.mjs","export/atlas-choropleth.mjs","export/atlas-dashboard.mjs","export/atlas-directions.mjs","export/atlas-geo.mjs","export/atlas-history.mjs","export/atlas-icon.png","export/atlas-interaction.mjs","export/atlas-metrics.mjs","export/atlas-plots.mjs","export/atlas-prefs.js","export/atlas-series.mjs","export/atlas-snapshot.mjs","export/atlas-tools.mjs","export/atlas.css","export/camera-controls.mjs","export/export-model.mjs","export/export-renderer.mjs","export/export-ui.mjs","export/export.css","export/metro-core.mjs","export/metro-worker.mjs","export/print-layout.mjs","export/print-picker.mjs","export/proj4.js","export/snapshot-3d.mjs","export/snapshot-buildings.mjs","export/snapshot-city-statistics.mjs","export/snapshot-economy.mjs","export/snapshot-roads-3d.mjs","export/snapshot-terrain.mjs","export/snapshot-traffic.mjs","home.css","home.js","icon-192.png","icon-512.png","import-worker.js","index.html","inflate.js","insights.css","insights.js","library.js","notices.txt","view.css","view.js","viewer.html","zoning-summary.worker.js"]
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
// Some WebKit ports resolve Cache.put without persisting any bytes. Probe a
// round trip before announcing offline support. The fallback only stores app
// resources, in a separate database per scope, never in the user's library.
let resources
function resourceStore(mode, action) {
  resources ??= new Promise((resolve,reject) => {
    const req = indexedDB.open('atlas-offline:' + scope,1)
    req.onupgradeneeded = () => req.result.createObjectStore('resources')
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  return resources.then(db => new Promise((resolve,reject) => {
    const tx = db.transaction('resources',mode)
    const request = action(tx.objectStore('resources'))
    tx.oncomplete = () => resolve(request?.result)
    tx.onabort = () => reject(tx.error || Error('离线资源保存失败'))
  }))
}
async function usableCache() {
  try {
    const cache = await caches.open(version)
    const probe = new URL('atlas-cache-test',scope).href
    await cache.put(probe,new Response('ok'))
    const response = await cache.match(probe)
    if (response && await response.text() === 'ok') {
      await cache.delete(probe)
      return cache
    }
  } catch (error) {
    if (error.name === 'QuotaExceededError') throw error
  }
  return null
}
async function removeResources(previous) {
  // Only remove other revisions after activation. Never delete an active
  // revision if its replacement fails during installation.
  return resourceStore('readwrite',store => {
    const keys = store.getAllKeys()
    keys.onsuccess = () => {
      for (const key of keys.result) if ((key[0] !== version) === previous) store.delete(key)
    }
  })
}
async function cachedResource(name) {
  const url = new URL(name,scope)
  try {
    const hit = await (await caches.open(version)).match(url.href)
    if (hit) return hit
  } catch {}
  const entry = await resourceStore('readonly',store => store.get([version,name])).catch(() => null)
  if (entry) return new Response(entry.bytes,{headers:{'Content-Type':entry.type,'X-Content-Type-Options':'nosniff'}})
}
async function installShell() {
  let cache
  try { cache = await usableCache() }
  catch (error) {
    state = 'space'
    await announce()
    throw error
  }
  let cursor = 0, failure = null
  // Limit parallel requests on phones. Activate only after all writes succeed.
  async function download() {
    while (!failure && cursor < shell.length) {
      const name = shell[cursor++]
      const url = new URL(name,scope)
      for (let attempt=0; attempt<2; attempt++) {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(),45000)
        try {
          const req = new Request(url,{cache:'reload',signal:controller.signal})
          const res = await fetch(req)
          if (!res.ok) throw Error('HTTP '+res.status)
          if (cache) {
            await cache.put(req,res)
            if (!await cache.match(req)) throw Error('离线资源写入校验失败')
          } else {
            const entry = {bytes:await res.arrayBuffer(),type:res.headers.get('Content-Type') || 'application/octet-stream'}
            await resourceStore('readwrite',store => store.put(entry,[version,name]))
          }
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
    if (cache) await caches.delete(version)
    else await removeResources(false).catch(() => {})
    throw failure
  }
  state = 'cached'
  await announce()
}
self.addEventListener('install', e => e.waitUntil(installShell()))
self.addEventListener('activate', e => e.waitUntil((async () => {
  try {
    await Promise.all((await caches.keys()).filter(k => k.startsWith(prefix) && k !== version).map(k => caches.delete(k)))
  } catch {}
  await removeResources(true).catch(() => {})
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
  if (shell.includes(name)) return await cachedResource(name) || fetch(event.request)
  return fetch(event.request)
}
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || !url.href.startsWith(scope)) return
  url.search = url.hash = ''
  event.respondWith(serve(event,url.href.slice(scope.length)))
})
