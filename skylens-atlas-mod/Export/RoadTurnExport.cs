using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Game.Common;
using Game.Net;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using SkylensAtlas.Export.Native;
using Unity.Collections;
using Unity.Entities;
using CarLaneData = Game.Prefabs.CarLaneData;
using CarTypes = Game.Vehicles.CarTypes;
using NetGeometryData = Game.Prefabs.NetGeometryData;
using PathNode = Game.Pathfind.PathNode;
using PrefabRef = Game.Prefabs.PrefabRef;

namespace SkylensAtlas.Export
{
    internal sealed class RoadTurnExport
    {
        private readonly EntityManager _entities;
        private readonly NativeProjection _projection;
        private readonly Dictionary<Entity, (double lon, double lat)> _points = new();

        private sealed class RoadMatch
        {
            internal Entity Entity;
            internal Edge Edge;
            internal int Feature;
            internal bool Forward, Backward;
        }

        private readonly struct NodeCarLane
        {
            internal readonly PathNode StartKey;
            internal readonly float StartCurvePos;
            internal readonly PathNode MiddleKey;
            internal readonly PathNode EndKey;
            internal readonly float EndCurvePos;
            internal readonly int FromOwner;
            internal readonly int ToOwner;
            internal readonly bool Forbidden;
            internal readonly bool Unsafe;

            internal NodeCarLane(Lane lane, CarLane car, bool reversed = false)
            {
                if (!reversed)
                {
                    StartKey = lane.m_StartNode.StripCurvePos();
                    StartCurvePos = lane.m_StartNode.GetCurvePos();
                    MiddleKey = lane.m_MiddleNode.StripCurvePos();
                    EndKey = lane.m_EndNode.StripCurvePos();
                    EndCurvePos = lane.m_EndNode.GetCurvePos();
                    FromOwner = lane.m_StartNode.GetOwnerIndex();
                    ToOwner = lane.m_EndNode.GetOwnerIndex();
                }
                else
                {
                    StartKey = lane.m_EndNode.StripCurvePos();
                    StartCurvePos = lane.m_EndNode.GetCurvePos();
                    MiddleKey = lane.m_MiddleNode.StripCurvePos();
                    EndKey = lane.m_StartNode.StripCurvePos();
                    EndCurvePos = lane.m_StartNode.GetCurvePos();
                    FromOwner = lane.m_EndNode.GetOwnerIndex();
                    ToOwner = lane.m_StartNode.GetOwnerIndex();
                }
                Forbidden = (car.m_Flags & CarLaneFlags.Forbidden) != 0;
                Unsafe = (car.m_Flags & CarLaneFlags.Unsafe) != 0;
            }
        }

        private sealed class ExportStats
        {
            internal int SkippedOverlap;
            internal int SkippedRoundabout;
            internal int SkippedUnmatched;
            internal int UnobservedApproaches;
            internal int NoLaneUturnsBlocked;
            internal int MultiHopJunctions;
            internal int UnsafeBlockedPairs;
            internal int UnsafeFallbackApproaches;
        }

        internal RoadTurnExport(World world)
        {
            _entities = world.EntityManager;
            _projection = NativeProjection.Default;
        }

