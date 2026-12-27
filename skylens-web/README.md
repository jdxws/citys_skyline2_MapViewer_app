# SKYLENS Atlas Web 0.3.0

首次体验可点击「体验示例城市」。海湾新城是一份约 33 KiB 的合成示例，首次下载需联网。地图导入和离线资源准备都完成后才会自动打开。

在手机或电脑浏览器中导入自己保存的城市快照。网页只请求程序资源，ZIP 由本地工作线程读取。导入后，服务工作线程按需解压所需图层，在同一设备上提供地图数据，无需在手机上启动服务器。

## 玩家使用

1. 在游戏中启用 SKYLENS Atlas，在导出设置勾选「同时生成 ZIP」。希望缩小文件时，再勾选「使用轻量 ZIP」。点击导出，完成后打开导出目录。已有完整快照不需要重新导出。
2. 将 ZIP 保存到手机的文件管理器，使用系统浏览器打开已部署的网站。希望使用桌面图标时，建议先将网站添加到主屏幕，再从该图标进入并导入。
3. 首次打开时，深绿色卡片会显示离线资源的下载进度和已用时间。这时就能点击「导入地图」选择 ZIP，也可以在电脑上把 ZIP 拖进地图库。看到「导入成功」和「可离线使用」后，点击城市打开地图。首次浏览会根据路网生成缩略图。使用「地图库」返回，可以搜索、置顶、重命名、继续浏览或删除地图。
4. 用地图工具栏的「导出」选择地铁示意图，可设置标题、画布、主题和图例。手机建议先选 1024 或 2048 像素。浏览器通过下载方式保存图片。

下载进度按已缓存的网页文件数计算，各文件大小不同，最后几个文件可能要多等一会儿。ZIP 校验进度按本机已处理的解压数据量计算。若提示「离线资源未就绪」，请检查网络或可用空间，等本次导入结束后再点「重新加载」。已保存的地图会保留，无需清理网站数据。

## 试用 Beta.1

- 概览和明细使用同一个全市人口值。分区只统计可以定位到该区建筑的居民。旧地图需用新模组重新导出才能更新分区统计。

- 在「工具 → 快照」查看版本、编号、生成时间及图层清单。轻量包会标明原快照编号。
- 首次加载会检查离线缓存是否可读。若浏览器无法读回已写入的缓存，应用会改用独立的 IndexedDB 数据库保存网页资源。更新时只清理旧版网页资源，保留本地地图库。
- 需要长期保存地图时，使用普通窗口。关闭无痕窗口后，浏览器可能清除本地数据。

- 在「工具 → 显示 → 城市数据 → 图表」切换趋势、人口结构与分区占比。可以保存独立的 PNG。趋势只绘制有两个或更多不同观测时间的指标。点击「选快照」手动勾选同一座城市的其他快照即可查看多期变化。缺失值不会当作零。
- 在「导出图片」选择「框选矩形区域」，拖动后确认范围，再选择比例、标题、底色和图例等选项。手机建议从 1024 或 2048 像素开始。透明背景不会移除地形或水体。

- 在「工具 → 显示」选择「流畅」，先看路网。建筑会在放大至 14 级、搜索或切换 3D 时加载。手机上可拖动工具面板的上沿。
- 在「工具 → 图层」选择深色底图，在「工具 → 地点」试用地图测距、标记、收藏和备注。标记和浏览位置保存在当前浏览器，原始 ZIP 不会改变。
- 设置起终点后，在路线规划中比较「高速优先」与「减少转弯」。公交结果会说明是否使用导出的站序。旧图缺少站序时会按双向估算，使用新版模组重新导出可获得站序数据。
- 在「工具 → 显示 → 城市数据」打开「路况」，点击排名中的路段定位。要看同一城市的变化，先导入两个时期的快照，打开较新的一份，在「对比」中选择较早的快照。同一快照的完整版和轻量版只算一个时期。

## 快照兼容性

