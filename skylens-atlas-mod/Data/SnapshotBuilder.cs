using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using Newtonsoft.Json;
using SkylensAtlas.Export.Native;

namespace SkylensAtlas.Data
{
    internal sealed class SnapshotResult
    {
        internal string Path;
        internal int Warnings;
        internal string ArchivePath;
        internal bool ArchiveFailed;
    }

    internal static class SnapshotBuilder
    {
        private static readonly string[] Sources =
        {
            "Building_Boundary.json", "Network_Centerline.json", "Area_Boundary.json",
            "POI_Location.json", "Route_Centerline.json", "Zoning_Boundary.json", "Network_Boundary.json"
        };

        internal static SnapshotResult Prepare(string exportDirectory, string snapshotsDirectory,
            SnapshotCapture capture, CancellationToken cancellation = default)
        {
            cancellation.ThrowIfCancellationRequested();
            var timer = System.Diagnostics.Stopwatch.StartNew();
            capture.Progress = 45;
            capture.WriteZoning(cancellation);
            capture.WriteZoning = null;
            Mod.Log.Info($"SKYLENS Atlas zoning written in {timer.ElapsedMilliseconds} ms.");
            capture.Progress = 75;
            Directory.CreateDirectory(snapshotsDirectory);
            var ready = Path.Combine(snapshotsDirectory, ".pending-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(ready);
            try
            {
                var result = PrepareCore(exportDirectory, snapshotsDirectory, capture, ready, cancellation);
                Mod.Log.Info($"SKYLENS Atlas background preparation finished in {timer.ElapsedMilliseconds} ms.");
                return result;
            }
            finally
            {
                if (Directory.Exists(ready)) Directory.Delete(ready, true);
            }
        }

        private static SnapshotResult PrepareCore(string exportDirectory, string snapshotsDirectory,
            SnapshotCapture capture, string ready, CancellationToken cancellation)
        {
            var files = new Dictionary<string, Dictionary<string, object>>(StringComparer.Ordinal);
            var cartoFiles = new Dictionary<string, Dictionary<string, object>>(StringComparer.Ordinal);
            double[] buildingBounds = null;
            var geoDirectory = Path.Combine(ready, "GeoJSON");
            Directory.CreateDirectory(geoDirectory);
            // Only accept metadata produced by this job's validated geometry writers.
            // Copy and checksum each file in one pass, even across drives.
            foreach (var file in Sources)
            {
                cancellation.ThrowIfCancellationRequested();
                var input = FindSource(exportDirectory, "GeoJSON", file);
                var layer = capture.Layers[file];
                var fileInfo = CopyAndHash(input, Path.Combine(geoDirectory, file), cancellation);
                if (layer.Bytes != (long)fileInfo["bytes"] || layer.Objects.Values.Sum() != layer.Count)
                    throw new InvalidDataException("Incomplete native layer: " + file);
                var bounds = layer.Count == 0 ? null : layer.Bounds;
                if (file == "Building_Boundary.json") buildingBounds = bounds;
                var info = new Dictionary<string, object>
                {
                    ["features"] = layer.Count, ["bytes"] = layer.Bytes, ["sha256"] = fileInfo["sha256"],
                    ["bounds"] = bounds, ["objects"] = layer.Objects
                };
                files.Add(file, info);
                cartoFiles.Add("GeoJSON/" + file, fileInfo);
                capture.Progress = 75 + files.Count * 12 / Sources.Length;
            }
            var supplemental = new Dictionary<string, object>(StringComparer.Ordinal);
            var depth = FindSource(exportDirectory, "GeoTIFF", "Depth.tif");
            foreach (var input in Directory.GetFiles(exportDirectory, "*", SearchOption.AllDirectories))
            {
                cancellation.ThrowIfCancellationRequested();
                var relative = input.Substring(exportDirectory.Length).TrimStart(Path.DirectorySeparatorChar,
                    Path.AltDirectorySeparatorChar).Replace(Path.DirectorySeparatorChar, '/');
                if (relative == "GeoJSON/Building_Heights.json.tmp" || relative == "Economy/DistrictEconomy.json.tmp" ||
                    relative == "Economy/CityStatistics.json.tmp" || relative == "GeoJSON/Road_Turns.json.tmp" ||
                    relative == "GeoJSON/Road_Traffic.json.tmp")
                    continue;
                if (cartoFiles.ContainsKey(relative)) continue;
                var destination = Path.Combine(ready, relative.Replace('/', Path.DirectorySeparatorChar));
                Directory.CreateDirectory(Path.GetDirectoryName(destination));
                var info = CopyAndHash(input, destination, cancellation);
                string supplementalKey = relative == "GeoTIFF/Elevation.tif" ? "terrain"
                    : relative == "GeoJSON/Building_Heights.json" ? "buildingHeights"
                    : relative == "Economy/DistrictEconomy.json" ? "economy"
                    : relative == "Economy/CityStatistics.json" ? "cityStatistics"
                    : relative == "GeoJSON/Road_Turns.json" ? "roadTurns"
                    : relative == "GeoJSON/Road_Traffic.json" ? "roadTraffic" : null;
                if (supplementalKey != null)
                    supplemental.Add(supplementalKey, new Dictionary<string, object>
                    {
                        ["file"] = relative, ["sha256"] = info["sha256"], ["bytes"] = info["bytes"]
                    });
                if (supplementalKey == null || supplementalKey == "terrain")
                    cartoFiles.Add(relative, info);
            }
            capture.Progress = 90;
            Dictionary<string, object> water;
            try
            {
                cancellation.ThrowIfCancellationRequested();
                water = WaterMaskBuilder.Build(depth, Path.Combine(ready, "water-mask.png"), buildingBounds,
                    (string)cartoFiles["GeoTIFF/Depth.tif"]["sha256"]);
            }
            catch (Exception ex) when (!(ex is OperationCanceledException))
            {
                var mask = Path.Combine(ready, "water-mask.png");
                if (File.Exists(mask)) File.Delete(mask);
                water = new Dictionary<string, object> { ["error"] = ex.Message };
            }

            capture.Progress = 94;
            var parts = cartoFiles.OrderBy(item => item.Key, StringComparer.Ordinal)
                .Select(item => item.Key + ":" + item.Value["sha256"]).ToList();
            parts.Insert(0, "CityMap-snapshot-layout-v3");
            // Distinguish snapshots even if all buildings happened to have zero residents.
            var residentSummary = new
            {
                basis = "valid-citizen-v1",
                buildingResidents = capture.BuildingResidents,
                districtResidents = capture.DistrictResidents,
                districtAgeDays = Math.Round(capture.DistrictAgeDays, 2)
            };
            parts.Add("residentSummary:" + JsonConvert.SerializeObject(residentSummary));
            foreach (var entry in supplemental.OrderBy(item => item.Key, StringComparer.Ordinal))
            {
                if (entry.Key == "terrain") continue; // Elevation raster already participates in the hash.
                var info = (Dictionary<string, object>)entry.Value;
                parts.Add(info["file"] + ":" + info["sha256"]);
            }
            // A city can change its name. Never treat a name or map extent as a unique ID.
            var cityId = capture.Playthrough == Guid.Empty ? null :
                HashBytes(Encoding.UTF8.GetBytes("skylens-playthrough-v1:" + capture.Playthrough.ToString("N"))).Substring(0, 16);
            if (cityId != null) parts.Add("playthrough:" + cityId);
            var datasetId = HashBytes(Encoding.UTF8.GetBytes(string.Join("\n", parts))).Substring(0, 16);
            var manifest = new Dictionary<string, object>
            {
                ["preparedAt"] = DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ"),
                ["files"] = files,
                ["cartoFiles"] = cartoFiles,
                ["rasters"] = new Dictionary<string, object> { ["water"] = water },
                ["datasetId"] = datasetId
            };
            if (!string.IsNullOrWhiteSpace(capture.CityName))
            {
                var cleanCity = capture.CityName.Trim();
                manifest["cityName"] = cleanCity;
            }
            if (cityId != null)
            {
                manifest["cityId"] = cityId;
                manifest["cityIdBasis"] = "playthrough-v1";
            }
            manifest["zoningSummary"] = capture.ZoningSummary;
            manifest["residentSummary"] = residentSummary;
            if (supplemental.Count > 0) manifest["supplemental"] = supplemental;
            var published = Path.Combine(snapshotsDirectory, datasetId);
            cancellation.ThrowIfCancellationRequested();
            if (File.Exists(Path.Combine(published, "manifest.json")))
            {
                Directory.Delete(ready, true);
                if (!File.Exists(Path.Combine(published, "GeoJSON", "Subway_Station_Entrances.json")))
                    SubwayEntranceBuilder.TryGenerate(published);
            }
            else
            {
                if (Directory.Exists(published))
                    throw new IOException("Incomplete snapshot directory already exists: " + published);
                SubwayEntranceBuilder.TryGenerate(ready);
                // The manifest is written last, after every file is in its final path.
                var moved = false;
                try
                {
                    for (var attempt = 0; ; attempt++)
                    {
                        cancellation.ThrowIfCancellationRequested();
                        try { Directory.Move(ready, published); moved = true; break; }
                        catch (IOException) when (attempt < 9 && !Directory.Exists(published))
                        {
                            Thread.Sleep(500);
                        }
                    }
                    capture.Progress = 98;
                    // A snapshot is visible to the server only after this last file appears.
                    var temporaryManifest = Path.Combine(published, ".manifest.tmp");
                    cancellation.ThrowIfCancellationRequested();
                    File.WriteAllText(temporaryManifest,
                        JsonConvert.SerializeObject(manifest, Formatting.Indented) + "\n", new UTF8Encoding(false));
                    File.Move(temporaryManifest, Path.Combine(published, "manifest.json"));
                }
                catch
                {
                    if (moved && !File.Exists(Path.Combine(published, "manifest.json")) &&
                        Directory.Exists(published)) Directory.Delete(published, true);
                    throw;
                }
            }
            return new SnapshotResult
            {
                Path = published,
                Warnings = water.ContainsKey("error") ? 1 : 0
            };
        }

        private static string FindSource(string root, string format, string file)
        {
            var path = Path.Combine(root, format, file);
            if (!File.Exists(path)) throw new FileNotFoundException("Missing exported layer: " + file, path);
            return path;
        }

        internal static string HashFile(string path)
        {
            using (var file = File.OpenRead(path))
            using (var hash = SHA256.Create())
                return Hex(hash.ComputeHash(file));
        }

        private static Dictionary<string, object> CopyAndHash(string source, string destination,
            CancellationToken cancellation)
        {
            using var input = File.OpenRead(source);
            using var output = new FileStream(destination, FileMode.CreateNew, FileAccess.Write, FileShare.None);
            using var sha = SHA256.Create();
            var buffer = new byte[81920];
            int read;
            while ((read = input.Read(buffer, 0, buffer.Length)) != 0)
            {
                cancellation.ThrowIfCancellationRequested();
                output.Write(buffer, 0, read);
                sha.TransformBlock(buffer, 0, read, null, 0);
            }
            sha.TransformFinalBlock(Array.Empty<byte>(), 0, 0);
            return new Dictionary<string, object> { ["bytes"] = output.Position, ["sha256"] = Hex(sha.Hash) };
        }

        private static string HashBytes(byte[] bytes)
        {
            using (var hash = SHA256.Create()) return Hex(hash.ComputeHash(bytes));
        }

        private static string Hex(byte[] bytes) => BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant();
    }
}
