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
