// Carto Int16/Float32, single-band, uncompressed GeoTIFFs with a WGS84 UTM grid.
export function readTerrainTiff(buffer) {
  const view = new DataView(buffer)
  const order = view.getUint16(0)
  const le = order === 0x4949
  if ((!le && order !== 0x4d4d) || view.getUint16(2, le) !== 42) throw new Error('高程文件不是受支持的 GeoTIFF')
  const dir = view.getUint32(4, le), entries = view.getUint16(dir, le)
  const tags = new Map(), types = { 2: 1, 3: 2, 4: 4, 12: 8 }
  for (let i = 0; i < entries; i++) {
    const p = dir + 2 + i * 12
    const tag = view.getUint16(p, le), type = view.getUint16(p + 2, le), count = view.getUint32(p + 4, le)
    const size = types[type]
    if (!size || count > 65536) continue
    const start = count * size <= 4 ? p + 8 : view.getUint32(p + 8, le)
    if (start + count * size > buffer.byteLength) throw new Error('高程文件的标记超出范围')
    if (type === 2) tags.set(tag, new TextDecoder().decode(new Uint8Array(buffer, start, count)).replace(/\0.*$/, '').trim())
    else tags.set(tag, Array.from({ length: count }, (_, j) => {
      const offset = start + j * size
      return type === 3 ? view.getUint16(offset, le) : type === 4 ? view.getUint32(offset, le) : view.getFloat64(offset, le)
    }))
  }
  const val = (id, fallback) => tags.get(id)?.[0] ?? fallback
  const width = val(256), height = val(257), bits = val(258), format = val(339, 1)
  const rows = val(278, height), strips = tags.get(273), sizes = tags.get(279), bytes = bits / 8
  if (!width || !height || width * height > 25_000_000 || val(259, 1) !== 1 || val(277, 1) !== 1 ||
      !((bits === 16 && format === 2) || (bits === 32 && format === 3)) ||
      !rows || strips?.length !== Math.ceil(height / rows) || sizes?.length !== strips.length)
    throw new Error('请使用 Carto 的 Int16 或 Float32 高程 GeoTIFF')
  for (let i = 0; i < strips.length; i++) {
    const required = Math.min(rows, height - i * rows) * width * bytes
    if (sizes[i] < required || strips[i] + required > buffer.byteLength) throw new Error('高程像素数据不完整')
  }
  const keys = tags.get(34735) ?? []
  let epsg, pixelType = 1
  for (let i = 4; i + 3 < keys.length; i += 4) {
    if (keys[i + 1] !== 0 || keys[i + 2] !== 1) continue
    if (keys[i] === 3072) epsg = keys[i + 3]
    if (keys[i] === 1025) pixelType = keys[i + 3]
  }
  const south = epsg >= 32701 && epsg <= 32760
  const zone = epsg >= 32601 && epsg <= 32660 ? epsg - 32600 : south ? epsg - 32700 : 0
  const scale = tags.get(33550), tie = tags.get(33922)
  if (!zone || pixelType !== 1 || !scale || !tie || tie.length !== 6 || tags.has(34264) ||
      !tie.every(Number.isFinite) || !Number.isFinite(scale[0]) || !Number.isFinite(scale[1]) || scale[0] <= 0 || scale[1] <= 0)
    throw new Error('无法确认高程 GeoTIFF 的 UTM 坐标范围')
  const [dx, dy] = scale, left = tie[3] - tie[0] * dx, top = tie[4] + tie[1] * dy
  const noData = Number(tags.get(42113) ?? NaN)
  function pixel(x, y) {
    const offset = strips[Math.floor(y / rows)] + ((y % rows) * width + x) * bytes
    const value = bits === 16 ? view.getInt16(offset, le) : view.getFloat32(offset, le)
    return Number.isFinite(value) && value !== noData ? value : NaN
  }
  function sample(east, north, edge = true) {
    const col = (east - left) / dx, row = (top - north) / dy
    if (!edge && (col < 0 || col >= width || row < 0 || row >= height)) return NaN
    const x = Math.max(0, Math.min(width - 1, col - .5)), y = Math.max(0, Math.min(height - 1, row - .5))
    const x0 = Math.floor(x), y0 = Math.floor(y), u = x - x0, v = y - y0
    const a = pixel(x0, y0), b = pixel(Math.min(width - 1, x0 + 1), y0)
    const c = pixel(x0, Math.min(height - 1, y0 + 1)), d = pixel(Math.min(width - 1, x0 + 1), Math.min(height - 1, y0 + 1))
    return Number.isFinite(a + b + c + d) ? (a + (b - a) * u) * (1 - v) + (c + (d - c) * u) * v : a
  }
  return { width, height, epsg, pixelSize: Math.max(dx, dy),
    utm: `+proj=utm +zone=${zone} ${south ? '+south ' : ''}+datum=WGS84 +units=m +no_defs`,
    corners: [[left, top], [left + width * dx, top], [left + width * dx, top - height * dy], [left, top - height * dy]], sample }
}

