// Speed ratios in Road_Traffic.json are indexed by the original centerline order.
const source = 'skylens-traffic'
const palette = ['#d73442', '#ef7825', '#e9b41a', '#149569', '#97a4b0']
const thresholds = [.35, .60, .85]
const valid = v => Number.isFinite(v) && v >= 0 && v <= 1
const category = v => !valid(v) ? 4 : v < thresholds[0] ? 0 : v < thresholds[1] ? 1 : v < thresholds[2] ? 2 : 3

export function trafficFeatures(network, traffic) {
  if (!Array.isArray(network?.features) || traffic?.schemaVersion !== 1 ||
      traffic.networkFeatures !== network.features.length || !traffic.roads ||
      typeof traffic.roads !== 'object' || Array.isArray(traffic.roads)) return null
  const features = []
  let observed = 0
  network.features.forEach(({ geometry, properties: p }, index) => {
    if (!String(p?.Object).split(',').some(name => name.trim() === 'Road') ||
        geometry?.type !== 'LineString' || p.Direction === 'None') return
    const pair = traffic.roads[index]
    const a = Array.isArray(pair) && valid(pair[0]) ? pair[0] : null
    const b = Array.isArray(pair) && valid(pair[1]) ? pair[1] : null
    const split = p.Direction === 'Both' || (a != null && b != null)
    const slow = a == null ? b : b == null ? a : Math.min(a, b)
    if (slow != null) observed++
    features.push({ type: 'Feature', geometry, properties: {
      slow: category(slow), forward: category(a), backward: category(b), split,
      rank: (p.Form === 'Elevated' ? 10 : p.Form === 'Tunnel' ? -10 : 0) + (p._rank || 0),
    } })
  })
  return observed ? { type: 'FeatureCollection', features } : null
}

export function trafficLayers() {
  const line = (name, field, offset) => ({
    id: source + '-' + name, type: 'line', source,
    layout: { 'line-join': 'round', 'line-cap': 'round', 'line-sort-key': ['get', 'rank'] },
    paint: {
      'line-color': ['match', ['get', field], 0, palette[0], 1, palette[1], 2, palette[2], 3, palette[3], palette[4]],
      'line-opacity': .93,
      'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1, 13, 2.4, 16, offset ? 3 : 4, 19, offset ? 6 : 8],
      'line-offset': ['interpolate', ['linear'], ['zoom'], 14, offset * 1.5, 16, offset * 2, 19, offset * 4],
    },
  })
  return [
    { ...line('overview', 'slow', 0), maxzoom: 14 },
    { ...line('single', 'slow', 0), minzoom: 14, filter: ['==', ['get', 'split'], false] },
    ...[1, -1].map(side => {
      const field = side > 0 ? 'forward' : 'backward'
      return { ...line(field, field, side), minzoom: 14, filter: ['==', ['get', 'split'], true] }
    }),
  ]
}

export function installTraffic(map, root, manifest, control, dock, readSnapshot) {
  const file = 'GeoJSON/Road_Traffic.json'
  if (manifest.supplemental?.roadTraffic?.file !== file) return
  const { button, short, label } = control
  const legend = document.createElement('div')
  legend.className = 'sk-traffic-legend'
  legend.setAttribute('role', 'status')
  legend.hidden = true
  const layers = trafficLayers()
  let active = false, loading = false, error = false
  const text = (zh, en, ko) => ({ zh, ko })[document.documentElement.lang.split('-')[0]] || en
  const update = () => {
    const title = text('路况', 'Traffic', '교통')
    label.textContent = short.textContent = loading ? '…' : title
    button.setAttribute('aria-label', title)
    button.setAttribute('aria-pressed', String(active))
    button.title = text('导出时的道路拥堵情况', 'Traffic at export time', '내보낼 당시 도로 혼잡도')
    legend.replaceChildren()
    legend.hidden = !active && !error
    if (error) {
      legend.textContent = text('路况数据缺失或与路网不匹配，点击重试', 'Traffic data unavailable or mismatched. Click to retry.', '교통 데이터가 맞지 않습니다. 다시 시도하세요.')
      return
    }
    const header = document.createElement('strong')
    const time = new Date(manifest.preparedAt)
    const stamp = Number.isFinite(+time) ? ' · ' + time.toLocaleString(document.documentElement.lang || 'en', {
      month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
    }) : ''
    header.textContent = text('快照路况', 'Snapshot traffic', '스냅샷 교통') + stamp
    const row = document.createElement('div')
    row.className = 'sk-traffic-key'
    const names = text(['严重', '拥堵', '缓行', '畅通', '未知'],
      ['Severe', 'Heavy', 'Slow', 'Clear', 'N/A'], ['정체', '혼잡', '서행', '원활', '미상'])
    names.forEach((name, index) => {
      const span = document.createElement('span')
      span.style.setProperty('--flow', palette[index])
      span.textContent = name
      row.append(span)
    })
    const detail = document.createElement('div')
    detail.textContent = map.getZoom() < 14
      ? text('显示较慢方向，放大查看双向路况', 'Slower direction shown. Zoom in for both.', '느린 방향 표시 · 확대 시 양방향')
      : text('按行驶方向显示 · 颜色表示速度比', 'By direction · speed relative to limit', '방향별 제한 속도 대비 속도')
    legend.append(header, row, detail)
  }
  const zoom = () => { if (active) update() }
  const observer = new MutationObserver(update)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })
  map.on('zoomend', zoom)
  map.once('remove', () => { observer.disconnect(); button.remove(); legend.remove() })
  button.addEventListener('click', async () => {
    if (loading) return
    if (active) {
      for (const layer of layers) if (map.getLayer(layer.id)) map.removeLayer(layer.id)
      if (map.getSource(source)) map.removeSource(source)
      active = false
      update()
      return
    }
    error = false
    loading = button.disabled = true
    update()
    try {
      const live = map.getSource('network')
      const [data, flow] = await Promise.all([live?.getData?.(), readSnapshot(root, file)])
      // Reuse geometry already held by the map. Never mutate it or reorder navigation features.
      const network = data?.type === 'FeatureCollection' && data.features.length === flow.networkFeatures
        ? data : await readSnapshot(root, 'GeoJSON/Network_Centerline.json')
      const collection = trafficFeatures(network, flow)
      if (!collection) throw new Error('No matching road traffic')
      if (!button.isConnected) return
      const order = map.getLayersOrder?.() || map.getStyle().layers.map(layer => layer.id)
      // Some symbols (e.g. tunnels) sit below the elevated road deck.
      const lastRoad = order.reduce((at, id, i) =>
        /^(road-line|road-elevated[0-9]*-line|network-boundary-fill)$/.test(id) ? i : at, -1)
      const before = lastRoad >= 0 ? order[lastRoad + 1] :
        order.find(id => /^(directions-|routing-|navigation-|transport-)/.test(id) || map.getLayer(id)?.type === 'symbol')
      map.addSource(source, { type: 'geojson', data: collection, maxzoom: 16 })
      for (const layer of layers) map.addLayer(layer, before)
      active = true
    } catch (e) {
      if (!button.isConnected) return
      for (const layer of layers) if (map.getLayer(layer.id)) map.removeLayer(layer.id)
      if (map.getSource(source)) map.removeSource(source)
      error = true
      console.warn('SKYLENS traffic', e)
    } finally {
      loading = button.disabled = false
      update()
    }
  })
  update()
  dock.append(button)
  document.body.append(legend)
}
