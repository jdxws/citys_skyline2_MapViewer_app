using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;
using Colossal.Mathematics;
using Game.Buildings;
using Game.City;
using Game.Common;
using Game.Net;
using Game.Objects;
using Game.Prefabs;
using Game.Routes;
using Game.Simulation;
using Game.Tools;
using Newtonsoft.Json;
using Unity.Collections;
using Unity.Entities;
using Unity.Mathematics;

namespace SkylensAtlas.Export.Native
{
    [Flags]
    internal enum NativeNetworkDirection
    {
        None = 0,
        Forward = 1,
        Backward = 2,
        Both = Forward | Backward
    }

    internal enum NativeNetworkForm
    {
        Normal,
        Elevated,
        Tunnel
    }

    [Flags]
    internal enum NativeNetworkCategory
    {
        None = 0,
        Small = 1 << 0,
        Medium = 1 << 1,
        Large = 1 << 2,
        Highway = 1 << 3,
        Bicycle = 1 << 4,
        Bus = 1 << 5,
        Tram = 1 << 6,
        Subway = 1 << 7,
        Train = 1 << 8,
        Pathway = 1 << 9,
        Taxiway = 1 << 10,
        Runway = 1 << 11,
        Waterway = 1 << 12,
        LowCable = 1 << 13,
        HighCable = 1 << 14,
        WaterPipe = 1 << 15,
        SewagePipe = 1 << 16,
        StormPipe = 1 << 17,
        Fence = 1 << 18,
        RoadBuilder = 1 << 19
    }

    [Flags]
    internal enum NativeNetworkObject
    {
        None = 0,
        Cable = 1 << 0,
        Fence = 1 << 1,
        Pathway = 1 << 2,
        Pipe = 1 << 3,
        Road = 1 << 4,
        Runway = 1 << 5,
        Taxiway = 1 << 6,
        Track = 1 << 7,
        Waterway = 1 << 8
    }

    /// <summary>
    /// Exports Network_Centerline.json and Network_Boundary.json directly from ECS without Carto.
    /// Produces RFC 7946 LineString/Polygon geometries including roundabouts, intersection flares,
    /// terminus caps, traffic volume, lane counts, and road hierarchy classification.
    /// </summary>
    internal static class NativeNetworkExporter
    {
        private const float NodeInterpolationGap = 0.5f;
        private const float NodeInterpolationThreshold = 1f;
        private const float RoundaboutInterpolationGap = 0.2f;
        private const float RoundaboutInterpolationThreshold = 0.5f;
        private const float SegmentInterpolationGap = 1f;
        private const float SegmentInterpolationThreshold = 1f;
        private const int MaxCurveSections = 4096;
        private const double RootEpsilon = 1e-10;

        private const NativeNetworkCategory CarMask =
            NativeNetworkCategory.Small | NativeNetworkCategory.Medium | NativeNetworkCategory.Large;

        private const NativeNetworkCategory UtilityCategoryMask =
            NativeNetworkCategory.LowCable |
            NativeNetworkCategory.HighCable |
            NativeNetworkCategory.WaterPipe |
            NativeNetworkCategory.SewagePipe |
            NativeNetworkCategory.StormPipe |
            NativeNetworkCategory.Fence;

        private const NativeNetworkCategory PathwayCategoryMask =
            NativeNetworkCategory.Bicycle | NativeNetworkCategory.Pathway;

        private const NativeNetworkCategory RoadCategoryMask =
            CarMask | NativeNetworkCategory.Highway;

        private const NativeNetworkCategory TaxiwayCategoryMask =
            NativeNetworkCategory.Runway | NativeNetworkCategory.Taxiway;

        private const NativeNetworkCategory TrackCategoryMask =
            NativeNetworkCategory.Train | NativeNetworkCategory.Subway | NativeNetworkCategory.Tram;

        private static readonly Regex AssetTitleRegex = new Regex(@"Assets\.NAME\[(.*?)\]", RegexOptions.Compiled);

        private readonly struct LaneInfo
        {
            internal LaneInfo(NativeNetworkCategory category, NativeNetworkDirection direction)
            {
                Category = category;
                Direction = direction;
            }

            internal NativeNetworkCategory Category { get; }
            internal NativeNetworkDirection Direction { get; }
            internal bool IsUtilityLane => (Category & UtilityCategoryMask) != 0;
        }

        private readonly struct RoundaboutInfo
        {
            internal RoundaboutInfo(
                Entity node,
                Entity attached,
                float innerRingRadius,
                float outerRingRadius,
                float3 position,
                float width)
            {
                Node = node;
                Attached = attached;
                InnerRingRadius = innerRingRadius;
                OuterRingRadius = outerRingRadius;
                Position = position;
                Width = width;
            }

            internal Entity Node { get; }
            internal Entity Attached { get; }
            internal float InnerRingRadius { get; }
            internal float OuterRingRadius { get; }
            internal float3 Position { get; }
            internal float Width { get; }
        }

        private sealed class NetworkStat
        {
            internal Entity Entity;
            internal Entity Aggregation;
            internal Entity Prefab;
            internal Entity Start;
            internal Entity End;
            internal Entity UiGroup;
            internal bool IsRoundabout;
            internal bool StartIsRoundabout;
            internal bool EndIsRoundabout;
            internal NativeNetworkCategory Category;
            internal NativeNetworkCategory ResolvedCategory;
            internal NativeNetworkDirection Direction;
            internal NativeNetworkForm Form;
            internal float Elevation;
            internal int Lane;
            internal float Length;
            internal float Limit;
            internal float Volume;
            internal float Width;
            internal string Name = string.Empty;
            internal string Asset = string.Empty;
            internal string CategoryText = string.Empty;
            internal string DirectionText = string.Empty;
            internal string FormText = string.Empty;
            internal string ObjectText = string.Empty;

            internal NativeNetworkObject ObjectType => ComputeObjectType(Category);

            internal bool HasNode(Entity node)
            {
                return Start.Equals(node) || End.Equals(node);
            }
        }

        private static readonly Action<JsonTextWriter, NetworkStat> WriteNetworkProperties = (w, s) =>
        {
            GeoJsonStreamWriter.WriteProp(w, "Name", s.Name);
            GeoJsonStreamWriter.WriteProp(w, "Asset", s.Asset);
            GeoJsonStreamWriter.WriteProp(w, "Category", s.CategoryText);
            GeoJsonStreamWriter.WriteProp(w, "Direction", s.DirectionText);
            GeoJsonStreamWriter.WriteProp(w, "Elevation", s.Elevation, 6);
            GeoJsonStreamWriter.WriteProp(w, "Form", s.FormText);
            GeoJsonStreamWriter.WriteProp(w, "Lane", s.Lane);
            GeoJsonStreamWriter.WriteProp(w, "Length", s.Length, 6);
            GeoJsonStreamWriter.WriteProp(w, "Limit", s.Limit, 2);
            GeoJsonStreamWriter.WriteProp(w, "Object", s.ObjectText);
            GeoJsonStreamWriter.WriteProp(w, "Volume", s.Volume, 2);
            GeoJsonStreamWriter.WriteProp(w, "Width", s.Width, 4);
        };

        internal static void Export(
            NativeSharedData shared,
            RoadTrafficExport traffic,
            string centerlinePath,
            string boundaryPath,
            out int centerlineCount,
            out int boundaryCount)
        {
            if (shared == null) throw new ArgumentNullException(nameof(shared));

            var lanesByPrefab = CollectLanes(shared);
            var rbNetworks = CollectRoadBuilderNetworks(shared);
            var uiGroups = CollectRoadCategoryUiGroups(shared);

            var stats = new List<NetworkStat>(4096);
            var statIndexByEntity = new Dictionary<Entity, int>(4096);
            var roundaboutsByNode = CollectRoundabouts(shared, stats, statIndexByEntity);
            CollectNetworkEdges(shared, lanesByPrefab, roundaboutsByNode, rbNetworks, stats, statIndexByEntity);
            ResolveLabelsAndCategories(shared, stats, uiGroups);

            var projection = NativeProjection.Default;
            centerlineCount = WriteCenterlines(shared, stats, roundaboutsByNode, projection, centerlinePath, traffic);
            boundaryCount = WriteBoundaries(shared, stats, statIndexByEntity, roundaboutsByNode, projection, boundaryPath);
        }

        private static NativeNetworkObject ComputeObjectType(NativeNetworkCategory category)
        {
            var result = NativeNetworkObject.None;
            if ((category & (NativeNetworkCategory.LowCable | NativeNetworkCategory.HighCable)) != 0)
                result |= NativeNetworkObject.Cable;
            if ((category & NativeNetworkCategory.Fence) != 0)
                result |= NativeNetworkObject.Fence;
            if ((category & PathwayCategoryMask) != 0)
                result |= NativeNetworkObject.Pathway;
            if ((category & (NativeNetworkCategory.SewagePipe | NativeNetworkCategory.StormPipe | NativeNetworkCategory.WaterPipe)) != 0)
                result |= NativeNetworkObject.Pipe;
            if ((category & RoadCategoryMask) != 0)
                result |= NativeNetworkObject.Road;
            if ((category & NativeNetworkCategory.Runway) != 0)
                result |= NativeNetworkObject.Runway;
            if ((category & NativeNetworkCategory.Taxiway) != 0)
                result |= NativeNetworkObject.Taxiway;
            if ((category & TrackCategoryMask) != 0)
                result |= NativeNetworkObject.Track;
            if ((category & NativeNetworkCategory.Waterway) != 0)
                result |= NativeNetworkObject.Waterway;
            return result;
        }