        internal static (Dictionary<((double, double), (double, double)), (int index, string direction)> Centerlines, int FeatureCount)
            ReadRoadCenterlines(string staging)
        {
            var path = Path.Combine(staging, "GeoJSON", "Network_Centerline.json");
            var centerlines = new Dictionary<((double, double), (double, double)), (int index, string direction)>();
            int featureCount = 0;
            bool foundFeatures = false;
            using (var stream = File.OpenRead(path))
            using (var text = new StreamReader(stream))
            using (var reader = new JsonTextReader(text) { DateParseHandling = DateParseHandling.None })
            {
                if (!reader.Read() || reader.TokenType != JsonToken.StartObject)
                    throw new InvalidDataException("Network centerlines root must be a JSON object.");
                while (reader.Read() && reader.TokenType != JsonToken.EndObject)
                {
                    if (reader.TokenType != JsonToken.PropertyName)
                        throw new InvalidDataException("Invalid GeoJSON root in Network_Centerline.json.");
                    var propName = (string)reader.Value;
                    if (!reader.Read()) throw new InvalidDataException("Truncated Network_Centerline.json.");
                    if (propName == "features")
                    {
                        if (reader.TokenType != JsonToken.StartArray)
                            throw new InvalidDataException("Network centerlines contain no feature array.");
                        foundFeatures = true;
                        while (reader.Read() && reader.TokenType != JsonToken.EndArray)
                        {
                            if (reader.TokenType != JsonToken.StartObject)
                                throw new InvalidDataException("Invalid feature in Network_Centerline.json.");
                            int i = featureCount++;
                            var feature = JObject.Load(reader);
                            var props = feature["properties"];
                            if (!string.Equals((string)props?["Object"], "Road", StringComparison.Ordinal) &&
                                !((string)props?["Object"] ?? "").Split(',').Any(value => value.Trim() == "Road")) continue;
                            if ((string)feature["geometry"]?["type"] != "LineString" ||
                                !(feature["geometry"]["coordinates"] is JArray line) || line.Count < 2) continue;
                            if (!TryPoint(line.First, out var start) || !TryPoint(line.Last, out var end) || start == end) continue;
                            var key = (start, end);
                            var reverse = (end, start);
                            if (centerlines.ContainsKey(key) || centerlines.ContainsKey(reverse))
                            {
                                centerlines[key] = (-1, null);
                                centerlines[reverse] = (-1, null);
                            }
                            else centerlines.Add(key, (i, (string)props["Direction"]));
                        }
                    }
                    else reader.Skip();
                }
            }
            if (!foundFeatures)
                throw new InvalidDataException("Network centerlines contain no feature array.");
            return (centerlines, featureCount);
        }

        internal JObject Collect(
            Dictionary<((double, double), (double, double)), (int index, string direction)> centerlines,
            int featureCount)
        {

            var roads = new Dictionary<Entity, RoadMatch>();
            var usedFeatures = new Dictionary<int, Entity>();
            var junctions = new HashSet<Entity>();
            using (var query = _entities.CreateEntityQuery(new EntityQueryDesc
            {
                All = new[] { ComponentType.ReadOnly<Road>(), ComponentType.ReadOnly<Edge>() },
                None = new[] { ComponentType.ReadOnly<Deleted>(), ComponentType.ReadOnly<Game.Tools.Temp>() }
            }))
            using (var entities = query.ToEntityArray(Allocator.Temp))
            {
                foreach (var entity in entities)
                {
                    var edge = _entities.GetComponentData<Edge>(entity);
                    if (edge.m_Start == edge.m_End || !TryNodePoint(edge.m_Start, out var start) ||
                        !TryNodePoint(edge.m_End, out var end) || start == end) continue;
                    junctions.Add(edge.m_Start);
                    junctions.Add(edge.m_End);

                    var reversed = !centerlines.TryGetValue((start, end), out var match);
                    if (reversed && !centerlines.TryGetValue((end, start), out match)) continue;
                    if (match.index < 0) continue;
                    if (usedFeatures.TryGetValue(match.index, out var duplicate))
                    {
                        roads.Remove(duplicate);
                        continue;
                    }
                    usedFeatures.Add(match.index, entity);
                    if (!TryRoadDirections(entity, out var forward, out var backward)) continue;
                    if ((reversed ? backward : forward) != (match.direction == "Both" || match.direction == "Forward") ||
                        (reversed ? forward : backward) != (match.direction == "Both" || match.direction == "Backward")) continue;
                    roads.Add(entity, new RoadMatch
                    {
                        Entity = entity, Edge = edge, Feature = match.index, Forward = forward, Backward = backward,
                    });
                }
            }

            // The viewer shares vertices by XY. An overlapping but distinct game node
            // cannot safely be given another node's restrictions.
            var overlapping = junctions.GroupBy(node => _points[node])
                .Where(group => group.Skip(1).Any()).Select(group => group.Key).ToHashSet();
            var result = new JArray();
            var stats = new ExportStats();
            int examined = 0;
            foreach (var node in junctions.OrderBy(node => _points[node].lon).ThenBy(node => _points[node].lat))
            {
                if (overlapping.Contains(_points[node]))
                {
                    stats.SkippedOverlap++;
                    continue;
                }
                if (IsRoundabout(node))
                {
                    stats.SkippedRoundabout++;
                    continue;
                }
                if (!_entities.HasBuffer<ConnectedEdge>(node)) continue;
                var connected = new List<RoadMatch>();
                var hasUnmatched = false;
                foreach (var edge in _entities.GetBuffer<ConnectedEdge>(node, true))
                {
                    var road = edge.m_Edge;
                    if (!_entities.HasComponent<Road>(road) || !IsCurrent(road)) continue;
                    if (!roads.TryGetValue(road, out var match) ||
                        (match.Edge.m_Start != node && match.Edge.m_End != node))
                    {
                        hasUnmatched = true;
                        connected.Clear();
                        break;
                    }
                    if (!connected.Contains(match)) connected.Add(match);
                }
                if (hasUnmatched)
                {
                    stats.SkippedUnmatched++;
                    continue;
                }
                if (connected.Count < 2) continue;
                var blocked = ReadBlocked(node, connected, stats);
                if (blocked == null) continue;
                examined++;
                if (blocked.Count == 0) continue;
                var (lon, lat) = _points[node];
                result.Add(new JObject { ["point"] = new JArray(lon, lat), ["blocked"] = blocked });
            }
            Mod.Log.Info($"SKYLENS Atlas road turns: {roads.Count} matched roads, {examined} verified junctions, {result.Count} restricted " +
                $"(unsafeBlocked={stats.UnsafeBlockedPairs}, noLaneUturns={stats.NoLaneUturnsBlocked}, multiHop={stats.MultiHopJunctions}, " +
                $"fallback={stats.UnsafeFallbackApproaches}, unobservedApproaches={stats.UnobservedApproaches}, " +
                $"skipped: overlap={stats.SkippedOverlap}, roundabout={stats.SkippedRoundabout}, unmatched={stats.SkippedUnmatched}).");
            return new JObject { ["schemaVersion"] = 1, ["networkFeatures"] = featureCount, ["junctions"] = result };
        }

