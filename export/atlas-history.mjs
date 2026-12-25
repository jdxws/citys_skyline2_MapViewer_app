import {indicators,sameSnapshot} from './atlas-metrics.mjs'
import {readSnapshot} from './export-renderer.mjs'
import {readEconomicSnapshots} from './snapshot-economy.mjs'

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
  return rows.filter(r=>/^[a-f0-9]{16}$/.test(r.id)&&!skip.has(r.id)).map(r=>({
    id:r.id,name:r.name||r.id,root:new URL((api?'atlas-history/':'snapshots/')+r.id+'/',document.baseURI)
  }))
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
