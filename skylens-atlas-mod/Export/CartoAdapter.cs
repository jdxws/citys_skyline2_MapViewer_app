using System;
using System.Collections;
using System.IO;
using System.Linq;
using System.Reflection;
using Unity.Entities;
using Unity.Jobs.LowLevel.Unsafe;

namespace SkylensAtlas.Export
{
    // Build a complete, isolated export without changing the user's Carto settings.
    internal sealed class CartoAdapter
    {
        private static readonly string[] ExpectedVectors =
        {
            "Area_Boundary.json", "Building_Boundary.json", "Network_Boundary.json",
            "Network_Centerline.json", "POI_Location.json", "Route_Centerline.json",
            "Zoning_Boundary.json"
        };

        private static readonly string[] ExpectedRasters =
        {
            "Depth.tif"
        };

        private static readonly System.Version LastPre17CartoVersion = new System.Version(1, 0, 18, 0);

        public object Export(string outputDirectory, World world = null)
        {
            var carto = AppDomain.CurrentDomain.GetAssemblies()
                .FirstOrDefault(a => a.GetName().Name == "Carto");
            if (carto == null)
                throw new InvalidOperationException("Carto is not loaded. Enable Carto and restart the game.");

            var instance = carto.GetType("Carto.Instance")
                ?? throw new TypeLoadException("Carto.Instance is unavailable.");
            var settings = instance.GetProperty("Settings", BindingFlags.Public | BindingFlags.Static)
                ?.GetValue(null);
            if (settings == null)
                throw new InvalidOperationException("Carto settings are not initialized.");
            var getOptions = settings.GetType().GetMethod("GetOptions", BindingFlags.Public | BindingFlags.Instance,
                null, Type.EmptyTypes, null);
            if (getOptions == null)
                throw new MissingMethodException("Carto.Settings.GetOptions() is unavailable.");
            var options = getOptions.Invoke(settings, null);
            if (options == null)
                throw new InvalidOperationException("Carto did not provide export options.");
            var errors = Get(options, "Errors") as IDictionary;
            if (errors != null && errors.Count > 0)
                throw new InvalidOperationException("Check Carto's export settings: " +
                    string.Join(", ", errors.Keys.Cast<object>().Select(Convert.ToString)));

            Directory.CreateDirectory(outputDirectory);
            EnableAll(carto, options);
            Set(options, "CustomDirectory", outputDirectory);
            TrySet(options, "CompletionDialog", false);
            TrySet(options, "CompletionSound", false);

            var io = carto.GetType("Carto.IO.IO")
                ?? throw new TypeLoadException("Carto.IO.IO is unavailable.");
            var method = io.GetMethod("Export", BindingFlags.Public | BindingFlags.Static,
                null, new[] { options.GetType() }, null);
            if (method == null)
                throw new MissingMethodException("Carto.IO.IO.Export(Carto.IO.Options) is unavailable.");
            var result = InvokeCartoExport(carto, world, () => method.Invoke(null, new[] { options }));
            if (result == null || !(bool)Get(result, "Success"))
                throw new InvalidOperationException("Carto export failed: " +
                    (result == null ? "no result" : Get(result, "ErrorMessage")));

            var written = ((IEnumerable)Get(result, "FilesWritten")).Cast<object>()
                .Select(Convert.ToString).Where(path => !string.IsNullOrEmpty(path))
                .Select(path => Path.GetFullPath(Path.IsPathRooted(path) ? path :
                    Path.Combine(outputDirectory, path))).ToArray();
            var expected = ExpectedVectors.Select(name => Path.Combine(outputDirectory, "GeoJSON", name))
                .Concat(ExpectedRasters.Select(name => Path.Combine(outputDirectory, "GeoTIFF", name)))
                .Select(Path.GetFullPath).ToArray();
            var missing = expected.Where(path => !File.Exists(path) || !written.Any(item =>
                string.Equals(item, Path.GetFullPath(path), StringComparison.OrdinalIgnoreCase)))
                .Select(Path.GetFileName).ToArray();
            if (missing.Length > 0)
                throw new InvalidOperationException("Carto did not export the required GeoJSON/GeoTIFF files: " +
                    string.Join(", ", missing));
            var root = Path.GetFullPath(outputDirectory).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            if (written.Length == 0 || written.Any(path => !path.StartsWith(root, StringComparison.OrdinalIgnoreCase) ||
                !File.Exists(path)))
                throw new InvalidOperationException("Carto reported missing files or files outside the export directory.");
            var onDisk = Directory.GetFiles(outputDirectory, "*", SearchOption.AllDirectories)
                .Select(Path.GetFullPath).ToArray();
            var unexpected = onDisk.Where(path => !written.Any(item =>
                string.Equals(item, path, StringComparison.OrdinalIgnoreCase)))
                .Select(Path.GetFileName).ToArray();
            if (unexpected.Length > 0)
                Mod.Log.Warn("Carto wrote additional files absent from FilesWritten: " +
                    string.Join(", ", unexpected));
            return options;
        }

