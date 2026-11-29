# SKYLENS Atlas Release Notes

## 0.1.3

- Initial independent release as **SKYLENS Atlas** (`SkylensAtlas.dll`, independent settings and `ModsData/SkylensAtlas` storage).
- **Real per-direction traffic congestion routing**: Exports `GeoJSON/Road_Traffic.json` directly from CS2's `LaneFlow` (`m_Duration` / `m_Distance`) and `CarLane.m_FlowOffset` weighted by `TimeSystem.normalizedTime`, replacing bidirectional volume heuristics with directional actual-speed-to-speed-limit flow ratios.
- **Exact intersection turn-restriction routing**: Exports `GeoJSON/Road_Turns.json` from CS2's ECS `PathNode` lane graph, honoring `CarLaneFlags.Forbidden` / `Unsafe`, highway median barriers, and blocking illegal mid-road U-turns at continuous degree-2 road joints.
- **3D city atlas & insights**: Exports 3D terrain (`GeoTIFF/Elevation.tif`), measured building mesh heights (`GeoJSON/Building_Heights.json`), subway station entrances (`GeoJSON/Subway_Station_Entrances.json`), district economy (`Economy/DistrictEconomy.json`), and city statistics (`Economy/CityStatistics.json`).
- **Enhanced web viewer & custom export directory**: Bundles the redesigned 3D/2D map viewer and adds in-game Options controls for choosing a custom snapshot export directory, opening the export folder directly in Explorer, or downloading the Windows / Android offline apps.
