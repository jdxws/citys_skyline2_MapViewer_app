import { t,el,button,group } from './atlas-tools.mjs'
import { validPoint,validCamera,cleanPlaces,meters,lengthOf,centerOf,sampleElevationProfile,renderElevationProfileSvg } from './atlas-geo.mjs'

const base=[
  ['buildings','建筑','Buildings','건물'],['water','水域','Water','수역'],['roads','道路','Roads','도로'],
  ['tracks','轨道','Rail','철도'],['pathways','步道','Paths','보행로'],['waterways','水路','Waterways','수로'],['districts','行政区','Districts','행정구역']
]
const modes=[
  ['bus','公交','Bus','버스'],['subway','地铁','Subway','지하철'],['train','火车','Train','기차'],['tram','有轨电车','Tram','트램'],
  ['ship','船舶','Ship','선박'],['ferry','渡轮','Ferry','페리'],['air','航空','Air','항공']
]
export function installStyles({map,register,prefs,save}) {
  const initial=new Map()
  function paint(id,key,value){
    if(!map.getLayer(id))return
    const k=id+':'+key
    if(!initial.has(k))initial.set(k,map.getPaintProperty(id,key)??null)
    map.setPaintProperty(id,key,value??initial.get(k))
  }
  function draw(){
    const theme=prefs.theme==='dark'||prefs.theme==='simple'?prefs.theme:'standard'
    const dark=theme==='dark', simple=theme==='simple'
    const shift=(night,plain)=>dark?night:simple?plain:null
    document.documentElement.dataset.atlasTheme=theme
    const metaTheme=document.querySelector('meta[name="theme-color"]')
    if(metaTheme)metaTheme.content=dark?'#15252b':simple?'#f4f4ef':'#e9ece8'
    paint('background','background-color',shift('#15252b','#f4f4ef'))
    paint('water-raster','raster-brightness-max',shift(.36,.95))
    paint('water-raster','raster-brightness-min',shift(.03,0))
    paint('water-raster','raster-saturation',shift(-.24,-.26))
    paint('water-raster','raster-contrast',shift(.22,-.04))
    paint('park-fill','fill-color',shift('#1f3e37','#dce8dd'))
    paint('commercial-fill','fill-color',shift('#393534','#ece9e3'))
    paint('building-fill','fill-color',shift('#354951','#dfe0dc'))
    paint('building-outline','line-color',shift('#22363e','#cdd2cd'))
    paint('building-fill','fill-opacity',simple ? .56 : null)
    paint('network-boundary-fill','fill-color',shift(
      ['match',['get','Object'],'Track','#465b63','Pathway','#364a52',
        ['case',['in','Highway',['to-string',['get','Category']]],'#c9974d',['in','Large',['to-string',['get','Category']]],'#677e86','#4c626a']],
      ['match',['get','Object'],'Track','#d3d8d4','Pathway','#e4e5e0','#ffffff']
    ))
    for(const id of map.getLayersOrder()){
      if(/^road-(tunnel-|elevated[23]?-)?(line|casing|shadow)$/.test(id)){
        const line=id.endsWith('line')
        const color=['case',['in','Highway',['to-string',['get','Category']]],'#d4a257',['>=',['to-number',['get','Width'],0],24],'#8ba3a8','#60767e']
        paint(id,'line-color',line?shift(color,'#ffffff'):shift('#1c3038','#c6cdca'))
      }
      if(/^(track|train)-(line|casing|ties)$/.test(id)){
        paint(id,'line-color',id.endsWith('casing')?shift('#1b2e36','#d7dcd9'):shift('#5e737c','#b6bfbb'))
      }
      if(/^path-(line|casing)$/.test(id)){
        paint(id,'line-color',id.endsWith('casing')?shift('#1a2c33','#dfe3e0'):shift('#4b6068','#ccd2ce'))
      }
      if(['road-name-label','place-building-label','place-subway-label'].includes(id)){
        paint(id,'text-color',dark?'#d8ede9':null)
        paint(id,'text-halo-color',dark?'#14242b':null)
        if(id!=='place-subway-label'){
          paint(id,'text-opacity',simple?0:null)
          if(id==='place-building-label')paint(id,'icon-opacity',simple?0:null)
        }
      }
    }
    window.dispatchEvent(new CustomEvent('atlas:theme',{detail:{theme}}))
  }
  // Keep building labels, extrusions and high-detail roads in sync with
  // base layers when sources arrive after the user toggled a layer.
  const syncBase=()=>{
    const visibility=window.atlasScene?.visibility
    if(!visibility)return
    const sync=(id,on)=>{
      const layer=map.getLayer(id)
      if(!layer)return
      if((map.getLayoutProperty(id,'visibility')!=='none')!==on)
        map.setLayoutProperty(id,'visibility',on?'visible':'none')
    }
    for(const id of ['place-building-label','place-building-hover','place-building-pressed','skylens-3d-buildings'])sync(id,visibility.buildings)
    const hd=document.getElementById('skylens-high-detail-button')
    if(hd?.getAttribute('aria-pressed')==='true'&&map.getLayer('network-boundary-fill')){
      sync('network-boundary-fill',visibility.roads)
      for(const id of map.getLayersOrder())if(/^road-(elevated[23]?-)?(line|casing|shadow)$/.test(id))sync(id,false)
    }
  }
  map.on('idle',syncBase)
  const waiting=new Set(['water-raster','place-subway-label','network-boundary-fill','track-line','path-line'])
  map.on('styledata',()=>{
    for(const id of waiting)if(map.getLayer(id)){waiting.delete(id);if(prefs.theme!=='standard')queueMicrotask(draw)}
  })
  draw()
  register('layers',()=>t('图层','Layers','레이어'),box=>{
    group(box,t('底图样式','Basemap','기본 지도'),[['standard',t('标准','Standard','표준')],['simple',t('简洁','Simple','간결')],['dark',t('深色','Dark','어둡게')]],prefs.theme,key=>{
      prefs.theme=key;draw();save()
    })
    const scene=window.atlasScene
    const buttons=new Map()
    const update=()=>{for(const [key,b] of buttons)b.setAttribute('aria-pressed',String(scene.visibility[key]))}
    for(const [name,rows] of [[t('基础图层','Base layers','기본 레이어'),base],[t('公共交通','Public transport','대중교통'),modes]]){
      const grid=el('div','at-layers')
      for(const [key,...labels] of rows){
        const item=button(t(...labels),()=>{
          scene.toggle(key)
          update()
        })
        item.dataset.layer=key
        grid.append(item)
        buttons.set(key,item)
      }
      box.append(el('h3',null,name),grid)
    }
    update()
    const actions=el('div','at-grid')
    actions.append(button(t('恢复默认图层','Reset layers','레이어 초기화'),()=>{
      for(const key of buttons.keys())if(!!scene.visibility[key]!==['water','buildings','roads','tracks'].includes(key))scene.toggle(key)
      update()
    }))
    box.append(actions)
    map.on('idle',update)
    return ()=>map.off('idle',update)
  })
}

