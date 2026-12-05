import test from 'node:test'
import assert from 'node:assert/strict'
import {
  clampPitch,
  normalizeBearing,
  isEditableTarget,
  computeKeyboardStep,
  computeTapDelta,
} from '../web-export/camera-controls.mjs'
import {
  simplifyPolyline3D,
  triangulateRing,
  buildElevatedRoadGeometry,
  buildHighDetailElevatedRoadGeometry,
  multiplyMatrixTranslate,
} from '../web-export/snapshot-roads-3d.mjs'
import { exportStyle, GROUPS } from '../web-export/export-model.mjs'

test('keyboard camera controls: WASD pan, diagonal normalization, QE rotate, RF pitch, and Shift boost', () => {
  const w = computeKeyboardStep(new Set(['KeyW']), 0.05)
  assert.equal(w.dx, 0)
  assert.ok(w.dy < 0, 'W should pan upward (negative screen dy)')

  const s = computeKeyboardStep(new Set(['KeyS']), 0.05)
  assert.ok(s.dy > 0, 'S should pan downward (positive screen dy)')
  assert.equal(Math.round(w.dy + s.dy), 0)

  const a = computeKeyboardStep(new Set(['KeyA']), 0.05)
  const d = computeKeyboardStep(new Set(['KeyD']), 0.05)
  assert.ok(a.dx < 0 && d.dx > 0)

  const diag = computeKeyboardStep(new Set(['KeyW', 'KeyD']), 0.05)
  assert.ok(Math.abs(Math.hypot(diag.dx, diag.dy) - Math.abs(w.dy)) < 1e-6, 'Diagonal pan must stay normalized')

  const q = computeKeyboardStep(new Set(['KeyQ']), 0.05)
  const e = computeKeyboardStep(new Set(['KeyE']), 0.05)
  assert.ok(q.dBearing < 0 && e.dBearing > 0 && Math.abs(q.dBearing + e.dBearing) < 1e-9)

  // R/F pitch ignored in 2D (maxPitch = 0), active in 3D (maxPitch = 75)
  const r2d = computeKeyboardStep(new Set(['KeyR']), 0.05, { maxPitch: 0 })
  assert.equal(r2d.dPitch, 0)
  assert.equal(r2d.active, false)

  const r3d = computeKeyboardStep(new Set(['KeyR']), 0.05, { maxPitch: 75 })
  const f3d = computeKeyboardStep(new Set(['KeyF']), 0.05, { maxPitch: 75 })
  assert.ok(r3d.dPitch > 0 && f3d.dPitch < 0)

  const boosted = computeKeyboardStep(new Set(['KeyW', 'KeyE']), 0.05, { maxPitch: 75, shiftKey: true })
  assert.ok(Math.abs(boosted.dy) > Math.abs(w.dy) * 1.5)
  assert.ok(boosted.dBearing > e.dBearing * 1.5)
})

test('camera guards: pitch clamping, bearing normalization, and editable target blocking', () => {
  assert.equal(clampPitch(-10, 75), 0)
  assert.equal(clampPitch(90, 75), 75)
  assert.equal(clampPitch(40, 0), 0)

  assert.equal(normalizeBearing(190), -170)
  assert.equal(normalizeBearing(-190), 170)
  assert.equal(normalizeBearing(-180), 180)

  assert.equal(isEditableTarget({ tagName: 'INPUT' }), true)
  assert.equal(isEditableTarget({ tagName: 'textarea' }), true)
  assert.equal(isEditableTarget({ tagName: 'DIV', isContentEditable: true }), true)
  assert.equal(isEditableTarget({ tagName: 'DIV', closest: sel => sel.includes('dialog[open]') ? {} : null }), true)
  assert.equal(isEditableTarget({ tagName: 'CANVAS', isContentEditable: false, closest: () => null }), false)
})

test('3D road simplification preserves endpoints and vertical slope bends', () => {
  const straight = [
    [0, 0, 10],
    [10, 0, 10],
    [20, 0, 10],
    [30, 0, 10],
  ]
  const simplified = simplifyPolyline3D(straight, 0.75, 0.25)
  assert.equal(simplified.length, 2)
  assert.deepEqual(simplified[0], [0, 0, 10])
  assert.deepEqual(simplified[1], [30, 0, 10])

  const crest = [
    [0, 0, 10],
    [15, 0, 14],
    [30, 0, 10],
  ]
  const simplifiedCrest = simplifyPolyline3D(crest, 0.75, 0.25)
  assert.equal(simplifiedCrest.length, 3, 'Vertical bridge crest must not be collapsed')
})

