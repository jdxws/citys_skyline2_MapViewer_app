using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using Game.Buildings;
using Game.Common;
using Game.Prefabs;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using Unity.Collections;
using Unity.Entities;
using Unity.Mathematics;

namespace SkylensAtlas.Export
{
    internal static class ExtraSnapshotData
    {
        internal static void Capture(string staging, World world, object cartoOptions)
        {
            if (!File.Exists(Path.Combine(staging, "GeoTIFF", "Elevation.tif")))
                Mod.Log.Warn("Carto did not produce optional Elevation.tif.");
            CaptureFile(staging, "GeoJSON", "Building_Heights.json",
                () => new BuildingHeightExport(world, cartoOptions).Collect());
            CaptureFile(staging, "Economy", "DistrictEconomy.json", () => ReadEconomy(world));
            CaptureFile(staging, "Economy", CityStatisticsExport.FileName, () => CityStatisticsExport.Capture(world));
            try
            {
                var (centerlines, featureCount) = RoadTurnExport.ReadRoadCenterlines(staging);
                CaptureFile(staging, "GeoJSON", "Road_Turns.json",
                    () => new RoadTurnExport(world, cartoOptions).Collect(centerlines, featureCount));
                CaptureFile(staging, "GeoJSON", "Road_Traffic.json",
                    () => new RoadTrafficExport(world, cartoOptions).Collect(centerlines, featureCount));
            }
            catch (Exception ex)
            {
                Mod.Log.Warn("Could not read Network_Centerline.json for road turns/traffic: " + ex.GetBaseException().Message);
            }
        }

        private static void CaptureFile(string root, string directory, string name, Func<JObject> capture)
        {
            var output = Path.Combine(root, directory, name);
            var temp = output + ".tmp";
            try
            {
                var data = capture();
                if (data == null) return;
                Directory.CreateDirectory(Path.GetDirectoryName(output));
                File.WriteAllText(temp, data.ToString(Formatting.None) + "\n", new UTF8Encoding(false));
                if (File.Exists(output)) File.Delete(output);
                File.Move(temp, output);
            }
            catch (Exception ex)
            {
                Mod.Log.Warn("Could not export optional " + name + ": " + ex.GetBaseException().Message);
            }
            finally
            {
                try { File.Delete(temp); }
                catch (IOException ex) { Mod.Log.Warn("Could not clean temporary " + name + ": " + ex.Message); }
                catch (UnauthorizedAccessException ex) { Mod.Log.Warn("Could not clean temporary " + name + ": " + ex.Message); }
            }
        }

        private static JObject ReadEconomy(World world)
        {
            var assembly = AppDomain.CurrentDomain.GetAssemblies()
                .FirstOrDefault(candidate => candidate.GetName().Name == "DistrictEconomy");
            var type = assembly?.GetType("DistrictEconomy.UI.DistrictEconomyUISystem");
            if (type == null) return null;
            var system = world.GetExistingSystemManaged(type);
            if (system == null) return null;
            const BindingFlags methods = BindingFlags.Instance | BindingFlags.NonPublic;
            var historyMethod = type.GetMethod("BuildGdpHistoryDTO", methods)
                ?? throw new MissingMethodException(type.FullName, "BuildGdpHistoryDTO");
            var districtsMethod = type.GetMethod("BuildDTO", methods)
                ?? throw new MissingMethodException(type.FullName, "BuildDTO");
            return new JObject
            {
                ["schemaVersion"] = 1,
                ["source"] = "DistrictEconomy",
                ["sourceAssemblyVersion"] = assembly.GetName().Version.ToString(),
                ["history"] = JToken.FromObject(historyMethod.Invoke(system, null)),
                ["districts"] = JToken.FromObject(districtsMethod.Invoke(system, null))
            };
        }
    }

    internal sealed partial class BuildingHeightExport
    {
        private EntityManager EntityManager { get; }
        private World World { get; }
        private readonly CartoProjection _projection;

        internal BuildingHeightExport(World world, object options)
        {
            World = world;
            EntityManager = world.EntityManager;
            _projection = new CartoProjection(options);
        }

        internal JObject Collect()
        {
            var points = new JArray();
            using (var query = EntityManager.CreateEntityQuery(new EntityQueryDesc
            {
                All = new[] { ComponentType.ReadOnly<Building>(), ComponentType.ReadOnly<PrefabRef>(),
                    ComponentType.ReadOnly<Game.Objects.Transform>() },
                None = new[] { ComponentType.ReadOnly<Deleted>(), ComponentType.ReadOnly<Game.Tools.Temp>() }
            }))
            using (var entities = query.ToEntityArray(Allocator.Temp))
            {
                foreach (var entity in entities)
                {
                    var prefab = EntityManager.GetComponentData<PrefabRef>(entity).m_Prefab;
                    if (prefab == Entity.Null || !EntityManager.Exists(prefab)) continue;
                    var transform = EntityManager.GetComponentData<Game.Objects.Transform>(entity);
                    if (!TryGetBounds(entity, prefab, transform, out var baseY, out var topY, out var source))
                        continue;
                    var position = transform.m_Position;
                    var (lon, lat) = _projection.ToWgs84(position.x, position.z);
                    if (double.IsNaN(lon) || double.IsNaN(lat) || Math.Abs(lon) > 180 || Math.Abs(lat) > 90)
                        continue;
                    points.Add(new JObject
                    {
                        ["type"] = "Feature",
                        ["geometry"] = new JObject { ["type"] = "Point", ["coordinates"] = new JArray(lon, lat) },
                        ["properties"] = new JObject
                        {
                            ["entity_index"] = entity.Index,
                            ["height_m"] = Math.Round(topY - baseY, 3),
                            ["base_elevation_m"] = Math.Round(baseY, 3),
                            ["roof_elevation_m"] = Math.Round(topY, 3),
                            ["height_source"] = source
                        }
                    });
                }
            }
            Mod.Log.Info("SKYLENS Atlas measured building model heights: " + points.Count);
            return new JObject { ["type"] = "FeatureCollection", ["features"] = points };
        }

        private bool TryGetBounds(Entity building, Entity prefab, Game.Objects.Transform transform,
            out float bottom, out float top, out string source)
        {
            bottom = float.PositiveInfinity;
            top = float.NegativeInfinity;
            source = "cs2:mesh-bounds";
            if (!EntityManager.HasComponent<SubMesh>(prefab)) return false;
            var meshes = EntityManager.GetBuffer<SubMesh>(prefab, true);
            for (var i = 0; i < meshes.Length; i++)
            {
                var valid = TryMeasureBuildingMesh(building, prefab, meshes[i], i, transform,
                    out var participates, out var height, out var elevation, out var meshSource, out _);
                if (!participates) continue;
                if (!valid) return false;
                bottom = math.min(bottom, elevation);
                top = math.max(top, elevation + height);
                if (meshSource == "cs2:render-bounds") source = meshSource;
            }
            return math.isfinite(bottom) && math.isfinite(top) && top > bottom;
        }
    }
}
