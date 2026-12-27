using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace SkylensAtlas.Data
{
    // The directory remains the canonical, complete snapshot. A share archive
    // is a separate optional artifact and must never modify a previous export.
    internal static class SnapshotArchive
    {
        private static readonly string[] OmitInLite = {
            "GeoJSON/Zoning_Boundary.json", "GeoJSON/Network_Boundary.json",
            "GeoTIFF/Depth.tif", "GeoTIFF/Elevation.tif"
        };

        internal static string Create(string directory, bool lite, object zoning, CancellationToken token)
        {
            token.ThrowIfCancellationRequested();
            var manifest = JObject.Parse(File.ReadAllText(Path.Combine(directory, "manifest.json")));
            var original = Path.GetFileName(directory);
            if (original != (string)manifest["datasetId"] || !File.Exists(Path.Combine(directory, "water-mask.png")))
                throw new InvalidDataException("Missing water mask or mismatched snapshot ID.");
            if (zoning != null) manifest["zoningSummary"] = JObject.FromObject(zoning);
            if (lite)
            {
                // Same snapshot in both formats must coexist in the library.
                using var sha = SHA256.Create();
                var digest = sha.ComputeHash(Encoding.UTF8.GetBytes("atlas-lite-v1:" + original));
                manifest["datasetId"] = BitConverter.ToString(digest, 0, 8).Replace("-", "").ToLowerInvariant();
                manifest["archiveProfile"] = "lite-v1";
                manifest["sourceDatasetId"] = original;
                foreach (var relative in OmitInLite)
                    (manifest["cartoFiles"] as JObject)?.Remove(relative);
                (manifest["supplemental"] as JObject)?.Remove("terrain");
                (manifest["files"] as JObject)?.Remove("Network_Boundary.json");
                var summary = manifest["zoningSummary"];
                if (summary?["totalFeatures"] == null) throw new InvalidDataException("Missing zoning summary.");
                manifest["files"]["Zoning_Boundary.json"] = new JObject {
                    ["features"] = (int)summary["totalFeatures"], ["summaryOnly"] = true
                };
            }

            var target = directory + (lite ? "-lite.zip" : ".zip");
            var temp = target + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                using (var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                using (var zip = new ZipArchive(output, ZipArchiveMode.Create))
                {
                    var buffer = new byte[81920];
                    // Stable timestamps make repeated exports byte-identical.
                    var timestamp = new DateTimeOffset(File.GetLastWriteTimeUtc(Path.Combine(directory, "manifest.json")));
                    Stream Entry(string relative)
                    {
                        var entry = zip.CreateEntry(relative, CompressionLevel.Optimal);
                        entry.LastWriteTime = timestamp;
                        return entry.Open();
                    }
                    foreach (var file in Directory.GetFiles(directory, "*", SearchOption.AllDirectories).OrderBy(s => s, StringComparer.Ordinal))
                    {
                        token.ThrowIfCancellationRequested();
                        var relative = file.Substring(directory.Length + 1).Replace('\\', '/');
                        if (relative == "manifest.json" || (lite && OmitInLite.Contains(relative))) continue;
                        if (relative != "water-mask.png" && !relative.StartsWith("GeoJSON/", StringComparison.Ordinal) &&
                            !relative.StartsWith("Economy/", StringComparison.Ordinal) &&
                            !relative.StartsWith("GeoTIFF/", StringComparison.Ordinal)) continue;
                        if (relative.EndsWith(".tmp", StringComparison.Ordinal)) continue;
                        using var input = File.OpenRead(file);
                        using var stream = Entry(relative);
                        int n;
                        while ((n = input.Read(buffer, 0, buffer.Length)) != 0)
                        {
                            token.ThrowIfCancellationRequested();
                            stream.Write(buffer, 0, n);
                        }
                    }
                    using var writer = new StreamWriter(Entry("manifest.json"), new UTF8Encoding(false));
                    writer.Write(manifest.ToString(Formatting.None));
                }
                token.ThrowIfCancellationRequested();
                // Never replace a manually prepared archive.
                var name = target;
                for (int i = 2; File.Exists(name); i++)
                {
                    token.ThrowIfCancellationRequested();
                    if (new FileInfo(name).Length == new FileInfo(temp).Length)
                    {
                        using var hash = SHA256.Create();
                        using var previous = File.OpenRead(name);
                        using var generated = File.OpenRead(temp);
                        if (hash.ComputeHash(previous).SequenceEqual(hash.ComputeHash(generated))) return name;
                    }
                    name = target.Substring(0, target.Length - 4) + "-" + i + ".zip";
                }
                File.Move(temp, name);
                return name;
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
        }
    }
}
