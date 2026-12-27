// Custom WebGL 3D renderer for elevated roads, highways, bridges, rail viaducts, pedestrian overpasses,
// and true-elevation 3D tunnels (depth-occluded naturally beneath 3D terrain with mountain portal hoods).
// Supports both standard centerline-extruded 3D roads and high-detail polygon 3D roads (Network_Boundary),
// using Relative-to-Center (RTC) Mercator coordinates, chunked Uint16 buffers, and MapLibre's 3D depth buffer.

const EARTH_CIRCUMFERENCE = 40075016.68557849
const MAX_CHUNK_VERTS = 60000

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

export function mercatorX(lng) {
  return (lng + 180) / 360
}

export function mercatorY(lat) {
  const sin = Math.sin(lat * Math.PI / 180)
  const y = 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)
  return clamp(y, 0, 1)
}

export function meterToMercator(lat) {
  return 1 / (EARTH_CIRCUMFERENCE * Math.cos(lat * Math.PI / 180))
}

// Pre-multiply mat4 (column-major) by Translate(tx, ty, tz) in Float64 so RTC vertex buffers stay jitter-free.
export function multiplyMatrixTranslate(mat, tx, ty, tz = 0) {
  const out = new Float32Array(16)
  for (let i = 0; i < 12; i++) out[i] = mat[i]
  out[12] = mat[0] * tx + mat[4] * ty + mat[8] * tz + mat[12]
  out[13] = mat[1] * tx + mat[5] * ty + mat[9] * tz + mat[13]
  out[14] = mat[2] * tx + mat[6] * ty + mat[10] * tz + mat[14]
  out[15] = mat[3] * tx + mat[7] * ty + mat[11] * tz + mat[15]
  return out
}

// 3D Ramer-Douglas-Peucker simplification in local metric coordinates [mx, my, z].
export function simplifyPolyline3D(pts, tolXY = 0.75, tolZ = 0.25) {
  if (pts.length <= 2) return pts
  const keep = new Uint8Array(pts.length)
  keep[0] = 1
  keep[pts.length - 1] = 1
  const stack = [[0, pts.length - 1]]
  const invXY2 = 1 / (tolXY * tolXY)
  const invZ2 = 1 / (tolZ * tolZ)

  while (stack.length) {
    const [a, b] = stack.pop()
    if (b - a <= 1) continue
    const pa = pts[a], pb = pts[b]
    const abx = pb[0] - pa[0], aby = pb[1] - pa[1], abz = pb[2] - pa[2]
    const abLen2 = abx * abx + aby * aby
    let maxScore = 0, split = -1

    for (let i = a + 1; i < b; i++) {
      const p = pts[i]
      const t = abLen2 > 1e-6 ? clamp(((p[0] - pa[0]) * abx + (p[1] - pa[1]) * aby) / abLen2, 0, 1) : 0
      const dx = p[0] - (pa[0] + abx * t)
      const dy = p[1] - (pa[1] + aby * t)
      const dz = p[2] - (pa[2] + abz * t)
      const score = (dx * dx + dy * dy) * invXY2 + (dz * dz) * invZ2
      if (score > maxScore) {
        maxScore = score
        split = i
      }
    }
    if (maxScore > 1 && split > a && split < b) {
      keep[split] = 1
      stack.push([a, split], [split, b])
    }
  }
  const out = []
  for (let i = 0; i < pts.length; i++) if (keep[i]) out.push(pts[i])
  return out
}

// Pure-JS 2D ear-clipping triangulator for simple rings [[x, y, ...], ...] oriented with signed area > 0.
export function triangulateRing(pts) {
  const n = pts.length
  if (n < 3) return []
  if (n === 3) return [0, 1, 2]

  const idx = []
  for (let i = 0; i < n; i++) idx.push(i)
  const tris = []

  const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
  const pointInTri = (p, a, b, c) => {
    const c1 = cross(a, b, p)
    const c2 = cross(b, c, p)
    const c3 = cross(c, a, p)
    return c1 >= -1e-7 && c2 >= -1e-7 && c3 >= -1e-7
  }

  let guard = n * n
  let strict = true
  while (idx.length > 3 && guard-- > 0) {
    const m = idx.length
    let clipped = false
    for (let i = 0; i < m; i++) {
      const ia = idx[(i + m - 1) % m]
      const ib = idx[i]
      const ic = idx[(i + 1) % m]
      const a = pts[ia], b = pts[ib], c = pts[ic]
      const cr = cross(a, b, c)
      if (strict ? cr <= 1e-8 : cr < -1e-4) continue

      let hasInside = false
      if (strict) {
        for (let j = 0; j < m; j++) {
          const ip = idx[j]
          if (ip === ia || ip === ib || ip === ic) continue
          if (pointInTri(pts[ip], a, b, c)) {
            hasInside = true
            break
          }
        }
      }
      if (hasInside) continue

      tris.push(ia, ib, ic)
      idx.splice(i, 1)
      clipped = true
      strict = true
      break
    }
    if (!clipped) {
      if (strict) {
        strict = false
      } else {
        // Degenerate / self-touching corner fallback: clip smallest angle vertex to finish cleanly.
        tris.push(idx[0], idx[1], idx[2])
        idx.splice(1, 1)
      }
    }
  }
  if (idx.length === 3) tris.push(idx[0], idx[1], idx[2])
  return tris
}

function hexRgb(hex) {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]
}