        private static void AddNodeCarLane(
            in NodeCarLane item,
            int nodeIndex,
            HashSet<int> incomingIds,
            HashSet<int> outgoingIds,
            List<NodeCarLane> lanes,
            HashSet<int> observed)
        {
            bool fromIn = incomingIds.Contains(item.FromOwner);
            bool toOut = outgoingIds.Contains(item.ToOwner);
            bool fromNode = item.FromOwner == nodeIndex;
            bool toNode = item.ToOwner == nodeIndex;
            if (!(fromIn || fromNode) || !(toOut || toNode)) return;
            if (fromIn) observed.Add(item.FromOwner);
            lanes.Add(item);
        }

        private JArray ReadBlocked(Entity node, List<RoadMatch> roads, ExportStats stats)
        {
            var incoming = roads.Where(road => road.Edge.m_End == node ? road.Forward : road.Backward)
                .OrderBy(road => road.Feature).ToArray();
            var outgoing = roads.Where(road => road.Edge.m_Start == node ? road.Forward : road.Backward)
                .OrderBy(road => road.Feature).ToArray();
            if (incoming.Length == 0 || outgoing.Length == 0) return null;

            var incomingIds = incoming.Select(road => road.Entity.Index).ToHashSet();
            var outgoingIds = outgoing.Select(road => road.Entity.Index).ToHashSet();
            var lanes = new List<NodeCarLane>();
            var observed = new HashSet<int>();
            if (_entities.HasBuffer<SubLane>(node))
            {
                foreach (var entry in _entities.GetBuffer<SubLane>(node, true))
                {
                    var entity = entry.m_SubLane;
                    if (!_entities.HasComponent<NodeLane>(entity) || !_entities.HasComponent<Lane>(entity) ||
                        !TryCarLane(entity, out var car)) continue;
                    if ((car.m_Flags & CarLaneFlags.SideConnection) != 0) continue;
                    var laneComp = _entities.GetComponentData<Lane>(entity);
                    AddNodeCarLane(new NodeCarLane(laneComp, car), node.Index, incomingIds, outgoingIds, lanes, observed);
                    if ((car.m_Flags & CarLaneFlags.Twoway) != 0)
                        AddNodeCarLane(new NodeCarLane(laneComp, car, reversed: true), node.Index, incomingIds, outgoingIds, lanes, observed);
                }
            }

            // Index node-owned PathNodes so MiddleConnection chains resolve cleanly while
            // isolated AuxiliaryNetLanes (whose Start/End only touch node.Index) are ignored.
            var byMiddle = new Dictionary<PathNode, List<int>>();
            var byNodeStart = new Dictionary<PathNode, List<int>>();
            for (int i = 0; i < lanes.Count; i++)
            {
                var item = lanes[i];
                if (!byMiddle.TryGetValue(item.MiddleKey, out var midList))
                {
                    midList = new List<int>();
                    byMiddle.Add(item.MiddleKey, midList);
                }
                midList.Add(i);
                if (item.FromOwner == node.Index)
                {
                    if (!byNodeStart.TryGetValue(item.StartKey, out var startList))
                    {
                        startList = new List<int>();
                        byNodeStart.Add(item.StartKey, startList);
                    }
                    startList.Add(i);
                }
            }

            bool hasNodeLayers = TryGetMergeLayers(node, out var nodeLayers);
            var edgeLayers = new Dictionary<int, Layer>(roads.Count);
            foreach (var road in roads)
            {
                if (!edgeLayers.ContainsKey(road.Entity.Index) && TryGetMergeLayers(road.Entity, out var layer))
                    edgeLayers.Add(road.Entity.Index, layer);
            }

            var blocked = new JArray();
            bool junctionUsedMultiHop = false;
            foreach (var from in incoming)
            {
                int fromId = from.Entity.Index;
                if (!observed.Contains(fromId))
                {
                    stats.UnobservedApproaches++;
                    // Smooth 2-degree road joints (e.g. consecutive highway segments without NodeGeometry)
                    // and pass-through carriageways have zero car NodeLanes starting from `from`.
                    // Never invent turns onto other roads as blocked when lanes are unobserved,
                    // but a U-turn (from -> from) is impossible without a U-turn NodeLane whenever
                    // another outgoing road continues past this node.
                    if (outgoingIds.Contains(fromId) && outgoing.Any(to => to.Entity.Index != fromId))
                    {
                        blocked.Add(new JArray(from.Feature, from.Feature));
                        stats.NoLaneUturnsBlocked++;
                    }
                    continue;
                }

                var strictAllowed = FindReachable(node.Index, fromId, outgoingIds, lanes, byMiddle, byNodeStart,
                    strictUnsafe: true, hasNodeLayers, nodeLayers, edgeLayers, out bool strictMultiHop);
                var nonForbiddenAllowed = FindReachable(node.Index, fromId, outgoingIds, lanes, byMiddle, byNodeStart,
                    strictUnsafe: false, hasNodeLayers, nodeLayers, edgeLayers, out bool relaxedMultiHop);

                // Guard against custom/modded road assets that mark every non-forbidden lane Unsafe:
                // only enforce Unsafe when the approach retains at least one safe exit or only has a U-turn.
                HashSet<int> allowed;
                if (strictAllowed.Count == 0 && nonForbiddenAllowed.Any(toId => toId != fromId))
                {
                    allowed = nonForbiddenAllowed;
                    stats.UnsafeFallbackApproaches++;
                    junctionUsedMultiHop |= relaxedMultiHop;
                }
                else
                {
                    allowed = strictAllowed;
                    junctionUsedMultiHop |= strictMultiHop;
                }

                foreach (var to in outgoing)
                {
                    int toId = to.Entity.Index;
                    if (allowed.Contains(toId)) continue;
                    blocked.Add(new JArray(from.Feature, to.Feature));
                    if (nonForbiddenAllowed.Contains(toId)) stats.UnsafeBlockedPairs++;
                }
            }
            if (junctionUsedMultiHop) stats.MultiHopJunctions++;
            return blocked;
        }

