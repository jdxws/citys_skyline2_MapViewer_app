using System;
using System.Diagnostics;
using System.IO;
using Unity.Entities;

namespace SkylensAtlas.Export.Native
{
    /// <summary>
    /// Orchestrates standalone native CS2 city export (7 GeoJSON layers + 2 GeoTIFF rasters)
    /// directly from ECS on the main thread without Carto or Burst jobs.
    /// </summary>
    internal static class NativeCityExporter
    {
        private static readonly string[] RequiredGeoJsonFiles =
        {
            "Area_Boundary.json",
            "Building_Boundary.json",
            "POI_Location.json",
            "Route_Centerline.json",
            "Network_Centerline.json",
            "Network_Boundary.json"
        };

        internal static RoadTrafficExport Export(World world, string outputDirectory, bool precise, out SnapshotCapture capture)
        {
            if (world == null)
                throw new ArgumentNullException(nameof(world));
            if (string.IsNullOrWhiteSpace(outputDirectory))
                throw new ArgumentException("Output directory cannot be empty.", nameof(outputDirectory));

            var totalSw = Stopwatch.StartNew();
            var geoJsonDir = Path.Combine(outputDirectory, "GeoJSON");
            var geoTiffDir = Path.Combine(outputDirectory, "GeoTIFF");
            Directory.CreateDirectory(geoJsonDir);
            Directory.CreateDirectory(geoTiffDir);

            // 1. Export rasters (Depth.tif required, Elevation.tif best-effort for 3D terrain).
            var sw = Stopwatch.StartNew();
            var depthPath = Path.Combine(geoTiffDir, "Depth.tif");
            NativeRasterExporter.ExportDepth(world, depthPath, precise);
            var depthMs = sw.ElapsedMilliseconds;

            sw.Restart();
            var elevationPath = Path.Combine(geoTiffDir, "Elevation.tif");
            var elevationExported = false;
            try
            {
                NativeRasterExporter.ExportElevation(world, elevationPath, precise);
                elevationExported = true;
            }
            catch (Exception ex)
            {
                if (File.Exists(elevationPath)) File.Delete(elevationPath);
                Mod.Log.Warn("SKYLENS Atlas could not export optional Elevation.tif: " + ex.Message);
            }
            var elevationMs = sw.ElapsedMilliseconds;

            // 2. Collect shared city metadata and building stats on main thread.
            sw.Restart();
            var shared = NativeSharedData.Collect(world);
            var sharedMs = sw.ElapsedMilliseconds;

            capture = shared.Capture;
            try
            {
                var cityConfig = world.GetExistingSystemManaged<Game.City.CityConfigurationSystem>();
                var name = cityConfig?.cityName?.Trim();
                if (!string.IsNullOrEmpty(name)) capture.CityName = name;
            }
            catch (Exception ex)
            {
                Mod.Log.Warn("SKYLENS Atlas could not read cityName: " + ex.Message);
            }
            // Same playthrough value that the game writes to SaveInfo.sessionGuid.
            // Only read the current value. Saving and session management stay with the game.
            try { capture.Playthrough = Game.PSI.Telemetry.GetCurrentSession(); }
            catch (Exception) { capture.Playthrough = Guid.Empty; }
            // 3. Copy zoning cells for deferred writing. All ECS access ends on this thread.
            sw.Restart();
            var zoningCount = NativeZoningExporter.Capture(shared, Path.Combine(geoJsonDir, "Zoning_Boundary.json"));
            var zoningMs = sw.ElapsedMilliseconds;

            sw.Restart();
            var areaCount = NativeAreaExporter.Export(shared, Path.Combine(geoJsonDir, "Area_Boundary.json"));
            var areaMs = sw.ElapsedMilliseconds;

            sw.Restart();
            var buildingCount = NativeBuildingExporter.Export(shared, Path.Combine(geoJsonDir, "Building_Boundary.json"));
            var buildingMs = sw.ElapsedMilliseconds;

            sw.Restart();
            var poiCount = NativePoiExporter.Export(shared, Path.Combine(geoJsonDir, "POI_Location.json"));
            var poiMs = sw.ElapsedMilliseconds;

            sw.Restart();
            var routeCount = NativeRouteExporter.Export(shared, Path.Combine(geoJsonDir, "Route_Centerline.json"));
            var routeMs = sw.ElapsedMilliseconds;

            sw.Restart();
            var traffic = new RoadTrafficExport(world);
            NativeNetworkExporter.Export(
                shared, traffic,
                Path.Combine(geoJsonDir, "Network_Centerline.json"),
                Path.Combine(geoJsonDir, "Network_Boundary.json"),
                out var netCenterlineCount,
                out var netBoundaryCount);
            var networkMs = sw.ElapsedMilliseconds;

            traffic.FeatureCount = netCenterlineCount;

            // 4. Verify all required outputs exist on disk.
            if (!File.Exists(depthPath))
                throw new FileNotFoundException("Native exporter did not produce required Depth.tif.", depthPath);

            for (var i = 0; i < RequiredGeoJsonFiles.Length; i++)
            {
                var file = RequiredGeoJsonFiles[i];
                var fullPath = Path.Combine(geoJsonDir, file);
                if (!File.Exists(fullPath))
                    throw new FileNotFoundException("Native exporter did not produce required " + file + ".", fullPath);
            }

            totalSw.Stop();
            Mod.Log.Info(
                $"SKYLENS Atlas native export finished in {totalSw.ElapsedMilliseconds} ms " +
                $"(Depth={depthMs}ms, Elevation={(elevationExported ? elevationMs + "ms" : "skipped")}, " +
                $"Shared={sharedMs}ms [themes={shared.Themes.Count}, zones={shared.ZoningTypes.Count}, bldStats={shared.BuildingStats.Count}], " +
                $"ZoningCapture={zoningCount}/{zoningMs}ms, Area={areaCount}/{areaMs}ms, " +
                $"Building={buildingCount}/{buildingMs}ms, POI={poiCount}/{poiMs}ms, " +
                $"Route={routeCount}/{routeMs}ms, Network={netCenterlineCount}+{netBoundaryCount}/{networkMs}ms).");
            return traffic;
        }
    }
}
