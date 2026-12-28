package cn.qiqu.pilot;

import android.animation.ValueAnimator;
import android.graphics.Bitmap;
import android.graphics.BitmapShader;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorFilter;
import android.graphics.LinearGradient;
import android.graphics.Outline;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.RadialGradient;
import android.graphics.Rect;
import android.graphics.Shader;
import android.graphics.drawable.Drawable;
import android.os.Looper;
import android.view.Choreographer;

/**
 * 齐取首页同步方卡与圆形悬浮按钮共用的动态毛玻璃背景（只绘背景，不绘制中心图标或底部文字）。
 *
 * <p>材质：保留原静态配方的左上白色柔光、右下主题色聚焦、半透磨砂雾面、固定种子细颗粒与渐隐边缘高光，
 * 叠加两枚柔边折射光晕；柔焦主题色、折射光晕、底色与雾面按 24 秒闭环缓慢偏移，边缘光以 8 秒周期呼吸。
 * 所有运动仅平移各层渐变图案，卡片轮廓、圆角与内容区不旋转、不位移。方形边界下圆角半径不小于短边一半时
 * 即为圆形，因此同一份材质可直接用于紧凑方卡与圆形悬浮按钮。</p>
 *
 * <p>约束：仅使用 Canvas 渐变、内置静态噪声贴图与 Choreographer，不读取屏幕、不调用系统实时模糊、
 * 不引入外部资源或依赖。本类稳态 {@link #draw(Canvas)} 与帧回调路径不创建对象。</p>
 *
 * <p>动效接口：构造后初始停止，显示静态帧。调用方按可见性调用 {@link #setMotionEnabled(boolean)}：
 * 可见时传 true，不可见/销毁时传 false；重复调用安全，不会叠加帧回调。系统禁用动画时
 * （动画时长缩放为 0，{@link ValueAnimator#areAnimatorsEnabled()} 为 false）不会驱动任何帧；
 * 恢复后在下一次 {@code draw} 或下一次调用本方法时继续。帧回调按约 24fps 节流，关闭时冻结当前相位，
 * 再次开启从冻结相位继续。</p>
 *
 * <p>构造参数：{@code fillColor} 传 {@code colors.accentSoft}，其 RGB 作为底色身体参与着色；
 * {@code radiusPx}/{@code strokePx} 为像素圆角与外框高光宽度。{@code colors.night} 为 true 时
 * 自动采用低亮度高光、较小主题色占比、底部压暗与更轻的折射光晕，保护暗色文字/图标对比。</p>
 */
public final class SyncGlassDrawable extends Drawable {

    // ==================== 视觉参数集中调校区 ====================
    // 光向：归一化卡片坐标，默认从左上 (0, 0) 照向右下 (1, 1)。
    private static final float LIGHT_FROM_X = 0.00f;
    private static final float LIGHT_FROM_Y = 0.00f;
    private static final float LIGHT_TO_X = 1.00f;
    private static final float LIGHT_TO_Y = 1.00f;

    // 柔焦光斑：依次为【左上白晕、右上浅主题色、左下雾面、右下主题色】。
    // x/y 为相对卡片宽高的 0..1 坐标；半径为 max(宽, 高) 的倍数。
    private static final float[] BOKEH_X = {0.13f, 0.84f, 0.14f, 0.85f};
    private static final float[] BOKEH_Y = {0.06f, 0.19f, 0.83f, 0.84f};
    private static final float[] BOKEH_RADIUS_LIGHT = {0.80f, 0.56f, 0.58f, 0.76f};
    private static final float[] BOKEH_RADIUS_DARK = {0.74f, 0.52f, 0.55f, 0.76f};
    private static final float[] BOKEH_CENTER_ALPHA_LIGHT = {0.42f, 0.24f, 0.18f, 0.40f};
    private static final float[] BOKEH_MID_ALPHA_LIGHT = {0.16f, 0.08f, 0.05f, 0.15f};
    private static final float[] BOKEH_CENTER_ALPHA_DARK = {0.10f, 0.085f, 0.05f, 0.15f};
    private static final float[] BOKEH_MID_ALPHA_DARK = {0.035f, 0.028f, 0.015f, 0.05f};
    private static final float BOKEH_MID_STOP = 0.54f;
    private static final float TOP_RIGHT_LIFT_LIGHT = 0.24f;
    private static final float TOP_RIGHT_LIFT_DARK = 0.10f;

