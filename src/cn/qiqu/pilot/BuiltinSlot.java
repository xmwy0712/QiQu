package cn.qiqu.pilot;

import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewDatabase;

import java.io.File;
import java.util.ArrayList;

/**
 * 内置三站独立副账号窗口（槽位 1..8）。
 *
 * 每个 public static 子类固定一个槽位，并在 AndroidManifest.xml 中声明为
 * 非导出、独立进程 :builtin1..:builtin8。子类静态初始化调用
 * WebView.setDataDirectorySuffix，先于 super.onCreate 完成；失败或 API<28 时
 * 阻止创建 WebView/CookieManager，绝不回退主账号或其它槽位登录存储。
 *
 * 仅复用 MainActivity 的单站登录/自动同步 hook：手动模式只打开该槽位绑定平台的
 * 订单页；自动同步只扫描该单站并回传 RESULT_OK + summary（<=800 字、已脱敏）。
 * 不启动其它平台、不运行额外槽位循环；拼多多副账号保持独立桌面 UA/模式。
 */
public class BuiltinSlot extends MainActivity {

    private static final String EXTRA_SLOT = "slot";
    private static final String EXTRA_SYNC = "sync";
    private static final String EXTRA_WIPE = "wipe";
    private static final String EXTRA_SUMMARY = "summary";
    private static final int MAX_SUMMARY_LENGTH = 800;

    private static boolean PROFILE_READY = false;
    private static String PROFILE_ERROR = "";
    private static boolean CHROMIUM_TOUCHED = false;

    private final int fixedSlot;
    private int resolvedPlatformIndex = -1;
    private boolean startupAllowed = false;
    private boolean wipeHandled = false;
    private boolean wipeClearingAsync = false;
    private boolean resultSent = false;

    protected BuiltinSlot(int slot) {
        this.fixedSlot = slot;
    }

    public int slotNumber() {
        return fixedSlot;
    }

    /* ------------------------------ 固定槽位与静态隔离 ------------------------------ */

    public static class Slot1 extends BuiltinSlot {
        static {
            boolean ready = false;
            String error = "";
            if (Build.VERSION.SDK_INT < 28) {
                error = "内置副账号槽位 1 需要 Android 9（API 28）及以上系统；已拒绝启动且不回退主账号存储。";
            } else {
                try {
                    WebView.setDataDirectorySuffix("qiqu_builtin_slot_1");
                    ready = true;
                } catch (Throwable t) {
                    error = "无法创建内置副账号槽位 1 的隔离存储，已阻止启动；不会回退主账号或其他槽位存储。";
                }
            }
            BuiltinSlot.PROFILE_READY = ready;
            BuiltinSlot.PROFILE_ERROR = error;
        }

        public Slot1() {
            super(1);
        }
    }

    public static class Slot2 extends BuiltinSlot {
        static {
            boolean ready = false;
            String error = "";
            if (Build.VERSION.SDK_INT < 28) {
                error = "内置副账号槽位 2 需要 Android 9（API 28）及以上系统；已拒绝启动且不回退主账号存储。";
            } else {
                try {
                    WebView.setDataDirectorySuffix("qiqu_builtin_slot_2");
                    ready = true;
                } catch (Throwable t) {
                    error = "无法创建内置副账号槽位 2 的隔离存储，已阻止启动；不会回退主账号或其他槽位存储。";
                }
            }
            BuiltinSlot.PROFILE_READY = ready;
            BuiltinSlot.PROFILE_ERROR = error;
        }

        public Slot2() {
            super(2);
        }
    }

    public static class Slot3 extends BuiltinSlot {
        static {
            boolean ready = false;
            String error = "";
            if (Build.VERSION.SDK_INT < 28) {
                error = "内置副账号槽位 3 需要 Android 9（API 28）及以上系统；已拒绝启动且不回退主账号存储。";
            } else {
                try {
                    WebView.setDataDirectorySuffix("qiqu_builtin_slot_3");
                    ready = true;
                } catch (Throwable t) {
                    error = "无法创建内置副账号槽位 3 的隔离存储，已阻止启动；不会回退主账号或其他槽位存储。";
                }
            }
            BuiltinSlot.PROFILE_READY = ready;
            BuiltinSlot.PROFILE_ERROR = error;
        }

