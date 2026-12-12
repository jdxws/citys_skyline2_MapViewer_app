using System;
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

        internal static int Export(NativeSharedData shared, string filePath)
        {
            if (shared == null) throw new ArgumentNullException(nameof(shared));

            var cachedTypes = new CachedZoningStrings[shared.ZoningTypes.Count];
            for (var i = 0; i < shared.ZoningTypes.Count; i++)
                cachedTypes[i] = new CachedZoningStrings(shared.ZoningTypes[i]);

            var projection = NativeProjection.Default;
            var ring = new double3[4];

            return GeoJsonStreamWriter.WriteFile(filePath, writer =>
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

                            var p1 = corner + j * xUnit + i * yUnit;
                            var p2 = corner + j * xUnit + (i + 1) * yUnit;
                            var p3 = corner + (j + 1) * xUnit + (i + 1) * yUnit;
                            var p4 = corner + (j + 1) * xUnit + i * yUnit;

                            // Counterclockwise order in (lon, lat): p1 -> p2 -> p3 -> p4.
                            ring[0] = projection.WorldToWgs84(p1);
                            ring[1] = projection.WorldToWgs84(p2);
                            ring[2] = projection.WorldToWgs84(p3);
                            ring[3] = projection.WorldToWgs84(p4);

                            writer.WritePolygonFeature(ring, null, cachedTypes[typeIndex], WriteZoningProperties);
                        }
                    }
                }
            });
        }
    }
}
