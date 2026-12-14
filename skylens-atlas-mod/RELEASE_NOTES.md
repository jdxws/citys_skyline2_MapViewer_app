# SKYLENS Atlas Release Notes

## 0.2.2

- Follow snapshot progress in game. The initial city capture still runs on the game thread. The exporter writes zoning geometry in the background, records bounds and counts while streaming GeoJSON, and hashes files as it copies them.
- Read zoning totals directly from the manifest. All zoning polygons are retained. Older snapshots continue to use the viewer's existing calculation.
- Switch on high-precision terrain in the mod settings to preserve fractional elevation and water depth (Float32). The default remains Int16. High precision doubles the uncompressed size of the two rasters without duplicating them and keeps the same grid resolution.
- Turn on Traffic to see the slower direction on the overview and both directions at zoom 14 or above. The viewer reuses the snapshot's road speed ratios, with grey for missing data. PNG exports can include traffic and now retain direction arrows.

## 0.2.1

- Route cars using eligible lanes and match turns and traffic to exported roads by entity. Roundabout connections retain rules at the other end. Immediate reversals at ring entries require circulating first.
- Match 3D buildings by snapshot-local entity index. Older snapshots still use spatial matching. Fix elevated path visibility in 3D exports.
- Sum tenant income with 64-bit arithmetic. District `ProfitTotal` supplies totals and per-resident values. The original `Profit` field remains a per-company average.
- Store export time in the manifest only, keeping GeoTIFFs deterministic. Road entity lookups stay in memory. Height points use the same nine decimal places as footprints.

## 0.2.0

- **Standalone Native Exporter (Zero Carto Dependency)**: Removed the runtime dependency on Carto (`87428`). SKYLENS Atlas now ships its own pure-managed C# ECS exporter (`Export/Native/`) covering WGS84 / UTM 31N projection, streaming UTF-8 GeoJSON, uncompressed `Int16` GeoTIFF (`Depth.tif`, `Elevation.tif`), and all 7 vector layers (`Zoning_Boundary`, `Area_Boundary`, `Building_Boundary`, `POI_Location`, `Route_Centerline`, `Network_Centerline`, `Network_Boundary`).
- **CS2 Update Resilience**: Runs cleanly on the main thread with zero Burst jobs and zero fixed-capacity `NativeParallelHashSet` containers, eliminating native Burst ABI crashes and worker-thread spinlock deadlocks across game updates.
- **Full Snapshot Compatibility**: Preserves 100% compatibility with existing Web, Windows Desktop, and Android offline viewers, and aligns `Building_Heights`, `Road_Turns`, and `Road_Traffic` directly onto the built-in `NativeProjection`.

## 0.1.6

- **Hotfix — CS2 `1.7.0f1` Export Freeze / Deadlock Fix**: Temporarily switches `JobsUtility.JobWorkerCount` to `0` (single-threaded execution on the main thread, restored cleanly in `finally`) during the managed C# fallback around `Carto <= 1.0.18` exports on CS2 `1.7+`. Eliminates an intermittent `UnsafeParallelHashMapBase.AllocEntry` capacity race and `-3` (`SentinelLocked`) worker spinlock deadlock inside Carto's `CollectZoningTypesJob`.

## 0.1.5

- **Cities: Skylines II `1.7.0f1` Compatibility**: Updated target game version to `1.7.*`; added automatic managed C# job fallback around `Carto <= 1.0.18` export on CS2 `1.7+` to prevent native Burst struct-layout crashes; respected `CarLaneData.m_RestrictedCarTypes` for personal car lanes; prioritized running assembly web root over stale mod cache.
- **True-Elevation 3D Tunnels & Mountain Portals**: Renders road, rail, and pathway tunnels at true world elevation inside the shared 3D WebGL depth buffer so buried/mountain tunnels are naturally occluded beneath terrain instead of draping over mountain ridges, adds 3D concrete portals at mountain entrances, hides terrain-draped 2D tunnel lines/arrows/labels/polygons in 3D mode, and restores them in 2D and flat PNG exports.
- **Megacity Transit & Driving Routing Fixes**: Replaced the `O(N^2)` transit router with a unified sparse-graph TypedArray Dijkstra engine and added a latitude-corrected 100 m signal spatial grid (eliminating megacity transit OOM/hang/white screens and cutting worker init from ~47 s to < 1 s); deduplicated consecutive 2D-identical 3D slope vertices and prevented surface traffic lights from snapping onto underground tunnels so driving routes properly use tunnels.
- **Lower Export Peak Memory**: Switched `SubwayEntranceBuilder`, `RoadTurnExport`, and `RoadTrafficExport` to single-pass streaming `JsonTextReader` parsing and hardened file replacement and optional Carto/style guards.

## 0.1.4

- **3D Elevated Roads, Bridges & High-Detail 3D Mode**: Renders elevated highways, stacked interchanges, river bridges, rail/subway viaducts, and pedestrian overpasses in true 3D (smooth sloped decks, raised barriers, box-girder walls, undersides, and piers) using a shared-depth WebGL 3D layer — supporting both standard roads and **High-Detail Roads** (`Network_Boundary` 3D polygon decks) as well as 3D PNG exports.
- **Smooth Desktop Keyboard & Mouse Camera Controls**: Added zero-stutter `easeTo`-driven `W/A/S/D` (or Arrow keys) panning, `Q/E` tap (`±15°`) or continuous rotation in both 2D and 3D, `R/F` (or `PageUp`/`PageDown`) 3D pitch control, `Shift` speed boost, and CS2-style middle-mouse-button rotate/pitch dragging.
- **Compass & 75° 3D Pitch HUD**: Raised 3D max pitch to `75°` and added a compact Compass (click to reset North, drag to rotate) and 3D Pitch control (`▲`/`▼` click/hold or drag readout) above the zoom buttons.

## 0.1.3

- Initial independent release as **SKYLENS Atlas** (`SkylensAtlas.dll`, independent settings and `ModsData/SkylensAtlas` storage).
- **Real per-direction traffic congestion routing**: Exports `GeoJSON/Road_Traffic.json` directly from CS2's `LaneFlow` (`m_Duration` / `m_Distance`) and `CarLane.m_FlowOffset` weighted by `TimeSystem.normalizedTime`, replacing bidirectional volume heuristics with directional actual-speed-to-speed-limit flow ratios.
- **Exact intersection turn-restriction routing**: Exports `GeoJSON/Road_Turns.json` from CS2's ECS `PathNode` lane graph, honoring `CarLaneFlags.Forbidden` / `Unsafe`, highway median barriers, and blocking illegal mid-road U-turns at continuous degree-2 road joints.
- **3D city atlas & insights**: Exports 3D terrain (`GeoTIFF/Elevation.tif`), measured building mesh heights (`GeoJSON/Building_Heights.json`), subway station entrances (`GeoJSON/Subway_Station_Entrances.json`), district economy (`Economy/DistrictEconomy.json`), and city statistics (`Economy/CityStatistics.json`).
- **Enhanced web viewer & custom export directory**: Bundles the redesigned 3D/2D map viewer and adds in-game Options controls for choosing a custom snapshot export directory, opening the export folder directly in Explorer, or downloading the Windows / Android offline apps.
