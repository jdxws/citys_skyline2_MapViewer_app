import test from 'node:test'
import { runInNewContext } from 'node:vm'
import assert from 'node:assert/strict'
import { deflateRawSync, crc32 } from 'node:zlib'
import { readFile } from 'node:fs/promises'
import { metroFrame } from '../web-export/export-model.mjs'
import { buildMetroScene, renderSvg } from '../app/export/metro-core.mjs'
import '../../skylens-web/src/archive.js'
import '../../skylens-web/src/library.js'

const { inspect, decode } = globalThis.AtlasZip
const id = '0123456789abcdef'
const core = ['Building_Boundary','Network_Centerline','POI_Location','Area_Boundary','Route_Centerline']
const optional = ['Zoning_Boundary','Network_Boundary']
const fixture = lite => [
  ['manifest.json',JSON.stringify({datasetId:id,archiveProfile:lite?'lite-v1':undefined})],
  ['water-mask.png','mask'],
  ...(lite ? core : core.concat(optional)).map(name=>['GeoJSON/'+name+'.json','{"type":"FeatureCollection","features":[]}']),
]

// No external zip utility. Cover store, deflate, comments, nested directories,
// non-ASCII prefixes and data descriptors independently of the exporter.
function zip(files, { stored=false, prefix='城市/', corrupt='', descriptor=false }={}) {
  const content=[], central=[]
  let offset=0
  for (const [key,text] of files) {
    const name=Buffer.from(prefix+key), plain=Buffer.from(text)
    const data=stored?plain:deflateRawSync(plain)
    const record=Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50)
    record.writeUInt16LE(20,6)
    record.writeUInt16LE(descriptor?0x808:0x800,8)
    record.writeUInt16LE(stored?0:8,10)
    record.writeUInt32LE(key===corrupt?0:crc32(plain),16)
    record.writeUInt32LE(data.length,20)
    record.writeUInt32LE(plain.length,24)
    record.writeUInt16LE(name.length,28)
    record.writeUInt32LE(offset,42)
    const local=Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50)
    record.copy(local,4,6,32)
    const footer=descriptor ? Buffer.concat([Buffer.from([80,75,7,8]),record.subarray(16,28)]) : Buffer.alloc(0)
    if (descriptor) local.fill(0,14,26)
    content.push(local,name,data,footer)
    central.push(record,name)
    offset+=30+name.length+data.length+footer.length
  }
  const end=Buffer.alloc(22), directory=Buffer.concat(central)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(files.length,8)
  end.writeUInt16LE(files.length,10)
  end.writeUInt32LE(directory.length,12)
  end.writeUInt32LE(offset,16)
  end.writeUInt16LE(3,20)
  return new File([...content,directory,end,'zip'],'test.zip')
}
// Exercise the actual install and message handlers without network or a browser.
async function installPreview(failures) {
  const sw = await readFile(new URL('../../skylens-web/src/sw.js',import.meta.url),'utf8')
  const scope = 'https://example.test/atlas/'
  const events = {}, messages = [], removed = []
  let attempts = 0, writes = 0
  const client = {url:scope,postMessage:msg=>messages.push({...msg,writes})}
  const self = {
    registration:{scope},
    clients:{matchAll:async()=>[client]},
    addEventListener:(name,callback)=>{events[name]=callback}
  }
  runInNewContext(sw,{
    self, __SHELL__:['index.html','view.js'], importScripts(){},
    URL, Request, Response, AbortController, setTimeout, clearTimeout,
    caches:{
      open:async()=>({
        put:async req=>{if(typeof req!=='string')writes++},
        match:async()=>new Response('ok'),
        delete:async()=>true
      }),
      delete:async key=>removed.push(key)
    },
    fetch:async req=>({ok:!req.url.endsWith('view.js') || ++attempts>failures,status:503})
  })
  let task
  events.install({waitUntil:promise=>{task=promise}})
  if (failures>1) await assert.rejects(task,/HTTP 503/)
  else await task
  events.message({source:client,data:{type:'atlas-cache-status'}})
  return {messages,removed,attempts}
}
test('离线进度按缓存写入计数，重试不重复计数，后打开的页面能查询进度',async()=>{
  const {messages,removed,attempts} = await installPreview(1)
  assert.equal(attempts,2)
  assert.deepEqual(removed,[])
  assert.equal(messages[0].completed,0)
  // Another put can finish while the previous writer is notifying clients.
  assert.ok(messages.every((m,i)=>m.completed<=m.writes && m.total===2 &&
    (!i || m.completed>=messages[i-1].completed)))
  assert.equal(messages.at(-1).completed,2)
  assert.equal(messages.at(-1).state,'cached')
})
test('离线资源下载连续失败时仅移除未完成的缓存，不报告就绪',async()=>{
  const {messages,removed,attempts} = await installPreview(2)
  assert.equal(attempts,2)
  assert.deepEqual(removed,['atlas-shell:https://example.test/atlas/:__REVISION__'])
  assert.ok(messages.every(m=>m.completed<m.total && m.state!=='cached'))
  assert.equal(messages.at(-1).state,'failed')
})