test('buildElevatedRoadGeometry generates valid 3D meshes, piers, and group buckets', () => {
  const network = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { Object: 'Road', Form: 'Elevated', Category: 'Highway', Width: 20 },
        geometry: {
          type: 'LineString',
          coordinates: [
            [0.000, 0.000, 112],
            [0.0005, 0.000, 115],
            [0.001, 0.000, 112],
          ],
        },
      },
      {
        type: 'Feature',
        properties: { Object: 'Track', Form: 'Elevated', Category: 'Subway', Width: 11 },
        geometry: {
          type: 'LineString',
          coordinates: [
            [0.000, 0.0005, 110],
            [0.0008, 0.0005, 110],
          ],
        },
      },
      {
        type: 'Feature',
        properties: { Object: 'Pathway', Form: 'Elevated', Category: 'Pathway', Width: 4 },
        geometry: {
          type: 'LineString',
          coordinates: [
            [0.000, 0.001, 107],
            [0.0004, 0.001, 107],
          ],
        },
      },
      {
        type: 'Feature',
        properties: { Object: 'Road', Form: 'Normal', Category: 'Highway', Width: 20 },
        geometry: {
          type: 'LineString',
          coordinates: [[0, 0, 100], [0.001, 0, 100]],
        },
      },
    ],
  }

  const geo = buildElevatedRoadGeometry(network, () => 100)
  assert.ok(geo, 'Expected 3D road geometry')
  assert.equal(geo.builtSegments, 3, 'Should build only Elevated segments, skipping Normal ground roads')
  assert.ok(geo.groups.roads.length >= 1)
  assert.ok(geo.groups.tracks.length >= 1)
  assert.ok(geo.groups.pathways.length >= 1)

  for (const chunks of Object.values(geo.groups)) {
    for (const ch of chunks) {
      assert.ok(ch.vertexCount > 0 && ch.vertexCount <= 65535)
      assert.ok(ch.triangleCount > 0)
      for (let i = 0; i < ch.vertices.length; i++) {
        assert.ok(Number.isFinite(ch.vertices[i]), `Non-finite vertex float at ${i}`)
      }
      for (let i = 0; i < ch.indices.length; i++) {
        assert.ok(ch.indices[i] < ch.vertexCount, 'Index out of vertex bounds')
      }
    }
  }

  // Verify RTC matrix translation pre-multiplication matches identity * Translate(tx, ty, 0)
  const id = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
  const translated = multiplyMatrixTranslate(id, geo.originX, geo.originY, 0)
  assert.ok(Math.abs(translated[12] - geo.originX) < 1e-6)
  assert.ok(Math.abs(translated[13] - geo.originY) < 1e-6)
})

test('exportStyle strips custom WebGL layers and restores 2D elevated road opacity for flat exports', () => {
  const liveStyle = {
    version: 8,
    sources: { network: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } } },
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': '#e8ece8' } },
      { id: 'road-line', type: 'line', source: 'network', paint: { 'line-color': '#ffd54f' } },
      { id: 'road-elevated-line', type: 'line', source: 'network', paint: { 'line-color': '#ffd54f', 'line-opacity': 0 } },
      { id: 'road-direction-arrows-1', type: 'symbol', source: 'network', paint: { 'icon-opacity': 0 } },
      { id: 'skylens-3d-roads', type: 'custom' },
    ],
  }

  const flat = exportStyle(liveStyle, { groups: GROUPS, routeKeys: [], perspective: false }, 'http://127.0.0.1/')
  assert.equal(flat.layers.some(l => l.type === 'custom'), false, 'Custom WebGL layer must be excluded from serialized style')
  const elev = flat.layers.find(l => l.id === 'road-elevated-line')
  assert.equal(elev.paint['line-opacity'], undefined, '2D export must restore elevated road opacity')
  const arrows = flat.layers.find(l => l.id === 'road-direction-arrows-1')
  assert.equal(arrows.paint['icon-opacity'], undefined, '2D export must restore elevated arrow opacity')

  const persp = exportStyle(liveStyle, { groups: GROUPS, routeKeys: [], perspective: true }, 'http://127.0.0.1/')
  assert.equal(persp.layers.some(l => l.type === 'custom'), false, '3D export attaches custom layer live after load')
  const perspElev = persp.layers.find(l => l.id === 'road-elevated-line')
  assert.equal(perspElev.paint['line-opacity'], 0, '3D export keeps flat elevated line hidden under 3D road mesh')
})