        private static Dictionary<Entity, LaneInfo> CollectLanes(NativeSharedData shared)
        {
            var em = shared.EntityManager;
            var result = new Dictionary<Entity, LaneInfo>(256);

            using var query = em.CreateEntityQuery(new EntityQueryDesc
            {
                All = new[] { ComponentType.ReadOnly<NetLaneData>() },
                None = new[] { ComponentType.ReadOnly<SecondaryLaneData>() }
            });

            using var entities = query.ToEntityArray(Allocator.Temp);
            using var laneDatas = query.ToComponentDataArray<NetLaneData>(Allocator.Temp);

            for (var i = 0; i < entities.Length; i++)
            {
                var lane = entities[i];
                var category = NativeNetworkCategory.None;
                var direction = NativeNetworkDirection.None;

                if (!em.HasComponent<ParkingLaneData>(lane))
                {
                    var flags = laneDatas[i].m_Flags;
                    if ((flags & LaneFlags.OnWater) != 0)
                        category |= NativeNetworkCategory.Waterway;
                    if ((flags & LaneFlags.PublicOnly) != 0)
                        category |= NativeNetworkCategory.Bus;

                    if (shared.TryGetComponent(lane, out CarLaneData carLaneData))
                    {
                        var roadTypes = carLaneData.m_RoadTypes;
                        if (roadTypes == RoadTypes.Bicycle)
                            category |= NativeNetworkCategory.Bicycle;
                        if ((roadTypes & RoadTypes.Car) != 0)
                            category |= CarMask;
                        if ((roadTypes & RoadTypes.Watercraft) != 0)
                            category |= NativeNetworkCategory.Waterway;
                    }

                    if (shared.TryGetComponent(lane, out TrackLaneData trackLaneData))
                    {
                        var trackTypes = trackLaneData.m_TrackTypes;
                        if ((trackTypes & TrackTypes.Train) != 0) category |= NativeNetworkCategory.Train;
                        if ((trackTypes & TrackTypes.Tram) != 0) category |= NativeNetworkCategory.Tram;
                        if ((trackTypes & TrackTypes.Subway) != 0) category |= NativeNetworkCategory.Subway;
                    }

                    if (shared.TryGetComponent(lane, out UtilityLaneData utilityLaneData))
                    {
                        var utilityTypes = utilityLaneData.m_UtilityTypes;
                        if (utilityTypes != UtilityTypes.None && (utilityTypes & UtilityTypes.Catenary) == 0)
                        {
                            if ((utilityTypes & UtilityTypes.Fence) != 0) category |= NativeNetworkCategory.Fence;
                            if ((utilityTypes & UtilityTypes.HighVoltageLine) != 0) category |= NativeNetworkCategory.HighCable;
                            if ((utilityTypes & UtilityTypes.LowVoltageLine) != 0) category |= NativeNetworkCategory.LowCable;
                            if ((utilityTypes & UtilityTypes.SewagePipe) != 0) category |= NativeNetworkCategory.SewagePipe;
                            if ((utilityTypes & UtilityTypes.StormwaterPipe) != 0) category |= NativeNetworkCategory.StormPipe;
                            if ((utilityTypes & UtilityTypes.WaterPipe) != 0) category |= NativeNetworkCategory.WaterPipe;
                        }
                    }

                    direction = (flags & LaneFlags.Twoway) != 0
                        ? NativeNetworkDirection.Both
                        : NativeNetworkDirection.Forward;
                }

                result[lane] = new LaneInfo(category, direction);
            }

            return result;
        }

        private static HashSet<Entity> CollectRoadBuilderNetworks(NativeSharedData shared)
        {
            var result = new HashSet<Entity>();
            try
            {
                var rbAssembly = AppDomain.CurrentDomain.GetAssemblies()
                    .FirstOrDefault(a => string.Equals(a.GetName().Name, "RoadBuilder", StringComparison.Ordinal));
                var rbType = rbAssembly?.GetType("RoadBuilder.Domain.Components.RoadBuilderNetwork", throwOnError: false);
                if (rbType == null)
                    return result;

                var typeIndex = TypeManager.GetTypeIndex(rbType);
                if (typeIndex == TypeIndex.Null)
                    return result;

                using var query = shared.EntityManager.CreateEntityQuery(new EntityQueryDesc
                {
                    All = new[]
                    {
                        ComponentType.ReadOnly<Composition>(),
                        ComponentType.ReadOnly<Curve>(),
                        ComponentType.ReadOnly<Edge>(),
                        ComponentType.ReadOnly<EdgeGeometry>(),
                        ComponentType.ReadOnly<Game.Net.SubLane>(),
                        ComponentType.ReadOnly(typeIndex)
                    },
                    None = new[]
                    {
                        ComponentType.ReadOnly<Deleted>(),
                        ComponentType.ReadOnly<Temp>()
                    }
                });

                using var entities = query.ToEntityArray(Allocator.Temp);
                for (var i = 0; i < entities.Length; i++)
                    result.Add(entities[i]);
            }
            catch
            {
                // Road Builder is optional; ignore if absent or its component layout changed.
            }

            return result;
        }

        private static Dictionary<Entity, NativeNetworkCategory> CollectRoadCategoryUiGroups(NativeSharedData shared)
        {
            var result = new Dictionary<Entity, NativeNetworkCategory>();
            using var query = shared.EntityManager.CreateEntityQuery(new EntityQueryDesc
            {
                All = new[]
                {
                    ComponentType.ReadOnly<UIAssetCategoryData>(),
                    ComponentType.ReadOnly<UIObjectData>()
                },
                None = new[]
                {
                    ComponentType.ReadOnly<Deleted>(),
                    ComponentType.ReadOnly<Temp>()
                }
            });

            using var groups = query.ToEntityArray(Allocator.Temp);
            for (var i = 0; i < groups.Length; i++)
            {
                var group = groups[i];
                switch (shared.GetPrefabName(group))
                {
                    case "RoadsSmallRoads":
                        result[group] = NativeNetworkCategory.Small;
                        break;
                    case "RoadsMediumRoads":
                        result[group] = NativeNetworkCategory.Medium;
                        break;
                    case "RoadsLargeRoads":
                        result[group] = NativeNetworkCategory.Large;
                        break;
                }
            }

            return result;
        }

