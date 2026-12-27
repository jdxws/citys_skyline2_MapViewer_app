import {t,el,button} from './atlas-tools.mjs'
import {saveExport} from './export-renderer.mjs'
import {plot} from './atlas-series.mjs'

const isDark=()=>document.documentElement.dataset.atlasTheme==='dark'
const themeColors=()=>isDark()
  ?{bg:'#162830',ink:'#e1f0ed',muted:'#8eb0b7',green:'#33bfa0',sea:'#4ad4b5',grid:'#27414b',area:'#1d4a46',barBg:'#223842',dotStroke:'#162830',warn:'#f0856e'}
  :{bg:'#ffffff',ink:'#122f31',muted:'#526e6e',green:'#087663',sea:'#13a287',grid:'#dce8e4',area:'#e0f5ee',barBg:'#edf2ee',dotStroke:'#ffffff',warn:'#b64a32'}
const colors=['#20a388','#5ea8e8','#e9a73d','#977cd4','#e07064']
const font='system-ui, Microsoft YaHei, sans-serif'
const width=408
export const numeric=(n,dec=2)=>Number.isFinite(n)?n.toLocaleString(document.documentElement.lang||'zh-CN',{maximumFractionDigits:dec}):'—'
const short=(v,dec=2)=>Intl.NumberFormat(document.documentElement.lang||'zh-CN',{notation:'compact',maximumFractionDigits:dec}).format(v)
const percent=n=>n>0&&n<.0005?'<0.1%':numeric(n*100,1)+'%'
function node(root,tag,attrs={},text){
  const n=document.createElementNS('http://www.w3.org/2000/svg',tag)
  for(const [k,v] of Object.entries(attrs))n.setAttribute(k,String(v))
  if(text!=null)n.textContent=text
  if(root)root.append(n)
  return n
}
function label(root,x,y,text,size=14,fill=themeColors().ink,bold=500,anchor='start'){
  return node(root,'text',{x,y,'font-size':size,fill,'font-weight':bold,'text-anchor':anchor},text)
}
function clipped(root,x,y,text,space){
  const item=label(root,x,y,text,15,themeColors().ink,630)
  const s=Array.from(text),len=s.reduce((n,c)=>n+(c.charCodeAt(0)>255?15:9),0)
  if(len>space){
    let result='',w=0
    for(const c of s){
      w+=c.charCodeAt(0)>255?15:9
      if(w>space-16)break
      result+=c
    }
    item.textContent=result+'…'
    node(item,'title',{},text)
  }
}
function frame(height,title,description){
  const c=themeColors()
  const svg=node(null,'svg',{viewBox:'0 0 '+width+' '+height,width,height,'font-family':font,role:'img','aria-label':title+' · '+description})
  node(svg,'rect',{width,height,fill:c.bg})
  label(svg,18,29,title,17,c.ink,700)
  label(svg,390,28,'SKYLENS Atlas',11,c.green,720,'end')
  label(svg,18,51,description,13,c.muted)
  return svg
}
async function png(svg){
  const image=new Image()
  const url=URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)],{type:'image/svg+xml'}))
  try{
    image.src=url
    await image.decode()
    const canvas=document.createElement('canvas')
    const scale=Math.min(4,Math.floor(4096/svg.viewBox.baseVal.height))
    canvas.width=width*scale
    canvas.height=svg.viewBox.baseVal.height*scale
    canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height)
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'))
    canvas.width=canvas.height=0
    if(!blob)throw Error('PNG')
    return {blob,mime:'image/png',extension:'png'}
  }finally{URL.revokeObjectURL(url)}
}
export function card(box,svg,key,extra){
  const wrap=el('div','ac-card'),footer=el('div','ac-foot')
  const status=el('span','ac-status')
  status.setAttribute('role','status')
  const save=button(t('保存 PNG','Save PNG','PNG 저장'),async()=>{
    save.disabled=true
    status.textContent=t('生成中…','Preparing…','생성 중…')
    try{
      const result=await saveExport(await png(svg),'SKYLENS-Atlas-chart-'+key+'.png')
      status.textContent=result?.canceled?t('已取消','Canceled','취소됨'):t('已导出','Exported','저장됨')
    }catch{status.textContent=t('保存失败，请重试','Save failed. Retry.','저장 실패')}
    finally{save.disabled=false}
  },'ac-button')
  wrap.append(svg)
  if(extra)wrap.append(extra)
  footer.append(status,save)
  wrap.append(footer);box.append(wrap)
}

