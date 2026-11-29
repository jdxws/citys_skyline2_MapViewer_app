import { snapshotSession, readSnapshot } from './export-renderer.mjs'
import { createDemSource, elevationColors, readTerrainTiff } from './snapshot-terrain.mjs'
import { matchBuildingHeights } from './snapshot-buildings.mjs'

const terrainId = 'skylens-elevation'
const reliefId = 'skylens-topography'
const buildingId = 'skylens-3d-buildings'
const flatBuildingId = 'building-fill'
const language = () => document.documentElement.lang.split('-')[0]
const localized = (zh, en, ko) => ({ zh, en, ko })[language()] ?? en

const ICON_3D = '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M10 2.6 17 6.4 10 10.2 3 6.4 10 2.6Z"/><path d="M3 6.4v7.2l7 3.8 7-3.8V6.4"/><path d="M10 10.2v7.2"/></svg>'
const ICON_2D = '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5.2 7.5 3.5l5 1.7L17 3.5v11.3l-4.5 1.7-5-1.7L3 16.5V5.2Z"/><path d="M7.5 3.5v11.3M12.5 5.2v11.3"/></svg>'
const ICON_TERRAIN = '<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 15.5 7.6 6.8l3.5 5.4 2.3-3.1 4.1 6.4H2.5Z"/><path d="M6.2 9.4 7.8 10.6 9.3 9.5"/></svg>'

const LIGHT_3D = {
  anchor: 'viewport',
  color: '#fff8ec',
  intensity: 0.42,
  position: [1.35, 320, 48],
}

