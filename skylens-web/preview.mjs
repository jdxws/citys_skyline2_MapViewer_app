// Serve only the local static build, never a snapshot or another workspace file.
import http from 'node:http'
import {readFile, readdir} from 'node:fs/promises'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
const root = fileURLToPath(new URL('./build/',import.meta.url))
const files = new Set((await readdir(root,{recursive:true,withFileTypes:true}))
  .filter(item=>item.isFile()).map(item=>path.relative(root,path.join(item.parentPath,item.name)).split(path.sep).join('/')))
const types={'.html':'text/html','.css':'text/css','.mjs':'text/javascript','.js':'text/javascript',
  '.webmanifest':'application/manifest+json','.png':'image/png','.txt':'text/plain'}
const server=http.createServer(async (req,res)=>{
  const resource=req.url.split('?')[0]
  const file=resource==='/'?'index.html':resource.slice(1)
  if (!['GET','HEAD'].includes(req.method) || !files.has(file) ||
      req.headers.host!=='127.0.0.1:'+server.address().port) {
    res.writeHead(404); res.end(); return
  }
  try {
    const data=await readFile(path.join(root,file))
    res.writeHead(200,{'Content-Type':types[path.extname(file)] || 'application/octet-stream',
      'Content-Length':data.length,'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff'})
    res.end(req.method==='HEAD'?undefined:data)
  } catch {res.writeHead(404);res.end()}
})
server.on('error',e=>{console.error(e.message);process.exitCode=1})
server.listen(Number(process.argv[2] || 43830),'127.0.0.1',()=>{
  console.log('SKYLENS Atlas Web  http://127.0.0.1:'+server.address().port+'/')
  console.log('Press Ctrl+C to stop preview.')
})
