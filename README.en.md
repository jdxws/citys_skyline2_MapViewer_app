<p align="center">
  <img src="skylens-desktop-source/assets/icon.png" width="128" height="128" alt="SKYLENS Atlas">
</p>

<h1 align="center">SKYLENS Atlas</h1>

[简体中文](README.md) | [English](README.en.md)

<p align="center">
  Explore your Cities: Skylines II city map offline, outside the game
</p>

<p align="center">
  Windows x64 · Android 8.0+ · Web / PWA · GPL-3.0-only
</p>

---

## Overview

**SKYLENS Atlas** is an offline map viewer for **Cities: Skylines II**, built on [SKYLENS MAPS](https://github.com/ganjanggejang/skylens-maps). It provides Windows, Android and browser clients for exploring city snapshots, inspecting buildings and roads, viewing city statistics, and trying experimental route planning.

> **Note:** This project is developed with AI assistance.

Windows and Android include the map viewer. The web version downloads offline resources on first use. Once ready, you can reopen imported maps offline in the same browser. Snapshots from SKYLENS Atlas and SKYLENS MAPS stay on your device.

Use it to examine road networks, explore transit connections, compare district population and land use, or show your city on a phone. A snapshot represents **the city at the time of export**: export and import again to see later changes. The viewer cannot open game saves directly, edit your city, or write changes back to the game.

**First steps: download a client → export a snapshot from the game → import it → open the map.**

## What's new in v0.3.0

- Open Tools → City data → Areas to color districts by up to seven indicators. Enable Districts and Map legend when exporting a map to include the scale and units.
- Measure a path to see its terrain profile. Grade uses at least eight continuous metres of elevation data. Missing or too-short measurements display a dash. Ground slope may differ from a bridge deck or tunnel.
- New snapshots can use the city name and a short playthrough identifier for comparisons. Legacy name matches remain suggestions. Desktop preserves custom names and groups full and lite editions.
- Try Harborview on the Web. After setup, imported maps work offline.

The **SKYLENS Atlas** mod now shares its name and icon with **SKYLENS Atlas Desktop** for Windows, **SKYLENS Atlas Mobile** for Android and **SKYLENS Atlas Web**. Desktop keeps the original library path and Android keeps its application ID.

Open **Tools → Info** to check the snapshot ID, creation date, feature counts and listed layers. Lite snapshots also show their source ID. This page reads existing metadata and adds no files to exports. See the [compatibility test report in Chinese](docs/v0.3.0-beta-测试报告.md).

The local build is v0.3.0. Check [Releases](https://github.com/jdxws/citys_skyline2_MapViewer_app/releases) for published packages. Existing full snapshots open directly. To plan journeys using the game's stop order, export once with the updated mod.

| Version | Where to start | What to try |
| --- | --- | --- |
| Beta.1 | City data → Overview / More | Both pages show the same city population, alongside distinct district and Bureau figures. |
| Beta | Library / Tools → Info | Search and sort maps on Windows and Android. The web app verifies offline cache writes. Android Back dismisses the current tool, ruler or dashboard first. |
| dev.2 | Tools → View | Select Smooth, Balanced or Quality. Smooth draws roads first and loads buildings at zoom 14, when searching or in 3D. Drag the bottom panel on phones to resize it. |
| dev.3 | Tools → Layers / Places | Switch between Standard, Simple and Dark basemaps, toggle layers, inspect roads and buildings, add notes to pins, save favorites or measure a path. Pins and camera positions stay on this device per snapshot. |
| dev.4 | Route planning | Compare driving routes, see traffic along the way and check highway distance, turns and estimated delay. Transit results indicate whether the direction follows the game's stop order. |
| dev.5 | Tools → View → City data | Review population, economy, finances, employment and education. Tap a slow road in Traffic to locate it. Use Areas to compare districts, Compare to see changes over time and More for the original tables. |
| dev.6 | City data → Charts / Export | Explore time series, population structure and district shares. Save chart PNGs, draw a map extent or customize the print layout. |

**Trends and shares**

- In **Tools → View → City data → Charts**, open **Trends** for measured treasury balances and completed-year GDP. Forecasts and partial years stay out of the series.
- Use **Dates** to add snapshots of the same city. The viewer plots population, unemployment, GDP, city finances and other metrics only if two distinct dates have values. Use export time if older snapshots lack game time. Drag the slider to inspect observations. Unemployment changes use percentage points.
- **People** shows age, education and employment breakdowns. **Districts** ranks shares of residents, GDP, tax revenue, businesses, water, power and other totals. Only reporting districts contribute to the denominator. Individual charts can be saved as PNG.

**Compare two dates in the same city**

Import both snapshots and open the newer one. Under **City data → Compare**, select the older snapshot as the baseline. Older exports lack a stable city ID, so check the city manually. The in-game viewer lists snapshots opened during the current game session. Change is the current value minus the baseline. Unemployment changes use percentage points. Dashes indicate missing values.

**City population** is the same in Overview and More. New snapshots use the game's moved-in population. Older snapshots fall back to the sum of all four age groups.

**District residents** counts eligible residents associated with a building in a district. New exports exclude tourists, external commuters and deceased citizens. Citizens without a mapped home or district can still cause a difference. District density and mean age use the mapped population.

City GDP per capita divides the sum of district GDP by city population. District GDP per capita requires a unique name match, the new counting rules and a positive resident count. **More → Bureau of Statistics** retains the original population and per-capita figures.

Existing maps remain readable. To refresh district counts, export again with Beta.1 or later and import the new snapshot. Previous exports lack individual resident flags. Comparisons omit district resident changes between counting methods, and trends only use comparable counts.

Traffic averages use the length of each observed travel direction as its weight and exclude missing speeds.

## Web viewer and portable snapshots (dev.1+)

The web library groups the full and lightweight versions of each snapshot on one card. Each version keeps its own name and camera and can be removed independently.

See [SKYLENS Atlas Web setup and usage](skylens-web/README.md) for local preview, hosting and offline use.

- Enable **Also create ZIP** for background compression. Both ZIP options start off. The full snapshot folder is always preserved.
- **Use lightweight ZIP** omits the two rasters and detailed road and zoning polygons. The water mask, 3D buildings, traffic, navigation and zoning totals remain available. Use viewer 0.3.0 or later. Choose a full ZIP for terrain and contours.
- Import an older complete snapshot ZIP or a new archive in the browser library. Keep the original file in case the browser clears its local storage.
- Metro diagrams support custom titles, light or dark themes, fitted output, interchange and terminus markers, and station counts. An optional backdrop uses the existing water mask and elevation data. It follows the schematic station layout and is not to scale.

## Upstream project and documentation

This project builds on [ganjanggejang/skylens-maps (SKYLENS MAPS)](https://github.com/ganjanggejang/skylens-maps), reusing its map frontend and city data format. It adds Windows and Android clients and the extensions described below. Thanks to the original author for the map rendering and export foundation.

**For map export instructions, installation of the original mods, and use of the browser-only application, please refer to the [upstream README](https://github.com/ganjanggejang/skylens-maps#readme).**

- **Exporting in the game and opening the browser map:** upstream's “Install and use” section explains how to enable Carto and SKYLENS MAPS, export a city, and open its map. Follow the instructions for your installed mod version.
- **Using the browser-only application:** see “Map features” for the original map controls, object details, search, and route planning.
- **Running the browser application locally:** see “Develop locally” for prerequisites, export preparation, and startup commands. The two source directories in this repository contain the Windows and Android clients.

The local map server launched by the upstream game mod depends on the game and mod remaining active. This viewer imports exported snapshots so you can browse them after closing the game. Features may differ between upstream releases and this project's clients; consult the documentation for the version you use.

## Features

- **Offline map browsing:** explore your city without launching the game.
- **Snapshot import:** import snapshot ZIPs and prepared folders; Windows also supports raw export directories.
- **Map library:** import, open, rename, and delete maps. Imports create copies and do not modify the original files.
- **Interface languages:** Simplified Chinese, Korean, and English. The initial language is Simplified Chinese; change it in the sidebar.
- **Map layers:** control buildings, roads, railways, paths, waterways, districts, and transit layers for buses, trains, trams, subways, ships, and ferries.
- **Building details:** inspect exported fields such as residents, households, employees, age, gender ratio, and wages, when available.
- **Road details:** click road centerlines to inspect width, traffic volume, road category, and other properties.
- **One-way arrows:** road direction arrows appear at suitable zoom levels.
- **Public facility icons:** identify parking, schools, police, fire stations, healthcare, parks, utilities, and other facilities.
- **City statistics:** compare citywide and district data, including residents, households, employees, companies, average age, gender ratio, profits, wages, area, and population density.
- **Land-use statistics:** calculate residential, commercial, office, and industrial areas on demand instead of reading all large datasets when opening a map.
- **Driving routes:** compare fastest, shortest-distance, and avoid-congestion options. Development builds also offer Prefer highways and Fewer turns. With **SKYLENS Atlas** snapshots (`Road_Turns.json` and `Road_Traffic.json`), routes respect CS2 intersection lane connections, forbidden/unsafe turns, mid-road U-turn restrictions, and per-direction actual-speed traffic congestion (older snapshots fall back to road `Volume`).
- **Experimental transit routes:** compare least-walking, fewest-transfer, and shortest-time options across buses, trains, trams, subways, ships, and ferries.
- **Subway entrances:** build an entrance index during import and consider access walking, station walking, transit segments, and total estimated time.
- **Detailed road geometry:** load road surface outlines on demand to reduce initial loading time and memory use.
- **Shared snapshot format:** import the same prepared snapshot ZIP on Windows and Android.
- **Map image export:** export square PNG maps on both clients, with controls for resolution, extent, layers, labels, legends, and individual transit lines.
- **Subway diagram export:** choose lines, station labels, legends, and layout quality, then save a fitted or square PNG or SVG diagram.

## Screenshots

| 3D Terrain & Measured Building Heights | 2D City Map Overview |
| --- | --- |
| ![3D Terrain & Measured Building Heights](skylens-atlas-mod/Properties/Screenshots/01-3d-terrain-buildings.jpg) | ![2D City Map Overview](skylens-atlas-mod/Properties/Screenshots/02-map-overview.jpg) |

| Public Transit Layers | City Statistics Dashboard |
| --- | --- |
| ![Public Transit Layers](skylens-atlas-mod/Properties/Screenshots/03-transit-lines.jpg) | ![City Statistics Dashboard](skylens-atlas-mod/Properties/Screenshots/04-city-statistics.jpg) |

| Driving Route Planning (Turn & Congestion Aware) | Public Transit Transfer Routing |
| --- | --- |
| ![Driving Route Planning](skylens-atlas-mod/Properties/Screenshots/05-driving-routing.jpg) | ![Public Transit Transfer Routing](skylens-atlas-mod/Properties/Screenshots/06-transit-routing.jpg) |

## Download and installation

Download packages from **[Releases](https://github.com/jdxws/citys_skyline2_MapViewer_app/releases)**. They are distributed separately from the Windows and Android source directories.

| Platform | Download | Description |
| --- | --- | --- |
| Windows installer | [Setup.exe](https://github.com/jdxws/citys_skyline2_MapViewer_app/releases/download/v0.2.2/SKYLENS.Desktop-0.2.2-Setup.exe) | v0.2.2 installation wizard with a choice of installation directory |
| Windows without installation | [Portable.exe](https://github.com/jdxws/citys_skyline2_MapViewer_app/releases/download/v0.2.2/SKYLENS.Desktop-0.2.2-Portable.exe) | v0.2.2 portable executable; launch directly |
| Android | [APK](https://github.com/jdxws/citys_skyline2_MapViewer_app/releases/download/v0.2.2/SKYLENS-Android-0.2.2.apk) | v0.2.2, Android 8.0+ |
| CS2 Companion Mod | [Paradox Mods #170099](https://mods.paradoxplaza.com/mods/170099/Windows) | SKYLENS Atlas v0.2.2 (standalone native exporter — **no Carto required**, CS2 1.7.*) |

### Windows

1. Recommended: download `Setup.exe`, complete the installation wizard, and launch the app from its shortcut.
2. Alternatively, download and run `Portable.exe` without installing. Maps and settings are still stored in the current Windows user's application data directory.
3. If SmartScreen appears, check the download source. The current packaging configuration does not enable code signing, so Windows may show an unknown publisher.

Supports 64-bit Windows 10/11. Release packages include Electron and the files needed to run the application; users do not need Node.js.

### Android

1. Download the APK.
2. Allow the browser or file manager you are using to install unknown apps in Android's settings.
3. Open the APK to install it.

Requires Android 8.0 (API 26) or later. Builds with the same signing certificate can update in place. Keep your original snapshot ZIPs before upgrading; uninstalling clears the application's map library.

**[What’s new in v0.2.2](https://github.com/jdxws/citys_skyline2_MapViewer_app/releases/tag/v0.2.2)** Follow export progress, inspect traffic in both directions and include it in map exports. Fixes cover turns, building heights and district profit totals. Older snapshots remain readable. Optional high precision preserves fractional elevation and water depth, adding about 40 MiB to the uncompressed rasters. Compact export remains the default.

**Older-version upgrade notice:** v0.1.1 – v0.1.6 use a different signing certificate from v0.1.0 and cannot update v0.1.0 in place. Back up your original snapshot ZIPs and any maps you need before uninstalling the old app, installing the new version, and importing snapshots again. Uninstalling clears the application's map library.

## Prepare city data

Export a city snapshot from the game before opening it in the viewer:

1. Install and enable the companion **[SKYLENS Atlas](https://mods.paradoxplaza.com/mods/170099/Windows)** mod (Paradox Mods ID `170099`; standalone as of v0.2.0 with no Carto required; recommended for 3D terrain, measured building heights, turn restrictions, per-direction traffic congestion, and custom export folders) or the original **SKYLENS MAPS** mod in Cities: Skylines II.
2. Export a city snapshot from the mod's Options menu.
3. Locate the exported ZIP, `exported_files` folder, custom export folder, or the snapshot under `ModsData/SkylensAtlas/snapshots/<id>` or `ModsData/CityMap/snapshots/<id>`.
4. Transfer the ZIP or folder to the target device.

Windows can prepare raw `exported_files` automatically. Android accepts prepared snapshots only. Import raw exports on Windows first, then ZIP the prepared snapshot from the Windows map library and transfer it to your phone.

Find the snapshot folder containing `GeoJSON/`, `manifest.json`, and `water-mask.png` at the same level, and ZIP that folder. Do not ZIP only `GeoJSON/` or transfer the entire application directory. Your city data is not included in the APK and must be transferred and imported separately.

## Quick start

### Windows

1. Open SKYLENS Atlas Desktop (formerly SKYLENS Desktop).
2. Choose “Select ZIP…” or “Select folder…”, or drag the snapshot into the window.
3. Wait for the import to finish.
4. Open the map from your library.

The default library remains in the following folder. If you changed it, check the path at the bottom of the window.

```text
%APPDATA%\SKYLENS Desktop\library
```

### Android

1. Open SKYLENS Atlas Mobile.
2. Choose “Select ZIP…” or “Select folder…”.
3. Wait for the import to finish. Large snapshots may take longer; keep the screen awake.
4. Open the map from your library.

On Android 11 and later, the system folder picker restricts selecting storage roots such as Downloads and directories such as `Android/data`. Select a suitable subfolder or import a ZIP instead.

### Supported import formats

| Content | Windows | Android |
| --- | --- | --- |
| Prepared snapshot ZIP | Supported | Supported |
| Prepared snapshot folder | Supported | Supported |
| A folder structure containing `dist/data` | Supported | Supported |
| `ModsData/SkylensAtlas/snapshots/<id>` or `ModsData/CityMap/snapshots/<id>` | Supported | Supported when already prepared |
| Raw `exported_files` | Supported; prepared automatically | Not supported |
| A folder containing multiple snapshots | Supported | Supported; batch import |

A prepared snapshot normally contains:

```text
GeoJSON/
manifest.json
water-mask.png
```

When present, `Network_Boundary.json` is retained for the optional detailed-road layer. Other map features can still be used with centerline data alone.

## Map controls

- Drag to pan; use the mouse wheel or pinch gestures to zoom. On desktop, use **`W/A/S/D`** (or arrow keys) to pan smoothly, **`Q/E`** to tap-rotate or continuously rotate in both 2D and 3D, **`Shift`** to boost speed, and **right-click or middle-click drag** to rotate and adjust 3D pitch.
- Use the bottom-right **Compass** (click to reset North, drag to rotate) and **3D Pitch controls** (`R/F`, `PageUp/PageDown`, button click/hold, or drag the pitch readout from `0°` to `75°`).
- Click buildings, transit stops, or road centerlines to inspect their properties.
- Use the sidebar's layer controls to show or hide map elements.
- Use the transit controls to filter transport modes and lines. Selecting a line highlights its route and stops.
- Open city statistics from the map tools to view citywide totals and calculate district land-use areas on demand.
- Detailed roads display road surface outlines. Click the centerlines to inspect properties such as width and traffic volume.
- On Android, tap the bottom sidebar handle to toggle it, drag up to expand, or drag down to collapse. You can still move the map while the sidebar is expanded.

## Export maps and subway diagrams

Select **Export** on the map, generate a preview, then save it through the system file picker or the browser download.

- **City maps** support the current view, the entire road network, a 3D perspective or a rectangle drawn by touch or mouse. A 2D export fits the selection with north at the top.
- **Page layout** offers square, 4:3, 16:9, 9:16, landscape and portrait A4, and a custom map aspect ratio. Choose a solid or transparent base and optional title, north arrow, scale bar, legend and local export time. Terrain, water and other selected layers remain visible on transparent paper.
- **Rail diagrams** support fitted or preset canvases, light and dark themes, PNG and SVG. They use exported stop order to draw a return to the same junction, with a geometric fallback for older data. Distances are schematic.
- **Resolution** uses the long edge, from 256 to 8192 pixels. Mobile PNGs are capped at 4096, or 2048 if reported device memory is at most 4 GB. Actual limits depend on GPU and available memory.

**Generation time depends on resolution, city data size, enabled layers, line and station counts, layout quality, and the device's CPU, GPU, memory, and WebView performance.** Phones usually take longer; start with 1024 or 2048 pixels and standard layout quality. Higher resolutions increase memory use and processing time: doubling the side length quadruples the pixel count. Subway SVG avoids PNG rasterization and encoding, but still requires layout computation. See the [image export guide (Chinese)](skylens-desktop-source/docs/MAP-EXPORT.md) for detailed options and limitations.

## 3D maps and GDP

Enhanced snapshots with `Elevation.tif` or `Building_Heights.json` show a **3D map** button. The camera eases between the two views and switches immediately when reduced motion is enabled. Terrain follows the exported elevation model, matched footprints are extruded using measured building heights in the 2D category palette, elevated highways, interchanges, river bridges, rail/subway viaducts, and pedestrian overpasses render in true 3D with barriers, box-girders, and bridge piers, and tunnels render at true world elevation beneath terrain with mountain portal hoods — supporting both standard roads and **High-Detail Roads** (`Network_Boundary` 3D polygons) as well as 3D PNG exports. Large sites such as airports may use the outline of the entire site.

For snapshots with elevation data, the independent **Terrain** layer shows elevation colors, shaded relief, and contour lines at 25 m intervals, or 100 m when zoomed out. Enable the layer to include it in an image export. The export dialog also supports saving the current 3D view as a PNG.

Snapshots with Bureau of Statistics GDP data show the game year, observed days, year-to-date totals, annual forecasts, and available annual history in City Statistics. The forecast changes as more samples arrive. Select a district to browse its exported population and land, economy and tax, and industry and service indicators. Older snapshots retain the 2D map and their original statistics.

## Route planning

Set an origin and a destination to calculate driving and public transit routes.

> **Route planning results are for reference only; check snapshot compatibility and known limitations.** Enhanced snapshots exported by **SKYLENS Atlas** include `Road_Turns.json` and `Road_Traffic.json`, allowing driving routes to follow CS2 intersection turn restrictions (including forbidden/unsafe turns, medians, and blocking illegal mid-road U-turns) and per-direction traffic congestion. Snapshots without `Road_Turns.json` cannot enforce intersection turning restrictions. From dev.4, transit routing follows exported stop order when available. If stops cannot be matched, the viewer flags the direction as an estimate and assumes two-way service.

Select a building or facility and set it as the origin in its details panel. Select another object and set it as the destination, then view the route-planning results. If no route is found, try two locations near connected roads or transit stops.

### Driving

- **Fastest:** estimates travel time using per-direction congestion speed ratios from `Road_Traffic.json` (when present, otherwise falling back to `Volume`), road speed limits, and traffic-signal nodes.
- **Shortest distance:** prioritizes a shorter total distance.
- **Avoid congestion:** increases the cost of genuinely congested travel directions (falling back to high-`Volume` segments on older snapshots) without penalizing busy free-flowing highways.
- **Prefer highways (dev.4+)** favors highway segments when selecting a route.
- **Fewer turns (dev.4+)** favors making fewer turns on trips of similar duration.

Several preferences can produce the same path. These two preferences affect route selection only. The displayed time still uses traffic from the snapshot.

### Public transit

- **Shortest time:** prioritizes total estimated travel time.
- **Least walking:** prioritizes less walking.
- **Fewest transfers:** prioritizes fewer transfers.

Supported modes include buses, trams, subways, trains, ships, and ferries. Subway access connects the origin to a nearby usable entrance and adds a fixed station-walking allowance; the reverse process is used at the destination. Stop dwell times are included according to transport mode. From dev.4, each transfer includes a one-minute allowance. Actual waits depend on service frequency.

## Build from source

See the [web guide](skylens-web/README.md) to build and preview the browser version. After editing the shared map interface, run `npm run build:export` in the desktop project to update Windows and Android assets. For the browser version, follow with `npm run build:pwa`. Before building the game mod, run `.\sync-web.ps1` in `skylens-atlas-mod` to convert the web modules to the format the game expects.

### Prerequisites

- Windows 10/11 x64
- Node.js 20 or later
- JDK 17 or later
- Android SDK 34
- Optional: Android Studio

### Windows desktop

```powershell
cd skylens-desktop-source
npm install
npm test
npm start
```

This launches the Electron development application.

Build a ZIP distribution:

```powershell
npm run dist:zip
```

Build the installer and portable executable:

```powershell
npm run dist
```

The current development build produces two files by default.

```text
skylens-desktop-source/release/
  SKYLENS Atlas Desktop-0.3.0-Setup.exe
  SKYLENS Atlas Desktop-0.3.0-Portable.exe
```

The installer uses a wizard, allows changing the installation directory, and defaults to installing for the current user. The first build needs an internet connection to download npm dependencies, Electron, and NSIS tools. A successful build should still be followed by installation, launch, and uninstall checks. Additional packaging instructions are available in the [Chinese publishing guide](docs/发布与Windows安装包.md).

### Android

Build a debug APK:

```powershell
cd skylens-mobile-android-source
.\gradlew.bat :app:assembleDebug
```

Output:

```text
skylens-mobile-android-source/app/build/outputs/apk/debug/app-debug.apk
```

Install on a connected device with USB debugging enabled:

```powershell
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

Alternatively, open `skylens-mobile-android-source` in Android Studio, wait for Gradle Sync, and run on a device or use the APK build menu.

The debug build uses a debug signing key for testing. Configure your own release keystore before producing a signed release build.

### Tests

Run the desktop tests with `npm test` from `skylens-desktop-source`. The Android Java core self-tests additionally require `org.json`; see the [Android README (Chinese)](skylens-mobile-android-source/README.md) for commands.

## How it works

### Windows

Electron starts a local server for each map window, listening only on `127.0.0.1`. It serves the bundled map frontend, `session.json`, and the selected snapshot.

### Android

WebView loads the virtual origin `https://appassets.androidplatform.net/`. Frontend resources come from APK assets; a local `MapRouter` intercepts requests and supplies `session.json` and snapshot files. Nonlocal requests are rejected.

Both platforms reuse the SKYLENS MAPS frontend with a local map library, offline routing, statistics panels, and road/building enhancements.

## Data and privacy

- Maps and snapshots are stored locally.
- The application does not upload city data, require an account, or depend on online map services.
- The Windows HTTP server listens only on `127.0.0.1`.
- Android map resources are served by the local request interceptor.
- Back up any snapshots you want to keep before removing the application.

## Repository layout

```text
.
├─ skylens-web/                    Offline web viewer, browser library and build scripts
├─ skylens-atlas-mod/              SKYLENS Atlas CS2 mod source (enhanced snapshots & local server)
├─ skylens-desktop-source/         Windows / Electron source
│  ├─ app/                         Bundled map frontend
│  ├─ scripts/                     Frontend build and feature patches
│  ├─ src/                         Electron main process and import logic
│  └─ test/                        Node.js tests
├─ skylens-mobile-android-source/  Android source
│  ├─ app/src/main/assets/web/     Bundled map frontend
│  ├─ app/src/main/java/           Native Java client and core logic
│  └─ tools/                       Core self-tests and frontend patches
├─ docs/                           Screenshots and documentation
├─ README.en.md                    English documentation
└─ README.md                       Chinese documentation
```

Local maps, exports, dependencies, build outputs, and installation packages are excluded from source commits. Download application packages from Releases.

## Known limitations

- Snapshots must come from a compatible SKYLENS MAPS export workflow.
- Large cities may require substantial memory, especially with detailed roads enabled or during land-use calculations.
- The detailed road surface layer is visual only; use road centerlines for property selection.
- Travel times are estimates based on road speeds, traffic volume, signal nodes, and fixed stop-time assumptions.
- **Limited turning-restriction recognition on legacy snapshots:** export with **SKYLENS Atlas** (`Road_Turns.json`) to enforce intersection turn rules and block illegal mid-road U-turns; older snapshots without this file may still include turns across solid markings.
- **Transit direction depends on the snapshot.** The updated mod records `StopId` on stops and `StopOrder` and `Cyclic` on passenger lines. With older data or incomplete matches, the viewer infers stops from geometry and assumes two-way service. Double-check directions and transfers on one-way and circular lines.
- Android device memory and WebView versions affect loading speed and the largest usable snapshot size.
- Compatibility with future game or mod versions is not guaranteed.

## FAQ

### Why can't Android import raw `exported_files`?

Android does not include the raw-export preparation workflow. Import the raw folder on Windows first, then ZIP the prepared snapshot from the map library and transfer it to your phone.

### Why does enabling detailed roads take time?

The layer reads additional road-surface data and uses more memory. Large cities may take several seconds or longer to load it for the first time.

### Why doesn't clicking a road surface show its properties?

The detailed surface layer is for display only. Click the road centerline, or disable the detailed layer, to inspect width, traffic volume, and road category.

### Why can't transit routing find a route?

Check that the snapshot includes transit routes and stops, walking connections are usable, and the subway entrance index was generated. Missing fields in different snapshot versions can affect results.

## Acknowledgments

- Original map frontend and project: [ganjanggejang/skylens-maps](https://github.com/ganjanggejang/skylens-maps)
- Map rendering: [MapLibre GL JS](https://maplibre.org/)
- Game names and trademarks belong to their respective owners.

## License

This project is licensed under GPL-3.0-only; see [LICENSE.txt](LICENSE.txt). Third-party component licenses are listed in `THIRD_PARTY_NOTICES.txt` in each client directory.

---

Issues, suggestions, and pull requests are welcome on GitHub.
