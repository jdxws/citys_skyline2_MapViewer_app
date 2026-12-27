export { indicators, populationText } from './atlas-metrics.mjs'
export { renderCityStatistics } from './snapshot-city-statistics.mjs'

export function readZoningSummary(manifest) {
  const summary = manifest?.zoningSummary
  if (summary?.cellMeters !== 8 || !Array.isArray(summary.groups) || !Number.isSafeInteger(summary.totalFeatures) ||
      summary.totalFeatures !== manifest.files?.['Zoning_Boundary.json']?.features) return null
  let total = 0
  for (const item of summary.groups) {
    if (typeof item?.label !== 'string' || !Number.isSafeInteger(item.features) || item.features <= 0 ||
        !Number.isFinite(item.areaKm2) || Math.abs(item.areaKm2 - item.features * .000064) > 1e-7) return null
    total += item.features
  }
  return total === summary.totalFeatures ? summary : null
}

export async function readEconomicSnapshots(root) {
  const load = async (entry, file, isAvailable) => {
    if (entry?.file !== file) return null
    try {
      const response = await fetch(`${root}${file}`)
      if (!response.ok) return null
      const data = await response.json()
      return data?.schemaVersion === 1 && isAvailable(data) ? data : null
    } catch { return null }
  }
  try {
    const manifest = await fetch(`${root}manifest.json`).then(r => r.ok ? r.json() : null)
    const extra = manifest?.supplemental
    const [economy, cityStatistics] = await Promise.all([
      load(extra?.economy, 'Economy/DistrictEconomy.json', data => data.history || data.districts),
      load(extra?.cityStatistics, 'Economy/CityStatistics.json', data => data.demographics || data.finance),
    ])
    return { economy, cityStatistics, residentSummary: manifest?.residentSummary, zoningSummary: readZoningSummary(manifest) }
  } catch { return {} }
}

const groups = [
  [['人口与用地', 'Population and land', '인구와 토지'], [
    ['Population', '统计局人口', 'Bureau population', '통계국 인구'],
    ['HouseholdCount', '家庭户数', 'Households', '가구 수'],
    ['AreaKm2', '面积（km²）', 'Area (km²)', '면적 (km²)'],
    ['PopulationDensity', '人口密度（人/km²）', 'Population density (/km²)', '인구 밀도 (/km²)'],
  ]],
  [['经济与税收', 'Economy and taxes', '경제와 세금'], [
    ['GDP', 'GDP（当前指标）', 'GDP (current indicator)', 'GDP (현재 지표)'],
    ['GDPPerCapita', '人均 GDP（原值）', 'GDP per resident (source)', '1인당 GDP (원본)'],
    ['GDPPerKm2', '地均 GDP（每 km²）', 'GDP per km²', 'km²당 GDP'],
    ['TotalIncome', '总收入', 'Total income', '총소득'],
    ['IncomePerCapita', '人均收入', 'Income per resident', '1인당 소득'],
    ['AvgHouseholdSavings', '户均储蓄', 'Average household savings', '가구 평균 저축'],
    ['TaxRevenue', '税收总额', 'Total tax revenue', '총세수'],
    ['PersonalIncomeTax', '个人所得税', 'Personal income tax', '개인 소득세'],
    ['TaxPerCapita', '人均税收', 'Tax per resident', '1인당 세수'],
    ['TaxToGdpRatio', '税收占 GDP 比例（%）', 'Tax-to-GDP ratio (%)', 'GDP 대비 세수 (%)'],
  ]],
  [['产业与公共服务', 'Industry and services', '산업과 공공 서비스'], [
    ['CommercialBuildings', '商业建筑', 'Commercial buildings', '상업 건물'],
    ['IndustrialBuildings', '工业建筑', 'Industrial buildings', '산업 건물'],
    ['OfficeBuildings', '办公建筑', 'Office buildings', '사무 건물'],
    ['SchoolStudents', '在校学生', 'School students', '학생 수'],
    ['HospitalPatients', '医院患者', 'Hospital patients', '병원 환자 수'],
    ['ElectricityConsumption', '用电量（源值）', 'Electricity consumption (source value)', '전력 소비량 (원본 값)'],
    ['WaterConsumption', '用水量（源值）', 'Water consumption (source value)', '물 소비량 (원본 값)'],
    ['Attractiveness', '吸引力指数', 'Attractiveness index', '매력도 지수'],
    ['CivicIndex', '市民指数', 'Civic index', '시민 지수'],
  ]],
]