        private static HashSet<int> FindReachable(
            int nodeIndex,
            int fromId,
            HashSet<int> outgoingIds,
            List<NodeCarLane> lanes,
            Dictionary<PathNode, List<int>> byMiddle,
            Dictionary<PathNode, List<int>> byNodeStart,
            bool strictUnsafe,
            bool hasNodeLayers,
            Layer nodeLayers,
            Dictionary<int, Layer> edgeLayers,
            out bool usedMultiHop)
        {
            const float curveEpsilon = 1e-4f;
            usedMultiHop = false;
            var reached = new HashSet<int>();
            var bestCurvePos = new Dictionary<PathNode, float>();
            var queue = new Queue<PathNode>();

            bool CanUse(in NodeCarLane lane, int targetEdgeId)
            {
                if (lane.Forbidden) return false;
                if (!strictUnsafe || !lane.Unsafe) return true;
                return targetEdgeId >= 0 && targetEdgeId != fromId &&
                    HasMergeLayerMismatch(hasNodeLayers, nodeLayers, edgeLayers, fromId, targetEdgeId);
            }

            void Enqueue(PathNode key, float curvePos)
            {
                if (bestCurvePos.TryGetValue(key, out var existing) && existing <= curvePos + curveEpsilon) return;
                bestCurvePos[key] = curvePos;
                queue.Enqueue(key);
            }

            for (int i = 0; i < lanes.Count; i++)
            {
                var lane = lanes[i];
                if (lane.FromOwner != fromId) continue;
                if (outgoingIds.Contains(lane.ToOwner))
                {
                    if (!CanUse(in lane, lane.ToOwner)) continue;
                    reached.Add(lane.ToOwner);
                    Enqueue(lane.MiddleKey, 0f);
                }
                else if (lane.ToOwner == nodeIndex)
                {
                    if (!CanUse(in lane, -1)) continue;
                    Enqueue(lane.EndKey, lane.EndCurvePos);
                    Enqueue(lane.MiddleKey, 0f);
                }
            }

            while (queue.Count > 0)
            {
                var key = queue.Dequeue();
                float arrivedAt = bestCurvePos[key];

                if (byMiddle.TryGetValue(key, out var midLanes))
                {
                    foreach (int idx in midLanes)
                    {
                        var lane = lanes[idx];
                        if (outgoingIds.Contains(lane.ToOwner))
                        {
                            if (!CanUse(in lane, lane.ToOwner)) continue;
                            if (reached.Add(lane.ToOwner)) usedMultiHop = true;
                        }
                        else if (lane.ToOwner == nodeIndex)
                        {
                            if (!CanUse(in lane, -1)) continue;
                            Enqueue(lane.EndKey, lane.EndCurvePos);
                        }
                    }
                }

                if (byNodeStart.TryGetValue(key, out var startLanes))
                {
                    foreach (int idx in startLanes)
                    {
                        var lane = lanes[idx];
                        if (lane.StartCurvePos < arrivedAt - curveEpsilon) continue;
                        if (outgoingIds.Contains(lane.ToOwner))
                        {
                            if (!CanUse(in lane, lane.ToOwner)) continue;
                            if (reached.Add(lane.ToOwner)) usedMultiHop = true;
                        }
                        else if (lane.ToOwner == nodeIndex)
                        {
                            if (!CanUse(in lane, -1)) continue;
                            Enqueue(lane.EndKey, lane.EndCurvePos);
                        }
                        Enqueue(lane.MiddleKey, 0f);
                    }
                }
            }

            return reached;
        }

