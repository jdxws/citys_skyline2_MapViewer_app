using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using Game.Common;
using Game.Net;
using Game.Simulation;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Unity.Collections;
using Unity.Entities;
using Unity.Mathematics;
using CarLaneData = Game.Prefabs.CarLaneData;
using PrefabRef = Game.Prefabs.PrefabRef;

namespace SkylensAtlas.Export
{
    // Exports per-direction real traffic flow speed ratios (actualSpeed / speedLimit in [0, 1])
    // directly from Cities: Skylines II's LaneFlow and CarLane.m_FlowOffset components.
    internal sealed class RoadTrafficExport
    {
        private const float MinObservedDuration = 0.05f;
        private readonly World _world;
        private readonly EntityManager _entities;
        private readonly CartoProjection _projection;
        private readonly Dictionary<Entity, (double lon, double lat)> _points = new();

        private struct DirAccum
        {
            internal int Lanes;
            internal float4 Duration;
            internal float4 Distance;
            internal float OffsetFlowSum;
            internal int OffsetLanes;
        }

        internal RoadTrafficExport(World world, object cartoOptions)
        {
            _world = world;
            _entities = world.EntityManager;
            _projection = new CartoProjection(cartoOptions);
        }

        internal JObject Collect(string staging)
        {
            using var file = File.OpenText(Path.Combine(staging, "GeoJSON", "Network_Centerline.json"));
            using var reader = new JsonTextReader(file) { DateParseHandling = DateParseHandling.None };
            var features = JObject.Load(reader)["features"] as JArray
                ?? throw new InvalidDataException("Carto centerlines contain no feature array.");

            var centerlines = new Dictionary<((double, double), (double, double)), (int index, string direction)>();
            for (int i = 0; i < features.Count; i++)
            {
                var feature = features[i];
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

            float normalizedTime = ReadNormalizedTime();
            float4 timeFactors = ComputeTimeFactors(normalizedTime);

            var matched = new Dictionary<int, (double? fwd, double? bwd)>();
            var usedFeatures = new HashSet<int>();
            var ambiguousFeatures = new HashSet<int>();
            int congestedDirs = 0;
            int freeFlowDirs = 0;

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

                    var reversed = !centerlines.TryGetValue((start, end), out var match);
                    if (reversed && !centerlines.TryGetValue((end, start), out match)) continue;
                    if (match.index < 0) continue;
                    if (!usedFeatures.Add(match.index))
                    {
                        ambiguousFeatures.Add(match.index);
                        matched.Remove(match.index);
                        continue;
                    }
                    if (ambiguousFeatures.Contains(match.index)) continue;

                    if (!TryCollectRoadFlow(entity, reversed, timeFactors, out var fwd, out var bwd)) continue;
                    matched[match.index] = (fwd, bwd);
                    CountDir(fwd, ref congestedDirs, ref freeFlowDirs);
                    CountDir(bwd, ref congestedDirs, ref freeFlowDirs);
                }
            }

            var roadsObj = new JObject();
            foreach (var pair in matched.OrderBy(item => item.Key))
            {
                roadsObj[pair.Key.ToString(CultureInfo.InvariantCulture)] = new JArray(
                    pair.Value.fwd.HasValue ? (JToken)pair.Value.fwd.Value : JValue.CreateNull(),
                    pair.Value.bwd.HasValue ? (JToken)pair.Value.bwd.Value : JValue.CreateNull());
            }

            Mod.Log.Info($"SKYLENS Atlas road traffic: {matched.Count} matched roads, " +
                $"{congestedDirs} slowed directions (<90% flow), {freeFlowDirs} free-flow directions, " +
                $"time={normalizedTime:0.000}.");

            return new JObject
            {
                ["schemaVersion"] = 1,
                ["source"] = "cs2:lane-flow",
                ["networkFeatures"] = features.Count,
                ["normalizedTime"] = Math.Round(normalizedTime, 4),
                ["roads"] = roadsObj
            };
        }

        private static void CountDir(double? flow, ref int congested, ref int freeFlow)
        {
            if (!flow.HasValue) return;
            if (flow.Value < 0.9) congested++;
            else freeFlow++;
        }

        private float ReadNormalizedTime()
        {
            var timeSystem = _world.GetExistingSystemManaged<TimeSystem>();
            if (timeSystem == null) return 0.5f;
            float value = timeSystem.normalizedTime;
            return float.IsNaN(value) || float.IsInfinity(value) ? 0.5f : math.frac(math.max(0f, value));
        }

        // Exact time-of-day interpolation kernel used by Game.Simulation.TrafficFlowSystem.OnUpdate().
        private static float4 ComputeTimeFactors(float normalizedTime)
        {
            float t4 = normalizedTime * 4f;
            return math.saturate(new float4(
                math.max(t4 - 3f, 1f - t4),
                1f - math.abs(t4 - 1f),
                1f - math.abs(t4 - 2f),
                1f - math.abs(t4 - 3f)));
        }

