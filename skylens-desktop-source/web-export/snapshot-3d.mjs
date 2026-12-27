import { installAtlas } from './atlas-tools.mjs'
import { installTraffic } from './snapshot-traffic.mjs'
import { snapshotSession, readSnapshot } from './export-renderer.mjs'
import { createDemSource, normalizeTerrainTheme, readTerrainTiff, terrainPalette } from './snapshot-terrain.mjs'
import { matchBuildingHeights } from './snapshot-buildings.mjs'
import { buildElevatedRoadGeometry, buildHighDetailElevatedRoadGeometry, create3DRoadLayer } from './snapshot-roads-3d.mjs'
import { installCameraControls, normalizeBearing } from './camera-controls.mjs'

const terrainId = 'skylens-elevation'
const reliefId = 'skylens-topography'
const buildingId = 'skylens-3d-buildings'
const road3DId = 'skylens-3d-roads'
const flatBuildingId = 'building-fill'
const highDetailLayerId = 'network-boundary-fill'
const MAX_PITCH_3D = 75
const ELEVATED_ROAD_LINE_IDS = [
  'road-elevated-casing', 'road-elevated-line',
  'road-elevated2-casing', 'road-elevated2-line',
  'road-elevated3-casing', 'road-elevated3-line',
]
const ELEVATED_ARROW_IDS = [
  'road-direction-arrows-1', 'road-direction-arrows-2', 'road-direction-arrows-3',
]
const TUNNEL_ARROW_IDS = [
  'road-direction-arrows-tunnel',
]
const TUNNEL_FILTER_LAYER_IDS = [
  'road-tunnel-casing', 'road-tunnel-line', 'road-name-label',
  'track-casing', 'track-line', 'train-ties', 'train-line',
  'path-casing', 'path-line',
]
const NO_TUNNEL_FILTER = ['!=', ['get', 'Form'], 'Tunnel']
const NO_ELEVATED_FILTER = ['!=', ['get', 'Form'], 'Elevated']
const language = () => document.documentElement.lang.split('-')[0]
const localized = (zh, en, ko) => ({ zh, en, ko })[language()] ?? en

const ICON_3D = '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10 2.6 17 6.4 10 10.2 3 6.4 10 2.6Z"/><path d="M3 6.4v7.2l7 3.8 7-3.8V6.4"/><path d="M10 10.2v7.2"/></svg>'
const ICON_2D = '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5.2 7.5 3.5l5 1.7L17 3.5v11.3l-4.5 1.7-5-1.7L3 16.5V5.2Z"/><path d="M7.5 3.5v11.3M12.5 5.2v11.3"/></svg>'
const ICON_TERRAIN = '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 15.5 7.6 6.8l3.5 5.4 2.3-3.1 4.1 6.4H2.5Z"/><path d="M6.2 9.4 7.8 10.6 9.3 9.5"/></svg>'

const ATMOSPHERE_3D = {
  standard: {
    light: { anchor: 'viewport', color: '#fff8ec', intensity: 0.40, position: [1.35, 320, 48] },
    sky: {
      'sky-color': '#bfd7ea',
      'horizon-color': '#eef2ec',
      'fog-color': '#e8ece8',
      'sky-horizon-blend': 0.52,
      'horizon-fog-blend': 0.82,
      'fog-ground-blend': 0.88,
    },
  },
  simple: {
    light: { anchor: 'viewport', color: '#ffffff', intensity: 0.34, position: [1.35, 320, 52] },
    sky: {
      'sky-color': '#dde3e1',
      'horizon-color': '#eff1ee',
      'fog-color': '#f4f4ef',
      'sky-horizon-blend': 0.55,
      'horizon-fog-blend': 0.84,
      'fog-ground-blend': 0.90,
    },
  },
  dark: {
    light: { anchor: 'viewport', color: '#9bc0cf', intensity: 0.36, position: [1.35, 315, 44] },
    sky: {
      'sky-color': '#0b151b',
      'horizon-color': '#13232c',
      'fog-color': '#15252b',
      'sky-horizon-blend': 0.55,
      'horizon-fog-blend': 0.84,
      'fog-ground-blend': 0.90,
    },
  },
}

