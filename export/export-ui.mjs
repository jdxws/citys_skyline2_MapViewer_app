import { pickExtent } from './print-picker.mjs'
import { sizeFor, exportLimit } from './print-layout.mjs'
import { GROUPS, routeKey, isSubway, validateSize } from './export-model.mjs'
import { snapshotSession, readSnapshot, renderMap, renderMetro, saveExport } from './export-renderer.mjs'

const labels = { terrain: '地形设色与等高线', water: '水体', parks: '公园与绿地', buildings: '建筑', roads: '道路', traffic: '道路拥堵（快照）', tracks: '铁路轨道', paths: '步道', waterways: '航道', districts: '行政区', pois: '设施图标', stops: '交通站点', labels: '文字标注' }
const modes = { Bus: '公交', Train: '火车', Tram: '有轨电车', Subway: '地铁', Ship: '船舶', Ferry: '渡轮', Airplane: '航空' }
const ICON_EXPORT = '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3.2v9.2"/><path d="m6.5 9.2 3.5 3.5 3.5-3.5"/><path d="M3.5 14.2v1.6a1.2 1.2 0 0 0 1.2 1.2h10.6a1.2 1.2 0 0 0 1.2-1.2v-1.6"/></svg>'

const element = (tag, text, className) => { const node = document.createElement(tag); if (text) node.textContent = text; if (className) node.className = className; return node }
const langCode = () => (document.documentElement.lang || 'zh').split('-')[0]
const localized = (zh, en, ko) => ({ zh, en, ko })[langCode()] ?? en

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
trigger.append(triggerIcon, triggerLabel, triggerShort)
const updateTriggerLabel = () => {
  const full = localized('导出图片', 'Export', '내보내기')
  const short = localized('导出', 'Export', '저장')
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
    <header><div class="sk-export-title"><h2>导出地图</h2><p class="sk-export-sub">本地离线生成</p></div><button type="button" data-action="close" aria-label="关闭导出面板">×</button></header>
    <div class="sk-export-body"><form class="sk-export-options">
      <div class="sk-export-group">
        <label>导出内容<select name="kind"><option value="map">城市地图</option><option value="metro">地铁线路示意图</option></select></label>
        <label>长边像素<select name="preset"><option>1024</option><option selected>2048</option><option>4096</option><option>8192</option><option value="custom">自定义</option></select></label>
        <label data-custom hidden>边长（像素）<input name="size" type="number" min="256" max="8192" step="1" value="2048"></label>
      </div>
      <div data-map>
        <label>导出范围<select name="extent"><option value="view">当前视野（完整包含）</option><option value="region">框选矩形区域</option><option value="city">全城道路范围</option><option value="3d">当前 3D 视角</option></select></label>
        <div data-selection hidden><button type="button" data-action="crop">在地图上框选</button><p class="sk-export-hint" data-area></p></div>
        <label>画布比例<select name="mapAspect"><option value="square">1:1 · 正方形</option><option>4:3</option><option>16:9</option><option>9:16</option><option value="a4">A4 · 竖版</option><option value="a4-wide">A4 · 横版</option><option value="custom">自定义宽高比</option></select></label>
        <div data-ratio hidden><input name="ratioW" type="number" value="5" min="1" step="any" aria-label="宽度比例"> × <input name="ratioH" type="number" value="4" min="1" step="any" aria-label="高度比例"></div>
        <p class="sk-export-hint" data-pixels></p>
        <label>地图标题<input name="mapTitle" type="text" placeholder="可填写城市名称" maxlength="60"></label>
        <label>背景<select name="paper"><option value="original">沿用当前底色</option><option value="color">自定义颜色</option><option value="clear">透明 PNG</option></select></label>
        <label data-color hidden>选择底色 <input type="color" name="paperColor" value="#f4efe1"></label>
        <p class="sk-export-hint" data-clear hidden>透明仅移除地图底色。需要镂空时，可同时关闭地形、水体等填充图层。</p>
        <div class="sk-export-checks">
          <label class="sk-export-check"><input type="checkbox" name="north">指北针</label>
          <label class="sk-export-check"><input type="checkbox" name="scale">比例尺</label>
          <label class="sk-export-check"><input type="checkbox" name="mapLegend">地图图例</label>
          <label class="sk-export-check"><input type="checkbox" name="timestamp">导出时间</label>
        </div>
        <fieldset><legend>地图图层</legend><div class="sk-export-checks" data-groups></div></fieldset>
      </div>
      <div data-metro hidden>
      <label>图名<input type="text" name="metroTitle" maxlength="40" placeholder="轨道交通示意图"></label>
      <label>图面风格<select name="metroTheme"><option value="paper">晴昼 · 浅色</option><option value="night">夜行 · 深色</option></select></label>
      <label>画布比例<select name="aspect"><option value="auto">适应线路图</option><option value="square">1:1 · 正方形</option><option>4:3</option><option>16:9</option><option>9:16</option><option value="a4">A4 · 竖版</option><option value="a4-wide">A4 · 横版</option></select></label>
      <label>文件格式<select name="format"><option value="png">PNG 图片</option><option value="svg">SVG 矢量图</option></select></label>
      <label>布局质量<select name="quality"><option value="standard">标准（更快）</option><option value="detailed">精细</option></select></label>
      <label>布局种子<input name="seed" type="number" min="0" max="4294967295" step="1" value="1"></label>
      <label class="sk-export-check"><input name="metroBackground" type="checkbox" checked>显示陆地、地形与水系底图</label>
      <label class="sk-export-check"><input name="labels" type="checkbox" checked>显示站名</label>
      <p class="sk-export-hint">同名站会合并。示意图不按实际比例绘制，点击预览可放大查看。</p></div>
      <fieldset><legend>导出线路</legend><div class="sk-export-line-actions"><button type="button" data-action="all">全选</button><button type="button" data-action="none">全不选</button></div><div data-routes class="sk-export-routes">正在读取线路…</div></fieldset>
      <label class="sk-export-check"><input name="legend" type="checkbox" checked>显示线路图例</label>
      <p class="sk-export-hint" data-limit></p>
    </form><section class="sk-export-preview" aria-label="导出预览"><div class="sk-export-empty">生成预览后，可检查图片并保存。</div><img hidden alt="即将保存的导出图片"><p data-status role="status" aria-live="polite"></p></section></div>
    <footer><button type="button" data-action="cancel" hidden>取消生成</button><button type="button" data-action="generate" class="sk-export-primary">生成预览</button><button type="button" data-action="save" disabled>保存图片…</button></footer>`
  document.body.append(dialog); current = dialog
  const form = dialog.querySelector('form'), field = name => form.elements.namedItem(name)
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
    dialog.querySelector('[data-limit]').textContent=max===8192?'尺寸按长边计算。大图需要更多内存，建议先用 1024 或 2048 预览。':'此设备的 PNG 长边上限为 '+max+' px。大城市建议先选 1024 或 2048，地铁矢量图可选 SVG。'
  }
  button('crop').onclick=()=>{
    pickExtent(window.skylensMap,dialog,bounds=>{
      if(!bounds)return
      selectedBounds=bounds
      button('crop').textContent='重新框选'
      dialog.querySelector('[data-area]').textContent='已选区域 · 以正北朝上完整包含所选范围'
      clearPreview();message('范围已更新，请生成预览。')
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
  for (const key of GROUPS) {
    if ((key === 'terrain' && !topography) || (key === 'traffic' && !traffic)) continue
    const label = element('label', '', 'sk-export-check'), input = document.createElement('input')
    input.type = 'checkbox'; input.name = 'groups'; input.value = key; input.checked = defaults.has(key)
    label.append(input, document.createTextNode(labels[key])); dialog.querySelector('[data-groups]').append(label)
  }
  const renderRoutes = () => {
    const root = dialog.querySelector('[data-routes]'); root.replaceChildren()
    const shown = routes.filter(f => field('kind').value !== 'metro' || isSubway(f))
    for (const f of shown) {
      const p = f.properties, label = element('label', '', 'sk-export-check'), input = document.createElement('input')
      input.type = 'checkbox'; input.name = 'routes'; input.value = routeKey(p); input.checked = field('kind').value === 'metro'
      const swatch = element('span', '', 'sk-export-swatch'); swatch.style.backgroundColor = /^#[0-9a-f]{6}$/i.test(p.Color) ? p.Color : '#667d73'
      label.append(input, swatch, document.createTextNode(`${modes[p.Transport] || p.Transport} · ${p.Name || p.Route}`)); root.append(label)
    }
    if (!shown.length) root.textContent = field('kind').value === 'metro' ? '这份快照没有地铁线路。' : '这份快照没有可导出的线路。'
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
    clearPreview(); message('选项已更新，请重新生成预览。')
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
        scale: field('scale').checked, timestamp: field('timestamp').checked, mapLegend: field('mapLegend').checked,
        perspective: field('extent').value === '3d', format: field('format').value,
        background: field('metroBackground').checked, title: field('metroTitle').value.trim(), theme: field('metroTheme').value, aspect: isMetro()?field('aspect').value:field('mapAspect').value,
        quality: field('quality').value, seed: Number(field('seed').value), labels: field('labels').checked, legend: field('legend').checked,
        groups: [...form.querySelectorAll('[name="groups"]:checked')].map(n => n.value), routeKeys: [...form.querySelectorAll('[name="routes"]:checked')].map(n => n.value) }
      if (isMetro() && (!Number.isInteger(options.seed) || options.seed < 0 || options.seed > 4294967295)) throw new Error('布局种子须为 0–4294967295 的整数')
      result = await (field('kind').value === 'metro' ? renderMetro : renderMap)(options, { signal: controller.signal, progress: message })
      if (!dialog.isConnected) return
      img.classList.toggle('sk-alpha',!isMetro()&&options.paper==='clear')
      previewUrl = URL.createObjectURL(result.blob); img.src = previewUrl; img.hidden = false
      img.classList.remove('sk-metro-zoom')
      img.onload = () => { if(result)img.scrollIntoView({block:'nearest'}) }
      dialog.querySelector('.sk-export-empty').hidden = true
      message(`${result.width} × ${result.height} · ${(result.blob.size / 1048576).toFixed(2)} MB${result.warnings.length ? '\n' + result.warnings.join('\n') : '\n预览即为将要保存的图片。'}`)
    } catch (error) { message(error.name === 'AbortError' ? '已取消生成。' : `导出失败：${error.message}`) }
    finally { controller = null; busy(false) }
  }
  button('save').onclick = async () => {
    if (!result || saving) return
    saving = true; busy(true); button('cancel').hidden = true; message('请选择保存位置…')
    try { const response = await saveExport(result, `SKYLENS-Atlas-${field('kind').value}-${result.width}.${result.extension}`); message(response.canceled ? '已取消保存，可以重新选择位置。' : '图片已保存。') }
    catch (error) { message(`保存失败：${error.message}`) }
    finally { saving = false; busy(false) }
  }
  dialog.showModal(); button('generate').disabled = true
  try {
    const { root } = await snapshotSession()
    const collection = await readSnapshot(root, 'GeoJSON/Route_Centerline.json')
    const keys = new Set()
    routes = collection.features.filter(f => {
      if (!f.properties?.Transport || f.geometry?.type !== 'LineString') return false
      const key = routeKey(f.properties); if (keys.has(key)) return false; keys.add(key); return true
    })
    renderRoutes()
  } catch (error) { dialog.querySelector('[data-routes]').textContent = error.message; message('线路数据不可用，仍可导出地图底图。') }
  finally { loading = false; button('generate').disabled = false }
}
trigger.onclick = openExport
// A small reusable browser API, also used by the export integration checks.
window.skylensExport = { open: openExport, renderMap, renderMetro, save: saveExport }
