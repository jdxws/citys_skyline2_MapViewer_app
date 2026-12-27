import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {Library} from '../src/core/library.js'
import {cityMatch} from '../web-export/atlas-history.mjs'
import {sampleElevationProfile, renderElevationProfileSvg} from '../web-export/atlas-geo.mjs'
import {printLayout} from '../web-export/print-layout.mjs'
import {buildChoroplethData} from '../web-export/atlas-choropleth.mjs'

test('short gradients use the same 8m baseline regardless of plot spacing',()=>{
  const profile=(d,h)=>sampleElevationProfile([[0,0],[d/111195,0]],x=>h(x*111195))
  for(const n of [100,400,500,510,800])assert.ok(Math.abs(profile(n,d=>500-.08*d).maxGradePct-8)<.001)
  assert.equal(profile(4,d=>d).maxGradePct,null)
  assert.equal(profile(25,()=>40).maxGradePct,0)
  const gap=profile(300,d=>d<90?10:d>160?130:NaN)
  assert.equal(gap.ascent,0)
  assert.equal(gap.maxGradePct,0)
  assert.doesNotMatch(renderElevationProfileSvg(gap),/NaN/)
})
test('playthrough ID tolerates renames, legacy names are only hints',()=>{
  const a={cityId:'aaaaaaaaaaaaaaaa',cityIdBasis:'playthrough-v1',cityName:'Bay'}
  assert.equal(cityMatch(a,{...a,cityName:'Harbor'}),2)
  assert.equal(cityMatch(a,{...a,cityId:'bbbbbbbbbbbbbbbb'}),0)
  assert.equal(cityMatch(a,{cityName:'Bay'}),1)
  assert.equal(cityMatch(a,{}),0)
})
test('only district exports with legends reserve thematic scale space',()=>{
  const o={groups:['districts'],mapLegend:true,thematic:{title:'GDP'}}
  const plan=printLayout(o,[],1280,720)
  assert.ok(plan.themeHeight>0)
  assert.equal(plan.thematic.title,'GDP')
  assert.equal(printLayout({...o,mapLegend:false},[],1280,720).themeHeight,0)
  assert.equal(printLayout({...o,groups:['roads']},[],1280,720).themeHeight,0)
  const areas={features:['A','A','B'].map(Name=>({properties:{Object:'District',Name}}))}
  const result=buildChoroplethData(areas,[{name:'A',age:20},{name:'A',age:null},{name:'B',age:45}],'age')
  assert.deepEqual(result.collection.features.map(f=>f.properties._choroBin),[-1,-1,2])
})
test('upgrade legacy library without mutating the names, pins or previews',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'atlas-lib030-'))
  const lib=new Library(dir),id='bbbbbbbbbbbbbbbb',sourceDatasetId='aaaaaaaaaaaaaaaa'
  const entry={id,pinned:true,name:'My map',preview:'my preview'}
  await mkdir(lib.dataDir(id),{recursive:true})
  await writeFile(lib.indexFile,JSON.stringify({version:1,maps:[entry]}))
  await writeFile(path.join(lib.dataDir(id),'manifest.json'),JSON.stringify({datasetId:id,sourceDatasetId,archiveProfile:'lite-v1',supplemental:{roadTraffic:{file:'GeoJSON/Road_Traffic.json'}}}))
  await lib.init()
  const item=await lib.get(id)
  assert.deepEqual({...item,...entry},item)
  assert.equal(item.sourceId,sourceDatasetId)
  assert.equal(item.lite,true)
  assert.equal(item.capabilities.traffic,true)
  const before=await readFile(lib.indexFile,'utf8')
  await lib.init()
  assert.equal(await readFile(lib.indexFile,'utf8'),before)
  await lib.remove(id)
})

