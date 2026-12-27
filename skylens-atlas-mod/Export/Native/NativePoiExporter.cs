using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using Colossal.Mathematics;
using Game.Areas;
using Game.Buildings;
using Game.City;
using Game.Common;
using Game.Economy;
using Game.Net;
using Game.Objects;
using Game.Prefabs;
using Game.Routes;
using Game.Tools;
using Game.UI;
using Newtonsoft.Json;
using Unity.Collections;
using Unity.Entities;
using Unity.Mathematics;

namespace SkylensAtlas.Export.Native
{
    internal enum NativePoiCategory
    {
        None = 0,

        Admin,
        Communication,
        Disaster,
        EducationCollege,
        EducationElementary,
        EducationGeneric,
        EducationHigh,
        EducationUniversity,
        Fire,
        FireWatchTower,
        Health,
        Maintenance,
        MortuaryCemetery,
        MortuaryCrematorium,
        MortuaryGeneric,
        Police,
        Post,
        PostBox,
        PowerBattery,
        PowerDam,
        PowerGeneric,
        PowerPlant,
        PowerSubstation,
        PowerTurbine,
        Prison,
        Research,
        Sewage,
        UtilityPole,
        UtilityPylon,
        Waste,
        Water,

        Helipad,
        LevelCrossing,
        Parking,
        SpaceCenter,
        TrafficLight,
        BicycleStand,
        BuildingBicycle,
        BuildingBus,
        BuildingCargoAirplane,
        BuildingCargoShip,
        BuildingCargoTrain,
        BuildingFerry,
        BuildingHelicopter,
        BuildingPassengerAirplane,
        BuildingPassengerShip,
        BuildingPassengerTrain,
        BuildingSubway,
        BuildingTaxi,
        BuildingTram,
        DepotBus,
        DepotFerry,
        DepotGeneric,
        DepotSubway,
        DepotTaxi,
        DepotTrain,
        DepotTram,
        StopBus,
        StopCargoAirplane,
        StopCargoShip,
        StopCargoTrain,
        StopFerry,
        StopHelicopter,
        StopPassengerAirplane,
        StopPassengerShip,
        StopPassengerTrain,
        StopSubway,
        StopTaxi,
        StopTram,
        TransportationGeneric,

        StoreOffice,
        StoreGeneric,
        StoreBank,
        StoreBar,
        StoreBookStore,
        StoreBeverage,
        StoreCarStore,
        StoreChemicals,
        StoreConvenienceStore,
        StoreDrugStore,
        StoreElectronics,
        StoreFashionStore,
        StoreFood,
        StoreFurniture,
        StoreGasStation,
        StoreHotel,
        StoreMedia,
        StorePlastics,
        StoreRecreation,
        StoreRestaurant,
        StoreSoftware,
        StoreTelecom,

        IndustrialCoal,
        IndustrialCotton,
        IndustrialFactory,
        IndustrialFish,
        IndustrialGeneric,
        IndustrialGrain,
        IndustrialLivestock,
        IndustrialOil,
        IndustrialOre,
        IndustrialStone,
        IndustrialVegetables,
        IndustrialWarehouse,
        IndustrialWood,

        Attraction,
        Park
    }

    [Flags]
    internal enum NativePoiObjectFlags
    {
        None = 0,
        POIPrivate = 1 << 0,
        POIPublic = 1 << 1,
        POITransport = 1 << 2,
        POIUtility = 1 << 3
    }

    /// <summary>
    /// Exports POI_Location.json (private/public/transport/utility POIs) directly from ECS without Carto.
    /// </summary>
    internal static class NativePoiExporter
    {
        private sealed class PoiRecord
        {
            internal Entity Entity;
            internal Entity Owner;
            internal bool HasOwner;
            internal bool HasCustomName;
            internal bool HasBrand;
            internal string BrandName = string.Empty;
            internal bool IsDistrictVerified;
            internal NativeAddress Address = NativeAddress.Empty;
            internal float3 WorldPosition;
            internal double3 Wgs84Location;
            internal NativePoiObjectFlags ObjectFlags;
            internal List<NativePoiCategory> Categories = new List<NativePoiCategory>(2);
        }

        private readonly struct DistrictEntry
        {
            internal DistrictEntry(Entity entity, float2 min, float2 max, Triangle2[] triangles)
            {
                Entity = entity;
                Min = min;
                Max = max;
                Triangles = triangles;
            }

            internal Entity Entity { get; }
            internal float2 Min { get; }
            internal float2 Max { get; }
            internal Triangle2[] Triangles { get; }
        }

        private readonly struct PoiWriteState
        {
            internal PoiWriteState(string name, string district, string street, int number, string category, string objectType, int stopId)
            {
                Name = name;
                District = district;
                Street = street;
                Number = number;
                Category = category;
                ObjectType = objectType;
                StopId = stopId;
            }

            internal string Name { get; }
            internal string District { get; }
            internal string Street { get; }
            internal int Number { get; }
            internal string Category { get; }
            internal string ObjectType { get; }
            internal int StopId { get; }
        }

        private static readonly Action<JsonTextWriter, PoiWriteState> WritePoiProperties = (w, s) =>
        {
            GeoJsonStreamWriter.WriteProp(w, "Name", s.Name);
            GeoJsonStreamWriter.WriteProp(w, "Address_District", s.District);
            GeoJsonStreamWriter.WriteProp(w, "Address_Street", s.Street);
            GeoJsonStreamWriter.WriteProp(w, "Address_Number", s.Number);
            GeoJsonStreamWriter.WriteProp(w, "Category", s.Category);
            GeoJsonStreamWriter.WriteProp(w, "Object", s.ObjectType);
            if (s.StopId >= 0) GeoJsonStreamWriter.WriteProp(w, "StopId", s.StopId);
        };