export function roadCategoryStyle(props, { highDetail = false } = {}) {
  const obj = String(props?.Object ?? '')
  const catStr = String(props?.Category ?? '')
  const cls = String(props?._cls ?? catStr).split(/[\s,]+/)[0]

  if (obj === 'Track' || (!obj.includes('Road') && (catStr.includes('Train') || catStr.includes('Subway')))) {
    const isSubway = catStr.includes('Subway')
    const isTrain = catStr.includes('Train')
    return {
      group: 'tracks',
      deck: hexRgb(highDetail ? (isSubway ? '#9ebde8' : isTrain ? '#c9b4cf' : '#d2dad6') : '#d2dad6'),
      curb: hexRgb('#7d8b85'),
      side: hexRgb('#65726d'),
      pier: hexRgb('#77847f'),
      width: clamp(Number(props?.Width) || 9, 4.5, 18),
      curbW: 0.72,
      curbH: 0.9,
      depth: 2.1,
    }
  }
  if (obj === 'Pathway') {
    return {
      group: 'pathways',
      deck: hexRgb(highDetail ? '#e1d5c0' : '#efece2'),
      curb: hexRgb('#87928d'),
      side: hexRgb('#707c77'),
      pier: hexRgb('#7f8b86'),
      width: clamp(Number(props?.Width) || 3.5, 2.4, 7),
      curbW: 0.3,
      curbH: 1.0,
      depth: 0.9,
    }
  }
  const isHighway = cls === 'Highway' || catStr.includes('Highway')
  const isLarge = cls === 'Large' || catStr.includes('Large')
  const isMedium = cls === 'Medium' || catStr.includes('Medium')
  const width = clamp(Number(props?.Width) || (isHighway ? 16 : isLarge ? 18 : isMedium ? 12 : 9), 5, 48)
  return {
    group: 'roads',
    deck: hexRgb(
      highDetail
        ? (isHighway ? '#ffd54f' : isLarge ? '#ffe7a3' : isMedium ? '#fff4d2' : '#fffdf6')
        : (isHighway ? '#ffd347' : isLarge ? '#fae298' : isMedium ? '#f5edd4' : '#f7f5ed')
    ),
    curb: hexRgb(isHighway ? '#ad8720' : isLarge ? '#9f8c56' : isMedium ? '#7b8782' : '#707b76'),
    side: hexRgb(isHighway ? '#66716d' : '#717d78'),
    pier: hexRgb('#76827d'),
    width,
    curbW: clamp(width * 0.068, 0.55, 1.15),
    curbH: isHighway ? 0.92 : 0.75,
    depth: isHighway ? 2.45 : isLarge ? 2.05 : 1.75,
  }
}

class MeshBucket {
  constructor() {
    this.chunks = []
    this._newChunk()
  }

  _newChunk() {
    this.cur = { pos: [], norm: [], col: [], idx: [], vCount: 0 }
    this.chunks.push(this.cur)
  }

  ensure(vertsNeeded) {
    if (this.cur.vCount + vertsNeeded > MAX_CHUNK_VERTS) this._newChunk()
  }

  addTriangle(p0, p1, p2, n, c) {
    this.ensure(3)
    const cur = this.cur
    const base = cur.vCount
    cur.pos.push(
      p0[0], p0[1], p0[2],
      p1[0], p1[1], p1[2],
      p2[0], p2[1], p2[2],
    )
    for (let i = 0; i < 3; i++) {
      cur.norm.push(n[0], n[1], n[2])
      cur.col.push(c[0], c[1], c[2])
    }
    cur.idx.push(base, base + 1, base + 2)
    cur.vCount += 3
  }

  addQuad(p0, p1, p2, p3, n, c) {
    this.ensure(4)
    const cur = this.cur
    const base = cur.vCount
    cur.pos.push(
      p0[0], p0[1], p0[2],
      p1[0], p1[1], p1[2],
      p2[0], p2[1], p2[2],
      p3[0], p3[1], p3[2],
    )
    for (let i = 0; i < 4; i++) {
      cur.norm.push(n[0], n[1], n[2])
      cur.col.push(c[0], c[1], c[2])
    }
    cur.idx.push(base, base + 1, base + 2, base, base + 2, base + 3)
    cur.vCount += 4
  }

  addBoxColumn(cx, cy, zTop, zBot, ux, uy, rx, ry, halfLen, halfWid, color) {
    if (zTop <= zBot + 0.1) return
    const corners = [
      [cx - ux * halfLen - rx * halfWid, cy - uy * halfLen - ry * halfWid],
      [cx + ux * halfLen - rx * halfWid, cy + uy * halfLen - ry * halfWid],
      [cx + ux * halfLen + rx * halfWid, cy + uy * halfLen + ry * halfWid],
      [cx - ux * halfLen + rx * halfWid, cy - uy * halfLen + ry * halfWid],
    ]
    const normals = [
      [-rx, ry, 0],
      [ux, -uy, 0],
      [rx, -ry, 0],
      [-ux, uy, 0],
    ]
    for (let s = 0; s < 4; s++) {
      const a = corners[s], b = corners[(s + 1) & 3]
      this.addQuad(
        [a[0], a[1], zTop],
        [b[0], b[1], zTop],
        [b[0], b[1], zBot],
        [a[0], a[1], zBot],
        normals[s],
        color,
      )
    }
  }

  finalize() {
    const out = []
    for (const ch of this.chunks) {
      if (ch.idx.length === 0) continue
      const verts = ch.vCount
      const data = new Float32Array(verts * 9)
      for (let i = 0; i < verts; i++) {
        const dst = i * 9, src = i * 3
        data[dst] = ch.pos[src]
        data[dst + 1] = ch.pos[src + 1]
        data[dst + 2] = ch.pos[src + 2]
        data[dst + 3] = ch.norm[src]
        data[dst + 4] = ch.norm[src + 1]
        data[dst + 5] = ch.norm[src + 2]
        data[dst + 6] = ch.col[src]
        data[dst + 7] = ch.col[src + 1]
        data[dst + 8] = ch.col[src + 2]
      }
      out.push({ vertices: data, indices: new Uint16Array(ch.idx), vertexCount: verts, triangleCount: ch.idx.length / 3 })
    }
    return out
  }
}

