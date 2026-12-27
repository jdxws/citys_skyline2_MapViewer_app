using System;
using System.Collections.Generic;
using System.Globalization;
using Colossal.Mathematics;
using Game.Common;
using Game.Creatures;
using Game.Economy;
using Game.Net;
using Game.Pathfind;
using Game.Prefabs;
using Game.Routes;
using Game.Tools;
using Game.UI;
using Game.Vehicles;
using Newtonsoft.Json;
using Unity.Collections;
using Unity.Entities;
using Unity.Mathematics;

namespace SkylensAtlas.Export.Native
{
    /// <summary>
    /// Exports Route_Centerline.json (passenger and cargo transit routes) directly from ECS without Carto.
    /// </summary>
    internal static class NativeRouteExporter
    {
        private readonly struct RouteWriteState
        {
            internal RouteWriteState(
                string name,
                string colorHex,
                double length,
                string model,
                string objectType,
                int passenger,
                string routeNumber,
                List<int> stopIds,
                bool cyclic,
                string transport,
                double usage,
                int vehicleCount,
                int weight)
            {
                Name = name;
                ColorHex = colorHex;
                Length = length;
                Model = model;
                ObjectType = objectType;
                Passenger = passenger;
                RouteNumber = routeNumber;
                StopIds = stopIds;
                Cyclic = cyclic;
                Transport = transport;
                Usage = usage;
                VehicleCount = vehicleCount;
                Weight = weight;
            }

            internal string Name { get; }
            internal string ColorHex { get; }
            internal double Length { get; }
            internal string Model { get; }
            internal string ObjectType { get; }
            internal int Passenger { get; }
            internal string RouteNumber { get; }
            internal List<int> StopIds { get; }
            internal bool Cyclic { get; }
            internal string Transport { get; }
            internal double Usage { get; }
            internal int VehicleCount { get; }
            internal int Weight { get; }
        }

        private static readonly Action<JsonTextWriter, RouteWriteState> WriteRouteProperties = (w, s) =>
        {
            GeoJsonStreamWriter.WriteProp(w, "Name", s.Name);
            GeoJsonStreamWriter.WriteProp(w, "Color", s.ColorHex);
            GeoJsonStreamWriter.WriteProp(w, "Length", s.Length, 4);
            GeoJsonStreamWriter.WriteProp(w, "Model", s.Model);
            GeoJsonStreamWriter.WriteProp(w, "Object", s.ObjectType);
            GeoJsonStreamWriter.WriteProp(w, "Passenger", s.Passenger);
            GeoJsonStreamWriter.WriteProp(w, "Route", s.RouteNumber);
            GeoJsonStreamWriter.WriteProp(w, "Stop", s.StopIds.Count);
            // Stop entity indices are local to the snapshot. Keep repeat visits in order.
            if (s.ObjectType == "RoutePassenger" && s.StopIds.Count >= 2)
            {
                w.WritePropertyName("StopOrder");
                w.WriteStartArray();
                foreach (var id in s.StopIds) w.WriteValue(id);
                w.WriteEndArray();
                w.WritePropertyName("Cyclic");
                w.WriteValue(s.Cyclic);
            }
            GeoJsonStreamWriter.WriteProp(w, "Transport", s.Transport);
            GeoJsonStreamWriter.WriteProp(w, "Usage", s.Usage, 4);
            GeoJsonStreamWriter.WriteProp(w, "Vehicle", s.VehicleCount);
            GeoJsonStreamWriter.WriteProp(w, "Weight", s.Weight);
        };