        private static Dictionary<Entity, RoundaboutInfo> CollectRoundabouts(
            NativeSharedData shared,
            List<NetworkStat> stats,
            Dictionary<Entity, int> statIndexByEntity)
        {
            var em = shared.EntityManager;
            var leftHandTraffic = shared.World.GetExistingSystemManaged<CityConfigurationSystem>()?.leftHandTraffic ?? false;

            // 1. Map attached net objects to their parent node.
            var attachmentByParent = new Dictionary<Entity, Entity>();
            using (var attachmentQuery = em.CreateEntityQuery(new EntityQueryDesc
            {
                All = new[]
                {
                    ComponentType.ReadOnly<Attached>(),
                    ComponentType.ReadOnly<Game.Objects.NetObject>()
                },
                None = new[]
                {
                    ComponentType.ReadOnly<Building>(),
                    ComponentType.ReadOnly<Game.Objects.SpawnLocation>(),
                    ComponentType.ReadOnly<Game.Routes.TransportStop>(),
                    ComponentType.ReadOnly<Deleted>(),
                    ComponentType.ReadOnly<Temp>()
                }
            }))
            {
                using var entities = attachmentQuery.ToEntityArray(Allocator.Temp);
                using var attacheds = attachmentQuery.ToComponentDataArray<Attached>(Allocator.Temp);
                for (var i = 0; i < entities.Length; i++)
                {
                    var parent = attacheds[i].m_Parent;
                    if (parent != Entity.Null && !attachmentByParent.ContainsKey(parent))
                        attachmentByParent[parent] = entities[i];
                }
            }

            // 2. Collect roundabout attachment prefab radii.
            var attachmentRadiusByPrefab = new Dictionary<Entity, float>();
            using (var prefabQuery = em.CreateEntityQuery(new EntityQueryDesc
            {
                All = new[]
                {
                    ComponentType.ReadOnly<ObjectGeometryData>(),
                    ComponentType.ReadOnly<NetObjectData>()
                },
                None = new[]
                {
                    ComponentType.ReadOnly<Deleted>(),
                    ComponentType.ReadOnly<Temp>()
                }
            }))
            {
                using var prefabs = prefabQuery.ToEntityArray(Allocator.Temp);
                using var netObjects = prefabQuery.ToComponentDataArray<NetObjectData>(Allocator.Temp);
                using var objectGeoms = prefabQuery.ToComponentDataArray<ObjectGeometryData>(Allocator.Temp);

                for (var i = 0; i < prefabs.Length; i++)
                {
                    if ((netObjects[i].m_CompositionFlags.m_General & CompositionFlags.General.Roundabout) == 0)
                        continue;

                    var geom = objectGeoms[i];
                    var flags = geom.m_Flags;
                    var isCircular = (flags & Game.Objects.GeometryFlags.Circular) != 0;
                    var isCircularLeg = (flags & Game.Objects.GeometryFlags.CircularLeg) != 0;
                    var radius = 0f;

                    if (isCircular)
                        radius = math.cmax(geom.m_Size.xz) * 0.5f;
                    if (isCircularLeg)
                    {
                        var legRadius = math.cmax(geom.m_LegSize.xz) * 0.5f;
                        radius = isCircular ? math.min(radius, legRadius) : legRadius;
                    }

                    if (radius > 0f)
                        attachmentRadiusByPrefab[prefabs[i]] = radius;
                }
            }

            // 3. Collect roundabout nodes and stats.
            var roundabouts = new Dictionary<Entity, RoundaboutInfo>();
            using (var roundaboutQuery = em.CreateEntityQuery(new EntityQueryDesc
            {
                All = new[]
                {
                    ComponentType.ReadOnly<ConnectedEdge>(),
                    ComponentType.ReadOnly<Game.Net.Node>(),
                    ComponentType.ReadOnly<Game.Net.Roundabout>(),
                    ComponentType.ReadOnly<Game.Objects.SubObject>()
                },
                None = new[]
                {
                    ComponentType.ReadOnly<Deleted>(),
                    ComponentType.ReadOnly<Temp>()
                }
            }))
            {
                using var entities = roundaboutQuery.ToEntityArray(Allocator.Temp);
                using var nodes = roundaboutQuery.ToComponentDataArray<Game.Net.Node>(Allocator.Temp);
                using var roundaboutComps = roundaboutQuery.ToComponentDataArray<Game.Net.Roundabout>(Allocator.Temp);

                for (var i = 0; i < entities.Length; i++)
                {
                    var entity = entities[i];
                    var node = nodes[i];
                    var outerRingRadius = roundaboutComps[i].m_Radius;

                    var allTrackConnection = true;
                    var allTunnelConnection = true;
                    var highwayConnection = false;
                    var edgeAggregation = Entity.Null;
                    var edgePrefab = Entity.Null;
                    var maxLaneCount = -1;
                    var roadLimit = 0f;
                    var trackLimit = 0f;
                    var width = 0f;
                    var form = NativeNetworkForm.Normal;

                    attachmentByParent.TryGetValue(entity, out var attached);
                    var createdByPillar = attached != Entity.Null && em.HasComponent<Pillar>(attached);

                    if (shared.TryGetReadOnlyBuffer(entity, out DynamicBuffer<ConnectedEdge> connectedEdges))
                    {
                        for (var c = 0; c < connectedEdges.Length; c++)
                        {
                            var connectedNetwork = connectedEdges[c].m_Edge;
                            if (!em.Exists(connectedNetwork))
                                continue;

                            if (!em.HasComponent<Road>(connectedNetwork) &&
                                !em.HasComponent<TramTrack>(connectedNetwork) &&
                                !em.HasComponent<SubwayTrack>(connectedNetwork) &&
                                !em.HasComponent<TrainTrack>(connectedNetwork))
                            {
                                continue;
                            }

                            if (!shared.TryGetComponent(connectedNetwork, out Composition connectedComposition) ||
                                !shared.TryGetComponent(connectedComposition.m_Edge, out NetCompositionData connectedCompData))
                            {
                                continue;
                            }

                            var composition = connectedComposition.m_Edge;
                            width = math.max(width, connectedCompData.m_Width * 0.5f);

                            var connectedForm = GetForm(connectedCompData);
                            if (allTunnelConnection && connectedForm != NativeNetworkForm.Tunnel)
                            {
                                allTunnelConnection = false;
                                form = connectedForm;
                            }
                            if (form != NativeNetworkForm.Elevated && connectedForm == NativeNetworkForm.Elevated)
                            {
                                form = connectedForm;
                            }

                            if (shared.TryGetComponent(composition, out RoadComposition roadComp))
                            {
                                allTrackConnection = false;
                                highwayConnection |= (roadComp.m_Flags & Game.Prefabs.RoadFlags.UseHighwayRules) != 0;
                                roadLimit = math.max(roadLimit, RoundSpeedLimit(roadComp.m_SpeedLimit));
                            }

                            if (shared.TryGetComponent(composition, out TrackComposition trackComp))
                            {
                                trackLimit = math.max(trackLimit, RoundSpeedLimit(trackComp.m_SpeedLimit));
                            }

                            if (shared.TryGetComponent(connectedNetwork, out Edge edge) &&
                                shared.TryGetReadOnlyBuffer(composition, out DynamicBuffer<NetCompositionLane> lanes))
                            {
                                var roundaboutIsStartNode = edge.m_Start.Equals(entity);
                                var laneCount = 0;
                                for (var l = 0; l < lanes.Length; l++)
                                {
                                    var lane = lanes[l];
                                    if ((lane.m_Flags & LaneFlags.Road) != 0 && (lane.m_Flags & LaneFlags.Master) == 0)
                                    {
                                        if (roundaboutIsStartNode ^ ((lane.m_Flags & LaneFlags.Invert) == 0))
                                            laneCount++;
                                    }
                                }

                                if (laneCount > maxLaneCount)
                                {
                                    maxLaneCount = laneCount;
                                    edgeAggregation = shared.TryGetComponent(connectedNetwork, out Aggregated agg)
                                        ? agg.m_Aggregate
                                        : connectedNetwork;
                                    edgePrefab = shared.TryGetComponent(connectedNetwork, out PrefabRef netPrefab)
                                        ? netPrefab.m_Prefab
                                        : Entity.Null;
                                }
                            }
                        }
                    }

                    float innerRingRadius;
                    if (attached != Entity.Null &&
                        shared.TryGetComponent(attached, out PrefabRef attPrefab) &&
                        attachmentRadiusByPrefab.TryGetValue(attPrefab.m_Prefab, out var attRadius))
                    {
                        innerRingRadius = attRadius;
                    }
                    else
                    {
                        innerRingRadius = outerRingRadius - width;
                    }

                    var info = new RoundaboutInfo(entity, attached, innerRingRadius, outerRingRadius, node.m_Position, width);
                    roundabouts[entity] = info;

                    var roundaboutPrefab = createdByPillar
                        ? edgePrefab
                        : (attached != Entity.Null && shared.TryGetComponent(attached, out PrefabRef attachedPrefab)
                            ? attachedPrefab.m_Prefab
                            : Entity.Null);

                    var uiGroup = edgePrefab != Entity.Null && shared.TryGetComponent(edgePrefab, out UIObjectData uiObj)
                        ? uiObj.m_Group
                        : Entity.Null;

                    var meanRadius = (outerRingRadius + innerRingRadius) * 0.5f;
                    var stat = new NetworkStat
                    {
                        Entity = entity,
                        Aggregation = createdByPillar ? edgeAggregation : attached,
                        Category = highwayConnection ? NativeNetworkCategory.Highway : CarMask,
                        Direction = leftHandTraffic ? NativeNetworkDirection.Backward : NativeNetworkDirection.Forward,
                        Elevation = node.m_Position.y,
                        Form = allTunnelConnection ? NativeNetworkForm.Tunnel : form,
                        IsRoundabout = true,
                        Lane = maxLaneCount < 0 ? 0 : maxLaneCount,
                        Length = meanRadius > 0f ? 2f * math.PI * meanRadius : 0f,
                        Limit = allTrackConnection ? trackLimit : roadLimit,
                        Prefab = roundaboutPrefab,
                        UiGroup = uiGroup,
                        Volume = shared.TryGetComponent(entity, out Road road) ? math.max(0f, GetVolume(road)) : 0f,
                        Width = width
                    };

                    if (stat.ObjectType != NativeNetworkObject.None)
                    {
                        statIndexByEntity[entity] = stats.Count;
                        stats.Add(stat);
                    }
                }
            }

            return roundabouts;
        }

