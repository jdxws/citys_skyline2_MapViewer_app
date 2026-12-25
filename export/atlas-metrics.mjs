// All numbers here describe a single snapshot. Missing indicators stay missing,
// including totals whose components are incomplete.
const finite=Number.isFinite
const add=(rows,field)=>Array.isArray(rows)&&rows.length&&rows.every(r=>finite(r?.[field]))
  ? rows.reduce((sum,r)=>sum+r[field],0):null
const ratio=(n,d)=>finite(n)&&finite(d)&&d>0?n/d:null
const count=n=>Number.isSafeInteger(n)&&n>=0
const distPop=p=>count(p.Resident_Male)&&count(p.Resident_Female)?p.Resident_Male+p.Resident_Female:null
export function indicators({districts=[],cityStatistics:stats,economy,manifest,residentSummary=manifest?.residentSummary}){
  const filtered=residentSummary?.basis==='valid-citizen-v1'
  const demo=stats?.demographics, finance=stats?.finance, age=demo?.age
  const ages=['child','teen','adult','senior'].map(k=>age?.[k])
  const items=Array.isArray(economy?.districts?.Items)?economy.districts.Items:[]
  const history=finance?.treasuryHistory
  const latest=Array.isArray(history)?history.filter(x=>finite(x?.daysAgo)&&finite(x.treasury))
    .reduce((a,x)=>!a||a.daysAgo>x.daysAgo?x:a,null):null
  const rows=districts.map(d=>{
    const residents=distPop(d), area=finite(d.Area)?d.Area/1e6:null
    const same=items.filter(x=>x?.Name&&x.Name===d.Name)
    const eco=same.length===1&&districts.filter(x=>x.Name===d.Name).length===1?same[0]:null
    return {name:d.Name,residents,area,density:ratio(residents,area),age:residents>0?d.Age:null,
      gdpPerCapita:filtered?ratio(eco?.GDP,residents):null,
      households:d.Household,employees:d.Employee,companies:d.Company,wage:d.Wage,profit:d.ProfitTotal,
      gdp:eco?.GDP,taxes:eco?.TaxRevenue,income:eco?.TotalIncome,electricity:eco?.ElectricityConsumption,water:eco?.WaterConsumption,
      students:eco?.SchoolStudents,patients:eco?.HospitalPatients}
  })
  // Old exporters only supplied age buckets. A missing value must not
  // silently turn a district count into the total city population.
  const official=count(demo?.population)
  const population=official?demo.population:ages.every(count)?ages.reduce((n,v)=>n+v,0):null
  const residents=add(rows,'residents')
  const buildingsTotal=filtered&&count(residentSummary.buildingResidents)?residentSummary.buildingResidents:null
  const exactAge=filtered&&residentSummary.districtResidents===residents&&
    finite(residentSummary.districtAgeDays)&&residentSummary.districtAgeDays>=0
  const ageSum=exactAge?residentSummary.districtAgeDays:
    rows.every(r=>r.residents===0||finite(r.age))?rows.reduce((s,r)=>s+(r.age||0)*r.residents,0):null
  const gdp=add(items,'GDP')
  const complete=rows.length>0&&items.length===rows.length&&rows.every(r=>finite(r.gdp))
  return {rows,gameTime:stats?.gameTime,preparedAt:manifest?.preparedAt,population,official,filtered,
    buildingsTotal,residents,districtAge:ratio(ageSum,residents),districtDensity:ratio(residents,add(rows,'area')),
    gdpPerCapita:complete?ratio(gdp,population):null,
    households:add(rows,'households'),employees:add(rows,'employees'),
    companies:add(rows,'companies'),gdp,taxes:add(items,'TaxRevenue'),
    workforce:demo?.workforce,employed:demo?.employed,unemployment:demo?.unemploymentRate,
    graduates:demo?.education?.highlyEducated,children:age?.child,seniors:age?.senior,
    revenue:finance?.monthlyRevenue,expenses:finance?.monthlyExpenses,balance:finance?.monthlyBalance,
    treasury:latest?.treasury,buildings:manifest?.files?.['Building_Boundary.json']?.features,
    routes:manifest?.files?.['Route_Centerline.json']?.objects?.RoutePassenger}
}
export function trafficReport(network,traffic){
  const features=network?.features
  if(!Array.isArray(features)||traffic?.schemaVersion!==1||traffic.networkFeatures!==features.length||
      !traffic.roads||Array.isArray(traffic.roads))return null
  const bins=[0,0,0,0], entries=[]
  let total=0,weighted=0,roads=0,measured=0
  features.forEach((f,id)=>{
    const p=f?.properties
    if(!String(p?.Object).split(',').some(v=>v.trim()==='Road')||p.Direction==='None'||f.geometry?.type!=='LineString')return
    roads++
    const pair=traffic.roads[id]
    if(!Array.isArray(pair))return
    let observed=false
    for(const side of [0,1]){
      if((side===0&&p.Direction==='Backward')||(side===1&&p.Direction==='Forward'))continue
      const speed=pair[side],length=p.Length
      if(!finite(speed)||speed<0||speed>1||!finite(length)||length<=0)continue
      observed=true
      const bin=speed<.35?0:speed<.60?1:speed<.85?2:3
      bins[bin]+=length
      total+=length
      weighted+=speed*length
      if(bin===3)continue
      const delay=finite(p.Limit)&&p.Limit>0?length/(p.Limit/3.6)*(1/Math.max(.08,speed)-1):null
      entries.push({name:p.Name||p.Asset||'#'+(id+1),id,speed,side,length,delay,bin})
    }
    if(observed)measured++
  })
  if(!total)return null
  entries.sort((a,b)=>(b.delay??-1)-(a.delay??-1)||a.speed-b.speed)
  return {roads,measured,total,bins,ratio:weighted/total,entries}
}
export function diff(now,then){
  return finite(now)&&finite(then)?now-then:null
}
export const sameSnapshot=(a,b)=>!!a?.datasetId&&!!b?.datasetId&&
  (a.sourceDatasetId||a.datasetId)===(b.sourceDatasetId||b.datasetId)

