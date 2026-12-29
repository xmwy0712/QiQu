package cn.qiqu.pilot;

import android.content.Context;
import android.content.SharedPreferences;

/**
 * 齐取首页布局模式与独立偏好。
 *
 * 仅保存布局模式一个整数，使用独立于主题/深浅偏好的私有 SharedPreferences 文件
 * （qiqu_home_layout），不改动 HomeTheme 的主题与外观模式存储。
 * 布局模式：0 紧凑型（保留原首页与弹窗模块管理）；1 分散型（默认，首页/模块管理/个人中心三页）。
 * 首次读取且无布局偏好时，只读参考欢迎引导偏好（qiqu_welcome_guide 的 guide_seen）：
 * 已看过引导的老用户沿用旧默认紧凑型，未看过引导的新用户使用默认分散型，并在首次读取时
 * 持久化该布局选择，避免后续反转，且不写入引导偏好。
 * 仅主应用首页窗口读取和写入；内置副账号、外部模块与拼多多桌面进程不读取本偏好。
 */
public final class HomeLayout {

    public static final int LAYOUT_COMPACT = 0;
    public static final int LAYOUT_SPREAD = 1;
    public static final int LAYOUT_DEFAULT = LAYOUT_SPREAD;

    public static final String PREFS_NAME = "qiqu_home_layout";
    public static final String KEY_LAYOUT_MODE = "layout_mode";

    private static final String WELCOME_GUIDE_PREFS_NAME = "qiqu_welcome_guide";
    private static final String KEY_WELCOME_GUIDE_SEEN = "guide_seen";

    private HomeLayout() {
    }

    public static boolean isValidLayout(int layoutMode) {
        return layoutMode == LAYOUT_COMPACT || layoutMode == LAYOUT_SPREAD;
    }

    /** 无效值统一回退默认 1（分散型）。 */
    public static int normalizeLayout(int layoutMode) {
        return isValidLayout(layoutMode) ? layoutMode : LAYOUT_DEFAULT;
    }

    public static String layoutLabel(int layoutMode) {
        return normalizeLayout(layoutMode) == LAYOUT_SPREAD ? "分散型" : "紧凑型";
    }

    /**
     * 读取独立布局偏好；无布局值时按是否已看过欢迎引导确定首次默认布局并持久化
     * （已看过引导沿用旧默认紧凑型，未看过引导用默认分散型，不写引导偏好）；
     * 读取异常回退默认分散型。
     */
    public static int loadLayoutMode(Context context) {
        if (context == null) return LAYOUT_DEFAULT;
        try {
            SharedPreferences prefs = layoutPreferences(context);
            if (prefs == null) return LAYOUT_DEFAULT;
            if (prefs.contains(KEY_LAYOUT_MODE)) {
                return normalizeLayout(prefs.getInt(KEY_LAYOUT_MODE, LAYOUT_DEFAULT));
            }
            int initialLayout = hasSeenWelcomeGuide(context) ? LAYOUT_COMPACT : LAYOUT_DEFAULT;
            persistLayoutMode(prefs, initialLayout);
            return initialLayout;
        } catch (RuntimeException ignored) {
            return LAYOUT_DEFAULT;
        }
    }

    /** 仅写入布局模式单个整数，不影响主题色与深浅偏好。 */
    public static void saveLayoutMode(Context context, int layoutMode) {
        if (context == null) return;
        try {
            persistLayoutMode(layoutPreferences(context), layoutMode);
        } catch (RuntimeException ignored) {
            // 写入失败时保留原布局，不影响主流程。
        }
    }

    private static boolean hasSeenWelcomeGuide(Context context) {
        SharedPreferences guidePrefs = welcomeGuidePreferences(context);
        return guidePrefs != null && guidePrefs.getBoolean(KEY_WELCOME_GUIDE_SEEN, false);
    }

    private static void persistLayoutMode(SharedPreferences prefs, int layoutMode) {
        if (prefs == null) return;
        try {
            SharedPreferences.Editor editor = prefs.edit();
            if (editor != null) {
                editor.putInt(KEY_LAYOUT_MODE, normalizeLayout(layoutMode)).apply();
            }
        } catch (RuntimeException ignored) {
            // 写入失败时保留原布局，不影响主流程。
        }
    }

    private static SharedPreferences layoutPreferences(Context context) {
        return targetContext(context).getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private static SharedPreferences welcomeGuidePreferences(Context context) {
        return targetContext(context).getSharedPreferences(WELCOME_GUIDE_PREFS_NAME, Context.MODE_PRIVATE);
    }

    private static Context targetContext(Context context) {
        Context app = context.getApplicationContext();
        return app != null ? app : context;
    }
}
