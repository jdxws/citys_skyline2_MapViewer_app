using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using Game.Agents;
using Game.Areas;
using Game.Buildings;
using Game.Citizens;
using Game.Common;
using Game.Companies;
using Game.Economy;
using Game.Objects;
using Game.Prefabs;
using Game.Routes;
using Game.SceneFlow;
using Game.Simulation;
using Game.Tools;
using Game.UI;
using Game.Zones;
using Unity.Collections;
using Unity.Entities;
using UnityEngine;

namespace SkylensAtlas.Export.Native
{
    [Flags]
    internal enum NativeBuildingCategory : long
    {
        None = 0,

        Abandoned = 1L << 0,
        Condemned = 1L << 1,
        Construction = 1L << 2,
        Destroyed = 1L << 3,

        Extension = 1L << 4,
        Extractor = 1L << 5,
        Property = 1L << 6,
        Public = 1L << 7,

        Admin = 1L << 8,
        Communication = 1L << 9,
        Decoration = 1L << 10,
        Disaster = 1L << 11,
        Education = 1L << 12,
        Fire = 1L << 13,
        Health = 1L << 14,
        Maintenance = 1L << 15,
        Mortuary = 1L << 16,
        Park = 1L << 17,
        Parking = 1L << 18,
        Police = 1L << 19,
        Post = 1L << 20,
        Power = 1L << 21,
        Research = 1L << 22,
        Sewage = 1L << 23,
        Transportation = 1L << 24,
        Waste = 1L << 25,
        Water = 1L << 26,

        Farmland = 1L << 27,
        Fishery = 1L << 28,
        Forestry = 1L << 29,
        Landfill = 1L << 30,
        OilField = 1L << 31,
        Quarry = 1L << 32,
        Ranch = 1L << 33
    }

    [Flags]
    internal enum NativeZoningCategory
    {
        None = 0,
        Residential = 1,
        Commercial = 2,
        Industrial = 4,
        Office = 8
    }

    internal enum NativeZoningDensity
    {
        Generic,
        Low,
        Medium,
        High
    }

    internal readonly struct NativeAddress
    {
        internal static readonly NativeAddress Empty = new NativeAddress(Entity.Null, Entity.Null, 0);

        internal NativeAddress(Entity district, Entity street, int number)
        {
            District = district;
            Street = street;
            Number = number;
        }

        internal Entity District { get; }
        internal Entity Street { get; }
        internal int Number { get; }
    }

    internal sealed class NativeThemeInfo
    {
        internal NativeThemeInfo(Entity entity, string name)
        {
            Entity = entity;
            Name = name ?? string.Empty;
        }

        internal Entity Entity { get; }
        internal string Name { get; }
    }

    internal sealed class NativeZoningInfo
    {
        internal NativeZoningInfo(
            Entity entity,
            ushort id,
            NativeZoningCategory category,
            NativeZoningDensity density,
            UnityEngine.Color color,
            string name,
            int themeIndex,
            string themeName)
        {
            Entity = entity;
            Id = id;
            Category = category;
            Density = density;
            Color = color;
            ColorHex = "#" + ColorUtility.ToHtmlStringRGB(color);
            Name = name ?? string.Empty;
            ThemeIndex = themeIndex;
            ThemeName = themeName ?? string.Empty;
        }

        internal Entity Entity { get; }
        internal ushort Id { get; }
        internal NativeZoningCategory Category { get; }
        internal NativeZoningDensity Density { get; }
        internal UnityEngine.Color Color { get; }
        internal string ColorHex { get; }
        internal string Name { get; }
        internal int ThemeIndex { get; }
        internal string ThemeName { get; }
    }

    internal sealed class NativeBuildingStat
    {
        internal Entity Entity;
        internal Entity Prefab;
        internal Entity MainBuilding;
        internal string ObjectType = "Building";
        internal NativeAddress Address = NativeAddress.Empty;
        internal NativeBuildingCategory Category;
        internal float Elevation;
        internal int Level;
        internal int ZoningIndex;
        internal bool HasBrand;
        internal string BrandName = string.Empty;
        internal Resource Product = Resource.NoResource;
        internal int Company;
        internal int Employee;
        internal int Household;
        internal int Labor;
        internal long Profit;
        internal int ResidentFemale;
        internal int ResidentMale;
        internal long Wage;
        internal double AgeSum;

        internal double GetAverageAge()
        {
            var residents = ResidentFemale + ResidentMale;
            return residents > 0 ? Math.Round(AgeSum / (double)residents, 1) : 0d;
        }

        internal double GetAverageProfit()
        {
            return Company > 0 ? Math.Round(Profit / (double)Company, 2) : 0d;
        }

        internal double GetAverageWage()
        {
            return Labor > 0 ? Math.Round(Wage / (double)Labor, 2) : 0d;
        }

