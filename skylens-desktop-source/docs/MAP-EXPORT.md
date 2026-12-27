# 地图图片与地铁线路导出

Windows、Android、模组网页及独立网页版均提供「导出图片」工具。

1. 选择城市地图或地铁线路示意图。长边支持 256–8192 像素。移动端 PNG 上限为 4096 像素，报告内存不超过 4 GB 时为 2048 像素。A4 代表宽高比，实际打印精度取决于输出尺寸。
2. 城市地图支持当前视野、全城道路、当前 3D 视角和框选矩形。选择「框选矩形区域 → 在地图上框选」，拖动鼠标或手指画框后确认。也可以用方向键移动，按住 Shift 加方向键更改大小。2D 结果以正北朝上完整包含范围，画幅比例不同时可能带出周边内容。
3. 选择 1:1、4:3、16:9、9:16、A4 横竖版或自定义宽高比。可添加标题、指北针、比例尺、图例和导出时间。比例尺按中心附近的地图距离估算，透视图其他位置比例不同。选择透明 PNG 时，地形、水体等填充图层仍会绘制，可按需取消勾选。
4. 地铁示意图提供自适应和预设画幅、晴昼和夜行主题、PNG 和 SVG。可选线路、站名、图例、质量、种子和地形水系底图。新版优先按站序连接，旧图按几何识别。同名站按一个站展示。双圈是换乘，方框是终点，换乘站优先使用双圈。底图和站距只作示意。
5. 点击「生成预览」后检查图片，再点击「保存图片」。修改选项将清除预览。Windows 和 Android 使用系统保存窗口，网页版通过浏览器下载。手机建议先选 1024 或 2048 像素。

在「城市数据 → 图表」里，点击图表下方的「保存 PNG」可单独导出图表。趋势曲线只包含有时间和观测值的记录。要查看多个时期，请通过「选快照」手动选择同一城市的不同快照。

## 构建与维护

共享代码在 `web-export/`。运行 `npm run build:export` 会更新桌面网页和 Android 内置网页，并从现有 CLI 生成无 Node 依赖的 `export/metro-core.mjs`。请修改原始 CLI，勿直接编辑生成的内核。

脚本会在现有地图包初始化处接入 `window.skylensMap`。重复运行不会重复注入；如果网页包升级导致接入位置改变，会给出错误，需要更新接入点。`build:web` 已接入桌面导出资源安装；替换 Android 网页资源后也需要重新运行 `build:export`。

生成较慢的地铁布局运行在独立 Web Worker 内，取消时终止线程。普通地图使用独立的 MapLibre 画布，保留浏览窗口的状态，按最终分辨率重新渲染。

## 浏览器调用接口

地图就绪后可使用 `window.skylensExport`；渲染返回 Blob，不触发文件保存。

```js
const image = await window.skylensExport.renderMap({
  size: 2048,
  extent: 'city', // region 还需 bounds: [[west, south], [east, north]]
  aspect: '16:9', // square、4:3、9:16、a4、a4-wide 或 custom（另传 ratio）
  mapTitle: '城市路网', north: true, scale: true, mapLegend: true,
  paper: 'color', paperColor: '#f4efe1', // clear 表示透明
  groups: ['water', 'parks', 'buildings', 'roads', 'tracks', 'labels'],
  routeKeys: [],
  legend: true,
}, { signal: abortController.signal, progress: console.log })

await window.skylensExport.save(image, 'city.png')
```

可用的 `groups` 包括 `terrain`, `traffic`, `water`, `parks`, `buildings`, `roads`, `tracks`, `paths`, `waterways`, `districts`, `pois`, `stops`, `labels`。线路键由快照中每条线路的 `Transport + '|' + Route + '|' + Name` 组成；三部分未定义时使用空字符串。

```js
const image = await window.skylensExport.renderMetro({
  size: 2048,
  routeKeys: ['Subway|1|地铁一号线'], // 必须与当前快照匹配
  format: 'svg', // 或 'png'
  labels: true,
  legend: true,
  quality: 'standard', // 或 'detailed'
  seed: 1,
}, { signal: abortController.signal, progress: console.log })
```

两个渲染接口均返回 `{blob, mime, extension, width, height, warnings}`。`open()` 打开交互面板；`save(result, filename)` 在两个原生客户端调用系统保存窗口，在普通浏览器中使用下载。

## 验证

`node --test test/map-export.test.mjs` 检查选层、线路筛选、图标与文字独立控制、尺寸边界和浏览器内核文件系统隔离。原有 `test/metro-map.test.js` 继续验证地铁算法。真实高楼村快照用于 Electron 图片生成及预览状态集成检查；Android Java 源码使用官方 Android 34 平台编译验证。Android 实机上的系统保存窗口、WebView 内存上限和 GPU 分辨率仍需设备验证。
