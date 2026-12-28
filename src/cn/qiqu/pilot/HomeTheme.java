package cn.qiqu.pilot;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorFilter;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.RadialGradient;
import android.graphics.Rect;
import android.graphics.Shader;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;

/**
 * 齐取首页主题定义与独立偏好。
 *
 * 仅本类可读写首页主题偏好：独立 MODE_PRIVATE 文件，只保存主题编号与外观模式两个整数。
 * 主题编号：1 暖杏璃、2 雾紫晶、3 松苔露；0 或无效值统一回退默认 3 松苔露。
 * 外观模式：0 跟随系统、1 浅色、2 深色；默认 0 跟随系统。
 * 浅色采用不透明柔色三色渐变与半透明玻璃卡片；深色使用给定背景/卡片/主按钮/文字色。
 * 不保存任何可变的全局静态主题状态，不引入第三方依赖。
 */
public final class HomeTheme {

    /** 旧字段兼容：0 已不是可选主题，不提供配色/入口，读取时统一回退默认 3。 */
    @Deprecated
    public static final int THEME_CLASSIC = 0;
    public static final int THEME_WARM_APRICOT = 1;
    public static final int THEME_MIST_AMETHYST = 2;
    public static final int THEME_PINE_MOSS = 3;
    public static final int THEME_COUNT = 3;
    public static final int THEME_DEFAULT = THEME_PINE_MOSS;

    public static final int MODE_SYSTEM = 0;
    public static final int MODE_LIGHT = 1;
    public static final int MODE_DARK = 2;
    public static final int MODE_COUNT = 3;
    public static final int MODE_DEFAULT = MODE_SYSTEM;

    /** 独立主题偏好文件与唯一两个整数键：主题编号、外观模式。 */
    public static final String PREFS_NAME = "qiqu_home_theme";
    public static final String KEY_THEME_ID = "theme_id";
    public static final String KEY_THEME_MODE = "theme_mode";

    /** 玻璃卡规范：74% 白底 + 1dp 65% 白边 + 16dp 圆角（静态叠色，不做实时模糊）。 */
    public static final float GLASS_FILL_ALPHA = 0.74f;
    public static final float GLASS_STROKE_ALPHA = 0.65f;
    public static final int GLASS_CORNER_DP = 16;
    public static final int GLASS_STROKE_DP = 1;

    /** 主按钮按压态暗 8%。 */
    public static final float PRESSED_DARKEN = 0.08f;

    private HomeTheme() {
    }

    /** 不可变主题定义：同时保存浅色与深色两套精确色值。 */
    public static final class Theme {
        public final int id;
        public final String name;
        /** 旧字段兼容：该主题选项已删除，恒为 false，不参与任何展示或业务判断。 */
        @Deprecated
        public final boolean classic;

        // 浅色：主按钮底/字、白底强调色、三色渐变。
        public final int lightPrimaryBg;
        public final int lightPrimaryText;
        public final int lightAccent;
        public final int lightGradientStart;
        public final int lightGradientMid;
        public final int lightGradientEnd;

        // 深色：背景、卡片、主按钮底/字、主/次文字色。
        public final int nightBackground;
        public final int nightCard;
        public final int nightPrimaryBg;
        public final int nightPrimaryText;
        public final int nightText;
        public final int nightSecondary;

        // 兼容旧调用方的只读字段，统一映射到浅色展示色，不参与任何业务判断。
        public final int primary;
        public final int primaryPressed;
        public final int primarySoft;
        public final int text;
        public final int secondary;
        public final int border;
        public final int track;
        public final int surfaceSubtle;
        public final int card;
        public final int gradientStart;
        public final int gradientMid;
        public final int gradientEnd;

