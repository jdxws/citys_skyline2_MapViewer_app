using System;
using System.Collections.Generic;
using Colossal.Mathematics;
using Game.Areas;
using Game.Common;
using Game.Tools;
using Newtonsoft.Json;
using Unity.Collections;
using Unity.Entities;
using Unity.Mathematics;

namespace SkylensAtlas.Export.Native
{
    /// <summary>
    /// Exports Area_Boundary.json (Districts, MapTiles, and non-excluded Areas) directly from ECS without Carto.
    /// </summary>
    internal static class NativeAreaExporter
    {
        private sealed class AreaAggregate
        {
            internal double AgeSum;
            internal int Company;
            internal int Employee;
            internal int Household;
            internal int Labor;
            internal long Profit;
            internal int ResidentFemale;
            internal int ResidentMale;
            internal long Wage;

            internal void Add(NativeBuildingStat stat)
            {
                AgeSum += stat.AgeSum;
                Company += stat.Company;
                Employee += stat.Employee;
                Household += stat.Household;
                Labor += stat.Labor;
                Profit += stat.Profit;
                ResidentFemale += stat.ResidentFemale;
                ResidentMale += stat.ResidentMale;
                Wage += stat.Wage;
            }

            internal double GetAverageAge()
            {
                var residents = ResidentFemale + ResidentMale;
                return residents > 0 ? Math.Round(AgeSum / (double)residents, 1) : 0d;
            }

            internal double GetAverageProfit()
            {
                return Company > 0 ? Math.Round(Profit / (double)Company, 2) : 0d;
            }

            internal double GetAverageWage()
            {
                return Labor > 0 ? Math.Round(Wage / (double)Labor, 2) : 0d;
            }

            internal double GetSexRatio()
            {
                return ResidentFemale > 0 ? Math.Round((double)ResidentMale / ResidentFemale * 100d, 4) : 0d;
            }
        }

        private readonly struct MapTileEntry
        {
            internal MapTileEntry(Entity entity, float2 min, float2 max, Triangle2[] triangles)
            {
                Entity = entity;
                Min = min;
                Max = max;
                Triangles = triangles;
            }

            internal Entity Entity { get; }
            internal float2 Min { get; }
            internal float2 Max { get; }
            internal Triangle2[] Triangles { get; }
        }

        private readonly struct AreaWriteState
        {
            internal AreaWriteState(string name, double area, string objectType, bool unlocked, AreaAggregate aggregate)
            {
                Name = name;
                Area = area;
                ObjectType = objectType;
                Unlocked = unlocked;
                Aggregate = aggregate;
            }

            internal string Name { get; }
            internal double Area { get; }
            internal string ObjectType { get; }
            internal bool Unlocked { get; }
            internal AreaAggregate Aggregate { get; }
        }

        private static readonly Action<JsonTextWriter, AreaWriteState> WriteAreaProperties = (w, s) =>
        {
            var agg = s.Aggregate;
            GeoJsonStreamWriter.WriteProp(w, "Name", s.Name);
            GeoJsonStreamWriter.WriteProp(w, "Age", agg != null ? agg.GetAverageAge() : 0d, 1);
            GeoJsonStreamWriter.WriteProp(w, "Area", s.Area, 3);
            GeoJsonStreamWriter.WriteProp(w, "Company", agg != null ? agg.Company : 0);
            GeoJsonStreamWriter.WriteProp(w, "Employee", agg != null ? agg.Employee : 0);
            GeoJsonStreamWriter.WriteProp(w, "Household", agg != null ? agg.Household : 0);
            GeoJsonStreamWriter.WriteProp(w, "Labor", agg != null ? agg.Labor : 0);
            GeoJsonStreamWriter.WriteProp(w, "Object", s.ObjectType);
            // Retain Profit as the per-company average for legacy clients.
            GeoJsonStreamWriter.WriteProp(w, "Profit", agg != null ? agg.GetAverageProfit() : 0d, 2);
            if (s.ObjectType == "District")
            {
                w.WritePropertyName("ProfitTotal");
                w.WriteValue(agg?.Profit ?? 0L);
            }
            GeoJsonStreamWriter.WriteProp(w, "Resident_Female", agg != null ? agg.ResidentFemale : 0);
            GeoJsonStreamWriter.WriteProp(w, "Resident_Male", agg != null ? agg.ResidentMale : 0);
            GeoJsonStreamWriter.WriteProp(w, "SexRatio", agg != null ? agg.GetSexRatio() : 0d, 4);
            GeoJsonStreamWriter.WriteProp(w, "Unlocked", s.Unlocked);
            GeoJsonStreamWriter.WriteProp(w, "Wage", agg != null ? agg.GetAverageWage() : 0d, 2);
        };