        private static void CollectNetworkEdges(
            NativeSharedData shared,
            Dictionary<Entity, LaneInfo> lanesByPrefab,
            Dictionary<Entity, RoundaboutInfo> roundaboutsByNode,
            HashSet<Entity> rbNetworks,
            List<NetworkStat> stats,
            Dictionary<Entity, int> statIndexByEntity)
        {
            var em = shared.EntityManager;
            using var query = em.CreateEntityQuery(new EntityQueryDesc
            {
                All = new[]
                {
                    ComponentType.ReadOnly<Composition>(),
                    ComponentType.ReadOnly<Curve>(),
                    ComponentType.ReadOnly<Edge>(),
                    ComponentType.ReadOnly<EdgeGeometry>(),
                    ComponentType.ReadOnly<Game.Net.SubLane>()
                },
                None = new[]
                {
                    ComponentType.ReadOnly<Deleted>(),
                    ComponentType.ReadOnly<Temp>()
                }
            });

            using var entities = query.ToEntityArray(Allocator.Temp);
            using var compositions = query.ToComponentDataArray<Composition>(Allocator.Temp);
            using var curves = query.ToComponentDataArray<Curve>(Allocator.Temp);
            using var edges = query.ToComponentDataArray<Edge>(Allocator.Temp);
            using var edgeGeometries = query.ToComponentDataArray<EdgeGeometry>(Allocator.Temp);

            for (var i = 0; i < entities.Length; i++)
            {
                var network = entities[i];
                if (!shared.TryGetComponent(network, out PrefabRef prefabRef))
                    continue;

                var prefab = prefabRef.m_Prefab;
                var isPipeline = prefab != Entity.Null &&
                                 em.Exists(prefab) &&
                                 em.HasComponent<PipelineData>(prefab) &&
                                 em.HasComponent<WaterPipeNodeConnection>(network);
                var isPowerLine = prefab != Entity.Null &&
                                  em.Exists(prefab) &&
                                  em.HasComponent<PowerLineData>(prefab) &&
                                  em.HasComponent<ElectricityNodeConnection>(network);
                if (isPipeline || isPowerLine)
                    continue;

                var networkComposition = compositions[i].m_Edge;
                TaxiwayComposition taxiwayComposition = default;
                var isTaxiway = networkComposition != Entity.Null &&
                                shared.TryGetComponent(networkComposition, out taxiwayComposition);

                if (em.HasComponent<Game.Net.Marker>(network) && !isTaxiway)
                    continue;

                var edge = edges[i];
                var edgeGeometry = edgeGeometries[i];
                var curve = curves[i];

                var stat = new NetworkStat
                {
                    Entity = network,
                    Aggregation = shared.TryGetComponent(network, out Aggregated agg) ? agg.m_Aggregate : network,
                    Prefab = prefab,
                    Start = edge.m_Start,
                    End = edge.m_End,
                    StartIsRoundabout = roundaboutsByNode.ContainsKey(edge.m_Start),
                    EndIsRoundabout = roundaboutsByNode.ContainsKey(edge.m_End),
                    Elevation = ((edgeGeometry.m_Bounds.max + edgeGeometry.m_Bounds.min) * 0.5f).y,
                    Form = NativeNetworkForm.Normal,
                    Length = curve.m_Length,
                    UiGroup = shared.TryGetComponent(prefab, out UIObjectData uiObj) ? uiObj.m_Group : Entity.Null
                };

                var overrideForm = false;
                if (networkComposition != Entity.Null)
                {
                    if (shared.TryGetReadOnlyBuffer(networkComposition, out DynamicBuffer<NetCompositionLane> compLanes))
                    {
                        GetLaneStatistics(compLanes, lanesByPrefab, out var laneCount, out var laneCategories);
                        stat.Lane = laneCount;
                        stat.Category = laneCategories;
                    }

                    // Priority of speed limit when multiple compositions exist:
                    // pathway < waterway < taxiway < track < road.
                    if (shared.TryGetComponent(networkComposition, out PathwayComposition pathwayComp))
                    {
                        stat.Category |= NativeNetworkCategory.Pathway;
                        stat.Direction = NativeNetworkDirection.Both;
                        stat.Limit = RoundSpeedLimit(pathwayComp.m_SpeedLimit);
                    }

                    if (shared.TryGetComponent(networkComposition, out WaterwayComposition waterwayComp))
                    {
                        stat.Elevation = edgeGeometry.m_Bounds.min.y;
                        stat.Form = NativeNetworkForm.Normal;
                        stat.Limit = RoundSpeedLimit(waterwayComp.m_SpeedLimit);
                        overrideForm = true;
                    }

                    if (isTaxiway)
                    {
                        var taxiwayFlags = taxiwayComposition.m_Flags;
                        if (taxiwayFlags == TaxiwayFlags.Airspace)
                            continue;

                        var direction = NativeNetworkDirection.None;
                        if (shared.TryGetReadOnlyBuffer(network, out DynamicBuffer<Game.Net.SubLane> subLanes))
                        {
                            for (var s = 0; s < subLanes.Length; s++)
                            {
                                var subLane = subLanes[s].m_SubLane;
                                if (shared.TryGetComponent(subLane, out PrefabRef subLanePrefab) &&
                                    lanesByPrefab.TryGetValue(subLanePrefab.m_Prefab, out var laneInfo))
                                {
                                    direction |= laneInfo.Direction;
                                }
                            }
                        }

                        var hasRunwayFlag = (taxiwayFlags & TaxiwayFlags.Runway) != 0;
                        stat.Category = hasRunwayFlag ? NativeNetworkCategory.Runway : NativeNetworkCategory.Taxiway;
                        stat.Direction = direction;
                        stat.Elevation = edgeGeometry.m_Bounds.min.y;
                        stat.Limit = RoundSpeedLimit(taxiwayComposition.m_SpeedLimit);
                    }

                    if (shared.TryGetComponent(networkComposition, out TrackComposition trackComp))
                    {
                        stat.Limit = RoundSpeedLimit(trackComp.m_SpeedLimit);
                    }

                    if (shared.TryGetComponent(networkComposition, out RoadComposition roadComp))
                    {
                        if ((roadComp.m_Flags & Game.Prefabs.RoadFlags.UseHighwayRules) != 0)
                        {
                            stat.Category &= ~CarMask;
                            stat.Category |= NativeNetworkCategory.Highway;
                        }
                        stat.Limit = RoundSpeedLimit(roadComp.m_SpeedLimit);
                    }

                    if (shared.TryGetComponent(networkComposition, out NetCompositionData netCompData))
                    {
                        var state = netCompData.m_State;
                        if ((state & (CompositionState.HasForwardRoadLanes | CompositionState.HasForwardTrackLanes)) != 0)
                            stat.Direction |= NativeNetworkDirection.Forward;
                        if ((state & (CompositionState.HasBackwardRoadLanes | CompositionState.HasBackwardTrackLanes)) != 0)
                            stat.Direction |= NativeNetworkDirection.Backward;

                        if (!overrideForm)
                            stat.Form = GetForm(netCompData);

                        if ((state & CompositionState.HasPedestrianLanes) == 0)
                            stat.Category &= ~NativeNetworkCategory.Pathway;

                        stat.Width = netCompData.m_Width;
                    }
                }

                if (shared.TryGetComponent(network, out Road road))
                    stat.Volume = GetVolume(road);

                if (rbNetworks.Contains(network))
                    stat.Category |= NativeNetworkCategory.RoadBuilder;

                if (stat.ObjectType != NativeNetworkObject.None)
                {
                    statIndexByEntity[network] = stats.Count;
                    stats.Add(stat);
                }
            }
        }

        private static void ResolveLabelsAndCategories(
            NativeSharedData shared,
            List<NetworkStat> stats,
            Dictionary<Entity, NativeNetworkCategory> uiGroups)
        {
            var resolvedAggregationNameCache = new Dictionary<Entity, string>();

            for (var i = 0; i < stats.Count; i++)
            {
                var stat = stats[i];

                if (stat.Aggregation != Entity.Null)
                {
                    if (!resolvedAggregationNameCache.TryGetValue(stat.Aggregation, out var aggName))
                    {
                        aggName = ResolveAggregationName(shared, stat.Aggregation);
                        resolvedAggregationNameCache[stat.Aggregation] = aggName;
                    }
                    stat.Name = aggName;
                }
                else
                {
                    stat.Name = string.Empty;
                }

                if (stat.IsRoundabout)
                {
                    var prefabName = shared.GetPrefabName(stat.Prefab);
                    stat.Asset = !string.IsNullOrEmpty(prefabName) &&
                                 NativeSharedData.TryTranslate("Assets.NAME[" + prefabName + "]", out var translated)
                        ? translated
                        : string.Empty;
                }
                else
                {
                    stat.Asset = shared.GetLabelName(stat.Entity);
                }

                stat.ResolvedCategory = ResolveCategory(stat, uiGroups);
                stat.CategoryText = stat.ResolvedCategory.ToString("G");
                stat.DirectionText = stat.Direction.ToString("G");
                stat.FormText = stat.Form.ToString("G");
                stat.ObjectText = stat.ObjectType.ToString("G");
            }
        }

        private static string ResolveAggregationName(NativeSharedData shared, Entity aggregation)
        {
            var name = shared.GetLabelName(aggregation);
            if (string.IsNullOrEmpty(name))
                return string.Empty;

            var match = AssetTitleRegex.Match(name);
            if (!match.Success)
                return name;

            var prefabName = match.Groups[1].Value;
            if (NativeSharedData.TryTranslate(name, out var assetName))
                return assetName;
            if (NativeSharedData.TryTranslate("SubServices.NAME[" + prefabName + "s]", out var subServiceName))
                return subServiceName;
            if (NativeSharedData.TryTranslate("Infoviews.INFOMODE[" + prefabName + "s]", out var infoviewName))
                return infoviewName;
            if (prefabName == "Seaway" &&
                NativeSharedData.TryTranslate("Infoviews.INFOMODE[Waterways]", out var waterwayName))
                return waterwayName;

            return string.Empty;
        }

        private static NativeNetworkCategory ResolveCategory(
            NetworkStat stat,
            Dictionary<Entity, NativeNetworkCategory> uiGroups)
        {
            var categories = stat.Category;
            if ((categories & CarMask) == 0)
                return categories;

            categories &= ~CarMask;
            if (stat.UiGroup != Entity.Null && uiGroups.TryGetValue(stat.UiGroup, out var roadCat))
            {
                categories |= roadCat;
            }
            else if (stat.Width >= 32f)
            {
                categories |= NativeNetworkCategory.Large;
            }
            else if (stat.Width >= 24f)
            {
                categories |= NativeNetworkCategory.Medium;
            }
            else
            {
                categories |= NativeNetworkCategory.Small;
            }

            return categories;
        }

        private static void GetLaneStatistics(
            DynamicBuffer<NetCompositionLane> compLanes,
            Dictionary<Entity, LaneInfo> lanesByPrefab,
            out int count,
            out NativeNetworkCategory categories)
        {
            count = 0;
            categories = NativeNetworkCategory.None;
            for (var i = 0; i < compLanes.Length; i++)
            {
                var lane = compLanes[i];
                if ((lane.m_Flags & LaneFlags.Road) != 0 && (lane.m_Flags & LaneFlags.Master) == 0)
                    count++;
                if (lanesByPrefab.TryGetValue(lane.m_Lane, out var info) && !info.IsUtilityLane)
                    categories |= info.Category;
            }
        }

