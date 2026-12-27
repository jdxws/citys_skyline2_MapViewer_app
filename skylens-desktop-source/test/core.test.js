'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const { execFileSync } = require('node:child_process')
const { Library } = require('../src/core/library')
const { importPath, findSnapshots, ImportError } = require('../src/core/importer')
const { createMapServer } = require('../src/core/server')

const GEOMETRY = {
  'Building_Boundary.json': 'Polygon', 'Network_Centerline.json': 'LineString', 'Area_Boundary.json': 'Polygon',
  'POI_Location.json': 'Point', 'Route_Centerline.json': 'LineString', 'Zoning_Boundary.json': 'Polygon',
  'Network_Boundary.json': 'Polygon',
}

async function tmp(label) { return fs.mkdtemp(path.join(os.tmpdir(), `skylens-${label}-`)) }

/** 生成一个很小的、已处理好的快照目录 */
async function makeSnapshot(dir, id = 'aaaaaaaaaaaaaaaa') {
  await fs.mkdir(path.join(dir, 'GeoJSON'), { recursive: true })
  const files = {}
  for (const [file, type] of Object.entries(GEOMETRY)) {
    const coordinates = type === 'Point' ? [0, 0] : type === 'LineString' ? [[0, 0], [1, 1]] : [[[0, 0], [1, 0], [1, 1], [0, 0]]]
    const body = { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type, coordinates }, properties: { Object: 'x' } }] }
    await fs.writeFile(path.join(dir, 'GeoJSON', file), JSON.stringify(body))
    files[file] = { features: 1 }
  }
  await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ datasetId: id, files }))
  await fs.writeFile(path.join(dir, 'water-mask.png'), 'png')
  return dir
}

async function makeLibrary() {
  const lib = new Library(await tmp('lib'))
  await lib.init()
  return lib
}

test('轻量快照、完整快照在桌面地图库共存，重命名保留轻量标识', async () => {
  const lib = await makeLibrary()
  const root = await tmp('pair')
  const full = await makeSnapshot(path.join(root,'full'))
  const lite = await makeSnapshot(path.join(root,'lite'),'bbbbbbbbbbbbbbbb')
  const manifestFile = path.join(lite,'manifest.json')
  const manifest = JSON.parse(await fs.readFile(manifestFile,'utf8'))
  manifest.archiveProfile = 'lite-v1'
  manifest.sourceDatasetId = 'aaaaaaaaaaaaaaaa'
  for (const key of ['Network_Boundary.json','Zoning_Boundary.json']) {
    await fs.unlink(path.join(lite,'GeoJSON',key))
    delete manifest.files[key]
  }
  await fs.writeFile(manifestFile,JSON.stringify(manifest))
  const [a] = await importPath(full,lib)
  const [b] = await importPath(lite,lib)
  assert.equal(a.lite,false)
  assert.equal(b.lite,true)
  await lib.rename(b.id,'测试轻量')
  assert.equal((await lib.get(b.id)).lite,true)
  assert.equal((await lib.get(a.id)).name,'full')
  assert.equal((await lib.list()).length,2)
})

test('history access only serves the four summary files for imported snapshots',async t=>{
  const lib=await makeLibrary()
  const root=await tmp('atlas-history')
  const a=await makeSnapshot(path.join(root,'one'),'aaaaaaaaaaaaaaaa')
  const b=await makeSnapshot(path.join(root,'two'),'bbbbbbbbbbbbbbbb')
  await importPath(a,lib)
  await importPath(b,lib)
  const server=await createMapServer({appDir:root,dataDir:lib.dataDir('aaaaaaaaaaaaaaaa'),library:lib})
  t.after(()=>server.close())
  const list=await fetch(server.url+'atlas-history.json').then(r=>r.json())
  assert.equal(list.length,2)
  assert.ok(list.every(row=>!('source' in row)))
  const base=server.url+'atlas-history/bbbbbbbbbbbbbbbb/'
  assert.equal((await fetch(base+'GeoJSON/Area_Boundary.json')).status,200)
  assert.equal((await fetch(base+'GeoJSON/Building_Boundary.json')).status,404)
  await lib.remove('bbbbbbbbbbbbbbbb')
  assert.equal((await fetch(base+'manifest.json')).status,404)
})

test('findSnapshots：直接目录、dist/data、多层嵌套、无关目录', async () => {
  const root = await tmp('find')
  await makeSnapshot(path.join(root, 'direct'))
  await makeSnapshot(path.join(root, 'dist', 'data'))
  await makeSnapshot(path.join(root, 'deep', 'a', 'b'))
  await fs.mkdir(path.join(root, 'empty'))
  assert.equal((await findSnapshots(path.join(root, 'direct'))).length, 1)
  assert.equal((await findSnapshots(path.join(root, 'dist'))).length, 1)
  assert.equal((await findSnapshots(path.join(root, 'deep')))[0].dir, path.join(root, 'deep', 'a', 'b'))
  assert.deepEqual(await findSnapshots(path.join(root, 'empty')), [])
})

test('importPath：快照文件夹 → 地图库，重复导入保留自定义名称', async () => {
  const lib = await makeLibrary()
  const src = await makeSnapshot(path.join(await tmp('src'), 'mycity'))
  const progress = []
  const [entry] = await importPath(src, lib, { onProgress: p => progress.push(p.fraction) })
  assert.equal(entry.id, 'aaaaaaaaaaaaaaaa')
  assert.equal(entry.name, 'mycity')
  assert.equal(entry.stats.buildings, 1)
  assert.equal(progress.at(-1), 1)
  assert.equal((await lib.list()).length, 1)

  await lib.rename(entry.id, '改过的名字')
  const [again] = await importPath(src, lib)
  assert.equal(again.name, '改过的名字')
  assert.equal((await lib.list()).length, 1)
  assert.deepEqual(await fs.readdir(lib.stagingDir), [])
})