        internal double GetSexRatio()
        {
            return ResidentFemale > 0 ? Math.Round((double)ResidentMale / ResidentFemale * 100d, 4) : 0d;
        }
    }

    /// <summary>
    /// Pure-managed shared city data collector replacing Carto's SharedDataCollectionSystem.
    /// Runs safely on the main thread with zero Burst jobs and zero fixed-size parallel hash sets.
    /// </summary>
    internal sealed class NativeSharedData
    {
        internal SnapshotCapture Capture { get; } = new SnapshotCapture();
        private readonly Dictionary<Entity, string> _labelNameCache = new Dictionary<Entity, string>();
        private readonly Dictionary<Entity, string> _prefabNameCache = new Dictionary<Entity, string>();
        private readonly Dictionary<Entity, string> _assetDisplayNameCache = new Dictionary<Entity, string>();
        private readonly List<KeyValuePair<Resource, string>> _singleResourceFlags = new List<KeyValuePair<Resource, string>>();

        private NativeSharedData(
            World world,
            EntityManager entityManager,
            PrefabSystem prefabSystem,
            NameSystem nameSystem,
            SimulationSystem simulationSystem)
        {
            World = world;
            EntityManager = entityManager;
            PrefabSystem = prefabSystem;
            NameSystem = nameSystem;
            SimulationSystem = simulationSystem;
            Themes = new List<NativeThemeInfo>();
            ZoningTypes = new List<NativeZoningInfo>();
            ZoningByEntity = new Dictionary<Entity, int>();
            ZoningById = new Dictionary<ushort, int>();
            BrandsByEntity = new Dictionary<Entity, string>();
            ResourceNames = new Dictionary<Resource, string>();
            BuildingStats = new List<NativeBuildingStat>();
            BuildingStatsByEntity = new Dictionary<Entity, NativeBuildingStat>();
        }

        internal World World { get; }
        internal EntityManager EntityManager { get; }
        internal PrefabSystem PrefabSystem { get; }
        internal NameSystem NameSystem { get; }
        internal SimulationSystem SimulationSystem { get; }

        internal List<NativeThemeInfo> Themes { get; }
        internal List<NativeZoningInfo> ZoningTypes { get; }
        internal Dictionary<Entity, int> ZoningByEntity { get; }
        internal Dictionary<ushort, int> ZoningById { get; }
        internal int UnzonedIndex { get; private set; }
        internal Dictionary<Entity, string> BrandsByEntity { get; }
        internal Dictionary<Resource, string> ResourceNames { get; }
        internal List<NativeBuildingStat> BuildingStats { get; }
        internal Dictionary<Entity, NativeBuildingStat> BuildingStatsByEntity { get; }

        internal static NativeSharedData Collect(World world)
        {
            if (world == null)
                throw new ArgumentNullException(nameof(world));

            var entityManager = world.EntityManager;
            entityManager.CompleteAllTrackedJobs();

            var prefabSystem = world.GetExistingSystemManaged<PrefabSystem>()
                ?? throw new InvalidOperationException("PrefabSystem is unavailable.");
            var nameSystem = world.GetOrCreateSystemManaged<NameSystem>()
                ?? throw new InvalidOperationException("NameSystem is unavailable.");
            var simulationSystem = world.GetExistingSystemManaged<SimulationSystem>()
                ?? throw new InvalidOperationException("SimulationSystem is unavailable.");

            var data = new NativeSharedData(world, entityManager, prefabSystem, nameSystem, simulationSystem);
            data.CollectResources();
            data.CollectBrands();
            var themesByPrefab = data.CollectThemes();
            data.CollectZoningTypes(themesByPrefab);
            data.CollectBuildingStats();
            return data;
        }

        internal static bool TryTranslate(string localeId, out string translated)
        {
            translated = localeId ?? string.Empty;
            if (string.IsNullOrEmpty(localeId))
                return false;

            var dict = GameManager.instance?.localizationManager?.activeDictionary;
            if (dict != null && dict.TryGetValue(localeId, out var value) && value != null)
            {
                translated = value;
                return true;
            }

            return false;
        }

        internal static string GetGenericThemeName()
        {
            var localeId = GameManager.instance?.localizationManager?.activeLocaleId ?? string.Empty;
            if (localeId.StartsWith("zh", StringComparison.OrdinalIgnoreCase))
                return "通用";
            if (localeId.StartsWith("ko", StringComparison.OrdinalIgnoreCase))
                return "일반";
            return "Generic";
        }

        internal static string FormatRgbHex(UnityEngine.Color color)
        {
            return "#" + ColorUtility.ToHtmlStringRGB(color);
        }

        internal static string FormatRgbHex(Color32 color)
        {
            return "#" + ColorUtility.ToHtmlStringRGB(color);
        }

