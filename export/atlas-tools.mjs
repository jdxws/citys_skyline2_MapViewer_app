import './atlas-directions.mjs'
import { installSnapshot } from './atlas-snapshot.mjs'
import { installPlaces,installStyles } from './atlas-interaction.mjs'
const lang = () => document.documentElement.lang.split('-')[0]
export const t = (zh,en,ko) => ({zh,ko})[lang()] || en
export function el(tag,cls,text) {
  const node=document.createElement(tag)
  if(cls) node.className=cls
  if(text!=null) node.textContent=text
  return node
}
export function button(label,click,cls='at-btn') {
  const node=el('button',cls,label)
  node.type='button'
  node.onclick=click
  return node
}
export function group(box,heading,items,selected,choose) {
  const strip=el('div','at-choice')
  for (const [key,name] of items) {
    const item=button(name,()=>{ choose(key); for(const b of strip.children)b.setAttribute('aria-pressed',String(b===item)) })
    item.dataset.value=key
    item.setAttribute('aria-pressed',String(key===selected))
    strip.append(item)
  }
  box.append(el('h3',null,heading),strip)
}
export function installAtlas(map,dock,context) {
  const prefs=window.atlasPrefs
  const sheet=el('section','at-panel')
  sheet.id='atlas-panel'
  sheet.hidden=true
  sheet.setAttribute('aria-labelledby','at-title')
  const grip=el('div','at-grip'), head=el('div','at-head'), title=el('h2'), tabs=el('div','at-tabs'), box=el('div','at-body')
  title.id='at-title'
  const trigger=button('',()=>sheet.hidden?show():hide(),'sk-export-trigger at-trigger')
  trigger.setAttribute('aria-controls',sheet.id)
  trigger.setAttribute('aria-expanded','false')
  trigger.innerHTML='<svg width="19" height="19" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" aria-hidden="true"><path d="M3 6h4m4 0h10M3 18h10m4 0h4M3 12h8m4 0h6"/><circle cx="9" cy="6" r="2"/><circle cx="13" cy="12" r="2"/><circle cx="15" cy="18" r="2"/></svg><span></span>'
  const close=button('×',()=>{hide();trigger.focus()},'at-close')
  head.append(title,close)
  sheet.append(grip,head,tabs,box)
  dock.append(trigger)
  const toast=el('div','at-toast')
  toast.setAttribute('role','status')
  toast.hidden=true
  document.body.append(sheet,toast)
  let timeout
  function status(text) {
    clearTimeout(timeout)
    toast.textContent=text
    toast.hidden=false
    timeout=setTimeout(()=>{toast.hidden=true},3400)
  }
  let current='view', cleanup
  const pages=new Map()
  function register(key,label,render){pages.set(key,{label,render})}
  function hide(){
    cleanup?.()
    cleanup=null
    sheet.hidden=true
    trigger.setAttribute('aria-expanded','false')
  }
  function show(key=current) {
    const keyboard = tabs.contains(document.activeElement) || document.activeElement===trigger
    cleanup?.()
    if(current!==key)sheet.style.removeProperty('--at-height')
    current=key
    sheet.dataset.page=key
    trigger.setAttribute('aria-expanded','true')
    if(matchMedia('(max-width:700px)').matches) document.querySelector('.sidebar-toggle:not(.is-collapsed)')?.click()
    sheet.hidden=false
    tabs.hidden=pages.size===1
    tabs.replaceChildren()
    for(const [id,page] of pages) {
      const item=button(page.label(),()=>show(id))
      item.dataset.tab=id
      item.setAttribute('aria-pressed',String(id===key))
      tabs.append(item)
    }
    box.replaceChildren()
    box.scrollTop=0
    cleanup=pages.get(key).render(box)
    if(keyboard) tabs.querySelector('[aria-pressed=true]')?.focus({preventScroll:true})
  }
  function translate() {
    trigger.lastChild.textContent=t('工具','Tools','도구')
    title.textContent=t('地图工具','Map tools','지도 도구')
    close.setAttribute('aria-label',t('关闭','Close','닫기'))
    if(!sheet.hidden)show()
  }
  const save=async()=>{if(!await prefs.save())status(t('设置仅在当前页面生效','Settings active for this session only','현재 세션에만 적용됩니다'))}
  const configure=()=>{
    const ratio=prefs.ratio()
    if(map.getPixelRatio()!==ratio) map.setPixelRatio(ratio)
    const smooth=prefs.mode==='smooth'
    if(!smooth)window.atlasScene?.transport()
    document.documentElement.dataset.atlasPerformance=prefs.mode
    window.dispatchEvent(new Event('atlas:performance'))
  }
  register('view',()=>t('显示','View','화면'),container=>{
    const note=el('p','at-note')
    const explain=()=>{
      note.textContent={
        smooth:t('降低绘制分辨率，优先加载路网。放大至 14 级、搜索或使用 3D 时再加载建筑。','Lower resolution. Buildings load at zoom 14, for search or in 3D.','저해상도. 확대 14단계, 검색 및 3D에서 건물을 불러옵니다.'),
        balanced:t('兼顾清晰度和耗电，适合日常浏览。','Balanced detail and battery use.','화질과 배터리 사용량의 균형을 맞춥니다.'),
        quality:t('使用更高的屏幕分辨率并保留 3D 缓存，适合查看细节。','Sharper rendering and reusable 3D data.','고해상도 및 3D 데이터 유지.')
      }[prefs.mode]
    }
    group(container,t('性能模式','Performance','성능'),[['smooth',t('流畅','Smooth','절약')],['balanced',t('均衡','Balanced','균형')],['quality',t('高质量','Quality','고화질')]],prefs.mode,key=>{
      prefs.mode=key;configure();explain();save()
    })
    explain()
    container.append(note)
    const actions=el('div','at-grid')
    for(const [selector,label] of [
      ['#skylens-insights-button',t('城市数据','City data','도시 통계')],
      ['.sk-export-action',t('图片导出','Export','내보내기')]
    ]) actions.append(button(label,()=>{hide();document.querySelector(selector)?.click()}))
    container.append(actions)
  })
  const api={map,context,register,show,hide,save,status,prefs}
  installStyles(api)
  installPlaces(api)
  installSnapshot(api,{el,t})
  translate()
  configure()
  if (window.skylensFiles?.savePreview && !window.AtlasDB) {
    let previewSaved = false
    map.once('idle', () => {
      if (previewSaved) return
      map.getSource('network')?.getData?.().then(data => {
        if (previewSaved || !Array.isArray(data?.features)) return
        const paths = data.features.filter(f => f.geometry?.type === 'LineString' && String(f.properties?.Object).includes('Road'))
        if (!paths.length) return
        let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity
        for (const f of paths) for (const [x, y] of f.geometry.coordinates) {
          x1 = Math.min(x, x1); x2 = Math.max(x, x2); y1 = Math.min(y, y1); y2 = Math.max(y, y2)
        }
        if (!(x2 > x1) || !(y2 > y1)) return
        const canvas = document.createElement('canvas')
        canvas.width = 640; canvas.height = 280
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = '#0f2029'; ctx.fillRect(0, 0, 640, 280)
        const scale = Math.min(590 / (x2 - x1), 252 / (y2 - y1)) * 1.18
        ctx.lineJoin = ctx.lineCap = 'round'
        for (const f of paths) {
          const hw = String(f.properties?.Category || '').includes('Highway')
          const major = hw || (Number(f.properties?.Width) || 0) >= 24
          ctx.lineWidth = hw ? 2.2 : major ? 1.5 : 0.85
          ctx.strokeStyle = hw ? '#d4a257' : major ? '#5ab8a5' : '#335966'
          ctx.beginPath()
          for (const [x, y] of f.geometry.coordinates) ctx.lineTo(320 + (x - (x1 + x2) / 2) * scale, 140 - (y - (y1 + y2) / 2) * scale)
          ctx.stroke()
        }
        previewSaved = true
        window.skylensFiles.savePreview(canvas.toDataURL('image/webp', 0.82)).catch(() => {})
        canvas.width = canvas.height = 0
      }).catch(() => {})
    })
  }
  new MutationObserver(translate).observe(document.documentElement,{attributes:true,attributeFilter:['lang']})
  window.addEventListener('atlas:building-error',()=>status(t('建筑加载失败，请放大地图重试','Zoom in to retry building data','건물 데이터 로드 실패')))
  // Use the same close handlers as tapping the panel buttons. Android Back
  // should only leave the viewer after the foreground UI has been dismissed.
  window.atlasClosePanel=()=>{
    const dialog=document.querySelector('dialog[open]')
    if(dialog) {
      if(dialog.dispatchEvent(new Event('cancel',{cancelable:true}))) dialog.close()
      return true
    }
    if(!sheet.hidden){hide();trigger.focus({preventScroll:true});return true}
    if(window.atlasPicking){
      const done=document.querySelector('.at-floating:not([hidden]) .at-primary')
      if(done){done.click();return true}
    }
    const overview=document.querySelector('#skylens-insights-panel:not([hidden]) .skylens-insights-close')
    if(overview){overview.click();document.querySelector('#skylens-insights-button')?.focus({preventScroll:true});return true}
    const menu=document.querySelector('.sidebar-toggle:not(.is-collapsed)')
    if(menu && menu.getClientRects().length){menu.click();return true}
    return false
  }
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&!e.defaultPrevented&&!document.querySelector('dialog[open]')&&!sheet.hidden) {
      e.preventDefault()
      window.atlasClosePanel()
    }
  })
  document.addEventListener('pointerdown',e=>{
    if(!sheet.hidden&&!sheet.contains(e.target)&&!trigger.contains(e.target)&&!e.target.closest('.maplibregl-canvas'))hide()
  },true)
  let drag
  grip.onpointerdown=e=>{
    drag={y:e.clientY,h:sheet.offsetHeight}
    grip.setPointerCapture(e.pointerId)
  }
  grip.onpointermove=e=>{
    if(!drag)return
    sheet.style.setProperty('--at-height',Math.max(160,drag.h+drag.y-e.clientY)+'px')
  }
  grip.onpointerup=e=>{
    if(!drag)return
    if(e.clientY-drag.y>90)hide()
    sheet.style.setProperty('--at-height',e.clientY-drag.y<-45?'83dvh':'auto')
    drag=null
  }
  grip.onpointercancel=()=>{drag=null;sheet.style.removeProperty('--at-height')}
  window.addEventListener('resize',()=>{sheet.style.removeProperty('--at-height')})
}
