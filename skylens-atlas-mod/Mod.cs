using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using Colossal.IO.AssetDatabase;
using Colossal.Logging;
using Game;
using Game.Modding;
using Game.SceneFlow;
using SkylensAtlas.Data;
using SkylensAtlas.Export;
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
        private CartoAdapter _carto;
        private bool _exporting;
        private LocalMapServer _server;
        private bool _disposed;
        private bool _wasPlayable;
        private bool _exportRequested;
        private DateTime _exportDueUtc;
        private int _cityGeneration;
        private int _jobSequence;
        private int _activeJob;
        private Task _housekeeping;
        private CancellationTokenSource _jobCancellation;
        internal const string WindowsAppDownloadUrl = "https://github.com/jdxws/citys_skyline2_MapViewer_app/releases";
        internal const string AndroidAppDownloadUrl = "https://github.com/jdxws/citys_skyline2_MapViewer_app/releases";
        private string _currentUrl;
        private string _currentSnapshot;
        private string _currentSnapshotPath;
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
            _carto = new CartoAdapter();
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
            Log.Info("SKYLENS Atlas loaded; export directory: " + configuredSnapshots);
        }

        public void OnDispose()
        {
            _disposed = true;
            _cityGeneration++;
            _jobCancellation?.Cancel();
            _exportRequested = false;
            Current = null;
            _server?.Dispose();
            _server = null;
            if (_setting != null)
            {
                _setting.UnregisterInOptionsUI();
                _setting = null;
            }
            _carto = null;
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
            // Let the Options screen render the loading state before Carto's
            // synchronous game-thread export begins.
            _exportDueUtc = DateTime.UtcNow.AddMilliseconds(250);
            SetState("queued", "Starting map export...");
        }

        internal void Tick(bool playable, World world)
        {
            if (_disposed) return;
            if (_wasPlayable && !playable)
            {
                _cityGeneration++;
                _jobCancellation?.Cancel();
                _activeJob = 0;
                _exporting = false;
                _currentUrl = null;
                _currentSnapshot = null;
                _currentSnapshotPath = null;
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
            if (_exportRequested && DateTime.UtcNow >= _exportDueUtc)
            {
                _exportRequested = false;
                ExportCurrentCity(world);
            }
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

            // The settings callback runs on the game thread. Carto accesses ECS here, so do
            // not send the export to Task.Run.
            _exporting = true;
            var job = _activeJob = ++_jobSequence;
            _jobCancellation = new CancellationTokenSource();
            var cancellation = _jobCancellation.Token;
            SetState("exporting", "Exporting the current city through Carto...");
            var generation = _cityGeneration;
            string path = null;
            try
            {
                var root = GetDefaultDataRoot();
                var snapshotsDirectory = GetSnapshotsDirectory();
                Directory.CreateDirectory(snapshotsDirectory);
                var styles = NormalizeDirectoryPath(Path.Combine(Application.persistentDataPath, "ModsData", "Carto", "Styles"));
                path = Path.Combine(root, "staging", Guid.NewGuid().ToString("N"));
                Log.Info("SKYLENS Atlas export started; staging: " + path);
                var cartoOptions = _carto.Export(path, world);
                Log.Info("SKYLENS Atlas Carto export finished; capturing extra snapshot data...");
                ExtraSnapshotData.Capture(path, world, cartoOptions);
                if (_disposed || generation != _cityGeneration)
                {
                    _exporting = false;
                    DeleteStaging(path);
                    return;
                }
                SetState("preparing", "Preparing and checking map data...");
                var context = SynchronizationContext.Current;
                if (context == null)
                {
                    SnapshotResult result = null;
                    Exception error = null;
                    try
                    {
                        _housekeeping?.Wait();
                        result = SnapshotBuilder.Prepare(path, snapshotsDirectory, styles, cancellation);
                    }
                    catch (Exception ex) { error = ex; }
                    finally { DeleteStaging(path); }
                    FinishSnapshot(result, error, generation, job);
                    return;
                }
                var stagingPath = path;
                Task.Run(() =>
                {
                    try
                    {
                        _housekeeping?.Wait();
                        return SnapshotBuilder.Prepare(stagingPath, snapshotsDirectory, styles, cancellation);
                    }
                    finally { DeleteStaging(stagingPath); }
                }).ContinueWith(task => context.Post(_ =>
                    FinishSnapshot(task.Status == TaskStatus.RanToCompletion ? task.Result : null,
                        task.IsFaulted ? task.Exception.GetBaseException() :
                        task.IsCanceled ? new OperationCanceledException("Snapshot preparation was cancelled.") : null,
                        generation, job), null));
            }
            catch (Exception ex)
            {
                _exporting = false;
                _activeJob = 0;
                _jobCancellation?.Cancel();
                if (path != null) DeleteStaging(path);
                SetState("error", "Export failed: " + ex.Message);
                Log.Error(ex.ToString());
            }
        }

        private static void DeleteStaging(string path)
        {
            try { if (Directory.Exists(path)) Directory.Delete(path, true); }
            catch (Exception ex) { Log.Warn("Could not remove staging folder: " + ex.Message); }
        }

        private void FinishSnapshot(SnapshotResult snapshot, Exception error, int generation, int job)
        {
            if (_disposed || generation != _cityGeneration || job != _activeJob || !_wasPlayable) return;
            _exporting = false;
            _activeJob = 0;
            _jobCancellation = null;
            if (error != null)
            {
                SetState("error", "Snapshot failed: " + error.Message);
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
                SetState("ready", "Map ready: " + _currentSnapshot +
                    (snapshot.Warnings > 0 ? " (" + snapshot.Warnings + " optional output warnings)" : ""));
                Log.Info("SKYLENS Atlas snapshot ready: " + normalizedPath);
                OpenBrowser();
            }
            catch (Exception ex)
            {
                SetState("error", _currentUrl == null ?
                    "Snapshot ready, but the map server could not start: " + ex.Message :
                    "Browser did not open. Use Reopen map or open: " + _currentUrl);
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
                        targetToSelect = normalizedSnapshot;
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
