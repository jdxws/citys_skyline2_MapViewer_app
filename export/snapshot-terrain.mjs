// Int16/Float32, single-band, uncompressed GeoTIFFs with a WGS84 UTM grid.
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
    throw new Error('请使用 Int16 或 Float32 高程 GeoTIFF')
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

// Swiss multidirectional illumination (NW primary + W fill + NNE ambient) for natural, non-muddy relief.
const LIGHTS = [
  { az: 315, alt: 42, w: 0.62 },
  { az: 275, alt: 35, w: 0.23 },
  { az: 10, alt: 52, w: 0.15 },
].map(({ az, alt, w }) => {
  const a = az * Math.PI / 180, e = alt * Math.PI / 180
  return { x: Math.sin(a) * Math.cos(e), y: Math.cos(a) * Math.cos(e), z: Math.sin(e), w }
})
const FLAT_SHADE = LIGHTS.reduce((s, l) => s + l.z * l.w, 0)

// Backwards-compatible default palette export (normalized 0..1000 fallback).
export const elevationColors = [
  [0, [215, 229, 206]], [220, [225, 232, 211]], [450, [233, 228, 210]],
  [680, [223, 211, 191]], [860, [207, 198, 187]], [1000, [235, 233, 229]],
]

export const TERRAIN_THEMES = {
  standard: {
    opacity: 0.86,
    stops: [
      [0.00, [215, 229, 206]],
      [0.22, [225, 232, 211]],
      [0.45, [233, 228, 210]],
      [0.68, [223, 211, 191]],
      [0.86, [207, 198, 187]],
      [1.00, [235, 233, 229]],
    ],
    contour: [98, 94, 82],
    majorAlpha: 0.34,
    minorAlpha: 0.15,
    majorWidth: 1.25,
    minorWidth: 0.9,
    zFactor: 1.15,
    shadowMin: -0.22,
    shadowGain: 0.72,
    highlightMax: 0.12,
    highlightGain: 0.45,
    coolShadow: [0, 0.012, 0.026],
  },
  simple: {
    opacity: 0.94,
    stops: [
      [0.00, [243, 244, 239]],
      [0.50, [238, 239, 235]],
      [1.00, [230, 233, 230]],
    ],
    contour: [112, 122, 118],
    majorAlpha: 0.26,
    minorAlpha: 0.12,
    majorWidth: 1.1,
    minorWidth: 0.8,
    zFactor: 1.05,
    shadowMin: -0.15,
    shadowGain: 0.52,
    highlightMax: 0.08,
    highlightGain: 0.34,
    coolShadow: [0, 0.008, 0.016],
  },
  dark: {
    opacity: 0.96,
    stops: [
      [0.00, [22, 39, 45]],
      [0.25, [27, 48, 56]],
      [0.50, [36, 61, 71]],
      [0.75, [48, 78, 90]],
      [1.00, [66, 100, 114]],
    ],
    contour: [138, 190, 204],
    majorAlpha: 0.24,
    minorAlpha: 0.11,
    majorWidth: 1.15,
    minorWidth: 0.85,
    zFactor: 1.22,
    shadowMin: -0.28,
    shadowGain: 0.88,
    highlightMax: 0.20,
    highlightGain: 0.68,
    coolShadow: [0, 0.01, 0.022],
  },
}

export function normalizeTerrainTheme(theme) {
  return theme === 'dark' || theme === 'simple' ? theme : 'standard'
}

export function terrainPalette(theme) {
  return TERRAIN_THEMES[normalizeTerrainTheme(theme)]
}

export function contourStepsForSpan(span) {
  if (!Number.isFinite(span) || span <= 80) return { minor: 5, major: 25 }
  if (span <= 220) return { minor: 10, major: 50 }
  if (span <= 650) return { minor: 25, major: 100 }
  if (span <= 1400) return { minor: 50, major: 200 }
  return { minor: 50, major: 250 }
}

