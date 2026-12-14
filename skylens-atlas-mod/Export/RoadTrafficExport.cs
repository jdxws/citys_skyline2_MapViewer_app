using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using Game.Common;
using Game.Net;
using Game.Simulation;
using Newtonsoft.Json.Linq;
using SkylensAtlas.Export.Native;
using Unity.Entities;
using Unity.Mathematics;
using CarLaneData = Game.Prefabs.CarLaneData;
using CarTypes = Game.Vehicles.CarTypes;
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
        private readonly float _normalizedTime;
        private readonly float4 _timeFactors;

        // Per-export only. Feature numbers are the actual GeoJSON array positions, never ECS IDs.
        internal readonly Dictionary<Entity, (int feature, double? forward, double? backward)> Roads = new();
        internal readonly List<(Entity node, Entity road, double lon, double lat)> RingContacts = new();
        internal readonly HashSet<Entity> WrittenRings = new();
        internal int FeatureCount;

        private struct DirAccum
        {
            internal int Lanes;
            internal float4 Duration;
            internal float4 Distance;
            internal float OffsetFlowSum;
            internal int OffsetLanes;
        }

        internal RoadTrafficExport(World world)
        {
            _world = world;
            _entities = world.EntityManager;
            _normalizedTime = ReadNormalizedTime();
            _timeFactors = ComputeTimeFactors(_normalizedTime);
        }

        // The native centerline is always emitted from Edge.m_Start towards Edge.m_End.
        // Null means no reliable edge-lane information. None means explicitly restricted.
        internal NativeNetworkDirection? ReadAccess(Entity road, out double? forward, out double? backward)
        {
            forward = backward = null;
            if (!_entities.HasComponent<Road>(road) || !_entities.HasBuffer<SubLane>(road)) return null;
            DirAccum fwd = default, bwd = default;
            bool known = false;
            foreach (var entry in _entities.GetBuffer<SubLane>(road, true))
            {
                var lane = entry.m_SubLane;
                if (!_entities.HasComponent<EdgeLane>(lane) || _entities.HasComponent<NodeLane>(lane) ||
                    !IsCurrent(lane) || _entities.HasComponent<MasterLane>(lane) ||
                    _entities.HasComponent<SecondaryLane>(lane) || !_entities.HasComponent<CarLane>(lane)) continue;
                var delta = _entities.GetComponentData<EdgeLane>(lane).m_EdgeDelta;
                if (Math.Min(delta.x, delta.y) > .5f || Math.Max(delta.x, delta.y) <= .5f) continue;
                if (!ReadCarLane(lane, out var car, out var allowed)) continue;
                known = true;
                if (!allowed || (car.m_Flags & CarLaneFlags.Forbidden) != 0) continue;
                bool twoWay = (car.m_Flags & CarLaneFlags.Twoway) != 0;
                bool hasFlow = _entities.HasComponent<LaneFlow>(lane);
                LaneFlow flow = hasFlow ? _entities.GetComponentData<LaneFlow>(lane) : default;
                float4 dur = hasFlow ? math.max(flow.m_Duration, float4.zero) : float4.zero;
                float4 dist = hasFlow ? math.max(flow.m_Distance, float4.zero) : float4.zero;
                float offset = math.saturate(1f - car.m_FlowOffset / 256f);
                if (twoWay || delta.y > delta.x) Accumulate(ref fwd, dur, dist, offset, hasFlow);
                if (twoWay || delta.x > delta.y) Accumulate(ref bwd, dur, dist, offset, hasFlow);
            }
            if (!known) return null;
            if (fwd.Lanes == 0 && bwd.Lanes == 0) return NativeNetworkDirection.None;

            var data = _entities.GetComponentData<Road>(road);
            var roadDur = math.max(data.m_TrafficFlowDuration0 + data.m_TrafficFlowDuration1, float4.zero);
            var roadDist = math.max(data.m_TrafficFlowDistance0 + data.m_TrafficFlowDistance1, float4.zero);
            if (fwd.Lanes > 0) forward = ResolveFlowSpeed(fwd, roadDur, roadDist, _timeFactors);
            if (bwd.Lanes > 0) backward = ResolveFlowSpeed(bwd, roadDur, roadDist, _timeFactors);
            return forward.HasValue ? (backward.HasValue ? NativeNetworkDirection.Both : NativeNetworkDirection.Forward)
                : NativeNetworkDirection.Backward;
        }

        internal JObject Collect()
        {
            int congestedDirs = 0, freeFlowDirs = 0;
            var roadsObj = new JObject();
            foreach (var road in Roads.Values.OrderBy(r => r.feature))
            {
                if (!road.forward.HasValue && !road.backward.HasValue) continue;
                roadsObj[road.feature.ToString(CultureInfo.InvariantCulture)] = new JArray(
                    road.forward.HasValue ? (JToken)road.forward.Value : JValue.CreateNull(),
                    road.backward.HasValue ? (JToken)road.backward.Value : JValue.CreateNull());
                CountDir(road.forward, ref congestedDirs, ref freeFlowDirs);
                CountDir(road.backward, ref congestedDirs, ref freeFlowDirs);
            }
            Mod.Log.Info($"SKYLENS Atlas road traffic: {roadsObj.Count} matched roads, " +
                $"{congestedDirs} slowed directions (<90% flow), {freeFlowDirs} free-flow directions, " +
                $"time={_normalizedTime:0.000}.");
            return new JObject
            {
                ["schemaVersion"] = 1,
                ["source"] = "cs2:lane-flow",
                ["networkFeatures"] = FeatureCount,
                ["normalizedTime"] = Math.Round(_normalizedTime, 4),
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

        internal bool TryJunctionLane(Entity lane, out CarLane car)
        {
            car = default;
            return IsCurrent(lane) && !_entities.HasComponent<MasterLane>(lane) &&
                !_entities.HasComponent<SecondaryLane>(lane) && _entities.HasComponent<CarLane>(lane) &&
                ReadCarLane(lane, out car, out var allowed) && allowed;
        }

        private bool ReadCarLane(Entity lane, out CarLane car, out bool allowed)
        {
            car = _entities.GetComponentData<CarLane>(lane);
            allowed = false;
            if ((car.m_Flags & (CarLaneFlags.PublicOnly | CarLaneFlags.Runway)) != 0)
                return true;
            if (!_entities.HasComponent<PrefabRef>(lane)) return false;
            var prefab = _entities.GetComponentData<PrefabRef>(lane).m_Prefab;
            if (prefab == Entity.Null || !_entities.Exists(prefab) || !_entities.HasComponent<CarLaneData>(prefab)) return false;
            var data = _entities.GetComponentData<CarLaneData>(prefab);
            allowed = (data.m_RoadTypes & RoadTypes.Car) != 0 &&
                (data.m_RestrictedCarTypes & CarTypes.PersonalCar) == 0;
            return true;
        }

        private bool IsCurrent(Entity entity) => _entities.Exists(entity) &&
            !_entities.HasComponent<Deleted>(entity) && !_entities.HasComponent<Game.Tools.Temp>(entity);

    }
}