    // 折射光晕：两枚透明内芯的柔边圆环，白晕在右上、主题色晕在左下，峰值位于半径 84% 处。
    // 使用独立低 alpha 层，峰值不超过原光斑量级，避免冲淡文字/图标对比。
    private static final int HALO_COUNT = 2;
    private static final float[] HALO_X = {0.68f, 0.30f};
    private static final float[] HALO_Y = {0.30f, 0.66f};
    private static final float[] HALO_RADIUS = {0.48f, 0.44f};
    private static final float[] HALO_STOPS = {0f, 0.54f, 0.72f, 0.84f, 1f};
    private static final float HALO_MID_FACTOR = 0.55f;
    private static final float[] HALO_PEAK_ALPHA_LIGHT = {0.15f, 0.13f};
    private static final float[] HALO_PEAK_ALPHA_DARK = {0.06f, 0.075f};

    // 底色渐变：fillColor（accentSoft）为身体，左上向白提亮，右下向 accent 染色。
    private static final float[] BASE_STOPS = {0f, 0.30f, 0.64f, 1f};
    private static final float BASE_TL_WHITE_LIGHT = 0.54f;
    private static final float BASE_MID_WHITE_LIGHT = 0.22f;
    private static final float BASE_MID_ACCENT_LIGHT = 0.22f;
    private static final float BASE_BR_ACCENT_LIGHT = 0.58f;
    private static final float BASE_TL_WHITE_DARK = 0.09f;
    private static final float BASE_MID_WHITE_DARK = 0.045f;
    private static final float BASE_MID_ACCENT_DARK = 0.10f;
    private static final float BASE_BR_ACCENT_DARK = 0.22f;
    private static final float BASE_LAYER_ALPHA_LIGHT = 0.88f;
    private static final float BASE_LAYER_ALPHA_DARK = 0.93f;

    // 半透磨砂雾面：沿光向由乳白薄雾平滑过渡到透明。
    private static final float[] MIST_STOPS = {0f, 0.42f, 1f};
    private static final float MIST_TOP_ALPHA_LIGHT = 0.48f;
    private static final float MIST_MID_ALPHA_LIGHT = 0.22f;
    private static final float MIST_TOP_ALPHA_DARK = 0.09f;
    private static final float MIST_MID_ALPHA_DARK = 0.025f;

    // 暗色底部压暗：仅 colors.night 生效，保护底部文字与图标区域对比。
    private static final float[] NIGHT_SCRIM_STOPS = {0.34f, 0.70f, 1f};
    private static final float NIGHT_SCRIM_MID_ALPHA = 0.025f;
    private static final float NIGHT_SCRIM_BOTTOM_ALPHA = 0.16f;

    // 渐隐边缘高光：前四段白色由亮渐隐，后两段右下主题色收边。
    private static final float[] EDGE_STOPS = {0f, 0.20f, 0.44f, 0.60f, 0.82f, 1f};
    private static final float[] EDGE_ALPHA_LIGHT = {0.75f, 0.60f, 0.16f, 0.04f, 0.16f, 0.36f};
    private static final float[] EDGE_ALPHA_DARK = {0.28f, 0.18f, 0.05f, 0.04f, 0.14f, 0.26f};
    private static final float EDGE_ACCENT_LIFT_LIGHT = 0.30f;

    // 极细静态颗粒：固定种子 64×64 平铺；暗色整体减半，避免脏灰感影响对比。
    private static final int GRAIN_TILE_SIZE = 64;
    private static final int GRAIN_MAX_WHITE_ALPHA = 20;
    private static final int GRAIN_MAX_DARK_ALPHA = 16;
    private static final float GRAIN_LAYER_ALPHA_LIGHT = 0.72f;
    private static final float GRAIN_LAYER_ALPHA_DARK = 0.40f;

    // ==================== 动态参数 ====================
    // 控制帧率约 24fps；VSync 抖动时用累加器保持平均帧率，长时间卡顿后不跳相。
    private static final long FRAME_INTERVAL_NS = 41_666_667L;
    private static final long MAX_FRAME_GAP_NS = 250_000_000L;
    // 24 秒无缝闭环：所有平移为 1×/2× 谐波，边缘呼吸为 3× 谐波（8 秒一息）。
    private static final long LOOP_DURATION_NS = 24_000_000_000L;
    private static final double TWO_PI = Math.PI * 2.0;

