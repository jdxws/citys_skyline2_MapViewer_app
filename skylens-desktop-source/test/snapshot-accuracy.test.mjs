import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { matchBuildingHeights, sanitizeExtrusionHeight } from '../web-export/snapshot-buildings.mjs'
import { computeTerrainStats, contourStepsForSpan, readTerrainTiff, terrainPalette } from '../web-export/snapshot-terrain.mjs'
import { sampleElevationProfile, renderElevationProfileSvg } from '../web-export/atlas-geo.mjs'
import { buildChoroplethData } from '../web-export/atlas-choropleth.mjs'
import { buildDemoCityZip } from '../../skylens-web/scripts/build-demo-city.mjs'
import { roadMeshGroups } from '../web-export/export-renderer.mjs'
import { GROUPS } from '../web-export/export-model.mjs'

const lot = id => ({
  id: 'lot-' + id, properties: { entity_index: id, Category: 'Commercial' },
  geometry: { type: 'Polygon', coordinates: [[[0, 0], [.001, 0], [.001, .001], [0, .001], [0, 0]]] },
})
const height = (id, meters) => ({
  properties: { entity_index: id, height_m: meters },
  geometry: { type: 'Point', coordinates: [.0004, .0004] },
})
const match = (lots, points) => matchBuildingHeights({ features: lots }, { features: points }).features

test('snapshot identities disambiguate overlapping lots without guessing unmatched heights', () => {
  const result = match([lot(2), lot(1)], [height(1, 100), height(2, 80), height(3, 49)])
  assert.deepEqual(result.map(f => [f.id, f.properties.height_m]), [['lot-1', 100], ['lot-2', 80]])
  assert.equal(result[0].properties.Category, 'Commercial')
  assert.equal(match([lot(1), lot(1)], [height(1, 6)]).length, 0)
  assert.equal(match([lot(1)], [height(1, 6), height(1, 8)]).length, 0)
  assert.equal(match([lot(1)], [height(2, 9)]).length, 0)
})

test('legacy height files still use geometry with ambiguous overlaps excluded', () => {
  assert.equal(match([lot(undefined)], [height(31, 7)])[0].properties.height_m, 7)
  assert.equal(match([lot(undefined), lot(undefined)], [height(31, 7)]).length, 0)
})

test('3D export includes elevated paths when selected alone or with all layers', () => {
  assert.deepEqual([...roadMeshGroups(['paths'])], ['pathways'])
  assert.deepEqual([...roadMeshGroups(GROUPS)], ['roads', 'tracks', 'pathways'])
  assert.equal(roadMeshGroups(['roads', 'tracks']).has('pathways'), false)
  assert.equal(roadMeshGroups(['terrain']).size, 0)
})

test('district totals and per-company averages never sum averages or infer legacy totals', async () => {
  const source = await readFile(new URL('../app/insights.js', import.meta.url), 'utf8')
  const context = vm.createContext({ document: { readyState: 'loading', addEventListener() {} } })
  vm.runInContext(source.replace('  function profitSummary(', '  globalThis.summary = profitSummary; function profitSummary('), context)
  const rows = [{ ProfitTotal: 300, Company: 3, Profit: 100 }, { ProfitTotal: -60, Company: 1, Profit: -60 }]
  const result = context.summary(rows)
  assert.equal(result.total, 240)
  assert.equal(result.average, 60)
  assert.equal(context.summary([{ Profit: 42, Company: 5 }]), null)
  assert.equal(context.summary([{ ProfitTotal: 0, Company: 0 }]).average, null)
  assert.equal(context.summary([{ ProfitTotal: 3200000000, Company: 1 }]).total, 3200000000)
})

test('3D building height sanitizer excludes airfields/extractors, caps giant yards, and preserves skyscrapers', () => {
  const rect = (wDeg, hDeg) => ({ type: 'Polygon', coordinates: [[[0, 0], [wDeg, 0], [wDeg, hDeg], [0, hDeg], [0, 0]]] })
  // Regular 100m office tower (~10,000 m²) stays untouched
  assert.equal(sanitizeExtrusionHeight({ Object: 'Building', Category: 'Property', Zoning: 'Office' }, rect(0.0009, 0.0009), 345), 345)
  // Open-pit quarry / extractor excluded completely
  assert.equal(sanitizeExtrusionHeight({ Object: 'Building', Category: 'Extractor', Zoning: 'None' }, rect(0.002, 0.002), 140), 0)
  // Massive international airport lot (~1.3 km²) excluded so runways remain visible
  assert.equal(sanitizeExtrusionHeight({ Object: 'Building', Asset: 'Aurora International Airport', Category: 'Public, Transportation', Zoning: 'None' }, rect(0.011, 0.011), 105), 0)
  // Large 19-hectare nuclear power campus capped so cooling tower does not extrude whole fence
  assert.equal(sanitizeExtrusionHeight({ Object: 'Building', Category: 'Public, Power', Zoning: 'None' }, rect(0.004, 0.004), 160), 26)
  // Large 6-hectare industrial yard capped
  assert.equal(sanitizeExtrusionHeight({ Object: 'Building', Category: 'Property', Zoning: 'Industrial' }, rect(0.0025, 0.0025), 97), 28)
})