        private static void EnableAll(Assembly carto, object options)
        {
            // The enum and availability table come from the installed Carto version.
            foreach (var name in new[] { "Systems", "Features" })
                Set(options, name, AllFlags(Get(options, name).GetType()));
            var rasterKindsType = Get(options, "RasterKinds").GetType();
            object rasterKinds;
            try { rasterKinds = Enum.Parse(rasterKindsType, "Depth, Elevation"); }
            catch (ArgumentException)
            {
                Mod.Log.Warn("Carto RasterKinds does not define 'Depth, Elevation'; falling back to 'Depth'.");
                rasterKinds = Enum.Parse(rasterKindsType, "Depth");
            }
            Set(options, "RasterKinds", rasterKinds);
            var format = carto.GetType("Carto.IO.FileFormat")
                ?? throw new TypeLoadException("Carto.IO.FileFormat is unavailable.");
            Set(options, "VectorFormat", Enum.Parse(format, "GeoJSON"));
            Set(options, "RasterFormat", Enum.Parse(format, "GeoTIFF"));
            Set(options, "GeoTiffFormat", Enum.Parse(Get(options, "GeoTiffFormat").GetType(), "Int16"));
            Set(options, "FileName", "{Feature}");
            Set(options, "FileNameFormat", Enum.Parse(Get(options, "FileNameFormat").GetType(), "Feature"));
            Set(options, "Elevation", true);
            TrySet(options, "InactiveRoute", true);
            TrySet(options, "StatisticsMapTile", true);
            TrySet(options, "Unzoned", true);
            TrySet(options, "SeparateServiceUpgrade", true);
            TrySet(options, "SeparateResident", true);
            TrySet(options, "Homeless", true);
            TrySet(options, "PetPassenger", true);
            TrySet(options, "AssetPack", true);
            TrySet(options, "XtmAcronym", true);
            TrySet(options, "ZccColor", true);

            var kinds = Get(options, "VectorKinds") as IDictionary
                ?? throw new InvalidOperationException("Carto vector kinds are unavailable.");
            var allKinds = AllFlags(kinds.GetType().GetGenericArguments()[1]);
            foreach (var system in Enum.GetValues(Get(options, "Systems").GetType()))
                if (Convert.ToInt64(system) != 0 && system.ToString() != "Raster" &&
                    (Convert.ToInt64(system) & (Convert.ToInt64(system) - 1)) == 0)
                    kinds[system] = allKinds;

            var io = carto.GetType("Carto.IO.IO")
                ?? throw new TypeLoadException("Carto.IO.IO is unavailable.");
            var available = io.GetField("AvailablePropertyTable", BindingFlags.Public | BindingFlags.Static)
                ?.GetValue(null) as IDictionary
                ?? throw new MissingMemberException("Carto.IO.IO.AvailablePropertyTable is unavailable.");
            var properties = Activator.CreateInstance(Get(options, "Properties").GetType()) as IDictionary
                ?? throw new InvalidOperationException("Carto property selections are unavailable.");
            foreach (DictionaryEntry entry in available)
            {
                var source = entry.Value as IEnumerable;
                if (source == null) continue;
                var selection = Activator.CreateInstance(entry.Value.GetType());
                var add = selection.GetType().GetMethod("Add");
                foreach (var property in source) add.Invoke(selection, new[] { property });
                properties.Add(entry.Key, selection);
            }
            Set(options, "Properties", properties);
            var display = Get(options, "Display") as IDictionary;
            if (display != null)
                foreach (var key in display.Keys.Cast<object>().ToArray()) display[key] = true;
        }

        private static object AllFlags(Type type)
        {
            long flags = 0;
            foreach (var value in Enum.GetValues(type)) flags |= Convert.ToInt64(value);
            return Enum.ToObject(type, flags);
        }

        private static void Set(object target, string name, object value)
        {
            var property = target.GetType().GetProperty(name)
                ?? throw new MissingMemberException(target.GetType().FullName, name);
            property.SetValue(target, value);
        }

        private static void TrySet(object target, string name, object value)
        {
            var property = target.GetType().GetProperty(name);
            if (property == null || !property.CanWrite)
            {
                Mod.Log.Warn("Skipping unavailable optional Carto option: " + name);
                return;
            }
            property.SetValue(target, value);
        }

