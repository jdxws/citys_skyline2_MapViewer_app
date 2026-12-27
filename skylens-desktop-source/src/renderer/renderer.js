'use strict'

const api = window.skylens
const $ = id => document.getElementById(id)

let lang = 'zh'
try { lang = localStorage.getItem('skylens-desktop-lang') === 'en' ? 'en' : 'zh' } catch {}
const L = (zh, en) => lang === 'en' ? en : zh
const numFmt = () => new Intl.NumberFormat(lang === 'en' ? 'en-US' : 'zh-CN')
const dateFmt = () => new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : 'zh-CN', { dateStyle: 'medium', timeStyle: 'short' })

let busy = false
let toastTimer = 0
let libraryDirCache = ''

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return ''
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

function toast(message, isError = false) {
  const el = $('toast')
  el.textContent = message
  el.classList.toggle('error', isError)
  el.classList.remove('hidden')
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => el.classList.add('hidden'), isError ? 9000 : 4500)
}

function applyStaticStrings() {
  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN'
  $('langZh')?.setAttribute('aria-pressed', String(lang === 'zh'))
  $('langEn')?.setAttribute('aria-pressed', String(lang === 'en'))
  document.querySelector('.brand p').textContent = L('离线浏览《城市：天际线 2》城市地图、3D 地形、路线与统计快照', 'Offline viewer for Cities: Skylines II maps, 3D terrain, transit & city statistics')
  $('topPickFolder').textContent = L('导入文件夹…', 'Import folder…')
  $('topPickZip').textContent = L('导入 ZIP…', 'Import ZIP…')
  $('pickFolder').textContent = L('选择文件夹…', 'Choose folder…')
  $('pickZip').textContent = L('选择 ZIP…', 'Choose ZIP…')
  document.querySelector('.drop-copy h2').textContent = L('把地图拖到这里导入', 'Drop maps here to import')
  document.querySelector('.drop-copy p').innerHTML = L(
    '支持快照 <b>.zip</b> 压缩包、<b>exported_files</b> 目录或已构建的 <b>dist</b> 文件夹，可批量拖入并自动整理。',
    'Supports snapshot <b>.zip</b> archives, <b>exported_files</b> folders, or built <b>dist</b> folders.'
  )
  document.querySelector('.section-head h3').textContent = L('我的地图库', 'My Map Library')
  document.querySelector('.section-tip').textContent = L('双击地图卡片可直接打开', 'Double-click any card to open')
  $('query').placeholder = L('搜索地图名称或快照编号', 'Search map name or snapshot ID')
  $('sort').options[0].textContent = L('最近导入', 'Recently imported')
  $('sort').options[1].textContent = L('按名称', 'By name')
  $('sort').options[2].textContent = L('从大到小', 'Largest first')
  $('empty').textContent = L('还没有导入任何地图。把快照拖进上面的区域，或点击按钮开始。', 'No maps imported yet. Drop a snapshot above or click Import to begin.')
  $('changeLibrary').textContent = L('更改存储位置…', 'Change folder…')
  $('progressTitle').textContent = L('正在导入…', 'Importing…')
  document.querySelector('#renameForm h3').textContent = L('重命名地图', 'Rename map')
  document.querySelector('#renameForm [value=cancel]').textContent = L('取消', 'Cancel')
  document.querySelector('#renameForm [value=ok]').textContent = L('保存', 'Save')
  if (libraryDirCache) $('libraryDir').textContent = L(`地图库位置：${libraryDirCache}`, `Library folder: ${libraryDirCache}`)
}

// ------------------------------------------------------------ 进度浮层

function showProgress({ fraction, message }) {
  $('overlay').classList.remove('hidden')
  $('progressMessage').textContent = message ?? ''
  const fill = $('barFill')
  const pct = $('progressPct')
  if (typeof fraction === 'number') {
    const percent = Math.round(Math.min(1, Math.max(0, fraction)) * 100)
    fill.classList.remove('indeterminate')
    fill.style.width = `${percent}%`
    if (pct) pct.textContent = `${percent}%`
  } else {
    fill.classList.add('indeterminate')
    fill.style.width = ''
    if (pct) pct.textContent = ''
  }
}