        private Theme(int id, String name,
                      int lightPrimaryBg, int lightPrimaryText, int lightAccent,
                      int lightGradientStart, int lightGradientMid, int lightGradientEnd,
                      int nightBackground, int nightCard, int nightPrimaryBg,
                      int nightPrimaryText, int nightText, int nightSecondary) {
            this.id = id;
            this.name = name;
            this.classic = false;
            this.lightPrimaryBg = lightPrimaryBg;
            this.lightPrimaryText = lightPrimaryText;
            this.lightAccent = lightAccent;
            this.lightGradientStart = lightGradientStart;
            this.lightGradientMid = lightGradientMid;
            this.lightGradientEnd = lightGradientEnd;
            this.nightBackground = nightBackground;
            this.nightCard = nightCard;
            this.nightPrimaryBg = nightPrimaryBg;
            this.nightPrimaryText = nightPrimaryText;
            this.nightText = nightText;
            this.nightSecondary = nightSecondary;

            this.primary = lightAccent;
            this.primaryPressed = darken(lightAccent, PRESSED_DARKEN);
            this.primarySoft = blendWithWhite(lightAccent, 0.86f);
            this.text = lightPrimaryText;
            this.secondary = blendWithWhite(lightPrimaryText, 0.24f);
            this.border = blendWithWhite(lightAccent, 0.72f);
            this.track = blendWithWhite(lightAccent, 0.86f);
            this.surfaceSubtle = blendWithWhite(lightGradientEnd, 0.55f);
            this.card = Color.WHITE;
            this.gradientStart = lightGradientStart;
            this.gradientMid = lightGradientMid;
            this.gradientEnd = lightGradientEnd;
        }
    }

    /** 已按当前主题与明暗解析的展示色集合；只用于绘制，不参与业务判断。 */
    public static final class Colors {
        public final int themeId;
        public final int mode;
        public final boolean night;

        public final int background;
        public final int card;
        public final int accent;
        public final int accentPressed;
        public final int accentSoft;
        public final int accentText;
        public final int primaryButtonBg;
        public final int primaryButtonPressed;
        public final int primaryButtonText;
        public final int text;
        public final int secondary;
        public final int border;
        public final int track;
        public final int surfaceSubtle;
        public final int gradientStart;
        public final int gradientMid;
        public final int gradientEnd;

        public final int danger;
        public final int dangerSoft;
        public final int warn;
        public final int warnSoft;
        public final int success;
        public final int successSoft;
        public final int officialBg;
        public final int officialText;

        public final int glassFill;
        public final int glassStroke;
        public final int ripple;
        public final int statusBar;
        public final int navigationBar;

        private Colors(int themeId, int mode, boolean night, Theme theme) {
            this.themeId = themeId;
            this.mode = mode;
            this.night = night;
            if (night) {
                this.background = theme.nightBackground;
                this.card = theme.nightCard;
                this.accent = theme.nightPrimaryBg;
                this.accentPressed = darken(theme.nightPrimaryBg, PRESSED_DARKEN);
                this.accentSoft = blendColors(theme.nightPrimaryBg, theme.nightCard, 0.78f);
                this.accentText = theme.nightPrimaryText;
                this.primaryButtonBg = theme.nightPrimaryBg;
                this.primaryButtonPressed = darken(theme.nightPrimaryBg, PRESSED_DARKEN);
                this.primaryButtonText = theme.nightPrimaryText;
                this.text = theme.nightText;
                this.secondary = theme.nightSecondary;
                this.border = blendColors(theme.nightCard, theme.nightText, 0.22f);
                this.track = blendColors(theme.nightCard, theme.nightText, 0.13f);
                this.surfaceSubtle = blendColors(theme.nightBackground, theme.nightCard, 0.60f);
                this.gradientStart = theme.nightBackground;
                this.gradientMid = theme.nightCard;
                this.gradientEnd = blendColors(theme.nightCard, theme.nightPrimaryBg, 0.10f);

                this.danger = Color.parseColor("#FFB4AB");
                this.dangerSoft = Color.parseColor("#4A1E1C");
                this.warn = Color.parseColor("#FFD18A");
                this.warnSoft = Color.parseColor("#453317");
                this.success = Color.parseColor("#8AD8A9");
                this.successSoft = Color.parseColor("#17352A");
                this.officialBg = theme.nightPrimaryText;
                this.officialText = Color.WHITE;
                this.glassFill = theme.nightCard;
                this.glassStroke = blendColors(theme.nightCard, theme.nightText, 0.26f);
            } else {
                this.background = theme.lightGradientStart;
                this.card = Color.WHITE;
                this.accent = theme.lightAccent;
                this.accentPressed = darken(theme.lightAccent, PRESSED_DARKEN);
                this.accentSoft = blendWithWhite(theme.lightAccent, 0.86f);
                this.accentText = Color.WHITE;
                this.primaryButtonBg = theme.lightPrimaryBg;
                this.primaryButtonPressed = darken(theme.lightPrimaryBg, 0.06f);
                this.primaryButtonText = theme.lightPrimaryText;
                this.text = theme.lightPrimaryText;
                this.secondary = blendWithWhite(theme.lightPrimaryText, 0.24f);
                this.border = blendWithWhite(theme.lightAccent, 0.72f);
                this.track = blendWithWhite(theme.lightAccent, 0.86f);
                this.surfaceSubtle = blendWithWhite(theme.lightGradientEnd, 0.55f);
                this.gradientStart = theme.lightGradientStart;
                this.gradientMid = theme.lightGradientMid;
                this.gradientEnd = theme.lightGradientEnd;

                this.danger = Color.parseColor("#B3261E");
                this.dangerSoft = Color.parseColor("#FDE8E7");
                this.warn = Color.parseColor("#9A4A00");
                this.warnSoft = Color.parseColor("#FFF1DC");
                this.success = Color.parseColor("#1B6E45");
                this.successSoft = Color.parseColor("#E3F4E9");
                this.officialBg = theme.lightPrimaryText;
                this.officialText = Color.WHITE;
                this.glassFill = glassFillColor();
                this.glassStroke = glassStrokeColor();
            }
            this.ripple = withAlpha(this.accent, night ? 0x36 : 0x26);
            this.statusBar = night ? this.background : theme.lightGradientStart;
            this.navigationBar = night ? this.background : theme.lightGradientEnd;
        }
    }

