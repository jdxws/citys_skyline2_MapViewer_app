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