        internal static int Export(NativeSharedData shared, string filePath)
        {
            if (shared == null) throw new ArgumentNullException(nameof(shared));

            var projection = NativeProjection.Default;
            var pointsBuffer = new List<double3>(512);

            return GeoJsonStreamWriter.WriteFile(filePath, shared.Capture, writer =>
            {
                using var routeQuery = shared.EntityManager.CreateEntityQuery(new EntityQueryDesc
                {
                    All = new[]
                    {
                        ComponentType.ReadOnly<Game.Routes.Color>(),
                        ComponentType.ReadOnly<PrefabRef>(),
                        ComponentType.ReadOnly<Route>(),
                        ComponentType.ReadOnly<RouteNumber>(),
                        ComponentType.ReadOnly<RouteSegment>(),
                        ComponentType.ReadOnly<RouteVehicle>(),
                        ComponentType.ReadOnly<RouteWaypoint>(),
                        ComponentType.ReadOnly<TransportLine>()
                    },
                    None = new[]
                    {
                        ComponentType.ReadOnly<Deleted>(),
                        ComponentType.ReadOnly<Temp>()
                    }
                });

                using var routeEntities = routeQuery.ToEntityArray(Allocator.Temp);
                using var routePrefabs = routeQuery.ToComponentDataArray<PrefabRef>(Allocator.Temp);
                using var routeComponents = routeQuery.ToComponentDataArray<Route>(Allocator.Temp);
                using var routeColors = routeQuery.ToComponentDataArray<Game.Routes.Color>(Allocator.Temp);
                using var routeNumbers = routeQuery.ToComponentDataArray<RouteNumber>(Allocator.Temp);

                for (var i = 0; i < routeEntities.Length; i++)
                {
                    var routeEntity = routeEntities[i];
                    var route = routeComponents[i];
                    if ((route.m_Flags & RouteFlags.Complete) == 0)
                        continue;

                    var prefabEntity = routePrefabs[i].m_Prefab;
                    if (!shared.TryGetComponent(prefabEntity, out TransportLineData lineData))
                        continue;

                    if (!IsExportableTransportType(lineData.m_TransportType))
                        continue;

                    if (!lineData.m_CargoTransport && !lineData.m_PassengerTransport)
                        continue;

                    if (!shared.TryGetReadOnlyBuffer(routeEntity, out DynamicBuffer<RouteSegment> segments))
                        continue;

                    BuildCenterline(shared, segments, projection, pointsBuffer);
                    if (pointsBuffer.Count < 2)
                        continue;

                    var length = ComputeRouteLength(shared, segments);
                    var hasWaypoints = shared.TryGetReadOnlyBuffer(routeEntity, out DynamicBuffer<RouteWaypoint> waypoints);
                    var stopIds = hasWaypoints ? CollectStopIds(shared, waypoints) : new List<int>();

                    var capacity = 0;
                    var cargoWeight = 0;
                    var passengerCount = 0;
                    var vehicleCount = 0;
                    if (shared.TryGetReadOnlyBuffer(routeEntity, out DynamicBuffer<RouteVehicle> vehicles))
                    {
                        CollectVehicleStats(
                            shared,
                            routeEntity,
                            vehicles,
                            out capacity,
                            out cargoWeight,
                            out passengerCount,
                            out vehicleCount);
                    }

                    var number = routeNumbers[i].m_Number;
                    var numberStr = number.ToString(CultureInfo.InvariantCulture);
                    var hasCustomName = shared.EntityManager.HasComponent<CustomName>(routeEntity);
                    string name;
                    if (hasCustomName)
                    {
                        name = shared.GetLabelName(routeEntity);
                    }
                    else
                    {
                        var prefabName = shared.GetPrefabName(prefabEntity);
                        name = !string.IsNullOrEmpty(prefabName) &&
                               NativeSharedData.TryTranslate("Assets.ROUTE_NAME[" + prefabName + "]", out var translated)
                            ? translated.Replace("{NUMBER}", numberStr)
                            : shared.GetLabelName(routeEntity);
                    }

                    var models = ResolveModelNames(shared, routeEntity);
                    var colorHex = NativeSharedData.FormatRgbHex(routeColors[i].m_Color);

                    string objectType;
                    if (lineData.m_CargoTransport && lineData.m_PassengerTransport)
                        objectType = "RouteCargo, RoutePassenger";
                    else if (lineData.m_CargoTransport)
                        objectType = "RouteCargo";
                    else
                        objectType = "RoutePassenger";

                    var transport = FormatTransportType(lineData.m_TransportType);
                    double usage = 0d;
                    if (capacity > 0)
                    {
                        var load = lineData.m_CargoTransport ? cargoWeight : passengerCount;
                        usage = Math.Round((double)load / capacity * 100d, 4);
                    }

                    var state = new RouteWriteState(
                        name,
                        colorHex,
                        length,
                        models,
                        objectType,
                        passengerCount,
                        numberStr,
                        stopIds,
                        hasWaypoints && segments.Length == waypoints.Length,
                        transport,
                        usage,
                        vehicleCount,
                        cargoWeight);

                    writer.WriteLineStringFeature(pointsBuffer, state, WriteRouteProperties);
                }
            });
        }

        internal static Bezier4x3 TrimBezier(Bezier4x3 curve, float t0, float t1)
        {
            var u0 = 1f - t0;
            var u1 = 1f - t1;
            var q1 = u0 * u0 * u0 * curve.a + 3f * t0 * u0 * u0 * curve.b + 3f * t0 * t0 * u0 * curve.c + t0 * t0 * t0 * curve.d;
            var q2 = u0 * u0 * u1 * curve.a + (2f * t0 * u0 * u1 + t1 * u0 * u0) * curve.b + (2f * t0 * t1 * u0 + t0 * t0 * u1) * curve.c + t0 * t0 * t1 * curve.d;
            var q3 = u0 * u1 * u1 * curve.a + (2f * t1 * u0 * u1 + t0 * u1 * u1) * curve.b + (2f * t0 * t1 * u1 + t1 * t1 * u0) * curve.c + t0 * t1 * t1 * curve.d;
            var q4 = u1 * u1 * u1 * curve.a + 3f * t1 * u1 * u1 * curve.b + 3f * t1 * t1 * u1 * curve.c + t1 * t1 * t1 * curve.d;
            return new Bezier4x3(q1, q2, q3, q4);
        }