test('网页地图库按来源编号合并两个版本，不合并同名城市或不同日期快照', async () => {
  const full = { id:'65d51b1760d6705e',name:'同名城市',lite:false }
  const lite = { id:'922fdad7d3e15553',name:'修改过名称',lite:true,sourceId:full.id }
  const other = { ...full,id:'6d029cd6d95dc884' }
  const { groups } = globalThis.AtlasDB
  assert.deepEqual(await groups([lite,full,other]),[[full,lite],[other]])
  const old = { ...lite,sourceId:undefined }
  assert.deepEqual(await groups([full,old]),[[full,old]])
  assert.equal((await groups([full,{ ...lite,sourceId:other.id }])).length,2)
  assert.deepEqual(await groups([lite]),[[lite]])
  assert.deepEqual(await groups([other,full]),[[other],[full]])
})

test('ZIP 校验进度按解压字节单调递增，损坏的末项不会报告完成',async()=>{
  const name = 'GeoTIFF/Elevation.tif'
  const files = [...fixture(false),[name,'x'.repeat(512*1024)]]
  const total = files.reduce((n,[,text])=>n+Buffer.byteLength(text),0)
  const calls = []
  const report = (key,at,count,checked,bytes)=>calls.push({key,checked,bytes})
  await inspect(zip(files),report)
  assert.equal(calls[0].checked,0)
  assert.equal(calls.at(-1).checked,total)
  assert.equal(calls.find(c=>c.key===name).checked,total-512*1024)
  assert.ok(calls.every((c,i)=>c.bytes===total && (!i || c.checked>=calls[i-1].checked)))
  calls.length=0
  await assert.rejects(inspect(zip(files,{corrupt:name}),report),/Elevation/)
  assert.ok(calls.length && calls.every(c=>c.checked<total))
})

test('导入前校验附加图层，损坏的地形、路况和清单要提示文件名', async () => {
  for (const name of ['GeoJSON/Road_Traffic.json','GeoTIFF/Elevation.tif','Economy/CityStatistics.json']) {
    await assert.rejects(inspect(zip([...fixture(false),[name,'payload']],{ corrupt:name })),e=>e.message.includes(name))
  }
  await assert.rejects(inspect(zip(fixture(true),{corrupt:'manifest.json'})),/manifest\.json/)
  const files = fixture(true)
  const sourceDatasetId = 'fedcba9876543210'
  files[0][1] = JSON.stringify({datasetId:id,archiveProfile:'lite-v1',sourceDatasetId})
  assert.equal((await inspect(zip(files))).meta.sourceId,sourceDatasetId)
})

test('离线文件支持原有 Blob 和受限环境的 ArrayBuffer，内容与压缩大小一致',async()=>{
  const file=zip(fixture(true))
  const original=await inspect(file), binary=await inspect(file,undefined,{binary:true})
  assert.equal(original.meta.bytes,binary.meta.bytes)
  for(const [i,[name,entry]] of original.payload.entries()){
    const [other,record]=binary.payload[i]
    assert.equal(name,other)
    assert(entry.blob instanceof Blob)
    assert(record.blob instanceof ArrayBuffer)
    assert.deepEqual(await new Response(decode(entry)).arrayBuffer(),await new Response(decode(record)).arrayBuffer())
  }
})