        internal string GetLabelName(Entity entity)
        {
            if (entity == Entity.Null)
                return string.Empty;

            if (_labelNameCache.TryGetValue(entity, out var cached))
                return cached;

            var name = string.Empty;
            if (EntityManager.Exists(entity))
            {
                try { name = NameSystem.GetRenderedLabelName(entity) ?? string.Empty; }
                catch { name = string.Empty; }
            }

            _labelNameCache[entity] = name;
            return name;
        }

        internal string GetDebugName(Entity entity)
        {
            if (entity == Entity.Null || !EntityManager.Exists(entity))
                return string.Empty;

            try { return NameSystem.GetDebugName(entity) ?? string.Empty; }
            catch { return string.Empty; }
        }

        internal string GetPrefabName(Entity entity)
        {
            if (entity == Entity.Null)
                return string.Empty;

            if (_prefabNameCache.TryGetValue(entity, out var cached))
                return cached;

            var name = string.Empty;
            if (EntityManager.Exists(entity))
            {
                try { name = PrefabSystem.GetPrefabName(entity) ?? string.Empty; }
                catch { name = string.Empty; }
            }

            _prefabNameCache[entity] = name;
            return name;
        }

        internal string GetLocalizedAssetName(Entity prefabEntity)
        {
            if (prefabEntity == Entity.Null)
                return string.Empty;

            if (_assetDisplayNameCache.TryGetValue(prefabEntity, out var cached))
                return cached;

            var prefabName = GetPrefabName(prefabEntity);
            var display = !string.IsNullOrEmpty(prefabName) &&
                          TryTranslate("Assets.NAME[" + prefabName + "]", out var translated)
                ? translated
                : prefabName;

            _assetDisplayNameCache[prefabEntity] = display;
            return display;
        }

        internal string GetLocalizedProducts(Resource product)
        {
            if (product == Resource.NoResource)
                return string.Empty;

            if (ResourceNames.TryGetValue(product, out var exact))
                return exact;

            var sb = new StringBuilder();
            var raw = (ulong)product;
            for (var i = 0; i < _singleResourceFlags.Count; i++)
            {
                var entry = _singleResourceFlags[i];
                var bit = (ulong)entry.Key;
                if ((raw & bit) != 0)
                {
                    if (sb.Length > 0)
                        sb.Append(", ");
                    sb.Append(entry.Value);
                }
            }

            return sb.ToString();
        }

        internal NativeZoningInfo GetZoningInfo(int zoningIndex)
        {
            if (zoningIndex >= 0 && zoningIndex < ZoningTypes.Count)
                return ZoningTypes[zoningIndex];
            return ZoningTypes[UnzonedIndex];
        }

        internal NativeZoningInfo GetZoningInfoById(ushort zoneId)
        {
            if (ZoningById.TryGetValue(zoneId, out var index))
                return ZoningTypes[index];
            return ZoningTypes[UnzonedIndex];
        }

        internal bool TryResolveAddress(Entity target, Entity roadEdge, float curvePosition, out Entity road, out int number)
        {
            road = Entity.Null;
            number = 0;

            if (target == Entity.Null || roadEdge == Entity.Null)
                return false;
            if (!EntityManager.Exists(target) || !EntityManager.Exists(roadEdge))
                return false;

            try
            {
                return BuildingUtils.GetAddress(EntityManager, target, roadEdge, curvePosition, out road, out number);
            }
            catch
            {
                road = Entity.Null;
                number = 0;
                return false;
            }
        }

