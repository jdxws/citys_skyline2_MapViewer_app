import {indicators,sameSnapshot} from './atlas-metrics.mjs'
import {readSnapshot} from './export-renderer.mjs'
import {readEconomicSnapshots} from './snapshot-economy.mjs'

const cityCache = new Map()
export function cityMatch(a, b) {
  const reliable = x => x.cityIdBasis === 'playthrough-v1' && /^[a-f0-9]{16}$/.test(x.cityId || '')
  if (reliable(a) && reliable(b)) return a.cityId === b.cityId ? 2 : 0
  if (a.cityId && a.cityId === b.cityId || a.cityName && a.cityName === b.cityName) return 1
  return 0
}
export function cityBadge(entry,t) {
  return entry.sameCity ? t('[同城] ','[Same city] ','[같은 도시] ') :
    entry.possibleCity ? t('[可能同城] ','[Possible match] ','[같은 도시 추정] ') : ''
}
export async function historyEntries(current){
  const api=window.skylensFiles || location.hostname==='appassets.androidplatform.net'
  let rows
  if(window.AtlasDB){
    const groups=await AtlasDB.groups(await AtlasDB.list())
    rows=groups.filter(g=>!g.some(c=>c.id===current.datasetId)).map(g=>g[0])
  }else{
    rows=await readSnapshot(new URL('./',document.baseURI),'atlas-history.json')
    rows=rows.map(r=>typeof r==='string'?{id:r}:r)
  }
  const all=new Set(rows.map(row=>row.id))
  const full=rows.filter(row=>!row.lite)
  const skip=new Set([current.datasetId,current.sourceDatasetId])
  if(!window.AtlasDB&&globalThis.crypto?.subtle&&rows.some(r=>r.lite)){
    // Do not compare full and lite editions as two dates.
    await Promise.all(full.map(async row=>{
      const bytes=new TextEncoder().encode('atlas-lite-v1:'+row.id)
      const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))
      const id=Array.from(digest.subarray(0,8),b=>b.toString(16).padStart(2,'0')).join('')
      if(all.has(id))skip.add(id)
    }))
  }
  const list = rows.filter(r=>/^[a-f0-9]{16}$/.test(r.id)&&!skip.has(r.id)).map(r=>({
    id:r.id,name:r.name||r.cityName||r.id,cityId:r.cityId,cityName:r.cityName,cityIdBasis:r.cityIdBasis,
    root:new URL((api?'atlas-history/':'snapshots/')+r.id+'/',document.baseURI)
  }))
  if (!current.cityId && !current.cityName) return list
  // Android and the in-game server can return just snapshot IDs. Read only
  // the permitted manifests, in small batches, when the history pane opens.
  for(let start=0;start<list.length;start+=4) {
    await Promise.all(list.slice(start,start+4).map(async entry=>{
      if(!entry.cityId && !entry.cityName) {
        const key=entry.root.href
        if(!cityCache.has(key)) {
          try {
            const m=await readSnapshot(entry.root,'manifest.json')
            if (m.datasetId !== entry.id) return
            cityCache.set(key,{cityId:m.cityId,cityIdBasis:m.cityIdBasis,
              cityName:typeof m.cityName==='string'?m.cityName.slice(0,96):undefined})
          } catch { return }
        }
        Object.assign(entry,cityCache.get(key))
        if(entry.name===entry.id && entry.cityName)entry.name=entry.cityName
      }
      const match=cityMatch(current,entry)
      entry.sameCity=match===2
      entry.possibleCity=match===1
    }))
  }
  return list.sort((a,b)=>cityMatch(current,b)-cityMatch(current,a))
}
export async function historical(entry,current){
  const manifest=await readSnapshot(entry.root,'manifest.json')
  if(manifest.datasetId!==entry.id||sameSnapshot(manifest,current))throw Error('Snapshot mismatch')
  const [areas,extras]=await Promise.all([
    readSnapshot(entry.root,'GeoJSON/Area_Boundary.json'),readEconomicSnapshots(entry.root)
  ])
  const districts=areas.features.map(f=>f.properties).filter(p=>p?.Object==='District')
  return indicators({manifest,districts,...extras})
}
