import {t,el,button} from './atlas-tools.mjs'
import {indicators,trafficReport,diff,populationText} from './atlas-metrics.mjs'
import {historyEntries,historical,cityBadge} from './atlas-history.mjs'
import {readSnapshot,snapshotSession} from './export-renderer.mjs'
import {meters} from './atlas-geo.mjs'
import {chartState,charts,overviewChart} from './atlas-charts.mjs'
import {CHOROPLETH_METRICS, applyChoropleth, clearChoropleth, activeChoroplethMetric} from './atlas-choropleth.mjs'

const fields={
  population:['全市人口','Population','전체 인구'],residents:['分区居民','District residents','지역 주민'],
  gdpPerCapita:['人均 GDP','GDP per resident','1인당 GDP'],
  companies:['公司','Companies','기업'],households:['住户','Households','가구'],
  employees:['区内员工','Local jobs','지역 일자리'],area:['面积 km²','Area km²','면적 km²'],
  density:['人口 / km²','People / km²','인구 / km²'],age:['平均年龄','Mean age','평균 연령'],
  wage:['工资','Wage','임금'],profit:['利润总额','Total profit','총이익'],
  workforce:['劳动力','Workforce','노동력'],employed:['就业居民','Employed','취업자'],
  unemployment:['失业率','Unemployment','실업률'],gdp:['GDP','GDP','GDP'],taxes:['税收','Tax','세금'],
  graduates:['高等教育','Higher education','고등 교육'],children:['儿童','Children','어린이'],
  seniors:['老人','Seniors','노인'],students:['在校学生','Students','학생'],patients:['住院人数','Patients','환자'],
  revenue:['月收入','Revenue / mo','월 수입'],expenses:['月支出','Expenses / mo','월 지출'],
  balance:['月结余','Balance / mo','월 수지'],treasury:['金库余额','Treasury','금고'],
  buildings:['建筑要素','Buildings','건물'],routes:['客运线路','Transit lines','여객 노선']
}
const label=key=>t(...fields[key])
const val=(n,unit='')=>Number.isFinite(n)?n.toLocaleString(document.documentElement.lang||'zh-CN',{maximumFractionDigits:2})+unit:'—'
const percent=n=>val(n*100,'%')
const note=(parent,msg)=>parent.append(el('p','ad-note',msg))
const heading=(parent,msg)=>parent.append(el('h3','ad-title',msg))
const cityDate=data=>String(data.gameTime||data.preparedAt||'—').replace('T',' ').slice(0,16)
function metrics(parent,pairs){
  const grid=el('div','ad-metrics')
  for(const [name,value] of pairs){
    const item=el('div')
    item.append(el('span',null,name),el('strong',null,value))
    grid.append(item)
  }
  parent.append(grid)
}
function compare(parent,a,b,keys,history=false){
  const table=el('div','ad-comparison')
  const row=(...items)=>{
    const line=el('div')
    for(const text of items)line.append(el('span',null,text))
    table.append(line)
  }
  row(t('指标','Metric','항목'),history?t('基准','Baseline','기준'):'A',history?t('当前','Now','현재'):'B',history?t('变化','Change','변화'):'B − A')
  for(const key of keys){
    const rate=key==='unemployment',unit=rate?'%':''
    if(!Number.isFinite(a[key])&&!Number.isFinite(b[key]))continue
    const delta=history&&key==='residents'&&a.filtered!==b.filtered?null:diff(b[key],a[key])
    row(label(key),val(a[key],unit),val(b[key],unit),(delta>0?'+':'')+val(delta,rate?t(' 点',' pp','%p'):''))
  }
  parent.append(table)
}
function select(title,options,index=0){
  const control=el('select')
  control.setAttribute('aria-label',title)
  for(const [value,text] of options)control.add(new Option(text,value))
  control.selectedIndex=index
  return control
}
function districtsPage(box,data,root,toCharts){
  if(data.rows.length){
    const available=CHOROPLETH_METRICS.filter(m=>data.rows.some(r=>Number.isFinite(r[m.key])))
    if(available.length){
      heading(box,t('地图专题着色（分级设色）','Map choropleth','지도 주제도 색상'))
      const strip=el('div','ad-choro-grid')
      const buttons=new Map()
      const syncPressed=()=>{
        const cur=activeChoroplethMetric()
        for(const [k,b] of buttons)b.setAttribute('aria-pressed',String((cur??'')===k))
      }
      const off=button(t('关闭','Off','끄기'),()=>{clearChoropleth();syncPressed()},'ac-button')
      buttons.set('',off);strip.append(off)
      for(const m of available){
        const b=button(t(...m.label),async()=>{
          if(activeChoroplethMetric()===m.key){clearChoropleth();syncPressed();return}
          b.disabled=true
          try{await applyChoropleth({root,rows:data.rows,metricKey:m.key})}
          finally{b.disabled=false;syncPressed()}
        },'ac-button')
        buttons.set(m.key,b);strip.append(b)
      }
      syncPressed()
      const onChoro=()=>{if(strip.isConnected)syncPressed();else window.removeEventListener('atlas:choropleth',onChoro)}
      window.addEventListener('atlas:choropleth',onChoro)
      box.append(strip)
    }
    box.append(button(t('查看分区占比','District shares','지역별 비율'),()=>toCharts('share'),'ac-button'))
  }
  if(data.rows.length<2){note(box,t('对比至少需要两个行政区。','Two districts are required.','두 개 이상의 지역이 필요합니다.'));return}
  heading(box,t('选择两个行政区','Compare two districts','지역 비교'))
  const choices=data.rows.map((r,i)=>[i,r.name||'#'+(i+1)])
  const a=select('A',choices),b=select('B',choices,1)
  const controls=el('div','ad-pair'),body=el('div')
  controls.append(el('b',null,'A'),a,el('b',null,'B'),b)
  box.append(controls,body)
  const render=()=>{
    body.replaceChildren()
    if(a.value===b.value){note(body,t('请选择不同的行政区。','Select different districts.','다른 지역을 선택하세요.'));return}
    compare(body,data.rows[a.value],data.rows[b.value],['residents','area','density','households','age','employees','companies','wage','profit','gdp','gdpPerCapita','taxes','students','patients'])
  }
  a.onchange=b.onchange=render
  render()
  if(!data.filtered)note(box,t('旧快照显示原有居民数。重新导出后可查看按有效居民计算的人均 GDP。','Legacy resident counts. Export again for GDP per eligible resident.','다시 내보내면 유효 주민 기준 1인당 GDP를 볼 수 있습니다.'))
  note(box,t('差值为 B 减 A。统计局指标只按唯一匹配的区名关联。','Differences are B minus A. Economy data uses unique district names.','B에서 A를 뺀 값입니다. 고유한 지역 이름으로 경제 자료를 연결합니다.'))
}
async function historyPage(box,data,manifest,toCharts){
  heading(box,t('对比同一城市的两个时期','Compare two snapshots','스냅샷 비교'))
  note(box,t('请自行选择同一城市的另一份快照。旧数据没有稳定的城市编号。','Select another snapshot of the same city. Older maps have no stable city ID.','같은 도시의 스냅샷을 선택하세요.'))
  const options=await historyEntries(manifest)
  if(!options.length){
    note(box,t('暂时没有其他快照。先在地图库导入另一期地图，或在本次游戏中再导出一次。','Import another snapshot or export again in this game session.','다른 지도를 가져오거나 같은 게임 세션에서 다시 내보내세요.'))
    return
  }
  const caption=t('选择对比基准','Choose baseline','기준 선택')
  const control=select(caption,[['',caption],...options.map((r,i)=>[i,(cityBadge(r,t))+(r.name===r.id?r.id:r.name+' · '+r.id.slice(-6))])])
  control.id='ad-baseline'
  const body=el('div')
  box.append(control,body)
  let seq=0
  control.onchange=async()=>{
    const id=++seq
    body.replaceChildren()
    if(control.value==='')return
    note(body,t('正在读取快照统计…','Loading indicators…','불러오는 중…'))
    try{
      const baseline=await historical(options[control.value],manifest)
      if(id!==seq)return
      body.replaceChildren()
      const common=baseline.rows.some(r=>r.name&&data.rows.some(x=>x.name===r.name))
      if(!common)note(body,t('未找到同名行政区，请核对城市。','No matching district names. Check the city.','동일 지역 이름이 없습니다.'))
      note(body,t('基准 ','Baseline ','기준 ')+cityDate(baseline)+'  →  '+t('当前 ','Current ','현재 ')+cityDate(data))
      body.append(button(t('加入趋势图','Add to trends','추이에 추가'),()=>toCharts('trend',options[control.value].id,baseline),'ac-button'))
      compare(body,baseline,data,['population','residents','gdpPerCapita','households','children','seniors','graduates','workforce','employed','unemployment','companies','gdp','taxes','revenue','expenses','balance','treasury','buildings','routes'],true)
      if(baseline.filtered!==data.filtered)note(body,t('两期分区居民的筛选条件不同，已省略这项差值。','Resident counts use different rules. Their difference is omitted.','집계 기준이 달라 지역 주민 수 차이를 생략했습니다.'))
      note(body,t('变化为当前减去基准，失业率按百分点计算。缺失值以横线显示。','Change = current minus baseline. Rates use percentage points. Dashes mean missing data.','변화는 현재에서 기준을 뺀 값입니다. 비율 차이는 %p입니다.'))
    }catch{
      if(id===seq)body.textContent=t('无法读取基准快照，请检查地图库。','Baseline is unavailable.','기준 자료를 읽을 수 없습니다.')
    }
  }
}
function trafficPage(box,report,panel){
  if(!report){note(box,t('这份快照没有匹配的路况数据。请用新版模组重新导出。','No matching traffic data. Export a new snapshot.','교통 정보가 없습니다. 다시 내보내세요.'));return}
  const {bins,total,roads,measured,entries}=report
  heading(box,t('道路运行状态','Road conditions','도로 상태'))
  metrics(box,[[t('已观测路段','Observed segments','관측 구간'),val(measured)+' / '+val(roads)],[t('平均速度比','Mean speed ratio','평균 속도비'),percent(report.ratio)]])
  const colors=['#c52e3c','#e07e26','#d7ad2c','#178464']
  const bar=el('div','ad-bar')
  bins.forEach((n,i)=>{const item=el('span');item.style.width=n/total*100+'%';item.style.background=colors[i];bar.append(item)})
  box.append(bar)
  const key=el('div','ad-key')
  const words=[t('严重','Severe','심각'),t('拥堵','Slow','정체'),t('缓行','Busy','서행'),t('畅通','Free','원활')]
  bins.forEach((n,i)=>{const item=el('span',null,words[i]+' '+percent(n/total));item.style.borderColor=colors[i];key.append(item)})
  box.append(key)
  note(box,t('按已观测的各方向长度加权，灰色未知路段不参与计算。','Weighted by measured directional length. Unknown segments excluded.','관측된 방향별 길이로 가중합니다.'))
  heading(box,t('拥堵路段 · 点击定位','Slow segments · tap to locate','혼잡 구간 · 눌러서 이동'))
  const order=select(t('排序','Sort','정렬'),[['delay',t('预计单次延误最长','Longest estimated delay','예상 지연 시간순')],['speed',t('速度比最低','Lowest speed ratio','최저 속도비순')]])
  box.append(order)
  const list=el('div','ad-rank')
  const render=()=>{
    list.replaceChildren()
    const items=order.value==='delay'?entries:[...entries].sort((a,b)=>a.speed-b.speed||b.length-a.length)
    for(const [i,item] of items.slice(0,12).entries()){
      const row=button('',()=>{
        const entry=window.atlasScene?.entries().find(e=>e.selection.kind==='road'&&e.selection.sourceFeatureId===item.id)
        if(!entry)return
        panel.hidden=true
        document.querySelector('#skylens-insights-button')?.setAttribute('aria-expanded','false')
        if(!window.atlasScene.visibility.roads)window.atlasScene.toggle('roads')
        window.atlasScene.select(entry)
      },'ad-road')
      row.style.borderLeftColor=colors[item.bin]
      const info=el('div')
      const direction=item.side?t('逆向','Reverse','역방향'):t('正向','Forward','정방향')
      info.append(el('strong',null,(i+1)+'  '+item.name),el('small',null,'#'+(item.id+1)+' · '+direction+' · '+meters(item.length)))
      row.append(info,el('b',null,percent(item.speed)),el('span',null,item.delay==null?'—':'+'+Math.round(item.delay)+' s'))
      list.append(row)
    }
    if(!items.length)note(list,t('已观测路段均畅通。','No slow segments.','정체가 없습니다.'))
  }
  order.onchange=render;render();box.append(list)
  note(box,t('延误按长度、限速和速度比估算，极低速度按 8% 计算。正逆向相对导出的中心线。','Delay uses length, speed limit and speed ratio (8% floor). Direction follows the centerline.','속도비 하한 8%로 지연을 추정합니다. 방향은 중심선 기준입니다.'))
}