function appendPiersForPolyline(bucket, pts, zTops, zBots, groundZs, style, mercPerM) {
  const n = pts.length
  const cumDist = new Float64Array(n)
  for (let i = 1; i < n; i++) {
    cumDist[i] = cumDist[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
  }
  const totalLen = cumDist[n - 1]
  const pierSpacing = style.group === 'pathways' ? 24 : 34
  const edgeMargin = Math.min(10, totalLen * 0.2)
  const pierDists = []
  if (totalLen >= 16) {
    const span = totalLen - 2 * edgeMargin
    if (span <= 0) {
      pierDists.push(totalLen * 0.5)
    } else {
      const count = Math.max(1, Math.round(span / pierSpacing))
      for (let k = 0; k <= count; k++) {
        pierDists.push(edgeMargin + (span * k) / count)
      }
    }
  }

  const colHalf = clamp(style.width * 0.115, 0.85, 1.75) * mercPerM
  const twinPiers = style.width >= 15
  const twinOffset = style.width * 0.30
  const capColor = [style.side[0] * 0.86, style.side[1] * 0.86, style.side[2] * 0.86]

  let segIdx = 0
  for (const d of pierDists) {
    while (segIdx < n - 2 && cumDist[segIdx + 1] < d) segIdx++
    const segLen = cumDist[segIdx + 1] - cumDist[segIdx]
    const t = segLen > 1e-4 ? clamp((d - cumDist[segIdx]) / segLen, 0, 1) : 0
    const pA = pts[segIdx], pB = pts[segIdx + 1]
    const mx = pA[0] + (pB[0] - pA[0]) * t
    const my = pA[1] + (pB[1] - pA[1]) * t
    const zTop = zTops[segIdx] + (zTops[segIdx + 1] - zTops[segIdx]) * t
    const zBot = zBots[segIdx] + (zBots[segIdx + 1] - zBots[segIdx]) * t
    const gzA = groundZs[segIdx], gzB = groundZs[segIdx + 1]
    const gz = Number.isFinite(gzA) && Number.isFinite(gzB) ? gzA + (gzB - gzA) * t
      : Number.isFinite(gzA) ? gzA : gzB
    const clearance = Number.isFinite(gz) ? zTop - gz : 0
    if (!Number.isFinite(gz) || clearance < 3.2) continue

    const dx = pB[0] - pA[0], dy = pB[1] - pA[1]
    const dLen = Math.hypot(dx, dy)
    if (dLen < 1e-4) continue
    const ux = dx / dLen, uy = dy / dLen
    const rx = -uy, ry = ux
    const pierTop = (zBot + 0.15) * mercPerM
    const pierBot = (gz - 3.0) * mercPerM

    if (twinPiers) {
      bucket.addBoxColumn(
        mx * mercPerM, my * mercPerM,
        (zBot + 0.15) * mercPerM, (zBot - 1.4) * mercPerM,
        ux, uy, rx, ry,
        colHalf * 1.15, (style.width * 0.44) * mercPerM,
        capColor,
      )
      for (const sign of [-1, 1]) {
        const cx = (mx + rx * sign * twinOffset) * mercPerM
        const cy = (my + ry * sign * twinOffset) * mercPerM
        bucket.addBoxColumn(cx, cy, pierTop, pierBot, ux, uy, rx, ry, colHalf, colHalf, style.pier)
      }
    } else {
      bucket.addBoxColumn(mx * mercPerM, my * mercPerM, pierTop, pierBot, ux, uy, rx, ry, colHalf, colHalf, style.pier)
    }
  }
}

function appendTunnelPortal(bucket, px, py, ux, uy, zBase, style, mercPerM) {
  const rx = -uy, ry = ux
  const hwIn = style.width * 0.5
  const wallT = clamp(style.width * 0.14, 1.1, 2.2)
  const hwOut = hwIn + wallT
  const hOpen = clamp(style.width * 0.34, 4.4, 6.2)
  const lintelT = clamp(style.width * 0.12, 1.0, 1.8)
  const hTop = hOpen + lintelT
  const dOut = -1.2
  const dBack = 10.5
  const zFloor = zBase - 1.8

  const concreteFront = [0.66, 0.69, 0.67]
  const concreteSide = [0.55, 0.58, 0.56]
  const darkOpening = [0.10, 0.12, 0.14]
  const deckDark = [style.deck[0] * 0.78, style.deck[1] * 0.78, style.deck[2] * 0.78]

  // Helper to transform local portal coordinates (along, across, zMeters) to RTC Mercator.
  const pt = (along, across, zMeters) => [
    (px + ux * along + rx * across) * mercPerM,
    (py + uy * along + ry * across) * mercPerM,
    zMeters * mercPerM,
  ]

  // Normals in lighting space (East +X, North +Y = -my, Up +Z).
  const nOut = [-ux, uy, 0]
  const nIn = [ux, -uy, 0]
  const nRight = [-uy, -ux, 0]
  const nLeft = [uy, ux, 0]
  const nUp = [0, 0, 1]

  // Left concrete portal pillar (across: -hwOut .. -hwIn)
  bucket.addQuad(pt(dOut, -hwOut, zBase + hTop), pt(dOut, -hwIn, zBase + hTop), pt(dOut, -hwIn, zFloor), pt(dOut, -hwOut, zFloor), nOut, concreteFront)
  bucket.addQuad(pt(dOut, -hwOut, zBase + hTop), pt(dBack, -hwOut, zBase + hTop), pt(dBack, -hwOut, zFloor), pt(dOut, -hwOut, zFloor), nLeft, concreteSide)
  bucket.addQuad(pt(dOut, -hwIn, zBase + hOpen), pt(dBack, -hwIn, zBase + hOpen), pt(dBack, -hwIn, zFloor), pt(dOut, -hwIn, zFloor), nRight, darkOpening)

  // Right concrete portal pillar (across: +hwIn .. +hwOut)
  bucket.addQuad(pt(dOut, hwIn, zBase + hTop), pt(dOut, hwOut, zBase + hTop), pt(dOut, hwOut, zFloor), pt(dOut, hwIn, zFloor), nOut, concreteFront)
  bucket.addQuad(pt(dOut, hwOut, zBase + hTop), pt(dOut, hwOut, zFloor), pt(dBack, hwOut, zFloor), pt(dBack, hwOut, zBase + hTop), nRight, concreteSide)
  bucket.addQuad(pt(dOut, hwIn, zBase + hOpen), pt(dOut, hwIn, zFloor), pt(dBack, hwIn, zFloor), pt(dBack, hwIn, zBase + hOpen), nLeft, darkOpening)

  // Concrete top lintel & barrel roof extending into the hillside
  bucket.addQuad(pt(dOut, -hwOut, zBase + hTop), pt(dOut, hwOut, zBase + hTop), pt(dOut, hwOut, zBase + hOpen), pt(dOut, -hwOut, zBase + hOpen), nOut, concreteFront)
  bucket.addQuad(pt(dOut, -hwOut, zBase + hTop), pt(dOut, hwOut, zBase + hTop), pt(dBack, hwOut, zBase + hTop), pt(dBack, -hwOut, zBase + hTop), nUp, concreteFront)
  bucket.addQuad(pt(dBack, -hwOut, zBase + hTop), pt(dBack, hwOut, zBase + hTop), pt(dBack, hwOut, zFloor), pt(dBack, -hwOut, zFloor), nIn, concreteSide)

  // Recessed dark tunnel mouth backdrop & short roadway apron entering the portal
  bucket.addQuad(pt(0.9, -hwIn, zBase + hOpen), pt(0.9, hwIn, zBase + hOpen), pt(0.9, hwIn, zFloor), pt(0.9, -hwIn, zFloor), nOut, darkOpening)
  bucket.addQuad(pt(dOut, -hwIn, zBase + 0.15), pt(dOut, hwIn, zBase + 0.15), pt(1.1, hwIn, zBase + 0.15), pt(1.1, -hwIn, zBase + 0.15), nUp, deckDark)
}

function buildSurfaceEndpointIndex(features, originX, originY, mPerMerc) {
  const cellSize = 4
  const grid = new Map()
  if (!Array.isArray(features)) return { grid, cellSize }
  for (const feature of features) {
    const props = feature?.properties
    if (props?.Form === 'Tunnel') continue
    const obj = String(props?.Object ?? '')
    if (!obj.includes('Road') && obj !== 'Track' && obj !== 'Pathway') continue
    const group = roadCategoryStyle(props).group
    const g = feature.geometry
    const lines = g?.type === 'LineString' ? [g.coordinates]
      : g?.type === 'MultiLineString' ? g.coordinates : null
    if (!lines) continue
    for (const coords of lines) {
      if (!Array.isArray(coords) || coords.length < 2) continue
      for (const c of [coords[0], coords[coords.length - 1]]) {
        if (!Number.isFinite(c[0]) || !Number.isFinite(c[1])) continue
        const mx = (mercatorX(c[0]) - originX) * mPerMerc
        const my = (mercatorY(c[1]) - originY) * mPerMerc
        const gx = Math.floor(mx / cellSize), gy = Math.floor(my / cellSize)
        const k = `${group}:${gx},${gy}`
        let list = grid.get(k)
        if (!list) { list = []; grid.set(k, list) }
        list.push([mx, my])
      }
    }
  }
  return { grid, cellSize }
}

function hasNearbySurfaceEndpoint(index, group, mx, my, maxDist = 3.0) {
  const { grid, cellSize } = index
  const gx = Math.floor(mx / cellSize), gy = Math.floor(my / cellSize)
  const r2 = maxDist * maxDist
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const list = grid.get(`${group}:${gx + dx},${gy + dy}`)
      if (!list) continue
      for (const p of list) {
        const ddx = p[0] - mx, ddy = p[1] - my
        if (ddx * ddx + ddy * ddy <= r2) return true
      }
    }
  }
  return false
}