const tileSize = 256
const demMaxZoom = 17
// MapLibre uses a 512 px world tile, so a 256 px raster can request one level
// beyond the map zoom to keep the relief at native screen resolution.
const reliefMaxZoom = 23
const earthCircumference = 40075017
const latitude = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI
export const elevationColors = [
  [0, [187, 216, 170]], [100, [170, 202, 145]], [250, [204, 212, 155]],
  [400, [231, 214, 163]], [550, [211, 180, 136]], [750, [176, 150, 129]], [1000, [239, 231, 219]],
]

function paintRelief(image, values, zoom, metersPerPixel, slopes) {
  const stride = tileSize + 2
  const step = zoom <= 11 ? 100 : 25
  const lineColor = [88, 70, 48]
  for (let y = 1; y <= tileSize; y++) for (let x = 1; x <= tileSize; x++) {
    const at = y * stride + x, h = values[at]
    if (!Number.isFinite(h)) continue
    const west = values[at - 1], east = values[at + 1], north = values[at - stride], south = values[at + stride]
    const dx = Number.isFinite(east - west) ? (east - west) / 2 : 0
    const dy = Number.isFinite(south - north) ? (south - north) / 2 : 0
    const gradient = Math.hypot(dx, dy)
    const p = (y - 1) * tileSize + x - 1
    const slope = slopes ? slopes[p] : (dx + dy) / metersPerPixel
    const shade = 1 + Math.max(-.3, Math.min(.18, slope * .33))
    // Convert vertical distance from the contour to pixel distance, then smooth
    // the outer edge of the stroke without letting it grow as the map zooms in.
    const level = Math.round(h / step) * step
    const major = level % 100 === 0
    const distance = gradient > .001 ? Math.abs(h - level) / gradient : Infinity
    const coverage = Math.max(0, Math.min(1, (major ? 1.65 : 1.25) - distance))
    const contour = (major ? .74 : .48) * coverage
    let index = 1
    while (index < elevationColors.length - 1 && h > elevationColors[index][0]) index++
    const [lo, a] = elevationColors[index - 1], [hi, b] = elevationColors[index]
    const t = Math.max(0, Math.min(1, (h - lo) / (hi - lo)))
    for (let c = 0; c < 3; c++) image.data[p * 4 + c] = (a[c] + (b[c] - a[c]) * t) * shade * (1 - contour) + lineColor[c] * contour
    image.data[p * 4 + 3] = 255
  }
}

