using System;
using System.Globalization;
using System.IO;
using System.Text;

namespace SkylensAtlas.Export.Native
{
    /// <summary>
    /// Standards-compliant Little-Endian TIFF 6.0 / OGC GeoTIFF 1.1 writer for
    /// single-band, uncompressed Int16, strip-based rasters in WGS84 / UTM Zone 31N (EPSG:32631).
    /// Compatible with WaterMaskBuilder, snapshot-terrain.mjs, and geotiff.js.
    /// </summary>
    internal static class GeoTiffWriter
    {
        internal const short NoDataInt16 = short.MinValue; // -32768

        private const ushort TypeAscii = 2;
        private const ushort TypeShort = 3;
        private const ushort TypeLong = 4;
        private const ushort TypeDouble = 12;

        private const string SoftwareValue = "SkylensAtlas\0";
        private const string GeoAsciiParams = "A Cities: Skylines II save|WGS 84|WGS 84 / UTM zone 31N|\0";
        private const string NoDataAscii = "-32768\0";

        internal static void WriteInt16Utm31N(
            string filePath,
            int width,
            int height,
            double scaleX,
            double scaleY,
            Action<int, short[]> fillRowTopDown)
        {
            if (width <= 0 || height <= 0)
                throw new ArgumentOutOfRangeException(nameof(width), "GeoTIFF dimensions must be positive.");
            if (scaleX <= 0 || scaleY <= 0 || double.IsNaN(scaleX) || double.IsNaN(scaleY))
                throw new ArgumentOutOfRangeException(nameof(scaleX), "GeoTIFF pixel scale must be positive and finite.");
            if (fillRowTopDown == null)
                throw new ArgumentNullException(nameof(fillRowTopDown));

            var directory = Path.GetDirectoryName(filePath);
            if (!string.IsNullOrEmpty(directory))
                Directory.CreateDirectory(directory);

            checked
            {
                var bytesPerRow = (uint)(width * 2);
                var pixelBytes = (long)bytesPerRow * height;
                var stripOffsetsPos = (uint)(8L + pixelBytes);
                var stripByteCountsPos = (uint)(stripOffsetsPos + (long)height * 4L);
                var ifdPos = (uint)(stripByteCountsPos + (long)height * 4L);

                // 18 IFD entries in strict ascending TIFF tag order.
                const ushort entryCount = 18;
                var payloadPos = (uint)(ifdPos + 2L + entryCount * 12L + 4L);

                var softwareBytes = Encoding.ASCII.GetBytes(SoftwareValue);
                var dateTimeBytes = Encoding.ASCII.GetBytes(
                    DateTime.UtcNow.ToString("yyyy:MM:dd HH:mm:ss", CultureInfo.InvariantCulture) + "\0");
                var geoAsciiBytes = Encoding.ASCII.GetBytes(GeoAsciiParams);
                var noDataBytes = Encoding.ASCII.GetBytes(NoDataAscii);

                // GeoKeyDirectory: 1 header + 9 keys = 40 ushorts (80 bytes).
                var geoKeys = new ushort[]
                {
                    1, 1, 0, 9,          // KeyDirectoryVersion=1, KeyRevision=1.0, NumberOfKeys=9
                    1024, 0, 1, 1,       // GTModelTypeGeoKey = ModelTypeProjected (1)
                    1025, 0, 1, 1,       // GTRasterTypeGeoKey = RasterPixelIsArea (1)
                    1026, 34737, 27, 0,  // GTCitationGeoKey -> "A Cities: Skylines II save|"
                    2048, 0, 1, 4326,    // GeographicTypeGeoKey = GCS_WGS_84 (4326)
                    2049, 34737, 7, 27,  // GeogCitationGeoKey -> "WGS 84|"
                    2054, 0, 1, 9102,    // GeogAngularUnitsGeoKey = Angular_Degree (9102)
                    3072, 0, 1, NativeProjection.EpsgCode, // ProjectedCSTypeGeoKey = EPSG:32631
                    3073, 34737, 23, 34, // PCSCitationGeoKey -> "WGS 84 / UTM zone 31N|"
                    3076, 0, 1, 9001     // ProjLinearUnitsGeoKey = Linear_Meter (9001)
                };

                var cursor = payloadPos;
                var offSoftware = cursor; cursor += PadEven((uint)softwareBytes.Length);
                var offDateTime = cursor; cursor += PadEven((uint)dateTimeBytes.Length);
                var offPixelScale = cursor; cursor += 24u; // 3 doubles
                var offTiepoint = cursor; cursor += 48u;   // 6 doubles
                var offGeoKeys = cursor; cursor += (uint)(geoKeys.Length * 2);
                var offGeoAscii = cursor; cursor += PadEven((uint)geoAsciiBytes.Length);
                var offNoData = cursor;

                using (var fs = new FileStream(filePath, FileMode.Create, FileAccess.Write, FileShare.None, 81920))
                using (var bw = new BinaryWriter(fs, Encoding.ASCII, leaveOpen: false))
                {
                    // TIFF Header (Little Endian "II", magic 42, IFD offset).
                    bw.Write((byte)'I');
                    bw.Write((byte)'I');
                    bw.Write((ushort)42);
                    bw.Write(ifdPos);

                    // Pixel strips: 1 row per strip, top-to-bottom.
                    var rowValues = new short[width];
                    var rowBytes = new byte[width * 2];
                    for (var y = 0; y < height; y++)
                    {
                        fillRowTopDown(y, rowValues);
                        if (BitConverter.IsLittleEndian)
                        {
                            Buffer.BlockCopy(rowValues, 0, rowBytes, 0, rowBytes.Length);
                        }
                        else
                        {
                            for (var x = 0; x < width; x++)
                            {
                                var v = (ushort)rowValues[x];
                                rowBytes[x * 2] = (byte)(v & 0xFF);
                                rowBytes[x * 2 + 1] = (byte)(v >> 8);
                            }
                        }
                        bw.Write(rowBytes);
                    }

                    // Tag 273 payload: StripOffsets (uint32[height]).
                    for (var y = 0; y < height; y++)
                        bw.Write((uint)(8L + (long)y * bytesPerRow));

                    // Tag 279 payload: StripByteCounts (uint32[height]).
                    for (var y = 0; y < height; y++)
                        bw.Write(bytesPerRow);

                    // Image File Directory (IFD).
                    bw.Write(entryCount);
                    WriteTagLong(bw, 256, 1, (uint)width);                     // ImageWidth
                    WriteTagLong(bw, 257, 1, (uint)height);                    // ImageLength
                    WriteTagShort(bw, 258, 16);                                // BitsPerSample
                    WriteTagShort(bw, 259, 1);                                 // Compression = None
                    WriteTagShort(bw, 262, 1);                                 // PhotometricInterpretation = BlackIsZero
                    WriteTagLong(bw, 273, (uint)height, stripOffsetsPos);      // StripOffsets
                    WriteTagShort(bw, 277, 1);                                 // SamplesPerPixel
                    WriteTagShort(bw, 278, 1);                                 // RowsPerStrip
                    WriteTagLong(bw, 279, (uint)height, stripByteCountsPos);   // StripByteCounts
                    WriteTagShort(bw, 284, 1);                                 // PlanarConfiguration = Chunky
                    WriteTagOffset(bw, 305, TypeAscii, (uint)softwareBytes.Length, offSoftware);
                    WriteTagOffset(bw, 306, TypeAscii, (uint)dateTimeBytes.Length, offDateTime);
                    WriteTagShort(bw, 339, 2);                                 // SampleFormat = Signed Int
                    WriteTagOffset(bw, 33550, TypeDouble, 3, offPixelScale);   // ModelPixelScaleTag
                    WriteTagOffset(bw, 33922, TypeDouble, 6, offTiepoint);     // ModelTiepointTag
                    WriteTagOffset(bw, 34735, TypeShort, (uint)geoKeys.Length, offGeoKeys);
                    WriteTagOffset(bw, 34737, TypeAscii, (uint)geoAsciiBytes.Length, offGeoAscii);
                    WriteTagOffset(bw, 42113, TypeAscii, (uint)noDataBytes.Length, offNoData);
                    bw.Write(0u); // Next IFD offset = 0 (end of IFD chain).

                    // Deferred tag payloads.
                    WritePadded(bw, softwareBytes);
                    WritePadded(bw, dateTimeBytes);

                    bw.Write(scaleX);
                    bw.Write(scaleY);
                    bw.Write(1.0);

                    bw.Write(width / 2.0);
                    bw.Write(height / 2.0);
                    bw.Write(0.0);
                    bw.Write(NativeProjection.OriginEasting);
                    bw.Write(NativeProjection.OriginNorthing);
                    bw.Write(0.0);

                    for (var i = 0; i < geoKeys.Length; i++)
                        bw.Write(geoKeys[i]);

                    WritePadded(bw, geoAsciiBytes);
                    WritePadded(bw, noDataBytes);
                }
            }
        }

        private static uint PadEven(uint length) => (length & 1u) == 0u ? length : length + 1u;

        private static void WritePadded(BinaryWriter bw, byte[] data)
        {
            bw.Write(data);
            if ((data.Length & 1) != 0) bw.Write((byte)0);
        }

        private static void WriteTagShort(BinaryWriter bw, ushort tag, ushort value)
        {
            bw.Write(tag);
            bw.Write(TypeShort);
            bw.Write(1u);
            bw.Write(value);
            bw.Write((ushort)0);
        }

        private static void WriteTagLong(BinaryWriter bw, ushort tag, uint count, uint valueOrOffset)
        {
            bw.Write(tag);
            bw.Write(TypeLong);
            bw.Write(count);
            bw.Write(valueOrOffset);
        }

        private static void WriteTagOffset(BinaryWriter bw, ushort tag, ushort type, uint count, uint offset)
        {
            bw.Write(tag);
            bw.Write(type);
            bw.Write(count);
            bw.Write(offset);
        }
    }
}