        internal static bool IsStraightLine(Bezier4x3 curve, float threshold)
        {
            var seg = new Line3.Segment(curve.a, curve.d);
            var distB = MathUtils.Distance(seg, curve.b, out _);
            if (distB > threshold) return false;
            var distC = MathUtils.Distance(seg, curve.c, out _);
            return distC <= threshold;
        }

        internal static void InterpolateCurveWgs84(
            Bezier4x3 curve,
            List<double3> output,
            NativeProjection projection,
            float threshold,
            float gap,
            bool includeEnd,
            out double3 endPoint)
        {
            if (IsStraightLine(curve, threshold))
            {
                output.Add(projection.WorldToWgs84(curve.a));
                endPoint = projection.WorldToWgs84(curve.d);
                if (includeEnd)
                    output.Add(endPoint);
                return;
            }

            var length = MathUtils.Length(curve);
            var sections = (int)Math.Ceiling(length / Math.Max(0.25f, gap));
            if (sections < 1) sections = 1;
            if (sections > 2048) sections = 2048;

            var totalSteps = sections + 1;
            var previous = curve.a;
            endPoint = projection.WorldToWgs84(curve.d);

            for (var s = 0; s <= totalSteps; s++)
            {
                var pt = MathUtils.Position(curve, (float)s / totalSteps);
                var wgs = projection.WorldToWgs84(pt);
                if (s == 0)
                {
                    output.Add(wgs);
                }
                else if (s == totalSteps)
                {
                    endPoint = wgs;
                    if (includeEnd)
                        output.Add(wgs);
                }
                else if (!previous.Equals(pt))
                {
                    output.Add(wgs);
                    previous = pt;
                }
            }
        }

        private static void BuildCenterline(
            NativeSharedData shared,
            DynamicBuffer<RouteSegment> segments,
            NativeProjection projection,
            List<double3> output)
        {
            output.Clear();
            var hasFirst = false;
            var hasPrev = false;
            var firstPoint = float3.zero;
            var previousPoint = float3.zero;
            var previousTransformed = double3.zero;

            for (var i = 0; i < segments.Length; i++)
            {
                var segEntity = segments[i].m_Segment;
                if (!shared.TryGetReadOnlyBuffer(segEntity, out DynamicBuffer<PathElement> pathElements))
                    continue;

                for (var j = 0; j < pathElements.Length; j++)
                {
                    var path = pathElements[j];
                    if (path.m_Target == Entity.Null ||
                        shared.EntityManager.HasComponent<Game.Net.OutsideConnection>(path.m_Target) ||
                        !shared.TryGetComponent(path.m_Target, out Curve curveComponent))
                    {
                        continue;
                    }

                    var curve = TrimBezier(curveComponent.m_Bezier, path.m_TargetDelta.x, path.m_TargetDelta.y);
                    if (!hasFirst)
                    {
                        firstPoint = curve.a;
                        hasFirst = true;
                    }

                    if (hasPrev && !previousPoint.Equals(curve.a))
                        output.Add(previousTransformed);

                    InterpolateCurveWgs84(curve, output, projection, 2f, 4f, includeEnd: false, out previousTransformed);
                    previousPoint = curve.d;
                    hasPrev = true;
                }
            }

            if (hasPrev && (!hasFirst || !previousPoint.Equals(firstPoint)))
                output.Add(previousTransformed);
        }

        private static bool IsExportableTransportType(TransportType type)
        {
            return type == TransportType.Bus
                || type == TransportType.Ferry
                || type == TransportType.Train
                || type == TransportType.Tram
                || type == TransportType.Ship
                || type == TransportType.Subway;
        }

        private static string FormatTransportType(TransportType type)
        {
            return type switch
            {
                TransportType.Airplane => "Airplane",
                TransportType.Bus => "Bus",
                TransportType.Ferry => "Ferry",
                TransportType.Helicopter => "Helicopter",
                TransportType.Ship => "Ship",
                TransportType.Subway => "Subway",
                TransportType.Taxi => "Taxi",
                TransportType.Train => "Train",
                TransportType.Tram => "Tram",
                _ => "None"
            };
        }