const currentTheme = () => normalizeTerrainTheme(
  document.documentElement.dataset.atlasTheme || window.atlasPrefs?.theme
)

function ensureDock() {
  let dock = document.getElementById('sk-map-dock')
  if (!dock) {
    dock = document.createElement('div')
    dock.id = 'sk-map-dock'
    dock.className = 'sk-map-dock'
    dock.setAttribute('role', 'toolbar')
    document.body.append(dock)
  }
  return dock
}

function makeDockButton(className, iconSvg) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = `sk-export-trigger ${className}`
  const icon = document.createElement('span')
  icon.className = 'sk-btn-ico'
  icon.setAttribute('aria-hidden', 'true')
  icon.innerHTML = iconSvg
  const label = document.createElement('span')
  label.className = 'sk-btn-label'
  const short = document.createElement('span')
  short.className = 'sk-btn-short'
  button.append(icon, label, short)
  return { button, icon, label, short }
}

// Store the derived commercial classification in the GeoJSON so image exports
// using a copy of this style keep the same colors without a live feature state.
function extrusionColor(expression) {
  if (!Array.isArray(expression)) return expression
  if (expression[0] === 'feature-state' && expression[1] === 'commercialArea') {
    return ['get', '_commercialArea']
  }
  return expression.map(extrusionColor)
}