        private static NativeNetworkForm GetForm(NetCompositionData netCompData)
        {
            var form = NativeNetworkForm.Normal;
            var general = netCompData.m_Flags.m_General;
            if ((general & CompositionFlags.General.Elevated) != 0) form = NativeNetworkForm.Elevated;
            if ((general & CompositionFlags.General.Tunnel) != 0) form = NativeNetworkForm.Tunnel;
            return form;
        }

        private static float RoundSpeedLimit(float input)
        {
            return (float)Math.Round(input * 1.8d);
        }

        private static float GetVolume(Road road)
        {
            return (float)Math.Round((road.m_TrafficFlowDistance0.z + road.m_TrafficFlowDistance1.z) * 8f / 3f, 2);
        }

        // ---------------------------------------------------------------------
        // Centerline Export (Edges + Roundabout Rings)
        // ---------------------------------------------------------------------

        private static int WriteCenterlines(
            NativeSharedData shared,
            List<NetworkStat> stats,
            Dictionary<Entity, RoundaboutInfo> roundaboutsByNode,
            NativeProjection projection,
            string filePath, RoadTrafficExport traffic)
        {
            var worldNodes = new List<double3>(64);
            var wgs84Nodes = new List<double3>(64);
            var roundaboutConnections = new Dictionary<Entity, List<double3>>();
            var roundaboutRingSamples = new List<KeyValuePair<double, double3>>(64);

            return GeoJsonStreamWriter.WriteFile(filePath, shared.Capture, writer =>
            {
                // 1. Export all non-roundabout edges first, recording exact roundabout connection points.
                for (var i = 0; i < stats.Count; i++)
                {
                    var stat = stats[i];
                    if (stat.IsRoundabout)
                        continue;

                    worldNodes.Clear();
                    if (!ConstructEdgeCenterlineWorld(shared, stat, roundaboutsByNode, worldNodes))
                        continue;

                    if (stat.StartIsRoundabout && worldNodes.Count > 0)
                        AddRoundaboutConnection(roundaboutConnections, stat.Start, worldNodes[0]);
                    if (stat.EndIsRoundabout && worldNodes.Count > 0)
                        AddRoundaboutConnection(roundaboutConnections, stat.End, worldNodes[worldNodes.Count - 1]);

                    ProjectWorldNodesToWgs84(worldNodes, projection, wgs84Nodes);
                    if (wgs84Nodes.Count < 2) continue;
                    double? forward = null, backward = null;
                    var access = (stat.ObjectType & NativeNetworkObject.Road) != 0
                        ? traffic.ReadAccess(stat.Entity, out forward, out backward) : null;
                    if (access.HasValue)
                    {
                        stat.Direction = access.Value;
                        stat.DirectionText = stat.Direction.ToString("G");
                    }

                    var feature = writer.FeatureCount;
                    writer.WriteLineStringFeature(wgs84Nodes, stat, WriteNetworkProperties);
                    if (!access.HasValue || writer.FeatureCount == feature) continue;
                    traffic.Roads.Add(stat.Entity, (feature, forward, backward));
                    if (access.Value != NativeNetworkDirection.Both) continue;
                    if (stat.StartIsRoundabout)
                        traffic.RingContacts.Add((stat.Start, stat.Entity, wgs84Nodes[0].x, wgs84Nodes[0].y));
                    if (stat.EndIsRoundabout)
                    {
                        var end = wgs84Nodes[wgs84Nodes.Count - 1];
                        traffic.RingContacts.Add((stat.End, stat.Entity, end.x, end.y));
                    }
                }

                // 2. Export roundabout centerlines as closed circular rings incorporating edge connection points.
                for (var i = 0; i < stats.Count; i++)
                {
                    var stat = stats[i];
                    if (!stat.IsRoundabout)
                        continue;

                    if (!roundaboutsByNode.TryGetValue(stat.Entity, out var roundabout))
                        continue;

                    var radius = (roundabout.InnerRingRadius + roundabout.OuterRingRadius) * 0.5d;
                    if (radius <= 0.1d)
                        continue;

                    var nodePos = roundabout.Position;
                    var sampleCount = CountCircleInterpolationPoints((float)radius, 0.5f);
                    var angleStep = math.PI2_DBL / sampleCount;

                    roundaboutRingSamples.Clear();
                    for (var s = 0; s < sampleCount; s++)
                    {
                        var rotation = (s + 1) * angleStep;
                        var deltaX = math.sin(rotation) * radius;
                        var deltaZ = math.cos(rotation) * radius;
                        var pt = projection.WorldToWgs84(nodePos.x + deltaX, nodePos.y, nodePos.z + deltaZ);
                        roundaboutRingSamples.Add(new KeyValuePair<double, double3>(rotation, pt));
                    }

                    if (roundaboutConnections.TryGetValue(stat.Entity, out var connections))
                    {
                        for (var c = 0; c < connections.Count; c++)
                        {
                            var conn = connections[c]; // (worldX, worldZ, worldY)
                            var azimuth = ComputeAzimuth(new double2(nodePos.x, nodePos.z), conn.xy);
                            var pt = projection.WorldToWgs84(conn.x, conn.z, conn.y);
                            roundaboutRingSamples.Add(new KeyValuePair<double, double3>(azimuth, pt));
                        }
                    }

                    roundaboutRingSamples.Sort(static (a, b) => b.Key.CompareTo(a.Key));

                    var startPoint = projection.WorldToWgs84(nodePos.x, nodePos.y, nodePos.z + radius);
                    wgs84Nodes.Clear();
                    wgs84Nodes.Add(startPoint);
                    for (var s = 0; s < roundaboutRingSamples.Count; s++)
                    {
                        var pt = roundaboutRingSamples[s].Value;
                        var prev = wgs84Nodes[wgs84Nodes.Count - 1];
                        if (pt.x != prev.x || pt.y != prev.y)
                            wgs84Nodes.Add(pt);
                    }
                    var last = wgs84Nodes[wgs84Nodes.Count - 1];
                    if (last.x != startPoint.x || last.y != startPoint.y)
                        wgs84Nodes.Add(startPoint);

                    if (wgs84Nodes.Count < 2) continue;
                    var count = writer.FeatureCount;
                    writer.WriteLineStringFeature(wgs84Nodes, stat, WriteNetworkProperties);
                    if (writer.FeatureCount > count) traffic.WrittenRings.Add(stat.Entity);
                }
            });
        }

        private static void AddRoundaboutConnection(
            Dictionary<Entity, List<double3>> map,
            Entity roundaboutNode,
            double3 worldXzy)
        {
            if (!map.TryGetValue(roundaboutNode, out var list))
            {
                list = new List<double3>(4);
                map[roundaboutNode] = list;
            }
            list.Add(worldXzy);
        }

        private static bool ConstructEdgeCenterlineWorld(
            NativeSharedData shared,
            NetworkStat stat,
            Dictionary<Entity, RoundaboutInfo> roundaboutsByNode,
            List<double3> worldNodes)
        {
            var network = stat.Entity;
            if (!shared.TryGetComponent(network, out Curve curveComponent) ||
                !shared.TryGetComponent(network, out EndNodeGeometry endNodeGeom) ||
                !shared.TryGetComponent(network, out StartNodeGeometry startNodeGeom) ||
                !shared.TryGetComponent(network, out Edge edgeComponent) ||
                !shared.TryGetComponent(edgeComponent.m_Start, out Game.Net.Node startNode) ||
                !shared.TryGetComponent(edgeComponent.m_End, out Game.Net.Node endNode))
            {
                return false;
            }

            var endCurve = endNodeGeom.m_Geometry.m_Middle;
            var mainCurve = curveComponent.m_Bezier;
            var startCurve = startNodeGeom.m_Geometry.m_Middle;
            var endNodePos = endNode.m_Position;
            var startNodePos = startNode.m_Position;
            var includeEndCurve = MathUtils.Length(endCurve) > 0f;
            var includeStartCurve = MathUtils.Length(startCurve) > 0f;

            IsContinuous(startCurve, mainCurve, out var tStart, secondT: true);
            IsContinuous(mainCurve, endCurve, out var tEnd, secondT: false);

            var trimmedMain = NativeRouteExporter.TrimBezier(
                mainCurve,
                includeStartCurve ? tStart : 0f,
                includeEndCurve ? tEnd : 1f);

            if (includeEndCurve)
            {
                var endVector = new Line3.Segment(trimmedMain.d, endNodePos);
                var endReverse = StartReflect(new Line3.Segment(trimmedMain.d, trimmedMain.c));
                var endHandleLen = math.distance(endNodePos, MathUtils.Position(endVector, 0.33f));
                var controlPoint = StartTrim(endReverse, endHandleLen).b;
                endCurve = new Bezier4x3(trimmedMain.d, controlPoint, endNodePos, endNodePos);
            }

            if (includeStartCurve)
            {
                var startVector = new Line3.Segment(startNodePos, trimmedMain.a);
                var startReverse = StartReflect(new Line3.Segment(trimmedMain.a, trimmedMain.b));
                var startHandleLen = math.distance(startNodePos, MathUtils.Position(startVector, 0.33f));
                var controlPoint = StartTrim(startReverse, startHandleLen).b;
                startCurve = new Bezier4x3(startNodePos, startNodePos, controlPoint, trimmedMain.a);
            }

            if (includeStartCurve)
                InterpolateCurveWorldXzy(startCurve, worldNodes, NodeInterpolationThreshold, NodeInterpolationGap, includeEnd: false);

            InterpolateCurveWorldXzy(trimmedMain, worldNodes, SegmentInterpolationThreshold, SegmentInterpolationGap, includeEnd: !includeEndCurve);

            if (includeEndCurve)
                InterpolateCurveWorldXzy(endCurve, worldNodes, NodeInterpolationThreshold, NodeInterpolationGap, includeEnd: true);

            if (worldNodes.Count < 2)
                return false;

            if (stat.StartIsRoundabout && roundaboutsByNode.TryGetValue(edgeComponent.m_Start, out var startRoundabout))
            {
                if (TryFindRoundaboutIntersection(worldNodes, startRoundabout, isStartNode: true, out var idx, out var connection))
                {
                    worldNodes.Insert(idx, connection);
                    if (idx > 0)
                        worldNodes.RemoveRange(0, idx);
                }
            }

            if (stat.EndIsRoundabout && roundaboutsByNode.TryGetValue(edgeComponent.m_End, out var endRoundabout))
            {
                if (TryFindRoundaboutIntersection(worldNodes, endRoundabout, isStartNode: false, out var idx, out var connection))
                {
                    var insertAt = idx + 1;
                    if (insertAt < worldNodes.Count)
                        worldNodes.RemoveRange(insertAt, worldNodes.Count - insertAt);
                    worldNodes.Add(connection);
                }
            }

            return worldNodes.Count >= 2;
        }

