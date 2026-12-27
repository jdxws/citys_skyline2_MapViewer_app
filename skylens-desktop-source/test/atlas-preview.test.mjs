import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import { readFile } from 'node:fs/promises'
import { patchNavigation,atlasTurn } from '../scripts/atlas-navigation.mjs'
import { patchViewer } from '../scripts/install-viewer.mjs'
import { cleanPlaces,validCamera,lengthOf,centerOf } from '../web-export/atlas-geo.mjs'
import { routeFeatures } from '../web-export/atlas-directions.mjs'

const fromApp=f=>readFile(new URL('../app/assets/'+f,import.meta.url),'utf8')
const [worker,bundle]=await Promise.all([fromApp('routing.worker-B8mGiyHX.js'),fromApp('index-D7ITdX9e.js')])
test('rebuilding the viewer keeps the same hooks and worker',()=>{
  assert.equal(patchNavigation(worker)===worker,true)
  assert.equal(patchViewer(bundle)===bundle,true)
})
test('places use valid local coordinates, notes and a geodesic ruler',()=>{
  assert.deepEqual(cleanPlaces([{point:[181,0],name:'x'},{point:[0,0],name:'东门',note:'北侧',star:true}]),[{point:[0,0],name:'东门',note:'北侧',star:true}])
  assert.ok(!validCamera({center:[NaN,0],zoom:12,bearing:0}))
  assert.ok(Math.abs(lengthOf([[0,0],[.001,0],[.001,.001]])-222.39)<.1)
  assert.deepEqual(centerOf({type:'LineString',coordinates:[[0,0,2],[.002,0,3]]}),[.001,0])
})
test('verified flow colors, alternative de-duplication and empty routes',()=>{
  const route={coordinates:[[[0,0],[1,1]],[[1,1],[2,2]]],flows:[0,1]}
  const data=routeFeatures(route,[route,route,{coordinates:[[[0,0],[0,1]]]}])
  assert.deepEqual(data.features.map(f=>f.properties.color),['#687fa8','#da3441','#0b9466'])
  assert.equal(routeFeatures(null).features.length,0)
  const edge=(id,x,y)=>({featureId:id,coordinates:[x,y],distance:42})
  const a=edge(0,[0,0],[1,0])
  assert.equal(atlasTurn(a,edge(1,[1,0],[1,1])),1)
  assert.equal(atlasTurn(a,edge(1,[1,0],[2,0])),0)
})
function rideGraph(order,cyclic=false){
  const ctx=vm.createContext({self:{},console})
  vm.runInContext(worker.replace('class yt{','class yt{ static {globalThis.Transit=this}'),ctx)
  const points=[[0,0],[.003,0],[.003,.003],[.001,0]]
  const pois={features:points.map((coordinates,i)=>({geometry:{type:'Point',coordinates},properties:{Category:'StopBus',StopId:i+100,Name:'同名'}}))}
  const coords=points.slice(0,3)
  if(cyclic)coords.push([0,.003],points[0])
  const routes={features:[{geometry:{type:'LineString',coordinates:coords},properties:{Transport:'Bus',Object:'RoutePassenger',StopOrder:order,Cyclic:cyclic,Stop:3}}]}
  const network={features:[{geometry:{type:'LineString',coordinates:coords},properties:{Object:'Road',Direction:'Both',Limit:40}}]}
  return new ctx.Transit(network,pois,routes,null)
}
test('ordered stops exclude an unrelated same-name platform and do not invent reverse service',()=>{
  const r=rideGraph([100,101,102])
  assert.deepEqual(Array.from(r.data.occurrences,o=>o.stopId),[0,1,2])
  assert.deepEqual(Array.from(r.rides,row=>Array.from(row,r=>r.to)),[[1],[2],[]])
  const loop=rideGraph([100,101,102],true)
  assert.deepEqual(Array.from(loop.rides,row=>Array.from(row,r=>r.to)),[[1],[2],[0]])
  assert.ok(loop.rides[2][0].distance>650)
  for(const order of [undefined,[100,101,999]]){
    const legacy=rideGraph(order)
    assert.equal(legacy.data.routes[0].ordered,false)
    assert.ok(legacy.rides[1].some(r=>r.to===0))
  }
})

import {indicators,diff,trafficReport,sameSnapshot} from '../web-export/atlas-metrics.mjs'

test('population and district totals stay separate, GDP does not join ambiguous names',()=>{
  const district={Name:'新区',Resident_Male:10,Resident_Female:12,Area:500000}
  const cityStatistics={demographics:{age:{child:1,teen:2,adult:10,senior:3}},finance:{treasuryHistory:[{daysAgo:0,treasury:19},{daysAgo:1,treasury:20}]}}
  const economy={districts:{Items:[{Name:'新区',GDP:125}]}}
  const result=indicators({cityStatistics,economy,districts:[district]})
  assert.equal(result.population,16)
  assert.equal(result.residents,22)
  assert.equal(result.rows[0].density,44)
  assert.equal(result.rows[0].gdp,125)
  assert.equal(result.treasury,19)
  assert.equal(indicators({economy,districts:[district,district]}).rows[0].gdp,undefined)
  assert.equal(indicators({}).gdp,null)
  assert.equal(diff(8,null),null)
  assert.equal(diff(8,0),8)
  assert.equal(sameSnapshot({datasetId:'one'},{datasetId:'lite',sourceDatasetId:'one'}),true)
})
test('traffic is length-weighted per allowed direction, excludes unknowns and rejects stale ordering',()=>{
  const line=(Direction,Length)=>({properties:{Object:'Pathway, Road',Direction,Length,Limit:36},geometry:{type:'LineString'}})
  const data={features:[line('Forward',100),line('Both',50),line('Backward',10)]}
  const sample={schemaVersion:1,networkFeatures:3,roads:{0:[1,0],1:[0,.5],2:[1,null]}}
  const report=trafficReport(data,sample)
  assert.equal(report.ratio,.625)
  assert.equal(report.measured,2)
  assert.equal(report.entries.length,2)
  assert.equal(report.entries[0].delay,57.5)
  assert.equal(trafficReport(data,{...sample,networkFeatures:2}),null)
})
test('turn-aware search accounts for the direction of arrival and highway preference changes the selected path',()=>{
  const ctx=vm.createContext({self:{},console})
  vm.runInContext(worker.replace('class et{','class et{ static {globalThis.Graph=this}'),ctx)
  const edge=(a,b,Limit=40,Category='Small')=>({geometry:{type:'LineString',coordinates:[a,b]},properties:{Object:'Road',Direction:'Both',Limit,Category}})
  const p=[0,0],q=[.004,0],a=[.001,.001],b=[.003,.001],h=[.002,-.002]
  const g=new ctx.Graph('vehicle',{features:[edge([-.002,0],p),edge(p,q,26),edge(p,a,47),edge(a,b,47),edge(b,q,47),edge(p,h,44,'Highway'),edge(h,q,44,'Highway'),edge(q,[.006,0])]})
  const routes=g.route([-.001,0],[.005,0]).routes
  const pick=name=>routes.find(r=>r.strategy===name)
  assert.ok(pick('highway').highwayMeters>0)
  assert.equal(pick('fastest').highwayMeters,0)
  assert.equal(pick('few-turns').turns,0)
  assert.ok(pick('fastest').turns>0)
  for(const r of routes)assert.equal(r.flows.length,r.coordinates.length)
})
