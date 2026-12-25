import {rangeBounds} from './print-layout.mjs'

// Draw directly over the existing map with a separate modal. No second WebGL map
// or full-size screenshot is needed. Four corners cover rotated views too.
export function pickExtent(map,parent,done){
  const panel=document.createElement('dialog')
  panel.className='sk-crop'
  panel.setAttribute('aria-label','框选导出范围')
  panel.innerHTML='<div class="sk-crop-area" tabindex="0" aria-label="拖动框选范围，方向键移动，按住 Shift 调整大小"><div class="sk-crop-box"></div></div><div class="sk-crop-actions"><span>拖动地图上任意两点框选</span><button type="button">取消</button><button type="button">使用范围</button></div>'
  document.body.append(panel)
  const area=panel.querySelector('.sk-crop-area'), box=panel.querySelector('.sk-crop-box')
  const [cancel,accept]=panel.querySelectorAll('button'),status=panel.querySelector('span')
  const bounds=()=>map.getCanvas().getBoundingClientRect()
  const clamp=(v,min,max)=>Math.min(max,Math.max(min,v))
  let rect,drag
  function refresh(){
    const {left,top,right,bottom}=rect
    Object.assign(box.style,{left:left+'px',top:top+'px',width:(right-left)+'px',height:(bottom-top)+'px'})
    accept.disabled=right-left<16||bottom-top<16
    status.textContent=accept.disabled?'范围太小，请重新框选':'拖动框选 · '+Math.round(right-left)+' × '+Math.round(bottom-top)
  }
  function resize(){
    const {left,top,width,height}=bounds()
    Object.assign(area.style,{left:left+'px',top:top+'px',width:width+'px',height:height+'px'})
    rect={left:width*.17,right:width*.83,top:height*.2,bottom:height*.77}
    drag=null;refresh()
  }
  const point=e=>{
    const b=bounds()
    return [clamp(e.clientX-b.left,0,b.width),clamp(e.clientY-b.top,0,b.height)]
  }
  area.onpointerdown=e=>{
    if(!e.isPrimary||e.button!==0)return
    drag=point(e)
    area.setPointerCapture(e.pointerId)
  }
  area.onpointermove=e=>{
    if(!drag||!e.isPrimary)return
    const [x,y]=point(e)
    rect={left:Math.min(drag[0],x),right:Math.max(drag[0],x),top:Math.min(drag[1],y),bottom:Math.max(drag[1],y)}
    refresh()
  }
  area.onpointerup=e=>{if(drag&&e.isPrimary){area.onpointermove(e);drag=null}}
  area.onpointercancel=()=>{drag=null}
  area.onkeydown=e=>{
    const axis={ArrowLeft:-1,ArrowRight:1,ArrowUp:-1,ArrowDown:1}[e.key]
    if(!axis)return
    e.preventDefault()
    const horiz=e.key==='ArrowLeft'||e.key==='ArrowRight'
    const start=horiz?'left':'top',end=horiz?'right':'bottom',max=horiz?bounds().width:bounds().height
    const step=clamp(axis*8,e.shiftKey?rect[start]+16-rect[end]:-rect[start],max-rect[end])
    rect[end]+=step
    if(!e.shiftKey)rect[start]+=step
    refresh()
  }
  const close=value=>{
    window.removeEventListener('resize',resize)
    panel.close();panel.remove()
    parent.showModal()
    done(value)
  }
  cancel.onclick=()=>close(null)
  panel.oncancel=e=>{e.preventDefault();close(null)}
  accept.onclick=()=>{
    let b
    try{b=rangeBounds(p=>map.unproject(p),rect)}
    catch(error){status.textContent=error.message;return}
    close(b)
  }
  parent.close()
  panel.showModal();area.focus();resize()
  window.addEventListener('resize',resize)
}
