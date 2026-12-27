using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using Colossal.IO.AssetDatabase;
using Colossal.Logging;
using Colossal.PSI.Common;
using Game.PSI;
using Game.UI.Localization;
using Game;
using Game.Modding;
using Game.SceneFlow;
using SkylensAtlas.Data;
using SkylensAtlas.Export;
using SkylensAtlas.Export.Native;
using SkylensAtlas.Hosting;
using SkylensAtlas.UI;
using Unity.Entities;
using UnityEngine;

namespace SkylensAtlas
{
    public sealed class Mod : IMod
    {
        internal static readonly ILog Log = LogManager.GetLogger("SkylensAtlas.Mod").SetShowsErrorsInUI(false);
        internal static Mod Current { get; private set; }
        private SkylensAtlasSetting _setting;
        private UpdateNoticeDialog _updateNotice;
        private bool _exporting;
        private LocalMapServer _server;
        private bool _disposed;
        private bool _wasPlayable;
        private bool _exportRequested;
        private DateTime _exportDueUtc;
        private int _cityGeneration;
        private Task _housekeeping;
        private Task<SnapshotResult> _preparation;
        private SnapshotCapture _capture;
        private int _shownProgress = -1;
        private const string NotificationId = "SkylensAtlas.Export";
        private bool _notifying;
        private CancellationTokenSource _jobCancellation;
        internal const string WebAppUrl = "https://jdxws.github.io/citys_skyline2_MapViewer_app/";
        internal const string WindowsAppDownloadUrl = "https://github.com/jdxws/citys_skyline2_MapViewer_app/releases";
        internal const string AndroidAppDownloadUrl = "https://github.com/jdxws/citys_skyline2_MapViewer_app/releases";
        private string _currentUrl;
        private string _currentSnapshot;
        private string _currentSnapshotPath;
        private string _archivePath;
        internal string Phase { get; private set; } = "idle";
        internal string Message { get; private set; } = "Load a city to export its map.";
        internal bool CanReopen => _wasPlayable && !_exporting && _currentUrl != null;

        internal static string GetDefaultDataRoot()
        {
            return NormalizeDirectoryPath(Path.Combine(Application.persistentDataPath, "ModsData", "SkylensAtlas"));
        }

        internal static string GetDefaultSnapshotsDirectory()
        {
            return NormalizeDirectoryPath(Path.Combine(GetDefaultDataRoot(), "snapshots"));
        }

        internal static string NormalizeDirectoryPathOrDefault(string path)
        {
            if (string.IsNullOrWhiteSpace(path)) return GetDefaultSnapshotsDirectory();
            try
            {
                return NormalizeDirectoryPath(path);
            }
            catch (Exception ex) when (ex is ArgumentException || ex is NotSupportedException || ex is PathTooLongException)
            {
                return GetDefaultSnapshotsDirectory();
            }
        }

        internal static string NormalizeDirectoryPath(string path)
        {
            var full = Path.GetFullPath(path.Trim().Replace('/', Path.DirectorySeparatorChar));
            var root = Path.GetPathRoot(full);
            if (!string.IsNullOrEmpty(root) && full.Length > root.Length)
                full = full.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
            return full;
        }

        internal string GetSnapshotsDirectory()
        {
            return NormalizeDirectoryPathOrDefault(_setting?.ExportDirectory);
        }