function appendMountainTunnelPortals(buckets, networkFeatures, sampleGroundZ, originX, originY, mPerMerc, mercPerM, { highDetail = false } = {}) {
  if (!Array.isArray(networkFeatures) || typeof sampleGroundZ !== 'function') return 0
  const surfaceIndex = buildSurfaceEndpointIndex(networkFeatures, originX, originY, mPerMerc)
  const placed = []
  let portalCount = 0

  for (const feature of networkFeatures) {
    const props = feature?.properties
    if (props?.Form !== 'Tunnel') continue
    const obj = String(props?.Object ?? '')
    if (!obj.includes('Road') && obj !== 'Track' && obj !== 'Pathway') continue
    const g = feature.geometry
    const lines = g?.type === 'LineString' ? [g.coordinates]
      : g?.type === 'MultiLineString' ? g.coordinates : null
    if (!lines) continue
    const style = roadCategoryStyle(props, { highDetail })
    const bucket = buckets[style.group]

    for (const coords of lines) {
      if (!Array.isArray(coords) || coords.length < 2 || coords[0].length < 3) continue
      let maxCover = -Infinity, maxGz = -Infinity
      for (const c of coords) {
        if (!Number.isFinite(c[0]) || !Number.isFinite(c[1]) || !Number.isFinite(c[2])) continue
        const gz = sampleGroundZ(c[0], c[1])
        if (!Number.isFinite(gz)) continue
        if (gz > maxGz) maxGz = gz
        const cover = gz - c[2]
        if (cover > maxCover) maxCover = cover
      }
      if (maxCover < 15) continue

      const candidates = [
        [coords[0], coords[1]],
        [coords[coords.length - 1], coords[coords.length - 2]],
      ]
      for (const [endC, inwardC] of candidates) {
        if (!Number.isFinite(endC[0]) || !Number.isFinite(endC[1]) || !Number.isFinite(endC[2])) continue
        const portalGz = sampleGroundZ(endC[0], endC[1])
        if (!Number.isFinite(portalGz) || maxGz - portalGz < 8) continue
        const px = (mercatorX(endC[0]) - originX) * mPerMerc
        const py = (mercatorY(endC[1]) - originY) * mPerMerc
        if (!hasNearbySurfaceEndpoint(surfaceIndex, style.group, px, py, 3.0)) continue
        if (placed.some(p => Math.hypot(p[0] - px, p[1] - py) < 3.5)) continue

        const inX = (mercatorX(inwardC[0]) - originX) * mPerMerc
        const inY = (mercatorY(inwardC[1]) - originY) * mPerMerc
        const dx = inX - px, dy = inY - py
        const len = Math.hypot(dx, dy)
        if (len < 1e-3) continue
        const zBase = Math.max(endC[2], portalGz - 0.4)
        appendTunnelPortal(bucket, px, py, dx / len, dy / len, zBase, style, mercPerM)
        placed.push([px, py])
        portalCount++
      }
    }
  }
  return portalCount
}

