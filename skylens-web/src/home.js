'use strict'
const $ = selector => document.querySelector(selector)
let uiLang = 'zh'
try { uiLang = localStorage.getItem('skylens-web-lang') === 'en' ? 'en' : 'zh' } catch {}
const L = (zh, en) => uiLang === 'en' ? en : zh
const el = (tag,text,css) => {
  const node = document.createElement(tag)
  if (css) node.className = css
  if (text) node.textContent = text
  return node
}
const size = bytes => (bytes / 1048576).toFixed(1)+' MiB'
const time = date => new Date(date).toLocaleString(uiLang === 'en' ? 'en-US' : 'zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})
let active, deferred, enabled = false, unsupported = '', pendingDemoOpen = false
let demoRequest = 0
const DEMO_ID = 'd0e3a71a50000301'
const savedMessage = () => L('地图已保存在本机。请重新加载离线资源后再打开地图。', 'Map saved locally. Reload offline assets to open it.')
const waitingMessage = () => L('导入成功。地图资源正在准备，完成后即可打开。', 'Imported. Preparing offline viewer assets…')

function applyLang() {
  document.documentElement.lang = uiLang === 'en' ? 'en' : 'zh-CN'
  if ($('#lang-btn')) $('#lang-btn').textContent = uiLang === 'en' ? '中文' : 'EN'
  if ($('#help')) $('#help').textContent = L('使用帮助', 'Help')
  if ($('#install')) $('#install').textContent = L('安装应用', 'Install')
  if ($('#hero-tag')) $('#hero-tag').innerHTML = L('v0.3.0 &nbsp; / &nbsp; 离线地图', 'v0.3.0 &nbsp; / &nbsp; Offline Maps')
  if ($('#hero-title')) $('#hero-title').textContent = L('我的地图库', 'My Map Library')
  if ($('#pick-text')) $('#pick-text').textContent = L('导入地图', 'Import ZIP')
  if ($('#try-demo')) $('#try-demo').textContent = L('体验示例城市', 'Try Demo City')
  if ($('#try-demo-empty')) $('#try-demo-empty').textContent = L('✨ 一键体验示例城市', '✨ Try Demo City')
  if ($('#empty-title')) $('#empty-title').textContent = L('把第一座城市带到这里', 'Bring your first city here')
  if ($('#empty-p1')) $('#empty-p1').textContent = L('在游戏中用 SKYLENS Atlas 导出快照，将 ZIP 保存到手机，点击「导入地图」或把 ZIP 拖到这里。', 'Export a snapshot with SKYLENS Atlas in-game, then click Import ZIP or drop the archive here.')
  if ($('#empty-p2')) $('#empty-p2').textContent = L('支持旧版完整快照和新版轻量 ZIP；也可以先体验内置示范城市。', 'Supports Full & Lite ZIP archives, or explore the built-in showcase city right away.')
  if ($('#tools input')) $('#tools input').placeholder = L('搜索城市或快照编号', 'Search city or snapshot ID')
  if ($('#tools select')) {
    const opts = $('#tools select').options
    if (opts[0]) opts[0].textContent = L('最近使用', 'Recent')
    if (opts[1]) opts[1].textContent = L('导出时间', 'Exported')
    if (opts[2]) opts[2].textContent = L('城市名称', 'Name')
    if (opts[3]) opts[3].textContent = L('占用空间', 'Size')
  }
  if ($('#file-help summary')) $('#file-help summary').textContent = L('没有弹出文件选择窗口？', 'File picker did not open?')
  if ($('#retry')) $('#retry').textContent = L('重新加载', 'Reload')
  if ($('#cancel')) $('#cancel').textContent = L('取消', 'Cancel')
  const foot = $('footer')
  if (foot) foot.textContent = L('快照仅保存在当前浏览器。清理网站数据或关闭无痕窗口后可能需要重新导入，请保留原始 ZIP。', 'Snapshots are stored locally in this browser only. Keep your original ZIP files if you clear site data or use private browsing.')
  if (enabled) {
    cacheTitle.textContent = L('可离线使用', 'Ready for offline use')
    cacheHint.textContent = L('地图组件已就绪，可以打开本机地图。', 'Viewer assets cached. You can open local maps offline.')
  }
}
function notice(text='',error=false) {
  $('#notice').textContent = text
  $('#notice').hidden = !text
  $('#notice').classList.toggle('error',error)
}
function action(city,remove) {
  const dialog = $('#action'), input = dialog.querySelector('input')
  dialog.returnValue = ''
  const edition = city.lite ? '轻量版' : '完整版'
  dialog.querySelector('h2').textContent = remove ? '删除本地地图（'+edition+'）？' : '重命名地图（'+edition+'）'
  dialog.querySelector('p').textContent = remove ? '将移除「'+city.name+'」和它的浏览位置。原始 ZIP 不受影响。' : '只更改当前浏览器里显示的名称。'
  input.hidden = remove
  input.value = city.name
  dialog.querySelector('[value=cancel]').onclick = () => dialog.close()
  dialog.onclose = async () => {
    if (dialog.returnValue !== 'ok') return
    try {
      if (remove) await AtlasDB.remove(city.id)
      else if (input.value.trim()) await AtlasDB.update(city.id,{name:input.value.trim()})
      await render()
    } catch { notice('操作未完成，请检查浏览器的存储权限后重试。',true) }
  }
  dialog.showModal()
  if (!remove) input.select()
}
function card(city,variants) {
  const article = el('article'), link = el('a'), info = el('div',null,'info')
  link.href = './viewer.html?city='+city.id
  link.onclick = event => {
    if (enabled) return
    event.preventDefault()
    if (offlineCard.dataset.state === 'loading') offlineTick()
    $('#connection').scrollIntoView({block:'nearest'})
  }
  const cover = el('div',null,'cover')
  const preview = city.preview || variants.find(item => item.preview)?.preview
  if (preview) {
    const img = el('img'); img.alt = ''; img.src = preview; cover.append(img)
  }
  const tags = [city.lite ? L('轻量', 'Lite') : L('完整', 'Full'),city.height && '3D',city.terrain && L('地形', 'Terrain'),city.traffic && L('路况', 'Traffic')]
  cover.append(el('span',tags.filter(Boolean).join(' · '),'badge'))
  info.append(el('h2',city.name),el('p',(city.time ? time(city.time) : L('导入于 ','Imported ')+time(city.imported))+' · '+L('本地 ','Local ')+size(city.bytes)))
  const fmt = n => Number.isFinite(n) ? n.toLocaleString(uiLang === 'en' ? 'en-US' : 'zh-CN') : '—'
  info.append(el('div',L('建筑 ','Buildings ')+fmt(city.buildings)+'　 '+L('道路 ','Roads ')+fmt(city.roads),'stats'))
  link.append(cover,info)
  const pin = el('button',city.pinned ? '★' : '☆','pin')
  pin.setAttribute('aria-label',L('置顶 ','Pin ')+city.name)
  pin.setAttribute('aria-pressed',String(!!city.pinned))
  pin.onclick = async () => { await AtlasDB.update(city.id,{pinned:!city.pinned}); await render() }
  const actions = el('div',null,'actions')
  const open = el('button',city.camera ? L('继续浏览 →','Resume →') : L('打开地图 →','Open map →'),'open')
  open.onclick = () => link.click()
  const rename = el('button',L('重命名','Rename')), remove = el('button',L('删除','Delete'),'danger')
  rename.onclick = () => action(city,false)
  remove.onclick = () => action(city,true)
  actions.append(open,rename,remove)
  article.append(link,pin)
  if (variants.length > 1) {
    const switcher = el('div',null,'editions')
    switcher.setAttribute('role','group')
    switcher.setAttribute('aria-label','选择快照版本')
    for (const v of variants) {
      const button = el('button',(v.lite ? '轻量' : '完整')+' · '+size(v.bytes))
      button.setAttribute('aria-pressed',String(v.id === city.id))
      button.onclick = async () => {
        selected.set(variants[0].id,v.id)
        await render()
        document.getElementById('edition-'+v.id)?.focus({preventScroll:true})
      }
      button.id = 'edition-'+v.id
      switcher.append(button)
    }
    article.append(switcher)
  }
  article.append(actions)
  return article
}
const selected = new Map()
let renderId = 0
async function render() {
  const ticket = ++renderId
  const all = await AtlasDB.list()
  const groups = await AtlasDB.groups(all)
  if (ticket !== renderId) return
  $('#empty').hidden = !!all.length
  $('#tools').hidden = !all.length
  const count = groups.length + L(' 份快照',' snapshot(s)') + (groups.length === all.length ? '' : ' · ' + all.length + L(' 个版本',' editions'))
  $('#summary').textContent = all.length ? count + L(' · 本地 ',' · Local ') + size(all.reduce((n,c) => n+c.bytes,0)) : L('在此设备上浏览城市快照','Explore Cities: Skylines II snapshots offline on this device')
  const q = $('#tools input').value.toLowerCase().trim()
  const field = $('#tools select').value
  const latest = c => Math.max(c.last || 0,c.imported)
  const rows = []
  for (const variants of groups) {
    const match = variants.filter(c => [c.name,c.id,c.sourceId].some(v => v?.toLowerCase().includes(q)))
    if (!match.length) continue
    const key = variants[0].id
    const city = variants.find(c => c.id === selected.get(key)) ||
      match.reduce((a,b) => latest(a) >= latest(b) ? a : b)
    const score = field === 'bytes' ? variants.reduce((n,c) => n+c.bytes,0) :
      Math.max(...variants.map(c => field === 'recent' ? latest(c) : c.time || 0))
    rows.push({ city, variants, score, pinned:variants.some(c => !!c.pinned) })
  }
  rows.sort((a,b) => Number(b.pinned)-Number(a.pinned) ||
    (field === 'name' ? a.city.name.localeCompare(b.city.name,'zh-CN') : b.score-a.score))
  $('#grid').replaceChildren(...rows.map(row => card(row.city,row.variants)))
  if (!rows.length && all.length) $('#grid').append(el('p','没有匹配的城市。'))
}
const inputs = [$('#file'),$('#file-alt')]
function busy(value) {
  for (const input of inputs) input.disabled = value
  $('#pick').classList.toggle('busy',value)
  $('#retry').disabled = value
}
const offlineCard = $('#connection')
const cacheTitle = $('#ready')
const cacheHint = $('#cache-hint')
const cacheMeter = $('#cache-meter')
const bootTime = performance.now()
let completed = 0, total = 0, lastWrite = bootTime, cacheTimer, service
const layers = {
  'manifest.json':'快照清单', 'water-mask.png':'水域轮廓',
  'Building_Boundary.json':'建筑轮廓', 'Network_Centerline.json':'道路和轨道',
  'Area_Boundary.json':'行政区边界', 'Route_Centerline.json':'公交线路',
  'POI_Location.json':'兴趣点', 'Zoning_Boundary.json':'用地分区',
  'Network_Boundary.json':'道路轮廓', 'Elevation.tif':'地形高程',
  'Building_Heights.json':'建筑高度', 'Subway_Station_Entrances.json':'地铁出入口',
  'Road_Turns.json':'路口转向', 'Road_Traffic.json':'道路拥堵',
  'DistrictEconomy.json':'分区经济', 'CityStatistics.json':'城市统计'
}
function elapsedText(start) {
  const secs = Math.floor((performance.now()-start)/1000)
  return [Math.floor(secs/60),secs%60].map(n=>String(n).padStart(2,'0')).join(':')
}
function offlineTick() {
  const now = performance.now()
  $('#cache-time').textContent = elapsedText(bootTime)
  const stalled = now-lastWrite > 18000
  const disconnected = navigator.onLine === false
  $('#retry').hidden = !stalled && !disconnected
  const hint = disconnected ? '网络已断开。请联网后重新加载，已保存的地图会保留。' :
    stalled ? '下载还没完成。网络较慢时可能需要多等一会儿，若进度不再变化可重新加载。' :
    completed && completed === total ? '文件已下载，正在启用离线查看。请保持页面打开。' :
    '现在就能选择 ZIP，下载完成后即可打开地图。请保持页面打开。'
  if (cacheHint.textContent !== hint) cacheHint.textContent = hint
}
function cacheProgress(event) {
  const data = event.data
  if (enabled || unsupported || offlineCard.dataset.state === 'failed' ||
      data?.type !== 'atlas-cache' || event.source?.scriptURL !== new URL('./sw.js',location.href).href) return
  if (data.state === 'space') { cacheFailure('可用空间不足。请释放设备空间后重试，保留本站的地图数据。'); return }
  if (data.state === 'failed') { cacheFailure('文件下载未完成。请检查网络连接后重新加载。'); return }
  if (!Number.isSafeInteger(data.total) || data.total <= 0 || !Number.isSafeInteger(data.completed) ||
      data.completed < completed || data.completed > data.total) return
  if (data.completed > completed) lastWrite = performance.now()
  completed = data.completed
  total = data.total
  const title = completed === total ? '正在启用离线查看' : '正在下载离线资源'
  if (cacheTitle.textContent !== title) cacheTitle.textContent = title
  const percent = Math.floor(100*completed/total)
  $('#cache-percent').textContent = percent+'%'
  $('#cache-count').textContent = '已下载 '+completed+' / '+total+' 个文件'
  cacheMeter.setAttribute('aria-valuemax',total)
  cacheMeter.setAttribute('aria-valuenow',completed)
  cacheMeter.setAttribute('aria-valuetext',$('#cache-count').textContent)
  cacheMeter.classList.toggle('pending',completed === 0)
  cacheMeter.firstElementChild.style.width = completed ? percent+'%' : ''
  offlineTick()
}
function stopCacheTimer() {
  clearInterval(cacheTimer)
  $('#cache-body').hidden = true
  $('#cache-percent').hidden = true
  service?.removeEventListener('message',cacheProgress)
}
function cacheFailure(message) {
  if (enabled || offlineCard.dataset.state === 'failed') return
  stopCacheTimer()
  offlineCard.dataset.state = 'failed'
  cacheTitle.textContent = unsupported ? '暂时无法查看地图' : '离线资源未就绪'
  cacheHint.textContent = message
  if ($('#notice').textContent === waitingMessage()) notice(savedMessage())
  $('#retry').hidden = false
}
function cacheReady() {
  enabled = true
  stopCacheTimer()
  offlineCard.dataset.state = 'ready'
  $('#retry').hidden = true
  cacheTitle.className = 'ready ok'
  cacheTitle.textContent = L('可离线使用', 'Ready for offline use')
  cacheHint.textContent = L('地图组件已就绪，可以打开本机地图。', 'Viewer assets cached. You can open local maps offline.')
  if ([waitingMessage(),savedMessage()].includes($('#notice').textContent)) notice(L('导入成功，点击城市卡片即可查看。', 'Imported! Click any city card to open.'))
  openDemoIfReady()
}
function openDemoIfReady() {
  if (!pendingDemoOpen || !enabled || active) return
  pendingDemoOpen = false
  location.href = './viewer.html?city=' + DEMO_ID
}
function load(file, demo = false) {
  if (!file || active) return
  if (!demo) ++demoRequest
  pendingDemoOpen = false
  if (unsupported) { notice(unsupported,true); return }
  if (!file.size) { notice('文件为空或无法读取，请先把地图 ZIP 保存到手机的下载目录。',true); return }
  let worker
  try { worker = new Worker('./import-worker.js') }
  catch { notice('无法启动导入组件，请使用系统浏览器并允许网站存储。',true); return }
  notice()
  active = worker
  busy(true)
  $('.progress').hidden = false
  $('#cancel').disabled = false
  $('#step').textContent = '正在检查 '+file.name+'…'
  const meter = $('progress'), detail = $('#import-size')
  meter.removeAttribute('value')
  detail.textContent = 'ZIP · '+size(file.size)
  const started = performance.now()
  let updated = started
  function tick() {
    $('#import-time').textContent = elapsedText(started)
    $('#import-help').hidden = performance.now()-updated < 20000
  }
  tick()
  const timer = setInterval(tick,1000)
  function finish(message,error=false) {
    if (active !== worker) return
    clearInterval(timer)
    worker.terminate()
    active = null
    $('.progress').hidden = true
    busy(false)
    notice(message,error)
    $('#tools input').value = ''
    selected.clear()
    render().catch(() => notice('无法读取地图库，请检查网站存储权限。',true))
  }
  $('#cancel').onclick = () => finish('已取消导入。')
  worker.onerror = () => finish('导入器启动失败，请检查网络或换用系统浏览器。',true)
  worker.onmessageerror = () => finish('没有收到文件数据，请将 ZIP 保存到手机后重试。',true)
  worker.onmessage = ({data}) => {
    if (active !== worker) return
    updated = performance.now()
    $('#import-help').hidden = true
    if (data.error) finish(data.error,true)
    else if (data.duplicate) {
      finish(L('这份快照已在地图库中，原来的名称和浏览位置已保留。', 'This snapshot is already in your library.'))
      if (demo && (data.done || data.duplicate) === DEMO_ID) { pendingDemoOpen = true; openDemoIfReady() }
    }
    else if (data.done) {
      finish(enabled ? L('导入成功，点击城市卡片即可查看。', 'Imported! Click any city card to open.') : offlineCard.dataset.state === 'failed' ? savedMessage() : waitingMessage())
      navigator.storage?.persist?.().catch(() => {})
      if (demo && (data.done || data.duplicate) === DEMO_ID) { pendingDemoOpen = true; openDemoIfReady() }
    } else if (data.saving) {
      $('#step').textContent = '正在保存到本机…'
      meter.removeAttribute('value')
      detail.textContent = '地图校验完成'
      $('#cancel').disabled = true
    } else {
      const name = data.key.split('/').pop()
      $('#step').textContent = '正在校验 '+(layers[name] || name)
      meter.value = 100 * (data.total ? data.checked/data.total : data.at/data.count)
      detail.textContent = '校验 '+Math.floor(meter.value)+'% · 第 '+(data.at+1)+'/'+data.count+' 项'
    }
  }
  try { worker.postMessage(file) }
  catch { finish('无法读取该文件，请将 ZIP 保存到手机的下载目录后重新选择。',true) }
}
function choose(input) {
  const file = input.files?.[0]
  if (!file) return
  $('#file-help').open = false
  load(file)
  input.value = ''
}
for (const input of inputs) {
  // Some mobile file providers notify via input before change. Resetting
  // the control in choose() also lets a user immediately retry the same ZIP.
  input.addEventListener('input',() => choose(input))
  input.addEventListener('change',() => choose(input))
  input.addEventListener('cancel',() => notice('未选择文件。可重新点击「导入地图」。'))
}
$('#copy-link').onclick = async () => {
  const url = new URL('./',location.href).href
  try {
    await navigator.clipboard.writeText(url)
    $('#copy-link').textContent = '网址已复制'
  } catch {
    const field = $('#page-url')
    field.hidden = false
    field.value = url
    field.select()
    $('#copy-link').textContent = '长按下方网址复制'
  }
}
$('#retry').onclick = () => { if (!active) location.reload() }
$('#help').onclick = () => $('#guide').showModal()
$('#lang-btn')?.addEventListener('click', () => {
  uiLang = uiLang === 'en' ? 'zh' : 'en'
  try { localStorage.setItem('skylens-web-lang', uiLang) } catch {}
  applyLang()
  render().catch(() => {})
})
async function launchDemo() {
  if (active) return
  if (unsupported) { notice(unsupported, true); return }
  const request = ++demoRequest
  pendingDemoOpen = false
  try {
    const existing = await AtlasDB.get(DEMO_ID)
    if (request !== demoRequest || active) return
    if (existing) {
      if (enabled) { location.href = './viewer.html?city=' + DEMO_ID; return }
      pendingDemoOpen = true
      notice(waitingMessage())
      return
    }
    notice(L('正在加载内置示范城市「海湾新城」…', 'Loading showcase city "Harborview"…'))
    const res = await fetch('./demo/harborview-demo.zip')
    if (!res.ok) throw Error('HTTP ' + res.status)
    const blob = await res.blob()
    const file = new File([blob], 'Harborview-Demo.zip', { type: 'application/zip' })
    if (request === demoRequest && !active) load(file, true)
  } catch (err) {
    if (request !== demoRequest) return
    pendingDemoOpen = false
    notice(L('无法加载示例城市：', 'Could not load demo city: ') + (err?.message || err), true)
  }
}
$('#try-demo')?.addEventListener('click', launchDemo)
$('#try-demo-empty')?.addEventListener('click', launchDemo)
applyLang()
$('#tools input').oninput = () => { selected.clear(); render() }
$('#tools select').onchange = render
window.addEventListener('dragover',e => { e.preventDefault(); document.body.classList.add('drag') })
window.addEventListener('dragleave',() => document.body.classList.remove('drag'))
window.addEventListener('drop',e => { e.preventDefault(); document.body.classList.remove('drag'); load(e.dataTransfer.files[0]) })
window.addEventListener('pageshow',() => { if (enabled) render() })
window.addEventListener('beforeinstallprompt',e => { e.preventDefault(); deferred=e; $('#install').hidden=false })
$('#install').onclick = async () => { await deferred.prompt(); $('#install').hidden=true }
async function start() {
  if (!window.isSecureContext || !('serviceWorker' in navigator)) {
    unsupported = '当前页面无法使用离线服务，请用手机系统浏览器通过 HTTPS 打开网址。'
  } else if (!window.indexedDB || !window.Worker || !window.TransformStream || !window.WritableStream || !window.AtlasDB) {
    unsupported = '浏览器缺少本地存储或导入组件，请在新版系统浏览器中打开。'
  } else if (!document.createElement('canvas').getContext('webgl2')) {
    unsupported = '当前浏览器无法启用 WebGL 2，请换用支持 3D 图形的系统浏览器。'
  }
  if (unsupported) { $('#file-help').open = true; throw Error(unsupported) }

  // ZIP selection and IndexedDB import do not depend on the offline cache.
  // Only opening the viewer needs an active service worker for snapshot URLs.
  render().catch(() => notice('地图库读取失败，请确认浏览器允许网站存储。',true))
  // The first install runs before this tab has a controller. Subscribe before
  // register(), then ask a running install to replay its latest counters.
  service = navigator.serviceWorker
  service.addEventListener('message',cacheProgress)
  const reg = await service.register('./sw.js',{updateViaCache:'none'})
  const changed = () => {
    if (reg.waiting && reg.active && enabled) {
      cacheHint.textContent = '新版已下载。关闭本站所有页面，再打开即可更新。'
    }
  }
  function track() {
    const worker = reg.installing
    if (!worker) return
    worker.addEventListener('statechange',() => {
      if (worker.state === 'redundant' && !reg.active && !reg.waiting && !reg.installing)
        cacheFailure('离线资源下载失败，请检查网络后重新加载。')
      changed()
    })
    if (!enabled) {
      try { worker.postMessage({type:'atlas-cache-status'}) } catch {}
    }
  }
  track()
  reg.addEventListener('updatefound',track)
  await service.ready
  if (!service.controller) await new Promise(resolve => {
    const check = () => {
      if (service.controller) { service.removeEventListener('controllerchange',check); resolve() }
    }
    service.addEventListener('controllerchange',check)
    check()
  })
  cacheReady()
  changed()
}
offlineTick()
cacheTimer = setInterval(offlineTick,1000)
start().catch(() => cacheFailure(unsupported || '离线服务无法启动，请检查网络或使用系统浏览器重新打开。'))
// The user may have chosen a file before the deferred scripts finished loading.
for (const input of inputs) choose(input)