test('旧 ZIP、根目录和多层目录、Store / Deflate 与轻量包均可导入',async()=>{
  for(const options of [{stored:true,prefix:''},{prefix:'城市/快照/'},{descriptor:true}]) {
    for (const lite of [false,true]) {
      const { meta,payload } = await inspect(zip(fixture(lite),options))
      assert.equal(meta.id,id)
      assert.equal(meta.lite,lite)
      const entry = payload.find(([k])=>k==='GeoJSON/Network_Centerline.json')[1]
      assert.equal((await new Response(decode(entry)).json()).type,'FeatureCollection')
    }
  }
})
test('仅接受单个快照，拒绝普通包缺图层、CRC 错误、重复路径，与损坏的 ZIP',async()=>{
  await assert.rejects(inspect(zip(fixture(false).slice(0,-1))),/Network_Boundary/)
  await assert.rejects(inspect(zip(fixture(true).slice(0,-1))),/Route_Centerline/)
  await assert.rejects(inspect(zip(fixture(false),{corrupt:'water-mask.png'})),/校验/)
  await assert.rejects(inspect(zip(fixture(false).concat([['../a','a']]))),/路径/)
  await assert.rejects(inspect(zip(fixture(false).concat([['manifest.json','{}']]))),/重复/)
  await assert.rejects(inspect(zip(fixture(false).concat([['second/manifest.json','{}']]))),/一次/)
  await assert.rejects(inspect(new File(['bad'],'bad.zip')),/ZIP/)
})
test('只保存查看器数据，不把未使用的原始水深、其他网页等写入地图库',async()=>{
  const a=await inspect(zip(fixture(false)))
  const b=await inspect(zip([...fixture(false),['GeoTIFF/Depth.tif','water'],['index.html','hello']]))
  assert.equal(a.meta.bytes,b.meta.bytes)
  assert.deepEqual(a.payload.map(([k])=>k),b.payload.map(([k])=>k))
})
test('自适应地铁图可使用深色、转义图名并关闭图例与站名',()=>{
  const network={stations:[{name:'起点',lines:[0]},{name:'终点',lines:[0]}],
    lines:[{displayName:'蓝线',stations:[0,1],badge:'1',color:'#164baf'}],edges:[{a:0,b:1,line:0}]}
  const positions=[[0,0],[0,18]]
  const {svg}=renderSvg({network,positions,polylines:[positions],title:'<城>&',theme:'night'})
  assert.match(svg,/&lt;城&gt;&amp;/)
  assert.match(svg,/id="legend"/)
  assert.match(svg,/#102332/)
  const a=metroFrame(svg,2048,{aspect:'auto',theme:'night'})
  const b=metroFrame(svg,2048,{aspect:'auto',labels:false,legend:false,theme:'night'})
  assert.equal(Math.max(a.width,a.height),2048)
  assert.notEqual(a.width,a.height)
  assert.doesNotMatch(b.svg,/id="labels"|id="legend"|NaN|undefined/)
})
test('线路示意图按地理范围对齐水系和地形，直线、轻量和旧快照仍可用', () => {
  const positions = [[0,0],[10,0]]
  const network = { stations: [{name:'甲',lines:[0]},{name:'乙',lines:[0]}],
    lines:[{displayName:'蓝线',stations:[0,1],badge:'1',color:'#164baf'}],
    edges:[{a:0,b:1,line:0}], projection:{kx:100,ky:100} }
  const layout = { positions, baseRaw:[[-5,0],[5,0]], center:[300,200], metersPerUnit:10 }
  const field = { width:32, height:32, bounds:[2,1,4,3] }
  const water = { ...field, values:Float32Array.from({length:1024}, (_,i)=>Math.abs(i%32-15.5)<3?1:0) }
  const terrain = { ...field, values:Float32Array.from({length:1024}, (_,i)=> i%32-25) }
  const scene = data => buildMetroScene(network,layout,[positions],data)
  const exportSvg = scene => renderSvg({network,positions,polylines:[positions],theme:'night',scene}).svg
  const full = scene({water,terrain})
  assert.equal(full.water.length,1)
  assert.ok(full.water[0].every(([x,y]) => x>2 && x<8 && Number.isFinite(y)))
  const svg = exportSvg(full)
  assert.match(svg,/id="land"/)
  assert.match(svg,/id="terrain-0"/)
  assert.match(svg,/id="water"/)
  assert.ok(svg.indexOf('id="water"')<svg.indexOf('id="lines"'))
  assert.doesNotMatch(svg,/NaN|Infinity|undefined/)
  const lite = exportSvg(scene({water}))
  assert.match(lite,/id="water"/)
  assert.doesNotMatch(lite,/id="terrain-/)
  assert.doesNotMatch(exportSvg(scene(null)),/id="water"|id="terrain-|id="land"/)
  assert.equal(exportSvg(scene({})),exportSvg(undefined))
})
test('模组、桌面与安卓共用地图导出、统计和工具代码', async()=>{
  for (const file of ['metro-core','metro-worker','export-ui','export-renderer','export-model','print-picker','print-layout','atlas-charts','atlas-series','atlas-plots','atlas-dashboard','atlas-choropleth','atlas-metrics','atlas-snapshot','atlas-tools']) {
    const load=async s=>(await readFile(new URL(s,import.meta.url),'utf8')).replaceAll('\r\n','\n')
    const [pc,android,mod]=await Promise.all([load('../app/export/'+file+'.mjs'),
      load('../../skylens-mobile-android-source/app/src/main/assets/web/export/'+file+'.mjs'),
      load('../../skylens-atlas-mod/web/export/'+file+'.js')])
    assert.ok(pc===android,file+' android')
    assert.ok(mod===pc.replaceAll(".mjs'",".js'"),file+' mod')
  }
})