    public static boolean isValidThemeId(int themeId) {
        return themeId >= THEME_WARM_APRICOT && themeId <= THEME_PINE_MOSS;
    }

    /** 0 与任何越界/无效编号均回退默认 3（松苔露），已选 1/2/3 原样保留。 */
    public static int normalizeThemeId(int themeId) {
        return isValidThemeId(themeId) ? themeId : THEME_DEFAULT;
    }

    public static boolean isValidThemeMode(int mode) {
        return mode >= MODE_SYSTEM && mode <= MODE_DARK;
    }

    /** 无效模式回退默认 0（跟随系统）。 */
    public static int normalizeThemeMode(int mode) {
        return isValidThemeMode(mode) ? mode : MODE_DEFAULT;
    }

    /** 默认展示顺序：松苔露居左（默认），随后暖杏璃、雾紫晶。 */
    public static int[] themeOrder() {
        return new int[]{THEME_PINE_MOSS, THEME_WARM_APRICOT, THEME_MIST_AMETHYST};
    }

    public static String modeLabel(int mode) {
        switch (normalizeThemeMode(mode)) {
            case MODE_LIGHT:
                return "浅色";
            case MODE_DARK:
                return "深色";
            case MODE_SYSTEM:
            default:
                return "跟随系统";
        }
    }

    public static Theme getTheme(int themeId) {
        switch (normalizeThemeId(themeId)) {
            case THEME_WARM_APRICOT:
                return warmApricotTheme();
            case THEME_MIST_AMETHYST:
                return mistAmethystTheme();
            case THEME_PINE_MOSS:
            default:
                return pineMossTheme();
        }
    }

    private static Theme warmApricotTheme() {
        return new Theme(THEME_WARM_APRICOT, "暖杏璃",
            Color.parseColor("#FAD4BC"),
            Color.parseColor("#6E2B0D"),
            Color.parseColor("#BC521F"),
            Color.parseColor("#FFF5EE"),
            Color.parseColor("#FDE6D7"),
            Color.parseColor("#FFFBF7"),
            Color.parseColor("#191310"),
            Color.parseColor("#261D18"),
            Color.parseColor("#F2B18C"),
            Color.parseColor("#3D1807"),
            Color.parseColor("#F7ECE5"),
            Color.parseColor("#C2ACA0"));
    }

