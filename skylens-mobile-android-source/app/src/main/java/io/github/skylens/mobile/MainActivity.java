package io.github.skylens.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.database.Cursor;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.OpenableColumns;
import android.text.InputType;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.text.DateFormat;
import java.text.NumberFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import io.github.skylens.mobile.core.ImportCancelledException;
import io.github.skylens.mobile.core.ImportException;
import io.github.skylens.mobile.core.Importer;
import io.github.skylens.mobile.core.Library;
import io.github.skylens.mobile.core.MapEntry;
import io.github.skylens.mobile.core.Progress;

/** 地图库：导入快照（ZIP 或文件夹）、列出、重命名、删除、打开。 */
public class MainActivity extends Activity {
    private static final int REQ_ZIP = 1001;
    private static final int REQ_TREE = 1002;

    private static final int BG = 0xFF0C141D;
    private static final int PANEL = 0xFF13202E;
    private static final int PANEL_IMPORT = 0xFF142433;
    private static final int PANEL_INSET = 0xFF0D1723;
    private static final int PANEL2 = 0xFF1B2C3E;
    private static final int LINE = 0xFF233649;
    private static final int LINE_IMPORT = 0xFF2C565E;
    private static final int TEXT = 0xFFEAF2F7;
    private static final int MUTED = 0xFF8AA0B4;
    private static final int SUBTLE = 0xFF6B8298;
    private static final int ACCENT = 0xFF42BFA6;
    private static final int ACCENT_BRIGHT = 0xFF7EE0C6;
    private static final int ACCENT_STRONG = 0xFF26937E;
    private static final int ACCENT_CHIP_BG = 0x2442BFA6;
    private static final int DANGER_BG = 0x1AE5646B;
    private static final int DANGER_LINE = 0x55E5646B;
    private static final int DANGER_TEXT = 0xFFFFB5BA;
    private static final int RIPPLE_LIGHT = 0x30FFFFFF;
    private static final int RIPPLE_ACCENT = 0x267EE0C6;

    private static boolean libraryInitialized;

    private Library library;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Handler ui = new Handler(Looper.getMainLooper());

    private LinearLayout listView;
    private TextView emptyView;
    private TextView countView;
    private View overlay;
    private TextView progressMessage;
    private TextView progressPercent;
    private ProgressBar bar;
    private Button cancelButton;

    private boolean busy;
    private volatile boolean cancelRequested;

    private interface Job {
        List<MapEntry> run(Progress progress) throws IOException;
    }

