// Small, checked integration points in the upstream viewer. Keep feature logic
// in web-export and fail the build if an upstream signature changes.
export function patchViewer(source) {
  const insert = (anchor, text) => {
    if (source.split(anchor).length !== 2) throw Error('Viewer hook missing or ambiguous: '+anchor.slice(0,64))
    source = source.replace(anchor,()=>text)
  }
  if (!source.includes('/*atlas-demand*/')) {
    const early = 's("buildings",()=>t.loadCollection("Building_Boundary.json","Polygon"),()=>{})'
    insert(early, 'window.atlasPrefs?.mode==="smooth"?(o("buildings",{state:"idle"}),{type:"FeatureCollection",features:[],deferred:true}):'+early)
    insert('loadInitial:h,loadTransport:f,','loadInitial:h,loadBuildings:fn=>u("buildings",()=>t.loadCollection("Building_Boundary.json","Polygon"),fn),loadTransport:f,')
    insert('const o=QD([e]),s=QD([e,t])','const o=QD(e.features.length?[e]:[t]),s=QD([e,t])')
    // Reuse the scene, lookup and index, including selections made while data was loading.
    insert('installTransport:D,installArea:M,',`installBuildings(data){
      for(const feature of data.features)feature.properties={...feature.properties,_isPark:jm(feature.properties)}
      const entries=uv(o.datasetId,"buildings",data)
      for(const item of entries)h.set("buildings:"+item.selection.sourceFeatureId,item.selection)
      f.features=_Z(data).features
      for(const item of f.features)h.set("building-places:"+item.id,h.get("buildings:"+item.id))
      d=[...entries,...d];g={...g,buildings:entries.length}
      w.getSource("buildings").setData(data)
      w.getSource("building-places")?.setData(f)
      w.getSource("parks").setData(V6(data))
      const bounds=QD([data,a])
      u[0]=bounds[0];u[1]=bounds[1];JD(w,u)
    },installTransport:D,installArea:M,`)
    insert('B=Z6(te.buildings,te.network,pe=>', 'atlasStartLand=()=>{B=Z6(te.buildings,te.network,pe=>')
    insert('}}),te.extraInfo.water.coordinates&&I.loadWater(oe.installWater).catch(()=>{}),H()',`}})};
      if(!te.buildings.deferred)atlasStartLand()
      te.extraInfo.water.coordinates&&I.loadWater(oe.installWater).catch(()=>{})
      const buildings=()=>te.buildings.deferred?I.loadBuildings(data=>{
        te.buildings=data;oe.installBuildings(data);ve();atlasStartLand()
      }):Promise.resolve()
      const transport=()=>buildings().then(()=>{if(I.active)H()}).catch(()=>{if(I.active)H()})
      const request=()=>buildings().catch(()=>window.dispatchEvent(new Event("atlas:building-error")))
      i.current.loadSearchSources=transport
      window.atlasScene={buildings,transport,visibility:oe.visibility,toggle:U,entries:()=>oe.entries,select:xe.selectEntry,selection:()=>null,search:F,directions:Z}
      oe.map.on("zoomend",()=>{if(oe.map.getZoom()>=14)request()})
      if(oe.map.getZoom()>=14)request()
      if(window.atlasPrefs?.mode!=="smooth")H()
      window.dispatchEvent(new Event("atlas:scene"))
    `)
    insert('let N=null,B=()=>{},Q=()=>{};async function k()', '/*atlas-demand*/let N=null,B=()=>{},Q=()=>{},atlasStartLand;async function k()')
    insert('N&&(N.controls.toggleGroup(I),I==="districts"', 'N&&(I==="buildings"?window.atlasScene?.buildings().catch(()=>{}):Nr.includes(I)&&N.loadSearchSources(),N.controls.toggleGroup(I),I==="districts"')
    insert('xe=IZ(oe,(pe,L)=>D({selection:pe,returnBuildingId:L}),','xe=IZ(oe,(pe,L)=>{D({selection:pe,returnBuildingId:L});window.dispatchEvent(new CustomEvent("atlas:selection",{detail:pe}))},')
    insert('crossSourceCollisions:!0});w.addControl(new dZ','crossSourceCollisions:!0,pixelRatio:window.atlasPrefs?.ratio()});w.addControl(new dZ')
  }
  if(!source.includes('/*atlas-picking*/')){
    insert('function Qs(e,t,i){const r=mv.has(t)?!0:i;', 'function Qs(e,t,i){const r=i;')
    insert('function x(w){if(mv.has(w))return;const S=!e.visibility[w]', 'function x(w){const S=!e.visibility[w]')
    insert('e.on("click",g=>{if(u){u=!1;return}const v=6,x=g.point','e.on("click",g=>{if(u){u=!1;return}/*atlas-picking*/if(window.atlasPicking||window.atlasPinAt?.(g.point))return;const v=6,x=g.point')
  }
  if(!source.includes('/*atlas-directions*/')){
    const label='S(I.strategy==="fastest"?"fastest":I.strategy==="shortest"?"shortest":"avoidTraffic")'
    insert(label,'["highway","few-turns"].includes(I.strategy)?window.atlasDirections.label(I.strategy):'+label)
    insert('J.jsx("small",{children:S("vehicleNote")})','Pe&&J.jsx("small",{className:"at-route-note",children:window.atlasDirections.vehicleInfo(Pe,ue)})')
    insert('N_(I.toStop??"",S)]}):J.jsx("strong",{children:S("walk",{distance:D(Math.round(I.distance))})})','N_(I.toStop??"",S),J.jsx("small",{children:window.atlasDirections.legText(I)})]}):J.jsx("strong",{children:window.atlasDirections.legText(I)})')
    insert('[S("assumptionStops"),S("assumptionBidirectional"),S("assumptionDwell")].join(" · ")','window.atlasDirections.directionNote(Ne)')
    insert('function DZ(e,t,i,r,a){e.getSource("directions-line")?.setData(t?SZ(t):Om)', '/*atlas-directions*/function DZ(e,t,i,r,a,choices,journeys){e.getSource("directions-line")?.setData(window.atlasDirections?.routeFeatures(t,choices,i,journeys)??(t?SZ(t):Om))')
    insert('DZ(e,d,m,t?h:null,t?f:null),d&&qh(e,em(d.coordinates))','DZ(e,d,m,t?h:null,t?f:null,o?.routes,s?.journeys),d&&qh(e,em(o?.routes?.flatMap(route=>route.coordinates)??d.coordinates))')
    insert('"line-color":"#e16028","line-width":6,"line-opacity":.9','"line-color":["coalesce",["get","color"],"#e16028"],"line-width":["case",["get","alternative"],4,7],"line-opacity":["case",["get","alternative"],.72,1]')
    insert('filter(s=>s.kind!=="wait"&&s.coordinates.length>=2).map(s=>({type:"Feature",properties:{kind:s.kind,color:', 'filter(s=>s.kind!=="wait"&&s.coordinates.length>=2).map(s=>({type:"Feature",properties:{kind:s.kind==="station"?"walk":s.kind,color:')
  }
  return source
}