        internal static int Export(NativeSharedData shared, string filePath)
        {
            if (shared == null) throw new ArgumentNullException(nameof(shared));

            var projection = NativeProjection.Default;
            var pois = new List<PoiRecord>(shared.BuildingStats.Count + 1024);

            CollectBuildingPois(shared, projection, pois);
            CollectHelipadPois(shared, projection, pois);
            CollectTrafficLightPois(shared, projection, pois);
            CollectTransportStopPois(shared, projection, pois);
            CollectUtilityPylonPois(shared, projection, pois);
            AssignDistrictsToUnverifiedPois(shared, pois);

            return GeoJsonStreamWriter.WriteFile(filePath, shared.Capture, writer =>
            {
                for (var i = 0; i < pois.Count; i++)
                {
                    var poi = pois[i];
                    if (poi.ObjectFlags == NativePoiObjectFlags.None || poi.Categories.Count == 0)
                        continue;

                    var name = ResolvePoiName(shared, poi);
                    var district = shared.GetLabelName(poi.Address.District);
                    var street = shared.GetLabelName(poi.Address.Street);
                    var category = FormatCategories(poi.Categories);
                    var objectType = poi.ObjectFlags.ToString("G");

                    var state = new PoiWriteState(name, district, street, poi.Address.Number, category, objectType,
                        poi.ObjectFlags == NativePoiObjectFlags.POITransport && shared.EntityManager.HasComponent<Game.Routes.TransportStop>(poi.Entity) ? poi.Entity.Index : -1);
                    writer.WritePointFeature(poi.Wgs84Location, state, WritePoiProperties);
                }
            });
        }

        private static void CollectBuildingPois(NativeSharedData shared, NativeProjection projection, List<PoiRecord> output)
        {
            var attractions = CollectAttractionPrefabs(shared);
            var stats = shared.BuildingStats;

            for (var i = 0; i < stats.Count; i++)
            {
                var stat = stats[i];
                if (!shared.TryGetComponent(stat.Entity, out Game.Objects.Transform transform))
                    continue;

                var categories = new List<NativePoiCategory>(2);
                var objectFlags = ClassifyBuildingPoi(shared, stat, attractions, categories);
                if (categories.Count == 0 || objectFlags == NativePoiObjectFlags.None)
                    continue;

                output.Add(new PoiRecord
                {
                    Entity = stat.Entity,
                    HasCustomName = shared.EntityManager.HasComponent<CustomName>(stat.Entity),
                    HasBrand = stat.HasBrand,
                    BrandName = stat.BrandName,
                    IsDistrictVerified = true,
                    Address = stat.Address,
                    WorldPosition = transform.m_Position,
                    Wgs84Location = projection.WorldToWgs84(transform.m_Position),
                    ObjectFlags = objectFlags,
                    Categories = categories
                });
            }
        }

