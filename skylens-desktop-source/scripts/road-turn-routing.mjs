// These functions are also embedded in the prebuilt map worker.
export function applyRoadTraffic(graph, collection) {
  const traffic = collection.skylensRoadTraffic
  if (traffic?.schemaVersion !== 1 || traffic.networkFeatures !== collection.features.length ||
      !traffic.roads || typeof traffic.roads !== 'object') return false
  let applied = 0
  for (const segment of graph.segments) {
    const pair = traffic.roads[String(segment.featureId)]
    if (!Array.isArray(pair) || pair.length < 2) continue
    const fwd = typeof pair[0] === 'number' && Number.isFinite(pair[0]) ? Math.max(0, Math.min(1, pair[0])) : null
    const bwd = typeof pair[1] === 'number' && Number.isFinite(pair[1]) ? Math.max(0, Math.min(1, pair[1])) : null
    if (fwd !== null) {
      segment.forwardFlow = fwd
      for (const edge of graph.adjacency[segment.from]) {
        if (edge.featureId === segment.featureId && edge.to === segment.to &&
            edge.coordinates[0] === segment.start && edge.coordinates[1] === segment.end) {
          edge.flow = fwd
          applied++
        }
      }
    }
    if (bwd !== null) {
      segment.backwardFlow = bwd
      for (const edge of graph.adjacency[segment.to]) {
        if (edge.featureId === segment.featureId && edge.to === segment.from &&
            edge.coordinates[0] === segment.end && edge.coordinates[1] === segment.start) {
          edge.flow = bwd
          applied++
        }
      }
    }
  }
  graph.hasRealTraffic = applied > 0
  return graph.hasRealTraffic
}

export function indexRoadTurns(graph, collection) {
  const rules = collection.skylensRoadTurns
  const indexed = new Map()
  if (rules?.schemaVersion !== 1 || rules.networkFeatures !== collection.features.length ||
      !Array.isArray(rules.junctions)) return indexed
  const endpoint = (point, node) => Array.isArray(point) && graph.endpointNodes.get(graph.pointKey(point)) === node
  for (const rule of rules.junctions) {
    const point = rule?.point
    if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite) ||
        !Array.isArray(rule.blocked)) continue
    const node = graph.endpointNodes.get(graph.pointKey(point))
    if (node === undefined) continue
    const exits = new Set(graph.adjacency[node].map(edge => edge.featureId))
    for (const pair of rule.blocked) {
      if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(Number.isInteger)) continue
      const [from, to] = pair
      const feature = collection.features[from]
      const coordinates = feature?.geometry?.coordinates
      const direction = feature?.properties?.Direction
      if (!coordinates?.length || !exits.has(to)) continue
      const arrives = ((direction === 'Forward' || direction === 'Both') && endpoint(coordinates.at(-1), node)) ||
        ((direction === 'Backward' || direction === 'Both') && endpoint(coordinates[0], node))
      if (!arrives) continue
      if (!indexed.has(node)) indexed.set(node, new Map())
      const approaches = indexed.get(node)
      if (!approaches.has(from)) approaches.set(from, new Set())
      approaches.get(from).add(to)
    }
  }
  // Prevent invented 180-degree mid-road U-turns at smooth degree-2 road segment joints
  // omitted from Road_Turns.json (e.g. continuous divided highway segments without CS2 NodeLanes).
  const roadFeatures = new Set(graph.segments.map(segment => segment.featureId))
  const endpointFeatures = new Map()
  const endpointIncoming = new Map()
  const endpointOutgoing = new Map()
  const recordEndpoint = (node, featureId, arrives, leaves) => {
    if (node === undefined) return
    if (!endpointFeatures.has(node)) endpointFeatures.set(node, new Set())
    endpointFeatures.get(node).add(featureId)
    if (arrives) {
      if (!endpointIncoming.has(node)) endpointIncoming.set(node, new Set())
      endpointIncoming.get(node).add(featureId)
    }
    if (leaves) {
      if (!endpointOutgoing.has(node)) endpointOutgoing.set(node, new Set())
      endpointOutgoing.get(node).add(featureId)
    }
  }
  for (const featureId of roadFeatures) {
    const feature = collection.features[featureId]
    const coordinates = feature?.geometry?.coordinates
    const direction = feature?.properties?.Direction
    if (!Array.isArray(coordinates) || coordinates.length < 2) continue
    const startNode = graph.endpointNodes.get(graph.pointKey(coordinates[0]))
    const endNode = graph.endpointNodes.get(graph.pointKey(coordinates.at(-1)))
    recordEndpoint(startNode, featureId, direction === 'Backward' || direction === 'Both', direction === 'Forward' || direction === 'Both')
    recordEndpoint(endNode, featureId, direction === 'Forward' || direction === 'Both', direction === 'Backward' || direction === 'Both')
  }
  for (const [node, features] of endpointFeatures) {
    if (indexed.has(node) || features.size !== 2) continue
    const incoming = endpointIncoming.get(node)
    const outgoing = endpointOutgoing.get(node)
    if (!incoming || !outgoing) continue
    for (const from of incoming) {
      if (!outgoing.has(from)) continue
      let hasOtherExit = false
      for (const exit of outgoing) {
        if (exit !== from) { hasOtherExit = true; break }
      }
      if (!hasOtherExit) continue
      if (!indexed.has(node)) indexed.set(node, new Map())
      const approaches = indexed.get(node)
      if (!approaches.has(from)) approaches.set(from, new Set())
      approaches.get(from).add(from)
    }
  }
  return indexed
}

