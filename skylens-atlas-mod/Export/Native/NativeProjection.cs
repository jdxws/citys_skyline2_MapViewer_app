using System;
using Unity.Mathematics;

namespace SkylensAtlas.Export.Native
{
    /// <summary>
    /// Built-in WGS84 / UTM Zone 31N (EPSG:32631) coordinate projection centered at (0 deg E, 0 deg N).
    /// Maps CS2 world coordinates (x = east, z = north, y = elevation) directly to WGS84 lon/lat
    /// and UTM 31N easting/northing without depending on Carto.
    /// </summary>
    internal sealed class NativeProjection
    {
        internal const int UtmZone = 31;
        internal const int EpsgCode = 32631;
        internal const double OriginEasting = 166021.44317933184;
        internal const double OriginNorthing = 0.0;

        private const double SemiMajorAxis = 6378137.0;
        private const double Flattening = 1.0 / 298.257223563;
        private const double ScaleFactor = 0.9996;
        private const double FalseEasting = 500000.0;
        private const double CentralMeridianRad = ((UtmZone - 1) * 6 - 180 + 3) * Math.PI / 180.0;

        private static readonly double E2 = Flattening * (2.0 - Flattening);
        private static readonly double Ep2 = E2 / (1.0 - E2);
        private static readonly double E1 = (1.0 - Math.Sqrt(1.0 - E2)) / (1.0 + Math.Sqrt(1.0 - E2));
        private static readonly double MuDenominator = SemiMajorAxis * (1.0 - E2 / 4.0 - 3.0 * E2 * E2 / 64.0 - 5.0 * E2 * E2 * E2 / 256.0);
        private static readonly double C2 = 3.0 * E1 / 2.0 - 27.0 * E1 * E1 * E1 / 32.0;
        private static readonly double C4 = 21.0 * E1 * E1 / 16.0 - 55.0 * E1 * E1 * E1 * E1 / 32.0;
        private static readonly double C6 = 151.0 * E1 * E1 * E1 / 96.0;
        private static readonly double C8 = 1097.0 * E1 * E1 * E1 * E1 / 512.0;

        internal static readonly NativeProjection Default = new NativeProjection();

        internal (double lon, double lat) ToWgs84(double worldX, double worldZ)
        {
            return Utm31NToWgs84(OriginEasting + worldX, OriginNorthing + worldZ);
        }

        internal double3 WorldToWgs84(float3 worldPosition)
        {
            var (lon, lat) = ToWgs84(worldPosition.x, worldPosition.z);
            return new double3(
                Math.Round(lon, 9, MidpointRounding.AwayFromZero),
                Math.Round(lat, 9, MidpointRounding.AwayFromZero),
                SanitizeFinite(worldPosition.y));
        }

        internal double3 WorldToWgs84(double worldX, double worldY, double worldZ)
        {
            var (lon, lat) = ToWgs84(worldX, worldZ);
            return new double3(
                Math.Round(lon, 9, MidpointRounding.AwayFromZero),
                Math.Round(lat, 9, MidpointRounding.AwayFromZero),
                SanitizeFinite(worldY));
        }

        internal static (double lon, double lat) Utm31NToWgs84(double easting, double northing)
        {
            // WGS84 inverse Transverse Mercator (Snyder 1987).
            var x = easting - FalseEasting;
            var m = northing / ScaleFactor;
            var mu = m / MuDenominator;
            var phi = mu
                + C2 * Math.Sin(2.0 * mu)
                + C4 * Math.Sin(4.0 * mu)
                + C6 * Math.Sin(6.0 * mu)
                + C8 * Math.Sin(8.0 * mu);

            var sinPhi = Math.Sin(phi);
            var cosPhi = Math.Cos(phi);
            var tanPhi = Math.Tan(phi);
            var t2 = tanPhi * tanPhi;
            var c1 = Ep2 * cosPhi * cosPhi;
            var sin2 = sinPhi * sinPhi;
            var denom = 1.0 - E2 * sin2;
            var sqrtDenom = Math.Sqrt(denom);
            var n = SemiMajorAxis / sqrtDenom;
            var r = SemiMajorAxis * (1.0 - E2) / (denom * sqrtDenom);
            var d = x / (n * ScaleFactor);
            var d2 = d * d;
            var d4 = d2 * d2;
            var d6 = d4 * d2;

            var latRad = phi - (n * tanPhi / r) * (
                d2 / 2.0
                - (5.0 + 3.0 * t2 + 10.0 * c1 - 4.0 * c1 * c1 - 9.0 * Ep2) * d4 / 24.0
                + (61.0 + 90.0 * t2 + 298.0 * c1 + 45.0 * t2 * t2 - 252.0 * Ep2 - 3.0 * c1 * c1) * d6 / 720.0);

            var lonRad = CentralMeridianRad + (
                d
                - (1.0 + 2.0 * t2 + c1) * (d * d2) / 6.0
                + (5.0 - 2.0 * c1 + 28.0 * t2 - 3.0 * c1 * c1 + 8.0 * Ep2 + 24.0 * t2 * t2) * (d * d4) / 120.0
            ) / cosPhi;

            const double radToDeg = 180.0 / Math.PI;
            return (lonRad * radToDeg, latRad * radToDeg);
        }

        internal static double SanitizeFinite(double value)
        {
            return double.IsNaN(value) || double.IsInfinity(value) ? 0.0 : value;
        }
    }
}
