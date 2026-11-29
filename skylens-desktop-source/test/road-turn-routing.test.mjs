import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import { patchRoadTurnWorker } from '../scripts/install-road-turn-routing.mjs'

const worker = await readFile(new URL('../app/assets/routing.worker-B8mGiyHX.js', import.meta.url), 'utf8')
const junction = [0, 0]
const west = [-.004, 0], north = [0, .005], east = [.005, 0]
const line = (coordinates, Direction = 'Both', extra = {}) => ({
  type: 'Feature',
  properties: { Object: 'Road', Category: 'Small', Limit: 40, Direction, ...extra },
  geometry: { type: 'LineString', coordinates },
})
const points = [
  line([west, [-.002, 0], junction]),
  line([junction, [0, .002], north]),
  line([junction, [.001, 0], [.003, 0], east]),
]
const start = [-.003, 0], end = [0, .003]
const restrictions = [{ point: junction, blocked: [[0, 1], [0, 0]] }]

function startWorker(features, junctions, networkFeatures = features.length, traffic = undefined) {
  const inbox = []
  const self = { postMessage: message => inbox.push(structuredClone(message)) }
  const context = vm.createContext({ self, console })
  vm.runInContext(worker, context)
  const network = { type: 'FeatureCollection', features }
  if (junctions !== undefined) network.skylensRoadTurns = { schemaVersion: 1, networkFeatures, junctions }
  if (traffic !== undefined) network.skylensRoadTraffic = traffic
  const init = { datasetId: '0123456789abcdef', configVersion: 7 }
  self.onmessage({ data: { ...init, type: 'init', network } })
  assert.equal(inbox.pop().type, 'ready')
  return (origin, destination) => {
    self.onmessage({ data: { ...init, type: 'route', requestId: 1, origin, destination } })
    const result = inbox.pop()
    assert.equal(result.type, 'result')
    return result.outcome
  }
}

test('turn rules are one-way and every strategy respects the same blocked movement', () => {
  const features = [...points, line([east, north], 'Forward')]
  const route = startWorker(features, [...restrictions, { point: east, blocked: [[2, 2]] }])
  const forward = route(start, end)
  assert.equal(forward.routes.length, 3)
  for (const alternative of forward.routes) {
    assert.deepEqual(alternative.featureIds, [0, 2, 3, 1])
    assert(alternative.coordinates.every(pair => pair.length === 2))
  }
  assert.deepEqual(route(end, start).route.featureIds, [1, 0])
  assert(route(junction, end).route.distance < 335)
})

test('a curve vertex cannot be used to U-turn and bypass a prohibition', () => {
  const route = startWorker(points, restrictions)
  for (const alternative of route(start, end).routes) {
    assert(alternative.coordinates.some(segment => segment.some(point => point[0] === east[0] && point[1] === 0)))
  }
})

test('starting and ending between road vertices retains legal access to the same road', () => {
  const route = startWorker(points, restrictions)
  for (const [from, to] of [[[-.0035, 0], [-.0005, 0]], [[-.0005, 0], [-.0035, 0]]]) {
    const result = route(from, to).route
    assert.deepEqual(result.featureIds, [0])
    assert(result.distance > 330 && result.distance < 335)
  }
})

test('a banned U-turn with no legal detour returns disconnected', () => {
  const route = startWorker(points, [...restrictions, { point: east, blocked: [[2, 2]] }])
  assert.equal(route(start, end).reason, 'disconnected')
})

test('legacy and mismatched turn files keep the original path', () => {
  for (const route of [startWorker(points), startWorker(points, restrictions, points.length + 1)]) {
    assert.deepEqual(route(start, end).route.featureIds, [0, 1])
  }
  assert.equal(patchRoadTurnWorker(worker), worker)
})