function hideProgress() {
  $('overlay').classList.add('hidden')
  $('barFill').style.width = '0%'
  const pct = $('progressPct')
  if (pct) pct.textContent = ''
}

// ------------------------------------------------------------ 地图列表

function element(tag, className, text) {
  const el = document.createElement(tag)
  if (className) el.className = className
  if (text !== undefined) el.textContent = text
  return el
}

function statTile(label, value) {
  if (typeof value !== 'number') return null
  const tile = element('div', 'stat-tile')
  tile.append(element('span', '', label), element('b', '', numFmt().format(value)))
  return tile
}

function button(label, className, handler) {
  const el = element('button', `btn small ${className ?? ''}`.trim(), label)
  el.type = 'button'
  el.addEventListener('click', event => { event.stopPropagation(); handler(el) })
  return el
}

const selectedEdition = new Map()

function groupEntries(list) {
  const byKey = new Map()
  for (const item of list) {
    const key = item.sourceId || item.id
    if (!byKey.has(key)) byKey.set(key, [])
    byKey.get(key).push(item)
  }
  return [...byKey.values()].map(variants => {
    variants.sort((a, b) => Number(!!a.lite) - Number(!!b.lite))
    return variants
  })
}

function renderMap(entry, variants) {
  const item = element('article', 'item')

  const cover = element('div', 'item-cover')
  const previewSrc = entry.preview || variants.find(v => v.preview)?.preview
  if (previewSrc) {
    const img = element('img', 'cover-img')
    img.alt = ''
    img.src = previewSrc
    cover.append(img)
  } else {
    cover.append(element('span', 'cover-placeholder', L('打开地图后自动生成路网缩略图', 'Road preview generated on first open')))
  }
  const caps = [entry.lite ? L('轻量', 'Lite') : L('完整', 'Full')]
  if (entry.capabilities?.height) caps.push('3D')
  if (entry.capabilities?.terrain) caps.push(L('地形', 'Terrain'))
  if (entry.capabilities?.traffic) caps.push(L('路况', 'Traffic'))
  cover.append(element('span', 'cap-badge', caps.join(' · ')))

  const pinBtn = element('button', 'pin-btn', entry.pinned ? '★' : '☆')
  pinBtn.type = 'button'
  pinBtn.setAttribute('aria-pressed', String(!!entry.pinned))
  pinBtn.title = entry.pinned ? L('取消置顶', 'Unpin') : L('置顶地图', 'Pin to top')
  pinBtn.addEventListener('click', async event => {
    event.stopPropagation()
    const result = await api.pin(entry.id, !entry.pinned)
    if (result?.error) toast(result.error, true)
    await refresh()
  })
  cover.append(pinBtn)
  item.append(cover)

  const head = element('div', 'item-head')
  const title = element('div', 'item-title')
  const nameSpan = element('span', 'name', entry.name)
  nameSpan.title = entry.name
  title.append(nameSpan)
  if (entry.open) title.append(element('span', 'badge', L('已打开', 'Open')))
  head.append(title)
  const sizeText = formatBytes(entry.bytes)
  if (sizeText) head.append(element('span', 'size-chip', sizeText))
  item.append(head)

  if (variants.length > 1) {
    const sw = element('div', 'edition-switch')
    for (const v of variants) {
      const b = element('button', 'edition-btn', `${v.lite ? L('轻量', 'Lite') : L('完整', 'Full')} · ${formatBytes(v.bytes)}`)
      b.type = 'button'
      b.setAttribute('aria-pressed', String(v.id === entry.id))
      b.addEventListener('click', event => {
        event.stopPropagation()
        selectedEdition.set(variants[0].sourceId || variants[0].id, v.id)
        renderLibrary()
      })
      sw.append(b)
    }
    item.append(sw)
  }

  const stats = element('div', 'item-stats')
  for (const node of [
    statTile(L('建筑', 'Buildings'), entry.stats?.buildings),
    statTile(L('道路', 'Roads'), entry.stats?.roads),
    statTile(L('兴趣点', 'POIs'), entry.stats?.pois),
    statTile(L('线路', 'Routes'), entry.stats?.routes),
  ]) if (node) stats.append(node)
  if (stats.childElementCount) item.append(stats)

  const meta = element('div', 'item-meta')
  const importedText = Number.isFinite(Date.parse(entry.importedAt)) ? dateFmt().format(new Date(entry.importedAt)) : L('未知时间', 'Unknown')
  meta.append(
    element('span', '', L(`导入于 ${importedText}`, `Imported ${importedText}`)),
    element('span', 'item-id', `ID ${entry.id}`),
  )
  item.append(meta)

  const actions = element('div', 'item-actions')
  const openBtn = button(entry.open ? L('切换到窗口', 'Focus window') : L('打开地图', 'Open map'), 'primary', async el => {
    el.disabled = true
    el.textContent = L('正在打开…', 'Opening…')
    const result = await api.open(entry.id)
    if (result.error) toast(result.error, true)
    await refresh()
  })

  const secondary = element('div', 'item-actions-secondary')
  secondary.append(
    button(L('重命名', 'Rename'), 'ghost', async () => {
      const name = await askName(entry.name)
      if (name === null) return
      const result = await api.rename(entry.id, name)
      if (result.error) toast(result.error, true)
      await refresh()
    }),
    button(L('打开目录', 'Folder'), 'ghost', async () => {
      const result = await api.reveal(entry.id)
      if (result.error) toast(result.error, true)
    }),
    button(L('删除', 'Delete'), 'danger', async () => {
      const result = await api.remove(entry.id)
      if (result.error) toast(result.error, true)
      await refresh()
    }),
  )

  actions.append(openBtn, secondary)
  item.append(actions)
  item.addEventListener('dblclick', event => {
    if (!busy && !event.target.closest('button')) openBtn.click()
  })
  return item
}

