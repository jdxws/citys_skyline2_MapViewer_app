import {t,el,button} from './atlas-tools.mjs'
import {historyEntries,historical,cityBadge} from './atlas-history.mjs'
import {treasurySeries,annualSeries,demographicGroups,districtShares,snapshotSeries,districtKeys,cityKeys} from './atlas-series.mjs'
import {trend,ring,bars,card,numeric} from './atlas-plots.mjs'

const words={
  child:['儿童','Children','어린이'],teen:['青少年','Teens','청소년'],adult:['成年人','Adults','성인'],senior:['老年人','Seniors','노인'],
  uneducated:['未受教育','Uneducated','미교육'],poorlyEducated:['低教育','Poorly educated','낮은 교육'],
  educated:['已受教育','Educated','교육받음'],wellEducated:['良好教育','Well educated','높은 교육'],
  highlyEducated:['高等教育','Highly educated','고등 교육'],jobless:['未就业','Unemployed','실업자'],
  age:['年龄结构','Age profile','연령 분포'],education:['教育程度','Education','교육 수준'],jobs:['劳动力就业情况','Workforce','경제활동 인구'],
  native:['金库余额','Treasury','금고 잔액'],annual:['历年 GDP','Annual GDP','연간 GDP'],
  water:['用水量','Water use','물 소비'],electricity:['用电量','Power use','전력 소비'],income:['总收入','Total income','총소득']
}
const historyCount=points=>points.filter(p=>Number.isFinite(p.y)).length
const date=v=>String(v||'').replace('T',' ').slice(0,16)
const ago=(p,small)=>{
  if(p.x===0)return t('当前','Now','현재')
  const days=-p.x
  if(days<1){
    const h=Math.max(1,Math.round(days*24))
    return t(h+' 小时前',h+' h ago',h+'시간 전')
  }
  const dec=small&&days>=10?0:1
  return t(numeric(days,dec)+' 天前',numeric(days,dec)+' d ago',numeric(days,dec)+'일 전')
}
const stamp=(p,small)=>small?date(p.stamp).slice(5):date(p.stamp)
const note=(container,text)=>container.append(el('p','ad-note',text))
function picker(opts,key,choose){
  const control=el('select','ac-metric')
  control.setAttribute('aria-label',t('选择图表指标','Metric','지표 선택'))
  for(const [id,name] of opts)control.add(new Option(name,id))
  if(opts.some(([id])=>id===key))control.value=key
  control.onchange=()=>choose(control.value)
  return control
}

export function overviewChart(box,stats,open){
  const groups=demographicGroups(stats?.demographics)
  if(!groups.age&&!groups.education)return
  const preview=button('',open,'ac-preview')
  const parts=groups.age||groups.education
  const head=el('span','ac-preview-head')
  head.append(el('strong',null,groups.age?t(...words.age):t(...words.education)),el('span',null,t('查看图表  ›','View charts  ›','차트 보기  ›')))
  const strip=el('span','ac-strip'),key=el('span','ac-gridkey')
  parts.items.forEach(item=>{
    const seg=el('i');seg.style.width=item.share*100+'%';strip.append(seg)
    key.append(el('span',null,t(...words[item.name])+' '+numeric(item.share*100,1)+'%'))
  })
  preview.append(head,strip,key)
  box.append(preview)
}