test('real per-direction traffic slows only the congested direction and spares smooth high-volume highways', () => {
  const a = [0, 0], b = [0.01, 0], c = [0.005, 0.004]
  const w0 = [-0.002, 0], e0 = [0.012, 0]
  const features = [
    // 0: Direct two-way road: forward jammed (0.15), backward smooth (0.98)
    line([a, [0.005, 0], b], 'Both', { Limit: 60, Volume: 80 }),
    // 1, 2: Slightly longer smooth high-volume highway detour (Volume 1600, flow 0.98)
    line([a, c], 'Both', { Category: 'Highway', Limit: 100, Volume: 1600 }),
    line([c, b], 'Both', { Category: 'Highway', Limit: 100, Volume: 1600 }),
    // 3, 4: Unambiguous approach segments
    line([w0, a], 'Both', { Limit: 60, Volume: 50 }),
    line([b, e0], 'Both', { Limit: 60, Volume: 50 }),
  ]
  const traffic = {
    schemaVersion: 1,
    source: 'cs2:lane-flow',
    networkFeatures: features.length,
    roads: {
      '0': [0.15, 0.98],
      '1': [0.98, 0.98],
      '2': [0.98, 0.98],
      '3': [1.0, 1.0],
      '4': [1.0, 1.0],
    },
  }
  const route = startWorker(features, [], features.length, traffic)
  const forward = route([-0.001, 0], [0.011, 0])
  const fastestFwd = forward.routes.find(r => r.strategy === 'fastest')
  const shortestFwd = forward.routes.find(r => r.strategy === 'shortest')
  const avoidFwd = forward.routes.find(r => r.strategy === 'avoid-traffic')
  // Forward direction on road 0 is heavily jammed, so fastest & avoid-traffic detour via smooth highway [1, 2]
  assert.deepEqual(fastestFwd.featureIds, [3, 1, 2, 4])
  assert.deepEqual(avoidFwd.featureIds, [3, 1, 2, 4])
  assert.deepEqual(shortestFwd.featureIds, [3, 0, 4])
  assert(shortestFwd.seconds > fastestFwd.seconds * 3)
  assert(fastestFwd.trafficDelay < fastestFwd.seconds * 0.05)

  // Reverse direction on road 0 is smooth (0.98), so backward route stays fast without false delay
  const backward = route([0.011, 0], [-0.001, 0])
  const shortestBwd = backward.routes.find(r => r.strategy === 'shortest')
  assert.deepEqual(shortestBwd.featureIds, [4, 0, 3])
  assert(shortestBwd.seconds * 4 < shortestFwd.seconds)
})

test('same-segment real traffic respects travel direction', () => {
  const features = [line([[0, 0], [0.01, 0]], 'Both', { Limit: 50, Volume: 50 })]
  const traffic = {
    schemaVersion: 1,
    networkFeatures: 1,
    roads: { '0': [0.2, 1.0] },
  }
  const route = startWorker(features, undefined, 1, traffic)
  const fwd = route([0.002, 0], [0.008, 0]).route
  const bwd = route([0.008, 0], [0.002, 0]).route
  assert(Math.abs(fwd.seconds / bwd.seconds - 5) < 0.05)
})

test('unlisted degree-2 highway segment joint cannot invent a mid-road U-turn', () => {
  // Highway runs south -> merge -> midJoint -> northEnd (dead-end turnaround).
  // Southbound off-ramp branches east from merge; northbound highway cannot turn onto ramp.
  // midJoint is a smooth degree-2 joint omitted from Road_Turns.json; router must NOT U-turn there!
  const south = [0, -0.005], merge = [0, 0], midJoint = [0, 0.003], northEnd = [0, 0.008]
  const rampEnd = [0.004, -0.001]
  const features = [
    line([south, merge], 'Both', { Category: 'Highway', Limit: 100 }),    // 0: south highway
    line([merge, midJoint], 'Both', { Category: 'Highway', Limit: 100 }), // 1: north highway seg 1
    line([midJoint, northEnd], 'Both', { Category: 'Highway', Limit: 100 }), // 2: north highway seg 2
    line([merge, rampEnd], 'Forward', { Category: 'Highway', Limit: 60 }), // 3: southbound off-ramp
  ]
  const junctions = [
    // At merge: arriving northbound on 0 cannot take southbound ramp 3 or U-turn onto 0;
    // arriving southbound on 1 CAN take ramp 3 (and cannot U-turn onto 1).
    { point: merge, blocked: [[0, 3], [0, 0], [1, 1]] },
    // Notice midJoint is intentionally NOT listed in junctions!
  ]
  const route = startWorker(features, junctions)
  const result = route([0, -0.004], [0.0035, -0.000875]).route
  // Must go all the way to northEnd (degree-1 dead-end) instead of U-turning at midJoint!
  assert.deepEqual(result.featureIds, [0, 1, 2, 3])
  assert(result.coordinates.some(segment => segment.some(point => point[0] === northEnd[0] && point[1] === northEnd[1])))
  assert(result.distance > 2000)
})
