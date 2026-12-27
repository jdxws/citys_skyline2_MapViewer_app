using System;
using System.Collections.Generic;
using Colossal;
using Colossal.IO.AssetDatabase;
using Game.Modding;
using Game.Settings;

namespace SkylensAtlas
{
    [FileLocation(nameof(SkylensAtlas))]
    [SettingsUIGroupOrder(ExportGroup, AppsGroup)]
    [SettingsUIShowGroupName(ExportGroup, AppsGroup)]
    public sealed class SkylensAtlasSetting : ModSetting
    {
        internal const string Section = "Main";
        internal const string ExportGroup = "Export";
        internal const string AppsGroup = "Apps";
        private readonly Mod _mod;
        private string _exportDirectory;
        private string _status = "Ready";
        private bool _busy;
        private static readonly string[] Spinner = { "\u25D0", "\u25D3", "\u25D1", "\u25D2" };

        public SkylensAtlasSetting(Mod mod) : base(mod)
        {
            _mod = mod;
            SetDefaults();
        }

        [SettingsUIButton]
        [SettingsUISection(Section, ExportGroup)]
        public bool ExportButton { set { _mod.RequestExport(); } }

        [SettingsUIButton]
        [SettingsUISection(Section, ExportGroup)]
        public bool ReopenButton { set { _mod.ReopenMap(); } }

        [SettingsUISection(Section, ExportGroup)]
        public bool PreciseTerrain { get; set; }

        [SettingsUISection(Section, ExportGroup)]
        public bool CreateZip { get; set; }

        [SettingsUISection(Section, ExportGroup)]
        [SettingsUIDisableByCondition(typeof(SkylensAtlasSetting), nameof(IsLiteZipDisabled))]
        public bool LiteZip { get; set; }

        public bool IsLiteZipDisabled() => !CreateZip;

        [SettingsUIDirectoryPicker]
        [SettingsUISection(Section, ExportGroup)]
        public string ExportDirectory
        {
            get => string.IsNullOrWhiteSpace(_exportDirectory)
                ? Mod.GetDefaultSnapshotsDirectory()
                : _exportDirectory;
            set => _exportDirectory = Mod.NormalizeDirectoryPathOrDefault(value);
        }

        [SettingsUIButton]
        [SettingsUISection(Section, ExportGroup)]
        public bool OpenDataFolderButton { set { _mod.OpenExportFolder(); } }

        [SettingsUIButton]
        [SettingsUISection(Section, ExportGroup)]
        public bool ResetExportDirectoryButton
        {
            set
            {
                ExportDirectory = Mod.GetDefaultSnapshotsDirectory();
                ApplyAndSave();
                _mod.NotifyExportDirectoryReset();
            }
        }

        [SettingsUISection(Section, ExportGroup)]
        public string Status => _busy
            ? Spinner[(Environment.TickCount & int.MaxValue) / 160 % Spinner.Length] + " " + _status
            : _status;

        [SettingsUIButton]
        [SettingsUISection(Section, AppsGroup)]
        public bool OpenWebAppButton { set { _mod.OpenWebApp(); } }

        [SettingsUIButton]
        [SettingsUISection(Section, AppsGroup)]
        public bool DownloadWindowsAppButton { set { _mod.OpenWindowsAppDownload(); } }

        [SettingsUIButton]
        [SettingsUISection(Section, AppsGroup)]
        public bool DownloadAndroidAppButton { set { _mod.OpenAndroidAppDownload(); } }

        internal void SetStatus(string value, bool busy) { _status = value; _busy = busy; }

        public override void SetDefaults()
        {
            _exportDirectory = Mod.GetDefaultSnapshotsDirectory();
            PreciseTerrain = CreateZip = LiteZip = false;
            _status = "Ready";
            _busy = false;
        }
    }

    public sealed class SkylensAtlasLocale : IDictionarySource
    {
        private readonly SkylensAtlasSetting _setting;
        private readonly string _locale;

        public SkylensAtlasLocale(SkylensAtlasSetting setting, string locale = "en-US")
        {
            _setting = setting;
            _locale = locale ?? "en-US";
        }

