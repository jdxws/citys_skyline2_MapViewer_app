// Pure transforms shared by the dashboard, its image exports and the tests.
// Keep snapshot dates, completed economic years and treasury sample dates separate.
const valid=Number.isFinite
export const cityKeys=['population','gdp','gdpPerCapita','unemployment','revenue','expenses','balance','treasury','households','workforce','employed','graduates','children','seniors','companies','taxes','buildings','routes','residents','employees']
export const districtKeys=['residents','gdp','taxes','area','employees','companies','households','students','patients','income','electricity','water']

export function treasurySeries(finance) {
  const values=new Map()
  for(const p of Array.isArray(finance?.treasuryHistory)?finance.treasuryHistory:[]){
    if(valid(p?.daysAgo)&&p.daysAgo>=0)values.set(-p.daysAgo,valid(p.treasury)?p.treasury:null)
  }
  return ordered(values)
}
export function annualSeries(history) {
  const values=new Map()
  for(const p of Array.isArray(history?.Years)?history.Years:[]){
    if(Number.isInteger(p?.Year)&&(!valid(history.CurrentYear)||p.Year<history.CurrentYear)){
      values.set(p.Year,valid(p.CityGDP)?p.CityGDP:null)
    }
  }
  return ordered(values)
}
const ordered=map=>Array.from(map,([x,y])=>({x,y})).sort((a,b)=>a.x-b.x)
function timestamp(value) {
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\d(T| |$)/.test(value))return NaN
  // A simulation clock has no local time zone. Never apply browser DST rules.
  const date=value.trim().replace(' ','T')
  return Date.parse(date.includes('T')&&!/(Z|[+-]\d\d:?\d\d)$/i.test(date)?date+'Z':date)
}
export function snapshotSeries(snapshots,key,clock='gameTime') {
  const map=new Map()
  let invalid=0,duplicates=0
  for(const entry of snapshots){
    // Household-based and eligible-resident counts are different series.
    const different=key==='residents'&&entry.filtered!==snapshots[0].filtered
    const x=timestamp(entry[clock])
    if(!valid(x)){invalid++;continue}
    if(map.has(x)){duplicates++;continue} // caller supplies current snapshot first
    map.set(x,{x,y:!different&&valid(entry[key])?entry[key]:null,stamp:entry[clock]})
  }
  return {points:[...map.values()].sort((a,b)=>a.x-b.x),invalid,duplicates}
}
export function breakdown(rows) {
  // Negative contributions cannot be represented as parts of a whole.
  if(!rows.length||rows.some(r=>!valid(r.value)||r.value<0))return null
  const total=rows.reduce((sum,r)=>sum+r.value,0)
  if(!(total>0)||!valid(total))return null
  return {total,items:rows.map(r=>({...r,share:r.value/total}))}
}
export function demographicGroups(demo) {
  if(!demo)return {}
  const from=(collection,keys)=>breakdown(keys.map(name=>({name,value:collection?.[name]})))
  return {
    age:from(demo.age,['child','teen','adult','senior']),
    education:from(demo.education,['uneducated','poorlyEducated','educated','wellEducated','highlyEducated']),
    jobs:valid(demo.workforce)&&valid(demo.employed)?breakdown([
      {name:'employed',value:demo.employed},{name:'jobless',value:demo.workforce-demo.employed}
    ]):null
  }
}
export function districtShares(rows,key,limit=12) {
  const available=rows.map((r,i)=>({name:r.name||'#'+(i+1),value:r[key]}))
    .filter(r=>valid(r.value)).sort((a,b)=>b.value-a.value)
  if(!available.length||available.some(r=>r.value<0))return null
  const top=available.slice(0,limit)
  if(available.length>top.length)top.push({rest:available.length-top.length,value:available.slice(limit).reduce((s,r)=>s+r.value,0)})
  const parts=breakdown(top)
  return parts&&{...parts,count:available.length,missing:rows.length-available.length}
}

// Draw lines only between consecutive measurements. X is proportional to time.
export function plot(points,left,top,width,height) {
  const obs=points.filter(p=>valid(p.y)&&valid(p.x))
  if(!obs.length)return null
  const extremes=obs.reduce(([lo,hi],p)=>[Math.min(lo,p.y),Math.max(hi,p.y)],[Infinity,-Infinity])
  const [lo,hi]=extremes, start=points[0].x, end=points.at(-1).x
  const pad=(hi-lo)*.10 || Math.max(1,Math.abs(lo)*.025)
  const min=lo-pad, max=hi+pad
  const ticks=[max,(max+min)/2,min]
  const y=v=>top+height*(max-v)/(max-min)
  const segments=[],dots=[]
  let line=null
  for(const p of points){
    if(!valid(p.y)||!valid(p.x)){line=null;continue}
    const dot={...p,cx:left+width*(end===start?.5:(p.x-start)/(end-start)),cy:y(p.y)}
    if(!line){line=[];segments.push(line)}
    line.push(dot);dots.push(dot)
  }
  return {min,max,ticks,segments,dots,delta:dots.at(-1).y-dots[0].y}
}