        private static bool NeedsOutdatedCartoBurstBypass(Assembly carto)
        {
            var version = carto.GetName().Version;
            if (version == null || version > LastPre17CartoVersion)
                return false;

            // Carto <= 1.0.18 shipped Burst binaries compiled against CS2 <= 1.6.
            // CS2 1.7.0f1 changed ECS component struct layouts (e.g., EconomyParameterData
            // grew by 12 bytes, shifting fields in SharedDataCollectionSystem.CollectBuildingStatsJob,
            // and CarLaneData added m_RestrictedCarTypes), causing Carto's precompiled Burst DLL
            // to crash natively. Running Carto's managed C# job fallback avoids the ABI mismatch.
            var economyChanged = typeof(Game.Prefabs.EconomyParameterData)
                .GetField("m_InPersonShoppingScale", BindingFlags.Public | BindingFlags.Instance) != null;
            var carLaneChanged = typeof(Game.Prefabs.CarLaneData)
                .GetField("m_RestrictedCarTypes", BindingFlags.Public | BindingFlags.Instance) != null;
            return economyChanged || carLaneChanged;
        }

        private static object InvokeCartoExport(Assembly carto, World world, Func<object> exportAction)
        {
            if (!NeedsOutdatedCartoBurstBypass(carto))
                return exportAction();

            Mod.Log.Warn("Detected Carto v" + carto.GetName().Version +
                " on CS2 1.7+ (outdated Burst struct layout). Temporarily using single-threaded managed C# job fallback during Carto export.");
            try { world?.EntityManager.CompleteAllTrackedJobs(); }
            catch (Exception ex) { Mod.Log.Warn("Could not complete tracked ECS jobs before Carto export: " + ex.Message); }

            var previousJobWorkerCount = JobsUtility.JobWorkerCount;
            var jobWorkerCountChanged = false;
            try
            {
                // Carto <= 1.0.18 sizes SharedDataCollectionSystem.GetZoningTypes's
                // NativeParallelHashSet<Entity> to the exact zone-prefab count while
                // CollectZoningTypesJob writes from ScheduleParallel across thousands of
                // spawnable buildings. Under managed C# execution the TryAddAtomic
                // AllocEntry->FreeEntry window widens enough for concurrent duplicate inserts
                // to exceed capacity, corrupt firstFreeTLS, throw NullReferenceException while
                // holding SentinelLocked (-3), and spin-deadlock all other worker threads.
                // Running Carto's managed fallback single-threaded eliminates this race.
                if (previousJobWorkerCount != 0)
                {
                    JobsUtility.JobWorkerCount = 0;
                    jobWorkerCountChanged = true;
                }
            }
            catch (Exception ex)
            {
                Mod.Log.Warn("Could not switch JobsUtility.JobWorkerCount to 0 during Carto export: " + ex.Message);
            }

            var previousJobCompilerEnabled = JobsUtility.JobCompilerEnabled;
            object burstOptions = null;
            PropertyInfo enableBurstProperty = null;
            var previousBurstEnabled = previousJobCompilerEnabled;
            try
            {
                var burstAssembly = AppDomain.CurrentDomain.GetAssemblies()
                    .FirstOrDefault(a => a.GetName().Name == "Unity.Burst");
                var burstCompilerType = burstAssembly?.GetType("Unity.Burst.BurstCompiler");
                burstOptions = burstCompilerType?.GetField("Options", BindingFlags.Public | BindingFlags.Static)?.GetValue(null);
                enableBurstProperty = burstOptions?.GetType().GetProperty("EnableBurstCompilation", BindingFlags.Public | BindingFlags.Instance);
                if (enableBurstProperty != null && enableBurstProperty.CanRead && enableBurstProperty.CanWrite)
                {
                    previousBurstEnabled = (bool)enableBurstProperty.GetValue(burstOptions);
                    enableBurstProperty.SetValue(burstOptions, false);
                }
            }
            catch (Exception ex)
            {
                Mod.Log.Warn("Could not toggle Unity.Burst.BurstCompiler.Options.EnableBurstCompilation: " + ex.Message);
            }

            JobsUtility.JobCompilerEnabled = false;
            try
            {
                return exportAction();
            }
            finally
            {
                JobsUtility.JobCompilerEnabled = previousJobCompilerEnabled;
                try
                {
                    if (enableBurstProperty != null && burstOptions != null)
                        enableBurstProperty.SetValue(burstOptions, previousBurstEnabled);
                }
                catch (Exception ex)
                {
                    Mod.Log.Warn("Could not restore Unity.Burst.BurstCompiler.Options.EnableBurstCompilation: " + ex.Message);
                }
                if (jobWorkerCountChanged)
                {
                    try { JobsUtility.JobWorkerCount = previousJobWorkerCount; }
                    catch (Exception ex)
                    {
                        Mod.Log.Warn("Could not restore JobsUtility.JobWorkerCount (" + previousJobWorkerCount + "): " + ex.Message);
                        try { JobsUtility.ResetJobWorkerCount(); }
                        catch (Exception resetEx) { Mod.Log.Warn("Could not reset JobsUtility.JobWorkerCount: " + resetEx.Message); }
                    }
                }
            }
        }

        private static object Get(object target, string name)
        {
            var property = target.GetType().GetProperty(name)
                ?? throw new MissingMemberException(target.GetType().FullName, name);
            return property.GetValue(target);
        }
    }
}