        private bool TryGetMergeLayers(Entity entity, out Layer layers)
        {
            layers = Layer.None;
            if (!_entities.HasComponent<PrefabRef>(entity)) return false;
            var prefab = _entities.GetComponentData<PrefabRef>(entity).m_Prefab;
            if (prefab == Entity.Null || !_entities.Exists(prefab) || !_entities.HasComponent<NetGeometryData>(prefab)) return false;
            layers = _entities.GetComponentData<NetGeometryData>(prefab).m_MergeLayers;
            return true;
        }

        private static bool HasMergeLayerMismatch(
            bool hasNodeLayers,
            Layer nodeLayers,
            Dictionary<int, Layer> edgeLayers,
            int fromId,
            int toId)
        {
            if (!hasNodeLayers) return false;
            if (!edgeLayers.TryGetValue(fromId, out var fromLayers) ||
                !edgeLayers.TryGetValue(toId, out var toLayers)) return false;
            return (nodeLayers & fromLayers & toLayers) == 0;
        }

        private bool TryRoadDirections(Entity road, out bool forward, out bool backward)
        {
            forward = backward = false;
            if (!_entities.HasBuffer<SubLane>(road)) return false;
            foreach (var entry in _entities.GetBuffer<SubLane>(road, true))
            {
                var lane = entry.m_SubLane;
                if (!_entities.HasComponent<EdgeLane>(lane) || _entities.HasComponent<NodeLane>(lane) ||
                    !TryCarLane(lane, out var car) || (car.m_Flags & CarLaneFlags.Forbidden) != 0) continue;
                var delta = _entities.GetComponentData<EdgeLane>(lane).m_EdgeDelta;
                if (Math.Min(delta.x, delta.y) > .5f || Math.Max(delta.x, delta.y) <= .5f) continue;
                bool twoWay = (car.m_Flags & CarLaneFlags.Twoway) != 0;
                forward |= twoWay || delta.y > delta.x;
                backward |= twoWay || delta.x > delta.y;
            }
            return forward || backward;
        }

