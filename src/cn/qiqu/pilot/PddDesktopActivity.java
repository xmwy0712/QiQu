package cn.qiqu.pilot;

import android.os.Build;
import android.view.View;
import android.webkit.WebView;

import java.util.ArrayList;

/**
 * 拼多多电脑网页登录独立桌面窗口。
 *
 * 在 AndroidManifest.xml 中声明为 android:exported="false" 且 android:process=":pddDesktop"。
 * 类加载时的静态初始化会先于本进程内任何 WebView / CookieManager 创建执行
 * WebView.setDataDirectorySuffix，从而与主进程的默认 WebView 登录存储隔离；
 * 不读取、不复制 Cookie，也不回退到主界面旧移动登录 profile。
 */
public class PddDesktopActivity extends MainActivity {

    private static final String DESKTOP_PROFILE_SUFFIX = "pdd_desktop";
    private static final boolean PROFILE_READY;
    private static final String PROFILE_ERROR;

    private boolean autoSyncResultSent = false;

    static {
        boolean ready = false;
        String error = "";
        if (Build.VERSION.SDK_INT < 28) {
            error = "拼多多独立桌面窗口需要 Android 9（API 28）及以上系统；当前系统不会打开桌面窗口，也不会回退使用主界面或旧移动登录存储。";
        } else {
            try {
                WebView.setDataDirectorySuffix(DESKTOP_PROFILE_SUFFIX);
                ready = true;
            } catch (Throwable t) {
                error = "无法创建拼多多独立桌面登录存储，已阻止打开桌面窗口；不会读取、复制或回退到主界面旧移动登录存储。";
            }
        }
        PROFILE_READY = ready;
        PROFILE_ERROR = error;
    }

    @Override
    protected String startupBlockedMessage() {
        return PROFILE_READY ? null : PROFILE_ERROR;
    }

    @Override
    protected boolean isDesktopWindow() {
        return true;
    }

    @Override
    protected boolean isDesktopAutoSyncLaunch() {
        return PddDesktopLauncher.isAutoSyncIntent(getIntent());
    }

    @Override
    protected void onDesktopStartupBlocked(String message) {
        if (isDesktopAutoSyncLaunch() && !autoSyncResultSent) {
            autoSyncResultSent = true;
            PddDesktopLauncher.finishWithSyncResult(
                this,
                PddDesktopLauncher.getSyncToken(getIntent()),
                "失败（桌面隔离不可用）",
                getPlatformRowColor(PDD_PLATFORM_INDEX),
                new ArrayList<String>(),
                false
            );
            return;
        }
        super.onDesktopStartupBlocked(message);
    }

    @Override
    protected void onDesktopSyncFinished(boolean stopped) {
        if (!isDesktopAutoSyncLaunch() || autoSyncResultSent) return;
        autoSyncResultSent = true;
        String rowText = getPlatformRowText(PDD_PLATFORM_INDEX);
        if (stopped && (rowText == null || rowText.isEmpty() || "待同步".equals(rowText))) {
            rowText = "已停止";
        }
        PddDesktopLauncher.finishWithSyncResult(
            this,
            PddDesktopLauncher.getSyncToken(getIntent()),
            rowText,
            getPlatformRowColor(PDD_PLATFORM_INDEX),
            copyResultBlocks(),
            stopped
        );
    }

    @Override
    protected void customizeModeUi() {
        boolean autoSync = isDesktopAutoSyncLaunch();
        developerModeEnabled = !autoSync && PddDesktopLauncher.isDevModeIntent(getIntent());
        if (platformButtons != null) {
            for (int i = 0; i < platformButtons.length; i++) {
                if (platformButtons[i] == null) continue;
                if (i == PDD_PLATFORM_INDEX) {
                    platformButtons[i].setVisibility(autoSync ? View.GONE : View.VISIBLE);
                    platformButtons[i].setText("拼多多订单页");
                    platformButtons[i].setContentDescription("重新打开拼多多订单页");
                } else {
                    platformButtons[i].setVisibility(View.GONE);
                }
            }
        }
        // 桌面窗口不提供淘宝/京东入口；一键同步联动模式保持全屏纯进度条覆盖底层 WebView，
        // 手动打开时默认顶栏仅保留“返回/清除”，开发者模式开启后显示“验证当前页”。
        if (settingsButton != null) {
            settingsButton.setVisibility(View.GONE);
        }
        if (homeModuleManagerButton != null) {
            homeModuleManagerButton.setVisibility(View.GONE);
        }
        if (homeCustomModulesContainer != null) {
            homeCustomModulesContainer.setVisibility(View.GONE);
        }
        if (homeModulesSectionView != null) {
            homeModulesSectionView.setVisibility(View.GONE);
        }
        if (checkButton != null) {
            checkButton.setText("同步拼多多");
            checkButton.setVisibility(View.GONE);
        }
        if (stopButton != null) {
            stopButton.setVisibility(View.VISIBLE);
        }
        if (verifyButton != null) {
            verifyButton.setText("验证当前页");
            verifyButton.setVisibility((!autoSync && developerModeEnabled) ? View.VISIBLE : View.GONE);
        }
        applyDeveloperModeUi();
        if (clearButton != null) {
            clearButton.setVisibility(autoSync ? View.GONE : View.VISIBLE);
            clearButton.setText(clearButtonLabel());
        }
        if (summaryPanelView != null) {
            summaryPanelView.setVisibility(View.VISIBLE);
        }
        if (autoSync) {
            resetSyncProgress(667, "正在检查拼多多桌面订单页…");
            setUiMode(UI_MODE_SYNCING);
        } else {
            setUiMode(UI_MODE_WEB);
        }
    }

    @Override
    protected String clearButtonLabel() {
        return "清除桌面登录";
    }

    @Override
    protected String clearDialogTitle() {
        return "清除拼多多桌面登录？";
    }

    @Override
    protected String clearDialogMessage() {
        return "仅清除本桌面窗口的拼多多登录、桌面网页缓存与表单数据。\n"
            + "不会读取、复制或清除主界面淘宝、京东登录；下次打开桌面窗口需重新登录。";
    }

    @Override
    protected String clearDialogPositive() {
        return "清除桌面登录";
    }

    @Override
    protected String clearDoneStatus() {
        return "已清除桌面登录状态、桌面网页缓存、表单数据与本地物流详情；主界面淘宝、京东登录独立保留。";
    }
}
