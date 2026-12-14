import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readZoningSummary } from '../web-export/snapshot-economy.mjs'
import { trafficFeatures, trafficLayers } from '../web-export/snapshot-traffic.mjs'
import { exportStyle } from '../web-export/export-model.mjs'
import { readFile } from 'node:fs/promises'

const line = (Object, Direction) => ({ properties: { Object, Direction },
  geometry: { type: 'LineString', coordinates: [[0, 0], [.1, .2]] } })

test('拥堵图按原始下标匹配双向路段，缺失值与零速度分开处理', () => {
  const network = { features: [line('Track', 'Both'), line('Pathway, Road', 'Both'),
    line('Road', 'Backward'), line('Road', 'Forward'), line('Road', 'None')] }
  const flow = { schemaVersion: 1, networkFeatures: 5,
    roads: { 1: [1, 0], 2: [null, .65], 4: [0, 0] } }
  const original = structuredClone(network)
  const traffic = trafficFeatures(network, flow)
  assert.deepEqual(network, original)
  assert.equal(traffic.features.length, 3)
  assert.deepEqual(traffic.features.map(f => f.properties.slow), [0, 2, 4])
  assert.equal(traffic.features[0].properties.forward, 3)
  assert.equal(traffic.features[0].properties.backward, 0)
  assert.equal(traffic.features[1].properties.split, false)
  assert.equal(trafficFeatures(network, { ...flow, networkFeatures: 4 }), null)
  assert.equal(trafficFeatures(network, { ...flow, roads: {} }), null)
  assert.equal(trafficFeatures(network, null), null)
})

test('路况可单独导出，放大后双向分离，关闭时不残留路况图层或数据源', () => {
  const layers = trafficLayers()
  assert.equal(layers[0].maxzoom, layers[2].minzoom)
  assert.equal(layers[2].paint['line-offset'].at(-1), -layers[3].paint['line-offset'].at(-1))
  const style = {version: 8, sources: { 'skylens-traffic': {type: 'geojson', data: {}} }, layers}
  const render = groups => exportStyle(style, { groups, routeKeys: [] }, 'http://localhost/')
  assert.equal(render(['traffic']).layers.length, 4)
  assert.equal(render(['roads']).layers.length, 0)
  assert.equal(render(['roads']).sources['skylens-traffic'], undefined)
})

test('分区汇总只接受与分区文件条数和网格面积一致的清单，缺失时回退', () => {
  const zoningSummary = { totalFeatures: 100, cellMeters: 8,
    groups: [{ label: 'Office · Low', features: 100, areaKm2: .0064 }] }
  const manifest = { files: { 'Zoning_Boundary.json': {features:100} }, zoningSummary }
  assert.equal(readZoningSummary(manifest), zoningSummary)
  assert.equal(readZoningSummary({}), null)
  zoningSummary.totalFeatures = 99
  assert.equal(readZoningSummary(manifest), null)
  zoningSummary.totalFeatures = 100
  zoningSummary.groups[0].areaKm2 = -3
  assert.equal(readZoningSummary(manifest), null)
})

test('桌面、手机、模组中的导出与路况代码同步，游戏端不引入 mjs', async () => {
  const load = async path => (await readFile(new URL(path, import.meta.url), 'utf8')).replaceAll('\r\n','\n')
  for (const file of ['export-renderer.mjs', 'snapshot-traffic.mjs', 'snapshot-3d.mjs', 'export.css', 'export-ui.mjs', 'export-model.mjs', 'snapshot-economy.mjs']) {
    const src = await load('../web-export/' + file)
    assert.equal(await load('../app/export/' + file), src)
    assert.equal(await load('../../skylens-mobile-android-source/app/src/main/assets/web/export/' + file), src)
    assert.equal(await load('../../skylens-atlas-mod/web/export/' + file.replace('.mjs','.js')), src.replaceAll('.mjs\'','.js\''))
  }
})
