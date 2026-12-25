// Long-edge presets are shared by city maps and rail diagrams.
// All ornaments use final output pixels and never modify the live map.
export const ratios={square:1,'4:3':4/3,'16:9':16/9,'9:16':9/16,a4:210/297,'a4-wide':297/210}
export function sizeFor(size,aspect='square',ratio){
  const k=aspect==='custom'?Number(ratio):ratios[aspect]
  if(!Number.isFinite(k)||k<.25||k>4)throw Error('画布宽高比应在 1:4 至 4:1 之间')
  return {width:Math.round(size*Math.min(1,k)),height:Math.round(size*Math.min(1,1/k))}
}
export function exportLimit({mobile,memory,svg=false}){
  if(!mobile||svg)return 8192
  return memory>0&&memory<=4?2048:4096
}
export function rangeBounds(project,rect){
  const pts=[[rect.left,rect.top],[rect.right,rect.top],[rect.right,rect.bottom],[rect.left,rect.bottom]].map(project)
  const xs=pts.map(p=>p.lng),ys=pts.map(p=>p.lat)
  return verifyBounds([[Math.min(...xs),Math.min(...ys)],[Math.max(...xs),Math.max(...ys)]])
}
export function verifyBounds(b){
  if(!Array.isArray(b)||b.length!==2||!b.every(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite))
    ||b[0][0]>=b[1][0]||b[0][1]>=b[1][1]||b[0][1]<-85.052||b[1][1]>85.052)
    throw Error('请在地图上重新框选有效的导出范围')
  return b
}

export function niceScale(metersPerPixel,limit){
  const distance=metersPerPixel*limit
  if(!Number.isFinite(distance)||distance<=0)return null
  const step=10**Math.floor(Math.log10(distance))
  const meters=step*(distance>=5*step?5:distance>=2*step?2:1)
  return {pixels:meters/metersPerPixel,label:meters>=1000?+(meters/1000).toPrecision(3)+' km':+meters.toPrecision(3)+' m'}
}