export function buildElevatedRoadGeometry(network, sampleGroundZ) {
  const features = network?.features
  if (!Array.isArray(features) || !features.length) return null

  const items = []
  let sumLng = 0, sumLat = 0, ptCount = 0

  for (const feature of features) {
    const props = feature?.properties
    const form = props?.Form
    if (form !== 'Elevated' && form !== 'Tunnel') continue
    const obj = String(props?.Object ?? '')
    if (!obj.includes('Road') && obj !== 'Track' && obj !== 'Pathway') continue
    const g = feature.geometry
    const lines = g?.type === 'LineString' ? [g.coordinates]
      : g?.type === 'MultiLineString' ? g.coordinates : null
    if (!lines) continue
    for (const coords of lines) {
      if (!Array.isArray(coords) || coords.length < 2 || coords[0].length < 3) continue
      items.push({ props, form, coords })
      const mid = coords[coords.length >> 1]
      if (Number.isFinite(mid[0]) && Number.isFinite(mid[1])) {
        sumLng += mid[0]
        sumLat += mid[1]
        ptCount++
      }
    }
  }
  if (!ptCount) return null

  const originLng = sumLng / ptCount
  const originLat = sumLat / ptCount
  const originX = mercatorX(originLng)
  const originY = mercatorY(originLat)
  const mPerMerc = 1 / meterToMercator(originLat)
  const mercPerM = 1 / mPerMerc

  const buckets = {
    roads: new MeshBucket(),
    tracks: new MeshBucket(),
    pathways: new MeshBucket(),
  }

  let builtSegments = 0
  let builtTunnels = 0

  for (const { props, form, coords } of items) {
    const isTunnel = form === 'Tunnel'
    const style = roadCategoryStyle(props)
    const bucket = buckets[style.group]

    const metricRaw = []
    for (let i = 0; i < coords.length; i++) {
      const c = coords[i]
      const lng = c[0], lat = c[1], z = c[2]
      if (!Number.isFinite(lng) || !Number.isFinite(lat) || !Number.isFinite(z)) continue
      const mx = (mercatorX(lng) - originX) * mPerMerc
      const my = (mercatorY(lat) - originY) * mPerMerc
      if (metricRaw.length > 0) {
        const prev = metricRaw[metricRaw.length - 1]
        if (Math.hypot(mx - prev[0], my - prev[1]) < 0.25 && Math.abs(z - prev[2]) < 0.1) continue
      }
      metricRaw.push([mx, my, z, lng, lat])
    }
    if (metricRaw.length < 2) continue

    const pts = simplifyPolyline3D(metricRaw, 0.75, 0.22)
    if (pts.length < 2) continue

    const n = pts.length
    const groundZs = new Float64Array(n)
    const zTops = new Float64Array(n)
    const zBots = new Float64Array(n)
    let maxClearance = -Infinity

    for (let i = 0; i < n; i++) {
      const gz = typeof sampleGroundZ === 'function' ? sampleGroundZ(pts[i][3], pts[i][4]) : NaN
      groundZs[i] = gz
      const rawZ = pts[i][2]
      const clearance = Number.isFinite(gz) ? rawZ - gz : 8
      if (clearance > maxClearance) maxClearance = clearance
      if (isTunnel) {
        // Place tunnel deck strictly at its true world elevation so the 3D terrain depth buffer
        // naturally occludes underground/mountain portions while portals emerge at true height.
        zTops[i] = rawZ
        zBots[i] = rawZ - 1.2
      } else {
        const zTop = Number.isFinite(gz) ? Math.max(rawZ, gz + 0.35) : rawZ
        zTops[i] = zTop
        zBots[i] = Number.isFinite(gz) ? Math.max(gz - 0.6, zTop - style.depth) : zTop - style.depth
      }
    }

    if (!isTunnel && maxClearance < 0.55) continue
    if (isTunnel) builtTunnels++
    else builtSegments++

    const hw = style.width * 0.5
    const hwInner = Math.max(hw - style.curbW, hw * 0.78)
    const rxArr = new Float64Array(n)
    const ryArr = new Float64Array(n)
    const miterScale = new Float64Array(n)

    for (let i = 0; i < n; i++) {
      let ax = 0, ay = 0, bx = 0, by = 0, hasA = false, hasB = false
      if (i > 0) {
        const dx = pts[i][0] - pts[i - 1][0], dy = pts[i][1] - pts[i - 1][1]
        const len = Math.hypot(dx, dy)
        if (len > 1e-4) { ax = dx / len; ay = dy / len; hasA = true }
      }
      if (i < n - 1) {
        const dx = pts[i + 1][0] - pts[i][0], dy = pts[i + 1][1] - pts[i][1]
        const len = Math.hypot(dx, dy)
        if (len > 1e-4) { bx = dx / len; by = dy / len; hasB = true }
      }
      let tx = hasA && hasB ? ax + bx : hasB ? bx : ax
      let ty = hasA && hasB ? ay + by : hasB ? by : ay
      const tLen = Math.hypot(tx, ty)
      if (tLen > 1e-4) { tx /= tLen; ty /= tLen }
      else { tx = hasB ? bx : (hasA ? ax : 1); ty = hasB ? by : (hasA ? ay : 0) }
      rxArr[i] = -ty
      ryArr[i] = tx
      if (hasA && hasB) {
        const nax = -ay, nay = ax
        const dot = nax * (-ty) + nay * tx
        miterScale[i] = dot > 0.45 ? clamp(1 / dot, 1, 1.35) : 1.0
      } else {
        miterScale[i] = 1.0
      }
    }

    const toMerc = (mx, my, zMeters) => [mx * mercPerM, my * mercPerM, zMeters * mercPerM]
    const nUp = [0, 0, 1]
    const nDown = [0, 0, -1]
    const deckColor = isTunnel ? [style.deck[0] * 0.84, style.deck[1] * 0.84, style.deck[2] * 0.84] : style.deck
    const curbColor = isTunnel ? [style.curb[0] * 0.82, style.curb[1] * 0.82, style.curb[2] * 0.82] : style.curb
    const sideColor = isTunnel ? [style.side[0] * 0.82, style.side[1] * 0.82, style.side[2] * 0.82] : style.side
    const underColor = [sideColor[0] * 0.58, sideColor[1] * 0.58, sideColor[2] * 0.58]
    const curbH = isTunnel ? style.curbH * 0.6 : style.curbH

    for (let i = 0; i < n - 1; i++) {
      const pA = pts[i], pB = pts[i + 1]
      const segDx = pB[0] - pA[0], segDy = pB[1] - pA[1]
      const segLen = Math.hypot(segDx, segDy)
      if (segLen < 1e-3) continue
      const rNx = -segDy / segLen
      const rNy = -(segDx / segLen)
      const nRight = [rNx, rNy, 0]
      const nLeft = [-rNx, -rNy, 0]

      const sA = miterScale[i], sB = miterScale[i + 1]
      const rxA = rxArr[i] * sA, ryA = ryArr[i] * sA
      const rxB = rxArr[i + 1] * sB, ryB = ryArr[i + 1] * sB

      const zTA = zTops[i], zTB = zTops[i + 1]
      const zBA = zBots[i], zBB = zBots[i + 1]
      const zCA = zTA + curbH, zCB = zTB + curbH

      const dLA = toMerc(pA[0] - rxA * hwInner, pA[1] - ryA * hwInner, zTA)
      const dRA = toMerc(pA[0] + rxA * hwInner, pA[1] + ryA * hwInner, zTA)
      const dRB = toMerc(pB[0] + rxB * hwInner, pB[1] + ryB * hwInner, zTB)
      const dLB = toMerc(pB[0] - rxB * hwInner, pB[1] - ryB * hwInner, zTB)
      bucket.addQuad(dLA, dRA, dRB, dLB, nUp, deckColor)

      const oLA = toMerc(pA[0] - rxA * hw, pA[1] - ryA * hw, zCA)
      const iLA = toMerc(pA[0] - rxA * hwInner, pA[1] - ryA * hwInner, zCA)
      const iLB = toMerc(pB[0] - rxB * hwInner, pB[1] - ryB * hwInner, zCB)
      const oLB = toMerc(pB[0] - rxB * hw, pB[1] - ryB * hw, zCB)
      bucket.addQuad(oLA, iLA, iLB, oLB, nUp, curbColor)
      bucket.addQuad(iLA, dLA, dLB, iLB, nRight, curbColor)

      const iRA = toMerc(pA[0] + rxA * hwInner, pA[1] + ryA * hwInner, zCA)
      const oRA = toMerc(pA[0] + rxA * hw, pA[1] + ryA * hw, zCA)
      const oRB = toMerc(pB[0] + rxB * hw, pB[1] + ryB * hw, zCB)
      const iRB = toMerc(pB[0] + rxB * hwInner, pB[1] + ryB * hwInner, zCB)
      bucket.addQuad(iRA, oRA, oRB, iRB, nUp, curbColor)
      bucket.addQuad(dRA, iRA, iRB, dRB, nLeft, curbColor)

      const bLA = toMerc(pA[0] - rxA * hw, pA[1] - ryA * hw, zBA)
      const bLB = toMerc(pB[0] - rxB * hw, pB[1] - ryB * hw, zBB)
      const bRA = toMerc(pA[0] + rxA * hw, pA[1] + ryA * hw, zBA)
      const bRB = toMerc(pB[0] + rxB * hw, pB[1] + ryB * hw, zBB)

      bucket.addQuad(oLA, oLB, bLB, bLA, nLeft, sideColor)
      bucket.addQuad(oRA, bRA, bRB, oRB, nRight, sideColor)
      bucket.addQuad(bLA, bLB, bRB, bRA, nDown, underColor)
    }

    if (!isTunnel) {
      appendPiersForPolyline(bucket, pts, zTops, zBots, groundZs, style, mercPerM)
    }
  }

  const builtPortals = appendMountainTunnelPortals(buckets, features, sampleGroundZ, originX, originY, mPerMerc, mercPerM)

  const groups = {
    roads: buckets.roads.finalize(),
    tracks: buckets.tracks.finalize(),
    pathways: buckets.pathways.finalize(),
  }
  const totalTriangles = [...groups.roads, ...groups.tracks, ...groups.pathways]
    .reduce((sum, ch) => sum + ch.triangleCount, 0)
  if (totalTriangles === 0) return null

  return { mode: 'centerline', originX, originY, originLat, builtSegments, builtTunnels, builtPortals, totalTriangles, groups }
}