        internal static int Export(NativeSharedData shared, string filePath)
        {
            if (shared == null) throw new ArgumentNullException(nameof(shared));

            var aggregatesByArea = AggregateBuildingStats(shared);
            var projection = NativeProjection.Default;
            var ringBuffer = new List<double3>(64);

            return GeoJsonStreamWriter.WriteFile(filePath, shared.Capture, writer =>
            {
                using var areaQuery = shared.EntityManager.CreateEntityQuery(new EntityQueryDesc
                {
                    All = new[]
                    {
                        ComponentType.ReadOnly<Area>(),
                        ComponentType.ReadOnly<Game.Areas.Geometry>(),
                        ComponentType.ReadOnly<Node>()
                    },
                    None = new[]
                    {
                        ComponentType.ReadOnly<Deleted>(),
                        ComponentType.ReadOnly<Extractor>(),
                        ComponentType.ReadOnly<Navigation>(),
                        ComponentType.ReadOnly<Space>(),
                        ComponentType.ReadOnly<Storage>(),
                        ComponentType.ReadOnly<Surface>(),
                        ComponentType.ReadOnly<Temp>()
                    }
                });

                using var entities = areaQuery.ToEntityArray(Allocator.Temp);
                using var geometries = areaQuery.ToComponentDataArray<Game.Areas.Geometry>(Allocator.Temp);

                for (var i = 0; i < entities.Length; i++)
                {
                    var areaEntity = entities[i];
                    if (!shared.TryGetReadOnlyBuffer(areaEntity, out DynamicBuffer<Node> nodes) || nodes.Length < 3)
                        continue;

                    ProjectNodesCounterclockwise(nodes, projection, ringBuffer);
                    if (ringBuffer.Count < 3)
                        continue;

                    var isDistrict = shared.EntityManager.HasComponent<District>(areaEntity);
                    var isMapTile = shared.EntityManager.HasComponent<MapTile>(areaEntity);
                    var unlocked = isMapTile && !shared.EntityManager.HasComponent<Game.Common.Native>(areaEntity);

                    string objectType;
                    if (isDistrict && isMapTile) objectType = "District, MapTile";
                    else if (isDistrict) objectType = "District";
                    else if (isMapTile) objectType = "MapTile";
                    else objectType = "None";

                    var name = isDistrict && !isMapTile
                        ? shared.GetLabelName(areaEntity)
                        : shared.GetDebugName(areaEntity);

                    aggregatesByArea.TryGetValue(areaEntity, out var aggregate);
                    if (objectType == "District" && aggregate != null)
                    {
                        shared.Capture.DistrictResidents += aggregate.ResidentMale + aggregate.ResidentFemale;
                        shared.Capture.DistrictAgeDays += aggregate.AgeSum;
                    }
                    var state = new AreaWriteState(name, geometries[i].m_SurfaceArea, objectType, unlocked, aggregate);
                    writer.WritePolygonFeature(ringBuffer, null, state, WriteAreaProperties);
                }
            });
        }

        internal static void ProjectNodesCounterclockwise(
            DynamicBuffer<Node> nodes,
            NativeProjection projection,
            List<double3> output)
        {
            output.Clear();
            var count = nodes.Length;
            if (count < 3) return;

            var isCcw = IsCounterclockwise(nodes);
            if (isCcw)
            {
                for (var i = 0; i < count; i++)
                    output.Add(projection.WorldToWgs84(nodes[i].m_Position));
            }
            else
            {
                for (var i = count - 1; i >= 0; i--)
                    output.Add(projection.WorldToWgs84(nodes[i].m_Position));
            }
        }

        internal static bool IsCounterclockwise(DynamicBuffer<Node> nodes)
        {
            var count = nodes.Length;
            if (count < 3) return true;

            double signedArea2 = 0d;
            for (var i = 0; i < count; i++)
            {
                var p0 = nodes[i].m_Position;
                var p1 = nodes[(i + 1) % count].m_Position;
                signedArea2 += (double)p0.x * p1.z - (double)p1.x * p0.z;
            }
            return signedArea2 >= 0d;
        }