export function computeTerrainStats(tiff, grid = 64) {
  const [[left, top], [right], , [, bottom]] = tiff.corners
  const vals = []
  for (let j = 0; j < grid; j++) {
    const north = bottom + (top - bottom) * (j + 0.5) / grid
    for (let i = 0; i < grid; i++) {
      const east = left + (right - left) * (i + 0.5) / grid
      const h = tiff.sample(east, north, false)
      if (Number.isFinite(h)) vals.push(h)
    }
  }
  if (!vals.length) {
    return { min: 0, max: 1000, lo: 0, hi: 1000, span: 1000, minorStep: 25, majorStep: 100 }
  }
  vals.sort((a, b) => a - b)
  const pick = f => vals[Math.min(vals.length - 1, Math.max(0, Math.floor((vals.length - 1) * f)))]
  const min = vals[0], max = vals[vals.length - 1]
  const p2 = pick(0.02), p98 = pick(0.98)
  const span = Math.max(0, max - min)
  const rawLo = span >= 40 ? Math.floor(p2 / 10) * 10 : Math.floor(min)
  const rawHi = span >= 40 ? Math.ceil(p98 / 10) * 10 : Math.ceil(max)
  const hi = rawHi - rawLo < 40 ? rawLo + 40 : rawHi
  const { minor: minorStep, major: majorStep } = contourStepsForSpan(Math.max(span, hi - rawLo))
  return { min, max, lo: rawLo, hi, span, minorStep, majorStep }
}

function paintRelief(image, values, zoom, metersPerPixel, slopeX, slopeY, themeKey, stats) {
  const style = terrainPalette(themeKey)
  const stride = tileSize + 2
  const minorStep = stats.minorStep
  const majorStep = stats.majorStep
  const overviewOnly = zoom <= 11
  const step = overviewOnly ? majorStep : minorStep
  const lineColor = style.contour
  const stops = style.stops
  const range = Math.max(1, stats.hi - stats.lo)
  const inv2mpp = 1 / (2 * metersPerPixel)

  for (let y = 1; y <= tileSize; y++) for (let x = 1; x <= tileSize; x++) {
    const at = y * stride + x, h = values[at]
    if (!Number.isFinite(h)) continue
    const west = values[at - 1], east = values[at + 1], north = values[at - stride], south = values[at + stride]
    const dx = Number.isFinite(east - west) ? (east - west) * 0.5 : 0
    const dy = Number.isFinite(south - north) ? (south - north) * 0.5 : 0
    const gradient = Math.hypot(dx, dy)
    const p = (y - 1) * tileSize + x - 1
    const dzdx = slopeX ? slopeX[p] : (Number.isFinite(east - west) ? (east - west) * inv2mpp : 0)
    const dzdy = slopeY ? slopeY[p] : (Number.isFinite(south - north) ? (south - north) * inv2mpp : 0)

    // Surface normal in (East, North, Up); flat terrain has n = (0, 0, 1) -> delta = 0.
    const nx = -dzdx * style.zFactor
    const ny = dzdy * style.zFactor
    const invLen = 1 / Math.hypot(nx, ny, 1)
    let rawShade = 0
    for (let k = 0; k < LIGHTS.length; k++) {
      const l = LIGHTS[k]
      const dot = (nx * l.x + ny * l.y + l.z) * invLen
      if (dot > 0) rawShade += dot * l.w
    }
    const delta = rawShade - FLAT_SHADE
    const shade = delta >= 0
      ? 1 + Math.min(style.highlightMax, delta * style.highlightGain)
      : 1 + Math.max(style.shadowMin, delta * style.shadowGain)
    const shadowAmt = delta < 0 ? Math.min(1, -delta * 2.2) : 0

    // Anti-aliased contours with gentle cliff attenuation so steep riverbanks never clump.
    const level = Math.round(h / step) * step
    const major = overviewOnly || Math.abs(Math.round(level / majorStep) * majorStep - level) < 1e-3
    const distance = gradient > 0.001 ? Math.abs(h - level) / gradient : Infinity
    const width = major ? style.majorWidth : style.minorWidth
    const coverage = Math.max(0, Math.min(1, width - distance))
    const cliffFade = gradient > step * 0.28 ? Math.max(0.28, 1 - (gradient - step * 0.28) / (step * 0.65)) : 1
    const baseAlpha = overviewOnly ? style.majorAlpha * 0.85 : (major ? style.majorAlpha : style.minorAlpha)
    const contour = baseAlpha * coverage * cliffFade

    const tNorm = Math.max(0, Math.min(1, (h - stats.lo) / range))
    let index = 1
    while (index < stops.length - 1 && tNorm > stops[index][0]) index++
    const [loStop, a] = stops[index - 1], [hiStop, b] = stops[index]
    const t = Math.max(0, Math.min(1, (tNorm - loStop) / Math.max(1e-6, hiStop - loStop)))
    const out = p * 4
    for (let c = 0; c < 3; c++) {
      const base = a[c] + (b[c] - a[c]) * t
      const shaded = base * (shade + shadowAmt * style.coolShadow[c])
      image.data[out + c] = Math.max(0, Math.min(255, shaded * (1 - contour) + lineColor[c] * contour))
    }
    image.data[out + 3] = 255
  }
}