        internal NativeBuildingCategory GetBuildingCategory(Entity target)
        {
            var em = EntityManager;
            if (target == Entity.Null || !em.Exists(target))
                return NativeBuildingCategory.None;

            var hasPublicFacility = false;
            var category = NativeBuildingCategory.None;

            if (em.HasComponent<Abandoned>(target)) category |= NativeBuildingCategory.Abandoned;
            if (em.HasComponent<Condemned>(target)) category |= NativeBuildingCategory.Condemned;
            if (em.HasComponent<UnderConstruction>(target)) category |= NativeBuildingCategory.Construction;
            if (em.HasComponent<Destroyed>(target)) category |= NativeBuildingCategory.Destroyed;

            if (em.HasComponent<Game.Buildings.ServiceUpgrade>(target)) category |= NativeBuildingCategory.Extension;
            if (em.HasComponent<Game.Buildings.ExtractorFacility>(target)) category |= NativeBuildingCategory.Extractor;
            if (em.HasComponent<CommercialProperty>(target) ||
                em.HasComponent<IndustrialProperty>(target) ||
                em.HasComponent<ResidentialProperty>(target))
            {
                category |= NativeBuildingCategory.Property;
            }

            if (em.HasComponent<AdminBuilding>(target) || em.HasComponent<Game.Buildings.WelfareOffice>(target))
            {
                category |= NativeBuildingCategory.Admin;
                hasPublicFacility = true;
            }
            if (em.HasComponent<Game.Buildings.TelecomFacility>(target))
            {
                category |= NativeBuildingCategory.Communication;
                hasPublicFacility = true;
            }
            if (em.HasComponent<Game.Buildings.DisasterFacility>(target) ||
                em.HasComponent<Game.Buildings.EarlyDisasterWarningSystem>(target) ||
                em.HasComponent<Game.Buildings.EmergencyShelter>(target))
            {
                category |= NativeBuildingCategory.Disaster;
                hasPublicFacility = true;
            }
            if (em.HasComponent<Game.Buildings.School>(target))
            {
                category |= NativeBuildingCategory.Education;
                hasPublicFacility = true;
            }
            if (em.HasComponent<Game.Buildings.FireStation>(target) || em.HasComponent<Game.Buildings.FirewatchTower>(target))
            {
                category |= NativeBuildingCategory.Fire;
                hasPublicFacility = true;
            }
            if (em.HasComponent<Game.Buildings.Hospital>(target))
            {
                category |= NativeBuildingCategory.Health;
                hasPublicFacility = true;
            }
            if (em.HasComponent<Game.Buildings.MaintenanceDepot>(target))
            {
                category |= NativeBuildingCategory.Maintenance;
                hasPublicFacility = true;
            }
            if (em.HasComponent<Game.Buildings.DeathcareFacility>(target))
            {
                category |= NativeBuildingCategory.Mortuary;
                hasPublicFacility = true;
            }
            if (em.HasComponent<Game.Buildings.Park>(target))
            {
                category |= NativeBuildingCategory.Park;
                hasPublicFacility = true;
            }
            if (em.HasComponent<Game.Buildings.ParkingFacility>(target))
            {
                category |= NativeBuildingCategory.Parking;
                hasPublicFacility = true;
            }
            if (em.HasComponent<Game.Buildings.PoliceStation>(target) || em.HasComponent<Game.Buildings.Prison>(target))
            {
                category |= NativeBuildingCategory.Police;
                hasPublicFacility = true;
            }
            if (em.HasComponent<Game.Buildings.PostFacility>(target))
            {
                category |= NativeBuildingCategory.Post;
                hasPublicFacility = true;
            }
            if (em.HasComponent<Game.Buildings.Battery>(target) ||
                em.HasComponent<ElectricityProducer>(target) ||
                em.HasComponent<Game.Buildings.Transformer>(target))
            {
                category |= NativeBuildingCategory.Power;
                hasPublicFacility = true;
            }
            if (em.HasComponent<Game.Buildings.ResearchFacility>(target))
            {
                category |= NativeBuildingCategory.Research;
                hasPublicFacility = true;
            }
            if (em.HasComponent<Game.Buildings.SewageOutlet>(target))
            {
                category |= NativeBuildingCategory.Sewage;
                hasPublicFacility = true;
            }
            if (em.HasComponent<BicycleParkingFacility>(target) ||
                em.HasComponent<Game.Buildings.TransportDepot>(target) ||
                em.HasComponent<Game.Buildings.TransportStation>(target) ||
                em.HasComponent<Game.Routes.TransportStop>(target))
            {
                category |= NativeBuildingCategory.Transportation;
                hasPublicFacility = true;
            }
            if (em.HasComponent<Game.Buildings.GarbageFacility>(target))
            {
                category |= NativeBuildingCategory.Waste;
                hasPublicFacility = true;
            }
            if (em.HasComponent<Game.Buildings.WaterPumpingStation>(target))
            {
                category |= NativeBuildingCategory.Water;
                hasPublicFacility = true;
            }

            if (em.HasComponent<Game.Common.Native>(target) && category == NativeBuildingCategory.None)
                category |= NativeBuildingCategory.Decoration;

            return hasPublicFacility ? category | NativeBuildingCategory.Public : category;
        }

        internal bool TryGetComponent<T>(Entity entity, out T value) where T : unmanaged, IComponentData
        {
            if (entity != Entity.Null && EntityManager.Exists(entity) && EntityManager.HasComponent<T>(entity))
            {
                value = EntityManager.GetComponentData<T>(entity);
                return true;
            }

            value = default;
            return false;
        }

        internal bool TryGetReadOnlyBuffer<T>(Entity entity, out DynamicBuffer<T> buffer) where T : unmanaged, IBufferElementData
        {
            if (entity != Entity.Null && EntityManager.Exists(entity) && EntityManager.HasBuffer<T>(entity))
            {
                buffer = EntityManager.GetBuffer<T>(entity, true);
                return true;
            }

            buffer = default;
            return false;
        }

        private void CollectResources()
        {
            ResourceNames.Clear();
            _singleResourceFlags.Clear();

            var values = (Resource[])Enum.GetValues(typeof(Resource));
            for (var i = 0; i < values.Length; i++)
            {
                var resource = values[i];
                if (ResourceNames.ContainsKey(resource))
                    continue;

                var enumName = Enum.GetName(typeof(Resource), resource) ?? resource.ToString();
                string label;
                if (resource == Resource.NoResource)
                {
                    label = string.Empty;
                }
                else if (TryTranslate("Resources.TITLE[" + enumName + "]", out var translated))
                {
                    label = translated;
                }
                else
                {
                    label = enumName;
                }

                ResourceNames[resource] = label;

                var raw = (ulong)resource;
                if (raw != 0 && (raw & (raw - 1)) == 0)
                    _singleResourceFlags.Add(new KeyValuePair<Resource, string>(resource, label));
            }
        }