// High-detail 3D elevated road decks and true-elevation tunnels built directly from Network_Boundary 3D polygons
// (with exact flared ramps, gore areas, and interchange geometry) plus concrete bridge piers and mountain tunnel portals.
export function buildHighDetailElevatedRoadGeometry(networkBoundary, centerlineNetwork, sampleGroundZ) {
  const features = networkBoundary?.features
  if (!Array.isArray(features) || !features.length) return null

  const polys3D = []
  let sumLng = 0, sumLat = 0, ptCount = 0

  for (const feature of features) {
    const props = feature?.properties
    const form = props?.Form
    if (form !== 'Elevated' && form !== 'Tunnel') continue
    const obj = String(props?.Object ?? '')
    if (!obj.includes('Road') && obj !== 'Track' && obj !== 'Pathway') continue
    const g = feature.geometry
    const polys = g?.type === 'Polygon' ? [g.coordinates]
      : g?.type === 'MultiPolygon' ? g.coordinates : null
    if (!polys) continue
    for (const rings of polys) {
      const outer = rings?.[0]
      if (!Array.isArray(outer) || outer.length < 4 || outer[0].length < 3) continue
      polys3D.push({ props, form, ring: outer })
      const p0 = outer[0]
      if (Number.isFinite(p0[0]) && Number.isFinite(p0[1])) {
        sumLng += p0[0]
        sumLat += p0[1]
        ptCount++
      }
    }
  }
  if (!ptCount) return null

  const originLng = sumLng / ptCount
  const originLat = sumLat / ptCount
  const originX = mercatorX(originLng)
  const originY = mercatorY(originLat)
  const mPerMerc = 1 / meterToMercator(originLat)
  const mercPerM = 1 / mPerMerc

  const buckets = {
    roads: new MeshBucket(),
    tracks: new MeshBucket(),
    pathways: new MeshBucket(),
  }
  const nUp = [0, 0, 1]
  const nDown = [0, 0, -1]
  let builtSegments = 0
  let builtTunnels = 0

  for (const { props, form, ring } of polys3D) {
    const isTunnel = form === 'Tunnel'
    const style = roadCategoryStyle(props, { highDetail: true })
    const bucket = buckets[style.group]

    const open = []
    for (let i = 0; i < ring.length; i++) {
      const c = ring[i]
      if (!Number.isFinite(c[0]) || !Number.isFinite(c[1]) || !Number.isFinite(c[2])) continue
      const mx = (mercatorX(c[0]) - originX) * mPerMerc
      const my = (mercatorY(c[1]) - originY) * mPerMerc
      if (open.length > 0) {
        const prev = open[open.length - 1]
        if (Math.hypot(mx - prev[0], my - prev[1]) < 0.15) continue
      }
      open.push([mx, my, c[2], c[0], c[1]])
    }
    if (open.length >= 2) {
      const first = open[0], last = open[open.length - 1]
      if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 0.15) open.pop()
    }
    if (open.length < 3) continue

    // Normalize orientation so shoelace signed area > 0 in (East +X, South +Y).
    let area2 = 0
    for (let i = 0; i < open.length; i++) {
      const a = open[i], b = open[(i + 1) % open.length]
      area2 += a[0] * b[1] - b[0] * a[1]
    }
    if (Math.abs(area2) < 0.5) continue
    if (area2 < 0) open.reverse()

    const n = open.length
    const topPts = new Array(n)
    const rimPts = new Array(n)
    const botPts = new Array(n)
    let maxClearance = -Infinity

    for (let i = 0; i < n; i++) {
      const [mx, my, rawZ, lng, lat] = open[i]
      const gz = typeof sampleGroundZ === 'function' ? sampleGroundZ(lng, lat) : NaN
      const clearance = Number.isFinite(gz) ? rawZ - gz : 8
      if (clearance > maxClearance) maxClearance = clearance
      let zTop, zRim, zBot
      if (isTunnel) {
        zTop = rawZ
        zRim = rawZ + 0.25
        zBot = rawZ - 1.2
      } else {
        zTop = Number.isFinite(gz) ? Math.max(rawZ, gz + 0.35) : rawZ
        zRim = zTop + 0.35
        zBot = Number.isFinite(gz) ? Math.max(gz - 0.6, zTop - style.depth) : zTop - style.depth
      }
      topPts[i] = [mx * mercPerM, my * mercPerM, zTop * mercPerM]
      rimPts[i] = [mx * mercPerM, my * mercPerM, zRim * mercPerM]
      botPts[i] = [mx * mercPerM, my * mercPerM, zBot * mercPerM]
    }
    if (!isTunnel && maxClearance < 0.55) continue
    if (isTunnel) builtTunnels++
    else builtSegments++

    const tris = triangulateRing(open)
    const deckColor = isTunnel ? [style.deck[0] * 0.84, style.deck[1] * 0.84, style.deck[2] * 0.84] : style.deck
    const sideColor = isTunnel ? [style.side[0] * 0.82, style.side[1] * 0.82, style.side[2] * 0.82] : style.side
    const underColor = [sideColor[0] * 0.58, sideColor[1] * 0.58, sideColor[2] * 0.58]

    for (let i = 0; i < tris.length; i += 3) {
      const a = tris[i], b = tris[i + 1], c = tris[i + 2]
      bucket.addTriangle(topPts[a], topPts[b], topPts[c], nUp, deckColor)
      bucket.addTriangle(botPts[a], botPts[c], botPts[b], nDown, underColor)
    }

    // Extrude crisp box-girder side wall around polygon perimeter.
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      const dx = open[j][0] - open[i][0]
      const dy = open[j][1] - open[i][1]
      const len = Math.hypot(dx, dy)
      if (len < 1e-3) continue
      // Outward normal in (East, North, Up) for area2 > 0 ring in (East, South)
      const nOut = [dy / len, dx / len, 0]
      bucket.addQuad(rimPts[i], rimPts[j], botPts[j], botPts[i], nOut, sideColor)
    }
  }

  // Plant structural concrete bridge piers beneath the high-detail decks and mountain tunnel portals.
  let builtPortals = 0
  if (Array.isArray(centerlineNetwork?.features)) {
    for (const feature of centerlineNetwork.features) {
      const props = feature?.properties
      if (props?.Form !== 'Elevated') continue
      const obj = String(props?.Object ?? '')
      if (!obj.includes('Road') && obj !== 'Track' && obj !== 'Pathway') continue
      const g = feature.geometry
      const lines = g?.type === 'LineString' ? [g.coordinates]
        : g?.type === 'MultiLineString' ? g.coordinates : null
      if (!lines) continue
      const style = roadCategoryStyle(props, { highDetail: true })
      const bucket = buckets[style.group]

      for (const coords of lines) {
        if (!Array.isArray(coords) || coords.length < 2 || coords[0].length < 3) continue
        const metricRaw = []
        for (let i = 0; i < coords.length; i++) {
          const c = coords[i]
          if (!Number.isFinite(c[0]) || !Number.isFinite(c[1]) || !Number.isFinite(c[2])) continue
          const mx = (mercatorX(c[0]) - originX) * mPerMerc
          const my = (mercatorY(c[1]) - originY) * mPerMerc
          metricRaw.push([mx, my, c[2], c[0], c[1]])
        }
        if (metricRaw.length < 2) continue
        const pts = simplifyPolyline3D(metricRaw, 1.0, 0.3)
        const n = pts.length
        const groundZs = new Float64Array(n)
        const zTops = new Float64Array(n)
        const zBots = new Float64Array(n)
        for (let i = 0; i < n; i++) {
          const gz = typeof sampleGroundZ === 'function' ? sampleGroundZ(pts[i][3], pts[i][4]) : NaN
          groundZs[i] = gz
          const zTop = Number.isFinite(gz) ? Math.max(pts[i][2], gz + 0.35) : pts[i][2]
          zTops[i] = zTop
          zBots[i] = Number.isFinite(gz) ? Math.max(gz - 0.6, zTop - style.depth) : zTop - style.depth
        }
        appendPiersForPolyline(bucket, pts, zTops, zBots, groundZs, style, mercPerM)
      }
    }
    builtPortals = appendMountainTunnelPortals(buckets, centerlineNetwork.features, sampleGroundZ, originX, originY, mPerMerc, mercPerM, { highDetail: true })
  }

  const groups = {
    roads: buckets.roads.finalize(),
    tracks: buckets.tracks.finalize(),
    pathways: buckets.pathways.finalize(),
  }
  const totalTriangles = [...groups.roads, ...groups.tracks, ...groups.pathways]
    .reduce((sum, ch) => sum + ch.triangleCount, 0)
  if (totalTriangles === 0) return null

  return { mode: 'high-detail', originX, originY, originLat, builtSegments, builtTunnels, builtPortals, totalTriangles, groups }
}

