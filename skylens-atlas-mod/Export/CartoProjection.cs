using System;
using System.Reflection;

namespace SkylensAtlas.Export
{
    internal sealed class CartoProjection
    {
        private readonly object _origin;
        private readonly object _sourceCrs;
        private readonly object _sourceProjection;
        private readonly object _targetCrs;
        private readonly object _targetProjection;
        private readonly MethodInfo _shift;
        private readonly MethodInfo _project;
        private readonly FieldInfo _x;
        private readonly FieldInfo _y;

        internal CartoProjection(object options)
        {
            var type = options.GetType();
            _origin = type.GetMethod("GetTMCoord").Invoke(options, null);
            _sourceCrs = type.GetMethod("GetTMProjection").Invoke(options, null);
            _sourceProjection = type.GetMethod("GetTMProjectionDefinition").Invoke(options, null);
            _targetCrs = Enum.Parse(_sourceCrs.GetType(), "WGS84");
            _targetProjection = Activator.CreateInstance(_sourceProjection.GetType());
            var coord = _origin.GetType();
            _shift = coord.GetMethod("Shift", new[] { typeof(double), typeof(double), typeof(double) });
            _project = type.Assembly.GetType("Carto.Geodata.Transform").GetMethod("Apply",
                new[] { coord, _sourceCrs.GetType(), _sourceCrs.GetType(),
                    _sourceProjection.GetType(), _sourceProjection.GetType() });
            _x = coord.GetField("x");
            _y = coord.GetField("y");
        }

        internal (double lon, double lat) ToWgs84(double east, double north)
        {
            var shifted = _shift.Invoke(_origin, new object[] { east, north, 0d });
            var coordinate = _project.Invoke(null,
                new[] { shifted, _sourceCrs, _targetCrs, _sourceProjection, _targetProjection });
            return ((double)_x.GetValue(coordinate), (double)_y.GetValue(coordinate));
        }
    }
}