let entries = [], revision = 0
async function refresh() {
  const request = ++revision
  const maps = await api.list()
  if (request !== revision) return
  entries = maps
  renderLibrary()
}

function renderLibrary() {
  const hasMaps = entries.length > 0
  if (!hasMaps) $('query').value = ''
  const query = $('query').value.trim().toLowerCase()
  const groups = groupEntries(entries).filter(variants =>
    variants.some(m => [m.name, m.cityName, m.id, m.sourceId].some(v => v?.toLowerCase().includes(query)))
  )
  const sortKey = $('sort').value
  const rows = groups.map(variants => {
    const key = variants[0].sourceId || variants[0].id
    const picked = variants.find(v => v.id === selectedEdition.get(key)) || variants[0]
    const pinned = variants.some(v => !!v.pinned)
    const totalBytes = variants.reduce((n, v) => n + (v.bytes || 0), 0)
    const latestImport = variants.reduce((best, v) => String(v.importedAt || '') > best ? String(v.importedAt || '') : best, '')
    return { picked, variants, pinned, totalBytes, latestImport }
  })
  rows.sort((a, b) => Number(b.pinned) - Number(a.pinned) || (
    sortKey === 'name' ? a.picked.name.localeCompare(b.picked.name, lang === 'en' ? 'en' : 'zh-CN')
      : sortKey === 'bytes' ? b.totalBytes - a.totalBytes
        : b.latestImport.localeCompare(a.latestImport)
  ))
  $('list').replaceChildren(...rows.map(r => renderMap(r.picked, r.variants)))
  document.body.classList.toggle('has-maps', hasMaps)
  $('empty').classList.toggle('hidden', hasMaps)
  $('filters').classList.toggle('hidden', !hasMaps)
  $('noMatch').classList.toggle('hidden', !hasMaps || rows.length > 0)
  const count = $('count')
  const size = formatBytes(entries.reduce((n, map) => n + (map.bytes || 0), 0))
  count.textContent = (query ? rows.length + ' / ' : '') + entries.length + L(' 张 · ', ' maps · ') + size
  count.classList.toggle('hidden', !hasMaps)
}

$('query').oninput = $('sort').onchange = renderLibrary
$('clear').onclick = () => {
  $('query').value = ''
  renderLibrary()
  $('query').focus()
}
for (const [id, code] of [['langZh', 'zh'], ['langEn', 'en']]) {
  $(id)?.addEventListener('click', () => {
    lang = code
    try { localStorage.setItem('skylens-desktop-lang', code) } catch {}
    applyStaticStrings()
    renderLibrary()
  })
}