        public IEnumerable<KeyValuePair<string, string>> ReadEntries(
            IList<IDictionaryEntryError> errors, Dictionary<string, int> indexCounts)
        {
            if (string.Equals(_locale, "zh-HANS", StringComparison.OrdinalIgnoreCase))
            {
                return new Dictionary<string, string>
                {
                    { _setting.GetSettingsLocaleID(), "SKYLENS Atlas" },
                    { _setting.GetOptionTabLocaleID(SkylensAtlasSetting.Section), "常规" },
                    { _setting.GetOptionGroupLocaleID(SkylensAtlasSetting.ExportGroup), "地图导出与浏览" },
                    { _setting.GetOptionGroupLocaleID(SkylensAtlasSetting.AppsGroup), "离线客户端下载" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.ExportButton)), "导出并打开 SKYLENS Atlas 地图" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.ExportButton)), "导出当前城市快照（含 3D 地形与建筑高度、路口禁转规则、按方向真实交通拥堵、地铁出入口与城市统计），并在浏览器中打开增强版地图。" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.ReopenButton)), "重新打开地图" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.ReopenButton)), "不重新导出，直接在浏览器中重新打开当前城市最新生成的地图。" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.ExportDirectory)), "导出数据目录" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.ExportDirectory)), "自定义城市快照的保存文件夹（设置会自动保存）。自定义目录中的历史快照不会被自动清理。" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.OpenDataFolderButton)), "打开导出数据路径" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.OpenDataFolderButton)), "在资源管理器中直接打开当前配置的导出目录（如有刚导出的快照会自动选中），方便拖入桌面版或打包传到手机。" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.ResetExportDirectoryButton)), "恢复默认导出路径" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.ResetExportDirectoryButton)), "将导出目录重置回默认的 ModsData\\SkylensAtlas\\snapshots。" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.PreciseTerrain)), "高精度地形和水深" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.CreateZip)), "同时生成 ZIP" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.CreateZip)), "导出后在快照目录旁生成 ZIP 文件，打开导出目录时会选中它。" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.LiteZip)), "使用轻量 ZIP" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.LiteZip)), "仅影响 ZIP，保留建筑高度、路况与用地汇总，省去高程、水深、精细道路面和完整分区。需使用 0.3.0 或更新版查看器。" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.PreciseTerrain)), "使用 Float32 保存海拔与水深的小数部分，改善等高线和浅水岸线。栅格文件大小约为默认模式的两倍。" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.Status)), "当前状态" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.OpenWebAppButton)), "打开在线网页版 SKYLENS Atlas Web" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.OpenWebAppButton)), "在浏览器中打开 SKYLENS Atlas Web（支持免安装直接导入快照 ZIP 离线浏览）。" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.DownloadWindowsAppButton)), "下载 SKYLENS Atlas Desktop" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.DownloadWindowsAppButton)), "打开 GitHub Releases 页面下载 SKYLENS Atlas Desktop 离线客户端，退出游戏也能浏览地图。" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.DownloadAndroidAppButton)), "下载 SKYLENS Atlas Mobile" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.DownloadAndroidAppButton)), "打开 GitHub Releases 页面下载 SKYLENS Atlas Mobile 离线客户端，支持导入与电脑互通的快照 ZIP。" }
                };
            }

            if (string.Equals(_locale, "zh-HANT", StringComparison.OrdinalIgnoreCase))
            {
                return new Dictionary<string, string>
                {
                    { _setting.GetSettingsLocaleID(), "SKYLENS Atlas" },
                    { _setting.GetOptionTabLocaleID(SkylensAtlasSetting.Section), "一般" },
                    { _setting.GetOptionGroupLocaleID(SkylensAtlasSetting.ExportGroup), "地圖匯出與瀏覽" },
                    { _setting.GetOptionGroupLocaleID(SkylensAtlasSetting.AppsGroup), "離線用戶端下載" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.ExportButton)), "匯出並開啟 SKYLENS Atlas 地圖" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.ExportButton)), "匯出目前城市快照（含 3D 地形與建築高度、路口禁轉規則、分方向真實交通壅塞、地鐵出入口與城市統計），並在瀏覽器中開啟增強版地圖。" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.ReopenButton)), "重新開啟地圖" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.ReopenButton)), "不重新匯出，直接於瀏覽器重新開啟目前城市最新的地圖。" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.ExportDirectory)), "匯出資料目錄" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.ExportDirectory)), "自訂城市快照的儲存資料夾（設定會自動保存）。自訂目錄中的歷史快照不會被自動刪除。" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.OpenDataFolderButton)), "開啟匯出資料路徑" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.OpenDataFolderButton)), "在檔案總管中開啟目前的匯出資料夾，方便匯入桌面版或傳至手機。" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.ResetExportDirectoryButton)), "恢復預設匯出路徑" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.ResetExportDirectoryButton)), "將匯出目錄重設為預設的 ModsData\\SkylensAtlas\\snapshots。" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.PreciseTerrain)), "高精度地形與水深" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.CreateZip)), "同時產生 ZIP" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.CreateZip)), "匯出後在快照資料夾旁產生 ZIP 檔。" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.LiteZip)), "使用輕量 ZIP" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.LiteZip)), "只影響 ZIP，保留建築高度、路況和分區統計，省去地形、水深、精細道路面與完整分區。需要 0.3.0 或更新版。" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.PreciseTerrain)), "以 Float32 保留海拔與水深的小數部分，改善等高線及淺水岸線。柵格檔案大小約為預設模式的兩倍。" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.Status)), "狀態" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.OpenWebAppButton)), "開啟線上網頁版 SKYLENS Atlas Web" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.OpenWebAppButton)), "在瀏覽器中開啟 SKYLENS Atlas Web，免安裝即可匯入快照 ZIP 離線瀏覽。" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.DownloadWindowsAppButton)), "下載 SKYLENS Atlas Desktop" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.DownloadWindowsAppButton)), "開啟 GitHub Releases 頁面下載 SKYLENS Atlas Desktop 離線用戶端。" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.DownloadAndroidAppButton)), "下載 SKYLENS Atlas Mobile" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.DownloadAndroidAppButton)), "開啟 GitHub Releases 頁面下載 SKYLENS Atlas Mobile 離線用戶端。" }
                };
            }

            if (string.Equals(_locale, "ko-KR", StringComparison.OrdinalIgnoreCase))
            {
                return new Dictionary<string, string>
                {
                    { _setting.GetSettingsLocaleID(), "SKYLENS Atlas" },
                    { _setting.GetOptionTabLocaleID(SkylensAtlasSetting.Section), "기본" },
                    { _setting.GetOptionGroupLocaleID(SkylensAtlasSetting.ExportGroup), "내보내기" },
                    { _setting.GetOptionGroupLocaleID(SkylensAtlasSetting.AppsGroup), "오프라인 앱" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.ExportButton)), "SKYLENS Atlas 실행" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.ExportButton)), "현재 도시 스냅샷(3D 지형/건물, 회전 제한, 방향별 실제 교통 정체, 지하철 출입구, 통계 포함)을 내보내고 브라우저에서 엽니다." },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.ReopenButton)), "지도 다시 열기" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.ReopenButton)), "다시 내보내지 않고 현재 도시의 최신 지도를 엽니다." },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.ExportDirectory)), "내보내기 폴더" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.ExportDirectory)), "스냅샷을 저장할 사용자 지정 폴더를 선택합니다. 사용자 지정 폴더의 스냅샷은 자동 삭제되지 않습니다." },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.OpenDataFolderButton)), "내보낸 데이터 폴더 열기" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.OpenDataFolderButton)), "탐색기에서 현재 설정된 내보내기 폴더를 엽니다." },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.ResetExportDirectoryButton)), "기본 경로로 초기화" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.ResetExportDirectoryButton)), "내보내기 폴더를 기본 ModsData\\SkylensAtlas\\snapshots 경로로 되돌립니다." },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.PreciseTerrain)), "고정밀 지형 및 수심" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.CreateZip)), "ZIP 파일도 만들기" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.CreateZip)), "스냅샷 폴더 옆에 ZIP 파일을 만듭니다." },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.LiteZip)), "경량 ZIP 사용" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.LiteZip)), "ZIP에서 지형, 수심, 상세 도로 및 구역 도형을 제외합니다. 뷰어 0.3.0 이상이 필요합니다." },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.PreciseTerrain)), "Float32로 고도 및 수심의 소수점을 보존합니다. 래스터 파일 크기가 약 두 배가 됩니다." },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.Status)), "상태" },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.OpenWebAppButton)), "SKYLENS Atlas Web 열기" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.OpenWebAppButton)), "설치 없이 브라우저에서 스냅샷 ZIP을 가져와 오프라인으로 볼 수 있는 웹 버전을 엽니다." },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.DownloadWindowsAppButton)), "SKYLENS Atlas Desktop 다운로드" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.DownloadWindowsAppButton)), "GitHub Releases에서 SKYLENS Atlas Desktop 오프라인 뷰어를 다운로드합니다." },
                    { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.DownloadAndroidAppButton)), "SKYLENS Atlas Mobile 다운로드" },
                    { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.DownloadAndroidAppButton)), "GitHub Releases에서 SKYLENS Atlas Mobile 오프라인 뷰어를 다운로드합니다." }
                };
            }

            return new Dictionary<string, string>
            {
                { _setting.GetSettingsLocaleID(), "SKYLENS Atlas" },
                { _setting.GetOptionTabLocaleID(SkylensAtlasSetting.Section), "Main" },
                { _setting.GetOptionGroupLocaleID(SkylensAtlasSetting.ExportGroup), "Export" },
                { _setting.GetOptionGroupLocaleID(SkylensAtlasSetting.AppsGroup), "Offline Apps" },
                { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.ExportButton)), "LAUNCH SKYLENS ATLAS" },
                { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.ExportButton)), "Export the current city (with 3D terrain, building heights, turn rules, per-direction real traffic congestion, subway entrances and statistics) and open the map in your browser." },
                { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.ReopenButton)), "Reopen map" },
                { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.ReopenButton)), "Open the latest map for the loaded city without exporting again." },
                { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.ExportDirectory)), "Export directory" },
                { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.ExportDirectory)), "Choose a custom folder where city snapshots are saved. Saved snapshots in a custom directory are not auto-deleted." },
                { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.OpenDataFolderButton)), "Open exported data folder" },
                { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.OpenDataFolderButton)), "Open the configured snapshot export folder in Explorer (selecting the latest snapshot when available)." },
                { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.ResetExportDirectoryButton)), "Reset export path" },
                { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.ResetExportDirectoryButton)), "Reset the export directory back to the default ModsData\\SkylensAtlas\\snapshots folder." },
                { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.PreciseTerrain)), "High-precision terrain and water depth" },
                { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.CreateZip)), "Also create ZIP" },
                { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.CreateZip)), "Write a ZIP next to the snapshot folder and select it when opening the export directory." },
                { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.LiteZip)), "Use lightweight ZIP" },
                { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.LiteZip)), "Omit elevation, depth, road surfaces and zoning geometry from the ZIP only. Keeps building heights, traffic and zoning totals. Requires viewer 0.3.0 or newer." },
                { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.PreciseTerrain)), "Keep fractional elevations and shallow water using Float32. Raster files will be about twice the default size." },
                { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.Status)), "Status" },
                { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.OpenWebAppButton)), "Open SKYLENS Atlas Web" },
                { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.OpenWebAppButton)), "Open the install-free SKYLENS Atlas Web PWA in your browser to import and view snapshot ZIPs offline." },
                { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.DownloadWindowsAppButton)), "Download SKYLENS Atlas Desktop" },
                { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.DownloadWindowsAppButton)), "Open GitHub Releases to download the SKYLENS Atlas offline viewer for Windows." },
                { _setting.GetOptionLabelLocaleID(nameof(SkylensAtlasSetting.DownloadAndroidAppButton)), "Download SKYLENS Atlas Mobile" },
                { _setting.GetOptionDescLocaleID(nameof(SkylensAtlasSetting.DownloadAndroidAppButton)), "Open GitHub Releases to download the SKYLENS Atlas offline viewer APK for Android." }
            };
        }

        public void Unload() { }
    }
}
