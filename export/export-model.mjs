import { sizeFor } from './print-layout.mjs'

export const GROUPS = ['terrain', 'water', 'parks', 'buildings', 'roads', 'traffic', 'tracks', 'paths', 'waterways', 'districts', 'pois', 'stops', 'labels']
export const routeKey = p => `${p.Transport ?? ''}|${p.Route ?? ''}|${p.Name ?? ''}`
export const isSubway = feature => feature.properties?.Transport === 'Subway' && feature.geometry?.type === 'LineString'

export function validateSize(value, max = 8192) {
  const size = Number(value)
  if (!Number.isInteger(size) || size < 256 || size > max) throw new Error(`尺寸须为 256–${max} 的整数像素`)
  return size
}

export function layerGroup(layer) {
  const id = layer.id
  if (id.startsWith('skylens-traffic-')) return 'traffic'
  if (id === 'skylens-topography') return 'terrain'
  if (id.startsWith('skylens-choropleth-')) return 'districts'
  if (/^(selected-|hover-|directions-|routing-|navigation-|route-highlight)/.test(id) || /-(hover|pressed)$/.test(id)) return null
  if (id.startsWith('transport-')) return id.endsWith('-route') ? 'routes' : 'stops'
  if (layer.type === 'symbol' && layer.layout?.['text-field']) return 'labels'
  if (/water-raster/.test(id)) return 'water'
  if (/waterway/.test(id)) return 'waterways'
  if (/district|tile-/.test(id) || layer.source === 'area') return 'districts'
  if (/park|commercial-area/.test(id) || ['parks', 'commercial'].includes(layer.source)) return 'parks'
  if (/road/.test(id) || layer.source === 'network-boundary') return 'roads'
  if (/track|rail|^train-/.test(id)) return 'tracks'
  if (/pathway|path-/.test(id)) return 'paths'
  if (/building/.test(id) || layer.source === 'buildings') return 'buildings'
  if (layer.source === 'poi' || /place-/.test(id)) return 'pois'
  return null
}

export function exportStyle(original, { groups, routeKeys, perspective = false }, dataRoot) {
  const enabled = new Set(groups), selected = new Set(routeKeys)
  const style = structuredClone(original)
  if (!perspective) {
    delete style.terrain
    delete style.sky
    delete style.light
  }
  style.layers = style.layers.filter(layer => {
    if (layer.type === 'custom') return false
    if (layer.type === 'background') return true
    if (layer.id === 'skylens-3d-buildings' && !perspective) return false
    const group = layerGroup(layer)
    if (group === 'routes') {
      if (!selected.size) return false
      const test = ['in', ['concat', ['coalesce', ['get', 'Transport'], ''], '|', ['to-string', ['get', 'Route']], '|', ['coalesce', ['get', 'Name'], '']], ['literal', [...selected]]]
      layer.filter = layer.filter ? ['all', layer.filter, test] : test
    } else {
      // A place symbol may combine an icon with text. Honour those two switches independently.
      const place = /^(place-building|place-subway)-label$/.test(layer.id)
      if (place) {
        const owner = layer.id.startsWith('place-subway') ? 'stops' : 'pois'
        if (!enabled.has('labels') && !enabled.has(owner)) return false
        layer.layout = { ...layer.layout }
        if (!enabled.has('labels')) delete layer.layout['text-field']
        if (!enabled.has(owner)) delete layer.layout['icon-image']
      } else if (!group || !enabled.has(group)) return false
    }
    if (!perspective) {
      if (layer.paint) {
        if (/^road-elevated\d*-(casing|line)$/.test(layer.id) && layer.paint['line-opacity'] === 0) {
          layer.paint = { ...layer.paint }
          delete layer.paint['line-opacity']
        }
        if (/^road-direction-arrows-(1|2|3|tunnel)$/.test(layer.id) && layer.paint['icon-opacity'] === 0) {
          layer.paint = { ...layer.paint }
          delete layer.paint['icon-opacity']
        }
      }
      if (layer.id === 'network-boundary-fill' && Array.isArray(layer.filter)) {
        const serialized = JSON.stringify(layer.filter)
        if (serialized.includes('"Elevated"') || serialized.includes('"Tunnel"')) {
          delete layer.filter
        }
      } else if (Array.isArray(layer.filter)) {
        const noTunnel = '["!=",["get","Form"],"Tunnel"]'
        if (JSON.stringify(layer.filter) === noTunnel) {
          delete layer.filter
        } else if (layer.filter[0] === 'all' && layer.filter.length === 3 &&
          JSON.stringify(layer.filter[2]) === noTunnel) {
          layer.filter = layer.filter[1]
        }
      }
    }
    layer.layout = { ...layer.layout, visibility: 'visible' }
    return true
  })
  const used = new Set(style.layers.map(layer => layer.source).filter(Boolean))
  if (style.terrain?.source) used.add(style.terrain.source)
  for (const id of Object.keys(style.sources)) if (!used.has(id)) delete style.sources[id]
  // The live water source contains a decoded image; provide its offline URL to the new map.
  if (style.sources.water?.type === 'image') style.sources.water.url = new URL('water-mask.png', dataRoot).href
  // Do not duplicate transition animations or a selected feature in the output.
  style.transition = { duration: 0, delay: 0 }
  return style
}

// Keep the original viewBox and font stack. A fitted frame uses the requested
// longest side; square output remains available to earlier callers.
export function metroFrame(svg, size, { labels = true, legend = true, aspect = 'square', theme = 'paper' } = {}) {
  const match = svg.match(/viewBox="([^"]+)"/)
  if (!match) throw new Error('地铁 SVG 缺少画布范围')
  if (!labels) svg = svg.replace(/<g id="labels"[\s\S]*?<\/g>/, '')
  const bounds = match[1].split(/\s+/).map(Number)
  if (!legend) {
    const at = svg.lastIndexOf('<g id="legend"')
    if (at >= 0) {
      bounds[3] = Number(svg.slice(at).match(/translate\(0 ([\d.]+)\)/)?.[1] || bounds[3])
      svg = svg.slice(0,at) + '</svg>'
    }
  }
  const ratio=bounds[2]/bounds[3]
  const {width,height}=aspect==='auto'
    ? {width:Math.max(1,Math.round(size*Math.min(1,ratio))),height:Math.max(1,Math.round(size*Math.min(1,1/ratio)))}
    : sizeFor(size,aspect)
  const background = theme === 'night' ? '#102332' : '#fcfcf8'
  const font = svg.match(/font-family="[^"]*"/)?.[0] || 'font-family="sans-serif"'
  const content = svg.slice(svg.indexOf('>')+1,svg.lastIndexOf('</svg>'))
  const result = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" ${font}><rect width="100%" height="100%" fill="${background}"/><svg width="${width}" height="${height}" viewBox="${bounds.join(' ')}" preserveAspectRatio="xMidYMid meet">${content}</svg></svg>`
  return {svg:result,width,height}
}

export function squareSvg(svg, size, options) {
  return metroFrame(svg,size,{...options,aspect:'square'}).svg
}