    private static Theme mistAmethystTheme() {
        return new Theme(THEME_MIST_AMETHYST, "雾紫晶",
            Color.parseColor("#D9CCFE"),
            Color.parseColor("#321A78"),
            Color.parseColor("#7457D1"),
            Color.parseColor("#F5F2FF"),
            Color.parseColor("#EAE3FE"),
            Color.parseColor("#FAF8FF"),
            Color.parseColor("#13111C"),
            Color.parseColor("#1E1B2B"),
            Color.parseColor("#C3B2FA"),
            Color.parseColor("#231157"),
            Color.parseColor("#EEEAF8"),
            Color.parseColor("#B0A8C7"));
    }

    private static Theme pineMossTheme() {
        return new Theme(THEME_PINE_MOSS, "松苔露",
            Color.parseColor("#C6EAD3"),
            Color.parseColor("#174E2B"),
            Color.parseColor("#2E7D4F"),
            Color.parseColor("#EAF7EF"),
            Color.parseColor("#DCF2E4"),
            Color.parseColor("#F5FBF7"),
            Color.parseColor("#0F1713"),
            Color.parseColor("#18241E"),
            Color.parseColor("#8AD8A9"),
            Color.parseColor("#0D2B19"),
            Color.parseColor("#E6F2EB"),
            Color.parseColor("#9EB5A7"));
    }

    /** 当前系统的 night 配置：uiMode & UI_MODE_NIGHT_MASK。 */
    public static boolean isNightSystem(Context context) {
        if (context == null || context.getResources() == null) return false;
        Configuration config = context.getResources().getConfiguration();
        if (config == null) return false;
        int nightBits = config.uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return nightBits == Configuration.UI_MODE_NIGHT_YES;
    }

    public static boolean isNight(Context context, int mode) {
        int safeMode = normalizeThemeMode(mode);
        if (safeMode == MODE_DARK) return true;
        if (safeMode == MODE_LIGHT) return false;
        return isNightSystem(context);
    }

    /** 兼容旧调用名：返回给定模式相对当前系统是否应采用深色。 */
    public static boolean resolveNight(Context context, int mode) {
        return isNight(context, mode);
    }

    public static Colors colors(Context context, int themeId, int mode) {
        int safeThemeId = normalizeThemeId(themeId);
        int safeMode = normalizeThemeMode(mode);
        boolean night = isNight(context, safeMode);
        return colorsFor(safeThemeId, safeMode, night);
    }

    public static Colors colorsFor(int themeId, boolean night) {
        return colorsFor(normalizeThemeId(themeId), night ? MODE_DARK : MODE_LIGHT, night);
    }

    private static Colors colorsFor(int safeThemeId, int safeMode, boolean night) {
        Theme theme = getTheme(safeThemeId);
        return new Colors(safeThemeId, safeMode, night, theme);
    }

    private static int blendWithWhite(int color, float whiteWeight) {
        return blendColors(color, Color.WHITE, whiteWeight);
    }

    private static int blendColors(int base, int overlay, float overlayWeight) {
        float w = Math.max(0f, Math.min(1f, overlayWeight));
        float own = 1f - w;
        int r = Math.round(Color.red(base) * own + Color.red(overlay) * w);
        int g = Math.round(Color.green(base) * own + Color.green(overlay) * w);
        int b = Math.round(Color.blue(base) * own + Color.blue(overlay) * w);
        return Color.rgb(r, g, b);
    }

    private static int darken(int color, float fraction) {
        float factor = 1f - Math.max(0f, Math.min(1f, fraction));
        return Color.rgb(
            Math.round(Color.red(color) * factor),
            Math.round(Color.green(color) * factor),
            Math.round(Color.blue(color) * factor));
    }

    private static int withAlpha(int color, int alpha) {
        return Color.argb(alpha, Color.red(color), Color.green(color), Color.blue(color));
    }

    /** 74% 白底：0.74 × 255 = 189（0xBD）。 */
    public static int glassFillColor() {
        return Color.argb(Math.round(255f * GLASS_FILL_ALPHA), 255, 255, 255);
    }

    /** 65% 白边：0.65 × 255 = 166（0xA6）。 */
    public static int glassStrokeColor() {
        return Color.argb(Math.round(255f * GLASS_STROKE_ALPHA), 255, 255, 255);
    }

