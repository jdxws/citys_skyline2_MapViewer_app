using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using Game.Common;
using Game.Tools;
using Game.Zones;
using Newtonsoft.Json;
using Unity.Collections;
using Unity.Entities;
using Unity.Mathematics;

namespace SkylensAtlas.Export.Native
{
    /// <summary>
    /// Exports Zoning_Boundary.json directly from CS2 zoning blocks without Carto.
    /// </summary>
    internal static class NativeZoningExporter
    {
        private sealed class CachedZoningStrings
        {
            internal CachedZoningStrings(NativeZoningInfo info)
            {
                Name = info.Name;
                ColorHex = info.ColorHex;
                Density = info.Density.ToString("G");
                Theme = info.ThemeName;
                Zoning = info.Category.ToString("G");
            }

            internal string Name { get; }
            internal string ColorHex { get; }
            internal string Density { get; }
            internal string Theme { get; }
            internal string Zoning { get; }
        }

        private static readonly Action<JsonTextWriter, CachedZoningStrings> WriteZoningProperties = (w, props) =>
        {
            GeoJsonStreamWriter.WriteProp(w, "Name", props.Name);
            GeoJsonStreamWriter.WriteProp(w, "Color", props.ColorHex);
            GeoJsonStreamWriter.WriteProp(w, "Density", props.Density);
            GeoJsonStreamWriter.WriteProp(w, "Object", "Zoning");
            GeoJsonStreamWriter.WriteProp(w, "Theme", props.Theme);
            GeoJsonStreamWriter.WriteProp(w, "Zoning", props.Zoning);
        };

        private sealed class CellBlock
        {
            internal int Width, Height;
            internal float3 Origin, X, Y;
            internal int[] Types;
        }

        internal static int Capture(NativeSharedData shared, string filePath)
        {
            if (shared == null) throw new ArgumentNullException(nameof(shared));

            var cachedTypes = new CachedZoningStrings[shared.ZoningTypes.Count];
            for (var i = 0; i < shared.ZoningTypes.Count; i++)
                cachedTypes[i] = new CachedZoningStrings(shared.ZoningTypes[i]);

            var copied = new List<CellBlock>();
            int count = 0;
            {
                using var blockQuery = shared.EntityManager.CreateEntityQuery(new EntityQueryDesc
                {
                    All = new[]
                    {
                        ComponentType.ReadOnly<Block>(),
                        ComponentType.ReadOnly<Cell>()
                    },
                    None = new[]
                    {
                        ComponentType.ReadOnly<Deleted>(),
                        ComponentType.ReadOnly<Temp>()
                    }
                });

                using var blockEntities = blockQuery.ToEntityArray(Allocator.Temp);
                using var blocks = blockQuery.ToComponentDataArray<Block>(Allocator.Temp);

                for (var b = 0; b < blockEntities.Length; b++)
                {
                    var block = blocks[b];
                    var xSize = block.m_Size.x;
                    var ySize = block.m_Size.y;
                    if (xSize <= 0 || ySize <= 0)
                        continue;

                    if (!shared.TryGetReadOnlyBuffer(blockEntities[b], out DynamicBuffer<Cell> cells) ||
                        cells.Length != xSize * ySize)
                    {
                        continue;
                    }

                    var xDir = block.m_Direction.x;
                    var yDir = block.m_Direction.y;
                    var dirLen = math.sqrt(xDir * xDir + yDir * yDir);
                    if (dirLen <= 1e-6f || float.IsNaN(dirLen) || float.IsInfinity(dirLen))
                        continue;

                    var xUnit = new float3(-yDir / dirLen, 0f, xDir / dirLen) * 8f;
                    var yUnit = new float3(xDir / dirLen, 0f, yDir / dirLen) * 8f;
                    var corner = block.m_Position - xSize * xUnit * 0.5f - ySize * yUnit * 0.5f;

                    int[] indices = null;
                    for (var i = 0; i < ySize; i++)
                    {
                        var rowOffset = xSize * (ySize - i - 1);
                        for (var j = 0; j < xSize; j++)
                        {
                            var cell = cells[j + rowOffset];
                            if ((cell.m_State & (CellFlags.Blocked | CellFlags.Shared)) != 0)
                                continue;

                            if (!shared.ZoningById.TryGetValue(cell.m_Zone.m_Index, out var typeIndex) ||
                                typeIndex < 0 || typeIndex >= cachedTypes.Length)
                            {
                                continue;
                            }

                            indices ??= new int[cells.Length];
                            indices[i * xSize + j] = typeIndex + 1; // zero is blocked/shared
                            count++;
                        }
                    }
                    if (indices != null) copied.Add(new CellBlock
                    {
                        Width = xSize, Height = ySize, X = xUnit, Y = yUnit, Origin = corner, Types = indices
                    });
                }
            }

            // The closure holds only managed copies of the block grid and immutable strings.
            var capture = shared.Capture;
            capture.WriteZoning = token => Write(capture, filePath, copied, cachedTypes, count, token);
            return count;
        }

        private static void Write(SnapshotCapture capture, string filePath, List<CellBlock> blocks,
            CachedZoningStrings[] types, int total, CancellationToken token)
        {
            var projection = NativeProjection.Default;
            var ring = new double3[4];
            var counts = new int[types.Length];
            var vertices = Array.Empty<double3?>();
            int processed = 0;
            int written = GeoJsonStreamWriter.WriteFile(filePath, capture, writer =>
            {
                foreach (var block in blocks)
                {
                    token.ThrowIfCancellationRequested();
                    var stride = block.Width + 1;
                    var n = checked(stride * (block.Height + 1));
                    if (vertices.Length < n) vertices = new double3?[n];
                    else Array.Clear(vertices, 0, n);
                    double3 Vertex(int x, int y)
                    {
                        int index = y * stride + x;
                        var cached = vertices[index];
                        if (cached.HasValue) return cached.Value;
                        var p = projection.WorldToWgs84(block.Origin + x * block.X + y * block.Y);
                        vertices[index] = p;
                        return p;
                    }
                    for (int y = 0; y < block.Height; y++)
                    for (int x = 0; x < block.Width; x++)
                    {
                        var type = block.Types[y * block.Width + x] - 1;
                        if (type < 0) continue;
                        ring[0] = Vertex(x, y);
                        ring[1] = Vertex(x, y + 1);
                        ring[2] = Vertex(x + 1, y + 1);
                        ring[3] = Vertex(x + 1, y);
                        int before = writer.FeatureCount;
                        writer.WritePolygonFeature(ring, null, types[type], WriteZoningProperties);
                        if (writer.FeatureCount != before) counts[type]++;
                        processed++;
                    }
                    capture.Progress = 45 + (int)(30L * processed / Math.Max(1, total));
                }
            });
            // All exported cells are 8 m x 8 m in game coordinates.
            var groups = Enumerable.Range(0, types.Length).Where(i => counts[i] > 0)
                .GroupBy(i => types[i].Zoning + " · " + types[i].Density, StringComparer.Ordinal)
                .Select(g => new { label = g.Key, features = g.Sum(i => counts[i]) })
                .OrderByDescending(g => g.features).ThenBy(g => g.label, StringComparer.Ordinal)
                .Select(g => new { g.label, g.features, areaKm2 = g.features * 64d / 1000000d }).ToArray();
            capture.ZoningSummary = new { totalFeatures = written, cellMeters = 8, groups };
        }
    }
}