        private static NativePoiObjectFlags ClassifyBuildingPoi(
            NativeSharedData shared,
            NativeBuildingStat stat,
            HashSet<Entity> attractions,
            List<NativePoiCategory> categories)
        {
            var em = shared.EntityManager;
            var entity = stat.Entity;
            var prefab = stat.Prefab;
            var hasPrefab = prefab != Entity.Null;
            var cat = stat.Category;
            var product = stat.Product;
            var flags = NativePoiObjectFlags.None;

            if ((cat & NativeBuildingCategory.Property) != 0 && stat.HasBrand)
            {
                var zoning = shared.GetZoningInfo(stat.ZoningIndex);
                var isCommercial = (zoning.Category & NativeZoningCategory.Commercial) != 0;
                var isIndustrial = (zoning.Category & NativeZoningCategory.Industrial) != 0;
                var isOffice = (zoning.Category & NativeZoningCategory.Office) != 0;

                if ((cat & NativeBuildingCategory.Extractor) != 0)
                {
                    flags |= NativePoiObjectFlags.POIPrivate;
                    var matched = false;
                    if ((product & Resource.Coal) != 0) { AddUnique(categories, NativePoiCategory.IndustrialCoal); matched = true; }
                    if ((product & Resource.Cotton) != 0) { AddUnique(categories, NativePoiCategory.IndustrialCotton); matched = true; }
                    if ((product & Resource.Fish) != 0) { AddUnique(categories, NativePoiCategory.IndustrialFish); matched = true; }
                    if ((product & Resource.Grain) != 0) { AddUnique(categories, NativePoiCategory.IndustrialGrain); matched = true; }
                    if ((product & Resource.Livestock) != 0) { AddUnique(categories, NativePoiCategory.IndustrialLivestock); matched = true; }
                    if ((product & Resource.Oil) != 0) { AddUnique(categories, NativePoiCategory.IndustrialOil); matched = true; }
                    if ((product & Resource.Ore) != 0) { AddUnique(categories, NativePoiCategory.IndustrialOre); matched = true; }
                    if ((product & Resource.Stone) != 0) { AddUnique(categories, NativePoiCategory.IndustrialStone); matched = true; }
                    if ((product & Resource.Vegetables) != 0) { AddUnique(categories, NativePoiCategory.IndustrialVegetables); matched = true; }
                    if ((product & Resource.Wood) != 0) { AddUnique(categories, NativePoiCategory.IndustrialWood); matched = true; }
                    if (!matched) AddUnique(categories, NativePoiCategory.IndustrialGeneric);
                }
                else
                {
                    if (isCommercial || isOffice)
                    {
                        flags |= NativePoiObjectFlags.POIPrivate;
                        var matched = false;
                        if ((product & Resource.Beverages) != 0) { AddUnique(categories, NativePoiCategory.StoreBeverage); matched = true; }
                        if ((product & Resource.Chemicals) != 0) { AddUnique(categories, NativePoiCategory.StoreChemicals); matched = true; }
                        if ((product & Resource.ConvenienceFood) != 0) { AddUnique(categories, NativePoiCategory.StoreConvenienceStore); matched = true; }
                        if ((product & Resource.Electronics) != 0) { AddUnique(categories, NativePoiCategory.StoreElectronics); matched = true; }
                        if ((product & Resource.Entertainment) != 0) { AddUnique(categories, NativePoiCategory.StoreBar); matched = true; }
                        if ((product & Resource.Financial) != 0) { AddUnique(categories, NativePoiCategory.StoreBank); matched = true; }
                        if ((product & Resource.Food) != 0) { AddUnique(categories, NativePoiCategory.StoreFood); matched = true; }
                        if ((product & Resource.Furniture) != 0) { AddUnique(categories, NativePoiCategory.StoreFurniture); matched = true; }
                        if ((product & Resource.Lodging) != 0) { AddUnique(categories, NativePoiCategory.StoreHotel); matched = true; }
                        if ((product & Resource.Meals) != 0) { AddUnique(categories, NativePoiCategory.StoreRestaurant); matched = true; }
                        if ((product & Resource.Media) != 0) { AddUnique(categories, NativePoiCategory.StoreMedia); matched = true; }
                        if ((product & Resource.Paper) != 0) { AddUnique(categories, NativePoiCategory.StoreBookStore); matched = true; }
                        if ((product & Resource.Petrochemicals) != 0) { AddUnique(categories, NativePoiCategory.StoreGasStation); matched = true; }
                        if ((product & Resource.Pharmaceuticals) != 0) { AddUnique(categories, NativePoiCategory.StoreDrugStore); matched = true; }
                        if ((product & Resource.Plastics) != 0) { AddUnique(categories, NativePoiCategory.StorePlastics); matched = true; }
                        if ((product & Resource.Recreation) != 0) { AddUnique(categories, NativePoiCategory.StoreRecreation); matched = true; }
                        if ((product & Resource.Software) != 0) { AddUnique(categories, NativePoiCategory.StoreSoftware); matched = true; }
                        if ((product & Resource.Telecom) != 0) { AddUnique(categories, NativePoiCategory.StoreTelecom); matched = true; }
                        if ((product & Resource.Textiles) != 0) { AddUnique(categories, NativePoiCategory.StoreFashionStore); matched = true; }
                        if ((product & Resource.Vehicles) != 0) { AddUnique(categories, NativePoiCategory.StoreCarStore); matched = true; }
                        if (!matched) AddUnique(categories, isCommercial ? NativePoiCategory.StoreGeneric : NativePoiCategory.StoreOffice);
                    }

                    if (isIndustrial)
                    {
                        flags |= NativePoiObjectFlags.POIPrivate;
                        AddUnique(categories, em.HasComponent<StorageProperty>(entity)
                            ? NativePoiCategory.IndustrialWarehouse
                            : NativePoiCategory.IndustrialFactory);
                    }
                }
            }

            if ((cat & NativeBuildingCategory.Admin) != 0)
            {
                flags |= NativePoiObjectFlags.POIPublic;
                AddUnique(categories, NativePoiCategory.Admin);
            }
            if ((cat & NativeBuildingCategory.Communication) != 0)
            {
                flags |= NativePoiObjectFlags.POIUtility;
                AddUnique(categories, NativePoiCategory.Communication);
            }
            if ((cat & NativeBuildingCategory.Disaster) != 0)
            {
                flags |= NativePoiObjectFlags.POIPublic;
                AddUnique(categories, NativePoiCategory.Disaster);
            }
            if ((cat & NativeBuildingCategory.Education) != 0 && hasPrefab)
            {
                flags |= NativePoiObjectFlags.POIPublic;
                if (shared.TryGetComponent(prefab, out SchoolData school))
                {
                    switch (school.m_EducationLevel)
                    {
                        case 1: AddUnique(categories, NativePoiCategory.EducationElementary); break;
                        case 2: AddUnique(categories, NativePoiCategory.EducationHigh); break;
                        case 3: AddUnique(categories, NativePoiCategory.EducationCollege); break;
                        case 4: AddUnique(categories, NativePoiCategory.EducationUniversity); break;
                        default: AddUnique(categories, NativePoiCategory.EducationGeneric); break;
                    }
                }
                else
                {
                    AddUnique(categories, NativePoiCategory.EducationGeneric);
                }
            }
            if ((cat & NativeBuildingCategory.Fire) != 0)
            {
                flags |= NativePoiObjectFlags.POIPublic;
                AddUnique(categories, em.HasComponent<Game.Buildings.FirewatchTower>(entity)
                    ? NativePoiCategory.FireWatchTower
                    : NativePoiCategory.Fire);
            }
            if ((cat & NativeBuildingCategory.Health) != 0)
            {
                flags |= NativePoiObjectFlags.POIPublic;
                AddUnique(categories, NativePoiCategory.Health);
            }
            if ((cat & NativeBuildingCategory.Maintenance) != 0)
            {
                flags |= NativePoiObjectFlags.POIPublic;
                AddUnique(categories, NativePoiCategory.Maintenance);
            }
            if ((cat & NativeBuildingCategory.Mortuary) != 0 && hasPrefab)
            {
                flags |= NativePoiObjectFlags.POIPublic;
                if (shared.TryGetComponent(prefab, out DeathcareFacilityData deathcare))
                {
                    AddUnique(categories, deathcare.m_LongTermStorage
                        ? NativePoiCategory.MortuaryCemetery
                        : NativePoiCategory.MortuaryCrematorium);
                }
                else
                {
                    AddUnique(categories, NativePoiCategory.MortuaryGeneric);
                }
            }
            if ((cat & NativeBuildingCategory.Park) != 0)
            {
                flags |= NativePoiObjectFlags.POIPublic;
                AddUnique(categories, hasPrefab && attractions.Contains(prefab)
                    ? NativePoiCategory.Attraction
                    : NativePoiCategory.Park);
            }
            if ((cat & NativeBuildingCategory.Parking) != 0)
            {
                if (em.HasComponent<BicycleParkingFacility>(entity))
                {
                    flags |= NativePoiObjectFlags.POITransport;
                    AddUnique(categories, NativePoiCategory.BuildingBicycle);
                }
                else
                {
                    flags |= NativePoiObjectFlags.POIPublic;
                    AddUnique(categories, NativePoiCategory.Parking);
                }
            }
            if ((cat & NativeBuildingCategory.Police) != 0)
            {
                flags |= NativePoiObjectFlags.POIPublic;
                AddUnique(categories, em.HasComponent<Game.Buildings.Prison>(entity)
                    ? NativePoiCategory.Prison
                    : NativePoiCategory.Police);
            }
            if ((cat & NativeBuildingCategory.Post) != 0)
            {
                flags |= NativePoiObjectFlags.POIPublic;
                AddUnique(categories, NativePoiCategory.Post);
            }
            if ((cat & NativeBuildingCategory.Power) != 0)
            {
                flags |= NativePoiObjectFlags.POIUtility;
                var hasPowerSub = false;
                if (em.HasComponent<Game.Buildings.Battery>(entity))
                {
                    AddUnique(categories, NativePoiCategory.PowerBattery);
                    hasPowerSub = true;
                }
                if (em.HasComponent<ElectricityProducer>(entity) && hasPrefab)
                {
                    var waterPowered = em.HasComponent<WaterPoweredData>(prefab);
                    var windPowered = em.HasComponent<WindPoweredData>(prefab);
                    if (waterPowered) AddUnique(categories, NativePoiCategory.PowerDam);
                    if (windPowered) AddUnique(categories, NativePoiCategory.PowerTurbine);
                    if (!waterPowered && !windPowered) AddUnique(categories, NativePoiCategory.PowerPlant);
                    hasPowerSub = true;
                }
                if (em.HasComponent<Game.Buildings.Transformer>(entity))
                {
                    AddUnique(categories, NativePoiCategory.PowerSubstation);
                    hasPowerSub = true;
                }
                if (!hasPowerSub && hasPrefab)
                {
                    if (!shared.TryGetComponent(prefab, out ServiceData service) || service.m_Service == CityService.Electricity)
                        AddUnique(categories, NativePoiCategory.PowerGeneric);
                }
            }
            if ((cat & NativeBuildingCategory.Research) != 0)
            {
                flags |= NativePoiObjectFlags.POIPublic;
                AddUnique(categories, NativePoiCategory.Research);
            }
            if ((cat & NativeBuildingCategory.Sewage) != 0)
            {
                flags |= NativePoiObjectFlags.POIUtility;
                AddUnique(categories, NativePoiCategory.Sewage);
            }
            if ((cat & NativeBuildingCategory.Transportation) != 0)
            {
                var hasTransportSub = false;
                if (em.HasComponent<Game.Buildings.TransportDepot>(entity) && hasPrefab)
                {
                    if (shared.TryGetComponent(prefab, out TransportDepotData depot))
                    {
                        switch (depot.m_TransportType)
                        {
                            case TransportType.Bus: AddUnique(categories, NativePoiCategory.DepotBus); break;
                            case TransportType.Ferry: AddUnique(categories, NativePoiCategory.DepotFerry); break;
                            case TransportType.Rocket: AddUnique(categories, NativePoiCategory.SpaceCenter); break;
                            case TransportType.Subway: AddUnique(categories, NativePoiCategory.DepotSubway); break;
                            case TransportType.Taxi: AddUnique(categories, NativePoiCategory.DepotTaxi); break;
                            case TransportType.Train: AddUnique(categories, NativePoiCategory.DepotTrain); break;
                            case TransportType.Tram: AddUnique(categories, NativePoiCategory.DepotTram); break;
                            case TransportType.None: break;
                            default: AddUnique(categories, NativePoiCategory.DepotGeneric); break;
                        }
                    }
                    else
                    {
                        AddUnique(categories, NativePoiCategory.DepotGeneric);
                    }

                    flags |= NativePoiObjectFlags.POITransport;
                    hasTransportSub = true;
                }

                if (em.HasComponent<Game.Buildings.TransportStation>(entity) &&
                    shared.TryGetReadOnlyBuffer(entity, out DynamicBuffer<Game.Objects.SubObject> subObjects))
                {
                    for (var s = 0; s < subObjects.Length; s++)
                    {
                        if (shared.TryGetComponent(subObjects[s].m_SubObject, out PrefabRef subPrefab) &&
                            shared.TryGetComponent(subPrefab.m_Prefab, out TransportStopData subStopData))
                        {
                            flags |= NativePoiObjectFlags.POITransport;
                            hasTransportSub |= AddBuildingCategoriesFromStopData(subStopData, categories);
                        }
                    }
                }

                if (em.HasComponent<Game.Routes.TransportStop>(entity) &&
                    hasPrefab &&
                    shared.TryGetComponent(prefab, out TransportStopData selfStopData))
                {
                    flags |= NativePoiObjectFlags.POITransport;
                    hasTransportSub |= AddBuildingCategoriesFromStopData(selfStopData, categories);
                }

                if (!hasTransportSub && hasPrefab && !em.HasComponent<BicycleParkingFacility>(entity))
                {
                    flags |= NativePoiObjectFlags.POITransport;
                    if (!shared.TryGetComponent(prefab, out ServiceData service) || service.m_Service == CityService.Transportation)
                        AddUnique(categories, NativePoiCategory.TransportationGeneric);
                }
            }
            if ((cat & NativeBuildingCategory.Waste) != 0)
            {
                flags |= NativePoiObjectFlags.POIUtility;
                AddUnique(categories, NativePoiCategory.Waste);
            }
            if ((cat & NativeBuildingCategory.Water) != 0)
            {
                flags |= NativePoiObjectFlags.POIUtility;
                AddUnique(categories, NativePoiCategory.Water);
            }

            return flags;
        }

