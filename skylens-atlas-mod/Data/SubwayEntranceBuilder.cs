using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace SkylensAtlas.Data
{
    // Builds GeoJSON/Subway_Station_Entrances.json (formatVersion 2) matching the desktop & Android clients
    // so the in-game browser map immediately gets entrance-aware subway routing.
    internal static class SubwayEntranceBuilder
    {
        private const int FormatVersion = 2;
        private const string OutputFile = "Subway_Station_Entrances.json";
        private const double EarthRadiusMeters = 6371000.0;
        private const double StationGroupDistanceMeters = 120.0;

        private sealed class StopEntry
        {
            internal int SourceFeatureId;
            internal string Name;
            internal string District;
            internal string Street;
            internal JToken Number;
            internal double Lon;
            internal double Lat;
        }

        private sealed class StationGroup
        {
            internal string Id;
            internal string Name;
            internal double Lon;
            internal double Lat;
            internal string District;
            internal string Street;
            internal JToken Number;
            internal readonly List<StopEntry> Stops = new List<StopEntry>();
            internal readonly List<JObject> Entrances = new List<JObject>();
        }

        internal static void TryGenerate(string snapshotDirectory)
        {
            var geoDir = Path.Combine(snapshotDirectory, "GeoJSON");
            var buildingsPath = Path.Combine(geoDir, "Building_Boundary.json");
            var poisPath = Path.Combine(geoDir, "POI_Location.json");
            if (!File.Exists(buildingsPath) || !File.Exists(poisPath)) return;

            var outputPath = Path.Combine(geoDir, OutputFile);
            var tempPath = outputPath + ".tmp";
            try
            {
                var pois = ReadJson(poisPath);
                var buildings = ReadJson(buildingsPath);
                var table = Build(buildings, pois);
                File.WriteAllText(tempPath, table.ToString(Formatting.None) + "\n", new UTF8Encoding(false));
                if (File.Exists(outputPath)) File.Delete(outputPath);
                File.Move(tempPath, outputPath);
            }
            catch (Exception ex)
            {
                Mod.Log.Warn("Could not generate optional " + OutputFile + ": " + ex.Message);
                try { if (File.Exists(tempPath)) File.Delete(tempPath); }
                catch (IOException) { }
            }
        }

        private static JObject ReadJson(string path)
        {
            var text = File.ReadAllText(path, Encoding.UTF8);
            if (text.Length > 0 && text[0] == '\uFEFF') text = text.Substring(1);
            return JObject.Parse(text);
        }

        private static JObject Build(JObject buildings, JObject pois)
        {
            var stops = new List<StopEntry>();
            var poiFeatures = pois?["features"] as JArray;
            if (poiFeatures != null)
            {
                for (var i = 0; i < poiFeatures.Count; i++)
                {
                    var feature = poiFeatures[i] as JObject;
                    var props = feature?["properties"] as JObject;
                    var geom = feature?["geometry"] as JObject;
                    if (!IncludesCategory(props, "StopSubway") || !string.Equals((string)geom?["type"], "Point", StringComparison.Ordinal))
                        continue;
                    var coords = geom["coordinates"] as JArray;
                    if (coords == null || coords.Count < 2) continue;
                    stops.Add(new StopEntry
                    {
                        SourceFeatureId = i,
                        Name = CleanText(props?["Name"]),
                        District = CleanText(props?["Address_District"]),
                        Street = CleanText(props?["Address_Street"]),
                        Number = props?["Address_Number"] ?? JValue.CreateNull(),
                        Lon = coords[0].Value<double>(),
                        Lat = coords[1].Value<double>()
                    });
                }
            }

            var groups = new List<StationGroup>();
            foreach (var stop in stops)
            {
                StationGroup station = null;
                foreach (var candidate in groups)
                {
                    if (!string.Equals(candidate.Name, stop.Name, StringComparison.Ordinal)) continue;
                    if (candidate.Stops.Any(m => DistanceMeters(m.Lon, m.Lat, stop.Lon, stop.Lat) <= StationGroupDistanceMeters))
                    {
                        station = candidate;
                        break;
                    }
                }
                if (station == null)
                {
                    station = new StationGroup
                    {
                        Id = "subway-station-" + (groups.Count + 1).ToString(CultureInfo.InvariantCulture),
                        Name = string.IsNullOrEmpty(stop.Name)
                            ? "Unnamed subway station " + (groups.Count + 1).ToString(CultureInfo.InvariantCulture)
                            : stop.Name
                    };
                    groups.Add(station);
                }
                station.Stops.Add(stop);
            }

            foreach (var station in groups)
            {
                station.Lon = station.Stops.Average(s => s.Lon);
                station.Lat = station.Stops.Average(s => s.Lat);
                station.District = station.Stops.Select(s => s.District).FirstOrDefault(v => !string.IsNullOrEmpty(v)) ?? "";
                station.Street = station.Stops.Select(s => s.Street).FirstOrDefault(v => !string.IsNullOrEmpty(v)) ?? "";
                station.Number = station.Stops.Select(s => s.Number).FirstOrDefault(IsPositiveNumber) ?? new JValue(0);
            }

            var buildingFeatures = buildings?["features"] as JArray;
            var entranceSeq = 0;
            if (buildingFeatures != null && groups.Count > 0)
            {
                for (var i = 0; i < buildingFeatures.Count; i++)
                {
                    var feature = buildingFeatures[i] as JObject;
                    var props = feature?["properties"] as JObject;
                    var asset = CleanText(props?["Asset"]);
                    if (asset.IndexOf("subwaystationentrance", StringComparison.OrdinalIgnoreCase) < 0) continue;
                    var geom = feature?["geometry"] as JObject;
                    if (!TryCentroid(geom, out var lon, out var lat)) continue;
                    StationGroup bestStation = null;
                    var bestDist = double.PositiveInfinity;
                    foreach (var station in groups)
                    {
                        foreach (var stop in station.Stops)
                        {
                            var dist = DistanceMeters(lon, lat, stop.Lon, stop.Lat);
                            if (dist < bestDist) { bestDist = dist; bestStation = station; }
                        }
                    }
                    if (bestStation != null)
                        AddEntrance(ref entranceSeq, i, props, geom, lon, lat, bestStation, bestDist, "subway-station-entrance");
                }

                for (var i = 0; i < buildingFeatures.Count; i++)
                {
                    var feature = buildingFeatures[i] as JObject;
                    var props = feature?["properties"] as JObject;
                    var name = CleanText(props?["Name"]);
                    if (string.IsNullOrEmpty(name)) continue;
                    var geom = feature?["geometry"] as JObject;
                    if (!TryCentroid(geom, out var lon, out var lat)) continue;
                    var street = CleanText(props?["Address_Street"]);
                    var number = props?["Address_Number"];
                    StationGroup bestStation = null;
                    var bestDist = double.PositiveInfinity;
                    foreach (var station in groups)
                    {
                        if (!string.Equals(station.Name, name, StringComparison.Ordinal)) continue;
                        if (!string.IsNullOrEmpty(street) && !string.IsNullOrEmpty(station.Street) &&
                            !string.Equals(station.Street, street, StringComparison.Ordinal)) continue;
                        if (IsPositiveNumber(number) && IsPositiveNumber(station.Number) &&
                            !JToken.DeepEquals(station.Number, number)) continue;
                        foreach (var stop in station.Stops)
                        {
                            var dist = DistanceMeters(lon, lat, stop.Lon, stop.Lat);
                            if (dist < bestDist) { bestDist = dist; bestStation = station; }
                        }
                    }
                    if (bestStation != null && bestStation.Entrances.Count == 0)
                        AddEntrance(ref entranceSeq, i, props, geom, lon, lat, bestStation, bestDist, "station-building-fallback");
                }
            }

            var orderedStations = new JArray();
            foreach (var station in groups
                .OrderBy(s => s.Name, StringComparer.Ordinal)
                .ThenBy(s => s.Id, StringComparer.Ordinal))
            {
                var sortedEntrances = new JArray(station.Entrances
                    .OrderBy(e => e["distanceToPlatformMeters"]?.Value<double>() ?? 0.0));
                orderedStations.Add(new JObject
                {
                    ["id"] = station.Id,
                    ["name"] = station.Name,
                    ["coordinates"] = new JArray(station.Lon, station.Lat),
                    ["district"] = station.District,
                    ["street"] = station.Street,
                    ["number"] = station.Number ?? new JValue(0),
                    ["platformStopFeatureIds"] = new JArray(station.Stops.Select(s => s.SourceFeatureId).OrderBy(v => v)),
                    ["entranceCount"] = station.Entrances.Count,
                    ["entrances"] = sortedEntrances
                });
            }

            return new JObject
            {
                ["formatVersion"] = FormatVersion,
                ["generatedFrom"] = new JArray("Building_Boundary.json", "POI_Location.json"),
                ["stationGrouping"] = new JObject
                {
                    ["method"] = "same-name stops within 120 meters",
                    ["stopCategory"] = "StopSubway",
                    ["entranceAssetPattern"] = "SubwayStationEntrance; matching station building fallback"
                },
                ["stations"] = orderedStations
            };
        }

        private static void AddEntrance(ref int sequence, int sourceFeatureId, JObject props, JObject geom,
            double lon, double lat, StationGroup station, double distance, string entranceType)
        {
            sequence++;
            var name = CleanText(props?["Name"]);
            station.Entrances.Add(new JObject
            {
                ["id"] = "subway-entrance-" + sequence.ToString(CultureInfo.InvariantCulture),
                ["sourceFeatureId"] = sourceFeatureId,
                ["name"] = string.IsNullOrEmpty(name) ? "Subway station entrance" : name,
                ["asset"] = CleanText(props?["Asset"]),
                ["coordinates"] = new JArray(lon, lat),
                ["geometry"] = geom.DeepClone(),
                ["district"] = CleanText(props?["Address_District"]),
                ["street"] = CleanText(props?["Address_Street"]),
                ["number"] = props?["Address_Number"] ?? new JValue(0),
                ["stationId"] = station.Id,
                ["stationName"] = station.Name,
                ["distanceToPlatformMeters"] = Math.Round(distance, 2),
                ["entranceType"] = entranceType
            });
        }

        private static bool TryCentroid(JObject geometry, out double lon, out double lat)
        {
            lon = 0;
            lat = 0;
            if (geometry == null) return false;
            var type = (string)geometry["type"];
            var coords = geometry["coordinates"] as JArray;
            if (coords == null) return false;
            var polygons = new List<JArray>();
            if (string.Equals(type, "Polygon", StringComparison.Ordinal))
                polygons.Add(coords);
            else if (string.Equals(type, "MultiPolygon", StringComparison.Ordinal))
            {
                foreach (var item in coords) if (item is JArray poly) polygons.Add(poly);
            }
            else return false;

            double sumLon = 0, sumLat = 0;
            var count = 0;
            foreach (var polygon in polygons)
            {
                if (polygon.Count == 0 || !(polygon[0] is JArray ring) || ring.Count < 3) continue;
                var end = ring.Count;
                if (end > 1 && ring[0] is JArray first && ring[end - 1] is JArray last &&
                    first.Count >= 2 && last.Count >= 2 &&
                    first[0].Value<double>() == last[0].Value<double>() &&
                    first[1].Value<double>() == last[1].Value<double>())
                    end--;
                for (var i = 0; i < end; i++)
                {
                    if (!(ring[i] is JArray pt) || pt.Count < 2) continue;
                    sumLon += pt[0].Value<double>();
                    sumLat += pt[1].Value<double>();
                    count++;
                }
            }
            if (count == 0) return false;
            lon = sumLon / count;
            lat = sumLat / count;
            return true;
        }

        private static bool IncludesCategory(JObject props, string category)
        {
            var raw = CleanText(props?["Category"]);
            if (string.IsNullOrEmpty(raw)) return false;
            foreach (var part in raw.Split(','))
                if (string.Equals(part.Trim(), category, StringComparison.Ordinal)) return true;
            return false;
        }

        private static string CleanText(JToken token) =>
            token != null && token.Type == JTokenType.String ? token.Value<string>().Trim() : "";

        private static bool IsPositiveNumber(JToken token)
        {
            if (token == null || token.Type == JTokenType.Null) return false;
            try { return token.Value<double>() > 0; }
            catch (Exception) { return false; }
        }

        private static double DistanceMeters(double lon1, double lat1, double lon2, double lat2)
        {
            var dLat = (lat2 - lat1) * Math.PI / 180.0;
            var dLon = (lon2 - lon1) * Math.PI / 180.0;
            var rLat1 = lat1 * Math.PI / 180.0;
            var rLat2 = lat2 * Math.PI / 180.0;
            var a = Math.Sin(dLat / 2.0) * Math.Sin(dLat / 2.0) +
                Math.Cos(rLat1) * Math.Cos(rLat2) * Math.Sin(dLon / 2.0) * Math.Sin(dLon / 2.0);
            return 2.0 * EarthRadiusMeters * Math.Asin(Math.Min(1.0, Math.Sqrt(a)));
        }
    }
}
