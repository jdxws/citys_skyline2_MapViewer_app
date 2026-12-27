export const validPoint=p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)&&Math.abs(p[0])<=180&&Math.abs(p[1])<=90
export function distance(a,b){
  const r=Math.PI/180
  const h=Math.sin((b[1]-a[1])*r/2)**2+Math.cos(a[1]*r)*Math.cos(b[1]*r)*Math.sin((b[0]-a[0])*r/2)**2
  return 12742017.6*Math.asin(Math.sqrt(Math.min(1,h)))
}
export const lengthOf=points=>points.reduce((n,p,i)=>i?n+distance(points[i-1],p):0,0)
export const meters=n=>n>=1000?(n/1000).toFixed(2)+' km':Math.round(n)+' m'
export const validCamera=c=>validPoint(c?.center)&&Number.isFinite(c.zoom)&&c.zoom>=0&&c.zoom<=24&&Number.isFinite(c.bearing)
export function cleanPlaces(data){
  return (Array.isArray(data)?data:[]).filter(m=>validPoint(m?.point)&&typeof m.name==='string'&&m.name.trim()).slice(0,500)
    .map(m=>({point:m.point,name:m.name.slice(0,48),note:String(m.note??'').slice(0,220),star:!!m.star}))
}
export function centerOf(geometry){
  if(!geometry)return
  if(geometry.type==='Point')return geometry.coordinates.slice(0,2)
  const points=geometry.type==='Polygon'?geometry.coordinates[0]:geometry.coordinates
  if(!points?.length)return
  if(geometry.type==='LineString'){
    let left=lengthOf(points)/2
    for(let i=1;i<points.length;i++){
      const a=points[i-1],b=points[i],d=distance(a,b)
      if(d>0&&left<=d)return [0,1].map(k=>a[k]+(b[k]-a[k])*left/d)
      left-=d
    }
  }
  const ring=points.slice(0,-1)
  return [0,1].map(k=>ring.reduce((n,p)=>n+p[k],0)/ring.length)
}

export function sampleElevationProfile(points, sampleLonLat, sampleCount = 64) {
  if (!Array.isArray(points) || points.length < 2 || typeof sampleLonLat !== 'function') return null
  const cum = [0]
  for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + distance(points[i - 1], points[i]))
  const totalDist = cum[cum.length - 1]
  if (!Number.isFinite(totalDist) || totalDist <= 0.5) return null
  const count = Math.max(8, Math.min(120, Math.round(sampleCount)))
  const samples = []
  let gap = true
  let seg = 0
  for (let k = 0; k < count; k++) {
    const target = (totalDist * k) / (count - 1)
    while (seg < cum.length - 2 && cum[seg + 1] < target) seg++
    const segLen = cum[seg + 1] - cum[seg]
    const f = segLen > 1e-6 ? Math.max(0, Math.min(1, (target - cum[seg]) / segLen)) : 0
    const lon = points[seg][0] + (points[seg + 1][0] - points[seg][0]) * f
    const lat = points[seg][1] + (points[seg + 1][1] - points[seg][1]) * f
    const elev = sampleLonLat(lon, lat)
    if (Number.isFinite(elev)) {
      samples.push({ distM: target, elevM: elev, breakBefore: gap })
      gap = false
    } else gap = true
  }
  if (samples.length < 2) return null
  let minElev = Infinity, maxElev = -Infinity, ascent = 0, descent = 0, maxGradePct = null, anchor = 0
  for (let i = 0; i < samples.length; i++) {
    const e = samples[i].elevM
    if (e < minElev) minElev = e
    if (e > maxElev) maxElev = e
    if (samples[i].breakBefore) anchor = i
    else {
      const dh = e - samples[i - 1].elevM
      if (dh > 0) ascent += dh
      else descent -= dh
      // Compute grade over at least eight continuous metres, independently of plot sampling.
      while (anchor + 1 < i && samples[i].distM - samples[anchor + 1].distM >= 8) anchor++
      const span = samples[i].distM - samples[anchor].distM
      if (span >= 8) {
        const grade = Math.abs(e - samples[anchor].elevM) * 100 / span
        maxGradePct = Math.max(maxGradePct ?? 0, grade)
      }
    }
  }
  return { samples, totalDist, minElev, maxElev, ascent, descent, maxGradePct }
}

export function renderElevationProfileSvg(profile, { dark = false } = {}) {
  if (!profile?.samples?.length) return ''
  const w = 276, h = 68, padL = 34, padR = 8, padT = 8, padB = 14
  const plotW = w - padL - padR, plotH = h - padT - padB
  const span = Math.max(10, profile.maxElev - profile.minElev)
  const pts = profile.samples.map(s => {
    const x = padL + (s.distM / profile.totalDist) * plotW
    const y = padT + plotH - ((s.elevM - profile.minElev) / span) * plotH
    return [x.toFixed(1), y.toFixed(1)]
  })
  const runs = []
  for (let i=0; i<pts.length; i++) {
    if (!i || profile.samples[i].breakBefore) runs.push([])
    runs[runs.length-1].push(pts[i])
  }
  const path = run => 'M' + run.map(p => p[0] + ' ' + p[1]).join(' L')
  const line = runs.map(path).join(' ')
  const base = (padT + plotH).toFixed(1)
  const area = runs.map(run=>path(run)+' L'+run[run.length-1][0]+' '+base+' L'+run[0][0]+' '+base+' Z').join(' ')
  const stroke = dark ? '#38cca8' : '#0b7a66'
  const fill = dark ? 'rgba(56,204,168,0.22)' : 'rgba(11,122,102,0.16)'
  const grid = dark ? 'rgba(130,175,188,0.22)' : 'rgba(30,72,62,0.14)'
  const text = dark ? '#9bb8bf' : '#4a655e'
  const topLabel = Math.round(profile.minElev + span) + 'm'
  const botLabel = Math.round(profile.minElev) + 'm'
  return `<svg class="at-elev-svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true">`
    + `<path d="M${padL} ${padT}h${plotW}M${padL} ${padT + plotH}h${plotW}" stroke="${grid}" stroke-dasharray="3 3" fill="none"/>`
    + `<path d="${area}" fill="${fill}"/>`
    + `<path d="${line}" fill="none" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"/>`
    + `<text x="${padL - 4}" y="${padT + 4}" text-anchor="end" font-size="9.5" fill="${text}">${topLabel}</text>`
    + `<text x="${padL - 4}" y="${padT + plotH}" text-anchor="end" font-size="9.5" fill="${text}">${botLabel}</text>`
    + `<text x="${padL}" y="${h - 2}" font-size="9" fill="${text}">0</text>`
    + `<text x="${padL + plotW}" y="${h - 2}" text-anchor="end" font-size="9" fill="${text}">${meters(profile.totalDist)}</text>`
    + `</svg>`
}