        private static bool AddBuildingCategoriesFromStopData(TransportStopData stopData, List<NativePoiCategory> categories)
        {
            var isCargo = stopData.m_CargoTransport;
            var isPassenger = stopData.m_PassengerTransport;
            switch (stopData.m_TransportType)
            {
                case TransportType.Airplane:
                    if (isCargo) AddUnique(categories, NativePoiCategory.BuildingCargoAirplane);
                    if (isPassenger) AddUnique(categories, NativePoiCategory.BuildingPassengerAirplane);
                    return true;
                case TransportType.Bicycle:
                    AddUnique(categories, NativePoiCategory.BuildingBicycle);
                    return true;
                case TransportType.Bus:
                    AddUnique(categories, NativePoiCategory.BuildingBus);
                    return true;
                case TransportType.Ferry:
                    AddUnique(categories, NativePoiCategory.BuildingFerry);
                    return true;
                case TransportType.Helicopter:
                    AddUnique(categories, NativePoiCategory.BuildingHelicopter);
                    return true;
                case TransportType.Rocket:
                    AddUnique(categories, NativePoiCategory.SpaceCenter);
                    return true;
                case TransportType.Ship:
                    if (isCargo) AddUnique(categories, NativePoiCategory.BuildingCargoShip);
                    if (isPassenger) AddUnique(categories, NativePoiCategory.BuildingPassengerShip);
                    return true;
                case TransportType.Subway:
                    AddUnique(categories, NativePoiCategory.BuildingSubway);
                    return true;
                case TransportType.Taxi:
                    AddUnique(categories, NativePoiCategory.BuildingTaxi);
                    return true;
                case TransportType.Train:
                    if (isCargo) AddUnique(categories, NativePoiCategory.BuildingCargoTrain);
                    if (isPassenger) AddUnique(categories, NativePoiCategory.BuildingPassengerTrain);
                    return true;
                case TransportType.Tram:
                    AddUnique(categories, NativePoiCategory.BuildingTram);
                    return true;
                default:
                    return false;
            }
        }