        private void CollectBrands()
        {
            BrandsByEntity.Clear();
            using var query = EntityManager.CreateEntityQuery(ComponentType.ReadOnly<BrandData>());
            using var entities = query.ToEntityArray(Allocator.Temp);
            for (var i = 0; i < entities.Length; i++)
            {
                var brand = entities[i];
                BrandsByEntity[brand] = GetPrefabName(brand);
            }
        }

        private Dictionary<PrefabBase, int> CollectThemes()
        {
            Themes.Clear();
            var themesByPrefab = new Dictionary<PrefabBase, int>();
            Themes.Add(new NativeThemeInfo(Entity.Null, GetGenericThemeName()));

            using (var themeQuery = EntityManager.CreateEntityQuery(
                ComponentType.ReadOnly<PrefabData>(),
                ComponentType.ReadOnly<ThemeData>()))
            {
                using var entities = themeQuery.ToEntityArray(Allocator.Temp);
                using var prefabs = themeQuery.ToComponentDataArray<PrefabData>(Allocator.Temp);
                for (var i = 0; i < entities.Length; i++)
                {
                    if (!PrefabSystem.TryGetPrefab(prefabs[i], out PrefabBase themePrefab) || themePrefab == null)
                        continue;

                    var prefabName = GetPrefabName(entities[i]);
                    var label = TryTranslate("Assets.THEME[" + prefabName + "]", out var translated)
                        ? translated
                        : prefabName;
                    Themes.Add(new NativeThemeInfo(entities[i], label));
                    themesByPrefab[themePrefab] = Themes.Count - 1;
                }
            }

            using (var packQuery = EntityManager.CreateEntityQuery(
                ComponentType.ReadOnly<AssetPackData>(),
                ComponentType.ReadOnly<PrefabData>()))
            {
                using var entities = packQuery.ToEntityArray(Allocator.Temp);
                using var prefabs = packQuery.ToComponentDataArray<PrefabData>(Allocator.Temp);
                for (var i = 0; i < entities.Length; i++)
                {
                    if (!PrefabSystem.TryGetPrefab(prefabs[i], out PrefabBase packPrefab) || packPrefab == null)
                        continue;

                    var prefabName = GetPrefabName(entities[i]);
                    var label = TryTranslate("Assets.NAME[" + prefabName + "]", out var translated)
                        ? translated
                        : prefabName;
                    Themes.Add(new NativeThemeInfo(entities[i], label));
                    themesByPrefab[packPrefab] = Themes.Count - 1;
                }
            }

            return themesByPrefab;
        }

