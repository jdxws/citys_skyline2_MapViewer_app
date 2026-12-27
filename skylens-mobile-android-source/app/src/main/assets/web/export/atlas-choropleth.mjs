import { t, el, button } from './atlas-tools.mjs'
import { readSnapshot } from './export-renderer.mjs'

const SOURCE_ID = 'skylens-choropleth'
const FILL_ID = 'skylens-choropleth-fill'
const LINE_ID = 'skylens-choropleth-line'
const LABEL_ID = 'skylens-choropleth-label'

export const CHOROPLETH_METRICS = [
  { key: 'density', label: ['人口密度', 'Population / km²', '인구 밀도'], unit: ['/km²', '/km²', '/km²'] },
  { key: 'residents', label: ['分区居民', 'Residents', '지역 주민'], unit: ['', '', ''] },
  { key: 'gdp', label: ['GDP', 'GDP', 'GDP'], unit: ['', '', ''] },
  { key: 'gdpPerCapita', label: ['人均 GDP', 'GDP / resident', '1인당 GDP'], unit: ['', '', ''] },
  { key: 'employees', label: ['区内员工', 'Local jobs', '일자리'], unit: ['', '', ''] },
  { key: 'age', label: ['平均年龄', 'Mean age', '평균 연령'], unit: ['岁', ' yr', '세'] },
  { key: 'taxes', label: ['税收', 'Tax revenue', '세수'], unit: ['', '', ''] },
]

const PALETTES = {
  light: ['#d7efe5', '#8cd2bc', '#39ae96', '#147f71', '#0b4b4b'],
  dark: ['#1a434a', '#1d686f', '#25918c', '#38bca4', '#86e8cb'],
}

const isDark = () => typeof document !== 'undefined' && document.documentElement.dataset.atlasTheme === 'dark'

const formatCompact = (value, lang = 'zh-CN') => {
  if (!Number.isFinite(value)) return '—'
  if (Math.abs(value) >= 10000) {
    return new Intl.NumberFormat(lang, { notation: 'compact', maximumFractionDigits: 1 }).format(value)
  }
  return new Intl.NumberFormat(lang, { maximumFractionDigits: Math.abs(value) >= 100 ? 0 : 1 }).format(value)
}

export function buildChoroplethData(areaCollection, rows, metricKey, { dark = false, lang = 'zh-CN', unit = '' } = {}) {
  const features = areaCollection?.features
  if (!Array.isArray(features) || !Array.isArray(rows) || !rows.length) return null
  const byName = new Map()
  for (const row of rows) {
    if (!row?.name) continue
    byName.set(row.name, byName.has(row.name) || !Number.isFinite(row[metricKey]) ? null : row[metricKey])
  }
  const values = [...byName.values()].filter(Number.isFinite)
  if (!values.length) return null
  const min = Math.min(...values), max = Math.max(...values)
  const span = max - min
  const palette = dark ? PALETTES.dark : PALETTES.light
  const out = []
  for (const feature of features) {
    const p = feature?.properties
    if (p?.Object !== 'District' || !p.Name) continue
    const val = byName.get(p.Name)
    const hasVal = Number.isFinite(val)
    const bin = !hasVal ? -1 : span <= 1e-9 ? 2 : Math.min(4, Math.max(0, Math.floor(((val - min) / span) * 5)))
    const color = hasVal ? palette[bin] : (dark ? '#253840' : '#d8dfdc')
    const text = hasVal ? `${p.Name}\n${formatCompact(val, lang)}${unit}` : p.Name
    out.push({
      type: 'Feature',
      geometry: feature.geometry,
      properties: { name: p.Name, _choroVal: hasVal ? val : null, _choroBin: bin, _choroColor: color, _choroLabel: text },
    })
  }
  if (!out.length) return null
  return {
    collection: { type: 'FeatureCollection', features: out },
    min,
    max,
    palette,
    count: values.length,
  }
}

let activeState = null
let legendEl = null
let cachedAreas = null
let listenersAttached = false

function ensureLegend() {
  if (legendEl && legendEl.isConnected) return legendEl
  legendEl = el('div', 'sk-choro-legend')
  legendEl.hidden = true
  legendEl.setAttribute('role', 'region')
  document.body.append(legendEl)
  return legendEl
}

export function clearChoropleth(map = window.skylensMap) {
  if (map) {
    for (const id of [LABEL_ID, LINE_ID, FILL_ID]) {
      if (map.getLayer(id)) map.removeLayer(id)
    }
    if (map.getSource(SOURCE_ID)) map.removeSource(SOURCE_ID)
  }
  activeState = null
  if (legendEl) legendEl.hidden = true
  window.dispatchEvent(new CustomEvent('atlas:choropleth', { detail: { metric: null } }))
}

export function activeChoroplethMetric() {
  return activeState?.metricKey ?? null
}

