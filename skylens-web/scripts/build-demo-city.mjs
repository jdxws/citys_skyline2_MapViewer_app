// Builds a compact, self-contained procedural showcase city ("海湾新城 · Harborview")
// exercising every SKYLENS Atlas feature (3D terrain & contours, 3D skyline, elevated bridge,
// mountain tunnel, traffic, transit routing, subway diagram, choropleth, charts, and elevation profile)
// without bundling any personal user save files.
import { createHash } from 'node:crypto'
import { deflateRawSync } from 'node:zlib'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(path.resolve(here, '../../skylens-desktop-source/package.json'))
const { PNG } = require('pngjs')
const proj4 = require('proj4')

const UTM31 = '+proj=utm +zone=31 +datum=WGS84 +units=m +no_defs'
const proj = proj4('EPSG:4326', UTM31)
const toLonLat = (east, north) => proj.inverse([east, north])
const round6 = n => Math.round(n * 1e6) / 1e6

// Deterministic PRNG for reproducible builds
function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Synthetic terrain field in UTM meters centered at (500000, 0), span ±3600m
const CX = 500000, CY = 0, HALF = 3600
const LEFT = CX - HALF, RIGHT = CX + HALF, BOTTOM = CY - HALF, TOP = CY + HALF

function isWater(east, north) {
  const x = east - CX, y = north - CY
  // Southern harbor bay with curved coastline + eastern harbor cove + river mouth
  const coast = -1450 + 260 * Math.sin(x / 950) + 140 * Math.cos((x + 600) / 520)
  // Small scenic bay island centered at (x=-350, y=-2250)
  const islandDist = Math.hypot((x + 350) / 620, (y + 2250) / 340)
  if (y < coast && islandDist > 1.0) return true
  // Meandering river flowing from NE down into the bay around x = 680
  const riverCenter = 760 + 240 * Math.sin(y / 900)
  const riverHalfW = y < -400 ? 155 : 105
  if (y < 2000 && Math.abs(x - riverCenter) < riverHalfW) return true
  return false
}

function elevationAt(east, north) {
  const x = east - CX, y = north - CY
  if (isWater(east, north)) return 4
  const coast = -1450 + 260 * Math.sin(x / 950) + 140 * Math.cos((x + 600) / 520)
  let h = 14 + Math.max(0, (y - coast) * 0.011)
  // Bay island gentle hill
  const islandDist = Math.hypot((x + 350) / 620, (y + 2250) / 340)
  if (islandDist < 1.0) h = 10 + 34 * (1 - islandDist * islandDist)
  // Northern twin-peak mountain ridge (ideal for contours, 3D mountains, and mountain tunnel!)
  const p1 = Math.exp(-(((x + 950) ** 2) / (1150 ** 2) + ((y - 2350) ** 2) / (760 ** 2))) * 355
  const p2 = Math.exp(-(((x - 1350) ** 2) / (1050 ** 2) + ((y - 2550) ** 2) / (780 ** 2))) * 290
  const ridge = Math.exp(-(((y - 2420) ** 2) / (680 ** 2))) * 125 * Math.exp(-((x ** 2) / (2600 ** 2)))
  // Western gentle scenic foothill
  const westHill = Math.exp(-(((x + 2550) ** 2) / (820 ** 2) + ((y - 120) ** 2) / (980 ** 2))) * 145
  h += p1 + p2 + ridge + westHill
  // River valley carving
  const riverCenter = 760 + 240 * Math.sin(y / 900)
  const rDist = Math.abs(x - riverCenter)
  if (y < 2100 && rDist < 360) {
    const t = Math.max(0, Math.min(1, (rDist - 110) / 250))
    h = 10 + (h - 10) * (t * t * (3 - 2 * t))
  }
  return Math.max(6, h)
}

function buildWaterPng(size = 256) {
  let waterPixels = 0
  const png = new PNG({ width: size, height: size })
  for (let row = 0; row < size; row++) {
    const north = TOP - ((row + 0.5) / size) * (TOP - BOTTOM)
    for (let col = 0; col < size; col++) {
      const east = LEFT + ((col + 0.5) / size) * (RIGHT - LEFT)
      const idx = (row * size + col) * 4
      if (isWater(east, north)) {
        waterPixels++
        png.data[idx] = 154
        png.data[idx + 1] = 212
        png.data[idx + 2] = 234
        png.data[idx + 3] = 255
      } else {
        png.data[idx + 3] = 0
      }
    }
  }
  return {waterPng: PNG.sync.write(png), waterPixels}
}