        private static void CollectHelipadPois(NativeSharedData shared, NativeProjection projection, List<PoiRecord> output)
        {
            using var query = shared.EntityManager.CreateEntityQuery(new EntityQueryDesc
            {
                All = new[]
                {
                    ComponentType.ReadOnly<Game.Objects.SpawnLocation>(),
                    ComponentType.ReadOnly<Game.Routes.TakeoffLocation>(),
                    ComponentType.ReadOnly<Game.Objects.Transform>()
                },
                None = new[]
                {
                    ComponentType.ReadOnly<Deleted>(),
                    ComponentType.ReadOnly<Temp>()
                }
            });

            using var entities = query.ToEntityArray(Allocator.Temp);
            using var transforms = query.ToComponentDataArray<Game.Objects.Transform>(Allocator.Temp);

            for (var i = 0; i < entities.Length; i++)
            {
                var helipad = entities[i];
                var owner = FindRootOwner(shared, helipad);
                var address = NativeAddress.Empty;
                if (shared.TryGetComponent(owner, out Building ownerBuilding) &&
                    shared.TryResolveAddress(owner, ownerBuilding.m_RoadEdge, ownerBuilding.m_CurvePosition, out var road, out var number))
                {
                    address = new NativeAddress(Entity.Null, road, number);
                }

                output.Add(new PoiRecord
                {
                    Entity = helipad,
                    Address = address,
                    WorldPosition = transforms[i].m_Position,
                    Wgs84Location = projection.WorldToWgs84(transforms[i].m_Position),
                    ObjectFlags = NativePoiObjectFlags.POITransport,
                    Categories = new List<NativePoiCategory>(1) { NativePoiCategory.Helipad }
                });
            }
        }

        private static void CollectTrafficLightPois(NativeSharedData shared, NativeProjection projection, List<PoiRecord> output)
        {
            using var query = shared.EntityManager.CreateEntityQuery(new EntityQueryDesc
            {
                All = new[]
                {
                    ComponentType.ReadOnly<ConnectedEdge>(),
                    ComponentType.ReadOnly<Game.Net.Node>(),
                    ComponentType.ReadOnly<TrafficLights>()
                },
                None = new[]
                {
                    ComponentType.ReadOnly<Deleted>(),
                    ComponentType.ReadOnly<Temp>()
                }
            });

            using var entities = query.ToEntityArray(Allocator.Temp);
            using var nodes = query.ToComponentDataArray<Game.Net.Node>(Allocator.Temp);
            using var lights = query.ToComponentDataArray<TrafficLights>(Allocator.Temp);

            for (var i = 0; i < entities.Length; i++)
            {
                var flags = lights[i].m_Flags;
                if ((flags & TrafficLightFlags.MoveableBridge) != 0)
                    continue;

                var nodeEntity = entities[i];
                var address = NativeAddress.Empty;

                if (shared.TryGetReadOnlyBuffer(nodeEntity, out DynamicBuffer<ConnectedEdge> connectedEdges) &&
                    connectedEdges.Length > 0)
                {
                    var edgeIndex = 0;
                    while (edgeIndex < connectedEdges.Length - 1 &&
                           !shared.EntityManager.HasComponent<Road>(connectedEdges[edgeIndex].m_Edge))
                    {
                        edgeIndex++;
                    }

                    var connectedEdge = connectedEdges[edgeIndex].m_Edge;
                    if (!shared.TryGetComponent(connectedEdge, out Edge edgeComponent))
                        continue;

                    var curvePosition = edgeComponent.m_Start == nodeEntity ? 0f : 1f;
                    if (shared.TryResolveAddress(nodeEntity, connectedEdge, curvePosition, out var road, out var number))
                        address = new NativeAddress(Entity.Null, road, number);
                }

                var category = (flags & TrafficLightFlags.LevelCrossing) != 0
                    ? NativePoiCategory.LevelCrossing
                    : NativePoiCategory.TrafficLight;

                output.Add(new PoiRecord
                {
                    Entity = nodeEntity,
                    Address = address,
                    WorldPosition = nodes[i].m_Position,
                    Wgs84Location = projection.WorldToWgs84(nodes[i].m_Position),
                    ObjectFlags = NativePoiObjectFlags.POITransport,
                    Categories = new List<NativePoiCategory>(1) { category }
                });
            }
        }