export function installPlaces({map,context,register,show,hide,status}) {
  const storageKey='skylens:places:'+context.snapshotId
  let data,marks,camera
  try{data=window.skylensFiles?.preferences?.places??JSON.parse(localStorage.getItem(storageKey))}catch{}
  marks=cleanPlaces(data?.marks)
  const persist=async()=>{
    let ok=false
    try{
      const value={marks,camera}
      if(window.skylensFiles?.savePreferences)ok=await window.skylensFiles.savePreferences('places',value)
      else{localStorage.setItem(storageKey,JSON.stringify(value));ok=true}
    }catch{}
    if(!ok)status(t('存储空间不足或不可用，修改仅在本次有效','Changes could not be saved','저장할 수 없습니다'))
  }
  // The web library already persists/restores its own camera.
  if(!window.AtlasDB){
    if(validCamera(data?.camera))map.jumpTo(data.camera)
    const remember=()=>{
      camera={center:map.getCenter().toArray(),zoom:map.getZoom(),bearing:map.getBearing()}
      persist()
    }
    map.on('moveend',remember)
  }
  let mode=null, points=[], draft=null
  const tool=el('div','at-panel at-floating')
  tool.hidden=true
  document.body.append(tool)
  const source='atlas-annotations'
  function refresh(){
    const features=[]
    const add=(type,coordinates,properties={})=>features.push({type:'Feature',geometry:{type,coordinates},properties})
    marks.forEach((m,i)=>add('Point',m.point,{i,star:m.star}))
    if(points.length>1)add('LineString',points)
    for(const p of points)add('Point',p,{measure:true})
    const data={type:'FeatureCollection',features}
    if(!map.getSource(source)){
      if(!features.length)return
      map.addSource(source,{type:'geojson',data})
      map.addLayer({id:'at-ruler',source,type:'line',filter:['==',['geometry-type'],'LineString'],
        paint:{'line-color':'#087d72','line-width':4,'line-dasharray':[2,1]}})
      map.addLayer({id:'at-pins',source,type:'circle',filter:['==',['geometry-type'],'Point'],
        paint:{'circle-radius':['case',['has','measure'],5,8],'circle-color':['case',['has','measure'],'#087d72',['==',['get','star'],true],'#e27518','#6353c0'],'circle-stroke-color':'white','circle-stroke-width':2}})
    }else map.getSource(source).setData(data)
  }
  refresh()
  function stop(){
    points=[];mode=null;tool.hidden=true;window.atlasPicking=false
    map.getCanvas().style.cursor=''
    refresh()
  }
  function picking(kind){
    hide()
    document.querySelector('.sidebar-toggle:not(.is-collapsed)')?.click()
    mode=kind;window.atlasPicking=true
    map.getCanvas().style.cursor='crosshair'
    tool.hidden=false
    const measuring=mode==='measure'
    const label=measuring?(points.length>=2?t('累计 ','Total ','합계 ')+meters(lengthOf(points)):t('点击地图，依次选取测距点','Tap points to measure','측정할 지점을 선택하세요')):t('点击地图添加标记','Tap a location','위치를 선택하세요')
    tool.replaceChildren(el('strong',null,label))
    if(measuring&&points.length>=2){
      const terrainApi=window.skylensTerrain
      if(terrainApi?.isLoaded?.()){
        const profile=sampleElevationProfile(points,terrainApi.sample)
        if(profile){
          const wrap=el('div','at-elev-box')
          wrap.innerHTML=renderElevationProfileSvg(profile,{dark:document.documentElement.dataset.atlasTheme==='dark'})
          const summary=el('div','at-elev-stats')
          summary.textContent=[
            `${Math.round(profile.minElev)}–${Math.round(profile.maxElev)} m`,
            `↑${Math.round(profile.ascent)}m / ↓${Math.round(profile.descent)}m`,
            t('最大坡度 ','Max grade ','최대 경사 ')+(profile.maxGradePct == null ? '—' : profile.maxGradePct.toFixed(1)+'%'),
          ].join(' · ')
          wrap.append(summary)
          tool.append(wrap)
        }
      }else if(terrainApi?.hasTerrain){
        const loadBtn=button(t('加载海拔剖面','Elevation profile','고도 단면 불러오기'),async()=>{
          loadBtn.disabled=true
          loadBtn.textContent=t('正在读取地形…','Loading terrain…','지형 불러오는 중…')
          try{await terrainApi.load();if(mode==='measure')picking('measure')}
          catch{loadBtn.textContent=t('地形读取失败','Terrain unavailable','지형 오류')}
        },'at-elev-btn')
        tool.append(loadBtn)
      }
    }
    const actions=el('div','at-grid')
    if(measuring){
      const undo=button(t('撤回','Undo','취소'),()=>{points.pop();refresh();picking('measure')})
      undo.disabled=!points.length
      actions.append(undo,button(t('清空','Clear','지우기'),()=>{points=[];refresh();picking('measure')}))
    }
    actions.append(button(t('结束','Done','완료'),stop,'at-primary'));tool.append(actions)
  }
  function edit(mark){
    stop()
    draft=mark
    show('places')
  }
  function pinAt(p){
    if(!map.getLayer('at-pins'))return
    const hit=map.queryRenderedFeatures(p,{layers:['at-pins']})[0]
    return marks[hit?.properties?.i]
  }
  window.atlasPinAt=pinAt
  map.on('click',e=>{
    const p=e.lngLat.toArray()
    if(mode==='measure'){
      if(points.length<500)points.push(p)
      refresh();picking('measure')
    }else if(mode==='mark')edit({point:p,name:'',note:'',star:false})
    else{
      const pin=pinAt(e.point)
      if(pin)edit(pin)
    }
  })
  document.addEventListener('keydown',e=>{if(mode&&e.key==='Escape')stop()})
  document.querySelector('.at-trigger').addEventListener('click',()=>{if(mode)stop()})
  register('places',()=>t('地点','Places','장소'),box=>{
    const item=draft
    draft=null
    if(item){
      const name=el('input'),note=el('textarea'),fav=el('input'),label=el('label','at-fav')
      name.maxLength=48;name.value=item.name
      name.placeholder=t('地点名称','Name','이름')
      note.maxLength=220;note.rows=3;note.value=item.note
      note.placeholder=t('备注（可选）','Optional note','메모')
      for(const f of [name,note])f.setAttribute('aria-label',f.placeholder)
      fav.type='checkbox';fav.checked=item.star
      label.append(fav,t('加入收藏','Favorite','즐겨찾기'))
      const actions=el('div','at-grid')
      actions.append(button(t('返回','Back','뒤로'),()=>show('places')))
      const i=marks.indexOf(item)
      if(i>=0)actions.append(button(t('删除','Delete','삭제'),()=>{
        if(!confirm(t('删除这个地点及其备注？','Delete this place and its note?','이 장소와 메모를 삭제할까요?')))return
        marks.splice(i,1);refresh();persist();show('places')
      }))
      actions.append(button(t('保存','Save','저장'),()=>{
        if(!name.value.trim()){name.focus();return}
        if(i<0&&marks.length>=500){status(t('最多保存 500 个地点','Limit of 500 places','최대 500개'));return}
        marks[i<0?marks.length:i]={point:item.point,name:name.value.trim(),note:note.value.trim(),star:fav.checked}
        refresh();persist();show('places')
      },'at-primary'))
      box.append(el('h3',null,item.point.map(v=>v.toFixed(5)).join(', ')),name,note,label,actions)
      return
    }
    const actions=el('div','at-grid')
    const create=button(t('＋ 地图标记','Drop pin','위치 표시'),()=>picking('mark'),'at-primary')
    create.dataset.action='pin'
    const ruler=button(t('地图测距','Measure','거리 측정'),()=>picking('measure'))
    ruler.dataset.action='ruler'
    actions.append(create,ruler)
    box.append(actions,el('p','at-note',t('点击标记可编辑。收藏和备注只保存在本机当前快照下。','Tap a pin to edit. Saved locally for this snapshot.','표시를 눌러 편집합니다. 현재 스냅샷에만 저장됩니다.')))
    for(const star of [true,false]){
      const list=marks.filter(m=>m.star===star)
      if(!list.length)continue
      box.append(el('h3',null,(star?t('★ 收藏','★ Favorites','★ 즐겨찾기'):t('标记','Pins','표시'))+' · '+list.length))
      for(const mark of list){
        const row=el('div','at-place')
        const fly=button(mark.name,()=>{hide();map.flyTo({center:mark.point,zoom:Math.max(16,map.getZoom())})})
        fly.append(el('small',null,mark.note||mark.point.map(x=>x.toFixed(5)).join(', ')))
        row.append(fly,button(t('编辑','Edit','편집'),()=>edit(mark)))
        box.append(row)
      }
    }
  })
  window.addEventListener('atlas:selection',({detail})=>{
    requestAnimationFrame(()=>{
      document.querySelector('.at-object')?.remove()
      if(!['road','building'].includes(detail?.kind))return
      const view=document.querySelector('#map-sidebar .detail')
      const entry=window.atlasScene.entries().find(e=>e.selection.id===detail.id)
      const point=centerOf(entry?.geometry)
      if(!view||!validPoint(point))return
      const p=detail.properties
      const text=detail.kind==='road'?[p.Asset,p.Width>0?p.Width+' m':null,p.Limit>0?p.Limit+' km/h':null]:
        [p.Address_District,p.Address_Street,p.Address_Number||null,p.Household>0?p.Household+t(' 户',' households',' 세대'):null]
      const card=el('div','at-object')
      card.append(el('span',null,text.filter(Boolean).join(' · ')),button(t('☆ 收藏','☆ Save','☆ 저장'),()=>edit({point,name:p.Name||p.Asset||'',note:'',star:true})))
      ;(view.querySelector('h2,h3')??view.lastElementChild)?.after(card)
    })
  })
}