        private static void ProjectWorldNodesToWgs84(
            List<double3> worldNodesXzy,
            NativeProjection projection,
            List<double3> wgs84Out)
        {
            wgs84Out.Clear();
            for (var i = 0; i < worldNodesXzy.Count; i++)
            {
                var n = worldNodesXzy[i];
                var pt = projection.WorldToWgs84(n.x, n.z, n.y);
                if (wgs84Out.Count == 0)
                {
                    wgs84Out.Add(pt);
                }
                else
                {
                    var prev = wgs84Out[wgs84Out.Count - 1];
                    if (pt.x != prev.x || pt.y != prev.y)
                        wgs84Out.Add(pt);
                }
            }
        }

        // ---------------------------------------------------------------------
        // Boundary Export (Road / Track / Pathway Pavement Polygons)
        // ---------------------------------------------------------------------

        private static int WriteBoundaries(
            NativeSharedData shared,
            List<NetworkStat> stats,
            Dictionary<Entity, int> statIndexByEntity,
            Dictionary<Entity, RoundaboutInfo> roundaboutsByNode,
            NativeProjection projection,
            string filePath)
        {
            var ringBuffer = new List<double3>(128);

            return GeoJsonStreamWriter.WriteFile(filePath, shared.Capture, writer =>
            {
                for (var i = 0; i < stats.Count; i++)
                {
                    var stat = stats[i];
                    if (stat.IsRoundabout)
                        continue;

                    ringBuffer.Clear();
                    if (!BuildBoundaryRingWgs84(shared, stat, stats, statIndexByEntity, roundaboutsByNode, projection, ringBuffer))
                        continue;

                    NormalizeRingCounterclockwise(ringBuffer);
                    if (ringBuffer.Count >= 3)
                        writer.WritePolygonFeature(ringBuffer, null, stat, WriteNetworkProperties);
                }
            });
        }

        private static bool BuildBoundaryRingWgs84(
            NativeSharedData shared,
            NetworkStat stat,
            List<NetworkStat> allStats,
            Dictionary<Entity, int> statIndexByEntity,
            Dictionary<Entity, RoundaboutInfo> roundaboutsByNode,
            NativeProjection projection,
            List<double3> nodes)
        {
            var em = shared.EntityManager;
            var network = stat.Entity;
            var startNodeEntity = stat.Start;
            var endNodeEntity = stat.End;

            if (!shared.TryGetReadOnlyBuffer(endNodeEntity, out DynamicBuffer<ConnectedEdge> endConnectedEdges) ||
                !shared.TryGetReadOnlyBuffer(startNodeEntity, out DynamicBuffer<ConnectedEdge> startConnectedEdges))
            {
                return false;
            }

            if (!shared.TryGetComponent(network, out EdgeGeometry edgeGeometry) ||
                !shared.TryGetComponent(network, out EndNodeGeometry endNodeGeometry) ||
                !shared.TryGetComponent(network, out StartNodeGeometry startNodeGeometry) ||
                !shared.TryGetComponent(endNodeEntity, out Game.Net.Node endNode) ||
                !shared.TryGetComponent(startNodeEntity, out Game.Net.Node startNode))
            {
                return false;
            }

            var endNodeIsTerminus = IsTerminusNode(
                shared,
                stat,
                endNodeEntity,
                endConnectedEdges,
                statIndexByEntity,
                allStats,
                em.HasComponent<LocalConnect>(endNodeEntity),
                stat.EndIsRoundabout);

            var startNodeIsTerminus = IsTerminusNode(
                shared,
                stat,
                startNodeEntity,
                startConnectedEdges,
                statIndexByEntity,
                allStats,
                em.HasComponent<LocalConnect>(startNodeEntity),
                stat.StartIsRoundabout);

            var mainLeftEnd = edgeGeometry.m_End.m_Left;
            var mainLeftStart = edgeGeometry.m_Start.m_Left;
            var mainRightEnd = MathUtils.Invert(edgeGeometry.m_End.m_Right);
            var mainRightStart = MathUtils.Invert(edgeGeometry.m_Start.m_Right);

            var scaler = stat.Width > 8f ? 1f : math.max(0.1f, stat.Width / 8f);
            var adjustedNodeGap = NodeInterpolationGap * scaler;
            var adjustedNodeThreshold = NodeInterpolationThreshold * scaler;
            var adjustedRoundaboutGap = RoundaboutInterpolationGap * scaler;
            var adjustedRoundaboutThreshold = RoundaboutInterpolationThreshold * scaler;
            var adjustedSegmentGap = SegmentInterpolationGap * scaler;
            var adjustedSegmentThreshold = SegmentInterpolationThreshold * scaler;

            // End side: mainLeftEnd -> endLeft -> [endNode or roundabout inner arc] -> endRight -> mainRightEnd
            if (stat.EndIsRoundabout)
            {
                if (!roundaboutsByNode.TryGetValue(endNodeEntity, out var endRoundabout))
                    return false;

                var endLeftFront = endNodeGeometry.m_Geometry.m_Left.m_Left;
                var endLeftRear = endNodeGeometry.m_Geometry.m_Right.m_Left;
                var endRightFront = MathUtils.Invert(endNodeGeometry.m_Geometry.m_Left.m_Right);
                var endRightRear = MathUtils.Invert(endNodeGeometry.m_Geometry.m_Right.m_Right);

                var isLeftContinuous = mainLeftEnd.d.Equals(endLeftFront.a);
                var isRightContinuous = mainRightEnd.a.Equals(endRightFront.d);

                InterpolateCurveWgs84(mainLeftEnd, nodes, projection, adjustedSegmentThreshold, adjustedSegmentGap, !isLeftContinuous);
                InterpolateCurveWgs84(endLeftFront, nodes, projection, adjustedRoundaboutThreshold, adjustedRoundaboutGap, false);
                InterpolateCurveWgs84(endLeftRear, nodes, projection, adjustedRoundaboutThreshold, adjustedRoundaboutGap, !endNodeIsTerminus);

                if (!endNodeIsTerminus)
                {
                    var leftAzimuth = ComputeAzimuth(endRoundabout.Position, endLeftRear.d);
                    var rightAzimuth = ComputeAzimuth(endRoundabout.Position, endRightRear.a);
                    InterpolateRoundaboutInnerArcWgs84(
                        endRoundabout,
                        nodes,
                        projection,
                        adjustedRoundaboutGap,
                        leftAzimuth,
                        rightAzimuth);
                }

                InterpolateCurveWgs84(endRightRear, nodes, projection, adjustedRoundaboutThreshold, adjustedRoundaboutGap, false);
                InterpolateCurveWgs84(endRightFront, nodes, projection, adjustedRoundaboutThreshold, adjustedRoundaboutGap, !isRightContinuous);
                InterpolateCurveWgs84(mainRightEnd, nodes, projection, adjustedSegmentThreshold, adjustedSegmentGap, false);
            }
            else
            {
                var endCurveLeft = endNodeGeometry.m_Geometry.m_Left.m_Left;
                var endCurveRight = MathUtils.Invert(endNodeGeometry.m_Geometry.m_Right.m_Right);

                var isLeftContinuous = mainLeftEnd.d.Equals(endCurveLeft.a);
                var isRightContinuous = mainRightEnd.a.Equals(endCurveRight.d);

                InterpolateCurveWgs84(mainLeftEnd, nodes, projection, adjustedSegmentThreshold, adjustedSegmentGap, !isLeftContinuous);
                InterpolateCurveWgs84(endCurveLeft, nodes, projection, adjustedNodeThreshold, adjustedNodeGap, true);
                if (!endNodeIsTerminus)
                    nodes.Add(projection.WorldToWgs84(endNode.m_Position));
                InterpolateCurveWgs84(endCurveRight, nodes, projection, adjustedNodeThreshold, adjustedNodeGap, !isRightContinuous);
                InterpolateCurveWgs84(mainRightEnd, nodes, projection, adjustedSegmentThreshold, adjustedSegmentGap, false);
            }

            // Start side: mainRightStart -> startRight -> [startNode or roundabout inner arc] -> startLeft -> mainLeftStart
            if (stat.StartIsRoundabout)
            {
                if (!roundaboutsByNode.TryGetValue(startNodeEntity, out var startRoundabout))
                    return false;

                var startLeftFront = MathUtils.Invert(startNodeGeometry.m_Geometry.m_Left.m_Right);
                var startLeftRear = MathUtils.Invert(startNodeGeometry.m_Geometry.m_Right.m_Right);
                var startRightFront = startNodeGeometry.m_Geometry.m_Left.m_Left;
                var startRightRear = startNodeGeometry.m_Geometry.m_Right.m_Left;

                var isLeftContinuous = mainLeftStart.a.Equals(startLeftFront.d);
                var isRightContinuous = mainRightStart.d.Equals(startRightFront.a);

                InterpolateCurveWgs84(mainRightStart, nodes, projection, adjustedSegmentThreshold, adjustedSegmentGap, !isRightContinuous);
                InterpolateCurveWgs84(startRightFront, nodes, projection, adjustedRoundaboutThreshold, adjustedRoundaboutGap, false);
                InterpolateCurveWgs84(startRightRear, nodes, projection, adjustedRoundaboutThreshold, adjustedRoundaboutGap, !startNodeIsTerminus);

                if (!startNodeIsTerminus)
                {
                    var leftAzimuth = ComputeAzimuth(startRoundabout.Position, startLeftRear.a);
                    var rightAzimuth = ComputeAzimuth(startRoundabout.Position, startRightRear.d);
                    InterpolateRoundaboutInnerArcWgs84(
                        startRoundabout,
                        nodes,
                        projection,
                        adjustedRoundaboutGap,
                        rightAzimuth,
                        leftAzimuth);
                }

                InterpolateCurveWgs84(startLeftRear, nodes, projection, adjustedRoundaboutThreshold, adjustedRoundaboutGap, false);
                InterpolateCurveWgs84(startLeftFront, nodes, projection, adjustedRoundaboutThreshold, adjustedRoundaboutGap, !isLeftContinuous);
                InterpolateCurveWgs84(mainLeftStart, nodes, projection, adjustedSegmentThreshold, adjustedSegmentGap, false);
            }
            else
            {
                var startCurveLeft = MathUtils.Invert(startNodeGeometry.m_Geometry.m_Right.m_Right);
                var startCurveRight = startNodeGeometry.m_Geometry.m_Left.m_Left;

                var isLeftContinuous = mainLeftStart.a.Equals(startCurveLeft.d);
                var isRightContinuous = mainRightStart.d.Equals(startCurveRight.a);

                InterpolateCurveWgs84(mainRightStart, nodes, projection, adjustedSegmentThreshold, adjustedSegmentGap, !isRightContinuous);
                InterpolateCurveWgs84(startCurveRight, nodes, projection, adjustedNodeThreshold, adjustedNodeGap, true);
                if (!startNodeIsTerminus)
                    nodes.Add(projection.WorldToWgs84(startNode.m_Position));
                InterpolateCurveWgs84(startCurveLeft, nodes, projection, adjustedNodeThreshold, adjustedNodeGap, !isLeftContinuous);
                InterpolateCurveWgs84(mainLeftStart, nodes, projection, adjustedSegmentThreshold, adjustedSegmentGap, false);
            }

            return nodes.Count >= 3;
        }