        private static void CollectTransportStopPois(NativeSharedData shared, NativeProjection projection, List<PoiRecord> output)
        {
            using var query = shared.EntityManager.CreateEntityQuery(new EntityQueryDesc
            {
                All = new[]
                {
                    ComponentType.ReadOnly<PrefabRef>(),
                    ComponentType.ReadOnly<Game.Routes.TransportStop>(),
                    ComponentType.ReadOnly<Game.Objects.Transform>()
                },
                None = new[]
                {
                    ComponentType.ReadOnly<Deleted>(),
                    ComponentType.ReadOnly<Game.Objects.OutsideConnection>(),
                    ComponentType.ReadOnly<Temp>()
                }
            });

            using var entities = query.ToEntityArray(Allocator.Temp);
            using var prefabs = query.ToComponentDataArray<PrefabRef>(Allocator.Temp);
            using var transforms = query.ToComponentDataArray<Game.Objects.Transform>(Allocator.Temp);

            for (var i = 0; i < entities.Length; i++)
            {
                var stop = entities[i];
                if (!shared.TryGetComponent(prefabs[i].m_Prefab, out TransportStopData stopData))
                    continue;

                var categories = new List<NativePoiCategory>(2);
                var cargo = stopData.m_CargoTransport;
                var passenger = stopData.m_PassengerTransport;
                switch (stopData.m_TransportType)
                {
                    case TransportType.Airplane:
                        if (cargo) AddUnique(categories, NativePoiCategory.StopCargoAirplane);
                        if (passenger) AddUnique(categories, NativePoiCategory.StopPassengerAirplane);
                        break;
                    case TransportType.Bicycle:
                        AddUnique(categories, NativePoiCategory.BicycleStand);
                        break;
                    case TransportType.Bus:
                        AddUnique(categories, NativePoiCategory.StopBus);
                        break;
                    case TransportType.Ferry:
                        AddUnique(categories, NativePoiCategory.StopFerry);
                        break;
                    case TransportType.Helicopter:
                        AddUnique(categories, NativePoiCategory.StopHelicopter);
                        break;
                    case TransportType.Post:
                        AddUnique(categories, NativePoiCategory.PostBox);
                        break;
                    case TransportType.Rocket:
                        AddUnique(categories, NativePoiCategory.SpaceCenter);
                        break;
                    case TransportType.Ship:
                        if (cargo) AddUnique(categories, NativePoiCategory.StopCargoShip);
                        if (passenger) AddUnique(categories, NativePoiCategory.StopPassengerShip);
                        break;
                    case TransportType.Subway:
                        AddUnique(categories, NativePoiCategory.StopSubway);
                        break;
                    case TransportType.Taxi:
                        AddUnique(categories, NativePoiCategory.StopTaxi);
                        break;
                    case TransportType.Train:
                        if (cargo) AddUnique(categories, NativePoiCategory.StopCargoTrain);
                        if (passenger) AddUnique(categories, NativePoiCategory.StopPassengerTrain);
                        break;
                    case TransportType.Tram:
                        AddUnique(categories, NativePoiCategory.StopTram);
                        break;
                    default:
                        AddUnique(categories, NativePoiCategory.TransportationGeneric);
                        break;
                }

                if (categories.Count == 0)
                    continue;

                var hasOwner = shared.EntityManager.HasComponent<Owner>(stop);
                var rootOwner = FindRootOwner(shared, stop);
                var address = NativeAddress.Empty;

                if (shared.TryGetComponent(rootOwner, out Building ownerBuilding))
                {
                    if (shared.TryResolveAddress(rootOwner, ownerBuilding.m_RoadEdge, ownerBuilding.m_CurvePosition, out var road, out var number))
                        address = new NativeAddress(Entity.Null, road, number);
                }
                else if (shared.TryGetComponent(rootOwner, out Attached attached))
                {
                    if (shared.TryResolveAddress(rootOwner, attached.m_Parent, attached.m_CurvePosition, out var road, out var number))
                        address = new NativeAddress(Entity.Null, road, number);
                }

                output.Add(new PoiRecord
                {
                    Entity = stop,
                    HasOwner = hasOwner,
                    Owner = hasOwner ? rootOwner : Entity.Null,
                    HasCustomName = shared.EntityManager.HasComponent<CustomName>(stop),
                    Address = address,
                    WorldPosition = transforms[i].m_Position,
                    Wgs84Location = projection.WorldToWgs84(transforms[i].m_Position),
                    ObjectFlags = NativePoiObjectFlags.POITransport,
                    Categories = categories
                });
            }
        }