test('导入时只计算道路和复合道路，不把步道、轨道、水路计入路段数', async () => {
  const lib = await makeLibrary()
  const src = await makeSnapshot(await tmp('road-count'))
  const file = path.join(src, 'manifest.json')
  const manifest = JSON.parse(await fs.readFile(file, 'utf8'))
  manifest.files['Network_Centerline.json'] = { features: 9959, objects: {
    Road: 4785, 'Pathway, Road': 1862, Pathway: 2257, Track: 775, Waterway: 86, Taxiway: 188, Runway: 6,
  } }
  await fs.writeFile(file, JSON.stringify(manifest))
  const [entry] = await importPath(src, lib)
  assert.equal(entry.stats.roads, 6647)
})

test('importPath：一个文件夹里有多个快照时全部导入', async () => {
  const lib = await makeLibrary()
  const root = await tmp('multi')
  await makeSnapshot(path.join(root, 's1'), '1111111111111111')
  await makeSnapshot(path.join(root, 's2'), '2222222222222222')
  const entries = await importPath(root, lib)
  assert.equal(entries.length, 2)
  assert.deepEqual((await lib.list()).map(e => e.id).sort(), ['1111111111111111', '2222222222222222'])
})

test('importPath：错误情况给出清楚的提示且不留垃圾', async () => {
  const lib = await makeLibrary()
  await assert.rejects(importPath(path.join(os.tmpdir(), 'no-such-thing'), lib), ImportError)
  const notZip = path.join(await tmp('f'), 'a.txt')
  await fs.writeFile(notZip, 'x')
  await assert.rejects(importPath(notZip, lib), /zip/)
  await assert.rejects(importPath(await tmp('empty'), lib), /没有找到地图快照/)
  const broken = await makeSnapshot(await tmp('broken'))
  await fs.rm(path.join(broken, 'GeoJSON', 'POI_Location.json'))
  await assert.rejects(importPath(broken, lib), /缺少 GeoJSON\/POI_Location\.json/)
  await fs.writeFile(path.join(broken, 'manifest.json'), JSON.stringify({ datasetId: 'nope' }))
  await assert.rejects(importPath(broken, lib), /快照 ID/)
  assert.deepEqual(await fs.readdir(lib.stagingDir), [])
  assert.equal((await lib.list()).length, 0)
})

// Windows includes bsdtar with ZIP support even when Info-ZIP is absent.
const zipTool = process.platform === 'win32' ? 'tar.exe' : 'zip'
const canZip = (() => {
  try { execFileSync(zipTool, [zipTool === 'zip' ? '-v' : '--version'], { stdio: 'ignore' }); return true }
  catch { return false }
})()
test('importPath：zip 压缩包（含外层文件夹）', { skip: !canZip && '没有可用的 ZIP 打包命令' }, async () => {
  const lib = await makeLibrary()
  const root = await tmp('zip')
  await makeSnapshot(path.join(root, 'inner'), 'bbbbbbbbbbbbbbbb')
  execFileSync(zipTool, [zipTool === 'zip' ? '-qr' : '-acf', path.join(root, 'snap.zip'), 'inner'], { cwd: root })
  const [entry] = await importPath(path.join(root, 'snap.zip'), lib)
  assert.equal(entry.id, 'bbbbbbbbbbbbbbbb')
  assert.equal(entry.name, 'snap')
  assert.deepEqual(await fs.readdir(lib.stagingDir), [])
})

test('Library：重命名校验、删除、过滤已丢失的目录', async () => {
  const lib = await makeLibrary()
  const [entry] = await importPath(await makeSnapshot(await tmp('lib-src')), lib)
  await assert.rejects(lib.rename(entry.id, '  '), /不能为空/)
  assert.throws(() => lib.dataDir('../../etc'), /无效/)
  await fs.rm(lib.dataDir(entry.id), { recursive: true })
  assert.equal((await lib.list()).length, 0)
  await lib.remove(entry.id)
})

test('createMapServer：会话、快照映射、路径穿越与主机名校验', async () => {
  const appDir = await tmp('app')
  await fs.writeFile(path.join(appDir, 'index.html'), '<html>ok</html>')
  await fs.mkdir(path.join(appDir, 'assets'))
  await fs.writeFile(path.join(appDir, 'assets', 'a.js'), 'x')
  const dataDir = await makeSnapshot(await tmp('data'), 'cccccccccccccccc')
  const server = await createMapServer({ appDir, dataDir })
  try {
    const get = async (p, headers) => new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port: server.port, path: p, headers }, res => {
        let body = ''
        res.on('data', chunk => { body += chunk })
        res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body }))
      }).on('error', reject)
    })
    assert.deepEqual(JSON.parse((await get('/session.json')).body), { snapshotId: 'cccccccccccccccc', dataRoot: 'snapshots/cccccccccccccccc/' })
    assert.equal((await get('/')).body, '<html>ok</html>')
    assert.match((await get('/assets/a.js')).type, /javascript/)
    assert.equal((await get('/snapshots/cccccccccccccccc/manifest.json')).status, 200)
    assert.equal((await get('/snapshots/cccccccccccccccc/GeoJSON/Building_Boundary.json')).status, 200)
    assert.equal((await get('/snapshots/dddddddddddddddd/manifest.json')).status, 404)
    assert.equal((await get('/snapshots/cccccccccccccccc/%2e%2e/%2e%2e/x')).status, 404)
    assert.equal((await get('/%2e%2e/%2e%2e/etc/passwd')).status, 404)
    assert.equal((await get('/session.json', { Host: 'evil.example' })).status, 403)
  } finally {
    await server.close()
  }
})