const VERTEX_SHADER = `
  attribute vec3 a_pos;
  attribute vec3 a_norm;
  attribute vec3 a_col;
  uniform mat4 u_matrix;
  varying vec3 v_norm;
  varying vec3 v_col;
  void main() {
    gl_Position = u_matrix * vec4(a_pos, 1.0);
    v_norm = a_norm;
    v_col = a_col;
  }
`

const FRAGMENT_SHADER = `
  precision mediump float;
  varying vec3 v_norm;
  varying vec3 v_col;
  uniform vec3 u_sunDir;
  uniform float u_themeMode;
  void main() {
    vec3 n = normalize(v_norm);
    float ndl = max(dot(n, u_sunDir), 0.0);
    float hemi = 0.5 + 0.5 * n.z;
    vec3 col = v_col;
    vec3 ambient;
    vec3 sun;
    if (u_themeMode > 1.5) {
      // Dark theme: transform bright warm highways into amber gold, standard decks into slate, piers into deep steel.
      float luma = dot(col, vec3(0.299, 0.587, 0.114));
      float warm = max(0.0, col.r - col.b);
      vec3 slate = mix(vec3(0.16, 0.24, 0.28), vec3(0.46, 0.56, 0.60), smoothstep(0.32, 0.95, luma));
      vec3 amber = vec3(0.82, 0.61, 0.30);
      col = mix(slate, amber, smoothstep(0.18, 0.52, warm));
      ambient = mix(vec3(0.36, 0.44, 0.50), vec3(0.70, 0.78, 0.82), hemi);
      sun = vec3(0.76, 0.88, 0.96) * (ndl * 0.36);
    } else if (u_themeMode > 0.5) {
      // Simple theme: minimalist white decks + cool light-stone sides/piers.
      float luma = dot(col, vec3(0.299, 0.587, 0.114));
      col = mix(vec3(0.68, 0.72, 0.70), vec3(0.98, 0.985, 0.975), smoothstep(0.42, 0.84, luma));
      ambient = mix(vec3(0.58, 0.60, 0.61), vec3(0.84, 0.85, 0.84), hemi);
      sun = vec3(1.0, 1.0, 0.98) * (ndl * 0.30);
    } else {
      ambient = mix(vec3(0.46, 0.50, 0.54), vec3(0.76, 0.78, 0.76), hemi);
      sun = vec3(1.0, 0.97, 0.90) * (ndl * 0.44);
    }
    vec3 lit = col * (ambient * 0.86 + sun);
    gl_FragColor = vec4(min(lit, vec3(1.0)), 1.0);
  }
`

