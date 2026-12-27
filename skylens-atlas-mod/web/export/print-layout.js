// Long-edge presets are shared by city maps and rail diagrams.
// All ornaments use final output pixels and never modify the live map.
export const ratios={square:1,'4:3':4/3,'16:9':16/9,'9:16':9/16,a4:210/297,'a4-wide':297/210}
const tr=(lang,zh,en,ko)=>({zh,ko})[(lang||'zh').split('-')[0]]??en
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

export function isDarkPrint(options){
  if(options?.paper==='color'&&/^#[0-9a-f]{6}$/i.test(options.paperColor||'')){
    const n=parseInt(options.paperColor.slice(1),16)
    const lum=(0.299*((n>>16)&255)+0.587*((n>>8)&255)+0.114*(n&255))/255
    return lum<0.36
  }
  if(options?.paper==='clear')return false
  return Boolean(options?.dark)
}

function legendRows(options,routes){
  const lang=options?.lang||'zh'
  const items=[]
  if(options.mapLegend){
    if(options.groups.includes('traffic')){
      items.push(
        [tr(lang,'畅通','Clear','원활'),'#149569'],
        [tr(lang,'缓行','Slow','서행'),'#e9b41a'],
        [tr(lang,'拥堵','Heavy','혼잡'),'#ef7825'],
        [tr(lang,'严重','Severe','정체'),'#d73442'],
        [tr(lang,'未知','N/A','미상'),'#97a4b0'],
      )
    }else{
      const dark=isDarkPrint(options)
      const symbols={
        water:[tr(lang,'水域','Water','수역'),dark?'#264d63':'#92c9ee'],
        parks:[tr(lang,'公园','Parks','공원'),dark?'#255449':'#9ec887'],
        buildings:[tr(lang,'建筑','Buildings','건물'),dark?'#415962':'#c9bbaa'],
        roads:[tr(lang,'道路','Roads','도로'),dark?'#8ba3a8':'#6a7583'],
        tracks:[tr(lang,'轨道','Rail','철도'),dark?'#6a808a':'#896e99'],
        paths:[tr(lang,'步道','Paths','보행로'),dark?'#556c75':'#ad8962'],
        districts:[tr(lang,'行政区界','Districts','행정구역'),'#8b9986'],
      }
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
  const lang=options?.lang||'zh'
  const u=Math.min(w,h)/600, gap=Math.max(4,Math.round(17*u))
  const title=String(options.mapTitle||'').trim().slice(0,60)
  const items=legendRows(options,routes)
  const cols=items.length?Math.min(items.length,Math.floor((w-gap*2)/(items.length<=7&&!routes.length?100*u:174*u))):0
  const rows=cols?Math.ceil(items.length/cols):0
  const banner=title||options.north?60*u:0
  const foot=options.scale||options.timestamp?42*u:0
  const thematic=options.mapLegend && options.groups.includes('districts') ? options.thematic : null
  const themeHeight=thematic?68*u:0
  const keyHeight=(rows?(rows*24+14)*u:0)+themeHeight
  if(keyHeight>h*.42)throw Error(tr(lang,'所选线路太多，请减少线路、改用横版或关闭线路图例','Too many routes selected. Reduce routes, switch to landscape, or hide the route legend.','선택한 노선이 너무 많습니다. 노선 수를 줄이거나 범례를 꺼 주세요.'))
  const padding={left:gap,right:gap,top:Math.ceil(gap+banner),bottom:Math.ceil(gap+keyHeight+foot)}
  return {w,h,u,gap,title,items,cols,rows,foot,keyHeight,padding,thematic,themeHeight}
}

export function decorateMap(ctx,map,plan,options){
  const {w,h,u,gap,title,items,cols,foot,keyHeight}=plan
  const lang=options?.lang||'zh'
  const dark=isDarkPrint(options)
  const ink=dark?'#e0efec':'#123934',accent=dark?'#33bfa0':'#087563'
  const plateBg=dark?'rgba(18,32,39,.92)':'rgba(255,255,253,.95)'
  const plateBorder=dark?'rgba(126,174,186,.32)':null
  ctx.save()
  const font=(px,bold=600)=>{ctx.font=bold+' '+(px*u)+'px "Microsoft YaHei",system-ui,sans-serif'}
  const plate=(x,y,width,height)=>{
    ctx.fillStyle=plateBg
    ctx.beginPath()
    if(ctx.roundRect)ctx.roundRect(x,y,width,height,8*u)
    else ctx.rect(x,y,width,height)
    ctx.fill()
    if(plateBorder){ctx.strokeStyle=plateBorder;ctx.lineWidth=Math.max(1,u);ctx.stroke()}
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
    ctx.fillStyle=plateBg
    ctx.beginPath();ctx.arc(0,0,26*u,0,Math.PI*2);ctx.fill()
    if(plateBorder){ctx.strokeStyle=plateBorder;ctx.lineWidth=Math.max(1,u);ctx.stroke()}
    ctx.rotate(-map.getBearing()*Math.PI/180)
    ctx.fillStyle=ink;ctx.textAlign='center';font(12,800)
    ctx.fillText('N',0,-14*u)
    for(const side of [-1,1]){
      ctx.fillStyle=side===1?accent:ink
      ctx.beginPath();ctx.moveTo(0,-8*u);ctx.lineTo(9*u*side,16*u);ctx.lineTo(0,11*u);ctx.fill()
    }
    ctx.restore()
  }
  if(plan.thematic) {
    const {title,colors,ticks,missing}=plan.thematic
    const y=h-gap-foot-keyHeight
    const left=gap+37*u, width=w-2*left
    plate(gap,y,w-2*gap,plan.themeHeight-4*u)
    ctx.fillStyle=ink; font(15,700); ctx.fillText(title,gap+14*u,y+15*u,width-110*u)
    if(missing){
      ctx.fillStyle=missing;ctx.fillRect(w-gap-101*u,y+10*u,16*u,10*u)
      ctx.fillStyle=ink;font(12);ctx.fillText(tr(lang,'无数据','No data','데이터 없음'),w-gap-79*u,y+15*u,69*u)
    }
    colors.forEach((color,i)=>{
      ctx.fillStyle=color;ctx.fillRect(left+width*i/colors.length,y+29*u,width/colors.length+.3,10*u)
    })
    ctx.save(); ctx.textAlign='center';ctx.fillStyle=ink;font(12)
    ticks.forEach((tick,i)=>ctx.fillText(tick,left+width*(ticks.length===1?.5:i/(ticks.length-1)),y+51*u,68*u))
    ctx.restore()
  }
  if(items.length){
    const y=h-gap-foot-keyHeight+plan.themeHeight
    const cell=(w-gap*2-20*u)/cols
    plate(gap,y,w-gap*2,keyHeight-plan.themeHeight)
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
      const text=(options.perspective?tr(lang,'中心约 ','~center ','중심 약 '):'')+scale.label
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
