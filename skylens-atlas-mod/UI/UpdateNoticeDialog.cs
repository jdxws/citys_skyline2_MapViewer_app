using System;
using System.IO;
using Game.SceneFlow;
using Game.UI;
using Game.UI.Localization;

namespace SkylensAtlas.UI
{
    internal sealed class UpdateNoticeDialog
    {
        internal const string CurrentNoticeVersion = "0.3.0";
        private const int DelayMs = 1500;
        private readonly Mod _mod;
        private readonly string _markerPath;
        private bool _dismissed;
        private bool _shownThisSession;
        private DateTime? _mainMenuReadySinceUtc;

        internal UpdateNoticeDialog(Mod mod)
        {
            _mod = mod;
            _markerPath = Path.Combine(Mod.GetDefaultDataRoot(), "dismissed-notice.txt");
            _dismissed = IsVersionDismissed();
        }

        internal void Tick(bool inMainMenu)
        {
            if (_dismissed || _shownThisSession) return;
            if (!inMainMenu)
            {
                _mainMenuReadySinceUtc = null;
                return;
            }

            var appBindings = GameManager.instance?.userInterface?.appBindings;
            if (appBindings == null || !appBindings.ready)
            {
                _mainMenuReadySinceUtc = null;
                return;
            }

            var now = DateTime.UtcNow;
            if (_mainMenuReadySinceUtc == null)
            {
                _mainMenuReadySinceUtc = now;
                return;
            }

            if ((now - _mainMenuReadySinceUtc.Value).TotalMilliseconds < DelayMs) return;

            _shownThisSession = true;
            Show(appBindings);
        }

        private void Show(AppBindings appBindings)
        {
            try
            {
                GetLocalizedCopy(out var title, out var message, out var downloadLabel, out var dontShowLabel, out var okLabel);
                var dialog = new ConfirmationDialog(
                    LocalizedString.Value(title),
                    LocalizedString.Value(message),
                    LocalizedString.Value(downloadLabel),
                    LocalizedString.Value(okLabel),
                    new[] { LocalizedString.Value(dontShowLabel) });

                // CS2 UI callback indices (verified against Game/UI/index.js):
                //   0 = confirmAction (Download latest apps)
                //   1 = cancelAction / onClose (OK, show again next launch)
                //   2 = otherActions[0] (Don't show again for this version)
                appBindings.ShowConfirmationDialog(dialog, HandleResponse);
                Mod.Log.Info("SKYLENS Atlas main-menu update notice shown for v" + CurrentNoticeVersion + ".");
            }
            catch (Exception ex)
            {
                Mod.Log.Warn("Could not show SKYLENS Atlas update notice: " + ex.Message);
            }
        }

        private void HandleResponse(int action)
        {
            if (action == 0)
            {
                _mod.OpenWindowsAppDownload();
            }
            else if (action == 2)
            {
                MarkDismissed();
            }
        }

        private bool IsVersionDismissed()
        {
            try
            {
                if (!File.Exists(_markerPath)) return false;
                var saved = File.ReadAllText(_markerPath).Trim();
                return string.Equals(saved, CurrentNoticeVersion, StringComparison.OrdinalIgnoreCase);
            }
            catch (Exception ex)
            {
                Mod.Log.Warn("Could not read update notice state: " + ex.Message);
                return false;
            }
        }

        private void MarkDismissed()
        {
            _dismissed = true;
            try
            {
                var dir = Path.GetDirectoryName(_markerPath);
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                File.WriteAllText(_markerPath, CurrentNoticeVersion);
                Mod.Log.Info("SKYLENS Atlas update notice permanently dismissed for v" + CurrentNoticeVersion + ".");
            }
            catch (Exception ex)
            {
                Mod.Log.Warn("Could not persist update notice dismissal: " + ex.Message);
            }
        }

        private static void GetLocalizedCopy(
            out string title,
            out string message,
            out string downloadLabel,
            out string dontShowLabel,
            out string okLabel)
        {
            var locale = GameManager.instance?.localizationManager?.activeLocaleId ?? "en-US";
            if (string.Equals(locale, "zh-HANS", StringComparison.OrdinalIgnoreCase))
            {
                title = "SKYLENS Atlas v0.3.0 更新提示";
                message = "SKYLENS Atlas 已升级至 v0.3.0！\n\n" +
                          "本次更新带来：三款全新底图与地形美学重塑、全界面深色模式与 3D 实时联动、分区专题填色图、测距海拔剖面、城市数据趋势图表、轻量化 ZIP，以及全新离线网页版。\n\n" +
                          "建议同步前往下载最新的 v0.3.0 离线客户端（Windows / Android），以完整体验新功能并支持新版轻量快照。";
                downloadLabel = "前往下载客户端";
                dontShowLabel = "不再显示";
                okLabel = "知道了";
                return;
            }

            if (string.Equals(locale, "zh-HANT", StringComparison.OrdinalIgnoreCase))
            {
                title = "SKYLENS Atlas v0.3.0 更新提示";
                message = "SKYLENS Atlas 已升級至 v0.3.0！\n\n" +
                          "本次更新帶來：三款全新底圖與地形美學重塑、全介面深色模式與 3D 即時聯動、分區專題填色圖、測距海拔剖面、城市資料趨勢圖表、輕量化 ZIP，以及全新離線網頁版。\n\n" +
                          "建議同步前往下載最新的 v0.3.0 離線用戶端（Windows / Android），以完整體驗新功能並支援新版輕量快照。";
                downloadLabel = "前往下載用戶端";
                dontShowLabel = "不再顯示";
                okLabel = "知道了";
                return;
            }

            if (string.Equals(locale, "ko-KR", StringComparison.OrdinalIgnoreCase))
            {
                title = "SKYLENS Atlas v0.3.0 업데이트 안내";
                message = "SKYLENS Atlas가 v0.3.0으로 업데이트되었습니다!\n\n" +
                          "주요 변경 사항: 3가지 신규 기본 지도 및 지형 리뉴얼, 전체 다크 모드와 3D 실시간 연동, 행정구역 주제도, 거리 측정 고도 단면, 도시 데이터 차트, 경량 ZIP 내보내기, 오프라인 웹 앱.\n\n" +
                          "새 기능과 경량 스냅샷을 완전히 사용하려면 최신 v0.3.0 오프라인 앱(Windows / Android)을 다운로드하세요.";
                downloadLabel = "최신 앱 다운로드";
                dontShowLabel = "다시 보지 않기";
                okLabel = "확인";
                return;
            }

            title = "SKYLENS Atlas v0.3.0 Update";
            message = "SKYLENS Atlas has been updated to v0.3.0!\n\n" +
                      "Highlights: redesigned basemaps & adaptive terrain, full Dark Mode with live 3D sync, district choropleth maps, ruler elevation profile, city data trend charts, lightweight ZIP export, and the new offline Web app.\n\n" +
                      "Please download the latest v0.3.0 offline apps (Windows / Android) for full feature and lightweight ZIP compatibility.";
            downloadLabel = "Download Latest Apps";
            dontShowLabel = "Don't Show Again";
            okLabel = "OK";
        }
    }
}