        private static Dictionary<Entity, AreaAggregate> AggregateBuildingStats(NativeSharedData shared)
        {
            var map = new Dictionary<Entity, AreaAggregate>();
            var stats = shared.BuildingStats;
            if (stats.Count == 0)
                return map;

            // 1. Aggregate every building into its CurrentDistrict.
            for (var i = 0; i < stats.Count; i++)
            {
                var stat = stats[i];
                var district = stat.Address.District;
                if (district == Entity.Null) continue;

                if (!map.TryGetValue(district, out var agg))
                {
                    agg = new AreaAggregate();
                    map[district] = agg;
                }
                agg.Add(stat);
            }

            // 2. Build spatial grid over MapTile triangles and aggregate buildings into their containing MapTile.
            var mapTiles = CollectMapTiles(shared, out var worldMin, out var worldMax);
            if (mapTiles.Count == 0)
                return map;

            const int gridRes = 32;
            var spanX = Math.Max(1f, worldMax.x - worldMin.x);
            var spanZ = Math.Max(1f, worldMax.y - worldMin.y);
            var grid = new List<int>[gridRes * gridRes];

            for (var t = 0; t < mapTiles.Count; t++)
            {
                var tile = mapTiles[t];
                var gx0 = ClampGrid((int)Math.Floor((tile.Min.x - worldMin.x) / spanX * gridRes), gridRes);
                var gx1 = ClampGrid((int)Math.Floor((tile.Max.x - worldMin.x) / spanX * gridRes), gridRes);
                var gz0 = ClampGrid((int)Math.Floor((tile.Min.y - worldMin.y) / spanZ * gridRes), gridRes);
                var gz1 = ClampGrid((int)Math.Floor((tile.Max.y - worldMin.y) / spanZ * gridRes), gridRes);

                for (var gz = gz0; gz <= gz1; gz++)
                {
                    var row = gz * gridRes;
                    for (var gx = gx0; gx <= gx1; gx++)
                    {
                        var cellList = grid[row + gx];
                        if (cellList == null)
                        {
                            cellList = new List<int>(4);
                            grid[row + gx] = cellList;
                        }
                        cellList.Add(t);
                    }
                }
            }

            for (var i = 0; i < stats.Count; i++)
            {
                var stat = stats[i];
                if (!shared.TryGetComponent(stat.Entity, out Game.Objects.Transform transform))
                    continue;

                var pos = transform.m_Position.xz;
                if (pos.x < worldMin.x || pos.x > worldMax.x || pos.y < worldMin.y || pos.y > worldMax.y)
                    continue;

                var gx = ClampGrid((int)Math.Floor((pos.x - worldMin.x) / spanX * gridRes), gridRes);
                var gz = ClampGrid((int)Math.Floor((pos.y - worldMin.y) / spanZ * gridRes), gridRes);
                var candidates = grid[gz * gridRes + gx];
                if (candidates == null) continue;

                for (var c = 0; c < candidates.Count; c++)
                {
                    var tile = mapTiles[candidates[c]];
                    if (pos.x < tile.Min.x || pos.x > tile.Max.x || pos.y < tile.Min.y || pos.y > tile.Max.y)
                        continue;

                    if (ContainsPoint(tile.Triangles, pos))
                    {
                        if (!map.TryGetValue(tile.Entity, out var agg))
                        {
                            agg = new AreaAggregate();
                            map[tile.Entity] = agg;
                        }
                        agg.Add(stat);
                        break;
                    }
                }
            }

            return map;
        }

        private static List<MapTileEntry> CollectMapTiles(NativeSharedData shared, out float2 worldMin, out float2 worldMax)
        {
            var result = new List<MapTileEntry>();
            worldMin = new float2(float.MaxValue, float.MaxValue);
            worldMax = new float2(float.MinValue, float.MinValue);

            using var mapTileQuery = shared.EntityManager.CreateEntityQuery(new EntityQueryDesc
            {
                All = new[]
                {
                    ComponentType.ReadOnly<Area>(),
                    ComponentType.ReadOnly<MapTile>(),
                    ComponentType.ReadOnly<Node>(),
                    ComponentType.ReadOnly<Triangle>()
                },
                None = new[]
                {
                    ComponentType.ReadOnly<Deleted>(),
                    ComponentType.ReadOnly<Extractor>(),
                    ComponentType.ReadOnly<Navigation>(),
                    ComponentType.ReadOnly<Space>(),
                    ComponentType.ReadOnly<Storage>(),
                    ComponentType.ReadOnly<Surface>(),
                    ComponentType.ReadOnly<Temp>()
                }
            });

            using var entities = mapTileQuery.ToEntityArray(Allocator.Temp);
            for (var i = 0; i < entities.Length; i++)
            {
                var entity = entities[i];
                if (!shared.TryGetReadOnlyBuffer(entity, out DynamicBuffer<Node> nodes) ||
                    !shared.TryGetReadOnlyBuffer(entity, out DynamicBuffer<Triangle> triangles) ||
                    triangles.Length == 0)
                {
                    continue;
                }

                var min = new float2(float.MaxValue, float.MaxValue);
                var max = new float2(float.MinValue, float.MinValue);
                var tris = new Triangle2[triangles.Length];
                for (var t = 0; t < triangles.Length; t++)
                {
                    var tri = AreaUtils.GetTriangle2(nodes, triangles[t]);
                    tris[t] = tri;
                    min = math.min(min, math.min(tri.a, math.min(tri.b, tri.c)));
                    max = math.max(max, math.max(tri.a, math.max(tri.b, tri.c)));
                }

                worldMin = math.min(worldMin, min);
                worldMax = math.max(worldMax, max);
                result.Add(new MapTileEntry(entity, min, max, tris));
            }

            return result;
        }

        private static bool ContainsPoint(Triangle2[] triangles, float2 point)
        {
            for (var i = 0; i < triangles.Length; i++)
            {
                if (MathUtils.Intersect(triangles[i], point))
                    return true;
            }
            return false;
        }

        private static int ClampGrid(int index, int resolution)
        {
            if (index < 0) return 0;
            if (index >= resolution) return resolution - 1;
            return index;
        }
    }
}
