package cn.qiqu.pilot;

import android.content.Context;
import android.content.SharedPreferences;

/**
 * 齐取首页布局模式与独立偏好。
 *
 * 仅保存布局模式一个整数，使用独立于主题/深浅偏好的私有 SharedPreferences 文件
 * （qiqu_home_layout），不改动 HomeTheme 的主题与外观模式存储。
 * 布局模式：0 紧凑型（默认，保留原首页与弹窗模块管理）；1 分散型（首页/模块管理/个人中心三页）。
 * 仅主应用首页窗口读取和写入；内置副账号、外部模块与拼多多桌面进程不读取本偏好。
 */
public final class HomeLayout {

    public static final int LAYOUT_COMPACT = 0;
    public static final int LAYOUT_SPREAD = 1;
    public static final int LAYOUT_DEFAULT = LAYOUT_COMPACT;

    public static final String PREFS_NAME = "qiqu_home_layout";
    public static final String KEY_LAYOUT_MODE = "layout_mode";

    private HomeLayout() {
    }

    public static boolean isValidLayout(int layoutMode) {
        return layoutMode == LAYOUT_COMPACT || layoutMode == LAYOUT_SPREAD;
    }

    /** 无效值统一回退默认 0（紧凑型）。 */
    public static int normalizeLayout(int layoutMode) {
        return isValidLayout(layoutMode) ? layoutMode : LAYOUT_DEFAULT;
    }

    public static String layoutLabel(int layoutMode) {
        return normalizeLayout(layoutMode) == LAYOUT_SPREAD ? "分散型" : "紧凑型";
    }

    /** 仅读取独立布局偏好；读取异常回退默认紧凑型。 */
    public static int loadLayoutMode(Context context) {
        if (context == null) return LAYOUT_DEFAULT;
        try {
            SharedPreferences prefs = layoutPreferences(context);
            return normalizeLayout(prefs.getInt(KEY_LAYOUT_MODE, LAYOUT_DEFAULT));
        } catch (RuntimeException ignored) {
            return LAYOUT_DEFAULT;
        }
    }

    /** 仅写入布局模式单个整数，不影响主题色与深浅偏好。 */
    public static void saveLayoutMode(Context context, int layoutMode) {
        if (context == null) return;
        try {
            layoutPreferences(context)
                .edit()
                .putInt(KEY_LAYOUT_MODE, normalizeLayout(layoutMode))
                .apply();
        } catch (RuntimeException ignored) {
            // 写入失败时保留原布局，不影响主流程。
        }
    }

    private static SharedPreferences layoutPreferences(Context context) {
        Context app = context.getApplicationContext();
        Context target = app != null ? app : context;
        return target.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }
}
