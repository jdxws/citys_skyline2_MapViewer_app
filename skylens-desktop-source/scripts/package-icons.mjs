// Package the existing launcher artwork for Windows, the map and PWA. Keep
// the game cover as an illustration, separate from the installable app icon.
import {readFile, writeFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {PNG} from 'pngjs'
const file=name=>fileURLToPath(new URL(name,import.meta.url))
export function ico(pngs) {
  const header=Buffer.alloc(6+16*pngs.length)
  header.writeUInt16LE(1,2)
  header.writeUInt16LE(pngs.length,4)
  let offset=header.length
  pngs.forEach((bytes,i)=>{
    const size=bytes.readUInt32BE(16),p=6+16*i
    if(size>256||size!==bytes.readUInt32BE(20))throw Error('Invalid Windows icon')
    header[p]=header[p+1]=size%256
    header.writeUInt16LE(1,p+4)
    header.writeUInt16LE(32,p+6)
    header.writeUInt32LE(bytes.length,p+8)
    header.writeUInt32LE(offset,p+12)
    offset+=bytes.length
  })
  return Buffer.concat([header,...pngs])
}
function iconSlot(src,size){
  if(src.width===size&&src.height===size)return PNG.sync.write(src)
  const dst=new PNG({width:size,height:size})
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const k=src.width/size, s=Math.max(1,Math.ceil(k)),offset=4*(size*y+x)
    const rgba=[0,0,0,0]
    for(let j=0;j<s;j++)for(let i=0;i<s;i++){
      const p=4*(Math.floor((y+(j+.5)/s)*k)*src.width+Math.floor((x+(i+.5)/s)*k))
      for(let c=0;c<4;c++)rgba[c]+=src.data[p+c]
    }
    for(let c=0;c<4;c++)dst.data[offset+c]=Math.round(rgba[c]/(s*s))
  }
  return PNG.sync.write(dst)
}
export async function webIcon(){
  return iconSlot(PNG.sync.read(await readFile(file('../assets/icon.png'))),512)
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const main=await readFile(file('../assets/icon.png'))
  const src=PNG.sync.read(main)
  if(src.width!==256||src.height!==256)throw Error('Expected a 256px square app icon')
  const bytes=ico([16,24,32,48,64,128].map(px=>iconSlot(src,px)).concat(main))
  await writeFile(file('../assets/icon.ico'),bytes)
}