        private static void CollectUtilityPylonPois(NativeSharedData shared, NativeProjection projection, List<PoiRecord> output)
        {
            var poles = new HashSet<Entity>();
            var pylons = new HashSet<Entity>();

            using (var prefabQuery = shared.EntityManager.CreateEntityQuery(new EntityQueryDesc
            {
                All = new[] { ComponentType.ReadOnly<UtilityObjectData>() },
                None = new[]
                {
                    ComponentType.ReadOnly<Deleted>(),
                    ComponentType.ReadOnly<Temp>()
                }
            }))
            {
                using var entities = prefabQuery.ToEntityArray(Allocator.Temp);
                using var datas = prefabQuery.ToComponentDataArray<UtilityObjectData>(Allocator.Temp);
                for (var i = 0; i < entities.Length; i++)
                {
                    var types = datas[i].m_UtilityTypes;
                    if ((types & UtilityTypes.LowVoltageLine) != 0) poles.Add(entities[i]);
                    if ((types & UtilityTypes.HighVoltageLine) != 0) pylons.Add(entities[i]);
                }
            }

            if (poles.Count == 0 && pylons.Count == 0)
                return;

            using var pylonQuery = shared.EntityManager.CreateEntityQuery(new EntityQueryDesc
            {
                All = new[]
                {
                    ComponentType.ReadOnly<Pillar>(),
                    ComponentType.ReadOnly<PrefabRef>(),
                    ComponentType.ReadOnly<Game.Objects.Transform>(),
                    ComponentType.ReadOnly<Game.Objects.UtilityObject>()
                },
                None = new[]
                {
                    ComponentType.ReadOnly<Deleted>(),
                    ComponentType.ReadOnly<Temp>()
                }
            });

            using var pylonEntities = pylonQuery.ToEntityArray(Allocator.Temp);
            using var prefabs = pylonQuery.ToComponentDataArray<PrefabRef>(Allocator.Temp);
            using var transforms = pylonQuery.ToComponentDataArray<Game.Objects.Transform>(Allocator.Temp);

            for (var i = 0; i < pylonEntities.Length; i++)
            {
                var prefab = prefabs[i].m_Prefab;
                var isPole = poles.Contains(prefab);
                var isPylon = pylons.Contains(prefab);
                if (!isPole && !isPylon)
                    continue;

                var categories = new List<NativePoiCategory>(2);
                if (isPole) categories.Add(NativePoiCategory.UtilityPole);
                if (isPylon) categories.Add(NativePoiCategory.UtilityPylon);

                output.Add(new PoiRecord
                {
                    Entity = pylonEntities[i],
                    WorldPosition = transforms[i].m_Position,
                    Wgs84Location = projection.WorldToWgs84(transforms[i].m_Position),
                    ObjectFlags = NativePoiObjectFlags.POIUtility,
                    Categories = categories
                });
            }
        }

        private static HashSet<Entity> CollectAttractionPrefabs(NativeSharedData shared)
        {
            var result = new HashSet<Entity>();
            using var query = shared.EntityManager.CreateEntityQuery(new EntityQueryDesc
            {
                All = new[]
                {
                    ComponentType.ReadOnly<ParkData>(),
                    ComponentType.ReadOnly<UIObjectData>()
                },
                None = new[]
                {
                    ComponentType.ReadOnly<Deleted>(),
                    ComponentType.ReadOnly<Temp>()
                }
            });

            using var entities = query.ToEntityArray(Allocator.Temp);
            using var uiObjects = query.ToComponentDataArray<UIObjectData>(Allocator.Temp);
            for (var i = 0; i < entities.Length; i++)
            {
                var groupName = shared.GetPrefabName(uiObjects[i].m_Group);
                if (string.Equals(groupName, "SignaturesLandmarks", StringComparison.Ordinal) ||
                    string.Equals(groupName, "TouristAttractions", StringComparison.Ordinal))
                {
                    result.Add(entities[i]);
                }
            }

            return result;
        }

        private static void AssignDistrictsToUnverifiedPois(NativeSharedData shared, List<PoiRecord> pois)
        {
            var districts = CollectDistricts(shared, out var worldMin, out var worldMax);
            if (districts.Count == 0)
                return;

            const int gridRes = 32;
            var spanX = Math.Max(1f, worldMax.x - worldMin.x);
            var spanZ = Math.Max(1f, worldMax.y - worldMin.y);
            var grid = new List<int>[gridRes * gridRes];

            for (var d = 0; d < districts.Count; d++)
            {
                var dist = districts[d];
                var gx0 = ClampGrid((int)Math.Floor((dist.Min.x - worldMin.x) / spanX * gridRes), gridRes);
                var gx1 = ClampGrid((int)Math.Floor((dist.Max.x - worldMin.x) / spanX * gridRes), gridRes);
                var gz0 = ClampGrid((int)Math.Floor((dist.Min.y - worldMin.y) / spanZ * gridRes), gridRes);
                var gz1 = ClampGrid((int)Math.Floor((dist.Max.y - worldMin.y) / spanZ * gridRes), gridRes);

                for (var gz = gz0; gz <= gz1; gz++)
                {
                    var row = gz * gridRes;
                    for (var gx = gx0; gx <= gx1; gx++)
                    {
                        var cell = grid[row + gx];
                        if (cell == null)
                        {
                            cell = new List<int>(4);
                            grid[row + gx] = cell;
                        }
                        cell.Add(d);
                    }
                }
            }

            for (var i = 0; i < pois.Count; i++)
            {
                var poi = pois[i];
                if (poi.IsDistrictVerified) continue;

                var pos = poi.WorldPosition.xz;
                if (pos.x < worldMin.x || pos.x > worldMax.x || pos.y < worldMin.y || pos.y > worldMax.y)
                    continue;

                var gx = ClampGrid((int)Math.Floor((pos.x - worldMin.x) / spanX * gridRes), gridRes);
                var gz = ClampGrid((int)Math.Floor((pos.y - worldMin.y) / spanZ * gridRes), gridRes);
                var candidates = grid[gz * gridRes + gx];
                if (candidates == null) continue;

                for (var c = 0; c < candidates.Count; c++)
                {
                    var dist = districts[candidates[c]];
                    if (pos.x < dist.Min.x || pos.x > dist.Max.x || pos.y < dist.Min.y || pos.y > dist.Max.y)
                        continue;

                    if (ContainsPoint(dist.Triangles, pos))
                    {
                        poi.Address = new NativeAddress(dist.Entity, poi.Address.Street, poi.Address.Number);
                        break;
                    }
                }
            }
        }