        private bool TryCollectRoadFlow(Entity roadEntity, bool reversed, float4 timeFactors,
            out double? cartoForward, out double? cartoBackward)
        {
            cartoForward = null;
            cartoBackward = null;
            if (!_entities.HasBuffer<SubLane>(roadEntity)) return false;

            DirAccum fwd = default;
            DirAccum bwd = default;

            foreach (var entry in _entities.GetBuffer<SubLane>(roadEntity, true))
            {
                var lane = entry.m_SubLane;
                if (!_entities.HasComponent<EdgeLane>(lane) || _entities.HasComponent<NodeLane>(lane) ||
                    !TryCarLane(lane, out var car) || (car.m_Flags & CarLaneFlags.Forbidden) != 0) continue;

                var delta = _entities.GetComponentData<EdgeLane>(lane).m_EdgeDelta;
                if (Math.Min(delta.x, delta.y) > .5f || Math.Max(delta.x, delta.y) <= .5f) continue;

                bool twoWay = (car.m_Flags & CarLaneFlags.Twoway) != 0;
                bool gameForward = twoWay || delta.y > delta.x;
                bool gameBackward = twoWay || delta.x > delta.y;

                bool toCartoFwd = reversed ? gameBackward : gameForward;
                bool toCartoBwd = reversed ? gameForward : gameBackward;

                bool hasFlow = _entities.HasComponent<LaneFlow>(lane);
                LaneFlow flow = hasFlow ? _entities.GetComponentData<LaneFlow>(lane) : default;
                float4 dur = hasFlow ? math.max(flow.m_Duration, float4.zero) : float4.zero;
                float4 dist = hasFlow ? math.max(flow.m_Distance, float4.zero) : float4.zero;
                float offsetFlow = math.saturate(1f - car.m_FlowOffset / 256f);

                if (toCartoFwd) Accumulate(ref fwd, dur, dist, offsetFlow, hasFlow);
                if (toCartoBwd) Accumulate(ref bwd, dur, dist, offsetFlow, hasFlow);
            }

            if (fwd.Lanes == 0 && bwd.Lanes == 0) return false;

            Road road = _entities.GetComponentData<Road>(roadEntity);
            float4 roadDur = math.max(road.m_TrafficFlowDuration0 + road.m_TrafficFlowDuration1, float4.zero);
            float4 roadDist = math.max(road.m_TrafficFlowDistance0 + road.m_TrafficFlowDistance1, float4.zero);

            if (fwd.Lanes > 0) cartoForward = ResolveFlowSpeed(fwd, roadDur, roadDist, timeFactors);
            if (bwd.Lanes > 0) cartoBackward = ResolveFlowSpeed(bwd, roadDur, roadDist, timeFactors);
            return cartoForward.HasValue || cartoBackward.HasValue;
        }

        private static void Accumulate(ref DirAccum acc, float4 dur, float4 dist, float offsetFlow, bool hasFlow)
        {
            acc.Lanes++;
            if (hasFlow)
            {
                acc.Duration += dur;
                acc.Distance += dist;
            }
            acc.OffsetFlowSum += offsetFlow;
            acc.OffsetLanes++;
        }

        private static double ResolveFlowSpeed(DirAccum acc, float4 roadDur, float4 roadDist, float4 timeFactors)
        {
            // 1. Prefer real per-direction LaneFlow at the current game time-of-day.
            float curDur = math.dot(acc.Duration, timeFactors);
            float curDist = math.dot(acc.Distance, timeFactors);
            if (curDur >= MinObservedDuration)
                return Math.Round(math.saturate(curDist / curDur), 3);

            // 2. Fallback to all-day traffic-weighted flow on this direction if quiet at export hour.
            float dayDur = acc.Duration.x + acc.Duration.y + acc.Duration.z + acc.Duration.w;
            float dayDist = acc.Distance.x + acc.Distance.y + acc.Distance.z + acc.Distance.w;
            if (dayDur >= MinObservedDuration)
                return Math.Round(math.saturate(dayDist / dayDur), 3);

            // 3. Fallback to whole-road flow only if lanes had no LaneFlow component at all.
            if (acc.OffsetLanes > 0 && acc.OffsetFlowSum / acc.OffsetLanes < 0.995f &&
                (roadDur.x + roadDur.y + roadDur.z + roadDur.w) >= MinObservedDuration)
            {
                float rCurDur = math.dot(roadDur, timeFactors);
                float rCurDist = math.dot(roadDist, timeFactors);
                if (rCurDur >= MinObservedDuration)
                    return Math.Round(math.saturate(rCurDist / rCurDur), 3);
            }

            // No congestion observed on this direction -> free-flow (100% speed).
            return 1.0;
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
            return _entities.HasComponent<CarLaneData>(prefab) &&
                (_entities.GetComponentData<CarLaneData>(prefab).m_RoadTypes & RoadTypes.Car) != 0;
        }

        private bool IsCurrent(Entity entity) => _entities.Exists(entity) &&
            !_entities.HasComponent<Deleted>(entity) && !_entities.HasComponent<Game.Tools.Temp>(entity);

        private bool TryNodePoint(Entity node, out (double lon, double lat) point)
        {
            if (_points.TryGetValue(node, out point)) return true;
            if (!_entities.HasComponent<Node>(node)) return false;
            var position = _entities.GetComponentData<Node>(node).m_Position;
            var (lon, lat) = _projection.ToWgs84(position.x, position.z);
            if (!IsPoint(lon, lat)) return false;
            point = (Math.Round(lon, 9), Math.Round(lat, 9));
            _points.Add(node, point);
            return true;
        }

        private static bool TryPoint(JToken value, out (double, double) point)
        {
            point = default;
            if (!(value is JArray coordinates) || coordinates.Count < 2) return false;
            double lon = (double)coordinates[0], lat = (double)coordinates[1];
            if (!IsPoint(lon, lat)) return false;
            point = (Math.Round(lon, 9), Math.Round(lat, 9));
            return true;
        }

        private static bool IsPoint(double lon, double lat) => Math.Abs(lon) <= 180 && Math.Abs(lat) <= 90;
    }
}
