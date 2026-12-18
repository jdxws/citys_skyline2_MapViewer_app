import { buildMetroScene, CONFIG, buildNetwork, layoutNetwork, chooseEdgeRoutes, renderSvg, checkLayout } from './metro-core.mjs'

self.onmessage = ({ data }) => {
  try {
    const { routes, pois, theme, title, legend, seed = 1, quality = 'standard' } = data
    CONFIG.restarts = quality === 'detailed' ? 2 : 1
    CONFIG.iterations = quality === 'detailed' ? 220000 : 40000
    CONFIG.extraRestarts = quality === 'detailed' ? 3 : 1
    const log = message => self.postMessage({ type: 'progress', message })
    log('正在识别地铁线路与换乘站…')
    const network = buildNetwork(routes, pois)
    if (network.stations.length < 2 || network.lines.some(line => line.stations.length < 2)) throw new Error('所选线路至少需要两个可识别的站点，请检查站点与线路数据')
    log(`正在排布 ${network.lines.length} 条线路、${network.stations.length} 个站点…`)
    const layout = layoutNetwork(network, { seed, log })
    const polylines = chooseEdgeRoutes(network, layout.positions)
    let scene, warning
    if (data.backdrop) {
      log('正在将地形和水系与车站对齐…')
      try {
        if (!data.backdrop.water && !data.backdrop.terrain) warning = '快照没有可用的地形或水系，已生成纯线路图'
        else scene = buildMetroScene(network, layout, polylines, data.backdrop)
      } catch { warning = '底图生成失败，已保留纯线路图' }
    }
    const { svg } = renderSvg({ scene, network, positions: layout.positions, polylines, theme, title, legend })
    const report = checkLayout(network, layout, polylines, [], [], null, null)
    const warnings = network.lines.filter(line => !line.consistent).map(line => `${line.displayName}：识别站数与快照不一致`)
    if (warning) warnings.push(warning)
    if (report.lineCrossings) warnings.push(`布局中有 ${report.lineCrossings} 处线路交叉，请查看预览`)
    self.postMessage({ type: 'result', svg, warnings, report, stations: network.stations.length, lines: network.lines.length })
  } catch (error) { self.postMessage({ type: 'error', message: error.message }) }
}
