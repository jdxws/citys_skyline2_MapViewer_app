const cellSize = .001
const cell = value => Math.floor(value / cellSize)

function insideRing(x, y, ring) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j], [bx, by] = ring[i]
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside
  }
  return inside
}

export function matchBuildingHeights(footprints, heights) {
  // A snapshot-local ECS identity remains unambiguous even for overlapping lots.
  // Never transfer the height of an unmatched/duplicate entity onto a nearby building.
  const byEntity = new Map()
  const entityKey = feature => feature?.properties?.entity_index
  const validKey = id => Number.isSafeInteger(id) && id >= 0
  footprints.features.forEach((feature, index) => {
    const id = entityKey(feature)
    if (validKey(id)) byEntity.set(id, byEntity.has(id) ? null : index)
  })
  const keyed = byEntity.size > 0 && heights.features.some(feature => validKey(entityKey(feature)))
  const index = new Map(), byId = new Map()
  if (!keyed) footprints.features.forEach((feature, id) => {
    const geometry = feature.geometry
    const polygons = geometry?.type === 'Polygon' ? [geometry.coordinates] :
      geometry?.type === 'MultiPolygon' ? geometry.coordinates : []
    byId.set(id, polygons)
    for (const [outline] of polygons) {
      if (!outline?.length) continue
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
      for (const [x, y] of outline) {
        minX = Math.min(x, minX); minY = Math.min(y, minY)
        maxX = Math.max(x, maxX); maxY = Math.max(y, maxY)
      }
      const a = cell(minX), b = cell(maxX), c = cell(minY), d = cell(maxY)
      if ((b - a + 1) * (d - c + 1) > 10000) continue
      for (let i = a; i <= b; i++) for (let j = c; j <= d; j++) {
        const key = `${i},${j}`
        if (!index.has(key)) index.set(key, new Set())
        index.get(key).add(id)
      }
    }
  })

  const matches = new Map(), ambiguous = new Set()
  for (const { geometry, properties } of heights.features) {
    if (geometry?.type !== 'Point' || !Number.isFinite(properties?.height_m) || properties.height_m <= 0) continue
    if (keyed) {
      const id = byEntity.get(properties.entity_index)
      if (id == null || !['Polygon', 'MultiPolygon'].includes(footprints.features[id]?.geometry?.type)) continue
      if (matches.has(id)) ambiguous.add(id)
      else matches.set(id, properties.height_m)
      continue
    }
    const [x, y] = geometry.coordinates
    const candidates = index.get(`${cell(x)},${cell(y)}`) ?? []
    const inside = [...candidates].filter(id => byId.get(id).some(([outline, ...holes]) =>
      insideRing(x, y, outline) && !holes.some(hole => insideRing(x, y, hole))))
    if (inside.length !== 1) {
      for (const id of inside) ambiguous.add(id)
      continue
    }
    const [id] = inside
    if (matches.has(id)) ambiguous.add(id)
    else matches.set(id, properties.height_m)
  }
  return {
    type: 'FeatureCollection',
    features: [...matches].filter(([id]) => !ambiguous.has(id)).map(([id, height]) => {
      const { id: featureId, geometry, properties } = footprints.features[id]
      const { Category, Zoning, _isPark } = properties ?? {}
      return { type: 'Feature', id: featureId, geometry,
        properties: { Category, Zoning, _isPark, height_m: height } }
    }),
  }
}