        private static string FindWebRoot()
        {
            var candidates = new List<string>();
            var assembly = typeof(Mod).Assembly;
            foreach (var codeBase in new[] { false, true })
            {
                try
                {
                    var location = codeBase ? assembly.CodeBase : assembly.Location;
                    if (string.IsNullOrEmpty(location)) continue;
                    var path = Uri.TryCreate(location, UriKind.Absolute, out var uri) && uri.IsFile ?
                        uri.LocalPath : location;
                    var directory = Path.GetDirectoryName(path);
                    if (string.IsNullOrEmpty(directory)) continue;
                    candidates.Add(Path.Combine(directory, "web"));
                }
                catch (Exception ex) when (ex is ArgumentException || ex is NotSupportedException) { }
            }
            foreach (var candidate in candidates)
            {
                if (File.Exists(Path.Combine(candidate, "index.html"))) return candidate;
            }
            // Unity can load subscribed code mods without a usable Assembly.Location.
            // Paradox Mods keeps this mod's files in a versioned cache directory under any assigned ModId.
            var modCache = NormalizeDirectoryPath(Path.Combine(Application.persistentDataPath, ".cache", "Mods"));
            var expectedVersion = assembly.GetName().Version;
            string fallbackWeb = null;
            System.Version fallbackVersion = null;
            DateTime fallbackWriteUtc = DateTime.MinValue;
            foreach (var cacheName in new[] { "pdx_mods", "mods_subscribed" })
            {
                var cacheRoot = Path.Combine(modCache, cacheName);
                candidates.Add(Path.Combine(cacheRoot, "*", "web"));
                if (!Directory.Exists(cacheRoot)) continue;
                try
                {
                    foreach (var modDirectory in Directory.GetDirectories(cacheRoot))
                    {
                        var dll = Path.Combine(modDirectory, "SkylensAtlas.dll");
                        var web = Path.Combine(modDirectory, "web");
                        if (!File.Exists(dll) || !File.Exists(Path.Combine(web, "index.html"))) continue;
                        System.Version candidateVersion = null;
                        try
                        {
                            candidateVersion = AssemblyName.GetAssemblyName(dll).Version;
                            if (candidateVersion != null && candidateVersion.Equals(expectedVersion))
                                return web;
                        }
                        catch (BadImageFormatException) { }
                        catch (IOException) { }
                        catch (UnauthorizedAccessException) { }
                        var writeUtc = File.GetLastWriteTimeUtc(dll);
                        var isBetter = fallbackWeb == null;
                        if (!isBetter && candidateVersion != null && fallbackVersion != null)
                        {
                            var cmp = candidateVersion.CompareTo(fallbackVersion);
                            isBetter = cmp > 0 || (cmp == 0 && writeUtc > fallbackWriteUtc);
                        }
                        else if (!isBetter && candidateVersion != null)
                        {
                            isBetter = true;
                        }
                        else if (!isBetter && fallbackVersion == null && writeUtc > fallbackWriteUtc)
                        {
                            isBetter = true;
                        }
                        if (isBetter)
                        {
                            fallbackWeb = web;
                            fallbackVersion = candidateVersion;
                            fallbackWriteUtc = writeUtc;
                        }
                    }
                }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
            if (fallbackWeb != null) return fallbackWeb;
            var local = NormalizeDirectoryPath(Path.Combine(Application.persistentDataPath, "Mods", "SkylensAtlas", "web"));
            if (File.Exists(Path.Combine(local, "index.html"))) return local;
            candidates.Add(local);
            throw new FileNotFoundException("SKYLENS Atlas web app was not found. Checked: " + string.Join("; ", candidates));
        }

        public void OnLoad(UpdateSystem updateSystem)
        {
            Current = this;
            _setting = new SkylensAtlasSetting(this);
            _setting.RegisterInOptionsUI();
            AssetDatabase.global.LoadSettings(nameof(SkylensAtlas), _setting, new SkylensAtlasSetting(this));
            _setting.ExportDirectory = NormalizeDirectoryPathOrDefault(_setting.ExportDirectory);
            var localization = GameManager.instance.localizationManager;
            foreach (var localeId in new[] { "en-US", "zh-HANS", "zh-HANT", "ko-KR" })
            {
                if (localeId == "en-US" || localization.SupportsLocale(localeId))
                    localization.AddSource(localeId, new SkylensAtlasLocale(_setting, localeId));
            }
            updateSystem.UpdateAt<SkylensAtlasUISystem>(SystemUpdatePhase.UIUpdate);
            _updateNotice = new UpdateNoticeDialog(this);
            var dataRoot = GetDefaultDataRoot();
            var configuredSnapshots = GetSnapshotsDirectory();
            var defaultSnapshots = GetDefaultSnapshotsDirectory();
            try { Directory.CreateDirectory(defaultSnapshots); }
            catch (Exception ex) { Log.Warn("Could not ensure default snapshots folder: " + ex.Message); }
            _housekeeping = Task.Run(() =>
            {
                try
                {
                    SnapshotStore.Cleanup(dataRoot);
                    if (!string.Equals(configuredSnapshots, defaultSnapshots, StringComparison.OrdinalIgnoreCase))
                        SnapshotStore.CleanupPendingOnly(configuredSnapshots);
                }
                catch (Exception ex) { Log.Warn("Snapshot cleanup failed: " + ex); }
            });
            Log.Info("SKYLENS Atlas loaded (" + typeof(Mod).Assembly.GetName().Version + "); export directory: " + configuredSnapshots);
        }

        public void OnDispose()
        {
            _disposed = true;
            CloseProgress(ProgressState.Cancelled);
            _preparation = null;
            _capture = null;
            _cityGeneration++;
            _jobCancellation?.Cancel();
            _exportRequested = false;
            Current = null;
            _updateNotice = null;
            _server?.Dispose();
            _server = null;
            if (_setting != null)
            {
                _setting.UnregisterInOptionsUI();
                _setting = null;
            }
            Log.Info("SKYLENS Atlas disposed.");
        }

        internal void NotifyExportDirectoryReset()
        {
            if (_disposed) return;
            SetState(Phase, "Export directory reset to: " + GetSnapshotsDirectory());
        }

        internal void RequestExport()
        {
            if (_disposed) return;
            if (GameManager.instance == null || GameManager.instance.gameMode != GameMode.Game ||
                GameManager.instance.isGameLoading)
            {
                SetState("idle", "Load a city before exporting.");
                return;
            }
            if (_exporting || _exportRequested) return;
            _exportRequested = true;
            // Let the Options screen render the loading state before the
            // synchronous game-thread export begins.
            _exportDueUtc = DateTime.UtcNow.AddMilliseconds(250);
            ShowProgress(0);
        }

        internal void TickMainMenu(bool inMainMenu)
        {
            if (_disposed) return;
            _updateNotice?.Tick(inMainMenu);
        }

        internal void Tick(bool playable, World world)
        {
            if (_disposed) return;
            if (_wasPlayable && !playable)
            {
                _cityGeneration++;
                _jobCancellation?.Cancel();
                _capture = null;
                _preparation = null;
                CloseProgress(ProgressState.Cancelled);
                _exporting = false;
                _currentUrl = null;
                _currentSnapshot = null;
                _currentSnapshotPath = null;
                _archivePath = null;
                _server?.ClearCurrent();
                SetState("idle", "Load a city to export its map.");
            }
            else if (!_wasPlayable && playable && !_exporting && _currentUrl == null)
                SetState("idle", "Ready to export the current city.");
            _wasPlayable = playable;
            if (!playable)
            {
                _exportRequested = false;
                return;
            }
            if (_preparation != null)
            {
                if (!_preparation.IsCompleted)
                {
                    ShowProgress(_capture.Progress);
                    return;
                }
                // Finish on the game thread even if Unity supplied no synchronization context.
                var task = _preparation;
                _preparation = null;
                _capture = null;
                FinishSnapshot(task.Status == TaskStatus.RanToCompletion ? task.Result : null,
                    task.IsFaulted ? task.Exception.GetBaseException() :
                    task.IsCanceled ? new OperationCanceledException() : null);
            }
            if (_exportRequested && DateTime.UtcNow >= _exportDueUtc)
            {
                _exportRequested = false;
                ExportCurrentCity(world);
            }
        }

        private void ShowProgress(int percent)
        {
            if (percent == _shownProgress) return;
            _shownProgress = percent;
            var locale = GameManager.instance?.localizationManager?.activeLocaleId ?? "";
            var zh = locale.StartsWith("zh", StringComparison.OrdinalIgnoreCase);
            var ko = locale.StartsWith("ko", StringComparison.OrdinalIgnoreCase);
            var stage = percent < 45 ? (zh ? "读取城市与路网" : ko ? "도시와 도로 읽는 중" : "Reading city and roads")
                : percent < 75 ? (zh ? "生成用地分区" : ko ? "용도지역 생성 중" : "Generating zoning")
                : percent < 90 ? (zh ? "写入并校验文件" : ko ? "파일 저장 및 확인 중" : "Writing and checking files")
                : percent < 94 ? (zh ? "生成水域" : ko ? "수역 생성 중" : "Generating water mask")
                : percent == 99 ? (zh ? "正在压缩 ZIP" : ko ? "ZIP 압축 중" : "Compressing ZIP")
                : (zh ? "整理快照" : ko ? "스냅샷 마무리 중" : "Finishing snapshot");
            var message = percent + "%  " + stage;
            SetState(percent == 0 ? "queued" : percent < 45 ? "exporting" : "preparing", message);
            try
            {
                NotificationSystem.Push(NotificationId, title: LocalizedString.Value("SKYLENS Atlas"),
                    text: LocalizedString.Value(message), progressState: ProgressState.Progressing, progress: percent);
                _notifying = true;
            }
            catch (Exception ex) { if (percent == 0) Log.Warn("Export notification unavailable: " + ex.Message); }
        }

        private void CloseProgress(ProgressState state)
        {
            _shownProgress = -1;
            if (!_notifying) return;
            _notifying = false;
            try
            {
                var done = state == ProgressState.Complete;
                NotificationSystem.Pop(NotificationId, delay: done ? 2f : 0f,
                    text: LocalizedString.Value(done ? "100%" : Message),
                    progressState: state, progress: done ? 100 : 0);
            }
            catch (Exception ex) { Log.Warn("Export notification could not close: " + ex.Message); }
        }

        private void SetState(string phase, string message)
        {
            Phase = phase;
            Message = message;
            _setting?.SetStatus(message,
                phase == "queued" || phase == "exporting" || phase == "preparing");
        }

        internal void ExportCurrentCity(World world)
        {
            if (_disposed || GameManager.instance == null ||
                GameManager.instance.gameMode != GameMode.Game || GameManager.instance.isGameLoading)
            {
                SetState("idle", "Load a city before exporting.");
                return;
            }
            if (_exporting)
            {
                SetState("preparing", "A snapshot is already in progress.");
                return;
            }
            _wasPlayable = true;

            // The settings callback runs on the game thread. Native ECS export reads
            // live ECS data here, so do not send it to Task.Run.
            _exporting = true;
            _jobCancellation = new CancellationTokenSource();
            var cancellation = _jobCancellation.Token;
            ShowProgress(1);
            var generation = _cityGeneration;
            string path = null;
            try
            {
                var root = GetDefaultDataRoot();
                var snapshotsDirectory = GetSnapshotsDirectory();
                Directory.CreateDirectory(snapshotsDirectory);
                path = Path.Combine(root, "staging", Guid.NewGuid().ToString("N"));
                Log.Info("SKYLENS Atlas export started; staging: " + path);
                var traffic = NativeCityExporter.Export(world, path, _setting?.PreciseTerrain == true, out var capture);
                Log.Info("SKYLENS Atlas native export finished; capturing extra snapshot data...");
                ExtraSnapshotData.Capture(path, world, traffic);
                if (_disposed || generation != _cityGeneration)
                {
                    _exporting = false;
                    CloseProgress(ProgressState.Cancelled);
                    DeleteStaging(path);
                    return;
                }
                capture.Progress = 45;
                _capture = capture;
                ShowProgress(45);
                var stagingPath = path;
                var cleanup = _housekeeping;
                var zip = _setting?.CreateZip == true;
                var lite = _setting?.LiteZip == true;
                _preparation = Task.Run(() =>
                {
                    try
                    {
                        cleanup?.Wait(cancellation);
                        var result = SnapshotBuilder.Prepare(stagingPath, snapshotsDirectory, capture, cancellation);
                        if (zip)
                        {
                            capture.Progress = 99;
                            try { result.ArchivePath = SnapshotArchive.Create(result.Path, lite, capture.ZoningSummary, cancellation); }
                            catch (Exception ex) when (!(ex is OperationCanceledException))
                            {
                                result.ArchiveFailed = true;
                                Log.Warn("Snapshot ready but ZIP creation failed: " + ex.Message);
                            }
                        }
                        return result;
                    }
                    finally { DeleteStaging(stagingPath); }
                });
                // A city switch can detach the task before its result is polled.
                _ = _preparation.ContinueWith(t => { _ = t.Exception; }, TaskContinuationOptions.OnlyOnFaulted);
            }
            catch (Exception ex)
            {
                _exporting = false;
                _jobCancellation?.Cancel();
                if (path != null) DeleteStaging(path);
                SetState("error", "Export failed: " + ex.Message);
                CloseProgress(ProgressState.Failed);
                Log.Error(ex.ToString());
            }
        }

        private static void DeleteStaging(string path)
        {
            try { if (Directory.Exists(path)) Directory.Delete(path, true); }
            catch (Exception ex) { Log.Warn("Could not remove staging folder: " + ex.Message); }
        }

        private void FinishSnapshot(SnapshotResult snapshot, Exception error)
        {
            if (_disposed || !_wasPlayable) return;
            _exporting = false;
            _jobCancellation?.Dispose();
            _jobCancellation = null;
            if (error != null)
            {
                SetState("error", "Snapshot failed: " + error.Message);
                CloseProgress(ProgressState.Failed);
                Log.Error(error.ToString());
                return;
            }
            try
            {
                if (_server == null)
                    _server = new LocalMapServer(FindWebRoot());
                var normalizedPath = NormalizeDirectoryPath(snapshot.Path);
                _currentUrl = _server.Publish(normalizedPath);
                _currentSnapshot = Path.GetFileName(normalizedPath);
                _currentSnapshotPath = normalizedPath;
                _archivePath = snapshot.ArchivePath;
                SetState("ready", "Map ready: " + _currentSnapshot +
                    (snapshot.ArchiveFailed ? " · ZIP failed" : _archivePath == null ? "" : " · " + Path.GetFileName(_archivePath)) +
                    (snapshot.Warnings > 0 ? " (" + snapshot.Warnings + " optional output warnings)" : ""));
                CloseProgress(ProgressState.Complete);
                Log.Info("SKYLENS Atlas snapshot ready: " + normalizedPath);
                if (_archivePath != null)
                    Log.Info("SKYLENS Atlas ZIP ready: " + _archivePath);
                OpenBrowser();
            }
            catch (Exception ex)
            {
                SetState("error", _currentUrl == null ?
                    "Snapshot ready, but the map server could not start: " + ex.Message :
                    "Browser did not open. Use Reopen map or open: " + _currentUrl);
                CloseProgress(ProgressState.Failed);
                Log.Error("SKYLENS Atlas browser/server failed (" + ex.GetType().Name + ").");
            }
        }

        internal void ReopenMap()
        {
            if (!CanReopen)
            {
                SetState("idle", "Export this city before reopening its map.");
                return;
            }
            try { OpenBrowser(); SetState("ready", "Map ready: " + _currentSnapshot); }
            catch (Exception ex)
            {
                SetState("error", "Browser did not open. Open: " + _currentUrl);
                Log.Error("SKYLENS Atlas browser launch failed (" + ex.GetType().Name + ").");
            }
        }

        internal void OpenExportFolder()
        {
            if (_disposed) return;
            try
            {
                var snapshotsRoot = GetSnapshotsDirectory();
                Directory.CreateDirectory(snapshotsRoot);

                string targetToSelect = null;
                if (!string.IsNullOrEmpty(_currentSnapshotPath))
                {
                    var normalizedSnapshot = NormalizeDirectoryPath(_currentSnapshotPath);
                    var rootPrefix = snapshotsRoot.EndsWith(Path.DirectorySeparatorChar.ToString(), StringComparison.Ordinal)
                        ? snapshotsRoot
                        : snapshotsRoot + Path.DirectorySeparatorChar;
                    if (Directory.Exists(normalizedSnapshot) &&
                        normalizedSnapshot.StartsWith(rootPrefix, StringComparison.OrdinalIgnoreCase))
                    {
                        targetToSelect = File.Exists(_archivePath) ? _archivePath : normalizedSnapshot;
                    }
                }

                if (targetToSelect != null)
                {
                    Process.Start(new ProcessStartInfo("explorer.exe", "/select,\"" + targetToSelect + "\"")
                    {
                        UseShellExecute = false
                    });
                    SetState(Phase, "Opened snapshot folder: " + targetToSelect);
                }
                else
                {
                    Process.Start(new ProcessStartInfo
                    {
                        FileName = snapshotsRoot,
                        UseShellExecute = true
                    });
                    SetState(Phase, "Opened snapshots folder: " + snapshotsRoot);
                }
            }
            catch (Exception ex)
            {
                SetState("error", "Could not open folder: " + ex.Message);
                Log.Warn("SKYLENS Atlas open folder failed: " + ex);
            }
        }

        internal void OpenWebApp() => OpenExternalUrl(WebAppUrl, "SKYLENS Atlas Web");

        internal void OpenWindowsAppDownload() => OpenExternalUrl(WindowsAppDownloadUrl, "Windows app download");

        internal void OpenAndroidAppDownload() => OpenExternalUrl(AndroidAppDownloadUrl, "Android app download");

        private void OpenExternalUrl(string url, string label)
        {
            if (_disposed) return;
            try
            {
                Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
                SetState(Phase, "Opened " + label + " page.");
            }
            catch (Exception ex)
            {
                SetState("error", "Could not open " + label + ": " + ex.Message);
                Log.Warn("SKYLENS Atlas open url failed: " + ex);
            }
        }

        private void OpenBrowser() => Process.Start(new ProcessStartInfo(_currentUrl) { UseShellExecute = true });
    }
}
