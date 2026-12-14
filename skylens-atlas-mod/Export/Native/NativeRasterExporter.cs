using System;
using System.IO;
using Game.Simulation;
using Unity.Entities;

namespace SkylensAtlas.Export.Native
{
    /// <summary>
    /// Exports Depth.tif and Elevation.tif directly from CS2's WaterSystem and TerrainSystem
    /// without invoking Carto.
    /// </summary>
    internal static class NativeRasterExporter
    {
        internal static void ExportDepth(World world, string filePath, bool precise = false)
        {
            var waterSystem = world?.GetExistingSystemManaged<WaterSystem>()
                ?? throw new InvalidOperationException("WaterSystem is unavailable.");
            var data = waterSystem.GetSurfaceData(out var deps);
            deps.Complete();

            var width = data.resolution.x;
            var height = data.resolution.z;
            if (width <= 0 || height <= 0 || !data.depths.IsCreated || data.depths.Length != width * height)
                throw new InvalidOperationException("WaterSystem surface depth grid is unavailable.");

            var scaleX = Math.Abs(Math.Round(1.0 / data.scale.x, 4, MidpointRounding.AwayFromZero));
            var scaleY = Math.Abs(Math.Round(1.0 / data.scale.z, 4, MidpointRounding.AwayFromZero));
            var depths = data.depths;
            if (precise)
            {
                GeoTiffWriter.WriteFloat32Utm31N(filePath, width, height, scaleX, scaleY, (row, values) =>
                {
                    int offset = (height - 1 - row) * width;
                    for (int x = 0; x < width; x++)
                    {
                        var d = depths[offset + x].m_Depth;
                        values[x] = d > 0f && !float.IsInfinity(d) ? d : GeoTiffWriter.NoDataInt16;
                    }
                });
                return;
            }

            GeoTiffWriter.WriteInt16Utm31N(filePath, width, height, scaleX, scaleY, (topRow, rowOut) =>
            {
                var srcRow = height - 1 - topRow;
                var rowStart = srcRow * width;
                for (var x = 0; x < width; x++)
                {
                    var d = depths[rowStart + x].m_Depth;
                    if (float.IsNaN(d) || float.IsInfinity(d) || d <= 0f)
                    {
                        rowOut[x] = GeoTiffWriter.NoDataInt16;
                    }
                    else
                    {
                        var rounded = Math.Round(d, MidpointRounding.AwayFromZero);
                        if (rounded <= 0d)
                            rowOut[x] = GeoTiffWriter.NoDataInt16;
                        else if (rounded > short.MaxValue)
                            rowOut[x] = short.MaxValue;
                        else
                            rowOut[x] = (short)rounded;
                    }
                }
            });
        }

        internal static void ExportElevation(World world, string filePath, bool precise = false)
        {
            var terrainSystem = world?.GetExistingSystemManaged<TerrainSystem>()
                ?? throw new InvalidOperationException("TerrainSystem is unavailable.");
            var data = terrainSystem.GetHeightData();

            var width = data.resolution.x;
            var height = data.resolution.z;
            if (width <= 0 || height <= 0 || !data.heights.IsCreated || data.heights.Length != width * height)
                throw new InvalidOperationException("TerrainSystem height grid is unavailable.");

            var bounds = TerrainUtils.GetBounds(ref data).y;
            var minElevation = bounds.min;
            var span = bounds.max - bounds.min;
            var scaleX = Math.Abs(Math.Round(1.0 / data.scale.x, 4, MidpointRounding.AwayFromZero));
            var scaleY = Math.Abs(Math.Round(1.0 / data.scale.z, 4, MidpointRounding.AwayFromZero));
            var heights = data.heights;
            if (precise)
            {
                GeoTiffWriter.WriteFloat32Utm31N(filePath, width, height, scaleX, scaleY, (row, values) =>
                {
                    int offset = (height - 1 - row) * width;
                    for (int x = 0; x < width; x++)
                        values[x] = (float)(minElevation + heights[offset + x] * (double)span / 65535.0);
                });
                return;
            }

            GeoTiffWriter.WriteInt16Utm31N(filePath, width, height, scaleX, scaleY, (topRow, rowOut) =>
            {
                var srcRow = height - 1 - topRow;
                var rowStart = srcRow * width;
                for (var x = 0; x < width; x++)
                {
                    var meters = minElevation + heights[rowStart + x] * (double)span / 65535.0;
                    var rounded = Math.Round(meters, MidpointRounding.AwayFromZero);
                    if (rounded <= GeoTiffWriter.NoDataInt16)
                        rowOut[x] = (short)(GeoTiffWriter.NoDataInt16 + 1);
                    else if (rounded > short.MaxValue)
                        rowOut[x] = short.MaxValue;
                    else
                        rowOut[x] = (short)rounded;
                }
            });
        }

        internal static void ExportAll(World world, string outputDirectory)
        {
            var geoTiffDir = Path.Combine(outputDirectory, "GeoTIFF");
            Directory.CreateDirectory(geoTiffDir);
            ExportDepth(world, Path.Combine(geoTiffDir, "Depth.tif"));
            ExportElevation(world, Path.Combine(geoTiffDir, "Elevation.tif"));
        }
    }
}