test('terrain stats adapt elevation range and contour intervals per city and expose 3 distinct palettes', () => {
  const highCityTiff = {
    corners: [[0, 1000], [1000, 1000], [1000, 0], [0, 0]],
    sample: (e, n) => 340 + (e / 1000) * 1220,
  }
  const stats = computeTerrainStats(highCityTiff, 32)
  assert.ok(stats.lo >= 340 && stats.lo <= 380)
  assert.ok(stats.hi >= 1500 && stats.hi <= 1570)
  assert.deepEqual(contourStepsForSpan(1220), { minor: 50, major: 200 })
  assert.deepEqual(contourStepsForSpan(60), { minor: 5, major: 25 })
  assert.notDeepEqual(terrainPalette('dark').stops, terrainPalette('standard').stops)
  assert.notDeepEqual(terrainPalette('simple').stops, terrainPalette('standard').stops)
  assert.ok(terrainPalette('dark').stops[0][1][0] < 40, 'Dark terrain lowland must stay dark')
})

test('elevation profile computes ascent, descent, max grade and renders clean SVG', () => {
  const sample = (lon) => 100 + Math.max(0, (lon - 3.0) * 111320 * 0.08) // 8% grade eastward
  const profile = sampleElevationProfile([[3.0, 0], [3.005, 0], [3.008, 0]], sample, 40)
  assert.ok(profile)
  assert.ok(profile.totalDist > 800)
  assert.ok(profile.ascent > 60)
  assert.ok(profile.maxGradePct > 7 && profile.maxGradePct < 9)
  const svg = renderElevationProfileSvg(profile, { dark: true })
  assert.match(svg, /^<svg /)
  assert.doesNotMatch(svg, /NaN|undefined/)
})

test('district choropleth maps metrics to 5-step colors and skips ambiguous names', () => {
  const areas = {
    features: [
      { properties: { Object: 'District', Name: 'Alpha' }, geometry: { type: 'Polygon', coordinates: [[[0,0],[1,0],[1,1],[0,1],[0,0]]] } },
      { properties: { Object: 'District', Name: 'Beta' }, geometry: { type: 'Polygon', coordinates: [[[1,0],[2,0],[2,1],[1,1],[1,0]]] } },
      { properties: { Object: 'District', Name: 'Gamma' }, geometry: { type: 'Polygon', coordinates: [[[2,0],[3,0],[3,1],[2,1],[2,0]]] } },
    ],
  }
  const rows = [
    { name: 'Alpha', density: 1200 },
    { name: 'Beta', density: 6800 },
    { name: 'Gamma', density: null },
  ]
  const res = buildChoroplethData(areas, rows, 'density', { dark: false, unit: '/km²' })
  assert.equal(res.count, 2)
  assert.equal(res.collection.features[0].properties._choroBin, 0)
  assert.equal(res.collection.features[1].properties._choroBin, 4)
  assert.equal(res.collection.features[2].properties._choroBin, -1)
})

test('procedural Harborview Demo City ZIP passes AtlasZip validation with valid GeoTIFF, traffic and districts', async () => {
  const demo = buildDemoCityZip()
  assert.ok(demo.zip.length > 20_000 && demo.zip.length < 300_000, `Unexpected demo zip size: ${demo.zip.length}`)
  const archiveSrc = await readFile(new URL('../../skylens-web/src/archive.js', import.meta.url), 'utf8')
  const ctx = vm.createContext({
    Uint32Array, Uint8Array, DataView, TextDecoder, Blob, Response, Error, Map, Set, Number, Math, String, Object, Array,
    DecompressionStream, TransformStream, WritableStream, performance,
  })
  ctx.globalThis = ctx
  vm.runInContext(archiveSrc, ctx)
  const file = new Blob([demo.zip], { type: 'application/zip' })
  file.name = 'Harborview-Demo.zip'
  const inspected = await ctx.AtlasZip.inspect(file)
  assert.equal(inspected.meta.id, demo.datasetId)
  assert.equal(inspected.meta.cityName, '海湾新城 · Harborview')
  assert.equal(inspected.meta.terrain, true)
  assert.equal(inspected.meta.traffic, true)
  assert.equal(inspected.meta.height, true)
  const mapFiles = new Map(inspected.payload)
  const city = await new Response(ctx.AtlasZip.decode(mapFiles.get('manifest.json'))).json()
  assert.ok(Number.isInteger(city.rasters.water.waterPixels) && city.rasters.water.waterPixels>0)
  const elevBuf = await new Response(ctx.AtlasZip.decode(mapFiles.get('GeoTIFF/Elevation.tif'))).arrayBuffer()
  const tiff = readTerrainTiff(elevBuf)
  const stats = computeTerrainStats(tiff, 32)
  assert.ok(stats.max - stats.min > 200, `Expected scenic mountain relief, got span=${stats.max - stats.min}`)
})
