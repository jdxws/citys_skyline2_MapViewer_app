import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import { matchBuildingHeights } from '../web-export/snapshot-buildings.mjs'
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