| 格式 | 支持内容 |
| --- | --- |
| 旧版完整快照 ZIP | 直接导入。缺少新增数据时，对应功能不显示或使用旧版计算方式 |
| 标准 ZIP | 完整快照，保留原始栅格、完整分区和高精度道路面 |
| 轻量 ZIP | 保留水域轮廓、建筑高度、路网、公交、路况、导航、统计及分区汇总。省去两张栅格与分区、道路面的逐个多边形，使用 0.3.0 或更高版本打开 |
| 原始 exported_files | 先用 Windows 客户端整理，再从地图库压缩完整快照 |

每个 ZIP 放一个快照。根目录或其子目录中需要有同级的 `manifest.json`、`GeoJSON/` 和 `water-mask.png`。使用普通未加密 ZIP，支持 Store 和 Deflate，暂不支持分卷及 ZIP64。浏览器导入限制为压缩包 1 GiB、单个所需文件 768 MiB、所需文件解压后合计 2 GiB、最多 4096 个条目。实际可用上限还取决于设备内存与浏览器配额。

同一份快照的标准包和轻量包在地图库中共用一张卡片，可直接切换。名称、浏览位置和删除操作按版本独立保存。可以用原始快照编号搜索任一版本。导入会逐项检查查看器使用的文件，遇到损坏的文件会提示其路径。完整的原始快照目录不会因轻量打包而改变。请保留原始 ZIP。清理网站数据、浏览器回收存储、更换浏览器、切换站点域名或端口都可能需要重新导入。离线缓存完成后，在原有入口访问。升级时先关闭所有旧页面，再打开网站。

## 构建和预览

使用 Node.js 22.13+ 或 24。先在仓库根目录执行以下命令。

```powershell
npm --prefix skylens-desktop-source ci
npm --prefix skylens-desktop-source run build:pwa
node skylens-web/preview.mjs
```

Windows 本机已构建时也可双击 `preview.cmd`，浏览器打开 [本地预览](http://127.0.0.1:43830/)。预览服务只监听本机，用 Ctrl+C 结束。直接双击 HTML 无法注册离线服务。端口被占用可运行 `node skylens-web/preview.mjs 43831`。

## 部署

仅发布 `skylens-web/build/` **内部的静态文件**，支持部署在独立域名或子路径。ZIP 部署包根目录已包含 index.html 和 sw.js。不要把游戏导出、私有地图库或源码目录上传到网站。使用 HTTPS，确保 .js 与 .mjs 均以 JavaScript 类型返回，sw.js 可更新，避免把缺失资源重定向到首页。浏览器需支持 WebGL 2、IndexedDB、Streams 和 Service Worker。

构建脚本复用 Android 内置的响应式界面、地图核心和导出模块。修改共用导出代码后，先运行 `npm --prefix skylens-desktop-source run build:export` 更新内置资源，再运行 `build:pwa`。更新资源时缓存版本自动变化，地图库单独保存在 IndexedDB。程序提供中文地图库，地图沿用中、英、韩语言选择。

## English

**Tools → Info** shows the snapshot ID, source, timestamp and available layers. Use a regular browser profile for long-term storage. The offline app verifies cache writes and can use a separate IndexedDB store for app resources.

Open a hosted HTTPS build in your browser and choose **导入地图** to import one prepared snapshot ZIP. All map data stays in this browser. You can import a ZIP while the page downloads offline resources. The download percentage counts cached files. ZIP verification tracks the volume of local data checked. Wait for **可离线使用** before disconnecting. Keep the original ZIP as a backup. Install to the home screen before importing if you intend to use standalone mode.

In dev.5, try **Tools → View** for performance settings and city data. Open **Layers** to change the basemap or **Places** to measure and save pins. Compare driving preferences after selecting a destination. Transit directions depend on exported stop order. For historical changes, import two different dates from the same city, open the newer snapshot, then use **City data → Compare** to select the older one.

The optional **Also create ZIP** setting creates a file next to the complete snapshot. **Use lightweight ZIP** omits terrain, water depth, road surface polygons and individual zoning polygons. It retains the water mask and zoning totals. Lightweight files require a 0.3.0 viewer. Existing complete snapshots still work.

Run the commands above and publish only the contents of `skylens-web/build/`. Serve JavaScript modules with the correct MIME type and deploy under HTTPS. Local preview uses loopback only.