test('tap deltas for Q/E/R/F and concave polygon triangulation + high-detail 3D roads', () => {
  const qTap = computeTapDelta('KeyQ')
  const eTap = computeTapDelta('KeyE')
  assert.equal(qTap.dBearing, -15)
  assert.equal(eTap.dBearing, 15)
  assert.equal(computeTapDelta('KeyR', { maxPitch: 0 }).dPitch, 0)
  assert.equal(computeTapDelta('KeyR', { maxPitch: 75 }).dPitch, 8)
  assert.equal(computeTapDelta('KeyF', { maxPitch: 75 }).dPitch, -8)

  // Concave L-shape polygon (6 vertices -> 4 triangles)
  const lShape = [[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10]]
  const tris = triangulateRing(lShape)
  assert.equal(tris.length, 4 * 3)

  const boundary = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { Object: 'Road', Form: 'Elevated', Category: 'Highway', Width: 20 },
        geometry: {
          type: 'Polygon',
          coordinates: [[
            [0.0000, 0.0000, 114],
            [0.0008, 0.0000, 115],
            [0.0008, 0.0002, 115],
            [0.0000, 0.0002, 114],
            [0.0000, 0.0000, 114],
          ]],
        },
      },
      {
        type: 'Feature',
        properties: { Object: 'Road', Form: 'Normal', Category: 'Highway', Width: 20 },
        geometry: {
          type: 'Polygon',
          coordinates: [[
            [0.0000, 0.0010, 100],
            [0.0008, 0.0010, 100],
            [0.0008, 0.0012, 100],
            [0.0000, 0.0012, 100],
            [0.0000, 0.0010, 100],
          ]],
        },
      },
    ],
  }
  const centerlines = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { Object: 'Road', Form: 'Elevated', Category: 'Highway', Width: 20 },
        geometry: { type: 'LineString', coordinates: [[0.0000, 0.0001, 114], [0.0008, 0.0001, 115]] },
      },
    ],
  }

  const hd = buildHighDetailElevatedRoadGeometry(boundary, centerlines, () => 100)
  assert.ok(hd)
  assert.equal(hd.mode, 'high-detail')
  assert.equal(hd.builtSegments, 1)
  assert.ok(hd.totalTriangles > 10)
  for (const ch of hd.groups.roads) {
    for (let i = 0; i < ch.vertices.length; i++) assert.ok(Number.isFinite(ch.vertices[i]))
    for (let i = 0; i < ch.indices.length; i++) assert.ok(ch.indices[i] < ch.vertexCount)
  }

  // Verify 2D export restores network-boundary-fill filter
  const hdStyle = {
    version: 8,
    sources: { 'network-boundary': { type: 'geojson', data: { type: 'FeatureCollection', features: [] } } },
    layers: [
      { id: 'background', type: 'background', paint: {} },
      { id: 'network-boundary-fill', type: 'fill', source: 'network-boundary', filter: ['all', ['!=', ['get', 'Form'], 'Elevated'], ['!=', ['get', 'Form'], 'Tunnel']] },
    ],
  }
  const flatHd = exportStyle(hdStyle, { groups: GROUPS, routeKeys: [], perspective: false }, 'http://127.0.0.1/')
  assert.equal(flatHd.layers.find(l => l.id === 'network-boundary-fill').filter, undefined)
})

