// ZIP32, stored or deflated. Only these files may be served to the map.
'use strict'
globalThis.AtlasZip = (() => {
  const MiB = 1048576
  const core = ['Building_Boundary','Network_Centerline','Area_Boundary','Route_Centerline','POI_Location']
    .map(name => 'GeoJSON/' + name + '.json')
  const extra = ['GeoJSON/Zoning_Boundary.json', 'GeoJSON/Network_Boundary.json']
  const allowed = new Set(['manifest.json', 'water-mask.png', ...core, ...extra,
    'GeoTIFF/Elevation.tif', 'GeoJSON/Building_Heights.json', 'GeoJSON/Subway_Station_Entrances.json',
    'GeoJSON/Road_Turns.json', 'GeoJSON/Road_Traffic.json', 'Economy/DistrictEconomy.json', 'Economy/CityStatistics.json'])
  const idOK = id => typeof id === 'string' && /^[0-9a-f]{16}$/.test(id)
  const table = Uint32Array.from({length:256}, (_, n) => {
    for (let i=0; i<8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0)
    return n
  })
  function invalid(reason) { throw Error(reason || 'ZIP 文件损坏或格式不受支持') }
  async function view(file, offset, n) {
    if (offset < 0 || n < 0 || offset+n > file.size) invalid()
    return new DataView(await file.slice(offset, offset+n).arrayBuffer())
  }
  // Only read the tail, central directory and local headers. Data descriptors
  // use the sizes in the central directory, not the local header.
  async function directory(file) {
    if (!file.size || file.size > 1024*MiB) invalid('请使用 1 GiB 以内的单个快照 ZIP')
    const start = Math.max(0, file.size-65557)
    const end = await view(file, start, file.size-start)
    let at = end.byteLength-22
    while (at >= 0 && (end.getUint32(at,true) !== 0x06054b50 ||
      at + 22 + end.getUint16(at+20,true) !== end.byteLength)) at--
    if (at < 0 || end.getUint32(at+4,true)) invalid('请选择完整的 ZIP 文件，不支持分卷压缩')
    const count = end.getUint16(at+10,true)
    const size = end.getUint32(at+12,true), offset = end.getUint32(at+16,true)
    if (count > 4096 || size > 4*MiB || offset+size > start+at) invalid('请单独打包一个城市快照，使用普通 ZIP 格式')
    const central = await view(file, offset, size), list = new Map()
    let p = 0
    for (let i=0; i<count; i++) {
      if (p+46 > size || central.getUint32(p,true) !== 0x02014b50) invalid()
      const n = central.getUint16(p+28,true)
      const next = p+46+n+central.getUint16(p+30,true)+central.getUint16(p+32,true)
      if (next > size) invalid()
      const name = new TextDecoder().decode(new Uint8Array(central.buffer, p+46, n))
        .replace(/\\/g,'/').replace(/^(\.\/)+/,'')
      if (/^\/|^[a-z]:|(^|\/)\.\.(\/|$)|\0/i.test(name) || list.has(name)) invalid('ZIP 包含无效或重复的路径')
      if (!name.endsWith('/') && !name.split('/').includes('__MACOSX')) {
        list.set(name, { at:central.getUint32(p+42,true), flags:central.getUint16(p+8,true),
          method:central.getUint16(p+10,true), crc:central.getUint32(p+16,true),
          compressed:central.getUint32(p+20,true), size:central.getUint32(p+24,true) })
      }
      p = next
    }
    const manifests = [...list.keys()].filter(k => /(^|\/)manifest\.json$/.test(k))
    if (!manifests.length) invalid('缺少 manifest.json，请压缩整个快照目录，或先用桌面端处理原始导出')
    if (manifests.length !== 1) invalid('请一次导入一个快照，每个 ZIP 仅保留一个 manifest.json')
    const prefix = manifests[0].slice(0,-'manifest.json'.length)
    const entries = new Map()
    let total = 0, stored = 0
    for (const key of allowed) {
      const entry = list.get(prefix+key)
      if (!entry) continue
      const {at,flags,method,compressed,size} = entry
      if ((flags & 1) || ![0,8].includes(method)) invalid('请使用未加密的标准 ZIP 压缩方式')
      if (size > (key === 'manifest.json' ? 8 : 768)*MiB || (total+=size) > 2048*MiB ||
          (stored+=compressed) > file.size || (method === 0 && compressed !== size) || !compressed)
        invalid('快照文件过大或大小异常，请改用轻量 ZIP')
      const header = await view(file,at,30)
      if (header.getUint32(0,true) !== 0x04034b50 || header.getUint16(8,true) !== method) invalid()
      const begin = at+30+header.getUint16(26,true)+header.getUint16(28,true)
      if (begin+compressed > offset) invalid()
      entries.set(key,{method,size,crc:entry.crc,blob:file.slice(begin,begin+compressed)})
    }
    return entries
  }
  function decode(entry, onBytes) {
    // Legacy libraries use Blob. A binary record stores exactly the same
    // compressed bytes and avoids hanging Blob transactions on some WebKit ports.
    let stream = (entry.blob instanceof ArrayBuffer ? new Blob([entry.blob]) : entry.blob).stream()
    if (entry.method === 8) {
      try { stream = stream.pipeThrough(new DecompressionStream('deflate-raw')) }
      catch {
        const inflater = new pako.Inflate({raw:true})
        stream = stream.pipeThrough(new TransformStream({
          transform(chunk,controller) {
            inflater.onData = value => controller.enqueue(value)
            if (!inflater.push(chunk,false)) invalid()
          },
          flush(controller) {
            inflater.onData = value => controller.enqueue(value)
            if (!inflater.ended) inflater.push(new Uint8Array(0),true)
            if (inflater.err || !inflater.ended) invalid()
          }
        }))
      }
    }
    let length = 0, crc = -1
    return stream.pipeThrough(new TransformStream({
      transform(chunk,controller) {
        length += chunk.length
        if (length > entry.size) invalid()
        for (let i=0; i<chunk.length; i++) crc = (crc >>> 8) ^ table[(crc ^ chunk[i]) & 255]
        if (onBytes && length < entry.size) onBytes(length)
        controller.enqueue(chunk)
      },
      flush() {
        if (length !== entry.size || (~crc >>> 0) !== entry.crc) invalid('ZIP 校验失败，请重新复制文件')
      }
    }))
  }
  async function inspect(file, progress = () => {}, {binary=false} = {}) {
    const entries = await directory(file)
    let manifest
    try { manifest = await new Response(decode(entries.get('manifest.json'))).json() }
    catch { invalid('快照清单 manifest.json 已损坏或无法解析') }
    const id = manifest?.datasetId
    if (!idOK(id)) invalid('快照编号无效，请检查 manifest.json')
    const lite = manifest.archiveProfile === 'lite-v1'
    for (const key of ['water-mask.png',...core,...(lite ? [] : extra)])
      if (!entries.has(key)) invalid('快照不完整，缺少 '+key)
    const sourceId = lite && idOK(manifest.sourceDatasetId) ? manifest.sourceDatasetId : undefined
    const payload = []
    // Report uncompressed work, not the number of files. Zoning alone can
    // represent half a city. Throttle intermediate worker messages.
    const total = [...entries.values()].reduce((sum,item) => sum+item.size,0)
    let bytes = 0, checked = 0
    for (const [key,item] of entries) {
      const report = offset => progress(key,payload.length,entries.size,checked+offset,total)
      report(0)
      // Detach the compressed payload from the file selected on the phone.
      const buffer = await item.blob.arrayBuffer()
      const blob = binary ? buffer : new Blob([buffer])
      const owned = {...item,blob}
      // The manifest was decoded above. Check every other retained entry
      // before committing, including large optional layers. Stream and discard
      // decoded chunks instead of keeping an uncompressed terrain in memory.
      if (key !== 'manifest.json') {
        let last = performance.now()
        const update = offset => {
          const now = performance.now()
          if (now - last >= 100) { last = now; report(offset) }
        }
        try { await decode(owned,update).pipeTo(new WritableStream()) }
        catch { invalid('文件校验失败，请重新复制 '+key) }
      }
      report(item.size)
      checked += item.size
      bytes += buffer.byteLength
      payload.push([key,owned])
    }
    const files = manifest.files || {}
    const roads = files['Network_Centerline.json']?.objects
    const roadCount = roads && Object.keys(roads).filter(k => k.split(',').some(v => v.trim() === 'Road'))
      .reduce((sum,k) => sum+Number(roads[k]),0)
    const rawName = (file.name || id).replace(/\.zip$/i,'').slice(0,96)
    const cityName = typeof manifest.cityName === 'string' && manifest.cityName.trim() ? manifest.cityName.trim().slice(0,96) : undefined
    const cityId = idOK(manifest.cityId) ? manifest.cityId : undefined
    const name = cityName && /^[0-9a-f]{16}(?:-lite)?(?:-\d+)?$/i.test(rawName) ? cityName : rawName
    const time = Date.parse(manifest.preparedAt)
    return {payload,meta:{id,sourceId,cityName,cityId,cityIdBasis:manifest.cityIdBasis,name,bytes,lite,imported:Date.now(),time:Number.isFinite(time)?time:null,
      roads:roadCount,buildings:files['Building_Boundary.json']?.features,
      terrain:entries.has('GeoTIFF/Elevation.tif'),traffic:entries.has('GeoJSON/Road_Traffic.json'),
      height:entries.has('GeoJSON/Building_Heights.json')}}
  }
  return {inspect,decode,idOK,allowed}
})()
