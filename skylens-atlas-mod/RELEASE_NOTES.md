# SKYLENS Atlas Release Notes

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
