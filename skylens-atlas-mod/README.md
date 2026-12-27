# SKYLENS Atlas (Cities: Skylines II Mod)

Independent enhanced Cities: Skylines II map exporter & browser viewer derived from [SKYLENS MAPS](https://github.com/ganjanggejang/skylens-maps) (GPL-3.0-only). Developed with AI assistance (由 AI 辅助完成).

## Features

- Standalone one-click native ECS export (no Carto required, zero Burst jobs) + built-in local web server (`ModsData/SkylensAtlas/snapshots`)
- 3D terrain elevation & measured building heights
- Intersection turn-restriction export (`GeoJSON/Road_Turns.json`)
- Real per-direction CS2 `LaneFlow` traffic congestion export (`GeoJSON/Road_Traffic.json`)
- Subway station entrance generation (`GeoJSON/Subway_Station_Entrances.json`)
- District economy & city statistics (`Economy/DistrictEconomy.json`, `Economy/CityStatistics.json`)
- Direct Options shortcuts to open exported snapshots and download Windows / Android offline apps

## Changes in 0.3.0

- Export a short playthrough identifier when the game provides one. Snapshots without a reliable identifier can still be compared manually. The original game identifier is never written into a snapshot.

- Export the game’s moved-in population. Mapped home and district counts filter ineligible citizens. Unassigned residents can still cause a difference. The original Bureau figures are preserved.

- The mod remains **SKYLENS Atlas**. Its viewers are **SKYLENS Atlas Desktop** (Windows), **SKYLENS Atlas Mobile** (Android) and **SKYLENS Atlas Web**.
- Inspect the current snapshot under **Tools → Info**. The viewer reads the existing manifest, so the export format and file size are unchanged by this feature.

- Open **City data → Charts** for recorded time series, demographic breakdowns and district shares. Pick dates from the same city for additional trends. PNG export is available per chart.
- Draw a rectangular map extent or export a full view, choose a paper ratio and optional cartographic annotations. Rail diagrams use stop order to draw loop junctions when available.

- Enable **Also create ZIP** to create an archive alongside the full snapshot. **Use lightweight ZIP** skips terrain, depth and detailed surface polygons in the archive. The original folder retains the full data.
- The exporter stores snapshot-local stop IDs in `GeoJSON/POI_Location.json`. Passenger lines with at least two stops include `StopOrder` and `Cyclic` in `GeoJSON/Route_Centerline.json`. The map estimates two-way service when it cannot resolve the order.
- Open **Tools → View → City data** for directional traffic, district comparisons and city indicators. **Compare** offers snapshots opened in the same game session. Pick two dates from the same city.

## Syncing Web Assets

Before building or publishing after changing `skylens-desktop-source/app`:

```powershell
.\sync-web.ps1
```

## Building & Publishing to Paradox Mods

1. Make sure **Cities: Skylines II** and the **Paradox Mods Modding Toolchain** are installed, and you are signed in to Paradox Launcher.
2. Run a Release build or publish from a standard Windows PowerShell or Visual Studio:

```powershell
# First-time publish (creates a new ModId on Paradox Mods; AccessLevel starts as Private)
dotnet publish SkylensAtlas.csproj -c Release -p:PublishProfile=PublishNewMod

# After setting the assigned <ModId Value="..." /> in Properties/PublishConfiguration.xml:
dotnet publish SkylensAtlas.csproj -c Release -p:PublishProfile=PublishNewVersion
```

## License

Licensed under **GPL-3.0-only** (see `LICENSE.txt`, `COPYRIGHT.txt`, `Properties/THIRD_PARTY_NOTICES.txt`, and `Export/CSLModernMap-LICENSE.txt`).