        public Slot3() {
            super(3);
        }
    }

    public static class Slot4 extends BuiltinSlot {
        static {
            boolean ready = false;
            String error = "";
            if (Build.VERSION.SDK_INT < 28) {
                error = "内置副账号槽位 4 需要 Android 9（API 28）及以上系统；已拒绝启动且不回退主账号存储。";
            } else {
                try {
                    WebView.setDataDirectorySuffix("qiqu_builtin_slot_4");
                    ready = true;
                } catch (Throwable t) {
                    error = "无法创建内置副账号槽位 4 的隔离存储，已阻止启动；不会回退主账号或其他槽位存储。";
                }
            }
            BuiltinSlot.PROFILE_READY = ready;
            BuiltinSlot.PROFILE_ERROR = error;
        }

        public Slot4() {
            super(4);
        }
    }

    public static class Slot5 extends BuiltinSlot {
        static {
            boolean ready = false;
            String error = "";
            if (Build.VERSION.SDK_INT < 28) {
                error = "内置副账号槽位 5 需要 Android 9（API 28）及以上系统；已拒绝启动且不回退主账号存储。";
            } else {
                try {
                    WebView.setDataDirectorySuffix("qiqu_builtin_slot_5");
                    ready = true;
                } catch (Throwable t) {
                    error = "无法创建内置副账号槽位 5 的隔离存储，已阻止启动；不会回退主账号或其他槽位存储。";
                }
            }
            BuiltinSlot.PROFILE_READY = ready;
            BuiltinSlot.PROFILE_ERROR = error;
        }

        public Slot5() {
            super(5);
        }
    }

    public static class Slot6 extends BuiltinSlot {
        static {
            boolean ready = false;
            String error = "";
            if (Build.VERSION.SDK_INT < 28) {
                error = "内置副账号槽位 6 需要 Android 9（API 28）及以上系统；已拒绝启动且不回退主账号存储。";
            } else {
                try {
                    WebView.setDataDirectorySuffix("qiqu_builtin_slot_6");
                    ready = true;
                } catch (Throwable t) {
                    error = "无法创建内置副账号槽位 6 的隔离存储，已阻止启动；不会回退主账号或其他槽位存储。";
                }
            }
            BuiltinSlot.PROFILE_READY = ready;
            BuiltinSlot.PROFILE_ERROR = error;
        }

        public Slot6() {
            super(6);
        }
    }

    public static class Slot7 extends BuiltinSlot {
        static {
            boolean ready = false;
            String error = "";
            if (Build.VERSION.SDK_INT < 28) {
                error = "内置副账号槽位 7 需要 Android 9（API 28）及以上系统；已拒绝启动且不回退主账号存储。";
            } else {
                try {
                    WebView.setDataDirectorySuffix("qiqu_builtin_slot_7");
                    ready = true;
                } catch (Throwable t) {
                    error = "无法创建内置副账号槽位 7 的隔离存储，已阻止启动；不会回退主账号或其他槽位存储。";
                }
            }
            BuiltinSlot.PROFILE_READY = ready;
            BuiltinSlot.PROFILE_ERROR = error;
        }

        public Slot7() {
            super(7);
        }
    }

    public static class Slot8 extends BuiltinSlot {
        static {
            boolean ready = false;
            String error = "";
            if (Build.VERSION.SDK_INT < 28) {
                error = "内置副账号槽位 8 需要 Android 9（API 28）及以上系统；已拒绝启动且不回退主账号存储。";
            } else {
                try {
                    WebView.setDataDirectorySuffix("qiqu_builtin_slot_8");
                    ready = true;
                } catch (Throwable t) {
                    error = "无法创建内置副账号槽位 8 的隔离存储，已阻止启动；不会回退主账号或其他槽位存储。";
                }
            }
            BuiltinSlot.PROFILE_READY = ready;
            BuiltinSlot.PROFILE_ERROR = error;
        }

