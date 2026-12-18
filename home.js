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
let active, deferred, enabled = false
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
function load(file) {
  if (!enabled || !file || active) return
  notice()
  const worker = new Worker('./import-worker.js')
  active = worker
  $('.progress').hidden = false
  $('#cancel').disabled = false
  $('#pick').disabled = true
  $('#step').textContent = '正在检查 ZIP…'
  $('progress').value = 0
  function finish(message,error=false) {
    if (active !== worker) return
    worker.terminate()
    active = null
    $('.progress').hidden = true
    $('#pick').disabled = false
    notice(message,error)
    $('#tools input').value = ''
    selected.clear()
    render()
  }
  $('#cancel').onclick = () => finish('已取消导入。')
  worker.onerror = () => finish('导入器启动失败，请使用最新版系统浏览器。',true)
  worker.onmessage = ({data}) => {
    if (data.error) finish(data.error,true)
    else if (data.duplicate) finish('这份快照已在地图库中，原来的名称和浏览位置已保留。')
    else if (data.done) {
      finish('导入成功，点击城市卡片即可查看。')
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
  worker.postMessage(file)
}
$('#help').onclick = () => $('#guide').showModal()
$('#pick').onclick = () => $('#file').click()
$('#file').onchange = e => {load(e.target.files[0]); e.target.value = ''}
$('#tools input').oninput = () => { selected.clear(); render() }
$('#tools select').onchange = render
window.addEventListener('dragover',e => { e.preventDefault(); document.body.classList.add('drag') })
window.addEventListener('dragleave',() => document.body.classList.remove('drag'))
window.addEventListener('drop',e => { e.preventDefault(); document.body.classList.remove('drag'); load(e.dataTransfer.files[0]) })
window.addEventListener('pageshow',() => { if (enabled) render() })
window.addEventListener('beforeinstallprompt',e => { e.preventDefault(); deferred=e; $('#install').hidden=false })
$('#install').onclick = async () => { await deferred.prompt(); $('#install').hidden=true }
async function start() {
  if (!window.isSecureContext || !navigator.serviceWorker) throw Error('请通过 HTTPS 或本机 localhost 打开网站，并允许使用网站存储。')
  if (!window.indexedDB || !window.TransformStream || !document.createElement('canvas').getContext('webgl2'))
    throw Error('当前浏览器缺少本地存储、数据流或 WebGL 2 支持，请换用新版系统浏览器。')
  const reg = await navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'})
  const changed = () => {
    if (reg.waiting && reg.active) $('#ready').textContent = '已下载新版，关闭所有页面后更新'
  }
  reg.addEventListener('updatefound',() => reg.installing?.addEventListener('statechange',changed))
  await Promise.race([navigator.serviceWorker.ready,new Promise((_,fail) => setTimeout(() => fail(Error('离线资源准备超时，请检查连接并刷新。')),45000))])
  await render()
  enabled = true
  $('#pick').disabled = false
  $('#ready').className = 'ready ok'
  $('#ready').textContent = '可离线使用'
  changed()
}
start().catch(e => { $('#ready').textContent = '暂时无法使用'; notice(e.message,true) })