        private void CollectZoningTypes(Dictionary<PrefabBase, int> themesByPrefab)
        {
            ZoningTypes.Clear();
            ZoningByEntity.Clear();
            ZoningById.Clear();

            var seenZones = new HashSet<Entity>();
            var commercialIndex = TypeManager.GetTypeIndex<CommercialProperty>();
            var industrialIndex = TypeManager.GetTypeIndex<IndustrialProperty>();
            var officeIndex = TypeManager.GetTypeIndex<OfficeProperty>();
            var residentialIndex = TypeManager.GetTypeIndex<ResidentialProperty>();

            using (var spawnableQuery = EntityManager.CreateEntityQuery(
                ComponentType.ReadOnly<ObjectData>(),
                ComponentType.ReadOnly<SpawnableBuildingData>()))
            {
                using var objectDatas = spawnableQuery.ToComponentDataArray<ObjectData>(Allocator.Temp);
                using var spawnableDatas = spawnableQuery.ToComponentDataArray<SpawnableBuildingData>(Allocator.Temp);
                for (var i = 0; i < spawnableDatas.Length; i++)
                {
                    var zoneEntity = spawnableDatas[i].m_ZonePrefab;
                    if (zoneEntity == Entity.Null || !seenZones.Add(zoneEntity))
                        continue;
                    if (!TryGetComponent(zoneEntity, out ZoneData zoneData) || !TryGetComponent(zoneEntity, out PrefabData prefabData))
                        continue;

                    var categories = NativeZoningCategory.None;
                    var archetype = objectDatas[i].m_Archetype;
                    if (archetype.Valid)
                    {
                        using var compTypes = archetype.GetComponentTypes(Allocator.Temp);
                        for (var j = 0; j < compTypes.Length; j++)
                        {
                            var idx = compTypes[j].TypeIndex;
                            if (idx == commercialIndex) categories |= NativeZoningCategory.Commercial;
                            if (idx == industrialIndex) categories |= NativeZoningCategory.Industrial;
                            if (idx == officeIndex) categories |= NativeZoningCategory.Office;
                            if (idx == residentialIndex) categories |= NativeZoningCategory.Residential;
                        }
                    }

                    if ((categories & NativeZoningCategory.Office) != 0)
                        categories &= ~NativeZoningCategory.Industrial;

                    var density = GetZoningDensity(categories, zoneData);
                    var zoneId = zoneData.m_ZoneType.m_Index;
                    if (zoneId == 0)
                    {
                        categories = NativeZoningCategory.None;
                        density = NativeZoningDensity.Generic;
                    }

                    AddZoningEntry(zoneEntity, zoneId, categories, density, prefabData, themesByPrefab);
                }
            }

            using (var zoneQuery = EntityManager.CreateEntityQuery(
                ComponentType.ReadOnly<ZoneData>(),
                ComponentType.ReadOnly<PrefabData>()))
            {
                using var entities = zoneQuery.ToEntityArray(Allocator.Temp);
                using var zoneDatas = zoneQuery.ToComponentDataArray<ZoneData>(Allocator.Temp);
                using var prefabDatas = zoneQuery.ToComponentDataArray<PrefabData>(Allocator.Temp);
                for (var i = 0; i < entities.Length; i++)
                {
                    var zoneEntity = entities[i];
                    if (!seenZones.Add(zoneEntity))
                        continue;

                    var zoneData = zoneDatas[i];
                    var categories = zoneData.m_AreaType switch
                    {
                        Game.Zones.AreaType.Residential => NativeZoningCategory.Residential,
                        Game.Zones.AreaType.Commercial => NativeZoningCategory.Commercial,
                        Game.Zones.AreaType.Industrial => NativeZoningCategory.Industrial,
                        _ => NativeZoningCategory.None
                    };

                    if ((zoneData.m_ZoneFlags & ZoneFlags.Office) != 0)
                    {
                        categories |= NativeZoningCategory.Office;
                        categories &= ~NativeZoningCategory.Industrial;
                    }

                    var density = GetZoningDensity(categories, zoneData);
                    var zoneId = zoneData.m_ZoneType.m_Index;
                    if (zoneId == 0)
                    {
                        categories = NativeZoningCategory.None;
                        density = NativeZoningDensity.Generic;
                    }

                    AddZoningEntry(zoneEntity, zoneId, categories, density, prefabDatas[i], themesByPrefab);
                }
            }

            // Append Unzoned fallback entry at the end.
            var genericTheme = Themes.Count > 0 ? Themes[0].Name : "Generic";
            UnzonedIndex = ZoningTypes.Count;
            ZoningTypes.Add(new NativeZoningInfo(
                Entity.Null,
                0,
                NativeZoningCategory.None,
                NativeZoningDensity.Generic,
                default,
                "Unzoned",
                0,
                genericTheme));
        }

        private void AddZoningEntry(
            Entity zoneEntity,
            ushort zoneId,
            NativeZoningCategory categories,
            NativeZoningDensity density,
            PrefabData prefabData,
            Dictionary<PrefabBase, int> themesByPrefab)
        {
            var themeIndex = 0;
            var color = default(UnityEngine.Color);
            string label;

            if (PrefabSystem.TryGetPrefab(prefabData, out ZonePrefab zonePrefab) && zonePrefab != null)
            {
                color = zonePrefab.m_Color;

                if (zonePrefab.Has<AssetPackItem>())
                {
                    var packs = zonePrefab.GetComponent<AssetPackItem>().m_Packs;
                    if (packs != null && packs.Length >= 1 && packs[0] != null &&
                        themesByPrefab.TryGetValue(packs[0], out var packThemeIndex))
                    {
                        themeIndex = packThemeIndex;
                    }
                }

                if (zonePrefab.Has<ThemeObject>())
                {
                    var themePrefab = zonePrefab.GetComponent<ThemeObject>().m_Theme;
                    if (themePrefab != null && themesByPrefab.TryGetValue(themePrefab, out var objThemeIndex))
                        themeIndex = objThemeIndex;
                }

                var prefabName = GetPrefabName(zoneEntity);
                label = TryTranslate("Assets.NAME[" + prefabName + "]", out var translated)
                    ? translated
                    : prefabName;
            }
            else
            {
                label = "Placeholder";
            }

            var themeName = themeIndex >= 0 && themeIndex < Themes.Count ? Themes[themeIndex].Name : string.Empty;
            var listIndex = ZoningTypes.Count;
            ZoningTypes.Add(new NativeZoningInfo(zoneEntity, zoneId, categories, density, color, label, themeIndex, themeName));

            if (!ZoningByEntity.ContainsKey(zoneEntity))
                ZoningByEntity[zoneEntity] = listIndex;
            if (!ZoningById.ContainsKey(zoneId))
                ZoningById[zoneId] = listIndex;
        }

