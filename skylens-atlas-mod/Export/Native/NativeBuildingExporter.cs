using System;
using System.Collections.Generic;
using Colossal.Mathematics;
using Game.Areas;
using Game.Buildings;
using Game.Common;
using Game.Economy;
using Game.Objects;
using Game.Prefabs;
using Game.Tools;
using Newtonsoft.Json;
using Unity.Collections;
using Unity.Entities;
using Unity.Mathematics;

namespace SkylensAtlas.Export.Native
{
    /// <summary>
    /// Exports Building_Boundary.json (Buildings, Extractors, and Landfills) directly from ECS without Carto.
    /// </summary>
    internal static class NativeBuildingExporter
    {
        private readonly struct BuildingWriteState
        {
            internal BuildingWriteState(
                NativeBuildingStat stat,
                NativeZoningInfo zoning,
                string name,
                string districtName,
                string streetName,
                string assetName,
                string productName)
            {
                Stat = stat;
                Zoning = zoning;
                Name = name;
                DistrictName = districtName;
                StreetName = streetName;
                AssetName = assetName;
                ProductName = productName;
            }

            internal NativeBuildingStat Stat { get; }
            internal NativeZoningInfo Zoning { get; }
            internal string Name { get; }
            internal string DistrictName { get; }
            internal string StreetName { get; }
            internal string AssetName { get; }
            internal string ProductName { get; }
        }

        private static readonly Action<JsonTextWriter, BuildingWriteState> WriteBuildingProperties = (w, s) =>
        {
            var stat = s.Stat;
            var zoning = s.Zoning;
            // Entity.Index is only a join key within this snapshot, never a persistent building ID.
            if (stat.ObjectType == "Building")
                GeoJsonStreamWriter.WriteProp(w, "entity_index", stat.Entity.Index);
            GeoJsonStreamWriter.WriteProp(w, "Name", s.Name);
            GeoJsonStreamWriter.WriteProp(w, "Address_District", s.DistrictName);
            GeoJsonStreamWriter.WriteProp(w, "Address_Street", s.StreetName);
            GeoJsonStreamWriter.WriteProp(w, "Address_Number", stat.Address.Number);
            GeoJsonStreamWriter.WriteProp(w, "Age", stat.GetAverageAge(), 1);
            GeoJsonStreamWriter.WriteProp(w, "Asset", s.AssetName);
            GeoJsonStreamWriter.WriteProp(w, "Brand", stat.BrandName);
            GeoJsonStreamWriter.WriteProp(w, "Category", stat.Category.ToString("G"));
            GeoJsonStreamWriter.WriteProp(w, "Elevation", stat.Elevation, 4);
            GeoJsonStreamWriter.WriteProp(w, "Employee", stat.Employee);
            GeoJsonStreamWriter.WriteProp(w, "Household", stat.Household);
            GeoJsonStreamWriter.WriteProp(w, "Labor", stat.Labor);
            GeoJsonStreamWriter.WriteProp(w, "Level", stat.Level);
            GeoJsonStreamWriter.WriteProp(w, "Object", stat.ObjectType);
            GeoJsonStreamWriter.WriteProp(w, "Product", s.ProductName);
            GeoJsonStreamWriter.WriteProp(w, "Profit", stat.GetAverageProfit(), 2);
            GeoJsonStreamWriter.WriteProp(w, "Resident_Female", stat.ResidentFemale);
            GeoJsonStreamWriter.WriteProp(w, "Resident_Male", stat.ResidentMale);
            GeoJsonStreamWriter.WriteProp(w, "SexRatio", stat.GetSexRatio(), 4);
            GeoJsonStreamWriter.WriteProp(w, "Theme", zoning.ThemeName);
            GeoJsonStreamWriter.WriteProp(w, "Wage", stat.GetAverageWage(), 2);
            GeoJsonStreamWriter.WriteProp(w, "Zone", zoning.Name);
            GeoJsonStreamWriter.WriteProp(w, "Zoning", zoning.Category.ToString("G"));
        };