// Reuse selections for this panel only. Never infer a city from an archive name.
export function chartState(){
  return {selected:new Map(),section:'trend',metric:{},clock:'gameTime'}
}
export function charts(box,state,summary,data,manifest,label){
  const name=key=>words[key]?t(...words[key]):label(key)
  const cityDate=date(data.gameTime||data.preparedAt)
  const native=treasurySeries(summary.cityStatistics?.finance)
  const annual=annualSeries(summary.economy?.history)
  const demo=demographicGroups(summary.cityStatistics?.demographics)
  const shares=districtKeys.map(key=>[key,districtShares(data.rows,key)]).filter(([,v])=>v)
  const groups=Object.entries(demo).filter(([,v])=>v)
  const host=el('div','ac-main'),controls=el('div','ac-controls'),output=el('div'),source=el('div')
  const sections=[['trend',t('趋势','Trends','추이')],['people',t('人口结构','People','인구')],['share',t('分区占比','Districts','지역별')]]
  if(state.section==='trend'&&!state.metric.trend&&!state.selected.size&&historyCount(native)<2&&historyCount(annual)<2){
    if(groups.length)state.section='people'
    else if(shares.length)state.section='share'
  }
  const tabs=el('div','ac-sections')
  box.append(tabs,host)
  const empty=t('这份快照没有相关数据。','Unavailable in this snapshot.','이 스냅샷에는 데이터가 없습니다.')
  function draw(){
    output.replaceChildren()
    controls.replaceChildren()
    const section=state.section
    const key=state.metric[section]
    const change=v=>{state.metric[section]=v;draw()}
    if(section==='people'){
      if(!groups.length){note(output,empty);return}
      const input=picker(groups.map(([k])=>[k,name(k)]),key,change)
      controls.append(input)
      const values=demo[input.value]
      const parts={...values,items:values.items.map(v=>({...v,name:name(v.name)}))}
      card(output,ring(name(input.value),cityDate,parts),input.value)
      if(input.value==='jobs')note(output,t('以可就业居民为基数，未就业人数为劳动力减去就业居民。','Unemployed residents equal workforce minus employed residents.','실업자 수는 경제활동 인구에서 취업자를 뺀 값입니다.'))
    }else if(section==='share'){
      if(!shares.length){note(output,empty);return}
      const input=picker(shares.map(([k])=>[k,name(k)]),key,change)
      controls.append(input)
      const parts=shares.find(([k])=>k===input.value)[1]
      const text=cityDate+'  ·  '+parts.count+t(' 个区',' districts','개 지역')+'  ·  '+t('合计 ','Total ','합계 ')+numeric(parts.total)
      const title=input.value==='residents'&&!data.filtered?t('分区居民（旧口径）','District residents (legacy)','지역 주민 (이전 기준)'):name(input.value)
      card(output,bars(title,text,parts),'district-'+input.value)
      note(output,t('按有数据的行政区合计计算占比。','Shares use the sum of reporting districts.','데이터가 있는 지역의 합계를 사용합니다.')+
        (parts.missing?t('缺少 '+parts.missing+' 个区的数据。',parts.missing+' missing.',parts.missing+'개 누락됨.'):''))
    }else{
      const list=[]
      if(historyCount(native)>=2)list.push({key:'native',points:native,format:ago})
      if(historyCount(annual)>=2)list.push({key:'annual',points:annual,format:p=>String(p.x)})
      const snapshots=[data,...state.selected.values()]
      if(snapshots.some(s=>s.filtered!==data.filtered))note(output,t(
        '分区居民趋势仅使用与当前快照统计口径相同的数据。','District resident trends only include snapshots using the current counting rules.',
        '지역 주민 추세에는 현재와 집계 기준이 같은 스냅샷만 포함합니다.'))
      const series=cityKeys.map(k=>({key:k,...snapshotSeries(snapshots,k,state.clock),format:stamp}))
      list.push(...series.filter(item=>historyCount(item.points)>=2))
      if(!list.length){
        note(output,t('至少需要两个不同时间的有效值。可在下方添加同一城市的其他快照。','Choose snapshots of the same city with at least two dated values.','같은 도시의 다른 시점 기록이 2개 이상 필요합니다.'))
        return
      }
      const seriesName=k=>words[k]?name(k):t('多期快照 · ','Snapshots · ','스냅샷 · ')+name(k)
      const input=picker(list.map(({key:k})=>[k,seriesName(k)]),key,change)
      const choose=button(t('选快照','Dates','시점'),()=>{
        const details=source.querySelector('details')
        details.open=true
        details.querySelector('summary').focus({preventScroll:true})
        details.scrollIntoView({block:'center'})
      },'ac-button')
      controls.append(input,choose)
      const selected=list.find(s=>s.key===input.value)
      const {key:k,points,format,invalid,duplicates}=selected
      const count=historyCount(points)
      const sourceName=k==='native'?cityDate:k==='annual'?t('已结束年度','Completed years','완료 연도'):
        state.clock==='gameTime'?t('游戏时间','Game time','게임 시간'):t('导出时间','Export time','내보낸 시각')
      const subtitle=sourceName+'  ·  '+count+t(' 个观测值',' samples','개 기록')
      const graphic=trend(name(k),subtitle,points,format,k==='unemployment'?'%':'')
      if(graphic)card(output,graphic.svg,k,graphic.scrub)
      const gap=points.length-count
      if(invalid||duplicates||gap)note(output,t('忽略无日期 '+invalid+' 份、重复时刻 '+duplicates+' 份。缺失的 '+gap+' 个值留空。',
        'Missing dates '+invalid+' · Duplicate times '+duplicates+' · Gaps '+gap,'날짜 없음 '+invalid+' · 중복 '+duplicates+' · 결측 '+gap))
      note(output,t('拖动滑块或点按曲线查看数值。Δ 为最后一次与第一次观测的差。','Scrub to inspect values. Δ compares the last and first measurements.','슬라이더로 값을 확인하세요. Δ는 마지막과 첫 값의 차이입니다.'))
    }
  }

  async function chooseDates(){
    const details=el('details','ac-dates')
    const caption=el('summary')
    const refreshTitle=()=>{const n=state.selected.size;caption.textContent=t('添加同城快照','Select snapshots','스냅샷 선택')+' · '+(n+1)+t(' 期',' dates','개')}
    refreshTitle()
    details.open=historyCount(native)<2&&historyCount(annual)<2&&!state.selected.size
    details.append(caption);source.replaceChildren(details)
    note(details,t('当前快照已包含在内。请只勾选同一座城市，旧地图没有统一的城市编号。','The current snapshot is included. Pick the same city manually.','현재 스냅샷이 포함됩니다. 같은 도시만 선택하세요.'))
    const clock=picker([['gameTime',t('按游戏时间','By game time','게임 시간순')],['preparedAt',t('按导出时间','By export time','내보낸 시각순')]],state.clock,key=>{state.clock=key;draw()})
    clock.className='ac-clock'
    clock.setAttribute('aria-label',t('时间依据','Time basis','시간 기준'))
    details.append(clock)
    let options
    try{options=await historyEntries(manifest)}
    catch{note(details,t('无法读取地图库。','Could not read the map library.','지도 목록을 읽을 수 없습니다.'));return}
    if(!options.length){note(details,t('请先导入另一期快照。','Import another snapshot first.','다른 스냅샷을 추가하세요.'));return}
    for(const entry of options){
      const row=el('label','ac-choice'),check=el('input'),text=el('span')
      check.type='checkbox';check.checked=state.selected.has(entry.id)
      const prefix=cityBadge(entry,t)
      const key=prefix+(entry.name===entry.id?entry.id:entry.name+' · '+entry.id.slice(-6))
      const setLabel=d=>{text.textContent=key+(d?'  ·  '+date(d.gameTime||d.preparedAt):'')}
      setLabel(state.selected.get(entry.id))
      check.onchange=async()=>{
        if(check.checked){
          check.disabled=true
          text.textContent=key+' …'
          try{
            const baseline=await historical(entry,manifest)
            if(!box.isConnected)return
            state.selected.set(entry.id,baseline)
            setLabel(baseline)
            if(baseline.rows.length&&data.rows.length&&!baseline.rows.some(r=>r.name&&data.rows.some(x=>x.name===r.name)))
              text.append(el('small',null,t('未找到同名区，请核对城市','No matching district names','도시를 확인하세요')))
            if(!state.metric.trend||words[state.metric.trend])state.metric.trend='population'
          }catch{check.checked=false;text.textContent=key+t(' · 读取失败',' · Unavailable',' · 실패')}
          finally{check.disabled=false}
        }else{
          state.selected.delete(entry.id)
          setLabel()
        }
        refreshTitle();draw()
      }
      row.append(check,text);details.append(row)
    }
  }
  function activate(key){
    state.section=key
    for(const b of tabs.children)b.setAttribute('aria-pressed',String(key===b.dataset.chart))
    host.replaceChildren(controls,output)
    if(key==='trend'){host.append(source);if(!source.firstChild)chooseDates()}
    draw()
  }
  for(const [id,title] of sections){
    const item=button(title,()=>activate(id),'ac-button')
    item.dataset.chart=id
    tabs.append(item)
  }
  activate(state.section)
}