// Write valid uncompressed Int16 single-band GeoTIFF matching readTerrainTiff() strictly.
function buildElevationTiff(size = 128) {
  const pixelSize = (RIGHT - LEFT) / size
  const pixelBytes = size * size * 2
  const numEntries = 13
  const ifdOffset = 8
  const ifdSize = 2 + numEntries * 12 + 4
  let extraOffset = ifdOffset + ifdSize
  const scaleOff = extraOffset; extraOffset += 24 // 3 doubles
  const tieOff = extraOffset; extraOffset += 48   // 6 doubles
  const geoKeysOff = extraOffset; extraOffset += 24 // 12 uint16 (header + 2 keys)
  const nodataStr = '-32768\0'
  const nodataOff = extraOffset; extraOffset += nodataStr.length + (nodataStr.length % 2)
  const dataOff = extraOffset
  const totalSize = dataOff + pixelBytes

  const buf = Buffer.alloc(totalSize)
  buf.write('II', 0, 'ascii')
  buf.writeUInt16LE(42, 2)
  buf.writeUInt32LE(ifdOffset, 4)
  buf.writeUInt16LE(numEntries, ifdOffset)

  let pos = ifdOffset + 2
  const putTag = (tag, type, count, valOrOff) => {
    buf.writeUInt16LE(tag, pos)
    buf.writeUInt16LE(type, pos + 2)
    buf.writeUInt32LE(count, pos + 4)
    buf.writeUInt32LE(valOrOff, pos + 8)
    pos += 12
  }
  // Sorted strictly ascending by TIFF tag ID
  putTag(256, 4, 1, size)         // ImageWidth
  putTag(257, 4, 1, size)         // ImageLength
  putTag(258, 3, 1, 16)           // BitsPerSample
  putTag(259, 3, 1, 1)            // Compression = None
  putTag(273, 4, 1, dataOff)      // StripOffsets
  putTag(277, 3, 1, 1)            // SamplesPerPixel
  putTag(278, 4, 1, size)         // RowsPerStrip
  putTag(279, 4, 1, pixelBytes)   // StripByteCounts
  putTag(339, 3, 1, 2)            // SampleFormat = Int (2)
  putTag(33550, 12, 3, scaleOff)  // ModelPixelScaleTag
  putTag(33922, 12, 6, tieOff)    // ModelTiepointTag
  putTag(34735, 3, 12, geoKeysOff)// GeoKeyDirectoryTag
  putTag(42113, 2, nodataStr.length, nodataOff) // GDAL_NODATA
  buf.writeUInt32LE(0, pos)

  buf.writeDoubleLE(pixelSize, scaleOff)
  buf.writeDoubleLE(pixelSize, scaleOff + 8)
  buf.writeDoubleLE(0, scaleOff + 16)

  buf.writeDoubleLE(0, tieOff)
  buf.writeDoubleLE(0, tieOff + 8)
  buf.writeDoubleLE(0, tieOff + 16)
  buf.writeDoubleLE(LEFT, tieOff + 24)
  buf.writeDoubleLE(TOP, tieOff + 32)
  buf.writeDoubleLE(0, tieOff + 40)

  // GeoKeyDirectory: [1,1,0,2, 1025,0,1,1 (RasterPixelIsArea), 3072,0,1,32631 (WGS84 UTM 31N)]
  const geoKeys = [1, 1, 0, 2, 1025, 0, 1, 1, 3072, 0, 1, 32631]
  geoKeys.forEach((v, i) => buf.writeUInt16LE(v, geoKeysOff + i * 2))
  buf.write(nodataStr, nodataOff, 'ascii')

  for (let row = 0; row < size; row++) {
    const north = TOP - ((row + 0.5) / size) * (TOP - BOTTOM)
    for (let col = 0; col < size; col++) {
      const east = LEFT + ((col + 0.5) / size) * (RIGHT - LEFT)
      const h = Math.round(elevationAt(east, north))
      buf.writeInt16LE(h, dataOff + (row * size + col) * 2)
    }
  }
  return buf
}

// CRC32 + minimal ZIP32 writer (Deflate + Store)
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0)
  return n >>> 0
})
function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = (c >>> 8) ^ CRC_TABLE[(c ^ buf[i]) & 0xff]
  return (~c) >>> 0
}
function packZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, raw] of entries) {
    const nameBuf = Buffer.from(name, 'utf8')
    const data = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'utf8')
    const compressed = deflateRawSync(data, { level: 9 })
    const useDeflate = compressed.length < data.length
    const body = useDeflate ? compressed : data
    const method = useDeflate ? 8 : 0
    const crc = crc32(data)

    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0)
    lh.writeUInt16LE(20, 4)
    lh.writeUInt16LE(0x0800, 6)
    lh.writeUInt16LE(method, 8)
    lh.writeUInt32LE(crc, 14)
    lh.writeUInt32LE(body.length, 18)
    lh.writeUInt32LE(data.length, 22)
    lh.writeUInt16LE(nameBuf.length, 26)
    locals.push(lh, nameBuf, body)

    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0)
    ch.writeUInt16LE(20, 4)
    ch.writeUInt16LE(20, 6)
    ch.writeUInt16LE(0x0800, 8)
    ch.writeUInt16LE(method, 10)
    ch.writeUInt32LE(crc, 16)
    ch.writeUInt32LE(body.length, 20)
    ch.writeUInt32LE(data.length, 24)
    ch.writeUInt16LE(nameBuf.length, 28)
    ch.writeUInt32LE(offset, 42)
    centrals.push(ch, nameBuf)

    offset += 30 + nameBuf.length + body.length
  }
  const cdBuf = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cdBuf, eocd])
}

