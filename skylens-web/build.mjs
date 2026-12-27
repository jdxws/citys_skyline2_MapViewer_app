import { webIcon } from '../skylens-desktop-source/scripts/package-icons.mjs'
import { buildDemoCityZip } from './scripts/build-demo-city.mjs'
import { readFile, writeFile, mkdir, copyFile, readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import path from 'node:path'
const root = path.dirname(fileURLToPath(import.meta.url))
const src = path.join(root,'src')
const out = path.join(root,'build')
const android = path.join(root,'../skylens-mobile-android-source/app/src/main')
const desktop = path.join(root,'../skylens-desktop-source')
const app = path.join(android,'assets/web')
const files = new Map()
async function collect(dir,skip) {
  const names = await readdir(dir,{recursive:true,withFileTypes:true})
  for (const item of names) {
    if (!item.isFile()) continue
    const full=path.join(item.parentPath,item.name)
    const name=path.relative(dir,full).split(path.sep).join('/')
    if (name!==skip) files.set(name,full)
  }
}
await collect(app,'index.html')
await collect(src,'sw.js')
files.set('icon-192.png',path.join(android,'res/mipmap-xxxhdpi/ic_launcher.png'))
files.set('atlas-cover.png',path.join(root,'../skylens-atlas-mod/Properties/Thumbnail.png'))
files.set('inflate.js',path.join(desktop,'node_modules/pako/dist/pako_inflate.min.js'))
files.set('LICENSE.txt',path.join(root,'../LICENSE.txt'))
const [page,sw,notice,license] = await Promise.all([
  readFile(path.join(app,'index.html'),'utf8'),readFile(path.join(src,'sw.js'),'utf8'),
  readFile(path.join(desktop,'THIRD_PARTY_NOTICES.txt'),'utf8'),readFile(path.join(desktop,'node_modules/pako/LICENSE'),'utf8')
])
const viewer=page.replace(/<title>.*?<\/title>/,'<title>SKYLENS Atlas Web</title>\n<link rel="manifest" href="./app.webmanifest"><link rel="stylesheet" href="./view.css"><script defer src="./library.js"></script><script defer src="./view.js"></script>')
const data = await Promise.all([...files].map(async ([name,file])=>[name,await readFile(file)]))
data.push(['icon-512.png',await webIcon()],['viewer.html',viewer],['notices.txt',notice+'\n\nPako (ZIP fallback)\n'+license])
const hash=createHash('sha256').update(sw)
const assets=data.map(([name])=>name).sort()
for (const [name,body] of data.sort(([a],[b]) => a.localeCompare(b))) hash.update(name).update(body)
data.push(['sw.js',sw.replace('__REVISION__',hash.digest('hex').slice(0,20)).replace('__SHELL__',JSON.stringify(assets))])
await Promise.all(data.map(async ([name,body])=>{
  const target=path.join(out,name)
  await mkdir(path.dirname(target),{recursive:true})
  await writeFile(target,body)
}))
// Keep the showcase demo outside the precache shell so first-load offline caching stays fast.
const demo = buildDemoCityZip()
await mkdir(path.join(out, 'demo'), { recursive: true })
await writeFile(path.join(out, 'demo/harborview-demo.zip'), demo.zip)
console.log('SKYLENS Atlas Web · '+data.length+' assets + demo ('+Math.round(demo.zip.length/1024)+' KiB) · '+out)