    // 各层平移振幅，单位是 min(宽, 高) 的比例；0 相位时全部归零，回到原静态构图。
    private static final float BASE_SHIFT_X = -0.028f;
    private static final float BASE_SHIFT_Y = -0.024f;
    private static final float MIST_SHIFT_X = 0.040f;
    private static final float MIST_SHIFT_Y = -0.034f;
    private static final float EDGE_SHIFT_X = 0.050f;
    private static final float EDGE_SHIFT_Y = 0.040f;
    private static final float[] BLOB_SHIFT_X = {0.045f, -0.075f, 0.070f, -0.085f};
    private static final float[] BLOB_SHIFT_Y = {0.038f, 0.058f, -0.060f, -0.070f};
    private static final float[] HALO_SHIFT_X = {0.085f, -0.075f};
    private static final float[] HALO_SHIFT_Y = {-0.060f, 0.080f};
    // 边缘呼吸只下调、不超过原静态最大亮度：浅色 70%..100%，暗色 72%..100%。
    private static final float EDGE_BREATH_MIN_LIGHT = 0.70f;
    private static final float EDGE_BREATH_MIN_DARK = 0.72f;

    private static final int BOKEH_COUNT = BOKEH_X.length;
    private static final int LAYER_BASE = 0;
    private static final int LAYER_BLOB_START = 1;
    private static final int LAYER_HALO_START = LAYER_BLOB_START + BOKEH_COUNT;
    private static final int LAYER_MIST = LAYER_HALO_START + HALO_COUNT;
    private static final int LAYER_EDGE = LAYER_MIST + 1;
    private static final int LAYER_COUNT = LAYER_EDGE + 1;

    private final int radiusPx;
    private final int strokePx;
    private final boolean night;
    private final int[] baseColors;
    private final int[] blobTints;
    private final int[] edgeColors;
    private final int[][] haloColors = new int[HALO_COUNT][];
    private final int baseLayerAlpha;
    private final int grainLayerAlpha;
    private final RadialGradient[] blobShaders = new RadialGradient[BOKEH_COUNT];
    private final RadialGradient[] haloShaders = new RadialGradient[HALO_COUNT];