export function ring(title,subtitle,parts){
  const c=themeColors()
  const svg=frame(228+parts.items.length*34,title,subtitle)
  const radius=59,length=2*Math.PI*radius
  let offset=0
  for(const [i,item] of parts.items.entries()){
    const color=colors[i%colors.length], y=235+i*34
    if(item.share>0){
      const n=length*item.share
      const arc=node(svg,'circle',{cx:204,cy:142,r:radius,fill:'none',stroke:color,'stroke-width':23,
        transform:'rotate(-90 204 142)','stroke-dasharray':(n-Math.min(2,n*.08))+' '+length,'stroke-dashoffset':-offset})
      node(arc,'title',{},item.name+' '+percent(item.share));offset+=n
    }
    node(svg,'rect',{x:19,y:y-10,width:11,height:11,rx:3,fill:color})
    clipped(svg,40,y,item.name,172)
    label(svg,300,y,numeric(item.value),15,c.ink,560,'end')
    label(svg,388,y,percent(item.share),15,color==='#e9a73d'?(isDark()?'#f0bc62':'#975610'):c.green,700,'end')
  }
  label(svg,204,135,t('合计','Total','합계'),13,c.muted,520,'middle')
  const total=numeric(parts.total)
  label(svg,204,158,total.length>10?short(parts.total):total,total.length>8?15:18,c.ink,740,'middle')
  return svg
}
export function bars(title,subtitle,parts){
  const c=themeColors()
  const svg=frame(72+parts.items.length*48,title,subtitle)
  parts.items.forEach((item,i)=>{
    const y=83+48*i
    const name=item.rest?t('其余 '+item.rest+' 个区',item.rest+' others','기타 '+item.rest+'곳'):item.name
    clipped(svg,18,y,name,163)
    const text=numeric(item.value)
    label(svg,311,y,text,text.length>14?12:14,c.ink,520,'end')
    label(svg,390,y,percent(item.share),15,c.green,700,'end')
    node(svg,'rect',{x:18,y:y+10,width:372,height:8,rx:4,fill:c.barBg})
    node(svg,'rect',{x:18,y:y+10,width:372*item.share,height:8,rx:4,fill:item.rest?'#6e8c94':(i===0?c.green:c.sea)})
  })
  return svg
}
export function trend(title,subtitle,points,format,unit=''){
  const c=themeColors()
  const x=89,y=115,w=296,h=130
  const chart=plot(points,x,y,w,h)
  if(!chart||chart.dots.length<2)return null
  const {dots,ticks,segments,delta}=chart
  const svg=frame(288,title,subtitle)
  const last=dots.at(-1),amount=numeric(last.y)+unit
  label(svg,18,87,amount,amount.length<15?25:19,c.ink,740)
  const deltaUnit=unit?t(' 点',' pp','%p'):''
  const deltaLabel=(delta>0?'+':'')+short(delta)+deltaUnit
  label(svg,390,84,'Δ  '+deltaLabel,15,delta>=0?c.green:c.warn,690,'end')
  for(const [i,v] of ticks.entries()){
    const cy=y+h*i/2
    const words=ticks.map(n=>short(n))
    const text=new Set(words).size===3?words[i]:numeric(v,3)
    const tick=label(svg,x-8,cy+4,text,text.length>10?10:12,c.muted,480,'end')
    if(text.length>12){tick.setAttribute('textLength',75);tick.setAttribute('lengthAdjust','spacingAndGlyphs')}
    node(svg,'path',{d:'M'+x+' '+cy+'h'+w,stroke:c.grid,'stroke-dasharray':i<2?'4 4':'none'})
  }
  for(const line of segments){
    const d='M'+line.map(p=>p.cx.toFixed(2)+' '+p.cy.toFixed(2)).join(' L')
    node(svg,'path',{d:d+' L'+line.at(-1).cx+' '+(y+h)+' L'+line[0].cx+' '+(y+h)+' Z',fill:c.area,opacity:.75})
    node(svg,'path',{d,fill:'none',stroke:c.green,'stroke-width':2.5,'stroke-linejoin':'round'})
    if(dots.length<=24||line.length===1){
      for(const p of line)node(svg,'circle',{cx:p.cx,cy:p.cy,r:4,fill:c.green,stroke:c.dotStroke,'stroke-width':1.5})
    }
  }
  label(svg,x,271,format(points[0],true),13,c.muted,510)
  label(svg,390,271,format(points.at(-1),true),13,c.muted,510,'end')
  const marker=node(svg,'g')
  node(marker,'path',{d:'M0 0V'+h,stroke:c.sea,'stroke-dasharray':'3 3','stroke-opacity':.85})
  const spot=node(marker,'circle',{r:5.5,fill:c.green,stroke:c.dotStroke,'stroke-width':2})
  const scrub=el('div','ac-scrub'),value=el('div'),slider=el('input')
  slider.type='range';slider.min=0;slider.max=dots.length-1;slider.step=1
  slider.setAttribute('aria-label',title)
  scrub.append(value,slider)
  const show=index=>{
    const p=dots[index]
    marker.setAttribute('transform','translate('+p.cx+' '+y+')')
    spot.setAttribute('cy',p.cy-y)
    slider.value=index
    const time=format(p,false),number=numeric(p.y)+unit
    slider.setAttribute('aria-valuetext',time+' · '+number)
    value.replaceChildren(el('span',null,time),el('strong',null,number))
  }
  slider.oninput=()=>show(+slider.value)
  const probe=e=>{
    const rect=svg.getBoundingClientRect(),cx=(e.clientX-rect.left)*width/rect.width
    show(dots.reduce((a,p,i)=>Math.abs(dots[a].cx-cx)<=Math.abs(p.cx-cx)?a:i,0))
  }
  svg.classList.add('ac-chartline')
  svg.onpointerdown=probe
  svg.onpointermove=e=>{if(e.pointerType==='mouse'||e.buttons)probe(e)}
  show(dots.length-1)
  return {svg,scrub}
}