function compileShader(gl, type, source) {
  const shader = gl.createShader(type)
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader)
    gl.deleteShader(shader)
    throw new Error(`3D road shader error: ${info}`)
  }
  return shader
}

export function create3DRoadLayer(geometry, { id = 'skylens-3d-roads', visibilityCheck = null, theme = null } = {}) {
  let program = null
  let locPos = -1, locNorm = -1, locCol = -1, locMat = null, locSun = null, locTheme = null
  let gpuGroups = null
  let mapRef = null

  const sunAz = 320 * Math.PI / 180
  const sunElev = 42 * Math.PI / 180
  const sunDir = new Float32Array([
    Math.sin(sunAz) * Math.cos(sunElev),
    Math.cos(sunAz) * Math.cos(sunElev),
    Math.sin(sunElev),
  ])

  const isVisibleLayer = layerId => Boolean(mapRef?.getLayer(layerId)) && mapRef.getLayoutProperty(layerId, 'visibility') !== 'none'

  const defaultVisibility = (groupName) => {
    if (typeof visibilityCheck === 'function') return visibilityCheck(groupName)
    if (!mapRef) return true
    if (groupName === 'roads') {
      // High-detail mode hides road-line and shows network-boundary-fill; keep 3D roads visible in both!
      return isVisibleLayer('road-line') || isVisibleLayer('network-boundary-fill')
    }
    if (groupName === 'tracks') {
      return isVisibleLayer('track-line') || isVisibleLayer('train-line')
    }
    return isVisibleLayer('path-line')
  }

  return {
    id,
    type: 'custom',
    renderingMode: '3d',

    onAdd(map, gl) {
      mapRef = map
      const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER)
      const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER)
      program = gl.createProgram()
      gl.attachShader(program, vs)
      gl.attachShader(program, fs)
      gl.linkProgram(program)
      gl.deleteShader(vs)
      gl.deleteShader(fs)
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        const info = gl.getProgramInfoLog(program)
        gl.deleteProgram(program)
        program = null
        throw new Error(`3D road program link failed: ${info}`)
      }
      locPos = gl.getAttribLocation(program, 'a_pos')
      locNorm = gl.getAttribLocation(program, 'a_norm')
      locCol = gl.getAttribLocation(program, 'a_col')
      locMat = gl.getUniformLocation(program, 'u_matrix')
      locSun = gl.getUniformLocation(program, 'u_sunDir')
      locTheme = gl.getUniformLocation(program, 'u_themeMode')

      gpuGroups = {}
      for (const [name, chunks] of Object.entries(geometry.groups)) {
        gpuGroups[name] = chunks.map(ch => {
          const vbo = gl.createBuffer()
          gl.bindBuffer(gl.ARRAY_BUFFER, vbo)
          gl.bufferData(gl.ARRAY_BUFFER, ch.vertices, gl.STATIC_DRAW)
          const ibo = gl.createBuffer()
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo)
          gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, ch.indices, gl.STATIC_DRAW)
          return { vbo, ibo, count: ch.indices.length }
        })
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, null)
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null)
    },

    render(gl, options) {
      if (!program || !gpuGroups) return
      const mainMatrix = options?.defaultProjectionData?.mainMatrix ?? options
      if (!mainMatrix || mainMatrix.length < 16) return

      const rtcMatrix = multiplyMatrixTranslate(mainMatrix, geometry.originX, geometry.originY, 0)

      gl.useProgram(program)
      gl.uniformMatrix4fv(locMat, false, rtcMatrix)
      gl.uniform3fv(locSun, sunDir)
      const activeTheme = theme || (typeof document !== 'undefined' ? document.documentElement.dataset.atlasTheme : null) || 'standard'
      gl.uniform1f(locTheme, activeTheme === 'dark' ? 2.0 : activeTheme === 'simple' ? 1.0 : 0.0)
      if (gl.bindVertexArray) gl.bindVertexArray(null)
      gl.disable(gl.BLEND)
      gl.disable(gl.CULL_FACE)
      gl.enable(gl.DEPTH_TEST)
      gl.depthFunc(gl.LEQUAL)
      gl.depthMask(true)

      const stride = 9 * 4
      for (const [name, chunks] of Object.entries(gpuGroups)) {
        if (!chunks.length || !defaultVisibility(name)) continue
        for (const ch of chunks) {
          gl.bindBuffer(gl.ARRAY_BUFFER, ch.vbo)
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ch.ibo)
          gl.enableVertexAttribArray(locPos)
          gl.vertexAttribPointer(locPos, 3, gl.FLOAT, false, stride, 0)
          gl.enableVertexAttribArray(locNorm)
          gl.vertexAttribPointer(locNorm, 3, gl.FLOAT, false, stride, 12)
          gl.enableVertexAttribArray(locCol)
          gl.vertexAttribPointer(locCol, 3, gl.FLOAT, false, stride, 24)
          gl.drawElements(gl.TRIANGLES, ch.count, gl.UNSIGNED_SHORT, 0)
        }
      }
    },

    onRemove(_map, gl) {
      if (gpuGroups) {
        for (const chunks of Object.values(gpuGroups)) {
          for (const ch of chunks) {
            gl.deleteBuffer(ch.vbo)
            gl.deleteBuffer(ch.ibo)
          }
        }
        gpuGroups = null
      }
      if (program) {
        gl.deleteProgram(program)
        program = null
      }
      mapRef = null
    },
  }
}
