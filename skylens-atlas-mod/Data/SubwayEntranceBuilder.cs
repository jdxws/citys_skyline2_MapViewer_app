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
                var table = BuildFromFiles(buildingsPath, poisPath);
                File.WriteAllText(tempPath, table.ToString(Formatting.None) + "\n", new UTF8Encoding(false));
                if (File.Exists(outputPath)) File.Delete(outputPath);
                File.Move(tempPath, outputPath);
            }
            catch (Exception ex)
            {
                Mod.Log.Warn("Could not generate optional " + OutputFile + ": " + ex.Message);
                try { if (File.Exists(tempPath)) File.Delete(tempPath); }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }

        private static void ForEachFeature(string path, Action<int, JObject> visitor)
        {
            using (var stream = File.OpenRead(path))
            using (var text = new StreamReader(stream, Encoding.UTF8))
            using (var reader = new JsonTextReader(text) { DateParseHandling = DateParseHandling.None })
            {
                if (!reader.Read() || reader.TokenType != JsonToken.StartObject) return;
                while (reader.Read() && reader.TokenType != JsonToken.EndObject)
                {
                    if (reader.TokenType != JsonToken.PropertyName) return;
                    var propName = (string)reader.Value;
                    if (!reader.Read()) return;
                    if (propName == "features" && reader.TokenType == JsonToken.StartArray)
                    {
                        var index = 0;
                        while (reader.Read() && reader.TokenType != JsonToken.EndArray)
                        {
                            if (reader.TokenType == JsonToken.StartObject)
                                visitor(index, JObject.Load(reader));
                            else
                                reader.Skip();
                            index++;
                        }
                    }
                    else reader.Skip();
                }
            }
        }

        private static JObject BuildFromFiles(string buildingsPath, string poisPath)
        {
            var stops = new List<StopEntry>();
            ForEachFeature(poisPath, (i, feature) =>
            {
                var props = feature?["properties"] as JObject;
                var geom = feature?["geometry"] as JObject;
                if (!IncludesCategory(props, "StopSubway") || !string.Equals((string)geom?["type"], "Point", StringComparison.Ordinal))
                    return;
                var coords = geom["coordinates"] as JArray;
                if (coords == null || coords.Count < 2) return;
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
            });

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

            var entranceSeq = 0;
            if (groups.Count > 0)
            {
                var stationNames = new HashSet<string>(groups.Select(g => g.Name), StringComparer.Ordinal);
                var fallbackCandidates = new List<(int Index, JObject Props, JObject Geom, double Lon, double Lat, string Name, string Street, JToken Number)>();
                ForEachFeature(buildingsPath, (i, feature) =>
                {
                    var props = feature?["properties"] as JObject;
                    if (props == null) return;
                    var asset = CleanText(props["Asset"]);
                    var isEntranceAsset = asset.IndexOf("subwaystationentrance", StringComparison.OrdinalIgnoreCase) >= 0;
                    var name = CleanText(props["Name"]);
                    var isStationName = !string.IsNullOrEmpty(name) && stationNames.Contains(name);
                    if (!isEntranceAsset && !isStationName) return;
                    var geom = feature?["geometry"] as JObject;
                    if (!TryCentroid(geom, out var lon, out var lat)) return;
                    if (isEntranceAsset)
                    {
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
                    if (isStationName)
                    {
                        fallbackCandidates.Add((i, props, geom, lon, lat, name, CleanText(props["Address_Street"]), props["Address_Number"]));
                    }
                });

                foreach (var candidate in fallbackCandidates)
                {
                    StationGroup bestStation = null;
                    var bestDist = double.PositiveInfinity;
                    foreach (var station in groups)
                    {
                        if (!string.Equals(station.Name, candidate.Name, StringComparison.Ordinal)) continue;
                        if (!string.IsNullOrEmpty(candidate.Street) && !string.IsNullOrEmpty(station.Street) &&
                            !string.Equals(station.Street, candidate.Street, StringComparison.Ordinal)) continue;
                        if (IsPositiveNumber(candidate.Number) && IsPositiveNumber(station.Number) &&
                            !JToken.DeepEquals(station.Number, candidate.Number)) continue;
                        foreach (var stop in station.Stops)
                        {
                            var dist = DistanceMeters(candidate.Lon, candidate.Lat, stop.Lon, stop.Lat);
                            if (dist < bestDist) { bestDist = dist; bestStation = station; }
                        }
                    }
                    if (bestStation != null && bestStation.Entrances.Count == 0)
                        AddEntrance(ref entranceSeq, candidate.Index, candidate.Props, candidate.Geom, candidate.Lon, candidate.Lat, bestStation, bestDist, "station-building-fallback");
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