        private static NativeZoningDensity GetZoningDensity(NativeZoningCategory categories, ZoneData zoneData)
        {
            var heightLimit = zoneData.m_MaxHeight;
            if ((categories & NativeZoningCategory.Residential) != 0)
            {
                if (heightLimit < 12) return NativeZoningDensity.Low;
                if (heightLimit < 60) return NativeZoningDensity.Medium;
                return NativeZoningDensity.High;
            }

            if ((categories & (NativeZoningCategory.Commercial | NativeZoningCategory.Office)) != 0)
                return heightLimit < 20 ? NativeZoningDensity.Low : NativeZoningDensity.High;

            return NativeZoningDensity.Generic;
        }

        private void CollectBuildingStats()
        {
            BuildingStats.Clear();
            BuildingStatsByEntity.Clear();

            // 1. Collect company dividends (1/8 of cash split across employees, matching CompanyDividendSystem).
            var dividendByCompany = new Dictionary<Entity, int>();
            using (var companyQuery = EntityManager.CreateEntityQuery(new EntityQueryDesc
            {
                All = new[]
                {
                    ComponentType.ReadOnly<CompanyData>(),
                    ComponentType.ReadOnly<Employee>(),
                    ComponentType.ReadOnly<Game.Economy.Resources>()
                },
                None = new[]
                {
                    ComponentType.ReadOnly<Game.Objects.OutsideConnection>(),
                    ComponentType.ReadOnly<Deleted>(),
                    ComponentType.ReadOnly<Temp>()
                }
            }))
            {
                using var companies = companyQuery.ToEntityArray(Allocator.Temp);
                for (var i = 0; i < companies.Length; i++)
                {
                    var company = companies[i];
                    if (!TryGetReadOnlyBuffer(company, out DynamicBuffer<Employee> employees) || employees.Length <= 0)
                        continue;
                    if (!TryGetReadOnlyBuffer(company, out DynamicBuffer<Game.Economy.Resources> resources))
                        continue;

                    var cash = EconomyUtils.GetResources(Resource.Money, resources);
                    if (cash > 0)
                        dividendByCompany[company] = cash / (8 * employees.Length);
                }
            }

            // 2. Count a resident only once during a tenancy change. Entity indexes
            // are stable during this synchronous capture. Nothing per citizen is serialized.
            var counted = new System.Collections.BitArray(0);

            // 3. Read economy & time singletons safely.
            var economyParameter = default(EconomyParameterData);
            using (var econQuery = EntityManager.CreateEntityQuery(ComponentType.ReadOnly<EconomyParameterData>()))
            {
                if (econQuery.TryGetSingleton(out EconomyParameterData singleton))
                    economyParameter = singleton;
            }

            var timeData = default(TimeData);
            using (var timeQuery = EntityManager.CreateEntityQuery(ComponentType.ReadOnly<TimeData>()))
            {
                if (timeQuery.TryGetSingleton(out TimeData singleton))
                    timeData = singleton;
            }
            var currentFrame = SimulationSystem.frameIndex;

            // 4. Collect stats for every active non-placeholder building.
            using var buildingQuery = EntityManager.CreateEntityQuery(new EntityQueryDesc
            {
                All = new[]
                {
                    ComponentType.ReadOnly<Building>(),
                    ComponentType.ReadOnly<PrefabRef>()
                },
                None = new[]
                {
                    ComponentType.ReadOnly<Placeholder>(),
                    ComponentType.ReadOnly<Deleted>(),
                    ComponentType.ReadOnly<Temp>()
                }
            });

            using var buildings = buildingQuery.ToEntityArray(Allocator.Temp);
            using var buildingComponents = buildingQuery.ToComponentDataArray<Building>(Allocator.Temp);
            using var prefabRefs = buildingQuery.ToComponentDataArray<PrefabRef>(Allocator.Temp);

            BuildingStats.Capacity = buildings.Length;
            for (var i = 0; i < buildings.Length; i++)
            {
                var building = buildings[i];
                var buildingComponent = buildingComponents[i];
                var prefabRef = prefabRefs[i];
                var isFirstShop = true;

                var stat = new NativeBuildingStat
                {
                    Entity = building,
                    Prefab = prefabRef.m_Prefab,
                    MainBuilding = Entity.Null,
                    ObjectType = "Building",
                    Category = GetBuildingCategory(building),
                    ZoningIndex = UnzonedIndex
                };

                if (TryGetComponent(building, out Game.Objects.Transform transform))
                    stat.Elevation = transform.m_Position.y;

                if (TryGetReadOnlyBuffer(building, out DynamicBuffer<Employee> buildingEmployees))
                    stat.Employee += buildingEmployees.Length;

                if (TryGetReadOnlyBuffer(building, out DynamicBuffer<Renter> renters))
                {
                    for (var r = 0; r < renters.Length; r++)
                    {
                        var renter = renters[r].m_Renter;
                        if (renter == Entity.Null || !EntityManager.Exists(renter))
                            continue;

                        if (TryGetComponent(renter, out CompanyData companyData))
                        {
                            stat.Company++;

                            if (TryGetComponent(renter, out TaxPayer taxData))
                                stat.Profit += (long)taxData.m_UntaxedIncome * TaxSystem.kUpdatesPerDay;

                            if (isFirstShop)
                            {
                                if (BrandsByEntity.TryGetValue(companyData.m_Brand, out var brandName))
                                {
                                    stat.HasBrand = true;
                                    stat.BrandName = brandName;
                                }

                                if (TryGetComponent(renter, out PrefabRef renterPrefab) &&
                                    TryGetComponent(renterPrefab.m_Prefab, out IndustrialProcessData processData))
                                {
                                    stat.Product = processData.m_Output.m_Resource;
                                }

                                isFirstShop = false;
                            }
                        }

                        if (TryGetReadOnlyBuffer(renter, out DynamicBuffer<Employee> renterEmployees))
                            stat.Employee += renterEmployees.Length;

                        // A household can still be in a former building's renter buffer.
                        if (EntityManager.HasComponent<Household>(renter) &&
                            TryGetComponent(renter, out PropertyRenter tenancy) &&
                            tenancy.m_Property != Entity.Null && tenancy.m_Property != building)
                            continue;

                        if (EntityManager.HasComponent<Household>(renter))
                            stat.Household++;

                        if (TryGetReadOnlyBuffer(renter, out DynamicBuffer<HouseholdCitizen> citizens))
                        {
                            for (var c = 0; c < citizens.Length; c++)
                            {
                                var citizen = citizens[c].m_Citizen;
                                if (!TryGetComponent(citizen, out Citizen citizenComponent) ||
                                    !TryGetComponent(citizen, out HouseholdMember member) || member.m_Household != renter ||
                                    EntityManager.HasComponent<Deleted>(citizen) || EntityManager.HasComponent<Temp>(citizen))
                                    continue;

                                TryGetComponent(citizen, out HealthProblem health);
                                if (!IsResident(citizenComponent.m_State, health)) continue;

                                int index = citizen.Index;
                                if (index >= counted.Length)
                                    counted.Length = Math.Max(index + 1, Math.Max(1024, counted.Length * 2));
                                if (counted[index]) continue;
                                counted[index] = true;

                                stat.AgeSum += citizenComponent.GetAgeInDays(currentFrame, timeData);
                                if ((citizenComponent.m_State & CitizenFlags.Male) != 0) stat.ResidentMale++;
                                else stat.ResidentFemale++;

                                if (TryGetComponent(citizen, out Worker workerData) &&
                                    workerData.m_Workplace != Entity.Null &&
                                    TryGetReadOnlyBuffer(workerData.m_Workplace, out DynamicBuffer<Employee> workplaceEmployees))
                                {
                                    for (var k = 0; k < workplaceEmployees.Length; k++)
                                    {
                                        if (workplaceEmployees[k].m_Worker != citizen)
                                            continue;

                                        long salary = economyParameter.GetWage(workerData.m_Level);
                                        if (dividendByCompany.TryGetValue(workerData.m_Workplace, out var dividend))
                                            salary += dividend;

                                        stat.Labor++;
                                        stat.Wage += salary;
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }

                if (TryGetComponent(prefabRef.m_Prefab, out SpawnableBuildingData spawnableData))
                {
                    stat.Level = spawnableData.m_Level;
                    if (ZoningByEntity.TryGetValue(spawnableData.m_ZonePrefab, out var zoningIdx))
                        stat.ZoningIndex = zoningIdx;
                }

                var district = TryGetComponent(building, out CurrentDistrict currentDistrict)
                    ? currentDistrict.m_District
                    : Entity.Null;

                if (TryResolveAddress(building, buildingComponent.m_RoadEdge, buildingComponent.m_CurvePosition, out var road, out var houseNumber))
                    stat.Address = new NativeAddress(district, road, houseNumber);
                else
                    stat.Address = new NativeAddress(district, Entity.Null, 0);

                Capture.BuildingResidents += stat.ResidentMale + stat.ResidentFemale;
                BuildingStats.Add(stat);
                BuildingStatsByEntity[building] = stat;
            }
        }

        // Same inclusion flags and death check as CountHouseholdDataSystem.CountCitizensJob.
        // A valid homeless citizen still belongs to the city, but may have no home to map.
        internal static bool IsResident(CitizenFlags state, HealthProblem health)
        {
            const CitizenFlags mask = CitizenFlags.ValidCitizen | CitizenFlags.Tourist | CitizenFlags.Commuter;
            return (state & mask) == CitizenFlags.ValidCitizen && !Game.Citizens.CitizenUtils.IsDead(health);
        }
    }
}