    // ------------------------------------------------------------ 生命周期

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(BG);
        getWindow().setNavigationBarColor(BG);
        try {
            library = new Library(new File(getFilesDir(), "library"));
            synchronized (MainActivity.class) {
                if (!libraryInitialized) {
                    library.init();
                    libraryInitialized = true;
                }
            }
        } catch (IOException e) {
            Toast.makeText(this, "无法初始化地图库：" + e.getMessage(), Toast.LENGTH_LONG).show();
            finish();
            return;
        }
        setContentView(buildUi());
        refresh();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (library != null && !busy) refresh();
    }

    @Override
    protected void onDestroy() {
        worker.shutdown();
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (busy) requestCancel();
        else super.onBackPressed();
    }

    // ------------------------------------------------------------ 界面

    private View buildUi() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(BG);

        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setOverScrollMode(View.OVER_SCROLL_IF_CONTENT_SCROLLS);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(dp(16), dp(20), dp(16), dp(28));
        scroll.addView(content, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // 顶部品牌栏
        LinearLayout brandRow = new LinearLayout(this);
        brandRow.setOrientation(LinearLayout.HORIZONTAL);
        brandRow.setGravity(Gravity.CENTER_VERTICAL);

        FrameLayout logoBadge = new FrameLayout(this);
        GradientDrawable logoBg = new GradientDrawable(
                GradientDrawable.Orientation.TL_BR, new int[]{0xFF173D4C, 0xFF0E2432});
        logoBg.setCornerRadius(dp(13));
        logoBg.setStroke(dp(1), 0xFF2B4D61);
        logoBadge.setBackground(logoBg);
        logoBadge.setElevation(dp(3));
        LogoView logoView = new LogoView(this);
        FrameLayout.LayoutParams logoParams = new FrameLayout.LayoutParams(dp(28), dp(28), Gravity.CENTER);
        logoBadge.addView(logoView, logoParams);
        LinearLayout.LayoutParams badgeParams = new LinearLayout.LayoutParams(dp(46), dp(46));
        badgeParams.rightMargin = dp(12);
        brandRow.addView(logoBadge, badgeParams);

        LinearLayout brandCopy = new LinearLayout(this);
        brandCopy.setOrientation(LinearLayout.VERTICAL);
        LinearLayout titleRow = new LinearLayout(this);
        titleRow.setOrientation(LinearLayout.HORIZONTAL);
        titleRow.setGravity(Gravity.CENTER_VERTICAL);
        TextView brandTitle = text("SKYLENS", 22, TEXT, true);
        brandTitle.setLetterSpacing(0.02f);
        titleRow.addView(brandTitle);

        TextView versionChip = text(appVersionTag(), 11, ACCENT_BRIGHT, true);
        versionChip.setPadding(dp(8), dp(2), dp(8), dp(2));
        versionChip.setBackground(rounded(ACCENT_CHIP_BG, dp(99), 0x5542BFA6));
        LinearLayout.LayoutParams chipParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        chipParams.leftMargin = dp(8);
        titleRow.addView(versionChip, chipParams);
        brandCopy.addView(titleRow);

        TextView subtitle = text("离线浏览《城市：天际线 2》地图、3D 与统计", 12.5f, MUTED, false);
        subtitle.setPadding(0, dp(2), 0, 0);
        brandCopy.addView(subtitle);
        brandRow.addView(brandCopy, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        content.addView(brandRow);

        // 导入卡片
        LinearLayout importCard = card(PANEL_IMPORT, LINE_IMPORT);
        importCard.setPadding(dp(16), dp(14), dp(16), dp(15));
        TextView importTitle = text("导入城市快照", 15.5f, TEXT, true);
        importCard.addView(importTitle);
        TextView hint = text("推荐直接选择电脑整理好的快照 ZIP，也支持包含快照或 dist/data 的文件夹。", 12.5f, MUTED, false);
        hint.setLineSpacing(dp(2), 1f);
        hint.setPadding(0, dp(4), 0, dp(12));
        importCard.addView(hint);

        LinearLayout buttons = new LinearLayout(this);
        buttons.setOrientation(LinearLayout.HORIZONTAL);
        Button zip = actionButton("选择 ZIP…", ButtonStyle.PRIMARY);
        zip.setOnClickListener(v -> pickZip());
        Button folder = actionButton("选择文件夹…", ButtonStyle.SECONDARY);
        folder.setOnClickListener(v -> pickFolder());
        buttons.addView(zip, weighted(1.15f, 0, 0, dp(5), 0));
        buttons.addView(folder, weighted(1.0f, dp(5), 0, 0, 0));
        importCard.addView(buttons);

        LinearLayout.LayoutParams cardParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        cardParams.topMargin = dp(16);
        content.addView(importCard, cardParams);

        // 列表标题
        LinearLayout head = new LinearLayout(this);
        head.setOrientation(LinearLayout.HORIZONTAL);
        head.setGravity(Gravity.CENTER_VERTICAL);
        head.addView(text("我的地图", 16, TEXT, true));
        countView = text("", 11.5f, MUTED, true);
        countView.setPadding(dp(9), dp(2), dp(9), dp(2));
        countView.setBackground(rounded(PANEL, dp(99), LINE));
        LinearLayout.LayoutParams countParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        countParams.leftMargin = dp(8);
        head.addView(countView, countParams);
        LinearLayout.LayoutParams headParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        headParams.topMargin = dp(22);
        headParams.bottomMargin = dp(10);
        content.addView(head, headParams);

        listView = new LinearLayout(this);
        listView.setOrientation(LinearLayout.VERTICAL);
        content.addView(listView, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        emptyView = text("还没有导入任何地图。\n点击上方「选择 ZIP…」或「选择文件夹…」即可开始。", 13.5f, MUTED, false);
        emptyView.setGravity(Gravity.CENTER);
        emptyView.setLineSpacing(dp(4), 1f);
        emptyView.setPadding(dp(18), dp(30), dp(18), dp(30));
        emptyView.setBackground(rounded(0x5513202E, dp(16), LINE));
        content.addView(emptyView, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView footer = text("提示：Android 不允许直接选择“下载”等根目录，请选其中的子文件夹，或改用 ZIP。\n"
                + "所有地图仅保存在本应用本地，不会联网读取任何数据。\n"
                + "内置地图前端基于 SKYLENS MAPS（GPL-3.0-only）。", 11.5f, SUBTLE, false);
        footer.setLineSpacing(dp(3), 1f);
        footer.setPadding(dp(2), dp(22), dp(2), dp(4));
        content.addView(footer);

        root.addView(scroll, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        overlay = buildOverlay();
        overlay.setVisibility(View.GONE);
        root.addView(overlay, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        return root;
    }

    private View buildOverlay() {
        FrameLayout layer = new FrameLayout(this);
        layer.setBackgroundColor(0xCC070D14);
        layer.setClickable(true); // 拦截触摸，防止导入时误操作

        LinearLayout panel = card(PANEL, 0xFF35526C);
        panel.setPadding(dp(22), dp(20), dp(22), dp(18));
        panel.setElevation(dp(8));

        LinearLayout headerRow = new LinearLayout(this);
        headerRow.setOrientation(LinearLayout.HORIZONTAL);
        headerRow.setGravity(Gravity.CENTER_VERTICAL);
        TextView title = text("正在导入地图…", 17, TEXT, true);
        headerRow.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        progressPercent = text("", 14, ACCENT_BRIGHT, true);
        headerRow.addView(progressPercent);
        panel.addView(headerRow);

        progressMessage = text("", 13, MUTED, false);
        progressMessage.setPadding(0, dp(6), 0, dp(12));
        panel.addView(progressMessage);

        bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(1000);
        bar.setProgressTintList(ColorStateList.valueOf(ACCENT));
        bar.setIndeterminateTintList(ColorStateList.valueOf(ACCENT));
        bar.setProgressBackgroundTintList(ColorStateList.valueOf(0xFF0A121B));
        panel.addView(bar, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(10)));

        TextView note = text("大型城市快照有数百 MB，请保持屏幕常亮，不要切换到其他应用。", 12, SUBTLE, false);
        note.setLineSpacing(dp(2), 1f);
        note.setPadding(0, dp(10), 0, dp(14));
        panel.addView(note);

        cancelButton = actionButton("取消导入", ButtonStyle.SECONDARY);
        cancelButton.setOnClickListener(v -> requestCancel());
        panel.addView(cancelButton, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER);
        params.leftMargin = dp(22);
        params.rightMargin = dp(22);
        layer.addView(panel, params);
        return layer;
    }

    private void refresh() {
        List<MapEntry> maps = library.list();
        listView.removeAllViews();
        NumberFormat numbers = NumberFormat.getIntegerInstance(Locale.CHINA);
        DateFormat dates = DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT);
        for (MapEntry entry : maps) {
            LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            params.bottomMargin = dp(12);
            listView.addView(mapCard(entry, numbers, dates), params);
        }
        boolean empty = maps.isEmpty();
        emptyView.setVisibility(empty ? View.VISIBLE : View.GONE);
        countView.setVisibility(empty ? View.GONE : View.VISIBLE);
        countView.setText(empty ? "" : maps.size() + " 张");
    }

    private View mapCard(final MapEntry entry, NumberFormat numbers, DateFormat dates) {
        LinearLayout card = card(PANEL, LINE);
        card.setPadding(dp(16), dp(15), dp(16), dp(14));
        card.setBackground(ripple(PANEL, dp(16), LINE, RIPPLE_ACCENT));
        card.setClickable(true);
        card.setFocusable(true);
        card.setOnClickListener(v -> openMap(entry.id));

        // 标题行：城市名 + 文件大小胶囊
        LinearLayout titleRow = new LinearLayout(this);
        titleRow.setOrientation(LinearLayout.HORIZONTAL);
        titleRow.setGravity(Gravity.CENTER_VERTICAL);

        TextView title = text(entry.name, 17.5f, TEXT, true);
        title.setSingleLine(true);
        title.setEllipsize(TextUtils.TruncateAt.END);
        titleRow.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        TextView sizeChip = text(Importer.formatBytes(entry.bytes), 11.5f, 0xFFA8C0D4, true);
        sizeChip.setPadding(dp(8), dp(3), dp(8), dp(3));
        sizeChip.setBackground(rounded(PANEL_INSET, dp(8), LINE));
        LinearLayout.LayoutParams sizeParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        sizeParams.leftMargin = dp(8);
        titleRow.addView(sizeChip, sizeParams);
        card.addView(titleRow);

        // 2x2 结构化统计卡片格
        List<String[]> metrics = new ArrayList<>();
        if (entry.buildings >= 0) metrics.add(new String[]{"建筑", numbers.format(entry.buildings)});
        if (entry.roads >= 0) metrics.add(new String[]{"道路", numbers.format(entry.roads)});
        if (entry.pois >= 0) metrics.add(new String[]{"兴趣点", numbers.format(entry.pois)});
        if (entry.routes >= 0) metrics.add(new String[]{"交通线路", numbers.format(entry.routes)});
        if (!metrics.isEmpty()) {
            LinearLayout grid = new LinearLayout(this);
            grid.setOrientation(LinearLayout.VERTICAL);
            LinearLayout.LayoutParams gridParams = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            gridParams.topMargin = dp(11);
            for (int i = 0; i < metrics.size(); i += 2) {
                LinearLayout row = new LinearLayout(this);
                row.setOrientation(LinearLayout.HORIZONTAL);
                LinearLayout.LayoutParams rowParams = new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                if (i > 0) rowParams.topMargin = dp(7);
                row.addView(metricTile(metrics.get(i)[0], metrics.get(i)[1]),
                        weighted(1f, 0, 0, i + 1 < metrics.size() ? dp(3.5f) : 0, 0));
                if (i + 1 < metrics.size()) {
                    row.addView(metricTile(metrics.get(i + 1)[0], metrics.get(i + 1)[1]),
                            weighted(1f, dp(3.5f), 0, 0, 0));
                }
                grid.addView(row, rowParams);
            }
            card.addView(grid, gridParams);
        }

        // 元信息行
        TextView meta = text("导入于 " + dates.format(new Date(entry.importedAtMillis)) + " · ID " + entry.id,
                11.5f, SUBTLE, false);
        meta.setSingleLine(true);
        meta.setEllipsize(TextUtils.TruncateAt.MIDDLE);
        meta.setPadding(0, dp(10), 0, dp(12));
        card.addView(meta);

        // 操作栏：突出「打开地图」
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        Button open = actionButton("打开地图", ButtonStyle.PRIMARY);
        open.setOnClickListener(v -> openMap(entry.id));
        Button rename = actionButton("重命名", ButtonStyle.SECONDARY);
        rename.setOnClickListener(v -> askRename(entry));
        Button delete = actionButton("删除", ButtonStyle.DANGER);
        delete.setOnClickListener(v -> confirmDelete(entry));
        row.addView(open, weighted(1.65f, 0, 0, dp(4), 0));
        row.addView(rename, weighted(1.0f, dp(4), 0, dp(4), 0));
        row.addView(delete, weighted(0.85f, dp(4), 0, 0, 0));
        card.addView(row);
        return card;
    }

    private View metricTile(String label, String value) {
        LinearLayout tile = new LinearLayout(this);
        tile.setOrientation(LinearLayout.VERTICAL);
        tile.setPadding(dp(11), dp(8), dp(11), dp(8));
        tile.setBackground(rounded(PANEL_INSET, dp(10), 0xCC213447));
        tile.addView(text(label, 11, MUTED, false));
        TextView val = text(value, 14.5f, TEXT, true);
        val.setPadding(0, dp(2), 0, 0);
        tile.addView(val);
        return tile;
    }

    private String appVersionTag() {
        try {
            String ver = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            if (ver != null && !ver.isEmpty()) return "v" + ver + " · 离线";
        } catch (Exception ignored) {
            // 回退默认标签
        }
        return "离线地图";
    }

    // ------------------------------------------------------------ 地图操作

    private void openMap(String id) {
        if (busy) return;
        startActivity(new Intent(this, MapActivity.class).putExtra(MapActivity.EXTRA_ID, id));
    }

    private void askRename(final MapEntry entry) {
        final EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_TEXT);
        input.setSingleLine(true);
        input.setText(entry.name);
        input.setSelectAllOnFocus(true);
        FrameLayout holder = new FrameLayout(this);
        holder.setPadding(dp(20), dp(8), dp(20), 0);
        holder.addView(input, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        new AlertDialog.Builder(this)
                .setTitle("重命名地图")
                .setView(holder)
                .setNegativeButton("取消", null)
                .setPositiveButton("保存", (d, w) -> {
                    try {
                        library.rename(entry.id, input.getText().toString());
                        refresh();
                    } catch (IOException e) {
                        Toast.makeText(this, e.getMessage(), Toast.LENGTH_LONG).show();
                    }
                })
                .show();
    }

    private void confirmDelete(final MapEntry entry) {
        new AlertDialog.Builder(this)
                .setTitle("删除“" + entry.name + "”？")
                .setMessage("只会删除导入到本应用里的副本，不会动你原来的文件。")
                .setNegativeButton("取消", null)
                .setPositiveButton("删除", (d, w) -> worker.execute(() -> {
                    String error = null;
                    try {
                        library.remove(entry.id);
                    } catch (IOException e) {
                        error = "删除失败：" + e.getMessage();
                    }
                    final String message = error;
                    ui.post(() -> {
                        if (message != null) Toast.makeText(this, message, Toast.LENGTH_LONG).show();
                        refresh();
                    });
                }))
                .show();
    }

    // ------------------------------------------------------------ 导入

    private void pickZip() {
        if (busy) return;
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                "application/zip", "application/x-zip-compressed", "application/x-zip", "application/octet-stream"});
        launch(intent, REQ_ZIP);
    }

    private void pickFolder() {
        if (busy) return;
        launch(new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), REQ_TREE);
    }

    private void launch(Intent intent, int request) {
        try {
            startActivityForResult(intent, request);
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "找不到系统的文件选择器", Toast.LENGTH_LONG).show();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (resultCode != RESULT_OK || data == null || data.getData() == null) return;
        final Uri uri = data.getData();
        if (requestCode == REQ_ZIP) importZip(uri);
        else if (requestCode == REQ_TREE) importFolder(uri);
    }

    private void importZip(final Uri uri) {
        final String name = queryString(uri, OpenableColumns.DISPLAY_NAME);
        final long size = queryLong(uri, OpenableColumns.SIZE);
        runImport(progress -> {
            try (InputStream in = getContentResolver().openInputStream(uri)) {
                if (in == null) throw new FileNotFoundException("无法打开所选文件");
                return Importer.importZip(in, size, name, library, progress);
            }
        });
    }

    private void importFolder(final Uri treeUri) {
        runImport(progress -> {
            DocumentNode root = DocumentNode.root(this, treeUri);
            return Importer.importTree(root, root.name(), library, progress);
        });
    }

    private void runImport(final Job job) {
        if (busy) return;
        busy = true;
        cancelRequested = false;
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        cancelButton.setEnabled(true);
        overlay.setVisibility(View.VISIBLE);
        applyProgress(-1, "正在准备…");

        final Progress progress = new Progress() {
            private long last;

            @Override public void update(final double fraction, final String message) {
                long now = SystemClock.uptimeMillis();
                if (now - last < 100 && fraction < 1) return;
                last = now;
                ui.post(() -> applyProgress(fraction, message));
            }

            @Override public boolean isCancelled() {
                return cancelRequested;
            }
        };

        worker.execute(() -> {
            List<MapEntry> result = null;
            String error = null;
            boolean cancelled = false;
            try {
                result = job.run(progress);
            } catch (ImportCancelledException e) {
                cancelled = true;
            } catch (ImportException e) {
                error = e.getMessage();
            } catch (IOException e) {
                error = "导入失败：" + e.getMessage();
            } catch (Throwable t) {
                error = "导入失败：" + t;
            }
            final List<MapEntry> imported = result;
            final String message = error;
            final boolean wasCancelled = cancelled;
            ui.post(() -> finishImport(imported, message, wasCancelled));
        });
    }

    private void finishImport(List<MapEntry> imported, String error, boolean cancelled) {
        busy = false;
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        overlay.setVisibility(View.GONE);
        refresh();
        if (cancelled) {
            Toast.makeText(this, "已取消导入", Toast.LENGTH_SHORT).show();
        } else if (error != null) {
            new AlertDialog.Builder(this).setTitle("导入失败").setMessage(error).setPositiveButton("好", null).show();
        } else if (imported != null) {
            StringBuilder names = new StringBuilder();
            for (MapEntry entry : imported) {
                if (names.length() > 0) names.append("、");
                names.append("“").append(entry.name).append("”");
            }
            Toast.makeText(this, "已导入 " + imported.size() + " 张地图：" + names, Toast.LENGTH_LONG).show();
        }
    }

    private void requestCancel() {
        cancelRequested = true;
        cancelButton.setEnabled(false);
        progressMessage.setText("正在取消…");
    }

    private void applyProgress(double fraction, String message) {
        if (cancelRequested) return;
        progressMessage.setText(message == null ? "" : message);
        if (fraction < 0) {
            bar.setIndeterminate(true);
            progressPercent.setText("");
        } else {
            double clamped = Math.max(0.0, Math.min(1.0, fraction));
            bar.setIndeterminate(false);
            bar.setProgress((int) Math.round(clamped * 1000));
            progressPercent.setText(Math.round(clamped * 100) + "%");
        }
    }

    private String queryString(Uri uri, String column) {
        try (Cursor cursor = getContentResolver().query(uri, new String[]{column}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) return cursor.getString(0);
        } catch (RuntimeException ignored) {
            // 查不到名称也没关系
        }
        return "";
    }

    private long queryLong(Uri uri, String column) {
        try (Cursor cursor = getContentResolver().query(uri, new String[]{column}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) return cursor.getLong(0);
        } catch (RuntimeException ignored) {
            // 查不到大小也没关系
        }
        return 0;
    }

    // ------------------------------------------------------------ 小工具

    private enum ButtonStyle { PRIMARY, SECONDARY, DANGER }

    private int dp(float value) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics()));
    }

    private TextView text(String value, float sp, int color, boolean bold) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        view.setTextColor(color);
        if (bold) view.setTypeface(Typeface.DEFAULT_BOLD);
        return view;
    }

    private GradientDrawable rounded(int fill, int radius, int stroke) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(fill);
        drawable.setCornerRadius(radius);
        drawable.setStroke(dp(1), stroke);
        return drawable;
    }

    private Drawable ripple(int fill, int radius, int stroke, int rippleColor) {
        GradientDrawable content = rounded(fill, radius, stroke);
        GradientDrawable mask = new GradientDrawable();
        mask.setColor(Color.WHITE);
        mask.setCornerRadius(radius);
        return new RippleDrawable(ColorStateList.valueOf(rippleColor), content, mask);
    }

    private LinearLayout card(int fill, int stroke) {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(16), dp(14), dp(16), dp(14));
        card.setBackground(rounded(fill, dp(16), stroke));
        card.setElevation(dp(3));
        return card;
    }

    private Button actionButton(String label, ButtonStyle style) {
        Button button = new Button(this);
        button.setText(label);
        button.setAllCaps(false);
        button.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f);
        button.setMinHeight(0);
        button.setMinimumHeight(dp(44));
        button.setPadding(dp(10), dp(6), dp(10), dp(6));
        button.setStateListAnimator(null);
        if (style == ButtonStyle.PRIMARY) {
            button.setTextColor(Color.WHITE);
            button.setTypeface(Typeface.DEFAULT_BOLD);
            button.setBackground(ripple(ACCENT_STRONG, dp(11), ACCENT, RIPPLE_LIGHT));
            button.setElevation(dp(2));
        } else if (style == ButtonStyle.DANGER) {
            button.setTextColor(DANGER_TEXT);
            button.setTypeface(Typeface.DEFAULT);
            button.setBackground(ripple(DANGER_BG, dp(11), DANGER_LINE, 0x33E5646B));
        } else {
            button.setTextColor(TEXT);
            button.setTypeface(Typeface.DEFAULT);
            button.setBackground(ripple(PANEL2, dp(11), LINE, RIPPLE_LIGHT));
        }
        return button;
    }

    private LinearLayout.LayoutParams weighted(float weight, int left, int top, int right, int bottom) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, weight);
        params.setMargins(left, top, right, bottom);
        return params;
    }

    /** 矢量绘制三层等轴测 SKYLENS 标志，无需额外位图资源。 */
    private static final class LogoView extends View {
        private final Paint fillPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint midPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint lowPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path topDiamond = new Path();
        private final Path midChevron = new Path();
        private final Path lowChevron = new Path();

        LogoView(Context context) {
            super(context);
            fillPaint.setStyle(Paint.Style.FILL);
            fillPaint.setColor(0xFF7EE0C6);

            midPaint.setStyle(Paint.Style.STROKE);
            midPaint.setColor(0xFF3FB8A0);
            midPaint.setStrokeCap(Paint.Cap.ROUND);
            midPaint.setStrokeJoin(Paint.Join.ROUND);

            lowPaint.setStyle(Paint.Style.STROKE);
            lowPaint.setColor(0xFF2A8A7A);
            lowPaint.setStrokeCap(Paint.Cap.ROUND);
            lowPaint.setStrokeJoin(Paint.Join.ROUND);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            float w = getWidth();
            float h = getHeight();
            if (w <= 0 || h <= 0) return;
            float sx = w / 32f;
            float sy = h / 32f;
            float stroke = 2.4f * Math.min(sx, sy);
            midPaint.setStrokeWidth(stroke);
            lowPaint.setStrokeWidth(stroke);

            topDiamond.reset();
            topDiamond.moveTo(16f * sx, 4f * sy);
            topDiamond.lineTo(28f * sx, 10.5f * sy);
            topDiamond.lineTo(16f * sx, 17f * sy);
            topDiamond.lineTo(4f * sx, 10.5f * sy);
            topDiamond.close();
            canvas.drawPath(topDiamond, fillPaint);

            midChevron.reset();
            midChevron.moveTo(4f * sx, 15.5f * sy);
            midChevron.lineTo(16f * sx, 22f * sy);
            midChevron.lineTo(28f * sx, 15.5f * sy);
            canvas.drawPath(midChevron, midPaint);

            lowChevron.reset();
            lowChevron.moveTo(4f * sx, 20.5f * sy);
            lowChevron.lineTo(16f * sx, 27f * sy);
            lowChevron.lineTo(28f * sx, 20.5f * sy);
            canvas.drawPath(lowChevron, lowPaint);
        }
    }
}
