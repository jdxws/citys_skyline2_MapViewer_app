import { choroplethLegend } from './atlas-choropleth.mjs'
import { pickExtent } from './print-picker.mjs'
import { sizeFor, exportLimit } from './print-layout.mjs'
import { GROUPS, routeKey, isSubway, validateSize } from './export-model.mjs'
import { snapshotSession, readSnapshot, renderMap, renderMetro, saveExport } from './export-renderer.mjs'

const ICON_EXPORT = '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3.2v9.2"/><path d="m6.5 9.2 3.5 3.5 3.5-3.5"/><path d="M3.5 14.2v1.6a1.2 1.2 0 0 0 1.2 1.2h10.6a1.2 1.2 0 0 0 1.2-1.2v-1.6"/></svg>'

const element = (tag, text, className) => { const node = document.createElement(tag); if (text) node.textContent = text; if (className) node.className = className; return node }
const langCode = () => (document.documentElement.lang || 'zh').split('-')[0]
const L = (zh, en, ko) => ({ zh, en, ko })[langCode()] ?? en

const groupLabels = {
  terrain: ['地形设色与等高线', 'Terrain & contours', '지형 및 등고선'],
  water: ['水体', 'Water', '수역'],
  parks: ['公园与绿地', 'Parks & green space', '공원 및 녹지'],
  buildings: ['建筑', 'Buildings', '건물'],
  roads: ['道路', 'Roads', '도로'],
  traffic: ['道路拥堵（快照）', 'Traffic (snapshot)', '도로 혼잡도 (스냅샷)'],
  tracks: ['铁路轨道', 'Rail tracks', '철도'],
  paths: ['步道', 'Paths', '보행로'],
  waterways: ['航道', 'Waterways', '수로'],
  districts: ['行政区', 'Districts', '행정구역'],
  pois: ['设施图标', 'POI icons', '시설 아이콘'],
  stops: ['交通站点', 'Transit stops', '대중교통 정류장'],
  labels: ['文字标注', 'Labels', '텍스트 라벨'],
}
const modeLabels = {
  Bus: ['公交', 'Bus', '버스'],
  Train: ['火车', 'Train', '기차'],
  Tram: ['有轨电车', 'Tram', '트램'],
  Subway: ['地铁', 'Subway', '지하철'],
  Ship: ['船舶', 'Ship', '선박'],
  Ferry: ['渡轮', 'Ferry', '페리'],
  Airplane: ['航空', 'Airplane', '항공'],
}

function ensureDock() {
  let dock = document.getElementById('sk-map-dock')
  if (!dock) {
    dock = document.createElement('div')
    dock.id = 'sk-map-dock'
    dock.className = 'sk-map-dock'
    dock.setAttribute('role', 'toolbar')
    document.body.append(dock)
  }
  return dock
}

const trigger = element('button', '', 'sk-export-trigger sk-export-action')
trigger.type = 'button'; trigger.disabled = !window.skylensMap
const triggerIcon = element('span', '', 'sk-btn-ico')
triggerIcon.setAttribute('aria-hidden', 'true')
triggerIcon.innerHTML = ICON_EXPORT
const triggerLabel = element('span', '', 'sk-btn-label')
const triggerShort = element('span', '', 'sk-btn-short')
triggerShort.setAttribute('aria-hidden', 'true')
trigger.append(triggerIcon, triggerLabel, triggerShort)
const updateTriggerLabel = () => {
  const full = L('导出图片', 'Export', '내보내기')
  const short = L('导出', 'Export', '저장')
  triggerLabel.textContent = full
  triggerShort.textContent = short
  trigger.setAttribute('aria-label', full)
  trigger.title = full
}
updateTriggerLabel()
new MutationObserver(updateTriggerLabel).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
window.addEventListener('skylens:map-ready', () => { trigger.disabled = false })
ensureDock().append(trigger)
let current = null