// Localized once for both the dashboard and the original details table.
export function populationText(data,lang='zh-CN') {
  const tr=(zh,en,ko)=>({zh,ko})[lang.split('-')[0]]||en
  const fmt=n=>n.toLocaleString(lang||undefined)
  const pop=tr('全市人口','City population','전체 인구')
  const mapped=tr('分区居民合计','District residents','지역 주민 합계')
  const notes=[]
  if(finite(data.population))notes.push(data.official?
    tr('全市人口采用游戏的已迁入人数。','City population uses the game’s moved-in count.','전체 인구는 게임의 전입 완료 인구입니다.'):
    tr('全市人口由游戏的四个年龄组合计。','Population sums the four game age groups.','전체 인구는 게임 연령별 합계입니다.'))
  if(!data.filtered&&finite(data.residents))notes.push(tr(
    '旧快照按建筑住户统计，未区分是否完成迁入。重新导出后可查看有效居民。','Legacy building counts do not check move-in status. Export again for filtered counts.',
    '이전 스냅샷은 전입 상태를 구분하지 않습니다. 다시 내보내면 유효한 주민만 집계됩니다.'))
  if(data.filtered&&finite(data.residents)){
    notes.push(tr('分区只统计能归属到区内建筑的有效居民。','Districts count eligible residents linked to buildings in their area.','지역 내 건물에 연결된 유효한 주민만 집계합니다.'))
    if(finite(data.buildingsTotal)&&data.buildingsTotal!==data.residents){
      const n=fmt(data.buildingsTotal)
      notes.push(tr('全图建筑居民合计 '+n+' 人。','Residents in all buildings: '+n+'.','전체 건물 주민 '+n+'명.'))
    }
  }
  if(finite(data.population)&&finite(data.residents)&&data.population!==data.residents){
    const delta=data.residents-data.population, n=fmt(Math.abs(delta))
    notes.push(tr('分区合计比全市'+(delta>0?'多':'少')+' '+n+' 人。','District total is '+n+(delta>0?' above':' below')+' the city figure.','지역 합계가 전체보다 '+n+'명 '+(delta>0?'많습니다.':'적습니다.')))
  }
  return {pop,mapped,description:notes.join(' '),
    density:tr('分区人口密度（人/km²）','District residents / km²','지역 인구 밀도 (/km²)'),
    age:tr('分区居民平均年龄','Mean age of district residents','지역 주민 평균 연령'),
    perCapita:tr('全市人均 GDP','City GDP per capita','도시 1인당 GDP')}
}