function pt3(x, y, zOverride) {
  const east = CX + x, north = CY + y
  const [lon, lat] = toLonLat(east, north)
  const z = zOverride !== undefined ? zOverride : elevationAt(east, north)
  return [round6(lon), round6(lat), Math.round(z * 10) / 10]
}
function rectPoly(cx, cy, w, h) {
  const hw = w / 2, hh = h / 2
  const c = [
    pt3(cx - hw, cy - hh), pt3(cx + hw, cy - hh),
    pt3(cx + hw, cy + hh), pt3(cx - hw, cy + hh),
  ]
  return [[c[0].slice(0, 2), c[1].slice(0, 2), c[2].slice(0, 2), c[3].slice(0, 2), c[0].slice(0, 2)]]
}
function roadPolyFromLine(ptsMeters, width) {
  const hw = width * 0.5
  const leftPts = [], rightPts = []
  for (let i = 0; i < ptsMeters.length; i++) {
    const a = ptsMeters[Math.max(0, i - 1)], b = ptsMeters[Math.min(ptsMeters.length - 1, i + 1)]
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy) || 1
    const nx = -dy / len, ny = dx / len
    const [x, y, z] = ptsMeters[i]
    leftPts.push(pt3(x + nx * hw, y + ny * hw, z))
    rightPts.push(pt3(x - nx * hw, y - ny * hw, z))
  }
  const ring = [...leftPts, ...rightPts.reverse(), leftPts[0]]
  return [ring]
}