    /** 兼容旧签名：浅色玻璃卡（74% 白底 + 1dp 65% 白边 + 16dp 圆角）。 */
    public static Drawable createGlassCardDrawable(Context context) {
        return createGlassCardDrawable(context, null);
    }

    /** 按当前明暗返回玻璃卡：浅色半透明白玻璃；深色给定卡片色 + 玻璃描边 + 16dp 圆角。 */
    public static Drawable createGlassCardDrawable(Context context, Colors colors) {
        GradientDrawable glass = new GradientDrawable();
        glass.setShape(GradientDrawable.RECTANGLE);
        glass.setColor(colors != null && colors.night ? colors.glassFill : glassFillColor());
        glass.setCornerRadius(dp(context, GLASS_CORNER_DP));
        glass.setStroke(dp(context, GLASS_STROKE_DP),
            colors != null && colors.night ? colors.glassStroke : glassStrokeColor());
        return glass;
    }

    /** 兼容旧签名：按系统明暗返回不透明背景（三色渐变/深色底 + 静态柔光）。 */
    public static Drawable createHomeBackground(Context context, int themeId) {
        return createHomeBackground(context, themeId, MODE_SYSTEM);
    }

    /**
     * 首页/同步遮罩背景：不透明渐变底 + 静态柔光光斑，完整覆盖底层 WebView。
     * 浅色为给定三色 135° 柔色渐变；深色为给定深色底与卡片色过渡；均不实时模糊。
     */
    public static Drawable createHomeBackground(Context context, int themeId, int mode) {
        Colors colors = colors(context, themeId, mode);
        return new SoftGlowBackground(colors);
    }

    private static int dp(Context context, int value) {
        float density = 1f;
        if (context != null && context.getResources() != null) {
            density = context.getResources().getDisplayMetrics().density;
        }
        return Math.round(value * density);
    }

    /** 仅本类使用的独立主题偏好读取；0/无效值回退默认 3。 */
    public static int loadThemeId(Context context) {
        if (context == null) return THEME_DEFAULT;
        try {
            SharedPreferences prefs = themePreferences(context);
            return normalizeThemeId(prefs.getInt(KEY_THEME_ID, THEME_DEFAULT));
        } catch (RuntimeException ignored) {
            return THEME_DEFAULT;
        }
    }

    /** 读取外观模式整数；未保存或无效回退 0 跟随系统。 */
    public static int loadThemeMode(Context context) {
        if (context == null) return MODE_DEFAULT;
        try {
            SharedPreferences prefs = themePreferences(context);
            return normalizeThemeMode(prefs.getInt(KEY_THEME_MODE, MODE_DEFAULT));
        } catch (RuntimeException ignored) {
            return MODE_DEFAULT;
        }
    }

    /** 仅写入主题编号（单个 int 键），由主界面空闲时在“完成”后调用。 */
    public static void saveThemeId(Context context, int themeId) {
        if (context == null) return;
        try {
            themePreferences(context)
                .edit()
                .putInt(KEY_THEME_ID, normalizeThemeId(themeId))
                .apply();
        } catch (RuntimeException ignored) {
            // 偏好写入失败时保持原主题，不影响主流程。
        }
    }

    /** 仅写入外观模式（单个 int 键）。 */
    public static void saveThemeMode(Context context, int mode) {
        if (context == null) return;
        try {
            themePreferences(context)
                .edit()
                .putInt(KEY_THEME_MODE, normalizeThemeMode(mode))
                .apply();
        } catch (RuntimeException ignored) {
            // 偏好写入失败时保持原模式，不影响主流程。
        }
    }

    /** 完成时一次写入两个整数；独立私有偏好文件内不保存任何其他键或类型。 */
    public static void saveThemeSelection(Context context, int themeId, int mode) {
        if (context == null) return;
        try {
            themePreferences(context)
                .edit()
                .putInt(KEY_THEME_ID, normalizeThemeId(themeId))
                .putInt(KEY_THEME_MODE, normalizeThemeMode(mode))
                .apply();
        } catch (RuntimeException ignored) {
            // 偏好写入失败时保持原主题/模式，不影响主流程。
        }
    }

