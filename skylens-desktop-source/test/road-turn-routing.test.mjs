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
  assert.deepEqual(forward.routes.map(r=>r.strategy),['fastest','shortest','avoid-traffic','highway','few-turns'])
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

test('a closed ring permits circulating before returning along the same arm', () => {
  const contact = [0, .003], far = [0, .005], merge = [0, 0]
  const branch = [.005, 0], origin = [0, -.005]
  const features = [
    line([origin, merge]), line([merge, contact]), line([merge, branch], 'Forward'),
    line([[.001, .004], far, [-.001, .004], contact, [.001, .004]], 'Forward'),
  ]
  const route = startWorker(features, [
    { point: merge, blocked: [[0, 2], [0, 0], [1, 1]] },
    { point: contact, blocked: [[1, 1]] },
  ])
  for (const path of route([0, -.004], [.004, 0]).routes) {
    assert(path.featureIds.includes(3))
    assert(path.coordinates.some(pair => pair.some(([x, y]) => x === far[0] && y === far[1])))
  }
})

test('a road explicitly closed to private cars stays available on foot', () => {
  const self = { postMessage() {} }
  const context = vm.createContext({ self, console })
  vm.runInContext(worker.replace('class et{', 'class et{ static { globalThis.Graph = this }'), context)
  const network = { features: [line([[0, 0], [.002, 0]], 'None')] }
  assert.equal(new context.Graph('vehicle', network).segments.length, 0)
  assert.equal(new context.Graph('walk', network).segments[0].direction, 'Both')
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

test('3D duplicate XY slope vertices do not sever tunnels or highway approaches', () => {
  const a = [0, 0, 410], b = [0.002, 0, 405], c = [0.005, 0, 395], d = [0.008, 0, 405]
  const features = [
    // Approach with consecutive identical XY differing only in elevation Z (Carto 9-decimal rounding on slopes)
    line([a, [0, 0, 409.5], [0.001, 0, 407], b], 'Both', { Form: 'Elevated', Category: 'Highway', Limit: 100 }),
    // Tunnel segment with duplicate XY vertex mid-polyline
    line([b, [0.0035, 0, 398], [0.0035, 0, 397.8], c], 'Both', { Form: 'Tunnel', Category: 'Highway', Limit: 100 }),
    // Exit ramp
    line([c, [0.0065, 0, 400], d, [0.008, 0, 405.2]], 'Both', { Form: 'Normal', Category: 'Highway', Limit: 100 }),
  ]
  const route = startWorker(features, [])
  const result = route([0.0005, 0], [0.0075, 0]).route
  assert.deepEqual(result.featureIds, [0, 1, 2])
})

test('surface traffic lights do not snap onto underground tunnels', () => {
  const inbox = []
  const self = { postMessage: message => inbox.push(structuredClone(message)) }
  const context = vm.createContext({ self, console })
  vm.runInContext(worker, context)
  const features = [
    line([[0, 0, 380], [0.005, 0, 380], [0.01, 0, 380]], 'Both', { Form: 'Tunnel', Category: 'Highway', Limit: 100 }),
    line([[0.005, -0.002, 410], [0.005, 0, 410], [0.005, 0.002, 410]], 'Both', { Form: 'Normal', Category: 'Small', Limit: 40 }),
  ]
  const init = { datasetId: '0123456789abcdef', configVersion: 7 }
  self.onmessage({ data: { ...init, type: 'init', network: { type: 'FeatureCollection', features } } })
  assert.equal(inbox.pop().type, 'ready')
  const pois = {
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [0.005, 0] },
      properties: { Object: 'POIPublic', Category: 'TrafficLight', Name: 'Surface Signal' },
    }],
  }
  self.onmessage({ data: { ...init, type: 'transit-data', pois, routes: { type: 'FeatureCollection', features: [] } } })
  assert.equal(inbox.pop().type, 'transit-ready')
  self.onmessage({ data: { ...init, type: 'route', requestId: 2, origin: [0.001, 0], destination: [0.009, 0] } })
  const outcome = inbox.pop().outcome
  assert.deepEqual(outcome.route.featureIds, [0])
  assert.equal(outcome.route.signalPenalty, 0)
})