const SKY_3D = {
  'sky-color': '#bfd7ea',
  'horizon-color': '#eef2ec',
  'fog-color': '#e8ece8',
  'sky-horizon-blend': 0.52,
  'horizon-fog-blend': 0.82,
  'fog-ground-blend': 0.88,
}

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
  let root, manifest, snapshotId
  try {
    ({ root, snapshotId } = await snapshotSession())
    manifest = await readSnapshot(root, 'manifest.json')
  } catch { return }
  const terrainFile = 'GeoTIFF/Elevation.tif', heightFile = 'GeoJSON/Building_Heights.json'
  const hasTerrain = manifest.supplemental?.terrain?.file === terrainFile || !!manifest.cartoFiles?.[terrainFile]
  const hasBuildings = manifest.supplemental?.buildingHeights?.file === heightFile
  if (!hasTerrain && !hasBuildings) return

  const dock = ensureDock()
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

  let active = false, relief = false, preference, camera, controls, prevLight, prevSky, assetPromise, terrainPromise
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

    legend.replaceChildren()
    const legendTitle = document.createElement('div')
    legendTitle.className = 'sk-terrain-title'
    legendTitle.textContent = localized('高程（米）· 等高线 25 m / 100 m',
      'Elevation (m) · 25 m / 100 m contours', '고도(m) · 등고선 25m / 100m')
    const ramp = document.createElement('div')
    ramp.className = 'sk-terrain-ramp'
    ramp.style.background = `linear-gradient(to right, ${elevationColors.map(([height, rgb]) => `rgb(${rgb.join(',')}) ${height / 10}%`).join(', ')})`
    const ticks = document.createElement('div')
    ticks.className = 'sk-terrain-ticks'
    for (const value of ['0', '500', '1000+']) {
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
      return createDemSource(dem, window.proj4, snapshotId, window.skylensRegisterProtocol)
    })().catch(error => { terrainPromise = null; throw error })
  }

  async function loadAssets() {
    const buildings = async () => {
      if (!hasBuildings) return null
      const source = map.getSource('buildings')
      const current = await source?.getData?.()
      const [footprints, heights] = await Promise.all([
        current?.type === 'FeatureCollection' ? current : readSnapshot(root, 'GeoJSON/Building_Boundary.json'),
        readSnapshot(root, heightFile),
      ])
      const matched = matchBuildingHeights(footprints, heights)
      return matched.features.length ? matched : null
    }
    const results = await Promise.allSettled([loadTerrain(), buildings()])
    const errors = results.filter(r => r.status === 'rejected').map(r => r.reason.message)
    if (errors.length) assetPromise = null
    return { terrain: results[0].value, buildings: results[1].value, errors }
  }

  function showRelief(show, source) {
    if (show && !map.getLayer(reliefId)) {
      const before = map.getStyle().layers.find(layer => layer.type !== 'background')?.id
      map.addSource(reliefId, source)
      try {
        map.addLayer({ id: reliefId, type: 'raster', source: reliefId, paint: {
          'raster-opacity': .92, 'raster-fade-duration': 180,
        } }, before)
      } catch (error) {
        map.removeSource(reliefId)
        throw error
      }
    } else if (!show && map.getLayer(reliefId)) {
      map.removeLayer(reliefId)
      map.removeSource(reliefId)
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

  function apply3DAtmosphere() {
    try {
      prevLight = map.getLight?.()
      map.setLight?.(LIGHT_3D)
    } catch {}
    try {
      prevSky = map.getSky?.()
      map.setSky?.(SKY_3D)
    } catch {}
  }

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

  function disable() {
    if (map.getTerrain()?.source === terrainId) map.setTerrain(null)
    if (map.getLayer(buildingId)) map.removeLayer(buildingId)
    if (map.getSource(buildingId)) map.removeSource(buildingId)
    if (map.getSource(terrainId)) map.removeSource(terrainId)
    restore2DAtmosphere()
    if (controls) {
      map.setMaxPitch(controls.maxPitch)
      if (!controls.dragRotate) map.dragRotate?.disable()
      if (!controls.touchPitch) map.touchPitch?.disable()
    }
    active = false
    label()
  }

  terrainButton.addEventListener('click', async () => {
    const next = !relief
    terrainButton.disabled = button.disabled = true
    status.hidden = true
    try {
      const terrain = next ? await loadTerrain() : null
      showRelief(next, terrain?.relief)
      preference = next
    } catch (error) {
      status.textContent = error.message
      status.hidden = false
    } finally { terrainButton.disabled = button.disabled = false }
  })

  button.addEventListener('click', async () => {
    button.disabled = terrainButton.disabled = true
    try {
      if (active) {
        await moveCamera(camera)
        map.jumpTo(camera)
        disable()
        if (preference === undefined && relief) showRelief(false)
        status.hidden = true
        return
      }
      status.hidden = false
      status.textContent = localized('正在读取 3D 数据…', 'Loading 3D data…', '3D 데이터 로딩 중…')
      const { terrain, buildings, errors } = await (assetPromise ??= loadAssets())
      if (!terrain && !buildings) throw new Error(errors.join(' · ') || localized('没有可用的 3D 数据', 'No usable 3D data', '사용 가능한 3D 데이터 없음'))
      camera = { pitch: map.getPitch(), bearing: map.getBearing() }
      controls = { maxPitch: map.getMaxPitch(), dragRotate: map.dragRotate?.isEnabled(),
        touchPitch: map.touchPitch?.isEnabled() }
      map.setMaxPitch(65)
      map.dragRotate?.enable()
      map.touchPitch?.enable()
      apply3DAtmosphere()
      if (terrain) {
        map.addSource(terrainId, terrain.dem)
        map.setTerrain({ source: terrainId, exaggeration: 1 })
        if (preference !== false) showRelief(true, terrain.relief)
      }
      if (buildings) {
        for (const feature of buildings.features) {
          feature.properties._commercialArea = feature.id != null &&
            map.getFeatureState({ source: 'buildings', id: feature.id }).commercialArea === true
        }
        map.addSource(buildingId, { type: 'geojson', data: buildings, maxzoom: 15 })
        const labels = map.getStyle().layers.find(layer => layer.type === 'symbol')?.id
        const color = map.getPaintProperty(flatBuildingId, 'fill-color') ?? '#edeee3'
        map.addLayer({
          id: buildingId, type: 'fill-extrusion', source: buildingId,
          filter: ['!=', ['get', '_isPark'], true],
          paint: {
            'fill-extrusion-height': ['get', 'height_m'],
            'fill-extrusion-base': 0,
            'fill-extrusion-color': extrusionColor(color),
            'fill-extrusion-vertical-gradient': true,
            'fill-extrusion-opacity': 0.94,
          },
        }, labels)
      }
      active = true
      label()
      status.hidden = !errors.length
      status.textContent = errors.join(' · ')
      await moveCamera({ pitch: 54, bearing: camera.bearing - 24 })
    } catch (error) {
      assetPromise = null
      disable()
      if (camera) map.jumpTo(camera)
      status.hidden = false
      status.textContent = error.message
    } finally { button.disabled = terrainButton.disabled = false }
  })
}

if (window.skylensMap) void init(window.skylensMap)
else window.addEventListener('skylens:map-ready', () => void init(window.skylensMap), { once: true })