async function openExport() {
  if (current) return
  const dialog = element('dialog', '', 'sk-export-dialog')
  dialog.innerHTML = `
    <header><div class="sk-export-title"><h2>${L('导出地图', 'Export map', '지도 내보내기')}</h2><p class="sk-export-sub">${L('本地离线生成', 'Rendered offline on this device', '오프라인 로컬 생성')}</p></div><button type="button" data-action="close" aria-label="${L('关闭导出面板', 'Close export dialog', '내보내기 닫기')}">×</button></header>
    <div class="sk-export-body"><form class="sk-export-options">
      <div class="sk-export-group">
        <label>${L('导出内容', 'Content', '내보낼 항목')}<select name="kind"><option value="map">${L('城市地图', 'City map', '도시 지도')}</option><option value="metro">${L('地铁线路示意图', 'Subway diagram', '지하철 노선도')}</option></select></label>
        <label>${L('长边像素', 'Long edge (px)', '긴 변 픽셀')}<select name="preset"><option>1024</option><option selected>2048</option><option>4096</option><option>8192</option><option value="custom">${L('自定义', 'Custom', '사용자 지정')}</option></select></label>
        <label data-custom hidden>${L('边长（像素）', 'Size (px)', '크기 (px)')}<input name="size" type="number" min="256" max="8192" step="1" value="2048"></label>
      </div>
      <div data-map>
        <label>${L('导出范围', 'Extent', '내보낼 범위')}<select name="extent"><option value="view">${L('当前视野（完整包含）', 'Current view', '현재 화면')}</option><option value="region">${L('框选矩形区域', 'Select rectangle', '사각형 영역 선택')}</option><option value="city">${L('全城道路范围', 'Entire city', '도시 전체')}</option><option value="3d">${L('当前 3D 视角', 'Current 3D view', '현재 3D 시점')}</option></select></label>
        <div data-selection hidden><button type="button" data-action="crop">${L('在地图上框选', 'Select area on map', '지도에서 영역 선택')}</button><p class="sk-export-hint" data-area></p></div>
        <label>${L('画布比例', 'Aspect ratio', '화면 비율')}<select name="mapAspect"><option value="square">${L('1:1 · 正方形', '1:1 · Square', '1:1 · 정사각형')}</option><option>4:3</option><option>16:9</option><option>9:16</option><option value="a4">${L('A4 · 竖版', 'A4 · Portrait', 'A4 · 세로')}</option><option value="a4-wide">${L('A4 · 横版', 'A4 · Landscape', 'A4 · 가로')}</option><option value="custom">${L('自定义宽高比', 'Custom ratio', '사용자 지정 비율')}</option></select></label>
        <div data-ratio hidden><input name="ratioW" type="number" value="5" min="1" step="any" aria-label="${L('宽度比例', 'Width ratio', '가로 비율')}"> × <input name="ratioH" type="number" value="4" min="1" step="any" aria-label="${L('高度比例', 'Height ratio', '세로 비율')}"></div>
        <p class="sk-export-hint" data-pixels></p>
        <label>${L('地图标题', 'Map title', '지도 제목')}<input name="mapTitle" type="text" placeholder="${L('可填写城市名称', 'Optional city name', '도시 이름 입력 (선택)')}" maxlength="60"></label>
        <label>${L('背景', 'Background', '배경')}<select name="paper"><option value="original">${L('沿用当前底色', 'Use current basemap', '현재 배경 유지')}</option><option value="color">${L('自定义颜色', 'Custom color', '사용자 지정 색상')}</option><option value="clear">${L('透明 PNG', 'Transparent PNG', '투명 PNG')}</option></select></label>
        <label data-color hidden>${L('选择底色', 'Color', '배경색')} <input type="color" name="paperColor" value="#f4efe1"></label>
        <p class="sk-export-hint" data-clear hidden>${L('透明仅移除地图底色。需要镂空时，可同时关闭地形、水体等填充图层。', 'Transparency removes only the map canvas color. Hide terrain or water for full cutout.', '투명 배경은 기본 배경색만 제거합니다. 필요 시 지형/수역 레이어를 꺼 주세요.')}</p>
        <div class="sk-export-checks">
          <label class="sk-export-check"><input type="checkbox" name="north">${L('指北针', 'North arrow', '방위표')}</label>
          <label class="sk-export-check"><input type="checkbox" name="scale">${L('比例尺', 'Scale bar', '축척 막대')}</label>
          <label class="sk-export-check"><input type="checkbox" name="mapLegend">${L('地图图例', 'Map legend', '지도 범례')}</label>
          <label class="sk-export-check"><input type="checkbox" name="timestamp">${L('导出时间', 'Timestamp', '내보낸 시각')}</label>
        </div>
        <fieldset><legend>${L('地图图层', 'Map layers', '지도 레이어')}</legend><div class="sk-export-checks" data-groups></div></fieldset>
      </div>
      <div data-metro hidden>
      <label>${L('图名', 'Diagram title', '노선도 제목')}<input type="text" name="metroTitle" maxlength="40" placeholder="${L('轨道交通示意图', 'Subway network diagram', '지하철 노선도')}"></label>
      <label>${L('图面风格', 'Style', '스타일')}<select name="metroTheme"><option value="paper">${L('晴昼 · 浅色', 'Daylight · Light', '주간 · 밝게')}</option><option value="night">${L('夜行 · 深色', 'Night · Dark', '야간 · 어둡게')}</option></select></label>
      <label>${L('画布比例', 'Aspect ratio', '화면 비율')}<select name="aspect"><option value="auto">${L('适应线路图', 'Fit diagram', '노선도에 맞춤')}</option><option value="square">${L('1:1 · 正方形', '1:1 · Square', '1:1 · 정사각형')}</option><option>4:3</option><option>16:9</option><option>9:16</option><option value="a4">${L('A4 · 竖版', 'A4 · Portrait', 'A4 · 세로')}</option><option value="a4-wide">${L('A4 · 横版', 'A4 · Landscape', 'A4 · 가로')}</option></select></label>
      <label>${L('文件格式', 'Format', '파일 형식')}<select name="format"><option value="png">${L('PNG 图片', 'PNG image', 'PNG 이미지')}</option><option value="svg">${L('SVG 矢量图', 'SVG vector', 'SVG 벡터')}</option></select></label>
      <label>${L('布局质量', 'Layout quality', '배치 품질')}<select name="quality"><option value="standard">${L('标准（更快）', 'Standard (faster)', '표준 (빠름)')}</option><option value="detailed">${L('精细', 'Detailed', '정밀')}</option></select></label>
      <label>${L('布局种子', 'Layout seed', '배치 시드')}<input name="seed" type="number" min="0" max="4294967295" step="1" value="1"></label>
      <label class="sk-export-check"><input name="metroBackground" type="checkbox" checked>${L('显示陆地、地形与水系底图', 'Show land, terrain & water backdrop', '지형 및 수계 배경 표시')}</label>
      <label class="sk-export-check"><input name="labels" type="checkbox" checked>${L('显示站名', 'Show station names', '역 이름 표시')}</label>
      <p class="sk-export-hint">${L('同名站会合并。示意图不按实际比例绘制，点击预览可放大查看。', 'Same-name stations are merged. Not to scale; click the preview to zoom.', '같은 이름의 역은 병합됩니다. 축척과 다르며 미리보기를 눌러 확대할 수 있습니다.')}</p></div>
      <fieldset><legend>${L('导出线路', 'Transit routes', '대중교통 노선')}</legend><div class="sk-export-line-actions"><button type="button" data-action="all">${L('全选', 'Select all', '모두 선택')}</button><button type="button" data-action="none">${L('全不选', 'Clear all', '선택 해제')}</button></div><div data-routes class="sk-export-routes">${L('正在读取线路…', 'Loading routes…', '노선 불러오는 중…')}</div></fieldset>
      <label class="sk-export-check"><input name="legend" type="checkbox" checked>${L('显示线路图例', 'Show route legend', '노선 범례 표시')}</label>
      <p class="sk-export-hint" data-limit></p>
    </form><section class="sk-export-preview" aria-label="${L('导出预览', 'Export preview', '내보내기 미리보기')}"><div class="sk-export-empty">${L('生成预览后，可检查图片并保存。', 'Generate a preview to inspect and save.', '미리보기를 생성한 후 저장할 수 있습니다.')}</div><img hidden alt="${L('即将保存的导出图片', 'Exported map preview', '내보낼 지도 미리보기')}"><p data-status role="status" aria-live="polite"></p></section></div>
    <footer><button type="button" data-action="cancel" hidden>${L('取消生成', 'Cancel', '취소')}</button><button type="button" data-action="generate" class="sk-export-primary">${L('生成预览', 'Generate preview', '미리보기 생성')}</button><button type="button" data-action="save" disabled>${L('保存图片…', 'Save image…', '이미지 저장…')}</button></footer>`
  document.body.append(dialog); current = dialog
  const form = dialog.querySelector('form'), field = name => form.elements.namedItem(name)
  if (document.documentElement.dataset.atlasTheme === 'dark') field('metroTheme').value = 'night'
  field('extent').querySelector('[value="3d"]').hidden = window.skylensMap.getPitch() === 0
  const button = action => dialog.querySelector(`[data-action="${action}"]`)
  const status = dialog.querySelector('[data-status]'), img = dialog.querySelector('img')
  const message = text => { status.textContent = text }
  let result, previewUrl, controller, routes = [], saving = false, loading = true
  const clearPreview = () => { result = null; button('save').disabled = true; img.hidden = true; img.removeAttribute('src'); if (previewUrl) URL.revokeObjectURL(previewUrl); previewUrl = null; dialog.querySelector('.sk-export-empty').hidden = false }
  const busy = value => { button('generate').disabled = value || loading; button('save').disabled = value || !result; button('cancel').hidden = !value; for (const input of form.querySelectorAll('input,select,button')) input.disabled = value }
  const close = () => { if (saving) return; controller?.abort(); clearPreview(); dialog.close(); dialog.remove(); current = null; trigger.focus() }
  let selectedBounds
  const ratio=()=>Number(field('ratioW').value)/Number(field('ratioH').value)
  const isMetro=()=>field('kind').value==='metro'
  function limit(){
    return exportLimit({mobile:!!window.SkylensFiles||matchMedia('(pointer:coarse)').matches,
      memory:navigator.deviceMemory,svg:isMetro()&&field('format').value==='svg'})
  }
  function syncForm(){
    const update=(name,show)=>{dialog.querySelector('[data-'+name+']').hidden=!show}
    update('selection',field('extent').value==='region')
    update('ratio',field('mapAspect').value==='custom')
    update('color',field('paper').value==='color')
    update('clear',field('paper').value==='clear')
    const max=limit()
    field('size').max=max
    for(const opt of field('preset').options)opt.disabled=Number(opt.value)>max
    if(Number(field('preset').value)>max){
      field('preset').value=String(max)
      field('size').value=String(max)
    }
    const readout=dialog.querySelector('[data-pixels]')
    try{
      const {width,height}=sizeFor(validateSize(field('size').value,max),field('mapAspect').value,ratio())
      readout.textContent=width+' × '+height+' px · PNG'
    }catch(error){readout.textContent=error.message}
    dialog.querySelector('[data-limit]').textContent=max===8192
      ? L('尺寸按长边计算。大图需要更多内存，建议先用 1024 或 2048 预览。', 'Measured along the long edge. Preview at 1024 or 2048 px before high-res exports.', '긴 변 기준 픽셀입니다. 고해상도 전에 1024 또는 2048px로 먼저 확인하세요.')
      : L('此设备的 PNG 长边上限为 '+max+' px。大城市建议先选 1024 或 2048，地铁矢量图可选 SVG。', 'Device PNG limit is '+max+' px on the long edge. Use 1024/2048 px for large cities, or SVG for subway diagrams.', '이 기기의 PNG 최대 크기는 '+max+'px입니다. 대도시는 1024/2048px 또는 SVG를 권장합니다.')
  }
  button('crop').onclick=()=>{
    pickExtent(window.skylensMap,dialog,bounds=>{
      if(!bounds)return
      selectedBounds=bounds
      button('crop').textContent=L('重新框选', 'Reselect area', '영역 다시 선택')
      dialog.querySelector('[data-area]').textContent=L('已选区域 · 以正北朝上完整包含所选范围', 'Area selected · north-up extent covering selection', '영역 선택됨 · 북쪽 기준 전체 포함')
      clearPreview();message(L('范围已更新，请生成预览。', 'Extent updated. Generate a new preview.', '범위가 변경되었습니다. 미리보기를 다시 생성하세요.'))
    })
  }
  syncForm()
  button('close').onclick = close
  dialog.addEventListener('cancel', event => { event.preventDefault(); close() })
  button('cancel').onclick = () => controller?.abort()
  const defaults = new Set(['water', 'parks', 'buildings', 'roads', 'tracks', 'paths', 'pois', 'labels'])
  const topography = window.skylensMap.getLayer('skylens-topography')
  if (topography) defaults.add('terrain')
  const traffic = window.skylensMap.getLayer('skylens-traffic-overview')
  if (traffic) defaults.add('traffic')
  if (window.skylensMap.getLayer('skylens-choropleth-fill')) defaults.add('districts')
  for (const key of GROUPS) {
    if ((key === 'terrain' && !topography) || (key === 'traffic' && !traffic)) continue
    const label = element('label', '', 'sk-export-check'), input = document.createElement('input')
    input.type = 'checkbox'; input.name = 'groups'; input.value = key; input.checked = defaults.has(key)
    label.append(input, document.createTextNode(L(...groupLabels[key]))); dialog.querySelector('[data-groups]').append(label)
  }
  const renderRoutes = () => {
    const root = dialog.querySelector('[data-routes]'); root.replaceChildren()
    const shown = routes.filter(f => field('kind').value !== 'metro' || isSubway(f))
    for (const f of shown) {
      const p = f.properties, label = element('label', '', 'sk-export-check'), input = document.createElement('input')
      input.type = 'checkbox'; input.name = 'routes'; input.value = routeKey(p); input.checked = field('kind').value === 'metro'
      const swatch = element('span', '', 'sk-export-swatch'); swatch.style.backgroundColor = /^#[0-9a-f]{6}$/i.test(p.Color) ? p.Color : '#667d73'
      const modeName = modeLabels[p.Transport] ? L(...modeLabels[p.Transport]) : p.Transport
      label.append(input, swatch, document.createTextNode(`${modeName} · ${p.Name || p.Route}`)); root.append(label)
    }
    if (!shown.length) root.textContent = field('kind').value === 'metro'
      ? L('这份快照没有地铁线路。', 'No subway lines in this snapshot.', '이 스냅샷에는 지하철 노선이 없습니다.')
      : L('这份快照没有可导出的线路。', 'No exportable transit lines in this snapshot.', '내보낼 수 있는 대중교통 노선이 없습니다.')
  }
  for (const action of ['all', 'none']) button(action).onclick = () => { for (const input of form.querySelectorAll('input[name="routes"]')) input.checked = action === 'all'; clearPreview() }
  form.addEventListener('submit', event => event.preventDefault())
  form.addEventListener('change', event => {
    if (event.target.name === 'kind') {
      const metro = field('kind').value === 'metro'
      dialog.querySelector('[data-map]').hidden = metro; dialog.querySelector('[data-metro]').hidden = !metro
      renderRoutes()
    }
    if (event.target.name === 'preset') {
      dialog.querySelector('[data-custom]').hidden = field('preset').value !== 'custom'
      if (field('preset').value !== 'custom') field('size').value = field('preset').value
    }
    syncForm()
    clearPreview(); message(L('选项已更新，请重新生成预览。', 'Options updated. Generate a new preview.', '설정이 변경되었습니다. 미리보기를 다시 생성하세요.'))
  })
  img.onclick = () => {
    if (!result) return
    const zoom = img.classList.toggle('sk-metro-zoom')
    if (zoom) {
      const frame = img.parentElement
      frame.scrollLeft = (frame.scrollWidth - frame.clientWidth) / 2
      frame.scrollTop = (frame.scrollHeight - frame.clientHeight) / 2
    }
  }
  form.addEventListener('input', () => { syncForm(); img.classList.remove('sk-metro-zoom'); clearPreview() })
  button('generate').onclick = async () => {
    controller = new AbortController(); clearPreview(); busy(true)
    try {
      const options = { size: validateSize(field('size').value,limit()), extent: field('extent').value,
        ratio: ratio(), bounds: selectedBounds, mapTitle: field('mapTitle').value.trim(),
        paper: field('paper').value, paperColor: field('paperColor').value, north: field('north').checked,
        scale: field('scale').checked, timestamp: field('timestamp').checked, mapLegend: field('mapLegend').checked, thematic: choroplethLegend(),
        lang: langCode(), dark: document.documentElement.dataset.atlasTheme === 'dark',
        perspective: field('extent').value === '3d', format: field('format').value,
        background: field('metroBackground').checked, title: field('metroTitle').value.trim(), theme: field('metroTheme').value, aspect: isMetro()?field('aspect').value:field('mapAspect').value,
        quality: field('quality').value, seed: Number(field('seed').value), labels: field('labels').checked, legend: field('legend').checked,
        groups: [...form.querySelectorAll('[name="groups"]:checked')].map(n => n.value), routeKeys: [...form.querySelectorAll('[name="routes"]:checked')].map(n => n.value) }
      if (isMetro() && (!Number.isInteger(options.seed) || options.seed < 0 || options.seed > 4294967295)) {
        throw new Error(L('布局种子须为 0–4294967295 的整数', 'Seed must be an integer between 0 and 4294967295.', '시드는 0–4294967295 사이의 정수여야 합니다.'))
      }
      result = await (field('kind').value === 'metro' ? renderMetro : renderMap)(options, { signal: controller.signal, progress: message })
      if (!dialog.isConnected) return
      img.classList.toggle('sk-alpha',!isMetro()&&options.paper==='clear')
      previewUrl = URL.createObjectURL(result.blob); img.src = previewUrl; img.hidden = false
      img.classList.remove('sk-metro-zoom')
      img.onload = () => { if(result)img.scrollIntoView({block:'nearest'}) }
      dialog.querySelector('.sk-export-empty').hidden = true
      const readyNote = L('预览即为将要保存的图片。', 'Preview matches the image that will be saved.', '미리보기가 저장될 이미지입니다.')
      message(`${result.width} × ${result.height} · ${(result.blob.size / 1048576).toFixed(2)} MB${result.warnings.length ? '\n' + result.warnings.join('\n') : '\n' + readyNote}`)
    } catch (error) {
      message(error.name === 'AbortError'
        ? L('已取消生成。', 'Export canceled.', '생성이 취소되었습니다.')
        : L(`导出失败：${error.message}`, `Export failed: ${error.message}`, `내보내기 실패: ${error.message}`))
    }
    finally { controller = null; busy(false) }
  }
  button('save').onclick = async () => {
    if (!result || saving) return
    saving = true; busy(true); button('cancel').hidden = true; message(L('请选择保存位置…', 'Choose save location…', '저장 위치를 선택하세요…'))
    try {
      const response = await saveExport(result, `SKYLENS-Atlas-${field('kind').value}-${result.width}.${result.extension}`)
      message(response.canceled
        ? L('已取消保存，可以重新选择位置。', 'Save canceled. You can choose another location.', '저장이 취소되었습니다.')
        : L('图片已保存。', 'Image saved.', '이미지가 저장되었습니다.'))
    }
    catch (error) { message(L(`保存失败：${error.message}`, `Save failed: ${error.message}`, `저장 실패: ${error.message}`)) }
    finally { saving = false; busy(false) }
  }
  dialog.showModal(); button('generate').disabled = true
  try {
    const { root } = await snapshotSession()
    const [collection, manifest] = await Promise.all([
      readSnapshot(root, 'GeoJSON/Route_Centerline.json'),
      readSnapshot(root, 'manifest.json').catch(() => null),
    ])
    if (manifest?.cityName && !field('mapTitle').value) field('mapTitle').value = String(manifest.cityName).slice(0, 60)
    const keys = new Set()
    routes = collection.features.filter(f => {
      if (!f.properties?.Transport || f.geometry?.type !== 'LineString') return false
      const key = routeKey(f.properties); if (keys.has(key)) return false; keys.add(key); return true
    })
    renderRoutes()
  } catch (error) {
    dialog.querySelector('[data-routes]').textContent = error.message
    message(L('线路数据不可用，仍可导出地图底图。', 'Transit route data unavailable; basemap export is still available.', '노선 데이터를 불러올 수 없지만 기본 지도는 내보낼 수 있습니다.'))
  }
  finally { loading = false; button('generate').disabled = false }
}
trigger.onclick = openExport
// A small reusable browser API, also used by the export integration checks.
window.skylensExport = { open: openExport, renderMap, renderMetro, save: saveExport }
