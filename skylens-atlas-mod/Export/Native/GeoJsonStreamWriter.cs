using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Threading;
using Newtonsoft.Json;
using Unity.Mathematics;

namespace SkylensAtlas.Export.Native
{
    // Owned by one export. Only copied values, never ECS handles, reach the worker.
    internal sealed class SnapshotCapture
    {
        internal readonly Dictionary<string, LayerSummary> Layers = new(StringComparer.Ordinal);
        internal Action<CancellationToken> WriteZoning;
        internal object ZoningSummary;
        internal string CityName;
        internal Guid Playthrough;
        internal int BuildingResidents;
        internal int DistrictResidents;
        internal double DistrictAgeDays;
        internal volatile int Progress;
    }

    internal sealed class LayerSummary
    {
        internal readonly Dictionary<string, int> Objects = new(StringComparer.Ordinal);
        internal int Count;
        internal long Bytes;
        internal readonly double[] Bounds = { double.PositiveInfinity, double.PositiveInfinity,
            double.NegativeInfinity, double.NegativeInfinity };

        internal void Record(double3 point)
        {
            Bounds[0] = Math.Min(Bounds[0], point.x);
            Bounds[1] = Math.Min(Bounds[1], point.y);
            Bounds[2] = Math.Max(Bounds[2], point.x);
            Bounds[3] = Math.Max(Bounds[3], point.y);
        }
    }

    /// <summary>
    /// Low-allocation streaming UTF-8 GeoJSON FeatureCollection writer.
    /// Produces RFC 7946 FeatureCollections compatible with GeoJsonInspector and the SKYLENS viewer.
    /// </summary>
    internal sealed class GeoJsonStreamWriter : IDisposable
    {
        private readonly StreamWriter _streamWriter;
        private sealed class LayerWriter : JsonTextWriter
        {
            internal readonly LayerSummary Summary = new();
            internal LayerWriter(TextWriter writer) : base(writer) { }
        }
        private readonly LayerWriter _json;
        private bool _closed;

        internal int FeatureCount { get; private set; }

        internal GeoJsonStreamWriter(string filePath)
        {
            var directory = Path.GetDirectoryName(filePath);
            if (!string.IsNullOrEmpty(directory))
                Directory.CreateDirectory(directory);

            _streamWriter = new StreamWriter(filePath, false, new UTF8Encoding(false), 65536);
            _json = new LayerWriter(_streamWriter)
            {
                Formatting = Formatting.None
            };
            _json.WriteStartObject();
            _json.WritePropertyName("type");
            _json.WriteValue("FeatureCollection");
            _json.WritePropertyName("features");
            _json.WriteStartArray();
        }

        internal static int WriteFile(string filePath, SnapshotCapture capture, Action<GeoJsonStreamWriter> writeFeatures)
        {
            if (writeFeatures == null) throw new ArgumentNullException(nameof(writeFeatures));
            var writer = new GeoJsonStreamWriter(filePath);
            using (writer) writeFeatures(writer);
            var summary = writer._json.Summary;
            summary.Count = writer.FeatureCount;
            summary.Bytes = new FileInfo(filePath).Length;
            capture.Layers.Add(Path.GetFileName(filePath), summary);
            return writer.FeatureCount;
        }

        internal void WritePointFeature(double3 coord, Action<JsonTextWriter> writeProperties)
        {
            WritePointFeature(coord, writeProperties, static (w, cb) => cb?.Invoke(w));
        }

        internal void WritePointFeature<TState>(double3 coord, TState state, Action<JsonTextWriter, TState> writeProperties)
        {
            if (!IsValidWgs84(coord)) return;
            _json.WriteStartObject();
            _json.WritePropertyName("type");
            _json.WriteValue("Feature");
            _json.WritePropertyName("geometry");
            _json.WriteStartObject();
            _json.WritePropertyName("type");
            _json.WriteValue("Point");
            _json.WritePropertyName("coordinates");
            WriteCoord(coord);
            _json.WriteEndObject();
            WritePropertiesSection(state, writeProperties);
            _json.WriteEndObject();
            FeatureCount++;
        }

        internal void WriteLineStringFeature(IReadOnlyList<double3> coords, Action<JsonTextWriter> writeProperties)
        {
            WriteLineStringFeature(coords, writeProperties, static (w, cb) => cb?.Invoke(w));
        }

        internal void WriteLineStringFeature<TState>(IReadOnlyList<double3> coords, TState state, Action<JsonTextWriter, TState> writeProperties)
        {
            if (coords == null || coords.Count < 2) return;
            for (var i = 0; i < coords.Count; i++)
                if (!IsValidWgs84(coords[i])) return;

            _json.WriteStartObject();
            _json.WritePropertyName("type");
            _json.WriteValue("Feature");
            _json.WritePropertyName("geometry");
            _json.WriteStartObject();
            _json.WritePropertyName("type");
            _json.WriteValue("LineString");
            _json.WritePropertyName("coordinates");
            WriteCoordList(coords, closeRing: false);
            _json.WriteEndObject();
            WritePropertiesSection(state, writeProperties);
            _json.WriteEndObject();
            FeatureCount++;
        }