        private bool TryCarLane(Entity lane, out CarLane car)
        {
            car = default;
            if (!IsCurrent(lane) || _entities.HasComponent<MasterLane>(lane) ||
                _entities.HasComponent<SecondaryLane>(lane) || !_entities.HasComponent<CarLane>(lane) ||
                !_entities.HasComponent<PrefabRef>(lane)) return false;
            car = _entities.GetComponentData<CarLane>(lane);
            if ((car.m_Flags & (CarLaneFlags.PublicOnly | CarLaneFlags.Runway)) != 0) return false;
            var prefab = _entities.GetComponentData<PrefabRef>(lane).m_Prefab;
            if (prefab == Entity.Null || !_entities.Exists(prefab) || !_entities.HasComponent<CarLaneData>(prefab)) return false;
            var laneData = _entities.GetComponentData<CarLaneData>(prefab);
            return (laneData.m_RoadTypes & RoadTypes.Car) != 0 &&
                (laneData.m_RestrictedCarTypes & CarTypes.PersonalCar) == 0;
        }

        private bool IsCurrent(Entity entity) => _entities.Exists(entity) &&
            !_entities.HasComponent<Deleted>(entity) && !_entities.HasComponent<Game.Tools.Temp>(entity);

        private bool IsRoundabout(Entity entity) => _entities.HasComponent<Roundabout>(entity) &&
            _entities.GetComponentData<Roundabout>(entity).m_Radius > 0;

        private bool TryNodePoint(Entity node, out (double lon, double lat) point)
        {
            if (_points.TryGetValue(node, out point)) return true;
            if (!_entities.HasComponent<Node>(node)) return false;
            var position = _entities.GetComponentData<Node>(node).m_Position;
            var (lon, lat) = _projection.ToWgs84(position.x, position.z);
            if (!IsPoint(lon, lat)) return false;
            point = (Math.Round(lon, 9, MidpointRounding.AwayFromZero), Math.Round(lat, 9, MidpointRounding.AwayFromZero));
            _points.Add(node, point);
            return true;
        }

        private static bool TryPoint(JToken value, out (double, double) point)
        {
            point = default;
            if (!(value is JArray coordinates) || coordinates.Count < 2) return false;
            double lon = (double)coordinates[0], lat = (double)coordinates[1];
            if (!IsPoint(lon, lat)) return false;
            point = (Math.Round(lon, 9, MidpointRounding.AwayFromZero), Math.Round(lat, 9, MidpointRounding.AwayFromZero));
            return true;
        }

        private static bool IsPoint(double lon, double lat) => Math.Abs(lon) <= 180 && Math.Abs(lat) <= 90;
    }
}