        private static float ComputeRouteLength(NativeSharedData shared, DynamicBuffer<RouteSegment> segments)
        {
            var total = 0f;
            for (var i = 0; i < segments.Length; i++)
            {
                if (shared.TryGetComponent(segments[i].m_Segment, out PathInformation pathInfo))
                    total += pathInfo.m_Distance;
            }
            return total;
        }

        private static List<int> CollectStopIds(NativeSharedData shared, DynamicBuffer<RouteWaypoint> waypoints)
        {
            var ids = new List<int>(waypoints.Length);
            for (var i = 0; i < waypoints.Length; i++)
            {
                if (shared.TryGetComponent(waypoints[i].m_Waypoint, out Connected connected) &&
                    connected.m_Connected != Entity.Null &&
                    shared.EntityManager.Exists(connected.m_Connected) &&
                    shared.EntityManager.HasComponent<Game.Routes.TransportStop>(connected.m_Connected) &&
                    !shared.EntityManager.HasComponent<Game.Routes.TaxiStand>(connected.m_Connected))
                {
                    ids.Add(connected.m_Connected.Index);
                }
            }
            return ids;
        }

        private static void CollectVehicleStats(
            NativeSharedData shared,
            Entity routeEntity,
            DynamicBuffer<RouteVehicle> vehicles,
            out int capacity,
            out int cargoWeight,
            out int passengerCount,
            out int vehicleCount)
        {
            capacity = 0;
            cargoWeight = 0;
            passengerCount = 0;
            vehicleCount = 0;

            for (var i = 0; i < vehicles.Length; i++)
            {
                var vehicle = vehicles[i].m_Vehicle;
                if (!IsValidRouteVehicle(shared, routeEntity, vehicle))
                    continue;

                vehicleCount++;

                if (shared.TryGetReadOnlyBuffer(vehicle, out DynamicBuffer<LayoutElement> layout) && layout.Length > 0)
                {
                    for (var j = 0; j < layout.Length; j++)
                    {
                        var cabin = layout[j].m_Vehicle;
                        AccumulateUnitStats(shared, cabin, ref capacity, ref cargoWeight, ref passengerCount);
                    }
                }
                else
                {
                    AccumulateUnitStats(shared, vehicle, ref capacity, ref cargoWeight, ref passengerCount);
                }
            }
        }

        private static void AccumulateUnitStats(
            NativeSharedData shared,
            Entity unit,
            ref int capacity,
            ref int cargoWeight,
            ref int passengerCount)
        {
            if (!shared.TryGetComponent(unit, out PrefabRef prefabRef))
                return;

            if (shared.TryGetReadOnlyBuffer(unit, out DynamicBuffer<Passenger> passengers) &&
                shared.TryGetComponent(prefabRef.m_Prefab, out PublicTransportVehicleData passengerData))
            {
                passengerCount += passengers.Length;
                capacity += passengerData.m_PassengerCapacity;
            }

            if (shared.TryGetReadOnlyBuffer(unit, out DynamicBuffer<Game.Economy.Resources> resources) &&
                shared.TryGetComponent(prefabRef.m_Prefab, out CargoTransportVehicleData cargoData))
            {
                capacity += cargoData.m_CargoCapacity;
                for (var r = 0; r < resources.Length; r++)
                    cargoWeight += resources[r].m_Amount;
            }
        }

        private static bool IsValidRouteVehicle(NativeSharedData shared, Entity routeEntity, Entity vehicle)
        {
            if (!shared.TryGetComponent(vehicle, out CurrentRoute currentRoute) || currentRoute.m_Route != routeEntity)
                return false;

            if (shared.TryGetComponent(vehicle, out Game.Vehicles.PublicTransport pub) &&
                (pub.m_State & PublicTransportFlags.EnRoute) != 0)
            {
                return true;
            }

            if (shared.TryGetComponent(vehicle, out Game.Vehicles.CargoTransport cargo) &&
                (cargo.m_State & CargoTransportFlags.EnRoute) != 0)
            {
                return true;
            }

            return false;
        }

        private static string ResolveModelNames(NativeSharedData shared, Entity routeEntity)
        {
            if (!shared.TryGetReadOnlyBuffer(routeEntity, out DynamicBuffer<VehicleModel> models) || models.Length == 0)
                return string.Empty;

            var names = new List<string>(models.Length);
            for (var i = 0; i < models.Length; i++)
            {
                var modelName = shared.GetLocalizedAssetName(models[i].m_PrimaryPrefab);
                if (!string.IsNullOrEmpty(modelName))
                    names.Add(modelName);
            }
            return string.Join(", ", names);
        }
    }
}