export function renderEconomy(snapshot, lang, mapped) {
  const text = (zh, en, ko) => ({ zh, en, ko })[lang.split('-')[0]] ?? en
  const number = new Intl.NumberFormat(lang, { maximumFractionDigits: 0 })
  const precise = new Intl.NumberFormat(lang, { maximumFractionDigits: 2 })
  const data = snapshot.history ?? {}
  const root = document.createElement('section')
  root.className = 'skylens-economy'
  root.setAttribute('aria-label', 'GDP')
  function append(parent, tag, value, className) {
    const el = document.createElement(tag)
    el.textContent = value
    if (className) el.className = className
    parent.append(el)
    return el
  }
  append(root, 'h3', text('统计局', 'Bureau of Statistics', '통계국'), 'skylens-insights-section')
  append(root, 'h4', text('GDP 采样', 'GDP observations', 'GDP 관측'), 'skylens-insights-section')
  append(root, 'p', text('本节保留统计局原始数据。下方的样本人口、收入和各项人均值使用统计局自身的口径。',
    'This section preserves the Bureau’s population samples, income and per-capita figures.',
    '이 섹션은 통계국의 표본 인구와 소득, 1인당 수치를 그대로 표시합니다.'), 'skylens-insights-note')
  const observed = Number.isFinite(data.ObservedDays) ? data.ObservedDays : 0
  if (data.CurrentYear > 0) append(root, 'p', text(
    `游戏年份 ${data.CurrentYear} · 已观测 ${observed} / ${data.DaysPerYear || '—'} 天。全年预估随采样变化。`,
    `Game year ${data.CurrentYear} · ${observed} of ${data.DaysPerYear || '—'} days observed. Forecasts change with new samples.`,
    `게임 연도 ${data.CurrentYear} · ${observed} / ${data.DaysPerYear || '—'}일 관측. 전망은 새 표본에 따라 달라집니다.`), 'skylens-insights-note')
  const current = Array.isArray(data.Current) ? data.Current : []
  const forecast = Array.isArray(data.Forecast) ? data.Forecast : []
  const history = Array.isArray(data.Years) ? data.Years : []
  const amount = value => Number.isFinite(value) ? number.format(value) : '—'
  const valueText = value => Number.isFinite(value) ? precise.format(value) : '—'
  const districtLabel = text('行政区', 'District', '행정구')
  function makeTable(parent, headers) {
    const wrap = append(parent, 'div', '', 'skylens-insights-table-wrap')
    const table = append(wrap, 'table', '', 'skylens-insights-table')
    const header = append(append(table, 'thead', ''), 'tr', '')
    headers.forEach(value => { append(header, 'th', value).scope = 'col' })
    return append(table, 'tbody', '')
  }
  function row(body, name, values) {
    const tr = append(body, 'tr', '')
    append(tr, 'th', name).scope = 'row'
    values.forEach(value => append(tr, 'td', value))
  }
  function sampleTable(parent, samples) {
    const body = makeTable(parent, [districtLabel, 'GDP', text('人口', 'Population', '인구'), text('面积（km²）', 'Area (km²)', '면적 (km²)')])
    for (const item of samples) row(body, item.Name, [amount(item.GDP), amount(item.Population), valueText(item.AreaKm2)])
  }
  if (!current.length && !forecast.length) {
    append(root, 'p', text('暂无本年度观测数据。', 'No observations for this year yet.', '올해 관측 데이터가 없습니다.'), 'skylens-insights-status')
  } else {
    const currentLabel = text('今年累计', 'Year to date', '올해 누계')
    const forecastLabel = text('全年预估', 'Annual forecast', '연간 전망')
    const body = makeTable(root, [districtLabel, currentLabel, forecastLabel])
    const byName = rows => new Map(rows.filter(row => typeof row?.Name === 'string').map(row => [row.Name, row.GDP]))
    const actual = byName(current), estimated = byName(forecast)
    const districts = [...new Set([...actual.keys(), ...estimated.keys()])].sort((a, b) => a.localeCompare(b, lang))
    const total = values => {
      const gdp = [...values.values()].filter(Number.isFinite)
      return gdp.length ? gdp.reduce((sum, value) => sum + value, 0) : null
    }
    row(body, text('分区合计', 'District total', '행정구 합계'), [amount(total(actual)), amount(total(estimated))])
    districts.forEach(name => row(body, name, [amount(actual.get(name)), amount(estimated.get(name))]))
    const details = append(root, 'details', '')
    append(details, 'summary', text('各期样本人口与面积', 'Population and area by period', '기간별 인구와 면적'))
    for (const [label, samples] of [[currentLabel, current], [forecastLabel, forecast]]) {
      if (!samples.length) continue
      append(details, 'h4', label, 'skylens-insights-section')
      sampleTable(details, samples)
    }
  }
  if (history.length) {
    const details = append(root, 'details', '')
    append(details, 'summary', text('年度历史', 'Annual history', '연간 기록'))
    for (const year of [...history].sort((a, b) => b.Year - a.Year)) {
      append(details, 'h4', `${year.Year} · ${text('全市 GDP', 'City GDP', '도시 GDP')} ${amount(year.CityGDP)}`, 'skylens-insights-section')
      if (Array.isArray(year.Districts) && year.Districts.length) sampleTable(details, year.Districts)
    }
  } else {
    append(root, 'p', text('暂无已结束年度的 GDP 记录。', 'No completed-year GDP records yet.', '완료된 연도의 GDP 기록이 없습니다.'), 'skylens-insights-note')
  }
  const districts = snapshot.districts?.Items
  if (!Array.isArray(districts) || !districts.length) return root
  append(root, 'h4', text('行政区指标', 'District indicators', '행정구 지표'), 'skylens-insights-section')
  const field = append(root, 'label', districtLabel, 'sk-econ-picker')
  const select = append(field, 'select', '')
  const items = [...districts].sort((a, b) => String(a.Name ?? '').localeCompare(String(b.Name ?? ''), lang))
  items.forEach((item, i) => { append(select, 'option', item.Name || String(item.Id ?? i)).value = String(i) })
  const metrics = append(root, 'div', '', 'sk-econ-metrics')
  function showDistrict() {
    metrics.replaceChildren()
    const item = items[Number(select.value)]
    if (!item) return
    const visible = new Set(['Id', 'Name'])
    function metric(list, label, value) {
      const card = append(list, 'div', '', 'skylens-insights-metric')
      append(card, 'dt', label, 'skylens-insights-label')
      append(card, 'dd', typeof value === 'number' ? valueText(value) : value == null ? '—' : String(value), 'skylens-insights-value')
    }
    // Only join by a unique district name on both sides. Never overwrite
    // the Bureau's original series or recompute a past observation.
    const matches = mapped?.filtered ? mapped.rows.filter(r => r.name && r.name === item.Name) : []
    if (matches.length === 1 && items.filter(x => x.Name === item.Name).length === 1) {
      const district = matches[0]
      append(metrics, 'h5', text('Atlas · 按分区有效居民计算','Atlas · resident-based figures','Atlas · 지역 유효 주민 기준'), 'skylens-insights-section')
      const list = append(metrics, 'dl', '', 'skylens-insights-grid')
      metric(list,text('分区居民','District residents','지역 주민'),district.residents)
      metric(list,text('人口密度（人/km²）','People / km²','인구 / km²'),district.density)
      metric(list,text('平均年龄','Mean age','평균 연령'),district.age)
      metric(list,text('人均 GDP','GDP per resident','1인당 GDP'),district.gdpPerCapita)
    }
    append(metrics, 'h5', text('统计局 · 原始指标','Bureau · source figures','통계국 · 원본 지표'), 'skylens-insights-section')
    for (const [title, entries] of groups) {
      append(metrics, 'h5', text(...title), 'skylens-insights-section')
      const list = append(metrics, 'dl', '', 'skylens-insights-grid')
      for (const [key, ...labels] of entries) {
        visible.add(key)
        metric(list, text(...labels), item[key])
      }
    }
    const other = Object.entries(item).filter(([key]) => !visible.has(key))
    const extra = append(metrics, 'details', '')
    append(extra, 'summary', text('其他导出字段', 'Other exported fields', '기타 내보낸 항목'))
    const list = append(extra, 'dl', '', 'skylens-insights-grid')
    metric(list, text('行政区 ID', 'District ID', '행정구 ID'), String(item.Id ?? '—'))
    for (const [key, value] of other) metric(list, key, value)
  }
  select.addEventListener('change', showDistrict)
  showDistrict()
  return root
}
