import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { patchNavigation } from './atlas-navigation.mjs'
import { applyRoadTraffic, indexRoadTurns, roadTurnAdjacency } from './road-turn-routing.mjs'

const marker = '/*skylens-road-turn-routing*/'
const endMarker = '/*skylens-road-turn-routing-end*/'
const trafficMarker = '/*skylens-road-traffic-routing*/'
const helpers = `${marker}\n${applyRoadTraffic}\n${indexRoadTurns}\n${roadTurnAdjacency}\n${endMarker}`

function replaceOne(source, before, after) {
  if (source.split(before).length !== 2) throw new Error(`找不到唯一的转向接入点 ${before.slice(0, 64)}`)
  return source.replace(before, () => after)
}

export function patchRoadTurnBundle(source) {
  if (!source.includes(marker)) {
    source = replaceOne(source, 'loadSubwayEntrances:l}}',
      'loadSubwayEntrances:l,' + marker +
      'async loadRoadTurns(){try{const response=await i(e+"/GeoJSON/Road_Turns.json");return response.ok?await response.json():null}catch{return null}}}}')
    source = replaceOne(source, 'preparedAt:String(h.preparedAt??""),area:f,water:d}',
      'preparedAt:String(h.preparedAt??""),area:f,water:d,roadTurns:h.supplemental?.roadTurns?.file==="GeoJSON/Road_Turns.json"}')
    source = replaceOne(source, 'return g.area.error?o("area",',
      'if(g.roadTurns)m.skylensRoadTurns=await t.loadRoadTurns();return g.area.error?o("area",')
  }
  if (!source.includes(trafficMarker)) {
    source = replaceOne(source,
      'async loadRoadTurns(){try{const response=await i(e+"/GeoJSON/Road_Turns.json");return response.ok?await response.json():null}catch{return null}}',
      'async loadRoadTurns(){try{const response=await i(e+"/GeoJSON/Road_Turns.json");return response.ok?await response.json():null}catch{return null}},' +
      trafficMarker +
      'async loadRoadTraffic(){try{const response=await i(e+"/GeoJSON/Road_Traffic.json");return response.ok?await response.json():null}catch{return null}}')
    source = replaceOne(source,
      'roadTurns:h.supplemental?.roadTurns?.file==="GeoJSON/Road_Turns.json"}',
      'roadTurns:h.supplemental?.roadTurns?.file==="GeoJSON/Road_Turns.json",roadTraffic:h.supplemental?.roadTraffic?.file==="GeoJSON/Road_Traffic.json"}')
    source = replaceOne(source,
      'if(g.roadTurns)m.skylensRoadTurns=await t.loadRoadTurns();',
      'if(g.roadTurns)m.skylensRoadTurns=await t.loadRoadTurns();if(g.roadTraffic)m.skylensRoadTraffic=await t.loadRoadTraffic();')
    source = source.replaceAll('"avoidTraffic":"避开高交通量"', '"avoidTraffic":"避开拥堵路段"')
    source = source.replaceAll('"vehicleNote":"预计时间 · 已计入信号灯和静态交通量 · 未计入实时路况"',
      '"vehicleNote":"预计时间 · 已计入信号灯与快照拥堵状态"')
  }
  return source
}

