import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import path from 'node:path'
import {indicators,populationText} from '../web-export/atlas-metrics.mjs'
import {snapshotSeries} from '../web-export/atlas-series.mjs'

const cityStatistics={demographics:{population:18,age:{child:1,teen:2,adult:10,senior:3}}}
const districts=[
  {Name:'北',Resident_Male:5,Resident_Female:5,Age:31,Area:250000},
  {Name:'南',Resident_Male:2,Resident_Female:3,Age:16,Area:750000}
]
const economy={districts:{Items:[
  {Name:'南',Population:20,GDP:150,GDPPerCapita:7.5},
  {Name:'北',Population:22,GDP:210,GDPPerCapita:9.55}
]}}
const manifest={residentSummary:{basis:'valid-citizen-v1',buildingResidents:16,districtResidents:15,districtAgeDays:390.45}}

test('direct game count, mapped counts and original economic observations stay distinct',()=>{
  const before=JSON.stringify(economy)
  const stats=indicators({manifest,cityStatistics,districts,economy})
  assert.equal(stats.population,18)
  assert.equal(stats.residents,15)
  assert.equal(stats.buildingsTotal,16)
  assert.equal(stats.districtDensity,15)
  assert.ok(Math.abs(stats.districtAge-26.03)<1e-10)
  assert.equal(stats.gdpPerCapita,20)
  assert.equal(stats.rows[0].gdpPerCapita,21)
  assert.equal(stats.rows[1].gdpPerCapita,30)
  assert.equal(stats.rows[0].density,40)
  assert.equal(JSON.stringify(economy),before)
  assert.match(populationText(stats,'zh-CN').description,/少 3 人/)
  assert.match(populationText(stats,'en').description,/16/)
})

test('zero, missing and ambiguous numbers remain identifiable',()=>{
  const none=indicators({cityStatistics:{demographics:{population:0,age:cityStatistics.demographics.age}},districts,economy})
  assert.equal(none.population,0)
  assert.equal(none.gdpPerCapita,null)
  assert.equal(indicators({districts}).population,null)
  const zero=indicators({manifest,cityStatistics,districts:[{Name:'北',Resident_Male:0,Resident_Female:0,Age:0,Area:0}],economy})
  assert.equal(zero.districtAge,null)
  assert.equal(zero.rows[0].age,null)
  assert.equal(zero.rows[0].gdpPerCapita,null)
  assert.equal(zero.rows[0].density,null)
  assert.equal(zero.gdpPerCapita,null)
  const duplicate=indicators({manifest,cityStatistics,districts:[districts[0],districts[0]],economy})
  assert.equal(duplicate.gdpPerCapita,null)
  assert.equal(duplicate.rows[0].gdpPerCapita,null)
  const missing=indicators({districts:[{Name:'北',Resident_Male:4}]})
  assert.equal(missing.residents,null)
  assert.equal(missing.districtDensity,null)
})

test('legacy districts retain their original values, without a false population change between methods',()=>{
  const old=indicators({cityStatistics:{demographics:{age:cityStatistics.demographics.age}},districts,economy})
  const next=indicators({cityStatistics,manifest,districts,economy})
  assert.equal(old.population,16)
  assert.equal(old.districtAge,26)
  assert.equal(old.residents,15)
  assert.equal(old.rows[1].gdpPerCapita,null)
  assert.match(populationText(old,'zh').description,/旧快照/)
  const history=[{...next,gameTime:'2030-01-02'},{...old,gameTime:'2030-01-01'}]
  assert.deepEqual(snapshotSeries(history,'residents').points.map(p=>p.y),[null,15])
  assert.deepEqual(snapshotSeries(history,'population').points.map(p=>p.y),[16,18])
})

test('full and lite export paths retain the same basis independent of economic statistics',()=>{
  const s=indicators({districts,manifest})
  const t=indicators({districts,manifest:{...manifest,archiveProfile:'lite-v1'}})
  assert.equal(t.population,null)
  assert.equal(s.filtered,true)
  assert.deepEqual(s,t)
})

test('selected snapshot building, district and city counts can be verified independently',
  {skip:!process.env.SKYLENS_SNAPSHOT}, async()=>{
  const get=async f=>JSON.parse((await readFile(path.join(process.env.SKYLENS_SNAPSHOT,f),'utf8')).replace(/^\uFEFF/,''))
  const [cityStatistics,areas,buildings,manifest]=await Promise.all(['Economy/CityStatistics.json','GeoJSON/Area_Boundary.json','GeoJSON/Building_Boundary.json','manifest.json'].map(get))
  const districts=areas.features.map(f=>f.properties).filter(f=>f.Object==='District')
  const stats=indicators({cityStatistics,districts,manifest})
  const total=buildings.features.reduce((s,{properties:p})=>s+(p.Resident_Male||0)+(p.Resident_Female||0),0)
  if(stats.filtered){
    assert.equal(stats.residents,manifest.residentSummary.districtResidents)
    assert.equal(stats.buildingsTotal,manifest.residentSummary.buildingResidents)
    assert.equal(stats.population,cityStatistics.demographics.population)
  }
  if(manifest.datasetId==='e026b05efcf349fe'){
    assert.equal(stats.population,662925)
    assert.equal(stats.residents,681753)
    assert.equal(total,681753)
    assert.equal(stats.filtered,false)
  }
})
