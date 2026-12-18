'use strict'
globalThis.AtlasDB = (() => {
  let connection
  function open() {
    return connection ??= new Promise((resolve,reject) => {
      const req = indexedDB.open('skylens-atlas-local',1)
      req.onupgradeneeded = () => {
        req.result.createObjectStore('cities',{keyPath:'id'})
        req.result.createObjectStore('files')
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
  }
  async function run(stores,mode,action) {
    const db = await open()
    return new Promise((resolve,reject) => {
      const tx = db.transaction(stores,mode)
      tx.onabort = () => reject(tx.error || Error('本地保存中断'))
      let request
      try { request = action(...stores.map(k => tx.objectStore(k))) }
      catch (error) { tx.abort(); reject(error) }
      tx.oncomplete = () => resolve(request?.result)
    })
  }
  const get = id => run(['cities'],'readonly',cities => cities.get(id))
  const list = () => run(['cities'],'readonly',cities => cities.getAll())
  const file = (id,key) => run(['files'],'readonly',files => files.get([id,key]))
  function add({meta,payload}) {
    return run(['cities','files'],'readwrite',(cities,files) => {
      cities.add(meta)
      for (const [key,item] of payload) files.add(item,[meta.id,key])
    })
  }
  function update(id,changes) {
    return run(['cities'],'readwrite', cities => {
      const req = cities.get(id)
      req.onsuccess = () => { if (req.result) cities.put({...req.result,...changes,id}) }
    })
  }
  function remove(id) {
    return run(['cities','files'],'readwrite',(cities,files) => {
      cities.delete(id)
      files.delete(IDBKeyRange.bound([id,''],[id,'\uffff']))
    })
  }
  // SnapshotArchive derives a second ID from the full one. Reconstruct it
  // for libraries imported before sourceId was stored. Names and dates
  // alone must never cause two unrelated maps to be paired.
  async function groups(cities) {
    const full = cities.filter(c => !c.lite)
    const remaining = new Map(cities.filter(c => c.lite).map(c => [c.id, c]))
    if (!remaining.size || !full.length) return cities.map(city => [city])
    const byFull = await Promise.all(full.map(async city => {
      const bytes = new TextEncoder().encode('atlas-lite-v1:' + city.id)
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
      const id = Array.from(hash.subarray(0,8), b => b.toString(16).padStart(2,'0')).join('')
      const lite = remaining.get(id)
      if (!lite || (lite.sourceId && lite.sourceId !== city.id)) return [city]
      remaining.delete(id)
      return [city, lite]
    }))
    return byFull.concat(Array.from(remaining.values(), city => [city]))
  }
  return {list,get,file,add,remove,update,groups}
})()