        internal static int Export(NativeSharedData shared, string filePath)
        {
            if (shared == null) throw new ArgumentNullException(nameof(shared));

            var circularPrefabs = CollectCircularBuildingPrefabs(shared);
            var projection = NativeProjection.Default;
            var quadRing = new double3[4];
            var dynamicRing = new List<double3>(64);

            return GeoJsonStreamWriter.WriteFile(filePath, shared.Capture, writer =>
            {
                // 1. Export all standard buildings.
                var stats = shared.BuildingStats;
                for (var i = 0; i < stats.Count; i++)
                {
                    var stat = stats[i];
                    if (!shared.TryGetComponent(stat.Prefab, out BuildingData buildingData) ||
                        !shared.TryGetComponent(stat.Entity, out Game.Objects.Transform transform))
                    {
                        continue;
                    }

                    var lotSize = buildingData.m_LotSize;
                    IReadOnlyList<double3> ring;

                    if (circularPrefabs.Contains(stat.Prefab))
                    {
                        var radius = math.min(lotSize.x, lotSize.y) * 4f;
                        if (radius <= 0.01f) continue;

                        BuildCircleRingCounterclockwise(transform.m_Position, radius, projection, dynamicRing);
                        ring = dynamicRing;
                    }
                    else
                    {
                        var corners = BuildingUtils.CalculateCorners(transform, lotSize);
                        BuildQuadRingCounterclockwise(corners, projection, quadRing);
                        ring = quadRing;
                    }

                    WriteFeature(writer, shared, stat, ring);
                }

                // 2. Export affiliated Extractor and Landfill lot areas.
                ExportAffiliatedAreas(writer, shared, projection, dynamicRing);
            });
        }

        private static void ExportAffiliatedAreas(
            GeoJsonStreamWriter writer,
            NativeSharedData shared,
            NativeProjection projection,
            List<double3> ringBuffer)
        {
            using var areaQuery = shared.EntityManager.CreateEntityQuery(new EntityQueryDesc
            {
                All = new[]
                {
                    ComponentType.ReadOnly<Area>(),
                    ComponentType.ReadOnly<Owner>(),
                    ComponentType.ReadOnly<Game.Areas.Geometry>(),
                    ComponentType.ReadOnly<PrefabRef>(),
                    ComponentType.ReadOnly<Node>()
                },
                None = new[]
                {
                    ComponentType.ReadOnly<Deleted>(),
                    ComponentType.ReadOnly<District>(),
                    ComponentType.ReadOnly<MapTile>(),
                    ComponentType.ReadOnly<Space>(),
                    ComponentType.ReadOnly<Game.Areas.Surface>(),
                    ComponentType.ReadOnly<Temp>()
                }
            });

            using var entities = areaQuery.ToEntityArray(Allocator.Temp);
            using var owners = areaQuery.ToComponentDataArray<Owner>(Allocator.Temp);
            using var geometries = areaQuery.ToComponentDataArray<Game.Areas.Geometry>(Allocator.Temp);
            using var prefabs = areaQuery.ToComponentDataArray<PrefabRef>(Allocator.Temp);

            for (var i = 0; i < entities.Length; i++)
            {
                var areaEntity = entities[i];
                var ownerEntity = owners[i].m_Owner;
                var prefabEntity = prefabs[i].m_Prefab;
                var isStorage = shared.EntityManager.HasComponent<Storage>(areaEntity);

                // For non-storage extractor areas, skip nested navigation sub-areas whose owner itself has an Owner.
                if (!isStorage && ownerEntity != Entity.Null && shared.EntityManager.HasComponent<Owner>(ownerEntity))
                    continue;

                if (!shared.TryGetReadOnlyBuffer(areaEntity, out DynamicBuffer<Node> nodes) || nodes.Length < 3)
                    continue;

                NativeAreaExporter.ProjectNodesCounterclockwise(nodes, projection, ringBuffer);
                if (ringBuffer.Count < 3)
                    continue;

                var stat = new NativeBuildingStat
                {
                    Entity = areaEntity,
                    Prefab = prefabEntity,
                    MainBuilding = shared.TryGetComponent(ownerEntity, out Attachment attachment)
                        ? attachment.m_Attached
                        : ownerEntity,
                    ObjectType = "Extractor",
                    Elevation = geometries[i].m_CenterPosition.y,
                    ZoningIndex = shared.UnzonedIndex
                };

                if (isStorage)
                {
                    if (shared.TryGetComponent(prefabEntity, out StorageAreaData storageData))
                    {
                        stat.ObjectType = "Landfill";
                        stat.Product = storageData.m_Resources;
                        if ((storageData.m_Resources & Resource.Garbage) != 0)
                            stat.Category |= NativeBuildingCategory.Landfill;
                    }
                }
                else if (shared.TryGetComponent(ownerEntity, out PrefabRef ownerPrefab) &&
                         shared.TryGetComponent(ownerPrefab.m_Prefab, out BuildingPropertyData ownerProperty))
                {
                    var product = ownerProperty.m_AllowedManufactured;
                    stat.Product = product;
                    stat.Category |= ClassifyExtractorCategory(product);
                }

                if (shared.TryGetComponent(ownerEntity, out Building ownerBuilding))
                {
                    var district = shared.TryGetComponent(ownerEntity, out CurrentDistrict currentDistrict)
                        ? currentDistrict.m_District
                        : Entity.Null;

                    if (shared.TryResolveAddress(ownerEntity, ownerBuilding.m_RoadEdge, ownerBuilding.m_CurvePosition, out var road, out var number))
                        stat.Address = new NativeAddress(district, road, number);
                    else
                        stat.Address = new NativeAddress(district, Entity.Null, 0);
                }

                WriteFeature(writer, shared, stat, ringBuffer);
            }
        }