        private static bool IsTerminusNode(
            NativeSharedData shared,
            NetworkStat stat,
            Entity node,
            DynamicBuffer<ConnectedEdge> edges,
            Dictionary<Entity, int> statIndexByEntity,
            List<NetworkStat> allStats,
            bool hasLocalConnect,
            bool isRoundabout)
        {
            var em = shared.EntityManager;
            var isTerminus = false;
            var hasRoadComposition = shared.TryGetComponent(stat.Entity, out Composition netComp) &&
                                     netComp.m_Edge != Entity.Null &&
                                     em.Exists(netComp.m_Edge) &&
                                     em.HasComponent<RoadComposition>(netComp.m_Edge);

            var pathwayCount = 0;
            var pathRoadCount = 0;
            var roadCount = 0;
            var taxiwayCount = 0;
            var trackCount = 0;
            var waterwayCount = 0;

            for (var i = 0; i < edges.Length; i++)
            {
                var edge = edges[i].m_Edge;
                if (!statIndexByEntity.TryGetValue(edge, out var listIndex) ||
                    listIndex < 0 ||
                    listIndex >= allStats.Count)
                {
                    continue;
                }

                var edgeStat = allStats[listIndex];
                if (!edgeStat.HasNode(node))
                    continue;

                var edgeCat = edgeStat.Category;
                if ((edgeCat & PathwayCategoryMask) != 0)
                {
                    if (shared.TryGetComponent(edge, out Composition edgeComp) &&
                        edgeComp.m_Edge != Entity.Null &&
                        em.Exists(edgeComp.m_Edge) &&
                        em.HasComponent<RoadComposition>(edgeComp.m_Edge))
                    {
                        pathRoadCount++;
                    }
                    else
                    {
                        pathwayCount++;
                    }
                }

                if ((edgeCat & RoadCategoryMask) != 0)
                    roadCount++;
                else if ((edgeCat & TaxiwayCategoryMask) != 0)
                    taxiwayCount++;
                else if ((edgeCat & TrackCategoryMask) != 0)
                    trackCount++;
                else if ((edgeCat & NativeNetworkCategory.Waterway) != 0)
                    waterwayCount++;
            }

            if ((stat.Category & PathwayCategoryMask) != 0 && !hasRoadComposition)
            {
                if (pathwayCount <= 2 || !hasLocalConnect)
                    isTerminus = true;
                if ((stat.Category & RoadCategoryMask) != 0)
                    isTerminus = false;
            }

            if ((stat.Category & RoadCategoryMask) != 0 || hasRoadComposition)
            {
                if (roadCount + pathRoadCount <= 2 && trackCount == 0)
                    isTerminus = true;
                if (isTerminus && isRoundabout && roadCount > 1)
                    isTerminus = false;
            }

            if ((stat.Category & TaxiwayCategoryMask) != 0 && taxiwayCount <= 2)
                isTerminus = true;

            if ((stat.Category & TrackCategoryMask) != 0 && trackCount <= 2 && roadCount == 0)
                isTerminus = true;

            if ((stat.Category & NativeNetworkCategory.Waterway) != 0 && waterwayCount <= 2)
                isTerminus = true;

            return isTerminus;
        }

        // ---------------------------------------------------------------------
        // Geometry & Math Helpers
        // ---------------------------------------------------------------------

        private static bool IsStraightLineXz(Bezier4x3 curve, float threshold)
        {
            var straight = MathUtils.Line(curve);
            return MathUtils.Distance(straight.xz, curve.b.xz, out _) <= threshold &&
                   MathUtils.Distance(straight.xz, curve.c.xz, out _) <= threshold;
        }

        private static bool IsContinuous(Bezier4x3 firstCurve, Bezier4x3 secondCurve, out float t, bool secondT)
        {
            if (secondT)
            {
                var distA = MathUtils.Distance(secondCurve, firstCurve.a, out var tA);
                var distD = MathUtils.Distance(secondCurve, firstCurve.d, out var tD);
                var continuous = distA > distD;
                t = continuous ? tD : tA;
                return continuous;
            }
            else
            {
                var distA = MathUtils.Distance(firstCurve, secondCurve.a, out var tA);
                var distD = MathUtils.Distance(firstCurve, secondCurve.d, out var tD);
                var continuous = distD > distA;
                t = continuous ? tA : tD;
                return continuous;
            }
        }

        private static Line3.Segment StartReflect(Line3.Segment line)
        {
            var vector = line.b - line.a;
            return new Line3.Segment(line.a, line.a - vector);
        }

        private static Line3.Segment StartTrim(Line3.Segment line, float targetLength)
        {
            var currentLength = MathUtils.Length(line);
            if (currentLength < 1e-6f)
                return line;
            var vector = (line.b - line.a) / currentLength * targetLength;
            return new Line3.Segment(line.a, line.a + vector);
        }

        private static void InterpolateCurveWorldXzy(
            Bezier4x3 curve,
            List<double3> output,
            float threshold,
            float gap,
            bool includeEnd)
        {
            if (IsStraightLineXz(curve, threshold))
            {
                output.Add(new double3(curve.a.x, curve.a.z, curve.a.y));
                if (includeEnd)
                    output.Add(new double3(curve.d.x, curve.d.z, curve.d.y));
                return;
            }

            var length = MathUtils.Length(curve);
            var safeGap = math.max(0.05f, gap);
            var sections = (int)Math.Ceiling(length / safeGap);
            if (sections < 0) sections = 0;
            if (sections > MaxCurveSections) sections = MaxCurveSections;

            var totalSteps = sections + 1;
            var previous = curve.a;
            for (var i = 0; i <= totalSteps; i++)
            {
                var pt = MathUtils.Position(curve, (float)i / totalSteps);
                var worldXzy = new double3(pt.x, pt.z, pt.y);
                if (i == 0)
                {
                    output.Add(worldXzy);
                }
                else if (i == totalSteps)
                {
                    if (includeEnd)
                        output.Add(worldXzy);
                }
                else if (!previous.Equals(pt))
                {
                    output.Add(worldXzy);
                    previous = pt;
                }
            }
        }