export function createDemSource(tiff, proj4, datasetId, register) {
  const projection = proj4('EPSG:4326', tiff.utm)
  const corners = tiff.corners.map(point => projection.inverse(point))
  const longitudes = corners.map(p => p[0]), latitudes = corners.map(p => p[1])
  const bounds = [Math.min(...longitudes), Math.min(...latitudes), Math.max(...longitudes), Math.max(...latitudes)]
  const stats = computeTerrainStats(tiff)
  const scheme = 'skylens-dem'
  register(scheme, async ({ url }, controller) => {
    const match = url.match(/^skylens-dem:\/\/([a-f0-9]{16})\/(elevation|relief(?:-(standard|simple|dark))?)\/(\d+)\/(\d+)\/(\d+)$/)
    if (!match || match[1] !== datasetId) throw new Error('无效的地形瓦片')
    const relief = match[2].startsWith('relief')
    const themeKey = normalizeTerrainTheme(match[3])
    const [z, x, y] = match.slice(4).map(Number)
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
    const useSmoothSlopes = relief && metersPerPixel < radius
    const slopeX = useSmoothSlopes ? new Float32Array(tileSize * tileSize) : null
    const slopeY = useSmoothSlopes ? new Float32Array(tileSize * tileSize) : null
    const inv2r = 1 / (2 * radius)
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
        if (useSmoothSlopes && Number.isFinite(meters) && i >= 0 && i < tileSize && j >= 0 && j < tileSize) {
          const p = j * tileSize + i
          const hE = tiff.sample(east + radius, north), hW = tiff.sample(east - radius, north)
          const hN = tiff.sample(east, north + radius), hS = tiff.sample(east, north - radius)
          const sx = (hE - hW) * inv2r, sy = (hS - hN) * inv2r
          if (Number.isFinite(sx)) slopeX[p] = sx
          if (Number.isFinite(sy)) slopeY[p] = sy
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
    if (relief) paintRelief(image, values, z, metersPerPixel, slopeX, slopeY, themeKey, stats)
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
  const reliefFor = theme => source(`relief-${normalizeTerrainTheme(theme)}`, 'raster', reliefMaxZoom)
  const sampleLonLat = (lon, lat) => {
    const [east, north] = projection.forward([lon, lat])
    return tiff.sample(east, north, true)
  }
  return {
    dem: { ...source('elevation', 'raster-dem', demMaxZoom), encoding: 'mapbox' },
    relief: reliefFor('standard'),
    reliefFor,
    stats,
    sampleLonLat,
  }
}
