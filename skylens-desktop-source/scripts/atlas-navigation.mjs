// Helpers are embedded in the offline routing worker by install-map-export.
export function atlasTurn(a,b) {
  if (!a || a.featureId==null || b.featureId==null || a.featureId===b.featureId ||
      a.distance<.1 || b.distance<.1) return 0
  const p=a.coordinates.at(-2), q=a.coordinates.at(-1), r=b.coordinates[1]
  const scale=Math.cos(q[1]*Math.PI/180)
  const x=(q[0]-p[0])*scale, y=q[1]-p[1], u=(r[0]-q[0])*scale, v=r[1]-q[1]
  return x*u+y*v < Math.cos(40*Math.PI/180)*Math.hypot(x,y)*Math.hypot(u,v)?1:0
}

// A junction reached from two directions has different downstream turn costs.
// Search incoming edges of the already restriction-aware graph, never bypass it.
export function atlasFewTurns(graph,start,end,estimate) {
  const queue=new TransitCostHeap(), costs=new Map()
  queue.push({node:start,cost:0})
  while (queue.length) {
    const cur=queue.pop()
    if(cur.edge && cur.cost!==costs.get(cur.edge))continue
    if(cur.node===end){
      const path=[]
      for(let it=cur;it.edge;it=it.prev)path.push(it.edge)
      return path.reverse()
    }
    for(const edge of graph[cur.node]){
      const cost=cur.cost+estimate(edge)+atlasTurn(cur.edge,edge)*35
      if(cost>=(costs.get(edge)??Infinity))continue
      costs.set(edge,cost)
      queue.push({cost,node:edge.to,edge,prev:cur})
    }
  }
  return null
}

// Prefer IDs from game waypoints over nearby stops with identical names. Keep
// multiple visits to a single platform. Geometry only locates the stop on the line.
export function atlasStops(order,byId,mode,index,length,cyclic) {
  if(!Array.isArray(order)||order.length<2||order.length>4096||!(length>0))return
  let prev=-1,wraps=0
  const visits=[]
  for(const id of order){
    const stop=byId.get(id)
    if(!stop||stop.mode!==mode)return
    const candidates=index.nearby(stop.point,100)
    if(!candidates.length)return
    const close=candidates.filter(p=>p.distance<=candidates[0].distance+4)
    const ahead=close.filter(p=>p.progress>prev+.1)
    let position=ahead[0]
    if(!position){
      if(visits.at(-1)?.stop.id===stop.id)continue
      if(!cyclic||++wraps>1)return
      position=close[0]
    }
    visits.push({stop,position})
    prev=position.progress
  }
  if(visits.length<2)return
  if(cyclic && visits[0].stop.id===visits.at(-1).stop.id)visits.pop()
  if(visits.length<2||new Set(visits.map(v=>v.stop.id)).size<2)return
  return visits
}

export function atlasRides(router,route,speed,dwellSeconds) {
  const ids=route.occurrences
  const visits=router.data.occurrences
  for(let k=1;k<ids.length+(route.cyclic?1:0);k++){
    const from=visits[ids[k-1]],to=visits[ids[k%ids.length]]
    const a=from.position,b=to.position
    const wrap=route.ordered && b.progress<a.progress
    const coordinates=wrap
      ? [a.point,...route.line.slice(a.segmentIndex+1),...route.line.slice(0,b.segmentIndex+1),b.point]
      : dt(router.data,from,to)
    let distance=b.progress-a.progress
    if(wrap)distance=coordinates.reduce((s,p,i)=>i?s+j(coordinates[i-1],p):0,0)
    if(distance<.1)continue
    const seconds=distance/speed+dwellSeconds
    router.rides[from.id].push({to:to.id,distance,seconds,dwellSeconds,coordinates})
    if(!route.ordered)router.rides[to.id].push({to:from.id,distance,seconds,dwellSeconds,coordinates:coordinates.slice().reverse()})
  }
}