        public Slot8() {
            super(8);
        }
    }

    /* ------------------------------ MainActivity 最小 hook ------------------------------ */

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // 固定槽已由 SlotN 静态初始化调用 WebView.setDataDirectorySuffix，先于此处 super.onCreate 完成；
        // 若静态初始化失败或 API<28，则由 MainActivity.onCreate 的 startupBlockedMessage 阻止。
        super.onCreate(savedInstanceState);
    }

    @Override
    protected String startupBlockedMessage() {
        startupAllowed = false;
        if (!PROFILE_READY) {
            return PROFILE_ERROR.isEmpty()
                ? "内置副账号隔离不可用，已拒绝启动且不回退主账号存储。"
                : PROFILE_ERROR;
        }
        if (!slotIntentMatches()) {
            return "槽位参数不匹配，已拒绝启动内置副账号，也不会回退主账号存储。";
        }
        if (isSlotWipeRaw()) {
            wipeHandled = true;
            if (!CHROMIUM_TOUCHED) {
                deleteIsolatedSuffixDirs("qiqu_builtin_slot_" + fixedSlot);
                return "WIPE_DONE";
            }
            wipeClearingAsync = true;
            return "WIPE_ASYNC";
        }
        try {
            String platform = BuiltinSlotStore.platformForSlot(getApplicationContext(), fixedSlot);
            int idx = BuiltinSlotStore.platformIndex(platform);
            if (platform == null || idx < 0) {
                return "当前槽位尚未绑定内置平台，已拒绝启动且不回退主账号存储。";
            }
            resolvedPlatformIndex = idx;
        } catch (Exception e) {
            return "内置副账号槽位存储不可用，已拒绝启动且不回退主账号存储。";
        }
        CHROMIUM_TOUCHED = true;
        startupAllowed = true;
        return null;
    }

    private boolean isSlotWipeRaw() {
        try {
            return getIntent() != null
                && getIntent().getBooleanExtra(EXTRA_WIPE, false);
        } catch (Throwable t) {
            return false;
        }
    }

    private void deleteIsolatedSuffixDirs(String suffix) {
        if (suffix == null || !suffix.equals("qiqu_builtin_slot_" + fixedSlot)) return;
        try {
            File dataDir = getApplicationInfo() == null ? null : new File(getApplicationInfo().dataDir);
            if (dataDir != null) {
                deleteExactChildDir(dataDir, "app_webview_" + suffix, suffix);
            }
        } catch (Throwable ignored) { /* ignore */ }
        try {
            File cacheDir = getCacheDir();
            if (cacheDir != null) {
                deleteExactChildDir(cacheDir, "WebView_" + suffix, suffix);
            }
        } catch (Throwable ignored) { /* ignore */ }
    }

    private static void deleteExactChildDir(File parent, String childName, String requiredSuffix) {
        if (parent == null || childName == null || requiredSuffix == null || requiredSuffix.isEmpty()) return;
        if (!childName.contains(requiredSuffix)) return;
        File target = new File(parent, childName);
        if (!target.exists()) return;
        try {
            String parentPath = parent.getCanonicalPath();
            String targetPath = target.getCanonicalPath();
            if (!targetPath.startsWith(parentPath + File.separator) || !target.getName().equals(childName)) {
                return;
            }
        } catch (Throwable t) {
            return;
        }
        deleteRecursiveBounded(target, 0);
    }

    private static void deleteRecursiveBounded(File file, int depth) {
        if (file == null || depth > 12 || !file.exists()) return;
        if (file.isDirectory()) {
            File[] children = file.listFiles();
            if (children != null) {
                for (int i = 0; i < children.length; i++) {
                    deleteRecursiveBounded(children[i], depth + 1);
                }
            }
        }
        try {
            file.delete();
        } catch (Throwable ignored) { /* ignore */ }
    }

    private void finishWipeAndSuppress() {
        if (resultSent) return;
        resultSent = true;
        setSummaryResult("状态：已清除模块数据");
        finish();
        try { overridePendingTransition(0, 0); } catch (Throwable ignored) { /* ignore */ }
    }

    private void performLiveWipeAndFinish() {
        final Handler h = new Handler(Looper.getMainLooper());
        final Runnable fallback = new Runnable() {
            @Override
            public void run() {
                finishWipeAndSuppress();
            }
        };
        h.postDelayed(fallback, 1500L);
        try {
            final CookieManager cm = CookieManager.getInstance();
            cm.removeAllCookies(new ValueCallback<Boolean>() {
                @Override
                public void onReceiveValue(Boolean value) {
                    try { cm.flush(); } catch (Throwable ignored) { /* ignore */ }
                    h.removeCallbacks(fallback);
                    finishWipeAndSuppress();
                }
            });
            WebStorage.getInstance().deleteAllData();
            WebViewDatabase db = WebViewDatabase.getInstance(this);
            db.clearFormData();
            db.clearHttpAuthUsernamePassword();
            db.clearUsernamePassword();
            cm.flush();
        } catch (Throwable t) {
            h.removeCallbacks(fallback);
            finishWipeAndSuppress();
        }
    }

    private boolean slotIntentMatches() {
        try {
            return getIntent() != null
                && getIntent().getIntExtra(EXTRA_SLOT, -1) == fixedSlot;
        } catch (Throwable t) {
            return false;
        }
    }

    private boolean isSlotAutoSyncRaw() {
        try {
            return getIntent() != null
                && getIntent().getBooleanExtra(EXTRA_SYNC, false);
        } catch (Throwable t) {
            return false;
        }
    }

    @Override
    protected int singleSitePlatformIndex() {
        return resolvedPlatformIndex;
    }

    @Override
    protected String singleSiteDisplayName() {
        return SlotLauncher.displayNameForBuiltin(getApplicationContext(), fixedSlot);
    }

    @Override
    protected boolean isSingleSiteAutoSyncLaunch() {
        return isSlotAutoSyncRaw();
    }

    @Override
    protected boolean isDesktopWindow() {
        // 拼多多副账号保持独立桌面 UA/模式；淘宝/京东副账号走普通单站移动模式。
        return resolvedPlatformIndex == PDD_PLATFORM_INDEX;
    }

    @Override
    protected boolean isDesktopAutoSyncLaunch() {
        return isSlotAutoSyncRaw();
    }

    @Override
    protected void onDesktopStartupBlocked(String message) {
        if (wipeHandled) {
            if (wipeClearingAsync) {
                wipeClearingAsync = false;
                performLiveWipeAndFinish();
            } else {
                finishWipeAndSuppress();
            }
            return;
        }
        if (isSlotAutoSyncRaw()) {
            if (!resultSent) {
                resultSent = true;
                setSummaryResult("状态：失败（槽位隔离不可用）");
                finish();
            }
            return;
        }
        super.onDesktopStartupBlocked(message);
    }

    @Override
    protected void onDesktopSyncFinished(boolean stopped) {
        if (resolvedPlatformIndex != PDD_PLATFORM_INDEX || !isSlotAutoSyncRaw()) return;
        sendSummaryAndFinish(buildBuiltinSummary(stopped));
    }

    @Override
    protected void onSingleSiteSyncFinished(boolean stopped) {
        sendSummaryAndFinish(buildBuiltinSummary(stopped));
    }

    @Override
    protected void customizeModeUi() {
        developerModeEnabled = false;
        if (settingsButton != null) settingsButton.setVisibility(View.GONE);
        if (homeModuleManagerButton != null) homeModuleManagerButton.setVisibility(View.GONE);
        if (homeCustomModulesContainer != null) homeCustomModulesContainer.setVisibility(View.GONE);
        if (homeModulesSectionView != null) homeModulesSectionView.setVisibility(View.GONE);
        if (checkButton != null) checkButton.setVisibility(View.GONE);
        if (verifyButton != null) verifyButton.setVisibility(View.GONE);
        if (platformButtons != null) {
            for (int i = 0; i < platformButtons.length; i++) {
                if (platformButtons[i] != null) platformButtons[i].setVisibility(View.GONE);
            }
        }
        if (clearButton != null) {
            clearButton.setVisibility(View.VISIBLE);
            clearButton.setText(clearButtonLabel());
        }
        if (isDesktopWindow()) {
            if (isSlotAutoSyncRaw()) {
                setUiMode(UI_MODE_SYNCING);
            } else {
                setUiMode(UI_MODE_WEB);
            }
        }
    }

    @Override
    protected String clearButtonLabel() {
        return "清除本模块登录";
    }

    @Override
    protected String clearDialogTitle() {
        return "清除本模块独立登录？";
    }

    @Override
    protected String clearDialogMessage() {
        return "仅清除本模块的独立 WebView 登录、缓存与本地结果；不会读取、复制或清除其他模块登录。";
    }

    @Override
    protected String clearDialogPositive() {
        return "清除本模块登录";
    }

    @Override
    protected String clearDoneStatus() {
        return "已清除本模块登录、网页缓存、表单数据与本地物流详情；其他模块独立保留。";
    }

    @Override
    public void finish() {
        if (!resultSent && startupAllowed && !isSlotAutoSyncRaw() && !isFinishing()) {
            resultSent = true;
            setSummaryResult(buildManualSummary());
        }
        super.finish();
    }

    private void setSummaryResult(String summary) {
        String safe = SlotLauncher.sanitizeSummary(summary);
        if (safe.length() > MAX_SUMMARY_LENGTH) {
            safe = safe.substring(0, MAX_SUMMARY_LENGTH);
        }
        try {
            Intent data = new Intent();
            data.putExtra(EXTRA_SUMMARY, safe);
            setResult(RESULT_OK, data);
        } catch (Throwable ignored) {
            try { setResult(RESULT_CANCELED); } catch (Throwable ignoredAgain) { /* ignore */ }
        }
    }

    private String buildManualSummary() {
        int idx = resolvedPlatformIndex;
        String row = idx >= 0 && idx < 3 ? getPlatformRowText(idx) : "";
        ArrayList<String> blocks = copyResultBlocks();
        if (blocks.isEmpty()
            && (row == null || row.isEmpty() || "待同步".equals(row) || "未检查".equals(row))) {
            return "状态：登录窗口已关闭";
        }
        return buildBuiltinSummary(false);
    }

    private void sendSummaryAndFinish(String summary) {
        if (resultSent) return;
        resultSent = true;
        setSummaryResult(summary);
        finish();
    }

    /**
     * 从现有结果块中只抽取允许的脱敏字段：订单/物流状态、快递公司（承运）、运单尾号
     * （若内核结果提供）、取件码、取件位置与固定结果状态；丢弃最新节点、原因、提示、
     * 包裹原文与任何原始详情文本。
     */
    private String buildBuiltinSummary(boolean stopped) {
        if (stopped) return "状态：已停止";
        int idx = resolvedPlatformIndex;
        if (idx < 0 || idx >= 3) return "状态：失败（槽位不可用）";
        StringBuilder out = new StringBuilder();
        String row = getPlatformRowText(idx);
        if (row != null && !row.isEmpty() && !"待同步".equals(row) && !"未检查".equals(row)) {
            out.append("状态：").append(row);
        }
        ArrayList<String> blocks = copyResultBlocks();
        for (int b = 0; b < blocks.size(); b++) {
            String block = blocks.get(b);
            if (block == null) continue;
            String[] lines = block.replace("\r\n", "\n").replace('\r', '\n').split("\n");
            for (int i = 0; i < lines.length; i++) {
                String line = lines[i] == null ? "" : lines[i].trim();
                if (line.isEmpty()) continue;
                if (line.startsWith("订单状态：") || line.startsWith("物流状态：")
                    || line.startsWith("取件码：") || line.startsWith("取件位置：")
                    || line.startsWith("承运：") || line.startsWith("结果：")) {
                    if (out.length() > 0) out.append('\n');
                    out.append(line);
                }
            }
        }
        if (out.length() == 0) {
            out.append("状态：同步完成");
        }
        String sanitized = SlotLauncher.sanitizeSummary(out.toString());
        if (sanitized.isEmpty()) sanitized = "状态：同步完成";
        return sanitized;
    }
}