export function choroplethLegend(){
  if (!activeState) return null
  const {metric,result}=activeState
  const lang=document.documentElement.lang||'zh-CN'
  const unit=t(...metric.unit)
  const label=value=>formatCompact(value,lang)+unit
  const single=result.min===result.max
  return {title:t(...metric.label), colors:single?[result.palette[2]]:result.palette,
    ticks:single?[label(result.min)]:Array.from({length:6},(_,i)=>label(result.min+(result.max-result.min)*i/5)),
    missing:result.collection.features.some(f=>f.properties._choroBin<0) ? (isDark()?'#253840':'#d8dfdc') : null}
}
function renderLegend() {
  const box = ensureLegend()
  if (!activeState) { box.hidden = true; return }
  const { metric, result } = activeState
  const lang = document.documentElement.lang || 'zh-CN'
  const unit = t(...metric.unit)
  box.replaceChildren()
  const head = el('div', 'sk-choro-head')
  head.append(
    el('strong', null, t('分区专题 · ', 'Choropleth · ', '주제도 · ') + t(...metric.label)),
    button('×', () => clearChoropleth(), 'sk-choro-close'),
  )
  head.lastChild.setAttribute('aria-label', t('关闭专题图', 'Hide choropleth', '주제도 닫기'))
  const ramp = el('div', 'sk-choro-swatches')
  for (const color of choroplethLegend().colors) {
    const sw = el('i')
    sw.style.background = color
    ramp.append(sw)
  }
  const ticks = el('div', 'sk-choro-ticks')
  ticks.append(
    el('span', null, formatCompact(result.min, lang) + unit),
    el('span', null, result.count + t(' 个区', ' districts', '개 지역')),
    el('span', null, formatCompact(result.max, lang) + unit),
  )
  box.append(head, ramp, ticks)
  box.hidden = false
}

function mountLayers(map, result) {
  const dark = isDark()
  if (map.getSource(SOURCE_ID)) {
    map.getSource(SOURCE_ID).setData(result.collection)
  } else {
    map.addSource(SOURCE_ID, { type: 'geojson', data: result.collection })
  }
  const before = map.getLayersOrder?.().find(id => map.getLayer(id)?.type === 'symbol')
    ?? map.getStyle().layers.find(layer => layer.type === 'symbol')?.id
  if (!map.getLayer(FILL_ID)) {
    map.addLayer({
      id: FILL_ID,
      type: 'fill',
      source: SOURCE_ID,
      paint: {
        'fill-color': ['get', '_choroColor'],
        'fill-opacity': dark ? 0.48 : 0.56,
      },
    }, before)
  } else {
    map.setPaintProperty(FILL_ID, 'fill-opacity', dark ? 0.48 : 0.56)
  }
  if (!map.getLayer(LINE_ID)) {
    map.addLayer({
      id: LINE_ID,
      type: 'line',
      source: SOURCE_ID,
      paint: {
        'line-color': dark ? '#7ee4cc' : '#0f5c52',
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.4, 15, 2.4],
        'line-opacity': dark ? 0.82 : 0.78,
      },
    }, before)
  } else {
    map.setPaintProperty(LINE_ID, 'line-color', dark ? '#7ee4cc' : '#0f5c52')
  }
  if (!map.getLayer(LABEL_ID)) {
    map.addLayer({
      id: LABEL_ID,
      type: 'symbol',
      source: SOURCE_ID,
      layout: {
        'text-field': ['get', '_choroLabel'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 10, 11.5, 14, 13.5],
        'text-font': ['Noto Sans Regular'],
        'text-allow-overlap': false,
        'text-padding': 6,
      },
      paint: {
        'text-color': dark ? '#ebfaf6' : '#0e332f',
        'text-halo-color': dark ? 'rgba(14,28,34,0.92)' : 'rgba(255,254,250,0.92)',
        'text-halo-width': 1.8,
      },
    })
  } else {
    map.setPaintProperty(LABEL_ID, 'text-color', dark ? '#ebfaf6' : '#0e332f')
    map.setPaintProperty(LABEL_ID, 'text-halo-color', dark ? 'rgba(14,28,34,0.92)' : 'rgba(255,254,250,0.92)')
  }
}

export async function applyChoropleth({ map = window.skylensMap, root, rows, metricKey }) {
  if (!map || !metricKey) { clearChoropleth(map); return false }
  const metric = CHOROPLETH_METRICS.find(m => m.key === metricKey)
  if (!metric) return false
  if (!cachedAreas) {
    const live = await map.getSource('area')?.getData?.().catch(() => null)
    cachedAreas = live?.type === 'FeatureCollection' ? live : await readSnapshot(root, 'GeoJSON/Area_Boundary.json')
  }
  const lang = document.documentElement.lang || 'zh-CN'
  const result = buildChoroplethData(cachedAreas, rows, metricKey, { dark: isDark(), lang, unit: t(...metric.unit) })
  if (!result) return false
  activeState = { map, root, rows, metricKey, metric, result }
  mountLayers(map, result)
  renderLegend()
  if (!listenersAttached) {
    listenersAttached = true
    const refresh = () => {
      if (!activeState) return
      const next = buildChoroplethData(cachedAreas, activeState.rows, activeState.metricKey, {
        dark: isDark(), lang: document.documentElement.lang || 'zh-CN', unit: t(...activeState.metric.unit),
      })
      if (!next) return
      activeState.result = next
      mountLayers(activeState.map, next)
      renderLegend()
    }
    window.addEventListener('atlas:theme', refresh)
    new MutationObserver(refresh).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
  }
  window.dispatchEvent(new CustomEvent('atlas:choropleth', { detail: { metric: metricKey } }))
  return true
}