test('3D tunnels use true world elevation without terrain clamping and only place portals at mountain entrances', () => {
  const mountainNetwork = {
    type: 'FeatureCollection',
    features: [
      // Surface highway approaching mountain foot
      {
        type: 'Feature',
        properties: { Object: 'Road', Form: 'Normal', Category: 'Highway', Width: 16 },
        geometry: { type: 'LineString', coordinates: [[0.000, 0.000, 420], [0.001, 0.000, 420]] },
      },
      // Mountain tunnel at constant 420m under a 700m mountain
      {
        type: 'Feature',
        properties: { Object: 'Road', Form: 'Tunnel', Category: 'Highway', Width: 16 },
        geometry: { type: 'LineString', coordinates: [[0.001, 0.000, 420], [0.003, 0.000, 420], [0.005, 0.000, 420]] },
      },
      // Surface highway exiting mountain far side
      {
        type: 'Feature',
        properties: { Object: 'Road', Form: 'Normal', Category: 'Highway', Width: 16 },
        geometry: { type: 'LineString', coordinates: [[0.005, 0.000, 420], [0.006, 0.000, 420]] },
      },
      // Flat-city underground tunnel (no mountain above it) -> must NOT create portals
      {
        type: 'Feature',
        properties: { Object: 'Road', Form: 'Normal', Category: 'Medium', Width: 12 },
        geometry: { type: 'LineString', coordinates: [[0.000, 0.010, 400], [0.001, 0.010, 400]] },
      },
      {
        type: 'Feature',
        properties: { Object: 'Road', Form: 'Tunnel', Category: 'Medium', Width: 12 },
        geometry: { type: 'LineString', coordinates: [[0.001, 0.010, 385], [0.003, 0.010, 385]] },
      },
    ],
  }

  // Mountain rises to 700m at lng=0.003, lat=0; flat 400m everywhere at lat=0.010
  const sampleMountainZ = (lng, lat) => {
    if (lat > 0.005) return 400
    const distFromPeak = Math.abs(lng - 0.003) / 0.002
    return distFromPeak >= 1 ? 420 : 420 + 280 * (1 - distFromPeak)
  }

  const geo = buildElevatedRoadGeometry(mountainNetwork, sampleMountainZ)
  assert.ok(geo)
  assert.equal(geo.builtSegments, 0)
  assert.equal(geo.builtTunnels, 2)
  assert.equal(geo.builtPortals, 2, 'Only the two mountain tunnel mouths should get 3D portals, not the flat underground tunnel')

  // Verify buried tunnel vertices stay at true ~420m / 385m elevation rather than clamped to 700m peak
  const mercPerM = 1 / (40075016.68557849 * Math.cos(geo.originLat * Math.PI / 180))
  let minZ = Infinity, maxZ = -Infinity
  for (const ch of geo.groups.roads) {
    for (let i = 2; i < ch.vertices.length; i += 9) {
      const zm = ch.vertices[i] / mercPerM
      if (zm < minZ) minZ = zm
      if (zm > maxZ) maxZ = zm
    }
  }
  assert.ok(minZ < 390, `Expected underground tunnel vertices near 385m, got minZ=${minZ}`)
  assert.ok(maxZ < 440, `Tunnel geometry must stay near true 420m height (never lifted to 700m peak), got maxZ=${maxZ}`)

  // Verify exportStyle restores 3D tunnel filters & arrow opacity in 2D export while keeping them hidden in 3D export
  const tunnelStyle = {
    version: 8,
    sources: { network: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } } },
    layers: [
      { id: 'background', type: 'background', paint: {} },
      { id: 'road-tunnel-line', type: 'line', source: 'network', filter: ['all', ['==', ['get', 'Form'], 'Tunnel'], ['!=', ['get', 'Form'], 'Tunnel']], paint: { 'line-opacity': 0.65 } },
      { id: 'road-name-label', type: 'symbol', source: 'network', filter: ['all', ['has', 'Name'], ['!=', ['get', 'Form'], 'Tunnel']], layout: { 'text-field': ['get', 'Name'] } },
      { id: 'road-direction-arrows-tunnel', type: 'symbol', source: 'network', paint: { 'icon-opacity': 0 } },
    ],
  }
  const flatOut = exportStyle(tunnelStyle, { groups: GROUPS, routeKeys: [], perspective: false }, 'http://127.0.0.1/')
  assert.deepEqual(flatOut.layers.find(l => l.id === 'road-tunnel-line').filter, ['==', ['get', 'Form'], 'Tunnel'])
  assert.equal(flatOut.layers.find(l => l.id === 'road-tunnel-line').paint['line-opacity'], 0.65)
  assert.deepEqual(flatOut.layers.find(l => l.id === 'road-name-label').filter, ['has', 'Name'])
  assert.equal(flatOut.layers.find(l => l.id === 'road-direction-arrows-tunnel').paint['icon-opacity'], undefined)

  const perspOut = exportStyle(tunnelStyle, { groups: GROUPS, routeKeys: [], perspective: true }, 'http://127.0.0.1/')
  assert.equal(perspOut.layers.find(l => l.id === 'road-tunnel-line').filter.length, 3)
  assert.equal(perspOut.layers.find(l => l.id === 'road-direction-arrows-tunnel').paint['icon-opacity'], 0)
})