test('large transit network (3200 stop occurrences) routes fast without OOM for connected and disconnected queries', () => {
  const inbox = []
  const self = { postMessage: message => inbox.push(structuredClone(message)) }
  const context = vm.createContext({ self, console })
  vm.runInContext(worker, context)
  const gridN = 40
  const network = { type: 'FeatureCollection', features: [] }
  const pois = { type: 'FeatureCollection', features: [] }
  const routes = { type: 'FeatureCollection', features: [] }
  for (let y = 0; y < gridN; y++) {
    network.features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [[0, y * 0.002], [(gridN - 1) * 0.002, y * 0.002]] }, properties: { Object: 'Pathway', Direction: 'Both' } })
  }
  for (let x = 0; x < gridN; x++) {
    network.features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [[x * 0.002, 0], [x * 0.002, (gridN - 1) * 0.002]] }, properties: { Object: 'Pathway', Direction: 'Both' } })
  }
  for (let y = 0; y < gridN; y++) for (let x = 0; x < gridN; x++) {
    pois.features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [x * 0.002, y * 0.002] }, properties: { Object: 'POITransport', Category: 'StopBus', Name: `S_${x}_${y}` } })
  }
  for (let y = 0; y < gridN; y++) {
    const coords = []; for (let x = 0; x < gridN; x++) coords.push([x * 0.002, y * 0.002])
    routes.features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: { Object: 'RoutePassenger', Transport: 'Bus', Stop: gridN, Name: `H${y}`, Color: '#00a85a' } })
  }
  for (let x = 0; x < gridN; x++) {
    const coords = []; for (let y = 0; y < gridN; y++) coords.push([x * 0.002, y * 0.002])
    routes.features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: { Object: 'RoutePassenger', Transport: 'Bus', Stop: gridN, Name: `V${x}`, Color: '#006dff' } })
  }
  // Add an isolated island route to test worst-case disconnected full-graph exploration
  network.features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [[1.0, 1.0], [1.005, 1.0]] }, properties: { Object: 'Pathway', Direction: 'Both' } })
  pois.features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [1.0, 1.0] }, properties: { Object: 'POITransport', Category: 'StopBus', Name: 'IslandA' } })
  pois.features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [1.005, 1.0] }, properties: { Object: 'POITransport', Category: 'StopBus', Name: 'IslandB' } })
  routes.features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [[1.0, 1.0], [1.005, 1.0]] }, properties: { Object: 'RoutePassenger', Transport: 'Bus', Stop: 2, Name: 'Island', Color: '#ff4d28' } })

  const init = { datasetId: 'fedcba9876543210', configVersion: 7 }
  self.onmessage({ data: { ...init, type: 'init', network, subwayEntrances: null } })
  assert.equal(inbox.pop().type, 'ready')
  self.onmessage({ data: { ...init, type: 'transit-data', pois, routes } })
  const ready = inbox.pop()
  assert.equal(ready.type, 'transit-ready')
  assert.equal(ready.stops, 3202)

  const t0 = Date.now()
  self.onmessage({ data: { ...init, type: 'route-transit', requestId: 1, origin: [0, 0], destination: [(gridN - 1) * 0.002, (gridN - 1) * 0.002] } })
  const connected = inbox.pop().outcome
  const connectedMs = Date.now() - t0
  assert.equal(connected.journeys.length, 3)
  assert.equal(connected.journey.transfers, 1)
  assert(connectedMs < 2000, `connected transit query took too long: ${connectedMs}ms`)

  const t1 = Date.now()
  self.onmessage({ data: { ...init, type: 'route-transit', requestId: 2, origin: [0, 0], destination: [1.005, 1.0] } })
  const disconnected = inbox.pop().outcome
  const disconnectedMs = Date.now() - t1
  assert.equal(disconnected.reason, 'disconnected')
  assert(disconnectedMs < 2000, `disconnected transit query took too long: ${disconnectedMs}ms`)
})
