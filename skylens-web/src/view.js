'use strict'
const cityId = new URL(location.href).searchParams.get('city')
const back = document.createElement('a')
back.id = 'atlas-back'
back.href = './'
back.textContent = '‹ 地图库'
document.body.append(back)
const cityInfo = AtlasDB.get(cityId || '').then(city => {
  if (!city || !navigator.serviceWorker?.controller) { location.replace('./'); return }
  document.title = city.name+' · SKYLENS Atlas Web'
  if (city.lite) document.documentElement.classList.add('atlas-lite')
  return city
})
function preview(data) {
  const paths = data.features.filter(f => f.geometry?.type === 'LineString' && String(f.properties.Object).includes('Road'))
  if (!paths.length) return
  let x1=Infinity,y1=Infinity,x2=-Infinity,y2=-Infinity
  for (const f of paths) for (const [x,y] of f.geometry.coordinates) {
    x1=Math.min(x,x1); x2=Math.max(x,x2); y1=Math.min(y,y1); y2=Math.max(y,y2)
  }
  const canvas=document.createElement('canvas')
  canvas.width=720; canvas.height=330
  const ctx=canvas.getContext('2d')
  ctx.fillStyle='#deeee5'; ctx.fillRect(0,0,720,330)
  const scale=Math.min(665/(x2-x1),300/(y2-y1))*1.24
  ctx.lineJoin=ctx.lineCap='round'
  for (const f of paths) {
    const major = f.properties.Width >= 24
    ctx.lineWidth=major ? 2 : 1.1
    ctx.strokeStyle=major ? '#c67b3f' : '#528e83'
    ctx.beginPath()
    for (const [x,y] of f.geometry.coordinates) ctx.lineTo(360+(x-(x1+x2)/2)*scale,165-(y-(y1+y2)/2)*scale)
    ctx.stroke()
  }
  return canvas.toDataURL('image/webp',.82)
}
window.addEventListener('skylens:map-ready',async () => {
  const map=window.skylensMap, city=await cityInfo
  if (!city || !map) return
  if (city.camera) map.jumpTo(city.camera)
  const remember = () => AtlasDB.update(city.id,{last:Date.now(),camera:{
    center:map.getCenter().toArray(),zoom:map.getZoom(),bearing:map.getBearing()
  }}).catch(() => {})
  map.on('moveend',remember)
  remember()
  if (!city.preview) {
    const draw = async () => {
      const data = await map.getSource('network')?.getData?.()
      if (data?.features) await AtlasDB.update(city.id,{preview:preview(data)})
    }
    map.once('idle',() => draw().catch(() => {}))
  }
},{once:true})