document.addEventListener('keydown', event => {
  if (busy || $('renameDialog').open || !entries.length) return
  if (event.ctrlKey && event.key.toLowerCase() === 'f') {
    event.preventDefault()
    $('query').focus()
    $('query').select()
  }
})

// ------------------------------------------------------------ 重命名

function askName(current) {
  return new Promise(resolve => {
    const dialog = $('renameDialog')
    const input = $('renameInput')
    input.value = current
    dialog.returnValue = ''
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok' ? input.value : null), { once: true })
    dialog.showModal()
    input.select()
  })
}

$('renameInput').addEventListener('keydown', event => {
  if (event.key === 'Enter') { event.preventDefault(); $('renameDialog').close('ok') }
})

// ------------------------------------------------------------ 导入

async function runImport(task) {
  if (busy) return
  busy = true
  try {
    const result = await task()
    if (result?.canceled) return
    if (result?.error) toast(result.error, true)
    else if (result?.imported) {
      $('query').value = ''
      const names = result.imported.map(entry => `“${entry.name}”`).join('、')
      toast(L(`已导入 ${result.imported.length} 张地图：${names}`, `Imported ${result.imported.length} map(s): ${names}`))
    }
  } catch (error) {
    toast(String(error?.message ?? error), true)
  } finally {
    busy = false
    hideProgress()
    await refresh()
  }
}

api.onProgress(showProgress)
api.onMenuPick(kind => runImport(() => api.pick(kind)))
$('pickFolder').addEventListener('click', () => runImport(() => api.pick('folder')))
$('pickZip').addEventListener('click', () => runImport(() => api.pick('zip')))
$('topPickFolder')?.addEventListener('click', () => runImport(() => api.pick('folder')))
$('topPickZip')?.addEventListener('click', () => runImport(() => api.pick('zip')))
$('changeLibrary').addEventListener('click', async () => {
  if (busy) return
  busy = true
  showProgress({ fraction: null, message: L('请选择新位置，地图文件将复制到该文件夹。', 'Choose a new empty folder to copy your map library.') })
  try {
    const result = await api.changeLibraryLocation()
    if (result?.error) toast(result.error, true)
    else if (result?.libraryDir) {
      libraryDirCache = result.libraryDir
      $('libraryDir').textContent = L(`地图库位置：${libraryDirCache}`, `Library folder: ${libraryDirCache}`)
      toast(L('地图库已迁移。旧位置的数据仍保留，可确认新位置正常后自行清理。', 'Library moved. Old files remain intact until you remove them.'))
    }
  } catch (error) {
    toast(String(error?.message ?? error), true)
  } finally {
    busy = false
    hideProgress()
    await refresh()
  }
})

// 拖放：整个窗口都可以接收，落点高亮导入区域
const drop = $('drop')
drop.addEventListener('keydown', event => {
  if (event.target === drop && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault()
    $('pickZip').click()
  }
})
let dragDepth = 0
window.addEventListener('dragenter', event => { event.preventDefault(); dragDepth += 1; drop.classList.add('over') })
window.addEventListener('dragover', event => event.preventDefault())
window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) drop.classList.remove('over') })
window.addEventListener('drop', event => {
  event.preventDefault()
  dragDepth = 0
  drop.classList.remove('over')
  const paths = Array.from(event.dataTransfer?.files ?? []).map(file => api.pathForFile(file)).filter(Boolean)
  if (!paths.length) { toast(L('没有读取到文件路径，请改用“选择文件夹…”按钮。', 'Could not read dropped path. Use Choose folder instead.'), true); return }
  runImport(() => api.importPaths(paths))
})

window.addEventListener('focus', () => { if (!busy) refresh() })

applyStaticStrings()
api.info().then(info => {
  libraryDirCache = info.libraryDir || ''
  $('libraryDir').textContent = L(`地图库位置：${libraryDirCache}`, `Library folder: ${libraryDirCache}`)
  if (info.version) {
    const badge = $('appVersion')
    badge.textContent = 'v' + info.version.replace('-beta', ' Beta')
    badge.classList.remove('hidden')
  }
})
refresh()
