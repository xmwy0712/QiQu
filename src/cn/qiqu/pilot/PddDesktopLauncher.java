package cn.qiqu.pilot;

import android.app.Activity;
import android.content.Intent;

import java.util.ArrayList;

/**
 * 主进程内唯一的拼多多桌面窗口启动入口与结果回传封装。
 *
 * 仅发起指向本应用非导出 Activity 的显式内部 Intent；使用 PddDesktopActivity.class
 * 类字面量不会触发其静态初始化，确保独立桌面存储后缀只在 :pddDesktop 进程设置，
 * 不影响主进程 WebView/Cookie 存储。
 */
final class PddDesktopLauncher {

    static final String EXTRA_AUTO_SYNC = "cn.qiqu.pilot.EXTRA_AUTO_SYNC";
    static final String EXTRA_SYNC_TOKEN = "cn.qiqu.pilot.EXTRA_SYNC_TOKEN";
    static final String EXTRA_DEV_MODE = "cn.qiqu.pilot.EXTRA_DEV_MODE";
    static final String EXTRA_RESULT_SYNC_TOKEN = "cn.qiqu.pilot.EXTRA_RESULT_SYNC_TOKEN";
    static final String EXTRA_RESULT_ROW_TEXT = "cn.qiqu.pilot.EXTRA_RESULT_ROW_TEXT";
    static final String EXTRA_RESULT_ROW_COLOR = "cn.qiqu.pilot.EXTRA_RESULT_ROW_COLOR";
    static final String EXTRA_RESULT_BLOCKS = "cn.qiqu.pilot.EXTRA_RESULT_BLOCKS";
    static final String EXTRA_RESULT_STOPPED = "cn.qiqu.pilot.EXTRA_RESULT_STOPPED";

    private PddDesktopLauncher() {
    }

    static boolean open(Activity from) {
        if (from == null) return false;
        try {
            Intent intent = new Intent(from, PddDesktopActivity.class);
            from.startActivity(intent);
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    static boolean openWithDevMode(Activity from, boolean devMode) {
        if (from == null) return false;
        try {
            Intent intent = new Intent(from, PddDesktopActivity.class);
            intent.putExtra(EXTRA_DEV_MODE, devMode);
            from.startActivity(intent);
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    static boolean isDevModeIntent(Intent intent) {
        if (intent == null) return false;
        try {
            return intent.getBooleanExtra(EXTRA_DEV_MODE, false);
        } catch (Throwable t) {
            return false;
        }
    }

    static boolean openForSync(Activity from, int requestCode, long syncToken) {
        if (from == null) return false;
        try {
            Intent intent = new Intent(from, PddDesktopActivity.class);
            intent.putExtra(EXTRA_AUTO_SYNC, true);
            intent.putExtra(EXTRA_SYNC_TOKEN, syncToken);
            from.startActivityForResult(intent, requestCode);
            suppressTransition(from);
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    static boolean isAutoSyncIntent(Intent intent) {
        if (intent == null) return false;
        try {
            return intent.getBooleanExtra(EXTRA_AUTO_SYNC, false);
        } catch (Throwable t) {
            return false;
        }
    }

    static long getSyncToken(Intent intent) {
        if (intent == null) return -1L;
        try {
            return intent.getLongExtra(EXTRA_SYNC_TOKEN, -1L);
        } catch (Throwable t) {
            return -1L;
        }
    }

    static long getResultSyncToken(Intent data) {
        if (data == null) return -1L;
        try {
            return data.getLongExtra(EXTRA_RESULT_SYNC_TOKEN, -1L);
        } catch (Throwable t) {
            return -1L;
        }
    }

    static String getResultRowText(Intent data) {
        if (data == null) return "";
        try {
            String s = data.getStringExtra(EXTRA_RESULT_ROW_TEXT);
            return s == null ? "" : s;
        } catch (Throwable t) {
            return "";
        }
    }

    static int getResultRowColor(Intent data, int fallback) {
        if (data == null) return fallback;
        try {
            return data.getIntExtra(EXTRA_RESULT_ROW_COLOR, fallback);
        } catch (Throwable t) {
            return fallback;
        }
    }

    static ArrayList<String> getResultBlocks(Intent data) {
        if (data == null) return null;
        try {
            return data.getStringArrayListExtra(EXTRA_RESULT_BLOCKS);
        } catch (Throwable t) {
            return null;
        }
    }

    static boolean getResultStopped(Intent data, boolean fallback) {
        if (data == null) return fallback;
        try {
            return data.getBooleanExtra(EXTRA_RESULT_STOPPED, fallback);
        } catch (Throwable t) {
            return fallback;
        }
    }

    static void finishWithSyncResult(Activity activity, long syncToken, String rowText,
                                     int rowColor, ArrayList<String> blocks, boolean stopped) {
        if (activity == null) return;
        try {
            Intent data = new Intent();
            data.putExtra(EXTRA_RESULT_SYNC_TOKEN, syncToken);
            String safeRow = rowText == null ? "" : (rowText.length() > 80 ? rowText.substring(0, 80) : rowText);
            data.putExtra(EXTRA_RESULT_ROW_TEXT, safeRow);
            data.putExtra(EXTRA_RESULT_ROW_COLOR, rowColor);
            data.putExtra(EXTRA_RESULT_STOPPED, stopped);
            ArrayList<String> safeBlocks = new ArrayList<String>();
            if (blocks != null) {
                for (int i = 0; i < blocks.size() && safeBlocks.size() < 6; i++) {
                    String b = blocks.get(i);
                    if (b == null || b.isEmpty()) continue;
                    safeBlocks.add(b.length() > 1000 ? b.substring(0, 1000) : b);
                }
            }
            data.putStringArrayListExtra(EXTRA_RESULT_BLOCKS, safeBlocks);
            activity.setResult(stopped ? Activity.RESULT_CANCELED : Activity.RESULT_OK, data);
        } catch (Throwable ignored) {
            try {
                activity.setResult(Activity.RESULT_CANCELED);
            } catch (Throwable ignoredAgain) { /* ignore */ }
        }
        activity.finish();
        suppressTransition(activity);
    }

    @SuppressWarnings("deprecation")
    private static void suppressTransition(Activity activity) {
        if (activity == null) return;
        try {
            activity.overridePendingTransition(0, 0);
        } catch (Throwable ignored) { /* ignore */ }
    }
}