        private static void InterpolateCurveWgs84(
            Bezier4x3 curve,
            List<double3> output,
            NativeProjection projection,
            float threshold,
            float gap,
            bool includeEnd)
        {
            if (IsStraightLineXz(curve, threshold))
            {
                output.Add(projection.WorldToWgs84(curve.a));
                if (includeEnd)
                    output.Add(projection.WorldToWgs84(curve.d));
                return;
            }

            var length = MathUtils.Length(curve);
            var safeGap = math.max(0.05f, gap);
            var sections = (int)Math.Ceiling(length / safeGap);
            if (sections < 0) sections = 0;
            if (sections > MaxCurveSections) sections = MaxCurveSections;

            var totalSteps = sections + 1;
            var previous = curve.a;
            for (var i = 0; i <= totalSteps; i++)
            {
                var pt = MathUtils.Position(curve, (float)i / totalSteps);
                if (i == 0)
                {
                    output.Add(projection.WorldToWgs84(pt));
                }
                else if (i == totalSteps)
                {
                    if (includeEnd)
                        output.Add(projection.WorldToWgs84(pt));
                }
                else if (!previous.Equals(pt))
                {
                    output.Add(projection.WorldToWgs84(pt));
                    previous = pt;
                }
            }
        }

        private static int CountCircleInterpolationPoints(float radius, float threshold)
        {
            if (radius <= 0.01f)
                return 6;

            var ratio = Math.Min(1d, threshold / (2d * radius));
            var angle = 4d * Math.Asin(Math.Sqrt(ratio));
            if (angle <= 1e-6d || double.IsNaN(angle))
                return 6;

            var count = (int)Math.Ceiling(math.PI2_DBL / angle);
            return count > 6 ? count : 6;
        }

        private static void InterpolateRoundaboutInnerArcWgs84(
            RoundaboutInfo roundabout,
            List<double3> output,
            NativeProjection projection,
            float threshold,
            double fromAzimuth,
            double toAzimuth)
        {
            var innerRadius = (double)roundabout.InnerRingRadius;
            if (innerRadius <= 0.05d || double.IsNaN(fromAzimuth) || double.IsNaN(toAzimuth))
            {
                output.Add(projection.WorldToWgs84(roundabout.Position));
                return;
            }

            if (fromAzimuth < toAzimuth)
                fromAzimuth += math.PI2_DBL;

            var ratio = Math.Min(1d, threshold / (2d * innerRadius));
            var maxAngle = 4d * Math.Asin(Math.Sqrt(ratio));
            if (maxAngle <= 1e-6d || double.IsNaN(maxAngle))
                maxAngle = Math.PI / 6d;
            if (maxAngle > Math.PI / 3d)
                maxAngle = Math.PI / 3d;

            var arcSpan = fromAzimuth - toAzimuth;
            var pointsCount = (int)Math.Ceiling(arcSpan / maxAngle) + 1;
            if (pointsCount < 2) pointsCount = 2;
            if (pointsCount > 256) pointsCount = 256;

            var angleStep = arcSpan / (pointsCount - 1);
            var pos = roundabout.Position;
            for (var i = 0; i < pointsCount; i++)
            {
                var az = fromAzimuth - angleStep * i;
                var deltaX = math.sin(az) * innerRadius;
                var deltaZ = math.cos(az) * innerRadius;
                output.Add(projection.WorldToWgs84(pos.x + deltaX, pos.y, pos.z + deltaZ));
            }
        }

        private static double ComputeAzimuth(float3 fromWorld, float3 toWorld)
        {
            return ComputeAzimuth(new double2(fromWorld.x, fromWorld.z), new double2(toWorld.x, toWorld.z));
        }

        private static double ComputeAzimuth(double2 fromXz, double2 toXz)
        {
            var vec = toXz - fromXz;
            var len = Math.Sqrt(vec.x * vec.x + vec.y * vec.y);
            if (len < 1e-9d)
                return 0d;

            var sinVal = Math.Max(-1d, Math.Min(1d, vec.x / len));
            var angle = Math.Asin(sinVal);
            if (vec.y < 0d)
                return Math.PI - angle;
            if (vec.x >= 0d)
                return angle;
            return math.PI2_DBL + angle;
        }

        private static bool TryFindRoundaboutIntersection(
            List<double3> worldNodesXzy,
            RoundaboutInfo roundabout,
            bool isStartNode,
            out int intersectIndex,
            out double3 coordinate)
        {
            var radius = (roundabout.InnerRingRadius + roundabout.OuterRingRadius) * 0.5d;
            var center = new double2(roundabout.Position.x, roundabout.Position.z);
            var lastDistance = double.MaxValue;
            double3 pointA = default;
            double3 pointB = default;
            var found = false;
            intersectIndex = isStartNode ? 0 : worldNodesXzy.Count - 1;
            coordinate = default;

            if (isStartNode)
            {
                for (var i = 0; i < worldNodesXzy.Count; i++)
                {
                    var nodeDistance = math.distance(worldNodesXzy[i].xy, center) - radius;
                    if (nodeDistance > 0d && lastDistance < 0d)
                    {
                        intersectIndex = i;
                        pointA = worldNodesXzy[i - 1];
                        pointB = worldNodesXzy[i];
                        found = true;
                        break;
                    }
                    lastDistance = nodeDistance;
                }
            }
            else
            {
                for (var i = worldNodesXzy.Count - 1; i >= 0; i--)
                {
                    var nodeDistance = math.distance(worldNodesXzy[i].xy, center) - radius;
                    if (nodeDistance > 0d && lastDistance < 0d)
                    {
                        intersectIndex = i;
                        pointA = worldNodesXzy[i + 1];
                        pointB = worldNodesXzy[i];
                        found = true;
                        break;
                    }
                    lastDistance = nodeDistance;
                }
            }

            if (!found)
                return false;

            var x0 = center.x;
            var y0 = center.y;
            var x1 = pointA.x;
            var y1 = pointA.y;
            var x2 = pointB.x;
            var y2 = pointB.y;

            double x;
            double y;
            double z;
            if (Math.Abs(x2 - x1) < RootEpsilon)
            {
                x = x2;
                var cTerm = y0 * y0 + (x - x0) * (x - x0) - radius * radius;
                var rootCount = SolveQuadratic(1d, -2d * y0, cTerm, out var r0, out var r1);
                if (rootCount == 0)
                    return false;
                y = SelectSegmentRoot(rootCount, r0, r1, y1, y2);
                var denom = Math.Abs(y2 - y1);
                z = denom > RootEpsilon ? math.lerp(pointA.z, pointB.z, Math.Abs((y - y1) / (y2 - y1))) : pointA.z;
            }
            else
            {
                var slope = (y2 - y1) / (x2 - x1);
                var b = y1 - y0;
                var qa = slope * slope + 1d;
                var qb = 2d * (slope * b - x0 - x1 * slope * slope);
                var qc = x0 * x0 - 2d * x1 * slope * b + b * b - radius * radius + slope * slope * x1 * x1;
                var rootCount = SolveQuadratic(qa, qb, qc, out var r0, out var r1);
                if (rootCount == 0)
                    return false;
                x = SelectSegmentRoot(rootCount, r0, r1, x1, x2);
                y = slope * (x - x1) + y1;
                z = math.lerp(pointA.z, pointB.z, Math.Abs((x - x1) / (x2 - x1)));
            }

            if (double.IsNaN(x) || double.IsNaN(y) || double.IsNaN(z))
                return false;

            coordinate = new double3(x, y, z);
            return true;
        }

        private static int SolveQuadratic(double a, double b, double c, out double r0, out double r1)
        {
            r0 = 0d;
            r1 = 0d;

            if (Math.Abs(a) < RootEpsilon)
            {
                if (Math.Abs(b) < RootEpsilon)
                    return 0;
                r0 = -c / b;
                return 1;
            }

            var disc = b * b - 4d * a * c;
            if (disc > 0d)
            {
                var sqrtDisc = Math.Sqrt(disc);
                r0 = (-b - sqrtDisc) / (2d * a);
                r1 = (-b + sqrtDisc) / (2d * a);
                return 2;
            }

            if (Math.Abs(disc) < RootEpsilon)
            {
                r0 = -b / (2d * a);
                return 1;
            }

            return 0;
        }

        private static double SelectSegmentRoot(int rootCount, double r0, double r1, double aVal, double bVal)
        {
            if (rootCount == 1)
                return r0;
            return (aVal - r0) * (bVal - r0) <= 0d ? r0 : r1;
        }

        private static void NormalizeRingCounterclockwise(List<double3> ring)
        {
            if (ring.Count < 3)
                return;

            // Deduplicate consecutive identical lon/lat vertices.
            var write = 1;
            for (var read = 1; read < ring.Count; read++)
            {
                var prev = ring[write - 1];
                var curr = ring[read];
                if (curr.x != prev.x || curr.y != prev.y)
                    ring[write++] = curr;
            }
            if (write < ring.Count)
                ring.RemoveRange(write, ring.Count - write);

            // Drop trailing duplicate of first point (GeoJsonStreamWriter closes the ring).
            while (ring.Count > 1 &&
                   ring[ring.Count - 1].x == ring[0].x &&
                   ring[ring.Count - 1].y == ring[0].y)
            {
                ring.RemoveAt(ring.Count - 1);
            }

            if (ring.Count < 3)
                return;

            // Ensure exterior ring is counterclockwise per RFC 7946.
            double signedArea2 = 0d;
            for (var i = 0; i < ring.Count; i++)
            {
                var p0 = ring[i];
                var p1 = ring[(i + 1) % ring.Count];
                signedArea2 += p0.x * p1.y - p1.x * p0.y;
            }

            if (signedArea2 < 0d)
                ring.Reverse();
        }
    }
}
