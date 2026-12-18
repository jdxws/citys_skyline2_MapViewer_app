'use strict'
const $ = selector => document.querySelector(selector)
const el = (tag,text,css) => {
  const node = document.createElement(tag)
  if (css) node.className = css
  if (text) node.textContent = text
  return node
}
const size = bytes => (bytes / 1048576).toFixed(1)+' MiB'
const time = date => new Date(date).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})
let active, deferred, enabled = false, unsupported = ''
const waitingMessage = '导入成功。地图资源正在准备，完成后即可打开。'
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
    if (remove) await AtlasDB.remove(city.id)
    else if (input.value.trim()) await AtlasDB.update(city.id,{name:input.value.trim()})
    await render()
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
    if ($('#connection').hidden) connection('地图资源正在下载，请等顶部显示「可离线使用」后再打开。')
    $('#connection').scrollIntoView({block:'nearest'})
  }
  const cover = el('div',null,'cover')
  const preview = city.preview || variants.find(item => item.preview)?.preview
  if (preview) {
    const img = el('img'); img.alt = ''; img.src = preview; cover.append(img)
  }
  const tags = [city.lite ? '轻量' : '完整',city.height && '3D',city.terrain && '地形',city.traffic && '路况']
  cover.append(el('span',tags.filter(Boolean).join(' · '),'badge'))
  info.append(el('h2',city.name),el('p',(city.time ? time(city.time) : '导入于 '+time(city.imported))+' · 本地 '+size(city.bytes)))
  const fmt = n => Number.isFinite(n) ? n.toLocaleString('zh-CN') : '—'
  info.append(el('div','建筑 '+fmt(city.buildings)+'　 道路 '+fmt(city.roads),'stats'))
  link.append(cover,info)
  const pin = el('button',city.pinned ? '★' : '☆','pin')
  pin.setAttribute('aria-label','置顶 '+city.name)
  pin.setAttribute('aria-pressed',String(!!city.pinned))
  pin.onclick = async () => { await AtlasDB.update(city.id,{pinned:!city.pinned}); await render() }
  const actions = el('div',null,'actions')
  const open = el('button',city.camera ? '继续浏览 →' : '打开地图 →','open')
  open.onclick = () => link.click()
  const rename = el('button','重命名'), remove = el('button','删除','danger')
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
  const count = groups.length + ' 份快照' + (groups.length === all.length ? '' : ' · ' + all.length + ' 个版本')
  $('#summary').textContent = all.length ? count + ' · 本地 ' + size(all.reduce((n,c) => n+c.bytes,0)) : '在此设备上浏览城市快照'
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
function connection(text='') {
  $('#connection span').textContent = text
  $('#connection').hidden = !text
}
function load(file) {
  if (!file || active) return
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
  $('progress').value = 0
  let timer
  function watchdog() {
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (active === worker) $('#step').textContent = '导入较慢，请保持页面打开。可先尝试轻量 ZIP。'
    },20000)
  }
  function finish(message,error=false) {
    if (active !== worker) return
    clearTimeout(timer)
    worker.terminate()
    active = null
    $('.progress').hidden = true
    busy(false)
    notice(message,error)
    $('#tools input').value = ''
    selected.clear()
    render().catch(() => connection('无法读取地图库，请检查网站存储权限。'))
  }
  $('#cancel').onclick = () => finish('已取消导入。')
  worker.onerror = () => finish('导入器启动失败，请检查网络或换用系统浏览器。',true)
  worker.onmessageerror = () => finish('没有收到文件数据，请将 ZIP 保存到手机后重试。',true)
  worker.onmessage = ({data}) => {
    if (active !== worker) return
    watchdog()
    if (data.error) finish(data.error,true)
    else if (data.duplicate) finish('这份快照已在地图库中，原来的名称和浏览位置已保留。')
    else if (data.done) {
      finish(enabled ? '导入成功，点击城市卡片即可查看。' : waitingMessage)
      navigator.storage?.persist?.().catch(() => {})
    } else if (data.saving) {
      $('#step').textContent = '正在保存到本机…'
      $('progress').value = 96
      $('#cancel').disabled = true
    } else {
      $('#step').textContent = '正在校验 '+data.key.split('/').pop()
      $('progress').value = 2+data.at/data.count*93
    }
  }
  watchdog()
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
$('#tools input').oninput = () => { selected.clear(); render() }
$('#tools select').onchange = render
window.addEventListener('dragover',e => { e.preventDefault(); document.body.classList.add('drag') })
window.addEventListener('dragleave',() => document.body.classList.remove('drag'))
window.addEventListener('drop',e => { e.preventDefault(); document.body.classList.remove('drag'); load(e.dataTransfer.files[0]) })
window.addEventListener('pageshow',() => { if (enabled) render() })
window.addEventListener('beforeinstallprompt',e => { e.preventDefault(); deferred=e; $('#install').hidden=false })
$('#install').onclick = async () => { await deferred.prompt(); $('#install').hidden=true }
async function start() {
  if (!window.isSecureContext || !navigator.serviceWorker) {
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
  const service = navigator.serviceWorker
  const reg = await service.register('./sw.js',{updateViaCache:'none'})
  const changed = () => {
    if (reg.waiting && reg.active) $('#ready').textContent = '已下载新版，关闭所有页面后更新'
    if (!reg.active && !reg.waiting && !reg.installing && !enabled) {
      connection('离线资源下载失败，请确认网络可用后重新加载。')
    }
  }
  function track() { reg.installing?.addEventListener('statechange',changed) }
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
  enabled = true
  connection()
  $('#ready').className = 'ready ok'
  $('#ready').textContent = '可离线使用'
  if ($('#notice').textContent === waitingMessage) notice('导入成功，点击城市卡片即可查看。')
  changed()
}
const slow = setTimeout(() => {
  if (!enabled && $('#connection').hidden)
    connection('离线资源还在下载，可以先导入 ZIP。若长时间未完成，请检查网络后重新加载。')
},12000)
start().catch(() => {
  $('#ready').textContent = '暂时无法查看地图'
  connection(unsupported || '离线服务无法启动，请检查网络或使用系统浏览器重新打开。')
}).finally(() => clearTimeout(slow))
$('#boot').hidden = true
// The user may have chosen a file before the deferred scripts finished loading.
for (const input of inputs) choose(input)