export function changeBackground(style,mode,color){
  if(!mode||mode==='original')return
  if(mode!=='clear'&&(mode!=='color'||!/^#[0-9a-f]{6}$/i.test(color)))throw Error('无效的地图背景色')
  delete style.sky
  style.layers=style.layers.filter(l=>l.type!=='background')
  if(mode==='color')style.layers.unshift({type:'background',id:'atlas-print-bg',paint:{'background-color':color}})
}

function legendRows(options,routes){
  const items=[]
  if(options.mapLegend){
    if(options.groups.includes('traffic')){
      items.push(['畅通','#149569'],['缓行','#e9b41a'],['拥堵','#ef7825'],['严重','#d73442'],['未知','#97a4b0'])
    }else{
      const symbols={water:['水域','#92c9ee'],parks:['公园','#9ec887'],buildings:['建筑','#c9bbaa'],
        roads:['道路','#6a7583'],tracks:['轨道','#896e99'],paths:['步道','#ad8962'],districts:['行政区界','#8b9986']}
      for(const [key,item] of Object.entries(symbols))if(options.groups.includes(key))items.push(item)
    }
  }
  if(options.legend)for(const f of routes){
    const p=f.properties
    items.push([String(p.Name||p.Route||p.Transport||''),/^#[0-9a-f]{6}$/i.test(p.Color)?p.Color:'#2876a1'])
  }
  return items
}
export function printLayout(options,routes,w,h){
  const u=Math.min(w,h)/600, gap=Math.max(4,Math.round(17*u))
  const title=String(options.mapTitle||'').trim().slice(0,60)
  const items=legendRows(options,routes)
  const cols=items.length?Math.min(items.length,Math.floor((w-gap*2)/(items.length<=7&&!routes.length?100*u:174*u))):0
  const rows=cols?Math.ceil(items.length/cols):0
  const banner=title||options.north?60*u:0
  const foot=options.scale||options.timestamp?42*u:0
  const keyHeight=rows?(rows*24+14)*u:0
  if(keyHeight>h*.42)throw Error('所选线路太多，请减少线路、改用横版或关闭线路图例')
  const padding={left:gap,right:gap,top:Math.ceil(gap+banner),bottom:Math.ceil(gap+keyHeight+foot)}
  return {w,h,u,gap,title,items,cols,rows,foot,keyHeight,padding}
}

export function decorateMap(ctx,map,plan,options){
  const {w,h,u,gap,title,items,cols,foot,keyHeight}=plan
  const ink='#123934',accent='#087563'
  ctx.save()
  const font=(px,bold=600)=>{ctx.font=bold+' '+(px*u)+'px "Microsoft YaHei",system-ui,sans-serif'}
  const plate=(x,y,width,height)=>{
    ctx.fillStyle='rgba(255,255,253,.95)'
    ctx.beginPath()
    if(ctx.roundRect)ctx.roundRect(x,y,width,height,8*u)
    else ctx.rect(x,y,width,height)
    ctx.fill()
  }
  ctx.textBaseline='middle'
  if(title){
    font(25,720)
    const width=Math.min(w-gap*2-(options.north?62*u:0),ctx.measureText(title).width+36*u)
    plate(gap,gap,width,51*u)
    ctx.fillStyle=accent;ctx.fillRect(gap+11*u,gap+11*u,4*u,29*u)
    ctx.fillStyle=ink;ctx.fillText(title,gap+24*u,gap+25*u,width-34*u)
  }
  if(options.north){
    ctx.save()
    ctx.translate(w-gap-26*u,gap+26*u)
    ctx.fillStyle='rgba(255,255,253,.95)'
    ctx.beginPath();ctx.arc(0,0,26*u,0,Math.PI*2);ctx.fill()
    ctx.rotate(-map.getBearing()*Math.PI/180)
    ctx.fillStyle=ink;ctx.textAlign='center';font(12,800)
    ctx.fillText('N',0,-14*u)
    for(const side of [-1,1]){
      ctx.fillStyle=side===1?accent:ink
      ctx.beginPath();ctx.moveTo(0,-8*u);ctx.lineTo(9*u*side,16*u);ctx.lineTo(0,11*u);ctx.fill()
    }
    ctx.restore()
  }
  if(items.length){
    const y=h-gap-foot-keyHeight
    const cell=(w-gap*2-20*u)/cols
    plate(gap,y,w-gap*2,keyHeight)
    font(14,600)
    items.forEach(([name,color],i)=>{
      const x=gap+13*u+i%cols*cell,cy=y+(19+24*Math.floor(i/cols))*u
      ctx.fillStyle=color;ctx.fillRect(x,cy-3.5*u,20*u,7*u)
      ctx.fillStyle=ink;ctx.fillText(name,x+27*u,cy,cell-35*u)
    })
  }
  if(options.scale){
    const a=map.unproject([w/2-35,h/2]),b=map.unproject([w/2+35,h/2])
    const scale=niceScale(a.distanceTo(b)/70,147*u)
    if(scale){
      const x=gap+10*u,cy=h-gap-15*u
      const text=(options.perspective?'中心约 ':'')+scale.label
      font(13)
      plate(gap,cy-18*u,scale.pixels+31*u+ctx.measureText(text).width,33*u)
      ctx.fillStyle=ink
      ctx.fillRect(x,cy+3*u,scale.pixels,2*u)
      for(const left of [x,x+scale.pixels-2*u])ctx.fillRect(left,cy-5*u,2*u,10*u)
      ctx.fillText(text,x+scale.pixels+10*u,cy)
    }
  }
  if(options.timestamp){
    const d=new Date(),pad=n=>String(n).padStart(2,'0')
    const date=d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+' '+pad(d.getHours())+':'+pad(d.getMinutes())
    const text='SKYLENS Atlas   /   '+date
    font(12)
    const width=Math.min(w*.47,ctx.measureText(text).width+23*u)
    plate(w-gap-width,h-gap-33*u,width,33*u)
    ctx.fillStyle=ink;ctx.textAlign='right';ctx.fillText(text,w-gap-11*u,h-gap-16*u,width-21*u)
  }
  ctx.restore()
}