export function createDemSource(tiff, proj4, datasetId, register) {
  const projection = proj4('EPSG:4326', tiff.utm)
  const corners = tiff.corners.map(point => projection.inverse(point))
  const longitudes = corners.map(p => p[0]), latitudes = corners.map(p => p[1])
  const bounds = [Math.min(...longitudes), Math.min(...latitudes), Math.max(...longitudes), Math.max(...latitudes)]
  const scheme = 'skylens-dem'
  register(scheme, async ({ url }, controller) => {
    const match = url.match(/^skylens-dem:\/\/([a-f0-9]{16})\/(elevation|relief)\/(\d+)\/(\d+)\/(\d+)$/)
    if (!match || match[1] !== datasetId) throw new Error('无效的地形瓦片')
    const relief = match[2] === 'relief'
    const [z, x, y] = match.slice(3).map(Number)
    const n = 2 ** z
    if (z > (relief ? reliefMaxZoom : demMaxZoom) || x >= n || y >= n) throw new Error('无效的地形瓦片坐标')
    controller.signal.throwIfAborted()
    // Project a coarse grid and interpolate UTM coordinates. This avoids a projection
    // call per pixel, while retaining the geographic alignment at city-map zoom levels.
    const blocks = 16, step = tileSize / blocks
    const control = Array.from({ length: blocks + 1 }, (_, j) =>
      Array.from({ length: blocks + 1 }, (_, i) =>
        projection.forward([(x + (i * step) / tileSize) / n * 360 - 180,
          latitude((y + (j * step) / tileSize) / n)])))
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = tileSize
    const ctx = canvas.getContext('2d')
    const image = ctx.createImageData(tileSize, tileSize)
    const border = relief ? 1 : 0, stride = tileSize + 2 * border
    const values = relief ? new Float32Array(stride * stride) : null
    const middleLatitude = latitude((y + .5) / n) * Math.PI / 180
    const metersPerPixel = earthCircumference * Math.cos(middleLatitude) / (tileSize * n)
    // At close zoom, differentiate across at least one source pixel so the
    // hillshade does not expose the individual cells of the elevation grid.
    const radius = tiff.pixelSize
    const slopes = relief && metersPerPixel < radius ? new Float32Array(tileSize * tileSize) : null
    for (let j = -border; j < tileSize + border; j++) for (let i = -border; i < tileSize + border; i++) {
      const gx = (i + .5) / step, gy = (j + .5) / step
      const col = Math.max(0, Math.min(blocks - 1, Math.floor(gx))), row = Math.max(0, Math.min(blocks - 1, Math.floor(gy)))
      const u = gx - col, v = gy - row
      const a = control[row][col], b = control[row][col + 1], c = control[row + 1][col], d = control[row + 1][col + 1]
      const coordinate = axis => (a[axis] * (1 - u) + b[axis] * u) * (1 - v) + (c[axis] * (1 - u) + d[axis] * u) * v
      const east = coordinate(0), north = coordinate(1)
      const meters = tiff.sample(east, north, !relief)
      if (relief) {
        values[(j + border) * stride + i + border] = meters
        if (slopes && Number.isFinite(meters) && i >= 0 && i < tileSize && j >= 0 && j < tileSize) {
          const northwest = tiff.sample(east - radius, north + radius)
          const southeast = tiff.sample(east + radius, north - radius)
          const slope = (southeast - northwest) / (2 * radius)
          if (Number.isFinite(slope)) slopes[j * tileSize + i] = slope
        }
        continue
      }
      const rgb = Math.max(0, Math.min(16777215, Math.round(((Number.isFinite(meters) ? meters : 0) + 10000) * 10)))
      const p = (j * tileSize + i) * 4
      image.data[p] = rgb >> 16
      image.data[p + 1] = (rgb >> 8) & 255
      image.data[p + 2] = rgb & 255
      image.data[p + 3] = 255
    }
    if (relief) paintRelief(image, values, z, metersPerPixel, slopes)
    ctx.putImageData(image, 0, 0)
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
    canvas.width = canvas.height = 0
    controller.signal.throwIfAborted()
    if (!blob) throw new Error('无法生成地形瓦片')
    return { data: await blob.arrayBuffer() }
  })
  const source = (kind, type, maxzoom) => ({
    type, tiles: [`${scheme}://${datasetId}/${kind}/{z}/{x}/{y}`], bounds, tileSize, minzoom: 10, maxzoom,
  })
  const sampleLonLat = (lon, lat) => {
    const [east, north] = projection.forward([lon, lat])
    return tiff.sample(east, north, true)
  }
  return { dem: { ...source('elevation', 'raster-dem', demMaxZoom), encoding: 'mapbox' },
    relief: source('relief', 'raster', reliefMaxZoom), sampleLonLat }
}