export function roadTurnAdjacency(graph, routeAdjacency) {
  if (!graph.roadTurns?.size) return routeAdjacency
  const original = graph.adjacency
  const junctions = graph.roadJunctionNodes
  const isInterior = node => node < original.length && !junctions.has(node)
  const empty = []
  const compact = routeAdjacency.map((_, node) => isInterior(node) ? empty : [])

  function combine(chain, exit) {
    const path = exit ? [...chain, exit] : chain
    if (path.length === 1) return path[0]
    const first = path[0], last = path.at(-1)
    let distance = 0, seconds = 0, signalPenalty = 0, trafficDelay = 0
    const coordinates = [first.coordinates[0]]
    for (const edge of path) {
      distance += edge.distance
      seconds += edge.seconds
      signalPenalty += graph.trafficSignalDelay(edge)
      trafficDelay += graph.trafficVolumeDelay(edge)
      coordinates.push(edge.coordinates[1])
    }
    return { to: last.to, distance, seconds, coordinates, signalPenalty, trafficDelay,
      featureId: first.featureId, kind: first.kind, volume: first.volume, flow: first.flow }
  }

  // Contract polyline vertices. The graph may branch at a real junction or at
  // the destination snap, but it cannot invent a U-turn between junctions.
  for (let from = 0; from < routeAdjacency.length; from++) {
    if (isInterior(from)) continue
    for (const edge of routeAdjacency[from]) {
      if (!isInterior(edge.to)) {
        compact[from].push(edge)
        continue
      }
      const chain = [edge]
      let previous = edge.roadNeighbor ?? from
      let cursor = edge.to
      while (isInterior(cursor)) {
        for (let i = original[cursor].length; i < routeAdjacency[cursor].length; i++) {
          const exit = routeAdjacency[cursor][i]
          if (exit.distance === 0 || exit.roadNeighbor !== previous) compact[from].push(combine(chain, exit))
        }
        const continuation = original[cursor].find(next => next.to !== previous && next.featureId === edge.featureId)
        if (!continuation) break
        chain.push(continuation)
        previous = cursor
        cursor = continuation.to
      }
      if (!isInterior(cursor)) compact[from].push(combine(chain))
    }
  }

  // The base state at each node is used for unrestricted arrivals. Only
  // approaches with a verified block need their own search state.
  const expanded = new Map()
  for (const [node, approaches] of graph.roadTurns) {
    const states = new Map()
    expanded.set(node, states)
    for (const [from, blocked] of approaches) {
      states.set(from, { state: compact.length, blocked })
      compact.push(empty)
    }
  }
  for (let node = 0; node < routeAdjacency.length; node++) {
    if (compact[node] === empty) continue
    compact[node] = compact[node].map(edge => {
      const next = edge.distance > 0 && expanded.get(edge.to)?.get(edge.featureId)
      return next ? { ...edge, to: next.state, signalPenalty: graph.trafficSignalDelay(edge) } : edge
    })
  }
  for (const [node, states] of expanded) {
    for (const { state, blocked } of states.values()) {
      compact[state] = compact[node].filter(edge => edge.distance === 0 || !blocked.has(edge.featureId))
    }
  }
  return compact
}