export function patchNavigation(source) {
  const begin='/*atlas-routes*/',end='/*atlas-routes-end*/'
  const helpers=[begin,atlasTurn,atlasFewTurns,atlasStops,atlasRides,end].join('\n')
  if(source.includes(begin))return source.slice(0,source.indexOf(begin))+helpers+source.slice(source.indexOf(end)+end.length)
  function sub(a,b){
    if(source.split(a).length!==2)throw Error('Routing hook mismatch: '+a.slice(0,60))
    source=source.replace(a,()=>b)
  }
  sub('class et{',helpers+'\nclass et{')
  sub('    this.mode=mode;',`    this.mode=mode;
    this.highways=new Set;
    if(mode==="vehicle")network.features.forEach((f,id)=>{if(String(f.properties?.Category||"").split(",").some(x=>x.trim()==="Highway"))this.highways.add(id)});`)
  sub('this.trafficVolumeDelay(edge)*1.5},',`this.trafficVolumeDelay(edge)*1.5},
      {strategy:"highway",cost:edge=>this.edgeEstimate(edge)*(this.highways.has(edge.featureId)?.75:1)},
      {strategy:"few-turns",cost:edge=>this.edgeEstimate(edge)},`)
  sub('const path=tt(searchAdjacency,source,sink,strategy.cost);',`const path=strategy.strategy==="few-turns"?atlasFewTurns(searchAdjacency,source,sink,strategy.cost):tt(searchAdjacency,source,sink,strategy.cost);`)
  sub('strategy:strategy.strategy,',`strategy:strategy.strategy,
        turns:path.reduce((n,e,i)=>n+atlasTurn(path[i-1],e),0),
        highwayMeters:path.reduce((n,e)=>n+(this.highways.has(e.featureId)?e.distance:0),0),
        flows:path.flatMap(e=>Array(e.coordinates.length-1).fill(e.kind==="access"?-1:e.flow??null)),`)
  sub('e.forEach((o,s)=>{o.id=s});const n=[],r=[],a=e.map',`const atlasIds=new Map;e.forEach((o,s)=>{o.id=s;const id=h.features[o.sourceId]?.properties?.StopId;if(Number.isSafeInteger(id)&&id>=0)atlasIds.set(id,atlasIds.has(id)?null:o)});const n=[],r=[],a=e.map`)
  sub('<=25,y=[];for(const S of e)',`<=25,y=[],ordered=atlasStops(s.properties.StopOrder,atlasIds,i,d,w,s.properties.Cyclic===true);if(!ordered)for(const S of e)`)
  sub('y.length<2){c.tooFewStops++','!ordered&&y.length<2){c.tooFewStops++')
  sub('const p=y.flatMap(({stop:S,positions:b})','const p=ordered||y.flatMap(({stop:S,positions:b})')
  sub('I={id:u,sourceId:o,mode:i,color:m,line:l,','I={id:u,sourceId:o,mode:i,color:m,line:l,ordered:!!ordered,cyclic:!!ordered&&s.properties.Cyclic===true,')
  const p=source.indexOf('      for(let index=1;index<route.occurrences.length;index++){')
  if(p<0)throw Error('Missing transit edges')
  sub(source.slice(p,source.indexOf('\n    }\n  }\n  accessScore',p)),'      atlasRides(this,route,speed,dwellSeconds);')
  sub('routeName:route.name,mode:route.mode,color:route.color,fromStop:',`routeName:route.name,mode:route.mode,color:route.color,
          ordered:route.ordered,cyclic:route.cyclic,stops:1,nextStop:this.data.stops[toOcc.stopId].name,
          fromStopId:fromOcc.stopId,toStopId:toOcc.stopId,fromStop:`)
  sub('n.toStop=e.toStop,n.coordinates.push','n.toStop=e.toStop,n.toStopId=e.toStopId,n.stops+=e.stops,n.coordinates.push')
  sub('stopBySource.get(sourceId)?.id','stopBySource.get(sourceId)?.mode==="subway"?stopBySource.get(sourceId).id:undefined')
  sub('if(!Array.isArray(entrance.coordinates)||entrance.coordinates.length<2||!platformStopIds.length)continue;',`if(!Array.isArray(entrance.coordinates)||entrance.coordinates.length<2||!entrance.coordinates.slice(0,2).every(Number.isFinite)||!platformStopIds.some(id=>j(this.data.stops[id].point,entrance.coordinates)<1200))continue;`)
  sub('curSec,curWalk,curXfer,k,4,null','curSec+60,curWalk,curXfer,k,4,60')
  sub('curSec,curWalk,nextXfer,k,5,null','curSec+60,curWalk,nextXfer,k,5,60')
  sub('meters=j(stop.point,toStop.point),secs=meters/walkSpeed;', 'meters=j(stop.point,toStop.point),secs=60+meters/walkSpeed;')
  sub('}else if(step.kind===6){','}else if(step.kind===5||step.kind===4){flushWalk();legs.push(W(step.data,this.data.stops[this.data.occurrences[step.key>>1].stopId].point))}else if(step.kind===6){')
  sub('if(step.data.distance>.1)legs.push($(step.data));','legs.push({...$(step.data),seconds:Math.max(0,step.data.seconds-60)});legs.push(W(60,step.data.coordinates.at(-1)));')
  sub('assumptions:["stops inferred from route geometry","bidirectional service",','assumptions:[merged.some(leg=>leg.kind==="ride"&&!leg.ordered)?"inferred bidirectional service":"exported stop order",')
  return source
}