        internal void WritePolygonFeature(
            IReadOnlyList<double3> outerRing,
            IReadOnlyList<IReadOnlyList<double3>> holes,
            Action<JsonTextWriter> writeProperties)
        {
            WritePolygonFeature(outerRing, holes, writeProperties, static (w, cb) => cb?.Invoke(w));
        }

        internal void WritePolygonFeature<TState>(
            IReadOnlyList<double3> outerRing,
            IReadOnlyList<IReadOnlyList<double3>> holes,
            TState state,
            Action<JsonTextWriter, TState> writeProperties)
        {
            if (!IsValidRing(outerRing)) return;

            _json.WriteStartObject();
            _json.WritePropertyName("type");
            _json.WriteValue("Feature");
            _json.WritePropertyName("geometry");
            _json.WriteStartObject();
            _json.WritePropertyName("type");
            _json.WriteValue("Polygon");
            _json.WritePropertyName("coordinates");
            _json.WriteStartArray();
            WriteCoordList(outerRing, closeRing: true);
            if (holes != null)
            {
                for (var i = 0; i < holes.Count; i++)
                {
                    if (IsValidRing(holes[i]))
                        WriteCoordList(holes[i], closeRing: true);
                }
            }
            _json.WriteEndArray();
            _json.WriteEndObject();
            WritePropertiesSection(state, writeProperties);
            _json.WriteEndObject();
            FeatureCount++;
        }

        internal static void WriteProp(JsonTextWriter w, string name, string value)
        {
            w.WritePropertyName(name);
            w.WriteValue(value ?? string.Empty);
            if (name == "Object" && w is LayerWriter layer)
            {
                var counts = layer.Summary.Objects;
                counts[value ?? string.Empty] = counts.TryGetValue(value ?? string.Empty, out var n) ? n + 1 : 1;
            }
        }

        internal static void WriteProp(JsonTextWriter w, string name, int value)
        {
            w.WritePropertyName(name);
            w.WriteValue(value);
        }

        internal static void WriteProp(JsonTextWriter w, string name, bool value)
        {
            w.WritePropertyName(name);
            w.WriteValue(value);
        }

        internal static void WriteProp(JsonTextWriter w, string name, double value, int decimals = 4)
        {
            w.WritePropertyName(name);
            var safe = NativeProjection.SanitizeFinite(value);
            if (decimals >= 0)
                safe = Math.Round(safe, decimals, MidpointRounding.AwayFromZero);
            w.WriteValue(safe);
        }

        private void WritePropertiesSection<TState>(TState state, Action<JsonTextWriter, TState> writeProperties)
        {
            _json.WritePropertyName("properties");
            _json.WriteStartObject();
            writeProperties?.Invoke(_json, state);
            _json.WriteEndObject();
        }

        private void WriteCoordList(IReadOnlyList<double3> coords, bool closeRing)
        {
            _json.WriteStartArray();
            for (var i = 0; i < coords.Count; i++)
                WriteCoord(coords[i]);
            if (closeRing && coords.Count > 0)
            {
                var first = coords[0];
                var last = coords[coords.Count - 1];
                if (first.x != last.x || first.y != last.y)
                    WriteCoord(first);
            }
            _json.WriteEndArray();
        }

        private void WriteCoord(double3 coord)
        {
            _json.WriteStartArray();
            _json.Summary.Record(coord);
            _json.WriteValue(coord.x);
            _json.WriteValue(coord.y);
            _json.WriteValue(NativeProjection.SanitizeFinite(coord.z));
            _json.WriteEndArray();
        }

        private static bool IsValidRing(IReadOnlyList<double3> ring)
        {
            if (ring == null || ring.Count < 3) return false;
            for (var i = 0; i < ring.Count; i++)
                if (!IsValidWgs84(ring[i])) return false;
            return true;
        }

        private static bool IsValidWgs84(double3 c)
        {
            return !double.IsNaN(c.x) && !double.IsInfinity(c.x)
                && !double.IsNaN(c.y) && !double.IsInfinity(c.y)
                && c.x >= -180.0 && c.x <= 180.0
                && c.y >= -90.0 && c.y <= 90.0;
        }

        public void Dispose()
        {
            if (!_closed)
            {
                _closed = true;
                _json.WriteEndArray();
                _json.WriteEndObject();
                _json.Flush();
            }
            _json.Close();
            _streamWriter.Dispose();
        }
    }
}