        private static List<DistrictEntry> CollectDistricts(NativeSharedData shared, out float2 worldMin, out float2 worldMax)
        {
            var result = new List<DistrictEntry>();
            worldMin = new float2(float.MaxValue, float.MaxValue);
            worldMax = new float2(float.MinValue, float.MinValue);

            using var query = shared.EntityManager.CreateEntityQuery(new EntityQueryDesc
            {
                All = new[]
                {
                    ComponentType.ReadOnly<Area>(),
                    ComponentType.ReadOnly<District>(),
                    ComponentType.ReadOnly<Game.Areas.Node>(),
                    ComponentType.ReadOnly<Triangle>()
                },
                None = new[]
                {
                    ComponentType.ReadOnly<Deleted>(),
                    ComponentType.ReadOnly<Temp>()
                }
            });

            using var entities = query.ToEntityArray(Allocator.Temp);
            for (var i = 0; i < entities.Length; i++)
            {
                var entity = entities[i];
                if (!shared.TryGetReadOnlyBuffer(entity, out DynamicBuffer<Game.Areas.Node> nodes) ||
                    !shared.TryGetReadOnlyBuffer(entity, out DynamicBuffer<Triangle> triangles) ||
                    triangles.Length == 0)
                {
                    continue;
                }

                var min = new float2(float.MaxValue, float.MaxValue);
                var max = new float2(float.MinValue, float.MinValue);
                var tris = new Triangle2[triangles.Length];
                for (var t = 0; t < triangles.Length; t++)
                {
                    var tri = AreaUtils.GetTriangle2(nodes, triangles[t]);
                    tris[t] = tri;
                    min = math.min(min, math.min(tri.a, math.min(tri.b, tri.c)));
                    max = math.max(max, math.max(tri.a, math.max(tri.b, tri.c)));
                }

                worldMin = math.min(worldMin, min);
                worldMax = math.max(worldMax, max);
                result.Add(new DistrictEntry(entity, min, max, tris));
            }

            return result;
        }

        private static string ResolvePoiName(NativeSharedData shared, PoiRecord poi)
        {
            if (poi.HasBrand)
                return poi.BrandName;

            var idx = poi.Entity.Index.ToString(CultureInfo.InvariantCulture);
            if (poi.Categories.Contains(NativePoiCategory.Helipad))
                return "Helipad " + idx;
            if (poi.Categories.Contains(NativePoiCategory.LevelCrossing))
                return "Level Crossing " + idx;
            if (poi.Categories.Contains(NativePoiCategory.TrafficLight))
                return "Traffic Light " + idx;
            if (poi.Categories.Contains(NativePoiCategory.UtilityPylon))
                return "Utility Pylon " + idx;
            if (poi.Categories.Contains(NativePoiCategory.UtilityPole))
                return "Utility Pole " + idx;

            if (HasTransportStopCategory(poi.Categories) && !poi.HasCustomName)
            {
                if (poi.HasOwner)
                    return shared.GetLabelName(poi.Owner);

                var streetName = shared.GetLabelName(poi.Address.Street);
                var format = NativeSharedData.TryTranslate("Assets.ADDRESS_NAME_FORMAT", out var translated)
                    ? translated
                    : shared.GetLabelName(poi.Entity);
                return format
                    .Replace("{ROAD}", streetName)
                    .Replace("{NUMBER}", poi.Address.Number.ToString(CultureInfo.InvariantCulture));
            }

            return shared.GetLabelName(poi.Entity);
        }

        private static bool HasTransportStopCategory(List<NativePoiCategory> categories)
        {
            for (var i = 0; i < categories.Count; i++)
            {
                switch (categories[i])
                {
                    case NativePoiCategory.BicycleStand:
                    case NativePoiCategory.StopBus:
                    case NativePoiCategory.StopCargoAirplane:
                    case NativePoiCategory.StopCargoShip:
                    case NativePoiCategory.StopCargoTrain:
                    case NativePoiCategory.StopFerry:
                    case NativePoiCategory.StopHelicopter:
                    case NativePoiCategory.StopPassengerAirplane:
                    case NativePoiCategory.StopPassengerShip:
                    case NativePoiCategory.StopPassengerTrain:
                    case NativePoiCategory.StopSubway:
                    case NativePoiCategory.StopTaxi:
                    case NativePoiCategory.StopTram:
                        return true;
                }
            }
            return false;
        }

        private static Entity FindRootOwner(NativeSharedData shared, Entity entity)
        {
            var current = entity;
            for (var depth = 0; depth < 16; depth++)
            {
                if (!shared.TryGetComponent(current, out Owner owner) || owner.m_Owner == Entity.Null || owner.m_Owner == current)
                    break;
                current = owner.m_Owner;
            }
            return current;
        }

        private static void AddUnique(List<NativePoiCategory> list, NativePoiCategory value)
        {
            if (value == NativePoiCategory.None) return;
            for (var i = 0; i < list.Count; i++)
                if (list[i] == value) return;
            list.Add(value);
        }

        private static string FormatCategories(List<NativePoiCategory> categories)
        {
            if (categories.Count == 0) return "None";
            if (categories.Count == 1) return categories[0].ToString("G");

            var sb = new StringBuilder();
            for (var i = 0; i < categories.Count; i++)
            {
                if (i > 0) sb.Append(", ");
                sb.Append(categories[i].ToString("G"));
            }
            return sb.ToString();
        }

        private static bool ContainsPoint(Triangle2[] triangles, float2 point)
        {
            for (var i = 0; i < triangles.Length; i++)
            {
                if (MathUtils.Intersect(triangles[i], point))
                    return true;
            }
            return false;
        }

        private static int ClampGrid(int index, int resolution)
        {
            if (index < 0) return 0;
            if (index >= resolution) return resolution - 1;
            return index;
        }
    }
}