    private final Paint basePaint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.DITHER_FLAG);
    private final Paint blobPaint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.DITHER_FLAG);
    private final Paint haloPaint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.DITHER_FLAG);
    private final Paint mistPaint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.DITHER_FLAG);
    private final Paint scrimPaint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.DITHER_FLAG);
    private final Paint grainPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint edgePaint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.DITHER_FLAG);

    // 预分配的运动结果缓存；每帧只覆盖数值，不创建对象。
    private final float[] layerShiftX = new float[LAYER_COUNT];
    private final float[] layerShiftY = new float[LAYER_COUNT];

    private ColorFilter colorFilter;
    private int drawableAlpha = 255;
    private int shaderWidth = -1;
    private int shaderHeight = -1;
    private float clipRadius;
    private float edgeInset;
    private float edgeRadius;
    private boolean hasEdge;
    private int edgePulseAlpha = 255;

    // 动效状态：仅持有 Drawable 自身与回调，不持有 Context/View，避免生命周期泄漏。
    private long motionTimeNanos;
    private boolean motionRequested;
    private boolean frameCallbackPosted;
    private long lastFrameTimeNanos;
    private long frameAccumulatorNanos;
    private Choreographer choreographer;
    private final Choreographer.FrameCallback frameCallback = new Choreographer.FrameCallback() {
        @Override
        public void doFrame(long frameTimeNanos) {
            onMotionFrame(frameTimeNanos);
        }
    };

    /**
     * @param colors     当前主题解析后的展示色，只读取 night/accent；不可为 null
     * @param fillColor  方卡/悬浮按钮底色，传 {@code colors.accentSoft}；其 RGB 作为底色身体实际参与着色
     * @param radiusPx   圆角半径（像素），负值按 0 处理；方形边界下不小于短边一半时呈现圆形
     * @param strokePx   边缘高光描边宽度（像素），0 表示不画描边
     */
    public SyncGlassDrawable(HomeTheme.Colors colors, int fillColor, int radiusPx, int strokePx) {
        if (colors == null) {
            throw new IllegalArgumentException("colors must not be null");
        }
        this.radiusPx = Math.max(0, radiusPx);
        this.strokePx = Math.max(0, strokePx);
        this.night = colors.night;

        final int accent = opaque(colors.accent);
        baseColors = new int[]{
            mix(fillColor, Color.WHITE, night ? BASE_TL_WHITE_DARK : BASE_TL_WHITE_LIGHT),
            mix(fillColor, Color.WHITE, night ? BASE_MID_WHITE_DARK : BASE_MID_WHITE_LIGHT),
            mix(fillColor, accent, night ? BASE_MID_ACCENT_DARK : BASE_MID_ACCENT_LIGHT),
            mix(fillColor, accent, night ? BASE_BR_ACCENT_DARK : BASE_BR_ACCENT_LIGHT)
        };

        blobTints = new int[]{
            Color.WHITE,
            mix(accent, Color.WHITE, night ? TOP_RIGHT_LIFT_DARK : TOP_RIGHT_LIFT_LIGHT),
            Color.WHITE,
            accent
        };

        final int edgeAccent = night ? accent : mix(accent, Color.WHITE, EDGE_ACCENT_LIFT_LIGHT);
        final float[] edgeAlphas = night ? EDGE_ALPHA_DARK : EDGE_ALPHA_LIGHT;
        edgeColors = new int[edgeAlphas.length];
        for (int i = 0; i < edgeAlphas.length; i++) {
            final int tint = i < 4 ? Color.WHITE : edgeAccent;
            edgeColors[i] = withAlpha(tint, alphaOf(edgeAlphas[i]));
        }

        final float[] haloPeaks = night ? HALO_PEAK_ALPHA_DARK : HALO_PEAK_ALPHA_LIGHT;
        for (int i = 0; i < HALO_COUNT; i++) {
            final int tint = i == 0 ? Color.WHITE : accent;
            final int peakAlpha = alphaOf(haloPeaks[i]);
            final int midAlpha = Math.min(255, Math.round(peakAlpha * HALO_MID_FACTOR));
            haloColors[i] = new int[]{
                withAlpha(tint, 0),
                withAlpha(tint, 0),
                withAlpha(tint, midAlpha),
                withAlpha(tint, peakAlpha),
                withAlpha(tint, 0)
            };
        }

        baseLayerAlpha = alphaOf(night ? BASE_LAYER_ALPHA_DARK : BASE_LAYER_ALPHA_LIGHT);
        grainLayerAlpha = alphaOf(night ? GRAIN_LAYER_ALPHA_DARK : GRAIN_LAYER_ALPHA_LIGHT);

        edgePaint.setStyle(Paint.Style.STROKE);
        edgePaint.setStrokeJoin(Paint.Join.ROUND);
        edgePaint.setStrokeWidth(this.strokePx);
        grainPaint.setShader(new BitmapShader(
            GrainTile.BITMAP, Shader.TileMode.REPEAT, Shader.TileMode.REPEAT));
    }

    /**
     * 开/关材质流动。构造后默认关闭，首次绘制为静态帧。
     *
     * <p>调用方按可见性开关：可见/恢复时传 {@code true}，不可见/暂停/销毁时传 {@code false}。
     * 重复开启不会叠加帧回调，重复关闭或未开启时关闭均为安全空操作。系统禁用动画时保持静态且不注册回调；
     * 关闭后冻结当前相位，再次开启从当前相位继续，不跳回起点。应在 Drawable 所属 UI 线程调用。</p>
     */
    public void setMotionEnabled(boolean enabled) {
        if (enabled) {
            motionRequested = true;
            startMotionIfAllowed();
        } else {
            motionRequested = false;
            stopMotion();
        }
    }

    @Override
    protected void onBoundsChange(Rect bounds) {
        super.onBoundsChange(bounds);
        if (bounds != null && bounds.width() > 0 && bounds.height() > 0) {
            ensureShaders(bounds.width(), bounds.height());
        }
    }

    @Override
    public void draw(Canvas canvas) {
        if (canvas == null) {
            return;
        }
        final Rect bounds = getBounds();
        if (bounds == null) {
            return;
        }
        final int width = bounds.width();
        final int height = bounds.height();
        if (width <= 0 || height <= 0) {
            return;
        }
        final int alpha = drawableAlpha;
        if (alpha <= 0) {
            return;
        }

        // 仅尺寸变化时重建 Shader；稳态绘制路径不分配对象。
        ensureShaders(width, height);

        // 系统动画开关恢复后，只要本 Drawable 仍有绘制就自动续上（关闭时不会走到这里发帧）。
        if (motionRequested && !frameCallbackPosted) {
            startMotionIfAllowed();
        }
        computeMotion(width, height);

        canvas.save();
        canvas.translate(bounds.left, bounds.top);

        // 1. 底色渐变：accentSoft 身体 + 左上提亮 + 右下主题色，整体缓慢漂移。
        basePaint.setAlpha(scaleAlpha(baseLayerAlpha, alpha));
        drawShiftedRoundRect(canvas, 0f, 0f, width, height,
            clipRadius, layerShiftX[LAYER_BASE], layerShiftY[LAYER_BASE], basePaint);

        // 2. 柔焦光斑：各自沿 1×/2× 谐波轨迹缓慢偏移，全部按固定圆角矩形收形，不溢出。
        blobPaint.setAlpha(alpha);
        for (int i = 0; i < BOKEH_COUNT; i++) {
            blobPaint.setShader(blobShaders[i]);
            drawShiftedRoundRect(canvas, 0f, 0f, width, height, clipRadius,
                layerShiftX[LAYER_BLOB_START + i], layerShiftY[LAYER_BLOB_START + i], blobPaint);
        }

        // 3. 折射光晕：两枚柔边圆环反向游移，在玻璃表面形成流动的折光弧带。
        haloPaint.setAlpha(alpha);
        for (int i = 0; i < HALO_COUNT; i++) {
            haloPaint.setShader(haloShaders[i]);
            drawShiftedRoundRect(canvas, 0f, 0f, width, height, clipRadius,
                layerShiftX[LAYER_HALO_START + i], layerShiftY[LAYER_HALO_START + i], haloPaint);
        }

        // 4. 半透磨砂雾面，缓慢反向漂移。
        mistPaint.setAlpha(alpha);
        drawShiftedRoundRect(canvas, 0f, 0f, width, height,
            clipRadius, layerShiftX[LAYER_MIST], layerShiftY[LAYER_MIST], mistPaint);

        // 5. 暗色底部压暗，固定不动，保护对比。
        if (night) {
            scrimPaint.setAlpha(alpha);
            canvas.drawRoundRect(0f, 0f, width, height, clipRadius, clipRadius, scrimPaint);
        }

        // 6. 极细静态均匀颗粒：固定贴图与位置，避免噪点闪烁。
        grainPaint.setAlpha(scaleAlpha(grainLayerAlpha, alpha));
        canvas.drawRoundRect(0f, 0f, width, height, clipRadius, clipRadius, grainPaint);

        // 7. 渐隐边缘高光：沿边缘缓慢漂移并呼吸，内缩半个描边宽度，完整落在圆角内。
        if (hasEdge) {
            edgePaint.setAlpha(scaleAlpha(edgePulseAlpha, alpha));
            drawShiftedRoundRect(canvas, edgeInset, edgeInset, width - edgeInset, height - edgeInset,
                edgeRadius, layerShiftX[LAYER_EDGE], layerShiftY[LAYER_EDGE], edgePaint);
        }

        canvas.restore();
    }

    @Override
    public void setAlpha(int alpha) {
        final int clamped = Math.max(0, Math.min(255, alpha));
        if (drawableAlpha == clamped) {
            return;
        }
        drawableAlpha = clamped;
        invalidateSelf();
    }

    @Override
    public void setColorFilter(ColorFilter colorFilter) {
        if (this.colorFilter == colorFilter) {
            return;
        }
        this.colorFilter = colorFilter;
        basePaint.setColorFilter(colorFilter);
        blobPaint.setColorFilter(colorFilter);
        haloPaint.setColorFilter(colorFilter);
        mistPaint.setColorFilter(colorFilter);
        scrimPaint.setColorFilter(colorFilter);
        grainPaint.setColorFilter(colorFilter);
        edgePaint.setColorFilter(colorFilter);
        invalidateSelf();
    }

    @Override
    public ColorFilter getColorFilter() {
        return colorFilter;
    }

    @Override
    public int getOpacity() {
        // 半透磨砂背景，不遮挡底层页面。
        return PixelFormat.TRANSLUCENT;
    }

    /** 向外提供圆角/圆形轮廓，便于 RippleDrawable 遮罩、父容器阴影或悬浮按钮裁形复用。 */
    @Override
    public void getOutline(Outline outline) {
        if (outline == null) {
            return;
        }
        final Rect bounds = getBounds();
        if (bounds.isEmpty()) {
            return;
        }
        final float radius = Math.min(radiusPx, Math.min(bounds.width(), bounds.height()) * 0.5f);
        outline.setRoundRect(bounds, radius);
    }

    /**
     * 将 Shader 图案平移 (shiftX, shiftY)，同时让圆角矩形在屏幕上的位置与轮廓保持不变：
     * 先平移画布，再把几何反向偏移相同距离。Shader 随画布移动、几何被抵消回原位，
     * 因此不需要每帧修改 Shader 局部矩阵（部分 Android 版本会克隆矩阵对象）或重建 Shader，
     * 也不使用路径裁剪、不旋转卡片；save/translate/restore 不创建 Java 对象。
     */
    private static void drawShiftedRoundRect(Canvas canvas,
            float left, float top, float right, float bottom, float radius,
            float shiftX, float shiftY, Paint paint) {
        canvas.save();
        canvas.translate(shiftX, shiftY);
        canvas.drawRoundRect(left - shiftX, top - shiftY, right - shiftX, bottom - shiftY,
            radius, radius, paint);
        canvas.restore();
    }

    /** 按当前相位计算各层平移量、边缘呼吸 alpha；写入预分配数组/字段，不分配对象。 */
    private void computeMotion(int width, int height) {
        final float unit = Math.min(width, height);
        final double theta = TWO_PI * ((double) motionTimeNanos / (double) LOOP_DURATION_NS);
        final float s1 = (float) Math.sin(theta);
        final float s2 = (float) Math.sin(theta * 2.0);
        final float c1 = (float) Math.cos(theta);

        layerShiftX[LAYER_BASE] = unit * BASE_SHIFT_X * s1;
        layerShiftY[LAYER_BASE] = unit * BASE_SHIFT_Y * s2;

        // 四个光斑：第 3 个（左下）横纵谐波互换，其余同相但方向/幅度各异，形成缓慢错落的流动。
        for (int i = 0; i < BOKEH_COUNT; i++) {
            final boolean swap = i == 2;
            layerShiftX[LAYER_BLOB_START + i] = unit * BLOB_SHIFT_X[i] * (swap ? s2 : s1);
            layerShiftY[LAYER_BLOB_START + i] = unit * BLOB_SHIFT_Y[i] * (swap ? s1 : s2);
        }

        // 两枚光晕：第 2 枚横纵互换，与柔焦光斑错相游移。
        for (int i = 0; i < HALO_COUNT; i++) {
            final boolean swap = i == 1;
            layerShiftX[LAYER_HALO_START + i] = unit * HALO_SHIFT_X[i] * (swap ? s2 : s1);
            layerShiftY[LAYER_HALO_START + i] = unit * HALO_SHIFT_Y[i] * (swap ? s1 : s2);
        }

        layerShiftX[LAYER_MIST] = unit * MIST_SHIFT_X * s1;
        layerShiftY[LAYER_MIST] = unit * MIST_SHIFT_Y * s2;

        layerShiftX[LAYER_EDGE] = unit * EDGE_SHIFT_X * s1;
        layerShiftY[LAYER_EDGE] = unit * EDGE_SHIFT_Y * s2;

        // 边缘呼吸使用三倍角 cos(3θ) = 4cos³θ - 3cosθ，周期 8 秒；θ=0 时为原静态满高光。
        final float c3 = 4f * c1 * c1 * c1 - 3f * c1;
        final float breathMix = 0.5f + 0.5f * c3;
        final float minBreath = night ? EDGE_BREATH_MIN_DARK : EDGE_BREATH_MIN_LIGHT;
        final float breath = minBreath + (1f - minBreath) * breathMix;
        edgePulseAlpha = Math.max(0, Math.min(255, Math.round(255f * breath)));
    }

    private void startMotionIfAllowed() {
        if (!motionRequested || frameCallbackPosted) {
            return;
        }
        if (!ValueAnimator.areAnimatorsEnabled()) {
            return;
        }
        if (Looper.myLooper() == null) {
            return;
        }
        if (choreographer == null) {
            choreographer = Choreographer.getInstance();
        }
        lastFrameTimeNanos = 0L;
        frameAccumulatorNanos = 0L;
        frameCallbackPosted = true;
        choreographer.postFrameCallback(frameCallback);
    }

    private void stopMotion() {
        if (frameCallbackPosted && choreographer != null) {
            choreographer.removeFrameCallback(frameCallback);
        }
        frameCallbackPosted = false;
        lastFrameTimeNanos = 0L;
        frameAccumulatorNanos = 0L;
    }

    private void postMotionFrame() {
        if (choreographer == null) {
            return;
        }
        frameCallbackPosted = true;
        choreographer.postFrameCallback(frameCallback);
    }

    /** Choreographer 帧回调：约 24fps 更新相位并请求重绘；禁用动画/关闭时不再续投。 */
    private void onMotionFrame(long frameTimeNanos) {
        frameCallbackPosted = false;
        if (!motionRequested) {
            lastFrameTimeNanos = 0L;
            frameAccumulatorNanos = 0L;
            return;
        }
        if (!ValueAnimator.areAnimatorsEnabled()) {
            // 系统设置可能在运行中被关闭：当帧立即停表，保留当前相位，不续投回调。
            lastFrameTimeNanos = 0L;
            frameAccumulatorNanos = 0L;
            return;
        }

        if (lastFrameTimeNanos == 0L) {
            lastFrameTimeNanos = frameTimeNanos;
        } else {
            long elapsed = frameTimeNanos - lastFrameTimeNanos;
            lastFrameTimeNanos = frameTimeNanos;
            if (elapsed < 0L) {
                frameAccumulatorNanos = 0L;
            } else {
                if (elapsed > MAX_FRAME_GAP_NS) {
                    // 后台停顿/长卡顿后丢弃余量、只推进一帧，避免相位跳变。
                    frameAccumulatorNanos = 0L;
                    elapsed = FRAME_INTERVAL_NS;
                }
                frameAccumulatorNanos += elapsed;
                if (frameAccumulatorNanos >= FRAME_INTERVAL_NS) {
                    frameAccumulatorNanos %= FRAME_INTERVAL_NS;
                    // 累加器只负责按约 24fps 节流；每次实际出帧固定前进一帧相位，
                    // 不把累计余量重复计入相位，避免动画比真实时间快。
                    motionTimeNanos += FRAME_INTERVAL_NS;
                    if (motionTimeNanos >= LOOP_DURATION_NS) {
                        motionTimeNanos -= LOOP_DURATION_NS;
                    }
                    // 先续投下一帧再请求重绘：即使自定义 Callback 同步回调 draw()，
                    // frameCallbackPosted 已为 true，不会重复注册帧回调。
                    postMotionFrame();
                    invalidateSelf();
                    return;
                }
            }
        }
        postMotionFrame();
    }

    private void ensureShaders(int width, int height) {
        if (width == shaderWidth && height == shaderHeight) {
            return;
        }
        shaderWidth = width;
        shaderHeight = height;

        final float w = width;
        final float h = height;
        final float maxSide = Math.max(w, h);
        clipRadius = Math.min(radiusPx, Math.min(w, h) * 0.5f);

        basePaint.setShader(new LinearGradient(
            w * LIGHT_FROM_X, h * LIGHT_FROM_Y,
            w * LIGHT_TO_X, h * LIGHT_TO_Y,
            baseColors, BASE_STOPS, Shader.TileMode.CLAMP));

        final float[] radii = night ? BOKEH_RADIUS_DARK : BOKEH_RADIUS_LIGHT;
        final float[] centerAlphas = night ? BOKEH_CENTER_ALPHA_DARK : BOKEH_CENTER_ALPHA_LIGHT;
        final float[] midAlphas = night ? BOKEH_MID_ALPHA_DARK : BOKEH_MID_ALPHA_LIGHT;
        for (int i = 0; i < BOKEH_COUNT; i++) {
            final int tint = blobTints[i];
            blobShaders[i] = new RadialGradient(
                w * BOKEH_X[i], h * BOKEH_Y[i], maxSide * radii[i],
                new int[]{
                    withAlpha(tint, alphaOf(centerAlphas[i])),
                    withAlpha(tint, alphaOf(midAlphas[i])),
                    withAlpha(tint, 0)
                },
                new float[]{0f, BOKEH_MID_STOP, 1f},
                Shader.TileMode.CLAMP);
        }

        for (int i = 0; i < HALO_COUNT; i++) {
            haloShaders[i] = new RadialGradient(
                w * HALO_X[i], h * HALO_Y[i], maxSide * HALO_RADIUS[i],
                haloColors[i], HALO_STOPS, Shader.TileMode.CLAMP);
        }

        mistPaint.setShader(new LinearGradient(
            w * LIGHT_FROM_X, h * LIGHT_FROM_Y,
            w * LIGHT_TO_X, h * LIGHT_TO_Y,
            new int[]{
                withAlpha(Color.WHITE, alphaOf(night ? MIST_TOP_ALPHA_DARK : MIST_TOP_ALPHA_LIGHT)),
                withAlpha(Color.WHITE, alphaOf(night ? MIST_MID_ALPHA_DARK : MIST_MID_ALPHA_LIGHT)),
                withAlpha(Color.WHITE, 0)
            },
            MIST_STOPS, Shader.TileMode.CLAMP));

        if (night) {
            scrimPaint.setShader(new LinearGradient(
                0f, 0f, 0f, h,
                new int[]{
                    withAlpha(Color.BLACK, 0),
                    withAlpha(Color.BLACK, alphaOf(NIGHT_SCRIM_MID_ALPHA)),
                    withAlpha(Color.BLACK, alphaOf(NIGHT_SCRIM_BOTTOM_ALPHA))
                },
                NIGHT_SCRIM_STOPS, Shader.TileMode.CLAMP));
        } else {
            scrimPaint.setShader(null);
        }

        edgeInset = strokePx * 0.5f;
        hasEdge = strokePx > 0 && w > strokePx && h > strokePx;
        if (hasEdge) {
            final float left = edgeInset;
            final float top = edgeInset;
            final float edgeW = w - strokePx;
            final float edgeH = h - strokePx;
            edgeRadius = Math.max(0f, clipRadius - edgeInset);
            edgePaint.setShader(new LinearGradient(
                left + edgeW * LIGHT_FROM_X, top + edgeH * LIGHT_FROM_Y,
                left + edgeW * LIGHT_TO_X, top + edgeH * LIGHT_TO_Y,
                edgeColors, EDGE_STOPS, Shader.TileMode.CLAMP));
        } else {
            edgeRadius = 0f;
            edgePaint.setShader(null);
        }
    }

    /** 固定种子静态颗粒贴图，进程内共享一份只读 Bitmap；只在类加载时创建一次。 */
    private static final class GrainTile {
        static final Bitmap BITMAP = create();

        private static Bitmap create() {
            final int size = GRAIN_TILE_SIZE;
            final int[] pixels = new int[size * size];
            int state = 0x6D2B79F5;
            for (int i = 0; i < pixels.length; i++) {
                state ^= state << 13;
                state ^= state >>> 17;
                state ^= state << 5;
                final int sample = state & 0xFF;
                final int strength = Math.abs(sample - 128);
                if (sample >= 128) {
                    final int a = GRAIN_MAX_WHITE_ALPHA * strength / 128;
                    pixels[i] = Color.argb(a, 255, 255, 255);
                } else {
                    final int a = GRAIN_MAX_DARK_ALPHA * strength / 128;
                    pixels[i] = Color.argb(a, 0, 0, 0);
                }
            }
            final Bitmap bitmap = Bitmap.createBitmap(pixels, size, size, Bitmap.Config.ARGB_8888);
            bitmap.setHasAlpha(true);
            return bitmap;
        }
    }

    private static int opaque(int color) {
        return Color.rgb(Color.red(color), Color.green(color), Color.blue(color));
    }

    private static int withAlpha(int color, int alpha) {
        return Color.argb(
            Math.max(0, Math.min(255, alpha)),
            Color.red(color), Color.green(color), Color.blue(color));
    }

    private static int alphaOf(float fraction) {
        final float clamped = Math.max(0f, Math.min(1f, fraction));
        return Math.round(255f * clamped);
    }

    private static int scaleAlpha(int layerAlpha, int drawableAlpha) {
        return (layerAlpha * drawableAlpha + 127) / 255;
    }

    private static int mix(int base, int overlay, float overlayWeight) {
        final float w = Math.max(0f, Math.min(1f, overlayWeight));
        final float own = 1f - w;
        return Color.rgb(
            Math.round(Color.red(base) * own + Color.red(overlay) * w),
            Math.round(Color.green(base) * own + Color.green(overlay) * w),
            Math.round(Color.blue(base) * own + Color.blue(overlay) * w));
    }
}
