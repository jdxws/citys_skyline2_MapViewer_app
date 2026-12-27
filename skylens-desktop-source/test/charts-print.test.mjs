import {test} from 'node:test'
import assert from 'node:assert/strict'
import {treasurySeries,annualSeries,snapshotSeries,demographicGroups,districtShares,plot} from '../web-export/atlas-series.mjs'
import {sizeFor,niceScale,rangeBounds,verifyBounds,changeBackground,exportLimit,printLayout,isDarkPrint} from '../web-export/print-layout.mjs'
import {metroFrame} from '../web-export/export-model.mjs'
import {buildNetwork} from '../app/export/metro-core.mjs'

test('observations stay distinct from forecasts and incomplete years',()=>{
  assert.deepEqual(annualSeries({CurrentYear:2030,Forecast:[{GDP:82}],Current:[{GDP:26}]}),[])
  assert.deepEqual(annualSeries({CurrentYear:2030,Years:[{Year:2029,CityGDP:56},{Year:2030,CityGDP:30},{Year:2028,CityGDP:48}]}),
    [{x:2028,y:48},{x:2029,y:56}])
  const points=treasurySeries({treasuryHistory:[{daysAgo:1,treasury:-12},{daysAgo:-2,treasury:23},{daysAgo:2,treasury:5},{daysAgo:1,treasury:0}]})
  assert.deepEqual(points,[{x:-2,y:5},{x:-1,y:0}])
})
test('irregular snapshot dates preserve time gaps and never mix real and game clocks',()=>{
  const entries=[
    {gameTime:'2030-01-06T00:00:00',population:15},
    {gameTime:'2030-01-02T00:00:00'},
    {gameTime:'2030-01-06T00:00:00',population:700},
    {gameTime:'2030-01-01T00:00:00',population:0},
    {preparedAt:'2026-11-22T14:24:01Z',population:10}
  ]
  const {points,invalid,duplicates}=snapshotSeries(entries,'population')
  assert.equal(invalid,1);assert.equal(duplicates,1)
  assert.deepEqual(points.map(p=>p.y),[0,null,15])
  assert.equal(snapshotSeries(entries,'population','preparedAt').points.length,1)
  const chart=plot(points,0,0,260,120)
  assert.equal(chart.delta,15);assert.equal(chart.segments.length,2)
  points[1].y=0
  assert.equal(plot(points,0,0,260,120).dots[1].cx,52)
  assert.equal(plot([{x:1,y:null}],0,0,260,120),null)
  assert.ok(plot([{x:0,y:0},{x:1,y:0}],0,0,260,120).dots.every(p=>Number.isFinite(p.cy)))
})
test('shares exclude unknown districts, preserve totals and omit partial demographics',()=>{
  const groups=demographicGroups({age:{child:1,adult:2},workforce:10,employed:7})
  assert.equal(groups.age,null);assert.equal(groups.jobs.items[1].share,.3)
  assert.equal(demographicGroups({workforce:10,employed:12}).jobs,null)
  assert.equal(districtShares([{gdp:0}],'gdp'),null)
  assert.equal(districtShares([{gdp:-2},{gdp:5}],'gdp'),null)
  const set=districtShares([{gdp:9},{gdp:8},{gdp:1},{gdp:2},{}],'gdp',2)
  assert.equal(set.total,20);assert.equal(set.missing,1)
  assert.deepEqual(set.items.map(i=>i.share),[.45,.4,.15])
  assert.equal(set.items[2].rest,2)
})
test('map and rail aspect ratios use the requested long edge without stretching',()=>{
  for(const [mode,width,height] of [['16:9',2048,1152],['9:16',1152,2048],['4:3',2048,1536],['square',2048,2048],['a4',1448,2048],['a4-wide',2048,1448]]){
    assert.deepEqual(sizeFor(2048,mode),{width,height})
    const rail=metroFrame('<svg viewBox="0 0 640 960"><g/></svg>',2048,{aspect:mode})
    assert.equal(rail.width,width);assert.equal(rail.height,height)
    assert.match(rail.svg,/xMidYMid meet/)
  }
  assert.deepEqual(sizeFor(1000,'custom',1.25),{width:1000,height:800})
  for(const k of [0,Infinity,NaN,-2,7])assert.throws(()=>sizeFor(1000,'custom',k))
  assert.equal(exportLimit({mobile:true,memory:3}),2048)
  assert.equal(exportLimit({mobile:true,memory:8}),4096)
  assert.equal(exportLimit({mobile:true,memory:3,svg:true}),8192)
})
test('four-corner bounds include rotated maps and reject degenerate selections',()=>{
  const bounds=rangeBounds(([x,y])=>({lng:x-y,lat:x+y}),{left:1,top:1,right:4,bottom:4})
  assert.deepEqual(bounds,[[-3,2],[3,8]])
  for(const b of [null,[[0,0],[0,0]],[[4,2],[2,4]],[[0,NaN],[0,5]]])assert.throws(()=>verifyBounds(b))
  assert.deepEqual(niceScale(25,120),{pixels:80,label:'2 km'})
  assert.equal(niceScale(NaN,120),null)
})
test('map decorations reserve padding, transparent paper leaves styled features intact',()=>{
  const style={layers:[{type:'background'},{type:'line',id:'road'}],sky:{}}
  changeBackground(style,'clear')
  assert.deepEqual(style.layers,[{type:'line',id:'road'}])
  changeBackground(style,'color','#80cc99')
  assert.equal(style.layers[0].paint['background-color'],'#80cc99')
  assert.throws(()=>changeBackground(style,'color','blue'))
  const plan=printLayout({north:true,scale:true,mapLegend:true,groups:['traffic']},[],1400,900)
  assert.equal(plan.items.length,5)
  assert.ok(plan.padding.top>plan.padding.left&&plan.padding.bottom>plan.padding.top)
  const enPlan=printLayout({mapLegend:true,groups:['traffic'],lang:'en'},[],1400,900)
  assert.equal(enPlan.items[0][0],'Clear')
  assert.equal(isDarkPrint({paper:'original',dark:true}),true)
  assert.equal(isDarkPrint({paper:'color',paperColor:'#15252b'}),true)
  assert.equal(isDarkPrint({paper:'color',paperColor:'#f4efe1'}),false)
  assert.equal(isDarkPrint({paper:'clear',dark:true}),false)
})
test('ordered rail data closes a loop at a repeated interchange and collapses return trips',()=>{
  const pois={features:['A','B','C','D','other'].map((Name,i)=>({properties:{StopId:i,Name,Category:'StopSubway'},geometry:{coordinates:[i*.001,0]}}))}
  const network=order=>buildNetwork({features:[{properties:{Name:'Line',Route:1,Transport:'Subway',StopOrder:order,Stop:order.length,Cyclic:true},geometry:{type:'LineString',coordinates:[[0,0],[.004,0]]}}]},pois)
  const a=network([0,1,2,3,1])
  assert.deepEqual(a.lines[0].sequence,['A','B','C','D','B'])
  assert.equal(a.lines[0].returnTo,true)
  assert.deepEqual(a.edges.map(e=>[e.a,e.b]),[[0,1],[1,2],[2,3],[3,1]])
  assert.deepEqual(network([0,1,2,1]).lines[0].sequence,['A','B','C'])
  assert.equal(network([0,1,2]).lines[0].isLoop,true)
  assert.equal(network([0,1,12]).lines[0].ordered,undefined)
})
