// Draw in the existing directions layers. Stable geometry keys prevent identical
// alternatives from being rendered multiple times under different names.
const fingerprints=new WeakMap()
function geometryKey(route){
  if(!fingerprints.has(route))fingerprints.set(route,JSON.stringify(route.coordinates))
  return fingerprints.get(route)
}
export function routeFeatures(selected,routes,journey,journeys){
  const features=[]
  const add=(coords,color,alternative=false)=>{
    if(!(coords?.length>=2))return
    const previous=features.at(-1)
    const last=previous?.geometry.coordinates.at(-1)
    if(previous?.properties.color===color && previous.properties.alternative===alternative &&
        last[0]===coords[0][0] && last[1]===coords[0][1]){
      for(let i=1;i<coords.length;i++)previous.geometry.coordinates.push(coords[i])
    }else features.push({type:'Feature',geometry:{type:'LineString',coordinates:coords.slice()},properties:{color,alternative}})
  }
  const seen=new Set()
  const key=geometryKey
  if(selected){
    seen.add(key(selected))
    for(const r of routes??[]){
      const signature=key(r)
      if(seen.has(signature))continue
      seen.add(signature)
      for(const seg of r.coordinates)add(seg,'#687fa8',true)
    }
    selected.coordinates.forEach((seg,i)=>{
      const flow=selected.flows?.[i]
      add(seg,flow===-1?'#576c80':!Number.isFinite(flow)?'#4069da':flow<.35?'#da3441':flow<.6?'#ef7825':flow<.85?'#dea315':'#0b9466')
    })
  }else if(journey){
    const rides=j=>j.legs.filter(l=>l.kind==='ride')
    for(const leg of rides(journey))seen.add(key(leg))
    for(const other of journeys??[])for(const leg of rides(other)){
      const signature=key(leg)
      if(!seen.has(signature)){seen.add(signature);add(leg.coordinates,'#687fa8',true)}
    }
  }
  return {type:'FeatureCollection',features}
}

const trans=(zh,en,ko)=>({zh,ko})[document.documentElement.lang.split('-')[0]]||en
export function vehicleInfo(route,choices){
  const mins=Math.round(route.trafficDelay/60)
  const n=new Set(choices.map(geometryKey)).size
  const km=(route.highwayMeters/1000).toFixed(1)
  const coverage=route.flows?.some(f=>Number.isFinite(f)&&f>=0)
  return trans(
    n+' 条不同路径 · '+route.turns+' 次转弯 · 高速 '+km+' km · 拥堵约 +'+mins+' 分钟',
    n+' distinct paths · '+route.turns+' turns · '+km+' km highway · ~'+mins+' min delay',
    n+'개 경로 · 회전 '+route.turns+'회 · 고속도로 '+km+' km · 지연 '+mins+'분')+
    '\n'+(coverage?trans('绿 → 黄 → 橙 → 红，越红越堵。蓝色为缺少路况，灰蓝为备选。','Green to red shows increasing congestion. Blue: no data. Slate: alternatives.','녹색에서 빨간색으로 정체 증가. 파랑은 정보 없음, 회청색은 대안.'):
      trans('无实测路况，延误按交通量估算。灰蓝为备选。','No speed data. Delays use estimated volume.','교통량에 따른 추정치입니다.'))
}
export function legText(leg){
  if(leg.kind==='station')return [...new Set([leg.stationName,leg.entranceName].filter(Boolean))].join(' · ')||trans('站内步行','Station walk','역내 도보')
  if(leg.kind==='wait')return trans('换乘预留','Transfer allowance','환승 여유 시간')
  if(leg.kind==='ride'){
    const n=leg.stops||1
    return trans(n+' 站 · 下一站 ',n+' stops · next ',n+' 정거장 · 다음 ')+(leg.nextStop||leg.toStop)+(leg.cyclic?trans(' · 环线',' · loop',' · 순환'):'')
  }
  return trans('步行 ','Walk ','도보 ')+Math.round(leg.distance)+' m'
}
export function directionNote(journey){
  const rides=journey.legs.filter(l=>l.kind==='ride')
  const accurate=rides.length&&rides.every(l=>l.ordered)
  return (accurate?trans('乘车方向按游戏站序计算。','Direction follows exported stop order.','게임 정류장 순서 사용.'):
    trans('部分线路缺少站序，按几何位置推算并假设双向通行。','Some directions are inferred as bidirectional.','일부 구간은 양방향으로 추정합니다.'))+
    trans(' 换乘预留 1 分钟，未计实际候车时间。',' Includes a one-minute transfer allowance, not live waits.',' 환승 여유 1분, 실제 대기 시간 제외.')
}
if(typeof window!=='undefined')window.atlasDirections={routeFeatures,vehicleInfo,legText,directionNote,
  label:key=>key==='highway'?trans('高速优先','Prefer highways','고속도로 우선'):trans('减少转弯','Fewer turns','회전 최소')}