export function dashboard(panel,summary){
  const header=panel.querySelector('.skylens-insights-head')
  if(!header||!summary)return
  const original=el('div','ad-original')
  while(header.nextSibling)original.append(header.nextSibling)
  const tabs=el('div','ad-tabs'),body=el('div','ad-content')
  panel.append(tabs,body,original)
  const state=chartState()
  const toCharts=(section,id,entry)=>{
    state.section=section
    if(entry){state.selected.set(id,entry);state.metric.trend='population'}
    change('charts')
  }
  const choices=[['overview',t('概览','City','개요')],['charts',t('图表','Charts','차트')],['traffic',t('路况','Traffic','교통')],['districts',t('分区','Areas','지역')],['history',t('对比','Compare','비교')],['details',t('明细','More','상세')]]
  let active=0,traffic,session,metadata
  const change=async key=>{
    const seq=++active
    for(const b of tabs.children)b.setAttribute('aria-pressed',String(b.dataset.page===key))
    original.hidden=key!=='details'
    body.hidden=!original.hidden
    body.replaceChildren()
    panel.scrollTop=0
    if(!original.hidden)return
    const box=el('div')
    body.append(box)
    try{
      const {root}=session??=await snapshotSession()
      const manifest=metadata??=await readSnapshot(root,'manifest.json')
      if(seq!==active)return
      const data=indicators({...summary,manifest})
      if(key==='traffic'){
        note(box,t('正在分析路况…','Reading traffic…','분석 중…'))
        if(!traffic&&manifest.supplemental?.roadTraffic?.file==='GeoJSON/Road_Traffic.json'){
          const network=await window.skylensMap.getSource('network')?.getData()
          const sample=network?.skylensRoadTraffic??await readSnapshot(root,'GeoJSON/Road_Traffic.json')
          traffic=trafficReport(network,sample)
        }
        box.replaceChildren()
        trafficPage(box,traffic,panel)
      }else if(key==='charts')charts(box,state,summary,data,manifest,label)
      else if(key==='districts')districtsPage(box,data,root,toCharts)
      else if(key==='history')await historyPage(box,data,manifest,toCharts)
      else{
        const banner=el('div','ad-banner')
        banner.append(el('span',null,(data.gameTime?t('游戏时间','Game time','게임 시간'):t('导出时间','Exported','내보냄'))+'  ·  '+cityDate(data)),el('strong',null,val(data.population??data.residents)),el('span',null,label(data.population==null?'residents':'population')))
        box.append(banner)
        overviewChart(box,summary.cityStatistics,()=>toCharts('people'))
        const keys=['gdp','gdpPerCapita','balance','companies','households','buildings','routes']
        metrics(box,keys.filter(k=>Number.isFinite(data[k])).map(k=>[label(k),val(data[k])]))
        const description=populationText(data,document.documentElement.lang).description
        if(description)note(box,description)
        if(Number.isFinite(data.gdp))note(box,t('GDP 为统计局分区合计。全市人均 GDP 按全市人口计算。','GDP sums district indicators. City GDP per capita uses the city population.','지역별 GDP 합계와 도시 전체 인구로 1인당 GDP를 계산합니다.'))
        if(summary.cityStatistics)box.append(summary.economyModule.renderCityStatistics(summary.cityStatistics,document.documentElement.lang))
        else note(box,t('当前快照未包含就业、教育及财政统计。','Employment, education and finance unavailable.','고용, 교육 및 재정 데이터가 없습니다.'))
        note(box,t('用地、分区表和统计局全部指标见「明细」。','See More for zoning, district tables and economic indicators.','상세에서 용도지역 및 경제 지표를 볼 수 있습니다.'))
      }
    }catch{
      box.textContent=t('这项统计暂不可用，可点击「明细」查看原始指标。','Unavailable. Open More for existing data.','자료가 없습니다. 상세를 확인하세요.')
    }
  }
  for(const [id,title] of choices){
    const b=button(title,()=>change(id),'ad-tab');b.dataset.page=id;tabs.append(b)
  }
  let currentKey='overview'
  const origChange=change
  const switchTab=key=>{currentKey=key;return origChange(key)}
  for(const b of tabs.children)b.onclick=()=>switchTab(b.dataset.page)
  const onTheme=()=>{if(!panel.hidden&&currentKey==='charts')switchTab('charts')}
  window.addEventListener('atlas:theme',onTheme)
  switchTab('overview')
}
