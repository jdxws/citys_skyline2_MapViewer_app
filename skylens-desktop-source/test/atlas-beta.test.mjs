import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import {readFile} from 'node:fs/promises'
import {runInNewContext} from 'node:vm'
import {useAtlasProfile} from '../src/core/profile.js'
import {snapshotDetails} from '../web-export/atlas-snapshot.mjs'

const load = (file,encoding='utf8') => readFile(new URL(file,import.meta.url),encoding)

test('品牌升级沿用原地图库和会话，保留单独指定的路径', () => {
  const root = path.resolve('fixture'), current = path.join(root,'SKYLENS Atlas Desktop')
  const legacy = path.join(root,'SKYLENS Desktop'), custom = path.join(root,'custom')
  for (const [user,session,wantUser,wantSession] of [
    [current,current,legacy,legacy], [current,custom,legacy,custom],
    [custom,custom,custom,custom], [legacy,legacy,legacy,legacy]
  ]) {
    const paths = {appData:root,userData:user,sessionData:session}
    const app = {getPath:key=>paths[key],setPath:(key,v)=>{paths[key]=v},
      setAppUserModelId:id=>assert.equal(id,'io.github.skylens.desktop')}
    useAtlasProfile(app)
    useAtlasProfile(app)
    assert.equal(paths.userData,wantUser)
    assert.equal(paths.sessionData,wantSession)
  }
})

test('清单不把轨道和人行道当成道路，旧快照保留未知值', () => {
  const old = snapshotDetails({preparedAt:'invalid',files:{
    'Network_Centerline.json':{features:123}, 'Building_Boundary.json':{features:0}
  }})
  assert.equal(old.time,null)
  assert.equal(old.roads,null)
  assert.equal(old.buildings,0)
  assert.equal(old.routes,null)
  assert(!Object.values(old.layers).some(Boolean))
  const info = snapshotDetails({archiveProfile:'lite-v1',sourceDatasetId:'0000000000000001',
    files:{'Network_Centerline.json':{objects:{Road:4831,'Pathway, Road':1862,Track:782,Pathway:2257}}},
    supplemental:{roadTurns:{file:'GeoJSON/Road_Turns.json'}},rasters:{water:{}}})
  assert.equal(info.roads,6693)
  assert.equal(info.lite,true)
  assert.equal(info.source,'0000000000000001')
  assert.equal(info.layers.terrain,false)
  assert.equal(info.layers.turns,true)
  assert.equal(info.layers.water,true)
})

test('客户端版本、应用标识和离线图标保持一致',async()=>{
  const [pkg,gradle,cs,xml,web,icon,ico,...pages] = await Promise.all([
    load('../package.json'),load('../../skylens-mobile-android-source/app/build.gradle'),
    load('../../skylens-atlas-mod/SkylensAtlas.csproj'),load('../../skylens-atlas-mod/Properties/PublishConfiguration.xml'),
    load('../../skylens-web/src/app.webmanifest'),load('../assets/icon.png',null),load('../assets/icon.ico',null),
    ...['../app/','../../skylens-mobile-android-source/app/src/main/assets/web/','../../skylens-atlas-mod/web/'].map(async base=>{
      const [html,image] = await Promise.all([load(base+'index.html'),load(base+'export/atlas-icon.png',null)])
      return {html,image}
    })
  ])
  const app=JSON.parse(pkg)
  assert.equal(app.productName,'SKYLENS Atlas Desktop')
  assert.equal(app.build.appId,'io.github.skylens.desktop')
  assert.equal(JSON.parse(web).name,'SKYLENS Atlas Web')
  assert(gradle.includes('applicationId "io.github.skylens.mobile"'))
  assert(gradle.includes('SKYLENS Atlas Mobile'))
  assert(gradle.includes('versionName "'+app.version+'"'))
  assert(cs.includes('<Version>'+app.version+'</Version>'))
  assert(xml.includes('<ModVersion Value="'+app.version+'"'))
  const slots=ico.readUInt16LE(4)
  assert.deepEqual(Array.from({length:slots},(_,i)=>ico[6+16*i]||256),[16,24,32,48,64,128,256])
  assert(ico.subarray(ico.readUInt32LE(6+16*(slots-1)+12)).equals(icon))
  for (const {html,image} of pages) {
    assert.equal(html.split('name="atlas-version"').length,2)
    assert(html.includes('name="atlas-version" content="'+app.version+'"'))
    assert(image.equals(icon))
  }
})

test('离线缓存写入后仍为空时，使用独立的资源存储并能断网命中', async()=>{
  const sw=await load('../../skylens-web/src/sw.js')
  const events={}, store=new Map(), scope='https://example.org/atlas/'
  const ctx={
    self:{registration:{scope},clients:{matchAll:async()=>[]},addEventListener:(k,fn)=>{events[k]=fn}},
    __SHELL__:['index.html','assets/app.js'],importScripts(){},
    Request,Response,URL,setTimeout,clearTimeout,AbortController,
    caches:{open:async()=>({put:async()=>{},match:async()=>undefined})},
    fetch:async req=>new Response('offline '+req.url,{headers:{'Content-Type':'text/javascript'}})
  }
  runInNewContext(sw,ctx)
  // Exercise the worker against the same silent cache miss seen in WebKit.
  ctx.backend=(_mode,action)=>{
    const result=action({
      put:(value,key)=>store.set(JSON.stringify(key),value),
      get:key=>({result:store.get(JSON.stringify(key))})
    })
    return Promise.resolve(result?.result)
  }
  runInNewContext('resourceStore=backend',ctx)
  let work
  events.install({waitUntil:promise=>{work=promise}})
  await work
  assert.equal(store.size,2)
  ctx.fetch=()=>{throw Error('offline')}
  for(const [name,expected] of [['','index.html'],['assets/app.js?b=123','assets/app.js']]){
    events.fetch({request:new Request(scope+name),respondWith:promise=>{work=promise}})
    const res=await work
    assert.equal(await res.text(),'offline '+scope+expected)
    assert.equal(res.headers.get('Content-Type'),'text/javascript')
  }
})