export function buildDemoCityZip() {
  const rand = mulberry32(20260300)

  // 1. Districts (4 distinct urban areas for Choropleth, Compare, and Economy)
  const districts = [
    { name: '滨海商务区', box: [-1550, -1180, 480, 320], popM: 28400, popF: 29900, hh: 26200, emp: 68400, comp: 1420, age: 34.2, wage: 4820, profit: 148000000, gdp: 3820000000, tax: 412000000, inc: 1650000000, elec: 98000, water: 64000, stu: 8200, pat: 410 },
    { name: '老城文化区', box: [-2150, 320, -100, 1520], popM: 25100, popF: 26800, hh: 21400, emp: 31200, comp: 860, age: 41.8, wage: 3490, profit: 64000000, gdp: 1940000000, tax: 205000000, inc: 980000000, elec: 72000, water: 58000, stu: 11400, pat: 520 },
    { name: '山麓科教区', box: [-100, 320, 1980, 1680], popM: 21800, popF: 22400, hh: 18600, emp: 42500, comp: 980, age: 29.6, wage: 4380, profit: 96000000, gdp: 2680000000, tax: 288000000, inc: 1210000000, elec: 84000, water: 51000, stu: 19600, pat: 240 },
    { name: '东港工业区', box: [960, -1250, 2650, 320], popM: 16900, popF: 15120, hh: 13800, emp: 38900, comp: 1120, age: 37.5, wage: 3620, profit: 112000000, gdp: 2350000000, tax: 254000000, inc: 890000000, elec: 136000, water: 89000, stu: 4100, pat: 180 },
  ]

  const areaFeatures = districts.map(d => {
    const [x1, y1, x2, y2] = d.box
    const ring = [pt3(x1, y1), pt3(x2, y1), pt3(x2, y2), pt3(x1, y2), pt3(x1, y1)].map(p => p.slice(0, 2))
    return {
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [ring] },
      properties: {
        Name: d.name, Object: 'District', Area: Math.abs((x2 - x1) * (y2 - y1)),
        Resident_Male: d.popM, Resident_Female: d.popF, Household: d.hh,
        Employee: d.emp, Company: d.comp, Labor: Math.round((d.popM + d.popF) * 0.62),
        Age: d.age, SexRatio: Math.round((d.popM / d.popF) * 1000) / 10,
        Wage: d.wage, Profit: Math.round(d.profit / d.comp), ProfitTotal: d.profit,
      },
    }
  })

  // 2. Road & Track Network (with Elevated Cross-Bay Bridge + Mountain Tunnel!)
  const netFeatures = []
  const netBoundFeatures = []
  const trafficRoads = {}

  const addRoad = (name, category, width, limit, form, ptsMeters, speedPair, obj = 'Road') => {
    const coords = ptsMeters.map(([x, y, z]) => pt3(x, y, z))
    let len = 0
    for (let i = 1; i < ptsMeters.length; i++) len += Math.hypot(ptsMeters[i][0] - ptsMeters[i - 1][0], ptsMeters[i][1] - ptsMeters[i - 1][1])
    const idx = netFeatures.length
    const props = {
      Name: name, Asset: name, Object: obj, Category: category, Direction: 'Both',
      Form: form, Width: width, Limit: limit, Length: Math.round(len * 10) / 10,
      Elevation: coords[0][2], Lane: width >= 20 ? 6 : width >= 14 ? 4 : 2, Volume: 0,
    }
    netFeatures.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: props })
    netBoundFeatures.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: roadPolyFromLine(ptsMeters, width) }, properties: props })
    if (obj === 'Road' && speedPair) trafficRoads[idx] = speedPair
  }

  // Urban grid avenues & streets (West side: CBD + Old Town)
  const xsWest = [-1400, -1000, -600, -200, 200]
  const ysSouth = [-950, -600, -250, 100, 450, 800, 1150]
  const nsNames = ['西岸大道', '滨海一路', '中央大街', '金融中路', '沿河大道']
  const ewNames = ['海湾南路', '港口大道', '市政干道', '文化街', '老城北路', '学院南路', '山麓大道']

  for (let i = 0; i < xsWest.length; i++) {
    for (let j = 0; j < ysSouth.length - 1; j++) {
      const x = xsWest[i], y1 = ysSouth[j], y2 = ysSouth[j + 1]
      if (isWater(CX + x, CY + y1) || isWater(CX + x, CY + y2)) continue
      const major = i === 2 || i === 0
      const speedA = i === 2 && j >= 1 && j <= 3 ? 0.24 : (0.55 + rand() * 0.4)
      const speedB = i === 2 && j >= 1 && j <= 3 ? 0.42 : (0.60 + rand() * 0.35)
      addRoad(nsNames[i], major ? 'Large' : 'Medium', major ? 20 : 12, major ? 60 : 50, 'Normal',
        [[x, y1], [x, (y1 + y2) / 2], [x, y2]], [Math.round(speedA * 100) / 100, Math.round(speedB * 100) / 100])
    }
  }
  for (let j = 0; j < ysSouth.length; j++) {
    for (let i = 0; i < xsWest.length - 1; i++) {
      const y = ysSouth[j], x1 = xsWest[i], x2 = xsWest[i + 1]
      if (isWater(CX + x1, CY + y) || isWater(CX + x2, CY + y)) continue
      const major = j === 1 || j === 3 || j === 6
      const congested = j === 1 && (i === 1 || i === 2)
      addRoad(ewNames[j], major ? 'Large' : 'Medium', major ? 18 : 11, major ? 60 : 40, 'Normal',
        [[x1, y], [(x1 + x2) / 2, y], [x2, y]],
        congested ? [0.28, 0.36] : [Math.round((0.62 + rand() * 0.34) * 100) / 100, Math.round((0.65 + rand() * 0.32) * 100) / 100])
    }
  }

  // East side grid (East Harbor + Foothill Tech)
  const xsEast = [1200, 1600, 2000, 2400]
  const ysEast = [-950, -600, -250, 100, 450, 800, 1150]
  for (let i = 0; i < xsEast.length; i++) {
    for (let j = 0; j < ysEast.length - 1; j++) {
      const x = xsEast[i], y1 = ysEast[j], y2 = ysEast[j + 1]
      if (isWater(CX + x, CY + y1) || isWater(CX + x, CY + y2)) continue
      addRoad(i === 0 ? '东港大道' : `港口${i}路`, i === 0 ? 'Large' : 'Medium', i === 0 ? 18 : 12, 50, 'Normal',
        [[x, y1], [x, y2]], [Math.round((0.58 + rand() * 0.38) * 100) / 100, Math.round((0.60 + rand() * 0.36) * 100) / 100])
    }
  }
  for (let j = 0; j < ysEast.length; j++) {
    for (let i = 0; i < xsEast.length - 1; i++) {
      const y = ysEast[j], x1 = xsEast[i], x2 = xsEast[i + 1]
      if (isWater(CX + x1, CY + y) || isWater(CX + x2, CY + y)) continue
      addRoad(j >= 4 ? '科教横路' : '东港横路', j === 1 || j === 4 ? 'Large' : 'Medium', 14, 50, 'Normal',
        [[x1, y], [x2, y]], [Math.round((0.65 + rand() * 0.32) * 100) / 100, Math.round((0.68 + rand() * 0.3) * 100) / 100])
    }
  }

  // 3D Elevated Bridges crossing the river (y = -600, y = 100, y = 800) & Coastal Bay Highway Viaduct
  for (const [bName, y] of [['海湾跨河大桥', -600], ['市政高架桥', 100], ['科教大桥', 800]]) {
    const zDeck = Math.max(elevationAt(CX + 200, CY + y), elevationAt(CX + 1200, CY + y)) + 16
    addRoad(bName, 'Highway', 22, 100, 'Elevated',
      [[200, y, elevationAt(CX + 200, CY + y) + 1], [450, y, zDeck], [700, y, zDeck + 4], [950, y, zDeck], [1200, y, elevationAt(CX + 1200, CY + y) + 1]],
      y === -600 ? [0.22, 0.38] : [0.76, 0.82])
  }

  // Elevated Scenic Bay Island Bridge (CBD -> Harbor Island)
  addRoad('明珠跨海大桥', 'Highway', 20, 80, 'Elevated',
    [[-600, -950, elevationAt(CX - 600, CY - 950) + 1], [-520, -1450, 32], [-430, -1850, 36], [-350, -2150, elevationAt(CX - 350, CY - 2150) + 1]],
    [0.84, 0.88])

  // Northern Mountain Tunnel Express (Surface approach -> True-elevation Tunnel under 350m mountain -> Surface exit)
  const tunZ = 105
  addRoad('北山快速路南引道', 'Highway', 20, 100, 'Normal', [[-600, 1150], [-600, 1550]], [0.74, 0.78])
  addRoad('北山穿山隧道', 'Highway', 20, 100, 'Tunnel', [[-600, 1550, tunZ], [-600, 2250, tunZ], [-600, 2950, tunZ]], [0.89, 0.91])
  addRoad('北山快速路北引道', 'Highway', 20, 100, 'Normal', [[-600, 2950], [-600, 3300]], [0.92, 0.94])

  // Subway Track corridor
  addRoad('地铁1号线轨道', 'Subway', 10, 120, 'Normal', [[-1400, -600], [-600, -600], [200, -600], [1200, -600], [2000, -600]], null, 'Track')

  // 3. Buildings & 3D Heights (CBD skyscrapers + neighborhoods + parks)
  const buildingFeatures = []
  const heightFeatures = []
  let eid = 1000
  const addBuilding = (cx, cy, w, h, name, zone, category, heightM, district) => {
    if (isWater(CX + cx, CY + cy)) return
    const id = eid++
    const baseZ = elevationAt(CX + cx, CY + cy)
    const poly = rectPoly(cx, cy, w, h)
    const [lon, lat] = toLonLat(CX + cx, CY + cy)
    buildingFeatures.push({
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: poly },
      properties: {
        entity_index: id, Name: name, Asset: name, Object: 'Building',
        Category: category, Zoning: zone, Zone: zone, Address_District: district,
        Elevation: Math.round(baseZ * 10) / 10, Level: 5,
        Household: zone === 'Residential' ? 42 : 0, Employee: zone === 'Office' ? 120 : 35,
      },
    })
    if (heightM > 0) {
      heightFeatures.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [round6(lon), round6(lat)] },
        properties: {
          entity_index: id, height_m: Math.round(heightM * 10) / 10,
          base_elevation_m: Math.round(baseZ * 10) / 10,
          roof_elevation_m: Math.round((baseZ + heightM) * 10) / 10,
          height_source: 'cs2:mesh-bounds',
        },
      })
    }
  }

  // Waterfront CBD Towers + Downtown blocks
  for (let gx = -1300; gx <= 120; gx += 160) {
    for (let gy = -860; gy <= 1060; gy += 150) {
      if (Math.abs((gx + 1400) % 400) < 35 || Math.abs((gy + 950) % 350) < 35) continue
      const inCBD = gy < 260 && gx > -1100
      const inOldTown = gy >= 260
      const distToCore = Math.hypot(gx + 550, gy + 450)
      const isPark = !inCBD && rand() < 0.08
      const zone = isPark ? 'None' : inCBD ? (rand() < 0.65 ? 'Office' : 'Commercial') : (rand() < 0.72 ? 'Residential' : 'Commercial')
      const cat = isPark ? 'Public, Park' : 'Property'
      const hM = isPark ? 0 : inCBD ? Math.max(38, 215 - distToCore * 0.22 + (rand() - 0.5) * 45) : (18 + rand() * 38)
      const w = 54 + rand() * 32, l = 48 + rand() * 30
      const name = isPark ? '海湾绿地公园' : inCBD ? `海湾金融中心 ${eid - 999}` : `老城锦苑 ${eid - 999}`
      addBuilding(gx, gy, w, l, name, zone, cat, hM, inOldTown ? '老城文化区' : '滨海商务区')
    }
  }

  // East Harbor & Foothill Tech buildings
  for (let gx = 1320; gx <= 2300; gx += 180) {
    for (let gy = -840; gy <= 1040; gy += 165) {
      if (Math.abs((gx - 1200) % 400) < 35 || Math.abs((gy + 950) % 350) < 35) continue
      const north = gy >= 280
      const zone = north ? (rand() < 0.5 ? 'Office' : 'Residential') : 'Industrial'
      const cat = north && rand() < 0.14 ? 'Public, Education' : 'Property'
      const hM = north ? (26 + rand() * 62) : (14 + rand() * 18)
      addBuilding(gx, gy, 62 + rand() * 34, 52 + rand() * 26,
        north ? `海湾科创园 ${eid - 999}` : `东港智造厂 ${eid - 999}`,
        cat.includes('Education') ? 'None' : zone, cat, hM, north ? '山麓科教区' : '东港工业区')
    }
  }

  // Harbor Island landmark tower
  addBuilding(-350, -2200, 90, 90, '海湾灯塔观景中心', 'Commercial', 'Property, Public, Park', 128, '滨海商务区')

  // 4. Transit Stations, Routes & POIs (3 Subway lines + 1 Bus line for Routing & Subway Map Export)
  const stations = [
    { id: 9001, name: '西岸广场', x: -1400, y: -600 },
    { id: 9002, name: '海湾门户', x: -600, y: -600 },
    { id: 9003, name: '中央广场', x: 200, y: -600 },
    { id: 9004, name: '东港枢纽', x: 1200, y: -600 },
    { id: 9005, name: '东港码头', x: 2000, y: -600 },
    { id: 9006, name: '明珠岛', x: -350, y: -2150 },
    { id: 9007, name: '市政中心', x: -600, y: 100 },
    { id: 9008, name: '老城东门', x: -600, y: 800 },
    { id: 9009, name: '北山公园', x: -600, y: 1150 },
    { id: 9010, name: '大学城', x: 1200, y: 800 },
    { id: 9011, name: '科创中心', x: 2000, y: 800 },
    { id: 9012, name: '沿河广场', x: 200, y: 100 },
  ]
  const byStation = Object.fromEntries(stations.map(s => [s.id, s]))

  const poiFeatures = stations.map(s => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: pt3(s.x, s.y) },
    properties: { Name: s.name, StopId: s.id, Category: 'StopSubway', Object: 'POITransport' },
  }))
  // Add notable civic POIs
  for (const [name, x, y, cat] of [
    ['海湾中心医院', -200, 100, 'Hospital'],
    ['海湾理工大学', 1600, 800, 'University'],
    ['滨海市民公园', -1000, -250, 'Park'],
    ['海湾国际会议中心', -600, -950, 'Landmark'],
  ]) {
    poiFeatures.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: pt3(x, y) },
      properties: { Name: name, Category: cat, Object: 'POIPublic' },
    })
  }

  const makeRoute = (name, num, color, transport, stopIds) => {
    const coords = stopIds.map(id => pt3(byStation[id].x, byStation[id].y))
    return {
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: coords },
      properties: {
        Name: name, Route: String(num), Color: color, Transport: transport,
        Object: 'RoutePassenger', Stop: stopIds.length, StopOrder: stopIds,
        Cyclic: false, Vehicle: 8, Passenger: 1840, Usage: 58.4,
      },
    }
  }
  const routeFeatures = [
    makeRoute('1号线 · 滨海线', 1, '#1e88e5', 'Subway', [9001, 9002, 9003, 9004, 9005]),
    makeRoute('2号线 · 山海快线', 2, '#e53935', 'Subway', [9006, 9002, 9007, 9008, 9009]),
    makeRoute('3号线 · 科教线', 3, '#2e9d68', 'Subway', [9007, 9012, 9003, 9004, 9010, 9011]),
    makeRoute('101路 · 滨海观光', 101, '#f39c12', 'Bus', [9001, 9002, 9012, 9008]),
  ]

  // 5. Compact Zoning + Summary
  const zoningFeatures = []
  for (let i = 0; i < 40; i++) {
    const x = -1200 + (i % 8) * 180, y = -800 + Math.floor(i / 8) * 240
    if (isWater(CX + x, CY + y)) continue
    zoningFeatures.push({
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: rectPoly(x, y, 48, 48) },
      properties: { Object: 'Zoning', Category: i < 16 ? 'Office' : i < 30 ? 'Residential' : 'Commercial', Density: 'High' },
    })
  }

  // 6. City Statistics & District Economy
  const treasuryHistory = Array.from({ length: 32 }, (_, i) => ({
    daysAgo: Math.round((31 - i) * 1.5 * 10) / 10,
    treasury: Math.round(12500000 + i * 1180000 + Math.sin(i * 0.45) * 950000),
  }))
  const cityStatistics = {
    schemaVersion: 1,
    source: 'CitiesSkylinesII',
    cityName: '海湾新城 · Harborview',
    gameTime: '2030-06-15T14:30:00',
    demographics: {
      population: 186420,
      unemploymentRate: 4.82,
      workforce: 112600,
      employed: 107170,
      age: { child: 34200, teen: 24800, adult: 94120, senior: 33300 },
      education: { uneducated: 14800, poorlyEducated: 26400, educated: 48200, wellEducated: 56400, highlyEducated: 40620 },
    },
    finance: {
      monthlyRevenue: 24860000,
      monthlyExpenses: 19420000,
      monthlyBalance: 5440000,
      treasuryHistory,
    },
  }

  const districtEconomy = {
    schemaVersion: 1,
    source: 'DistrictEconomy',
    sourceAssemblyVersion: '1.0.0.0',
    history: {
      CurrentYear: 2030, ObservedDays: 6, DaysPerYear: 12,
      Current: districts.map(d => ({ Name: d.name, GDP: Math.round(d.gdp * 0.52), Population: d.popM + d.popF, AreaKm2: Math.abs((d.box[2] - d.box[0]) * (d.box[3] - d.box[1])) / 1e6 })),
      Forecast: districts.map(d => ({ Name: d.name, GDP: Math.round(d.gdp * 1.04), Population: d.popM + d.popF, AreaKm2: Math.abs((d.box[2] - d.box[0]) * (d.box[3] - d.box[1])) / 1e6 })),
      Years: [
        { Year: 2028, CityGDP: 8640000000, Districts: districts.map(d => ({ Name: d.name, GDP: Math.round(d.gdp * 0.8), Population: Math.round((d.popM + d.popF) * 0.82), AreaKm2: Math.abs((d.box[2] - d.box[0]) * (d.box[3] - d.box[1])) / 1e6 })) },
        { Year: 2029, CityGDP: 9920000000, Districts: districts.map(d => ({ Name: d.name, GDP: Math.round(d.gdp * 0.92), Population: Math.round((d.popM + d.popF) * 0.93), AreaKm2: Math.abs((d.box[2] - d.box[0]) * (d.box[3] - d.box[1])) / 1e6 })) },
      ],
    },
    districts: {
      Items: districts.map((d, idx) => {
        const pop = d.popM + d.popF
        const areaKm2 = Math.abs((d.box[2] - d.box[0]) * (d.box[3] - d.box[1])) / 1e6
        return {
          Id: idx + 1, Name: d.name, Population: pop, HouseholdCount: d.hh,
          AreaKm2: areaKm2, PopulationDensity: pop / areaKm2,
          GDP: d.gdp, GDPPerCapita: d.gdp / pop, GDPPerKm2: d.gdp / areaKm2,
          TotalIncome: d.inc, IncomePerCapita: d.inc / pop, AvgHouseholdSavings: 28400,
          TaxRevenue: d.tax, PersonalIncomeTax: Math.round(d.tax * 0.42), TaxPerCapita: d.tax / pop,
          TaxToGdpRatio: (d.tax / d.gdp) * 100,
          CommercialBuildings: 180, IndustrialBuildings: 95, OfficeBuildings: 140,
          SchoolStudents: d.stu, HospitalPatients: d.pat,
          ElectricityConsumption: d.elec, WaterConsumption: d.water,
          Attractiveness: 82 + idx * 3, CivicIndex: 88 - idx * 2,
        }
      }),
    },
  }

  const roadTraffic = {
    schemaVersion: 1, source: 'cs2:lane-flow', networkFeatures: netFeatures.length,
    normalizedTime: 0.72, roads: trafficRoads,
  }
  const roadTurns = { schemaVersion: 1, networkFeatures: netFeatures.length, junctions: [] }
  const subwayEntrances = { schemaVersion: 1, stations: [] }

  // Water & terrain buffers
  const {waterPng, waterPixels} = buildWaterPng(256)
  const elevTiff = buildElevationTiff(128)
  const nw = toLonLat(LEFT, TOP), ne = toLonLat(RIGHT, TOP), se = toLonLat(RIGHT, BOTTOM), sw = toLonLat(LEFT, BOTTOM)
  const worldBounds = [Math.min(nw[0], sw[0]), Math.min(sw[1], se[1]), Math.max(ne[0], se[0]), Math.max(nw[1], ne[1])]

  const jsonFiles = {
    'GeoJSON/Building_Boundary.json': JSON.stringify({ type: 'FeatureCollection', features: buildingFeatures }),
    'GeoJSON/Building_Heights.json': JSON.stringify({ type: 'FeatureCollection', features: heightFeatures }),
    'GeoJSON/Network_Centerline.json': JSON.stringify({ type: 'FeatureCollection', features: netFeatures }),
    'GeoJSON/Network_Boundary.json': JSON.stringify({ type: 'FeatureCollection', features: netBoundFeatures }),
    'GeoJSON/Area_Boundary.json': JSON.stringify({ type: 'FeatureCollection', features: areaFeatures }),
    'GeoJSON/POI_Location.json': JSON.stringify({ type: 'FeatureCollection', features: poiFeatures }),
    'GeoJSON/Route_Centerline.json': JSON.stringify({ type: 'FeatureCollection', features: routeFeatures }),
    'GeoJSON/Zoning_Boundary.json': JSON.stringify({ type: 'FeatureCollection', features: zoningFeatures }),
    'GeoJSON/Road_Traffic.json': JSON.stringify(roadTraffic),
    'GeoJSON/Road_Turns.json': JSON.stringify(roadTurns),
    'GeoJSON/Subway_Station_Entrances.json': JSON.stringify(subwayEntrances),
    'Economy/CityStatistics.json': JSON.stringify(cityStatistics),
    'Economy/DistrictEconomy.json': JSON.stringify(districtEconomy),
  }

  const sha = buf => createHash('sha256').update(buf).digest('hex')
  const roadCount = netFeatures.filter(f => f.properties.Object === 'Road').length
  const trackCount = netFeatures.length - roadCount
  const datasetId = 'd0e3a71a50000301'

  const manifest = {
    preparedAt: '2030-06-15T14:30:00.000Z',
    datasetId,
    cityName: '海湾新城 · Harborview',
    cityId: 'c170000000000300',
    residentSummary: {
      basis: 'valid-citizen-v1',
      buildingResidents: 186420,
      districtResidents: 186420,
      districtAgeDays: districts.reduce((sum, d) => sum + (d.popM + d.popF) * d.age, 0),
    },
    files: {
      'Building_Boundary.json': { features: buildingFeatures.length, bytes: Buffer.byteLength(jsonFiles['GeoJSON/Building_Boundary.json']), bounds: worldBounds, objects: { Building: buildingFeatures.length } },
      'Network_Centerline.json': { features: netFeatures.length, bytes: Buffer.byteLength(jsonFiles['GeoJSON/Network_Centerline.json']), bounds: worldBounds, objects: { Road: roadCount, Track: trackCount } },
      'Area_Boundary.json': { features: areaFeatures.length, bytes: Buffer.byteLength(jsonFiles['GeoJSON/Area_Boundary.json']), bounds: worldBounds, objects: { District: areaFeatures.length } },
      'POI_Location.json': { features: poiFeatures.length, bytes: Buffer.byteLength(jsonFiles['GeoJSON/POI_Location.json']), bounds: worldBounds, objects: { POITransport: stations.length, POIPublic: 4 } },
      'Route_Centerline.json': { features: routeFeatures.length, bytes: Buffer.byteLength(jsonFiles['GeoJSON/Route_Centerline.json']), bounds: worldBounds, objects: { RoutePassenger: routeFeatures.length } },
      'Zoning_Boundary.json': { features: zoningFeatures.length, bytes: Buffer.byteLength(jsonFiles['GeoJSON/Zoning_Boundary.json']), bounds: worldBounds, objects: { Zoning: zoningFeatures.length } },
      'Network_Boundary.json': { features: netBoundFeatures.length, bytes: Buffer.byteLength(jsonFiles['GeoJSON/Network_Boundary.json']), bounds: worldBounds, objects: { Road: roadCount, Track: trackCount } },
    },
    rasters: {
      water: {
        file: 'water-mask.png', waterPixels,
        epsg: 32631,
        width: 256,
        height: 256,
        coordinates: [nw, ne, se, sw],
        bounds: worldBounds,
      },
    },
    supplemental: {
      terrain: { file: 'GeoTIFF/Elevation.tif', sha256: sha(elevTiff), bytes: elevTiff.length },
      buildingHeights: { file: 'GeoJSON/Building_Heights.json', sha256: sha(jsonFiles['GeoJSON/Building_Heights.json']), bytes: Buffer.byteLength(jsonFiles['GeoJSON/Building_Heights.json']) },
      roadTraffic: { file: 'GeoJSON/Road_Traffic.json', sha256: sha(jsonFiles['GeoJSON/Road_Traffic.json']), bytes: Buffer.byteLength(jsonFiles['GeoJSON/Road_Traffic.json']) },
      roadTurns: { file: 'GeoJSON/Road_Turns.json', sha256: sha(jsonFiles['GeoJSON/Road_Turns.json']), bytes: Buffer.byteLength(jsonFiles['GeoJSON/Road_Turns.json']) },
      cityStatistics: { file: 'Economy/CityStatistics.json', sha256: sha(jsonFiles['Economy/CityStatistics.json']), bytes: Buffer.byteLength(jsonFiles['Economy/CityStatistics.json']) },
      economy: { file: 'Economy/DistrictEconomy.json', sha256: sha(jsonFiles['Economy/DistrictEconomy.json']), bytes: Buffer.byteLength(jsonFiles['Economy/DistrictEconomy.json']) },
    },
  }

  const zipEntries = [
    ['manifest.json', JSON.stringify(manifest)],
    ['water-mask.png', waterPng],
    ['GeoTIFF/Elevation.tif', elevTiff],
    ...Object.entries(jsonFiles),
  ]
  return { zip: packZip(zipEntries), datasetId, cityName: manifest.cityName }
}