    private static SharedPreferences themePreferences(Context context) {
        Context app = context.getApplicationContext();
        Context target = app != null ? app : context;
        return target.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    /** 静态柔光背景 Drawable：不透明渐变底 + 三个大尺寸径向柔光斑。 */
    private static final class SoftGlowBackground extends Drawable {
        private final Colors colors;
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private LinearGradient baseShader;
        private RadialGradient[] glowShaders;
        private float[] glowX;
        private float[] glowY;
        private float[] glowRadii;
        private int shaderWidth = -1;
        private int shaderHeight = -1;
        private int drawableAlpha = 255;

        SoftGlowBackground(Colors colors) {
            this.colors = colors;
        }

        private void ensureShaders(int width, int height) {
            if (baseShader != null && shaderWidth == width && shaderHeight == height) return;
            shaderWidth = width;
            shaderHeight = height;
            // 135° 三色渐变底：左上到右下，三色均为不透明色。
            baseShader = new LinearGradient(
                0f, 0f, width, height,
                new int[]{colors.gradientStart, colors.gradientMid, colors.gradientEnd},
                null, Shader.TileMode.CLAMP);

            float maxSide = Math.max(width, height);
            glowShaders = new RadialGradient[3];
            glowX = new float[3];
            glowY = new float[3];
            glowRadii = new float[3];

            int whiteCenter = colors.night ? 0x18FFFFFF : 0x99FFFFFF;
            int whiteMid = colors.night ? 0x0AFFFFFF : 0x3DFFFFFF;
            int whiteEdge = 0x00FFFFFF;
            int tintCenter = withAlpha(colors.accent, colors.night ? 0x20 : 0x2E);
            int tintMid = withAlpha(colors.accent, colors.night ? 0x0C : 0x12);
            int tintEdge = withAlpha(colors.accent, 0x00);

            glowX[0] = width * 0.84f;
            glowY[0] = height * 0.10f;
            glowRadii[0] = maxSide * 0.58f;
            glowShaders[0] = new RadialGradient(
                glowX[0], glowY[0], glowRadii[0],
                new int[]{whiteCenter, whiteMid, whiteEdge},
                new float[]{0f, 0.55f, 1f}, Shader.TileMode.CLAMP);

            glowX[1] = width * 0.08f;
            glowY[1] = height * 0.42f;
            glowRadii[1] = maxSide * 0.52f;
            glowShaders[1] = new RadialGradient(
                glowX[1], glowY[1], glowRadii[1],
                new int[]{tintCenter, tintMid, tintEdge},
                new float[]{0f, 0.52f, 1f}, Shader.TileMode.CLAMP);

            glowX[2] = width * 0.92f;
            glowY[2] = height * 0.88f;
            glowRadii[2] = maxSide * 0.48f;
            glowShaders[2] = new RadialGradient(
                glowX[2], glowY[2], glowRadii[2],
                new int[]{colors.night ? 0x10181818 : 0x66FFFFFF,
                    colors.night ? 0x08181818 : 0x24FFFFFF, whiteEdge},
                new float[]{0f, 0.58f, 1f}, Shader.TileMode.CLAMP);
        }

        @Override
        public void draw(Canvas canvas) {
            Rect bounds = getBounds();
            if (canvas == null || bounds == null || bounds.width() <= 0 || bounds.height() <= 0) return;
            int width = bounds.width();
            int height = bounds.height();
            ensureShaders(width, height);

            canvas.save();
            canvas.translate(bounds.left, bounds.top);

            paint.setShader(baseShader);
            paint.setAlpha(255);
            canvas.drawRect(0f, 0f, width, height, paint);

            for (int i = 0; i < glowShaders.length; i++) {
                paint.setShader(glowShaders[i]);
                paint.setAlpha(drawableAlpha);
                canvas.drawCircle(glowX[i], glowY[i], glowRadii[i], paint);
            }

            paint.setShader(null);
            canvas.restore();
        }

        @Override
        public void setAlpha(int alpha) {
            drawableAlpha = alpha;
            invalidateSelf();
        }

        @Override
        public void setColorFilter(ColorFilter colorFilter) {
            paint.setColorFilter(colorFilter);
            invalidateSelf();
        }

        @Override
        public int getOpacity() {
            return PixelFormat.OPAQUE;
        }
    }
}