        private static void WriteFeature(
            GeoJsonStreamWriter writer,
            NativeSharedData shared,
            NativeBuildingStat stat,
            IReadOnlyList<double3> ring)
        {
            var zoning = shared.GetZoningInfo(stat.ZoningIndex);
            var name = shared.GetLabelName(stat.Entity);
            var districtName = shared.GetLabelName(stat.Address.District);
            var streetName = shared.GetLabelName(stat.Address.Street);
            var assetName = shared.GetLocalizedAssetName(stat.Prefab);
            var productName = shared.GetLocalizedProducts(stat.Product);

            var state = new BuildingWriteState(stat, zoning, name, districtName, streetName, assetName, productName);
            writer.WritePolygonFeature(ring, null, state, WriteBuildingProperties);
        }

        private static HashSet<Entity> CollectCircularBuildingPrefabs(NativeSharedData shared)
        {
            var result = new HashSet<Entity>();
            using var query = shared.EntityManager.CreateEntityQuery(
                ComponentType.ReadOnly<BuildingData>(),
                ComponentType.ReadOnly<PrefabData>());

            using var entities = query.ToEntityArray(Allocator.Temp);
            using var prefabs = query.ToComponentDataArray<PrefabData>(Allocator.Temp);
            for (var i = 0; i < entities.Length; i++)
            {
                if (shared.PrefabSystem.TryGetPrefab(prefabs[i], out BuildingPrefab buildingPrefab) &&
                    buildingPrefab != null &&
                    buildingPrefab.m_Circular)
                {
                    result.Add(entities[i]);
                }
            }

            return result;
        }

        internal static int CountCircleInterpolationPoints(float radius, float threshold = 0.2f)
        {
            if (radius <= 0f) return 6;
            var ratio = threshold / (2.0 * radius);
            if (ratio >= 1.0) return 6;
            var angle = 4.0 * Math.Asin(Math.Sqrt(ratio));
            if (angle <= 1e-6) return 64;
            var count = (int)Math.Ceiling(2.0 * Math.PI / angle);
            if (count < 6) return 6;
            if (count > 256) return 256;
            return count;
        }

        private static void BuildCircleRingCounterclockwise(
            float3 center,
            float radius,
            NativeProjection projection,
            List<double3> output)
        {
            output.Clear();
            var pointsCount = CountCircleInterpolationPoints(radius);
            var step = 2.0 * Math.PI / pointsCount;
            for (var i = 0; i < pointsCount; i++)
            {
                var theta = step * i;
                var wx = center.x - radius * Math.Sin(theta);
                var wz = center.z + radius * Math.Cos(theta);
                output.Add(projection.WorldToWgs84(wx, center.y, wz));
            }
        }

        private static void BuildQuadRingCounterclockwise(
            Quad3 corners,
            NativeProjection projection,
            double3[] output)
        {
            var isCcw = IsQuadCounterclockwise(corners);
            output[0] = projection.WorldToWgs84(corners.a);
            output[1] = projection.WorldToWgs84(isCcw ? corners.b : corners.d);
            output[2] = projection.WorldToWgs84(corners.c);
            output[3] = projection.WorldToWgs84(isCcw ? corners.d : corners.b);
        }

        private static bool IsQuadCounterclockwise(Quad3 q)
        {
            var area2 =
                ((double)q.a.x * q.b.z - (double)q.b.x * q.a.z) +
                ((double)q.b.x * q.c.z - (double)q.c.x * q.b.z) +
                ((double)q.c.x * q.d.z - (double)q.d.x * q.c.z) +
                ((double)q.d.x * q.a.z - (double)q.a.x * q.d.z);
            return area2 >= 0d;
        }

        private static NativeBuildingCategory ClassifyExtractorCategory(Resource product)
        {
            var category = NativeBuildingCategory.None;
            if ((product & (Resource.Coal | Resource.Ore | Resource.Stone)) != 0)
                category |= NativeBuildingCategory.Quarry;
            if ((product & (Resource.Cotton | Resource.Grain | Resource.Vegetables)) != 0)
                category |= NativeBuildingCategory.Farmland;
            if ((product & Resource.Fish) != 0)
                category |= NativeBuildingCategory.Fishery;
            if ((product & Resource.Livestock) != 0)
                category |= NativeBuildingCategory.Ranch;
            if ((product & Resource.Oil) != 0)
                category |= NativeBuildingCategory.OilField;
            if ((product & Resource.Wood) != 0)
                category |= NativeBuildingCategory.Forestry;
            return category;
        }
    }
}