export function patchRoadTurnWorker(source) {
  // A road without personal-car access can still be used by the walking graph.
  const access = 'const direction=mode==="walk"&&isRoad&&properties.Direction==="None"?"Both":properties.Direction;'
  if (!source.includes(access)) source = replaceOne(source, 'const direction=properties.Direction;', access)
  const coordinates = 'coordinates:path.map(edge=>edge.coordinates),'
  if (source.includes(coordinates)) {
    source = replaceOne(source, coordinates,
      'coordinates:path.flatMap(edge=>edge.coordinates.slice(1).map((point,index)=>[edge.coordinates[index],point])),')
  }
  if (source.includes(marker)) {
    const start = source.indexOf(marker)
    const end = source.indexOf(endMarker, start)
    if (end < 0) throw new Error('转向函数的结束标记缺失')
    source = source.slice(0, start) + helpers + source.slice(end + endMarker.length)
  } else {
    source = replaceOne(source, 'class et{', helpers + '\nclass et{')
    if (source.includes('const path=tt(adjacency,source,sink,strategy.cost);')) {
      source = replaceOne(source, 'const path=tt(adjacency,source,sink,strategy.cost);',
        'const path=tt(searchAdjacency,source,sink,strategy.cost);')
    }
    if (!source.includes('const searchAdjacency=roadTurnAdjacency(this,adjacency);')) {
      source = replaceOne(source, '    const strategies=[\n      {strategy:"fastest",cost:edge=>this.edgeEstimate(edge)},',
        '    const searchAdjacency=roadTurnAdjacency(this,adjacency);\n    const strategies=[\n      {strategy:"fastest",cost:edge=>this.edgeEstimate(edge)},')
    }
    if (source.includes('B=new et("vehicle",t.network),self.postMessage')) {
      source = replaceOne(source, 'B=new et("vehicle",t.network),self.postMessage',
        'B=new et("vehicle",t.network),B.roadTurns=indexRoadTurns(B,t.network),B.roadJunctionNodes=B.roadTurns.size?new Set(B.endpointNodes.values()):null,self.postMessage')
    }
    if (source.includes('trafficSignalDelay(edge){return edge.kind!=="access"&&this.signalNodes.has(edge.to)?this.signalPenaltySeconds:0}')) {
      source = replaceOne(source, 'trafficSignalDelay(edge){return edge.kind!=="access"&&this.signalNodes.has(edge.to)?this.signalPenaltySeconds:0}',
        'trafficSignalDelay(edge){return edge.signalPenalty??(edge.kind!=="access"&&this.signalNodes.has(edge.to)?this.signalPenaltySeconds:0)}')
    }
  }

  // Upgrade real per-direction traffic congestion support idempotently.
  const oldVolumeDelay = 'trafficVolumeDelay(edge){return edge.kind==="access"?0:edge.seconds*Math.min(1.2,Math.max(0,edge.volume||0)/700)}'
  const newVolumeDelay = 'trafficVolumeDelay(edge){if(edge.trafficDelay!==undefined)return edge.trafficDelay;if(edge.kind==="access")return 0;if(typeof edge.flow==="number"&&Number.isFinite(edge.flow)){const eff=Math.max(.08,Math.min(1,edge.flow));return edge.seconds*(1/eff-1)}return edge.seconds*Math.min(1.2,Math.max(0,edge.volume||0)/700)}'
  if (source.includes(oldVolumeDelay)) {
    source = replaceOne(source, oldVolumeDelay, newVolumeDelay)
  }

  const initNoTraffic = 'B=new et("vehicle",t.network),B.roadTurns=indexRoadTurns(B,t.network)'
  const initWithTraffic = 'B=new et("vehicle",t.network),applyRoadTraffic(B,t.network),B.roadTurns=indexRoadTurns(B,t.network)'
  if (source.includes(initNoTraffic)) {
    source = replaceOne(source, initNoTraffic, initWithTraffic)
  }

  const sameSegOld = 'if(fraction>=0&&segment.direction!=="Backward"||fraction<=0&&segment.direction!=="Forward")addEdge(originNodes[originIndex],destinationNodes[destinationIndex],originSnap.point,destinationSnap.point,Math.abs(fraction)*segment.distance,Math.abs(fraction)*segment.seconds,segment.featureId,this.mode,segment.volume);'
  const sameSegNew = 'if(fraction>=0&&segment.direction!=="Backward"||fraction<=0&&segment.direction!=="Forward"){const directEdge=addEdge(originNodes[originIndex],destinationNodes[destinationIndex],originSnap.point,destinationSnap.point,Math.abs(fraction)*segment.distance,Math.abs(fraction)*segment.seconds,segment.featureId,this.mode,segment.volume);const directFlow=fraction>=0?segment.forwardFlow:segment.backwardFlow;if(typeof directFlow==="number")directEdge.flow=directFlow;}'
  if (source.includes(sameSegOld)) {
    source = replaceOne(source, sameSegOld, sameSegNew)
  }

  const start = source.indexOf('    const addEdge=(from,to,start,end,distance,seconds,featureId,kind,volume=0)')
  const end = source.indexOf('    const originNodes=', start)
  if (start < 0 || end < 0) throw new Error('找不到路线起终点接入代码')
  const desiredAttach = `    const addEdge=(from,to,start,end,distance,seconds,featureId,kind,volume=0)=>{
      this.edge(adjacency,from,to,start,end,distance,seconds,featureId,kind,volume);
      return adjacency[from].at(-1);
    };
    const attach=(projection,node,outgoing)=>{
      const segment=projection.segment,before=projection.fraction,after=1-before;
      const connect=(roadNode,roadNeighbor,roadPoint,fraction,flow)=>{
        const distance=segment.distance*fraction, seconds=segment.seconds*fraction;
        const edge=outgoing
          ?addEdge(node,roadNode,projection.point,roadPoint,distance,seconds,segment.featureId,this.mode,segment.volume)
          :addEdge(roadNode,node,roadPoint,projection.point,distance,seconds,segment.featureId,this.mode,segment.volume);
        edge.roadNeighbor=roadNeighbor;
        if(typeof flow==="number")edge.flow=flow;
      };
      if(segment.direction!=="Backward"){
        if(outgoing)connect(segment.to,segment.from,segment.end,after,segment.forwardFlow);
        else connect(segment.from,segment.to,segment.start,before,segment.forwardFlow);
      }
      if(segment.direction!=="Forward"){
        if(outgoing)connect(segment.from,segment.to,segment.start,before,segment.backwardFlow);
        else connect(segment.to,segment.from,segment.end,after,segment.backwardFlow);
      }
    };
`
  return source.slice(0, start) + desiredAttach + source.slice(end)
}

export async function installRoadTurnRouting(target, bundle) {
  const worker = path.join(target, 'assets', 'routing.worker-B8mGiyHX.js')
  const source = await readFile(worker, 'utf8')
  if (!source.includes('strategy:"avoid-traffic"')) return bundle
  await writeFile(worker, patchNavigation(patchRoadTurnWorker(source)))
  return patchRoadTurnBundle(bundle)
}