async function init(map) {
  // Always enable desktop WASD/QE keyboard navigation, rotation, and compass on every snapshot (2D & 3D).
  const cameraHud = installCameraControls(map)

  let root, manifest, snapshotId
  try {
    ({ root, snapshotId } = await snapshotSession())
    manifest = await readSnapshot(root, 'manifest.json')
  } catch { return }
  if (manifest.archiveProfile === 'lite-v1') document.documentElement.classList.add('atlas-lite')
  const terrainFile = 'GeoTIFF/Elevation.tif', heightFile = 'GeoJSON/Building_Heights.json'
  const hasTerrain = manifest.supplemental?.terrain?.file === terrainFile || !!manifest.cartoFiles?.[terrainFile]
  const hasBuildings = manifest.supplemental?.buildingHeights?.file === heightFile
  const dock = ensureDock()
  const traffic = makeDockButton('sk-traffic-trigger', '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 13h14v-3l-2-5H5l-2 5v3Zm2 0v2m10-2v2M4 9h12M6 11h1m6 0h1"/></svg>')
  installTraffic(map, root, manifest, traffic, dock, readSnapshot)
  installAtlas(map,dock,{root,manifest,snapshotId})
  if (!hasTerrain && !hasBuildings) return
  const viewControl = makeDockButton('sk-3d-trigger', ICON_3D)
  const terrainControl = makeDockButton('sk-terrain-trigger', ICON_TERRAIN)
  const button = viewControl.button
  const terrainButton = terrainControl.button
  terrainButton.hidden = !hasTerrain

  const status = document.createElement('span')
  status.className = 'sk-3d-status'
  status.setAttribute('role', 'status')
  status.hidden = true

  const legend = document.createElement('div')
  legend.className = 'sk-terrain-legend'
  legend.hidden = true

  dock.append(terrainButton, button)
  document.body.append(legend, status)

  let active = false, relief = false, preference, camera, entryBearing, controls, prevLight, prevSky
  let assetPromise, terrainPromise, loadedAssets = null, loadedTerrain = null, reliefTheme = null
  let activeRoads3D = null, highDetailRoads3D = null, roadMountSeq = 0
  let savedElevatedOpacity = null, savedTunnelArrows = null, savedTunnelFilters = null
  let savedHighDetailFilter = undefined, highDetailFilterApplied = false
  const label = () => {
    const viewText = active ? localized('返回 2D', 'Back to 2D', '2D로 돌아가기') : localized('3D 地图', '3D map', '3D 지도')
    const viewShort = active ? '2D' : '3D'
    viewControl.icon.innerHTML = active ? ICON_2D : ICON_3D
    viewControl.label.textContent = viewText
    viewControl.short.textContent = viewShort
    button.setAttribute('aria-label', viewText)
    button.title = viewText
    button.setAttribute('aria-pressed', String(active))

    const terrainText = localized('地形', 'Terrain', '지형')
    terrainControl.label.textContent = terrainText
    terrainControl.short.textContent = terrainText
    terrainButton.setAttribute('aria-label', terrainText)
    terrainButton.title = terrainText
    terrainButton.setAttribute('aria-pressed', String(relief))

    dock.setAttribute('aria-label', localized('地图视图工具', 'Map view tools', '지도 보기 도구'))

    const theme = currentTheme()
    const palette = terrainPalette(theme)
    const stats = loadedTerrain?.stats ?? { lo: 0, hi: 1000, minorStep: 25, majorStep: 100 }
    const fmtM = v => Math.round(v).toLocaleString(document.documentElement.lang || 'zh-CN')
    legend.replaceChildren()
    const legendTitle = document.createElement('div')
    legendTitle.className = 'sk-terrain-title'
    const stepText = `${stats.minorStep} m / ${stats.majorStep} m`
    legendTitle.textContent = theme === 'simple'
      ? localized(`地形浮雕 · 等高线 ${stepText}`, `Relief shading · ${stepText} contours`, `지형 음영 · 등고선 ${stepText}`)
      : localized(`高程（米）· 等高线 ${stepText}`, `Elevation (m) · ${stepText} contours`, `고도(m) · 등고선 ${stepText}`)
    const ramp = document.createElement('div')
    ramp.className = 'sk-terrain-ramp'
    ramp.style.background = `linear-gradient(to right, ${palette.stops.map(([stop, rgb]) => `rgb(${rgb.join(',')}) ${Math.round(stop * 100)}%`).join(', ')})`
    const ticks = document.createElement('div')
    ticks.className = 'sk-terrain-ticks'
    const mid = (stats.lo + stats.hi) / 2
    for (const value of [fmtM(stats.lo), fmtM(mid), fmtM(stats.hi)]) {
      const tick = document.createElement('span')
      tick.textContent = value
      ticks.append(tick)
    }
    legend.append(legendTitle, ramp, ticks)
  }
  label()
  new MutationObserver(label).observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] })

  function loadTerrain() {
    return terrainPromise ??= (async () => {
      if (!hasTerrain) return null
      const response = await fetch(new URL(terrainFile, root))
      if (!response.ok) throw new Error(`Elevation.tif (HTTP ${response.status})`)
      const dem = readTerrainTiff(await response.arrayBuffer())
      await import('./proj4.js')
      if (!window.proj4 || !window.skylensRegisterProtocol) throw new Error('DEM renderer unavailable')
      const src = createDemSource(dem, window.proj4, snapshotId, window.skylensRegisterProtocol)
      loadedTerrain = src
      return src
    })().catch(error => { terrainPromise = null; throw error })
  }

  async function loadAssets() {
    const buildings = async () => {
      if (!hasBuildings) return null
      await window.atlasScene?.buildings()
      const source = map.getSource('buildings')
      const current = await source?.getData?.()
      const [footprints, heights] = await Promise.all([
        current?.type === 'FeatureCollection' ? current : readSnapshot(root, 'GeoJSON/Building_Boundary.json'),
        readSnapshot(root, heightFile),
      ])
      const matched = matchBuildingHeights(footprints, heights)
      return matched.features.length ? matched : null
    }
    const network = async () => {
      if (!hasTerrain || window.atlasPrefs?.mode === 'smooth') return null
      const source = map.getSource('network')
      const current = await source?.getData?.()
      if (current?.type === 'FeatureCollection') return current
      return readSnapshot(root, 'GeoJSON/Network_Centerline.json')
    }
    const flat = window.atlasPrefs?.mode === 'smooth' && hasBuildings && !relief
    const results = await Promise.allSettled([flat ? null : loadTerrain(), buildings(), network()])
    if (flat && (results[1].status === 'rejected' || !results[1].value) && hasTerrain)
      results[0] = (await Promise.allSettled([loadTerrain()]))[0]
    const errors = results.slice(0, 2).filter(r => r.status === 'rejected').map(r => r.reason.message)
    if (errors.length) assetPromise = null
    const terrain = results[0].status === 'fulfilled' ? results[0].value : null
    const buildingData = results[1].status === 'fulfilled' ? results[1].value : null
    const networkData = results[2].status === 'fulfilled' ? results[2].value : null
    let roads3d = null
    if (terrain && networkData) {
      try {
        roads3d = buildElevatedRoadGeometry(networkData, terrain.sampleLonLat)
      } catch (err) {
        console.warn('3D road geometry build skipped:', err)
      }
    }
    return { terrain, buildings: buildingData, networkData, roads3d, errors }
  }

  function showRelief(show, terrainSource) {
    const theme = currentTheme()
    const palette = terrainPalette(theme)
    const sourceObj = terrainSource?.reliefFor ? terrainSource.reliefFor(theme) : terrainSource
    if (show) {
      if (map.getLayer(reliefId) && reliefTheme !== theme) {
        map.removeLayer(reliefId)
        if (map.getSource(reliefId)) map.removeSource(reliefId)
      }
      if (!map.getLayer(reliefId) && sourceObj) {
        const before = map.getLayersOrder?.().find(id => map.getLayer(id)?.type !== 'background')
          ?? map.getStyle().layers.find(layer => layer.type !== 'background')?.id
        map.addSource(reliefId, sourceObj)
        try {
          map.addLayer({ id: reliefId, type: 'raster', source: reliefId, paint: {
            'raster-opacity': palette.opacity, 'raster-fade-duration': 180,
          } }, before)
          reliefTheme = theme
        } catch (error) {
          if (map.getSource(reliefId)) map.removeSource(reliefId)
          throw error
        }
      }
    } else if (map.getLayer(reliefId)) {
      map.removeLayer(reliefId)
      if (map.getSource(reliefId)) map.removeSource(reliefId)
      reliefTheme = null
    }
    relief = show
    legend.hidden = !show
    label()
  }

  function moveCamera(target) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      map.jumpTo(target)
      return Promise.resolve()
    }
    return new Promise(resolve => {
      const done = () => { map.off('moveend', done); clearTimeout(timer); resolve() }
      const timer = setTimeout(done, 850)
      map.once('moveend', done)
      map.easeTo({ ...target, duration: 650 })
    })
  }

  function sync3DBuildingsTheme() {
    if (!map.getLayer(buildingId)) return
    const theme = currentTheme()
    const color = map.getPaintProperty(flatBuildingId, 'fill-color') ?? '#edeee3'
    try {
      map.setPaintProperty(buildingId, 'fill-extrusion-color', extrusionColor(color))
      map.setPaintProperty(buildingId, 'fill-extrusion-opacity', theme === 'simple' ? 0.86 : 0.94)
    } catch {}
  }

  function apply3DAtmosphere(capturePrev = true) {
    const atmo = ATMOSPHERE_3D[currentTheme()] ?? ATMOSPHERE_3D.standard
    try {
      if (capturePrev && prevLight === undefined) prevLight = map.getLight?.()
      map.setLight?.(atmo.light)
    } catch {}
    try {
      if (capturePrev && prevSky === undefined) prevSky = map.getSky?.()
      map.setSky?.(atmo.sky)
    } catch {}
  }

  function syncTheme() {
    if (relief && loadedTerrain) showRelief(true, loadedTerrain)
    else label()
    if (active) {
      apply3DAtmosphere(false)
      sync3DBuildingsTheme()
      map.triggerRepaint?.()
    }
  }
  window.addEventListener('atlas:theme', syncTheme)

  function restore2DAtmosphere() {
    try {
      if (prevLight) map.setLight?.(prevLight)
    } catch {}
    try {
      map.setSky?.(prevSky ?? undefined)
    } catch {}
    prevLight = undefined
    prevSky = undefined
  }

  function dimFlatElevatedRoads() {
    savedElevatedOpacity = []
    for (const id of ELEVATED_ROAD_LINE_IDS) {
      if (!map.getLayer(id)) continue
      const prev = map.getPaintProperty(id, 'line-opacity')
      savedElevatedOpacity.push([id, 'line-opacity', prev])
      map.setPaintProperty(id, 'line-opacity', 0)
    }
    for (const id of ELEVATED_ARROW_IDS) {
      if (!map.getLayer(id)) continue
      const prev = map.getPaintProperty(id, 'icon-opacity')
      savedElevatedOpacity.push([id, 'icon-opacity', prev])
      map.setPaintProperty(id, 'icon-opacity', 0)
    }
  }

  function restoreFlatElevatedRoads() {
    if (!savedElevatedOpacity) return
    for (const [id, prop, prev] of savedElevatedOpacity) {
      if (!map.getLayer(id)) continue
      map.setPaintProperty(id, prop, prev === undefined ? 1 : prev)
    }
    savedElevatedOpacity = null
  }

  function hideFlat3DTunnels() {
    if (!savedTunnelArrows) {
      savedTunnelArrows = []
      for (const id of TUNNEL_ARROW_IDS) {
        if (!map.getLayer(id)) continue
        const prev = map.getPaintProperty(id, 'icon-opacity')
        savedTunnelArrows.push([id, prev])
        map.setPaintProperty(id, 'icon-opacity', 0)
      }
    }
    if (!savedTunnelFilters) {
      savedTunnelFilters = []
      for (const id of TUNNEL_FILTER_LAYER_IDS) {
        if (!map.getLayer(id)) continue
        const prev = map.getFilter(id)
        savedTunnelFilters.push([id, prev])
        map.setFilter(id, prev ? ['all', prev, NO_TUNNEL_FILTER] : NO_TUNNEL_FILTER)
      }
    }
  }

  function restoreFlat3DTunnels() {
    if (savedTunnelArrows) {
      for (const [id, prev] of savedTunnelArrows) {
        if (!map.getLayer(id)) continue
        map.setPaintProperty(id, 'icon-opacity', prev === undefined ? 1 : prev)
      }
      savedTunnelArrows = null
    }
    if (savedTunnelFilters) {
      for (const [id, prev] of savedTunnelFilters) {
        if (!map.getLayer(id)) continue
        map.setFilter(id, prev ?? null)
      }
      savedTunnelFilters = null
    }
  }

  function isHighDetailVisible() {
    return Boolean(map.getLayer(highDetailLayerId)) &&
      map.getLayoutProperty(highDetailLayerId, 'visibility') === 'visible'
  }

  function applyHighDetail3DFilter({ hideElevated = false, hideTunnel = false } = {}) {
    if (!map.getLayer(highDetailLayerId)) return
    if (hideElevated || hideTunnel) {
      if (!highDetailFilterApplied) {
        savedHighDetailFilter = map.getFilter(highDetailLayerId)
        highDetailFilterApplied = true
      }
      const clauses = []
      if (savedHighDetailFilter) clauses.push(savedHighDetailFilter)
      if (hideElevated) clauses.push(NO_ELEVATED_FILTER)
      if (hideTunnel) clauses.push(NO_TUNNEL_FILTER)
      map.setFilter(highDetailLayerId, clauses.length === 1 ? clauses[0] : ['all', ...clauses])
    } else if (highDetailFilterApplied) {
      map.setFilter(highDetailLayerId, savedHighDetailFilter ?? null)
      highDetailFilterApplied = false
      savedHighDetailFilter = undefined
    }
  }

  async function mount3DRoads(preferHighDetail) {
    const seq = ++roadMountSeq
    const assets = loadedAssets
    if (!assets?.terrain) return
    let targetGeometry = assets.roads3d
    let useHighDetail = false

    if (preferHighDetail && map.getSource('network-boundary')) {
      try {
        if (!highDetailRoads3D) {
          const nbData = await map.getSource('network-boundary')?.getData?.()
          if (seq !== roadMountSeq) return
          if (nbData?.type === 'FeatureCollection') {
            highDetailRoads3D = buildHighDetailElevatedRoadGeometry(nbData, assets.networkData, assets.terrain.sampleLonLat)
          }
        }
        if (highDetailRoads3D) {
          targetGeometry = highDetailRoads3D
          useHighDetail = true
        }
      } catch (err) {
        console.warn('High-detail 3D road geometry build skipped:', err)
      }
    }

    if (seq !== roadMountSeq) return
    if (!targetGeometry) {
      applyHighDetail3DFilter({ hideElevated: false, hideTunnel: true })
      return
    }
    if (map.getLayer(road3DId)) map.removeLayer(road3DId)
    const labels = map.getLayersOrder?.().find(id => map.getLayer(id)?.type === 'symbol')
      ?? map.getStyle().layers.find(layer => layer.type === 'symbol')?.id
    try {
      map.addLayer(create3DRoadLayer(targetGeometry, { id: road3DId }), labels)
      if (!savedElevatedOpacity) dimFlatElevatedRoads()
      applyHighDetail3DFilter({ hideElevated: useHighDetail || preferHighDetail, hideTunnel: true })
      activeRoads3D = targetGeometry
      map.triggerRepaint?.()
    } catch (roadErr) {
      console.warn('3D road WebGL layer skipped:', roadErr)
      if (map.getLayer(road3DId)) map.removeLayer(road3DId)
      restoreFlatElevatedRoads()
      applyHighDetail3DFilter({ hideElevated: false, hideTunnel: true })
      activeRoads3D = null
    }
  }

  function releaseAssets() {
    if (active || button.disabled || terrainButton.disabled || window.atlasPrefs?.mode === 'quality') return
    assetPromise = loadedAssets = highDetailRoads3D = null
    if (!relief && window.atlasPrefs?.mode === 'smooth' && terrainPromise) {
      terrainPromise = loadedTerrain = null
      window.skylensRegisterProtocol?.('skylens-dem',undefined)
    }
  }
  window.addEventListener('atlas:performance',releaseAssets)
  function disable() {
    roadMountSeq++
    if (map.getLayer(road3DId)) map.removeLayer(road3DId)
    restoreFlatElevatedRoads()
    restoreFlat3DTunnels()
    applyHighDetail3DFilter({ hideElevated: false, hideTunnel: false })
    activeRoads3D = null
    if (map.getTerrain()?.source === terrainId) map.setTerrain(null)
    if (map.getLayer(buildingId)) map.removeLayer(buildingId)
    if (map.getSource(buildingId)) map.removeSource(buildingId)
    if (map.getSource(terrainId)) map.removeSource(terrainId)
    restore2DAtmosphere()
    if (controls) {
      map.setMaxPitch(controls.maxPitch)
      if (!controls.touchPitch) map.touchPitch?.disable()
    }
    // Keep dragRotate enabled in 2D so desktop users can rotate in both 2D and 3D.
    map.dragRotate?.enable?.()
    active = false
    cameraHud?.set3DMode(false)
    label()
  }

  // Keep 3D roads synchronized whenever High-Detail Roads is toggled ON or OFF while in 3D mode.
  window.addEventListener('skylens:high-detail-status', event => {
    if (!active) return
    const st = event.detail?.state
    if (st === 'ready') void mount3DRoads(true)
    else if (st === 'off') void mount3DRoads(false)
  })

  window.skylensTerrain = {
    hasTerrain,
    isLoaded: () => Boolean(loadedTerrain),
    sample: (lon, lat) => loadedTerrain?.sampleLonLat?.(lon, lat) ?? NaN,
    load: loadTerrain,
  }

  window.skylens3DRoads = {
    terrainForExport: loadTerrain,
    isActive: () => active && Boolean(activeRoads3D),
    createLayer: opts => (activeRoads3D ? create3DRoadLayer(activeRoads3D, opts) : null),
    // MapLibre custom layers throw on serialize(); temporarily detach around getStyle() for PNG exports.
    readStyleSafely: targetMap => {
      const m = targetMap ?? map
      const hadLayer = Boolean(m?.getLayer?.(road3DId))
      let beforeId
      if (hadLayer) {
        const order = m.getLayersOrder?.() ?? []
        const idx = order.indexOf(road3DId)
        beforeId = idx >= 0 && idx + 1 < order.length ? order[idx + 1] : undefined
        m.removeLayer(road3DId)
      }
      try {
        return m.getStyle()
      } finally {
        if (hadLayer && active && activeRoads3D && !m.getLayer(road3DId)) {
          try { m.addLayer(create3DRoadLayer(activeRoads3D, { id: road3DId }), beforeId) } catch {}
        }
      }
    },
  }

  terrainButton.addEventListener('click', async () => {
    const next = !relief
    terrainButton.disabled = button.disabled = true
    status.hidden = true
    try {
      const terrain = next ? await loadTerrain() : null
      showRelief(next, terrain)
      preference = next
    } catch (error) {
      status.textContent = error.message
      status.hidden = false
    } finally { terrainButton.disabled = button.disabled = false; releaseAssets() }
  })

  button.addEventListener('click', async () => {
    button.disabled = terrainButton.disabled = true
    try {
      if (active) {
        const userRotated = entryBearing != null && Math.abs(normalizeBearing(map.getBearing() - entryBearing)) > 1.5
        const targetCamera = { pitch: 0, bearing: userRotated ? map.getBearing() : camera.bearing }
        await moveCamera(targetCamera)
        map.jumpTo(targetCamera)
        disable()
        if (preference === undefined && relief) showRelief(false)
        status.hidden = true
        return
      }
      status.hidden = false
      status.textContent = localized('正在读取 3D 数据…', 'Loading 3D data…', '3D 데이터 로딩 중…')
      const assets = await (assetPromise ??= loadAssets())
      loadedAssets = assets
      const { terrain, buildings, errors } = assets
      if (!terrain && !buildings) throw new Error(errors.join(' · ') || localized('没有可用的 3D 数据', 'No usable 3D data', '사용 가능한 3D 데이터 없음'))
      camera = { pitch: map.getPitch(), bearing: map.getBearing() }
      controls = { maxPitch: map.getMaxPitch(), dragRotate: map.dragRotate?.isEnabled(),
        touchPitch: map.touchPitch?.isEnabled() }
      map.setMaxPitch(MAX_PITCH_3D)
      map.dragRotate?.enable()
      map.touchPitch?.enable()
      apply3DAtmosphere()
      if (terrain && (window.atlasPrefs?.mode !== 'smooth' || !buildings || relief)) {
        map.addSource(terrainId, terrain.dem)
        map.setTerrain({ source: terrainId, exaggeration: 1 })
        hideFlat3DTunnels()
        if (preference !== false) showRelief(true, terrain)
      }
      const labels = map.getLayersOrder?.().find(id => map.getLayer(id)?.type === 'symbol')
        ?? map.getStyle().layers.find(layer => layer.type === 'symbol')?.id
      if (buildings) {
        for (const feature of buildings.features) {
          feature.properties._commercialArea = feature.id != null &&
            map.getFeatureState({ source: 'buildings', id: feature.id }).commercialArea === true
        }
        map.addSource(buildingId, { type: 'geojson', data: buildings, maxzoom: 15 })
        const color = map.getPaintProperty(flatBuildingId, 'fill-color') ?? '#edeee3'
        map.addLayer({
          id: buildingId, type: 'fill-extrusion', source: buildingId,
          filter: ['!=', ['get', '_isPark'], true],
          paint: {
            'fill-extrusion-height': ['get', 'height_m'],
            'fill-extrusion-base': 0,
            'fill-extrusion-color': extrusionColor(color),
            'fill-extrusion-vertical-gradient': true,
            'fill-extrusion-opacity': currentTheme() === 'simple' ? 0.86 : 0.94,
          },
        }, labels)
      }
      await mount3DRoads(isHighDetailVisible())
      active = true
      cameraHud?.set3DMode(true)
      label()
      status.hidden = !errors.length
      status.textContent = errors.join(' · ')
      entryBearing = normalizeBearing(camera.bearing - 24)
      await moveCamera({ pitch: 54, bearing: entryBearing })
    } catch (error) {
      assetPromise = null
      disable()
      if (camera) map.jumpTo(camera)
      status.hidden = false
      status.textContent = error.message
    } finally { button.disabled = terrainButton.disabled = false; releaseAssets() }
  })
}

if (window.skylensMap) void init(window.skylensMap)
else window.addEventListener('skylens:map-ready', () => void init(window.skylensMap), { once: true })
