package cn.qiqu.pilot;

import android.app.Activity;
import android.app.Dialog;
import android.content.Context;
import android.content.DialogInterface;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Outline;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewOutlineProvider;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.widget.FrameLayout;

import java.util.ArrayList;
import java.util.Random;

/**
 * 独立的快递主题 Canvas 小游戏弹窗。
 *
 * 仅使用原生 Dialog、View、Canvas 与内存状态：不读写存储、不联网、不播放音频、不申请权限。
 * 四款小游戏全部由几何图形原创绘制，配色跟随 HomeTheme.Colors 的明暗与主题色。
 * 所有公开约定入口均为包可见，需在主线程调用。
 */
final class SyncArcade {

    private static final int GAME_COUNT = 4;
    private static final int GAME_RUNNER = 0;
    private static final int GAME_MAZE = 1;
    private static final int GAME_MERGE = 2;
    private static final int GAME_SNAKE = 3;

    private static final long FRAME_DELAY_MS = 16L;

    private final Activity activity;
    private final HomeTheme.Colors colors;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Random random = new Random();

    private final Runnable frameRunnable = new Runnable() {
        @Override
        public void run() {
            runFrame();
        }
    };

    private ArcadeDialog dialog;
    private ArcadeView view;
    private boolean finished;
    private boolean paused;
    private boolean disposed;
    private boolean loopRunning;
    private boolean allowSnake = true;
    private boolean syncMode = false;
    private boolean userPlayed = false;
    private Runnable onSyncDismissListener = null;
    private int syncAvailW = 0;
    private int syncAvailH = 0;
    private int syncTopClearance = 0;
    private int syncCardW = 0;
    private int syncCardH = 0;
    private int syncWinW = 0;
    private int syncWinH = 0;
    private int syncBottomY = 0;
    private int syncShadowPad = 0;
    private long lastFrameNanos;

    SyncArcade(android.app.Activity activity, HomeTheme.Colors colors) {
        this.activity = activity;
        HomeTheme.Colors resolved = colors;
        if (resolved == null && activity != null) {
            resolved = HomeTheme.colors(activity, HomeTheme.THEME_DEFAULT, HomeTheme.MODE_SYSTEM);
        }
        this.colors = resolved;
    }

    /** 手动「玩一局」入口：完整 4 款游戏（含贪吃蛇），不显示同步状态徽标。 */
    void open() {
        openInternal(true, false);
    }

    /** 加载自动直开入口：排除贪吃蛇，仅从 3 款无压力游戏随机并显示同步状态徽标。 */
    void openForSync() {
        openInternal(false, true);
    }

    /** 同步进度卡手动「玩一局」入口：完整 4 款游戏（含贪吃蛇），保留同步状态徽标。 */
    void openFromSyncManual() {
        openInternal(true, true);
    }

    boolean isShowing() {
        return dialog != null && dialog.isShowing();
    }

    void setOnSyncDismissListener(Runnable listener) {
        this.onSyncDismissListener = listener;
    }

    boolean isSyncGameHeldByUser() {
        return syncMode && isShowing() && userPlayed;
    }

    private void markUserPlayed() {
        if (syncMode) {
            userPlayed = true;
        }
    }

    /** 设置同步覆盖层安全内容区尺寸与顶部进度卡底部预留高度，确保游戏不遮挡进度条。 */
    void setSyncBounds(int availW, int availH, int topClearancePx) {
        this.syncAvailW = Math.max(0, availW);
        this.syncAvailH = Math.max(0, availH);
        this.syncTopClearance = Math.max(0, topClearancePx);
    }

    private void computeSyncWindowGeometry() {
        float density = activity.getResources().getDisplayMetrics().density;
        int pad = Math.round(14f * density);
        int availW = syncAvailW > 0 ? syncAvailW : activity.getResources().getDisplayMetrics().widthPixels;
        int availH = syncAvailH > 0
                ? syncAvailH
                : Math.max(Math.round(360f * density),
                        activity.getResources().getDisplayMetrics().heightPixels - Math.round(80f * density));
        int topClear = syncTopClearance > 0 ? syncTopClearance : Math.round(196f * density);
        int freeH = Math.max(Math.round(180f * density), availH - topClear - pad);
        int maxCardW = Math.max(Math.round(180f * density), availW - pad * 2);

        int cardW = Math.min(Math.round(availW * 0.80f), Math.round(340f * density));
        cardW = Math.min(cardW, maxCardW);
        cardW = Math.max(Math.min(Math.round(200f * density), maxCardW), cardW);

        int cardH = Math.min(Math.round(freeH * 0.92f), Math.round(440f * density));
        cardH = Math.min(cardH, freeH);
        cardH = Math.max(Math.min(Math.round(200f * density), freeH), cardH);

        int extraV = Math.max(0, freeH - cardH);
        syncShadowPad = pad;
        syncCardW = cardW;
        syncCardH = cardH;
        syncWinW = Math.min(availW, cardW + pad * 2);
        syncWinH = Math.min(availH, cardH + pad * 2);
        syncBottomY = extraV / 2;
    }

    private void openInternal(boolean includeSnake, boolean isSyncMode) {
        if (disposed || activity == null || colors == null || dialog != null) return;
        if (activity.isFinishing() || activity.isDestroyed()) return;

        this.allowSnake = includeSnake;
        this.syncMode = isSyncMode;
        this.userPlayed = isSyncMode && includeSnake;
        if (isSyncMode) {
            computeSyncWindowGeometry();
        }
        int pool = includeSnake ? GAME_COUNT : (GAME_COUNT - 1);
        final int game = random.nextInt(pool);
        final ArcadeView newView = new ArcadeView(activity);
        newView.startGame(game);
        if (paused) {
            newView.onHostPaused();
        }

        int winW = isSyncMode ? syncWinW : ViewGroup.LayoutParams.MATCH_PARENT;
        int winH = isSyncMode ? syncWinH : ViewGroup.LayoutParams.MATCH_PARENT;
        final ArcadeHostLayout host = new ArcadeHostLayout(activity, newView, isSyncMode);
        final ArcadeDialog newDialog = new ArcadeDialog(activity);
        newDialog.setContentView(host, new ViewGroup.LayoutParams(winW, winH));
        Window preWindow = newDialog.getWindow();
        if (preWindow != null) {
            configureWindow(preWindow);
            preWindow.setLayout(winW, winH);
        }
        newDialog.setOnDismissListener(new DialogInterface.OnDismissListener() {
            @Override
            public void onDismiss(DialogInterface d) {
                onDialogDismissed();
            }
        });

        dialog = newDialog;
        view = newView;
        loopRunning = false;
        lastFrameNanos = 0L;

        try {
            newDialog.show();
            Window window = newDialog.getWindow();
            if (window != null) {
                window.setLayout(winW, winH);
                configureWindow(window);
            }
        } catch (RuntimeException e) {
            dialog = null;
            view = null;
            newDialog.setOnDismissListener(null);
            newView.disposeView();
            try {
                newDialog.dismiss();
            } catch (RuntimeException ignored) {
                // 窗口尚未建立时无需再次释放。
            }
            return;
        }

        if (!paused) {
            startLoop();
        }
    }

    /**
     * 仅写入结束标记；若游戏弹窗正在显示，则绘制“同步已结束”徽标。
     * 此方法绝不关闭弹窗，也不改变当前游戏状态。
     */
    void setFinished(boolean finished) {
        this.finished = finished;
        if (view != null && dialog != null && dialog.isShowing() && !paused) {
            view.invalidate();
        }
    }

    /** 同步结束/停止时仅关闭同步模式小游戏弹窗，保留实例供后续同步或手动试玩复用。 */
    void dismissIfSyncMode() {
        if (!syncMode) return;
        stopLoop();
        ArcadeDialog d = dialog;
        if (d == null) return;
        try {
            if (d.isShowing()) {
                d.dismiss();
            } else {
                onDialogDismissed();
            }
        } catch (RuntimeException ignored) {
            onDialogDismissed();
        }
    }

    /** 宿主进入后台时暂停计时、帧回调与绘制。 */
    void pause() {
        paused = true;
        stopLoop();
        if (view != null) {
            view.onHostPaused();
        }
    }

    /** 宿主回到前台时恢复计时与绘制；不重置游戏进度。 */
    void resume() {
        paused = false;
        if (disposed) return;
        if (dialog != null && view != null && dialog.isShowing()) {
            view.onHostResumed();
            view.invalidate();
            startLoop();
        }
    }

    /** 永久释放弹窗、视图、定时回调与监听器。 */
    void dispose() {
        if (disposed) return;
        disposed = true;
        userPlayed = false;
        onSyncDismissListener = null;
        stopLoop();
        handler.removeCallbacksAndMessages(null);

        ArcadeDialog d = dialog;
        ArcadeView v = view;
        dialog = null;
        view = null;

        if (d != null) {
            d.setOnDismissListener(null);
            d.setOnKeyListener(null);
            try {
                d.dismiss();
            } catch (RuntimeException ignored) {
                // 弹窗已被系统移除时忽略。
            }
        }
        if (v != null) {
            v.disposeView();
        }
    }

    private void configureWindow(Window window) {
        window.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
        WindowManager.LayoutParams lp = window.getAttributes();
        if (syncMode) {
            window.clearFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
            window.addFlags(WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL);
            if (lp != null) {
                lp.width = syncWinW;
                lp.height = syncWinH;
                lp.gravity = Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL;
                lp.x = 0;
                lp.y = syncBottomY;
                lp.dimAmount = 0f;
                if (Build.VERSION.SDK_INT >= 30) {
                    lp.setFitInsetsTypes(WindowInsets.Type.systemBars());
                }
                window.setAttributes(lp);
            }
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL);
            window.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
            if (lp != null) {
                lp.width = WindowManager.LayoutParams.MATCH_PARENT;
                lp.height = WindowManager.LayoutParams.MATCH_PARENT;
                lp.gravity = Gravity.CENTER;
                lp.x = 0;
                lp.y = 0;
                lp.dimAmount = colors.night ? 0.66f : 0.42f;
                window.setAttributes(lp);
            }
        }
    }

    private void startLoop() {
        if (loopRunning || disposed || paused || dialog == null || view == null) return;
        if (!dialog.isShowing()) return;
        loopRunning = true;
        lastFrameNanos = System.nanoTime();
        handler.removeCallbacks(frameRunnable);
        handler.postDelayed(frameRunnable, FRAME_DELAY_MS);
    }

    private void stopLoop() {
        loopRunning = false;
        handler.removeCallbacks(frameRunnable);
    }

    private void runFrame() {
        if (!loopRunning) return;
        if (disposed || paused || dialog == null || view == null || !dialog.isShowing()) {
            loopRunning = false;
            return;
        }
        long now = System.nanoTime();
        float dt = (now - lastFrameNanos) / 1000000000f;
        lastFrameNanos = now;
        if (dt < 0f) dt = 0f;
        if (dt > 0.05f) dt = 0.05f;
        view.advance(dt);
        view.invalidate();
        handler.postDelayed(frameRunnable, FRAME_DELAY_MS);
    }

    private void onDialogDismissed() {
        boolean wasSyncMode = syncMode;
        stopLoop();
        ArcadeDialog d = dialog;
        ArcadeView v = view;
        dialog = null;
        view = null;
        userPlayed = false;
        if (d != null) {
            d.setOnDismissListener(null);
        }
        if (v != null) {
            v.disposeView();
        }
        if (wasSyncMode && !disposed && onSyncDismissListener != null) {
            onSyncDismissListener.run();
        }
    }

    private boolean isFinishedFlag() {
        return finished;
    }

    /** 居中卡片容器：避开系统状态栏与导航栏，并按正常/同步模式约束弹窗尺寸。 */
    private final class ArcadeHostLayout extends FrameLayout {
        private final ArcadeView cardView;
        private final boolean cardSyncMode;
        private final float density;

        ArcadeHostLayout(Context context, ArcadeView cardView, boolean cardSyncMode) {
            super(context);
            this.cardView = cardView;
            this.cardSyncMode = cardSyncMode;
            this.density = context.getResources().getDisplayMetrics().density;
            setClipChildren(false);
            setClipToPadding(false);
            if (!cardSyncMode) {
                setFitsSystemWindows(true);
                if (Build.VERSION.SDK_INT >= 30) {
                    setOnApplyWindowInsetsListener(new OnApplyWindowInsetsListener() {
                        @Override
                        public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                            android.graphics.Insets sys = insets.getInsets(WindowInsets.Type.systemBars());
                            v.setPadding(sys.left, sys.top, sys.right, sys.bottom);
                            return insets;
                        }
                    });
                }
            }

            final float cornerRadius = density * 22f;
            cardView.setOutlineProvider(new ViewOutlineProvider() {
                @Override
                public void getOutline(View v, Outline outline) {
                    outline.setRoundRect(0, 0, v.getWidth(), v.getHeight(), cornerRadius);
                }
            });
            cardView.setClipToOutline(true);
            cardView.setElevation(density * (cardSyncMode ? 12f : 14f));
            addView(cardView, new LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER));
        }

        private int dpPx(float value) {
            return Math.round(value * density);
        }

        @Override
        protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
            if (cardSyncMode) {
                cardView.measure(
                        MeasureSpec.makeMeasureSpec(syncCardW, MeasureSpec.EXACTLY),
                        MeasureSpec.makeMeasureSpec(syncCardH, MeasureSpec.EXACTLY));
                setMeasuredDimension(syncWinW, syncWinH);
                return;
            }
            int maxW = MeasureSpec.getSize(widthMeasureSpec);
            int maxH = MeasureSpec.getSize(heightMeasureSpec);
            int availW = Math.max(0, maxW - getPaddingLeft() - getPaddingRight());
            int availH = Math.max(0, maxH - getPaddingTop() - getPaddingBottom());

            int marginH = cardSyncMode ? dpPx(20f) : dpPx(16f);
            int marginV = cardSyncMode ? dpPx(24f) : dpPx(20f);
            int targetW = cardSyncMode
                    ? Math.min(Math.round(availW * 0.78f), dpPx(340f))
                    : Math.min(Math.round(availW * 0.86f), dpPx(420f));
            int targetH = cardSyncMode
                    ? Math.min(Math.round(availH * 0.68f), dpPx(460f))
                    : Math.min(Math.round(availH * 0.78f), dpPx(560f));

            int cardW = Math.min(targetW, availW - marginH * 2);
            int cardH = Math.min(targetH, availH - marginV * 2);
            cardW = Math.max(Math.min(dpPx(200f), availW), cardW);
            cardH = Math.max(Math.min(dpPx(220f), availH), cardH);
            cardW = Math.min(cardW, availW);
            cardH = Math.min(cardH, availH);

            cardView.measure(
                    MeasureSpec.makeMeasureSpec(cardW, MeasureSpec.EXACTLY),
                    MeasureSpec.makeMeasureSpec(cardH, MeasureSpec.EXACTLY));
            setMeasuredDimension(
                    resolveSize(maxW, widthMeasureSpec),
                    resolveSize(maxH, heightMeasureSpec));
        }
    }

    /** 原生 Dialog：返回键与退出按钮都走 dismiss，并在 onDismiss 中清理全部回调。 */
    private final class ArcadeDialog extends Dialog {
        ArcadeDialog(Context context) {
            super(context, android.R.style.Theme_Translucent_NoTitleBar);
            setCancelable(true);
            setCanceledOnTouchOutside(false);
        }

        @Override
        public void onBackPressed() {
            if (isShowing()) {
                dismiss();
            } else {
                super.onBackPressed();
            }
        }
    }

    private final class ArcadeView extends View {

        private static final int RUN_GROUND = 82;
        private static final int MAZE_SIZE = 11;
        private static final int MERGE_N = 4;
        private static final int SNAKE_N = 14;
        private static final float SNAKE_PAD = 2.5f;
        private static final float SNAKE_CELL = (100f - SNAKE_PAD * 2f) / SNAKE_N;

        private final Paint fillPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint strokePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint textPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint shaderPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path clipPath = new Path();
        private final Path workPath = new Path();
        private final RectF board = new RectF();
        private final RectF scorePill = new RectF();
        private final RectF failCard = new RectF();
        private final RectF statusPill = new RectF();
        private final RectF[] buttons = new RectF[]{new RectF(), new RectF(), new RectF()};
        private final int[] dirX = new int[]{1, -1, 0, 0};
        private final int[] dirY = new int[]{0, 0, 1, -1};

        private final float density;
        private final float scaledDensity;

        // 原创几何插画色板：浅深模式各有细微明度调整，与主题色共同构成画面。
        private final int artOrange;
        private final int artOrangeDark;
        private final int artCardboard;
        private final int artCardboardDark;
        private final int artTape;
        private final int artInk;
        private final int artCream;
        private final int artRed;
        private final int artBlue;
        private final int artYellow;

        private final int[] skyWidths = new int[]{16, 11, 22, 14, 18, 19, 21, 19};
        private final int[] skyHeights = new int[]{22, 30, 18, 34, 25, 31, 20, 27};

        private final int[] mergeFill = new int[11];
        private final int[] mergeInk = new int[11];
        private final String[] mergeLabels = new String[]{
                "", "信封", "小盒", "纸箱", "周转箱", "托盘", "推车", "货车", "集装箱", "分拨站", "物流园"
        };

        private int viewW;
        private int viewH;
        private float contentLeft;
        private float contentWidth;
        private float titleSize;
        private float hintSize;
        private float titleBaseline;
        private float hintBaseline;
        private float scoreDrawSize;
        private float statusTextSize;
        private float unitU;
        private float swipeThreshold;

        private Shader uiShader;
        private int uiShaderW = -1;
        private int uiShaderH = -1;
        private Shader boardShader;
        private int boardShaderGame = -1;
        private float boardShaderL;
        private float boardShaderT;
        private float boardShaderR;
        private float boardShaderB;
        private int boardShaderTop;
        private int boardShaderBottom;

        private boolean viewDisposed;
        private boolean hostPaused;
        private int pressedButton = -1;
        private int activePointerId = -1;
        private float downX;
        private float downY;
        private boolean gestureInGame;
        private boolean swipeHandled;

        private int gameIndex = GAME_RUNNER;
        private int score;
        private boolean gameOver;
        private float failElapsed;

        ArcadeView(Context context) {
            super(context);
            density = getResources().getDisplayMetrics().density;
            float sd = getResources().getDisplayMetrics().scaledDensity;
            scaledDensity = Math.max(density, Math.min(sd, density * 1.25f));

            if (colors.night) {
                artOrange = 0xFFF2A45C;
                artOrangeDark = 0xFFC97B3D;
                artCardboard = 0xFFC89562;
                artCardboardDark = 0xFF9F7248;
                artTape = 0xFFF3E2C4;
                artInk = 0xFF2A1B10;
                artCream = 0xFFF6E9D5;
                artRed = 0xFFF07A70;
                artBlue = 0xFF7DB3E8;
                artYellow = 0xFFF5CE72;
            } else {
                artOrange = 0xFFE37A32;
                artOrangeDark = 0xFFB85A1E;
                artCardboard = 0xFFD8A166;
                artCardboardDark = 0xFFB37D48;
                artTape = 0xFFF6E7CD;
                artInk = 0xFF3D2818;
                artCream = 0xFFFFF6E8;
                artRed = 0xFFD94F45;
                artBlue = 0xFF4D8FCB;
                artYellow = 0xFFE9B949;
            }

            initMergePalette();
            setFocusable(true);
            setClickable(true);
            setContentDescription("快递主题小游戏");
        }

        void disposeView() {
            viewDisposed = true;
            pressedButton = -1;
            activePointerId = -1;
            gestureInGame = false;
            swipeHandled = false;
            uiShader = null;
            boardShader = null;
        }

        void onHostPaused() {
            hostPaused = true;
            pressedButton = -1;
            activePointerId = -1;
            gestureInGame = false;
            swipeHandled = false;
        }

        void onHostResumed() {
            hostPaused = false;
        }

        void startGame(int game) {
            int safe = game % GAME_COUNT;
            if (safe < 0) safe += GAME_COUNT;
            gameIndex = safe;
            score = 0;
            gameOver = false;
            failElapsed = 0f;
            pressedButton = -1;
            activePointerId = -1;
            gestureInGame = false;
            swipeHandled = false;
            switch (gameIndex) {
                case GAME_RUNNER:
                    resetRunner();
                    break;
                case GAME_MAZE:
                    resetMaze();
                    break;
                case GAME_MERGE:
                    resetMerge();
                    break;
                case GAME_SNAKE:
                default:
                    resetSnake();
                    break;
            }
            invalidate();
        }

        private void restartCurrent() {
            startGame(gameIndex);
        }

        private void switchToAnother() {
            int pool = allowSnake ? GAME_COUNT : (GAME_COUNT - 1);
            if (pool <= 1) return;
            int next = (gameIndex + 1 + random.nextInt(pool - 1)) % pool;
            startGame(next);
        }

        private void requestExit() {
            ArcadeDialog d = SyncArcade.this.dialog;
            if (d != null) {
                try {
                    d.dismiss();
                } catch (RuntimeException ignored) {
                    // 已关闭则无需重复处理。
                }
            }
        }

        void advance(float dt) {
            if (viewDisposed || dt <= 0f) return;
            if (gameOver) {
                if (failElapsed < 1f) {
                    failElapsed = Math.min(1f, failElapsed + dt * 5.5f);
                }
                if (gameIndex == GAME_MAZE) {
                    advanceMazeVisuals(dt);
                } else if (gameIndex == GAME_MERGE) {
                    decayMergeFx(dt);
                } else if (gameIndex == GAME_SNAKE && snakeMoveT < 1f) {
                    snakeMoveT = Math.min(1f, snakeMoveT + dt / Math.max(0.001f, snakeMoveDuration));
                }
                return;
            }
            switch (gameIndex) {
                case GAME_RUNNER:
                    stepRunner(dt);
                    break;
                case GAME_MAZE:
                    stepMaze(dt);
                    break;
                case GAME_MERGE:
                    stepMerge(dt);
                    break;
                case GAME_SNAKE:
                default:
                    stepSnake(dt);
                    break;
            }
        }

        private void failGame() {
            if (gameOver) return;
            gameOver = true;
            failElapsed = 0f;
            pressedButton = -1;
        }

        private String gameTitle() {
            switch (gameIndex) {
                case GAME_RUNNER:
                    return "小纸盒跃障";
                case GAME_MAZE:
                    return "邮差穿巷";
                case GAME_MERGE:
                    return "包裹合并";
                case GAME_SNAKE:
                default:
                    return "快递列车";
            }
        }

        private String gameHint() {
            switch (gameIndex) {
                case GAME_RUNNER:
                    return "点按游戏画面，让小纸盒跃过路障。";
                case GAME_MAZE:
                    return "滑动走街巷，收包裹、躲开巡逻车。";
                case GAME_MERGE:
                    return "滑动合并同等级包裹，攒出大件快递。";
                case GAME_SNAKE:
                default:
                    return "滑动列车吃包裹变长，别撞墙或自己。";
            }
        }

        // ------------------------------------------------------------------
        // 通用绘制、布局与触摸
        // ------------------------------------------------------------------

        private float dp(float value) {
            return value * density;
        }

        private float sp(float value) {
            return value * scaledDensity;
        }

        private float gx(float u) {
            return board.left + u * unitU;
        }

        private float gy(float v) {
            return board.top + v * unitU;
        }

        private float gs(float value) {
            return value * unitU;
        }

        private float clamp01(float value) {
            if (value < 0f) return 0f;
            if (value > 1f) return 1f;
            return value;
        }

        private float easeOut(float value) {
            float x = clamp01(value);
            float inv = 1f - x;
            return 1f - inv * inv;
        }

        private float mod(float value, float base) {
            float r = value % base;
            return r < 0f ? r + base : r;
        }

        private int mix(int c1, int c2, float t) {
            float w = clamp01(t);
            float own = 1f - w;
            return Color.rgb(
                    Math.round(Color.red(c1) * own + Color.red(c2) * w),
                    Math.round(Color.green(c1) * own + Color.green(c2) * w),
                    Math.round(Color.blue(c1) * own + Color.blue(c2) * w));
        }

        private int alphaColor(int color, int alpha) {
            int safe = Math.max(0, Math.min(255, alpha));
            return Color.argb(safe, Color.red(color), Color.green(color), Color.blue(color));
        }

        private void useFill(int color) {
            fillPaint.setShader(null);
            fillPaint.setStyle(Paint.Style.FILL);
            fillPaint.setColor(color);
            fillPaint.setAlpha(Color.alpha(color));
            fillPaint.setStrokeWidth(0f);
            fillPaint.setStrokeCap(Paint.Cap.BUTT);
            fillPaint.setStrokeJoin(Paint.Join.MITER);
        }

        private void useStroke(int color, float widthPx) {
            strokePaint.setShader(null);
            strokePaint.setStyle(Paint.Style.STROKE);
            strokePaint.setColor(color);
            strokePaint.setAlpha(Color.alpha(color));
            strokePaint.setStrokeWidth(widthPx);
            strokePaint.setStrokeCap(Paint.Cap.ROUND);
            strokePaint.setStrokeJoin(Paint.Join.ROUND);
        }

        private float measureLabel(String text, float sizePx, boolean bold) {
            textPaint.setShader(null);
            textPaint.setStyle(Paint.Style.FILL);
            textPaint.setTypeface(bold ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
            textPaint.setTextSize(sizePx);
            textPaint.setTextAlign(Paint.Align.LEFT);
            return textPaint.measureText(text);
        }

        private float fitLabelSize(String text, float desired, float minScale, float maxWidth, boolean bold) {
            if (maxWidth <= 0f) return desired;
            textPaint.setTypeface(bold ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
            textPaint.setTextSize(desired);
            float width = textPaint.measureText(text);
            if (width <= maxWidth || width <= 0f) return desired;
            float size = desired * maxWidth / width;
            size = Math.max(desired * minScale, size);
            textPaint.setTextSize(size);
            float again = textPaint.measureText(text);
            if (again > maxWidth && again > 0f) {
                size = size * maxWidth / again;
            }
            return Math.max(1f, size);
        }

        private void drawLabel(Canvas canvas, String text, float x, float baseline, float sizePx,
                               int color, Paint.Align align, boolean bold) {
            textPaint.setShader(null);
            textPaint.setStyle(Paint.Style.FILL);
            textPaint.setTypeface(bold ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
            textPaint.setTextSize(sizePx);
            textPaint.setColor(color);
            textPaint.setTextAlign(align);
            canvas.drawText(text, x, baseline, textPaint);
        }

        private float centeredBaseline(float centerY, float sizePx, boolean bold) {
            textPaint.setTypeface(bold ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
            textPaint.setTextSize(sizePx);
            Paint.FontMetrics fm = textPaint.getFontMetrics();
            return centerY - (fm.ascent + fm.descent) * 0.5f;
        }

        private void layoutUi() {
            viewW = getWidth();
            viewH = getHeight();
            if (viewW <= 0 || viewH <= 0) {
                board.setEmpty();
                unitU = 0f;
                return;
            }
            float pad = syncMode ? dp(14f) : dp(16f);
            contentWidth = Math.max(dp(80f), viewW - pad * 2f);
            contentLeft = pad;
            boolean compact = syncMode || viewH < dp(460f);
            float top = syncMode ? dp(12f) : dp(14f);

            titleSize = syncMode ? sp(16.5f) : (compact ? sp(17.5f) : sp(20f));
            float hintBase = syncMode ? sp(11f) : (compact ? sp(11.5f) : sp(12.5f));
            float scoreTextBase = compact ? sp(12f) : sp(13.5f);
            float pillH = compact ? dp(28f) : dp(32f);

            String scoreString = "得分 " + score;
            float scoreMaxW = contentWidth * 0.56f;
            float scoreTextSize = scoreTextBase;
            float textW = measureLabel(scoreString, scoreTextSize, true);
            float scoreW = textW + dp(22f);
            if (scoreW > scoreMaxW) {
                float availText = Math.max(dp(20f), scoreMaxW - dp(22f));
                scoreTextSize = fitLabelSize(scoreString, scoreTextSize, 0.55f, availText, true);
                scoreW = scoreMaxW;
            }
            scoreDrawSize = scoreTextSize;
            scorePill.set(contentLeft + contentWidth - scoreW, top, contentLeft + contentWidth, top + pillH);

            String title = gameTitle();
            float titleMax = Math.max(dp(36f), contentWidth - scoreW - dp(10f));
            titleSize = fitLabelSize(title, titleSize, 0.60f, titleMax, true);
            textPaint.setTypeface(Typeface.DEFAULT_BOLD);
            textPaint.setTextSize(titleSize);
            Paint.FontMetrics tfm = textPaint.getFontMetrics();
            titleBaseline = top + (pillH - (tfm.ascent + tfm.descent)) * 0.5f;

            float hintTop = top + pillH + (compact ? dp(3f) : dp(5f));
            String hint = gameHint();
            hintSize = fitLabelSize(hint, hintBase, 0.55f, contentWidth, false);
            textPaint.setTypeface(Typeface.DEFAULT);
            textPaint.setTextSize(hintSize);
            Paint.FontMetrics hfm = textPaint.getFontMetrics();
            hintBaseline = hintTop - hfm.ascent;
            float headerBottom = hintBaseline + hfm.descent;

            if (isFinishedFlag() || syncMode) {
                String statusLabel = isFinishedFlag() ? "同步已结束" : "同步中…";
                float fs = compact ? sp(11.5f) : sp(13f);
                float maxStatusTextW = Math.max(dp(12f), contentWidth - fs * 2.35f - dp(2f));
                fs = fitLabelSize(statusLabel, fs, 0.68f, maxStatusTextW, true);
                statusTextSize = fs;
                float statusTextW = measureLabel(statusLabel, fs, true);
                float dotR = fs * 0.20f;
                float padX = fs * 0.75f;
                float itemGap = fs * 0.45f;
                float pillW = padX * 2f + dotR * 2f + itemGap + statusTextW;
                float statusPillH = fs * 1.9f;
                float statusTop = headerBottom + (compact ? dp(3f) : dp(4f));
                float statusCx = contentLeft + contentWidth * 0.5f;
                statusPill.set(statusCx - pillW * 0.5f, statusTop,
                        statusCx + pillW * 0.5f, statusTop + statusPillH);
                headerBottom = statusPill.bottom;
            }

            float buttonH = syncMode ? dp(38f) : (compact ? dp(40f) : dp(44f));
            float bottomPad = syncMode ? dp(12f) : dp(14f);
            float footerTop = viewH - bottomPad - buttonH;
            float gap = Math.max(dp(7f), contentWidth * 0.022f);
            float bw = Math.max(dp(20f), (contentWidth - gap * 2f) / 3f);
            for (int i = 0; i < 3; i++) {
                float l = contentLeft + i * (bw + gap);
                buttons[i].set(l, footerTop, l + bw, footerTop + buttonH);
            }

            float vgap = compact ? dp(7f) : dp(11f);
            float availTop = headerBottom + vgap;
            float availBottom = footerTop - vgap;
            float availH = availBottom - availTop;
            float minBoard = dp(56f);
            float side;
            float cy;
            if (availH < minBoard) {
                side = Math.max(minBoard, Math.min(contentWidth, availH));
                side = Math.min(side, Math.min(contentWidth, viewW - dp(16f)));
                cy = (availTop + availBottom) * 0.5f;
            } else {
                side = Math.min(contentWidth, availH);
                cy = availTop + availH * 0.5f;
            }
            float cx = contentLeft + contentWidth * 0.5f;
            float left = cx - side * 0.5f;
            float topB = cy - side * 0.5f;
            board.set(left, topB, left + side, topB + side);
            unitU = side / 100f;
            swipeThreshold = Math.max(dp(12f), Math.min(dp(24f), side * 0.065f));
        }

        private Shader uiGradient() {
            if (uiShader == null || uiShaderW != viewW || uiShaderH != viewH) {
                uiShader = new LinearGradient(0f, 0f, viewW, viewH,
                        new int[]{colors.gradientStart, colors.gradientMid, colors.gradientEnd},
                        null, Shader.TileMode.CLAMP);
                uiShaderW = viewW;
                uiShaderH = viewH;
            }
            return uiShader;
        }

        private Shader boardGradient(int topColor, int bottomColor) {
            if (boardShader == null || boardShaderGame != gameIndex
                    || boardShaderL != board.left || boardShaderT != board.top
                    || boardShaderR != board.right || boardShaderB != board.bottom
                    || boardShaderTop != topColor || boardShaderBottom != bottomColor) {
                boardShader = new LinearGradient(board.left, board.top, board.right, board.bottom,
                        new int[]{topColor, bottomColor}, null, Shader.TileMode.CLAMP);
                boardShaderGame = gameIndex;
                boardShaderL = board.left;
                boardShaderT = board.top;
                boardShaderR = board.right;
                boardShaderB = board.bottom;
                boardShaderTop = topColor;
                boardShaderBottom = bottomColor;
            }
            return boardShader;
        }

        private void drawSceneGradient(Canvas canvas, int topColor, int bottomColor) {
            shaderPaint.setShader(boardGradient(topColor, bottomColor));
            shaderPaint.setStyle(Paint.Style.FILL);
            shaderPaint.setAlpha(255);
            canvas.drawRect(board, shaderPaint);
            shaderPaint.setShader(null);
        }

        private void drawBackdrop(Canvas canvas) {
            shaderPaint.setShader(uiGradient());
            shaderPaint.setStyle(Paint.Style.FILL);
            shaderPaint.setAlpha(255);
            canvas.drawRect(0f, 0f, viewW, viewH, shaderPaint);
            shaderPaint.setShader(null);

            float maxSide = Math.max(viewW, viewH);
            useFill(alphaColor(colors.accent, colors.night ? 0x22 : 0x1A));
            canvas.drawCircle(viewW * 0.92f, viewH * 0.06f, maxSide * 0.36f, fillPaint);
            useFill(alphaColor(colors.card, colors.night ? 0x1E : 0x44));
            canvas.drawCircle(viewW * 0.06f, viewH * 0.90f, maxSide * 0.30f, fillPaint);
        }

        private void drawHeader(Canvas canvas) {
            drawLabel(canvas, gameTitle(), contentLeft, titleBaseline, titleSize,
                    colors.text, Paint.Align.LEFT, true);

            float rad = scorePill.height() * 0.5f;
            useFill(colors.accentSoft);
            canvas.drawRoundRect(scorePill, rad, rad, fillPaint);
            useStroke(colors.border, Math.max(1f, dp(1f)));
            canvas.drawRoundRect(scorePill, rad, rad, strokePaint);
            float scoreBaseline = centeredBaseline(scorePill.centerY(), scoreDrawSize, true);
            drawLabel(canvas, "得分 " + score, scorePill.centerX(), scoreBaseline, scoreDrawSize,
                    colors.accent, Paint.Align.CENTER, true);

            drawLabel(canvas, gameHint(), contentLeft, hintBaseline, hintSize,
                    colors.secondary, Paint.Align.LEFT, false);

            if (isFinishedFlag()) {
                drawFinishedBadge(canvas);
            } else if (syncMode) {
                drawSyncingBadge(canvas);
            }
        }

        private void drawBoard(Canvas canvas) {
            float radius = Math.min(dp(18f), board.width() * 0.065f);
            useFill(Color.argb(colors.night ? 86 : 34, 0, 0, 0));
            canvas.drawRoundRect(board.left, board.top + dp(3.5f), board.right, board.bottom + dp(4.5f),
                    radius, radius, fillPaint);

            clipPath.reset();
            clipPath.addRoundRect(board, radius, radius, Path.Direction.CW);
            canvas.save();
            canvas.clipPath(clipPath);
            switch (gameIndex) {
                case GAME_RUNNER:
                    drawRunner(canvas);
                    break;
                case GAME_MAZE:
                    drawMaze(canvas);
                    break;
                case GAME_MERGE:
                    drawMerge(canvas);
                    break;
                case GAME_SNAKE:
                default:
                    drawSnake(canvas);
                    break;
            }
            if (gameOver) {
                drawFailOverlay(canvas);
            }
            canvas.restore();

            useStroke(colors.border, Math.max(1f, dp(1f)));
            canvas.drawRoundRect(board.left, board.top, board.right, board.bottom, radius, radius, strokePaint);
        }

        private void drawFinishedBadge(Canvas canvas) {
            String label = "同步已结束";
            float fs = Math.max(1f, statusTextSize);
            float dotR = fs * 0.20f;
            float padX = fs * 0.75f;
            float gap = fs * 0.45f;
            float rad = statusPill.height() * 0.5f;

            useFill(Color.argb(colors.night ? 95 : 38, 0, 0, 0));
            canvas.drawRoundRect(statusPill.left + dp(0.6f), statusPill.top + dp(2.2f),
                    statusPill.right + dp(0.6f), statusPill.bottom + dp(2.6f), rad, rad, fillPaint);
            useFill(colors.primaryButtonBg);
            canvas.drawRoundRect(statusPill, rad, rad, fillPaint);
            useStroke(alphaColor(colors.primaryButtonText, 0x55), Math.max(1f, gs(0.26f)));
            canvas.drawRoundRect(statusPill, rad, rad, strokePaint);

            float dotCx = statusPill.left + padX + dotR;
            float dotCy = statusPill.centerY();
            useFill(colors.primaryButtonText);
            canvas.drawCircle(dotCx, dotCy, dotR, fillPaint);
            useStroke(colors.primaryButtonBg, Math.max(gs(0.28f), dp(1.1f)));
            workPath.reset();
            workPath.moveTo(dotCx - dotR * 0.58f, dotCy);
            workPath.lineTo(dotCx - dotR * 0.08f, dotCy + dotR * 0.44f);
            workPath.lineTo(dotCx + dotR * 0.68f, dotCy - dotR * 0.44f);
            canvas.drawPath(workPath, strokePaint);

            float baseline = centeredBaseline(statusPill.centerY(), fs, true);
            drawLabel(canvas, label, dotCx + dotR + gap, baseline, fs,
                    colors.primaryButtonText, Paint.Align.LEFT, true);
        }

        private void drawSyncingBadge(Canvas canvas) {
            String label = "同步中…";
            float fs = Math.max(1f, statusTextSize);
            float dotR = fs * 0.20f;
            float padX = fs * 0.75f;
            float gap = fs * 0.45f;
            float rad = statusPill.height() * 0.5f;

            useFill(colors.accentSoft);
            canvas.drawRoundRect(statusPill, rad, rad, fillPaint);
            useStroke(colors.border, Math.max(1f, dp(1f)));
            canvas.drawRoundRect(statusPill, rad, rad, strokePaint);

            float dotCx = statusPill.left + padX + dotR;
            float dotCy = statusPill.centerY();
            useFill(colors.accent);
            canvas.drawCircle(dotCx, dotCy, dotR, fillPaint);

            float baseline = centeredBaseline(statusPill.centerY(), fs, true);
            drawLabel(canvas, label, dotCx + dotR + gap, baseline, fs,
                    colors.accent, Paint.Align.LEFT, true);
        }

        private void drawFailOverlay(Canvas canvas) {
            useFill(Color.argb(colors.night ? 138 : 90, 0, 0, 0));
            canvas.drawRect(board, fillPaint);

            float ease = easeOut(failElapsed);
            float cx = board.centerX();
            float cy = board.centerY();
            float scale = 0.92f + 0.08f * ease;
            float cardW = Math.min(board.width() * 0.82f, dp(300f));
            cardW = Math.max(dp(112f), cardW);
            cardW = Math.min(cardW, Math.max(dp(48f), board.width() - dp(8f)));
            float cardH = Math.max(cardW * 0.44f, dp(96f));
            cardH = Math.min(cardH, Math.max(dp(36f), board.height() - dp(8f)));
            failCard.set(cx - cardW * 0.5f, cy - cardH * 0.5f, cx + cardW * 0.5f, cy + cardH * 0.5f);
            float radius = Math.min(dp(18f), cardW * 0.085f);

            canvas.save();
            canvas.scale(scale, scale, cx, cy);

            useFill(Color.argb(colors.night ? 120 : 46, 0, 0, 0));
            canvas.drawRoundRect(failCard.left, failCard.top + dp(4f), failCard.right, failCard.bottom + dp(5f),
                    radius, radius, fillPaint);
            useFill(colors.card);
            canvas.drawRoundRect(failCard, radius, radius, fillPaint);
            useStroke(colors.border, Math.max(1f, dp(1f)));
            canvas.drawRoundRect(failCard, radius, radius, strokePaint);

            float iconR = Math.min(cardH * 0.11f, cardW * 0.085f);
            iconR = Math.max(iconR, dp(9f));
            float iconCy = failCard.top + cardH * 0.23f;
            useFill(colors.dangerSoft);
            canvas.drawCircle(cx, iconCy, iconR, fillPaint);
            useStroke(colors.danger, Math.max(1.6f, iconR * 0.22f));
            float cross = iconR * 0.42f;
            canvas.drawLine(cx - cross, iconCy - cross, cx + cross, iconCy + cross, strokePaint);
            canvas.drawLine(cx + cross, iconCy - cross, cx - cross, iconCy + cross, strokePaint);

            float maxTextW = cardW - dp(20f);
            float titleFont = Math.max(sp(13.5f), Math.min(sp(22f), cardW * 0.095f));
            titleFont = fitLabelSize("本局结束", titleFont, 0.75f, maxTextW, true);
            drawLabel(canvas, "本局结束", cx, failCard.top + cardH * 0.51f, titleFont,
                    colors.text, Paint.Align.CENTER, true);

            String scoreText = "本次得分 " + score;
            float scoreFont = Math.max(sp(10.5f), Math.min(sp(16.5f), cardW * 0.074f));
            scoreFont = fitLabelSize(scoreText, scoreFont, 0.72f, maxTextW, true);
            drawLabel(canvas, scoreText, cx, failCard.top + cardH * 0.70f, scoreFont,
                    colors.accent, Paint.Align.CENTER, true);

            String tip = "点「重玩」再来一局";
            float tipFont = Math.max(sp(9f), Math.min(sp(12.5f), cardW * 0.056f));
            tipFont = fitLabelSize(tip, tipFont, 0.72f, maxTextW, false);
            drawLabel(canvas, tip, cx, failCard.top + cardH * 0.86f, tipFont,
                    colors.secondary, Paint.Align.CENTER, false);

            canvas.restore();
        }

        private void drawFooter(Canvas canvas) {
            String[] labels = new String[]{"换一个", "重玩", "退出"};
            for (int i = 0; i < 3; i++) {
                RectF r = buttons[i];
                boolean pressed = pressedButton == i;
                float off = pressed ? dp(1.5f) : 0f;
                float radius = Math.min(dp(16f), r.height() * 0.34f);
                if (!pressed) {
                    useFill(Color.argb(colors.night ? 74 : 26, 0, 0, 0));
                    canvas.drawRoundRect(r.left, r.top + dp(2.5f), r.right, r.bottom + dp(3f),
                            radius, radius, fillPaint);
                }
                int bg;
                int fg;
                int border;
                if (i == 0) {
                    bg = pressed
                            ? mix(colors.card, colors.accent, colors.night ? 0.28f : 0.20f)
                            : mix(colors.card, colors.accent, colors.night ? 0.18f : 0.10f);
                    fg = colors.text;
                    border = colors.border;
                } else if (i == 1) {
                    bg = pressed ? colors.primaryButtonPressed : colors.primaryButtonBg;
                    fg = colors.primaryButtonText;
                    border = alphaColor(colors.primaryButtonText, 0x33);
                } else {
                    bg = pressed ? mix(colors.dangerSoft, colors.danger, 0.16f) : colors.dangerSoft;
                    fg = colors.danger;
                    border = alphaColor(colors.danger, 0x66);
                }
                useFill(bg);
                canvas.drawRoundRect(r.left, r.top + off, r.right, r.bottom + off, radius, radius, fillPaint);
                useStroke(border, Math.max(1f, dp(1f)));
                canvas.drawRoundRect(r.left, r.top + off, r.right, r.bottom + off, radius, radius, strokePaint);

                float fs = viewH < dp(430f) ? sp(13.5f) : sp(14.5f);
                fs = fitLabelSize(labels[i], fs, 0.60f, r.width() - dp(14f), true);
                float baseline = centeredBaseline(r.centerY() + off, fs, true);
                drawLabel(canvas, labels[i], r.centerX(), baseline, fs, fg, Paint.Align.CENTER, true);
            }
        }

        @Override
        protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            if (viewDisposed || hostPaused) return;
            layoutUi();
            if (viewW <= 0 || viewH <= 0 || board.width() <= 0f || unitU <= 0f) return;
            drawBackdrop(canvas);
            drawHeader(canvas);
            drawBoard(canvas);
            drawFooter(canvas);
            float borderW = Math.max(1f, dp(1f));
            float borderInset = borderW * 0.5f;
            float cardRadius = dp(22f);
            useStroke(colors.border, borderW);
            canvas.drawRoundRect(borderInset, borderInset, viewW - borderInset, viewH - borderInset,
                    cardRadius, cardRadius, strokePaint);
        }

        private int hitButton(float x, float y) {
            for (int i = 0; i < 3; i++) {
                if (buttons[i].contains(x, y)) return i;
            }
            return -1;
        }

        private void performButton(int index) {
            if (index == 0) {
                markUserPlayed();
                switchToAnother();
            } else if (index == 1) {
                markUserPlayed();
                restartCurrent();
            } else if (index == 2) {
                requestExit();
            }
        }

        @Override
        public boolean performClick() {
            super.performClick();
            return true;
        }

        @Override
        public boolean onTouchEvent(MotionEvent event) {
            if (viewDisposed || hostPaused) return false;
            if (viewW != getWidth() || viewH != getHeight() || board.isEmpty()) {
                layoutUi();
            }
            int action = event.getActionMasked();
            switch (action) {
                case MotionEvent.ACTION_DOWN:
                    activePointerId = event.getPointerId(0);
                    downX = event.getX();
                    downY = event.getY();
                    pressedButton = -1;
                    gestureInGame = false;
                    swipeHandled = false;
                    int hit = hitButton(downX, downY);
                    if (hit >= 0) {
                        pressedButton = hit;
                        invalidate();
                        return true;
                    }
                    if (board.contains(downX, downY)) {
                        gestureInGame = true;
                        if (!gameOver && gameIndex == GAME_RUNNER) {
                            runnerJump();
                            invalidate();
                        }
                    }
                    return true;

                case MotionEvent.ACTION_MOVE:
                    if (pressedButton >= 0) {
                        if (!buttons[pressedButton].contains(event.getX(), event.getY())) {
                            pressedButton = -1;
                            invalidate();
                        }
                        return true;
                    }
                    if (gestureInGame && !swipeHandled && !gameOver) {
                        int idx = event.findPointerIndex(activePointerId);
                        if (idx < 0) idx = 0;
                        float x = event.getX(idx);
                        float y = event.getY(idx);
                        float dx = x - downX;
                        float dy = y - downY;
                        if (Math.abs(dx) >= swipeThreshold || Math.abs(dy) >= swipeThreshold) {
                            swipeHandled = true;
                            if (Math.abs(dx) >= Math.abs(dy)) {
                                handleGameSwipe(dx > 0f ? 1 : -1, 0);
                            } else {
                                handleGameSwipe(0, dy > 0f ? 1 : -1);
                            }
                        }
                    }
                    return true;

                case MotionEvent.ACTION_UP:
                    if (pressedButton >= 0) {
                        int idx = pressedButton;
                        pressedButton = -1;
                        gestureInGame = false;
                        swipeHandled = false;
                        boolean inside = buttons[idx].contains(event.getX(), event.getY());
                        invalidate();
                        if (inside) {
                            performButton(idx);
                        }
                        return true;
                    }
                    if (gestureInGame && !swipeHandled && !gameOver) {
                        float upDx = event.getX() - downX;
                        float upDy = event.getY() - downY;
                        if (Math.abs(upDx) >= swipeThreshold || Math.abs(upDy) >= swipeThreshold) {
                            swipeHandled = true;
                            if (Math.abs(upDx) >= Math.abs(upDy)) {
                                handleGameSwipe(upDx > 0f ? 1 : -1, 0);
                            } else {
                                handleGameSwipe(0, upDy > 0f ? 1 : -1);
                            }
                        }
                    }
                    gestureInGame = false;
                    swipeHandled = false;
                    activePointerId = -1;
                    return true;

                case MotionEvent.ACTION_CANCEL:
                    pressedButton = -1;
                    gestureInGame = false;
                    swipeHandled = false;
                    activePointerId = -1;
                    invalidate();
                    return true;

                default:
                    return true;
            }
        }

        private void handleGameSwipe(int dx, int dy) {
            if (gameOver) return;
            markUserPlayed();
            if (gameIndex == GAME_MAZE) {
                mazeTryMove(dx, dy);
                invalidate();
            } else if (gameIndex == GAME_MERGE) {
                mergeSwipe(dx, dy);
                invalidate();
            } else if (gameIndex == GAME_SNAKE) {
                snakeQueueDir(dx, dy);
                invalidate();
            }
        }

        // ------------------------------------------------------------------
        // 小游戏一：小纸盒跃障（点按跳跃，越过路障）
        // ------------------------------------------------------------------

        private final ArrayList<RunObstacle> runObstacles = new ArrayList<RunObstacle>();
        private float runJumpY;
        private float runVy;
        private boolean runGrounded;
        private float runSpeed;
        private float runTime;
        private float runMeters;
        private float runSpawnCooldown;
        private float runLandFx;
        private boolean runStarted;

        private final class RunObstacle {
            float x;
            float w;
            float h;
            int type;

            RunObstacle(float x, float w, float h, int type) {
                this.x = x;
                this.w = w;
                this.h = h;
                this.type = type;
            }
        }

        private void resetRunner() {
            runObstacles.clear();
            runJumpY = 0f;
            runVy = 0f;
            runGrounded = true;
            runSpeed = 45f;
            runTime = 0f;
            runMeters = 0f;
            runSpawnCooldown = 2f;
            runLandFx = 0f;
            runStarted = false;
        }

        private void runnerJump() {
            if (gameOver || gameIndex != GAME_RUNNER) return;
            markUserPlayed();
            runStarted = true;
            if (runGrounded) {
                runGrounded = false;
                runVy = 70f;
                runJumpY = 0.01f;
                runLandFx = 0f;
            }
        }

        private void stepRunner(float dt) {
            if (!runStarted) {
                runTime += dt;
                runMeters += 14f * dt;
                return;
            }
            runTime += dt;
            runSpeed = Math.min(72f, 45f + runTime * 0.60f);

            if (!runGrounded) {
                runJumpY += runVy * dt;
                runVy -= 150f * dt;
                if (runJumpY <= 0f) {
                    runJumpY = 0f;
                    runVy = 0f;
                    runGrounded = true;
                    runLandFx = 1f;
                }
            }
            if (runLandFx > 0f) {
                runLandFx = Math.max(0f, runLandFx - dt * 5f);
            }

            runSpawnCooldown -= runSpeed * dt;
            int guard = 0;
            while (runSpawnCooldown <= 0f && guard < 3) {
                spawnRunObstacle();
                runSpawnCooldown += runSpeed * (1.15f + random.nextFloat() * 0.40f) + 4f;
                guard++;
            }

            for (int i = runObstacles.size() - 1; i >= 0; i--) {
                RunObstacle o = runObstacles.get(i);
                o.x -= runSpeed * dt;
                if (o.x + o.w < -8f) {
                    runObstacles.remove(i);
                }
            }

            runMeters += runSpeed * dt;
            score = (int) runMeters;

            float pL = 23.25f - 4.4f;
            float pR = 23.25f + 4.4f;
            float pB = RUN_GROUND - runJumpY - 0.35f;
            for (int i = 0; i < runObstacles.size(); i++) {
                RunObstacle o = runObstacles.get(i);
                float oL = o.x + 0.55f;
                float oR = o.x + o.w - 0.55f;
                float oT = RUN_GROUND - o.h + 0.35f;
                if (pR > oL && pL < oR && pB > oT) {
                    failGame();
                    break;
                }
            }
        }

        private void spawnRunObstacle() {
            int type;
            if (runTime < 3f) {
                type = 0;
            } else {
                type = random.nextInt(3);
            }
            float w;
            float h;
            if (type == 0) {
                w = 6.4f;
                h = 6.2f;
            } else if (type == 1) {
                w = 12.6f;
                h = 6.8f;
            } else {
                w = 10.0f;
                h = 8.2f;
            }
            runObstacles.add(new RunObstacle(102f, w, h, type));
        }

        private void drawCloud(Canvas canvas, float x, float y, float scale, int color) {
            if (x < -22f || x > 124f) return;
            canvas.save();
            canvas.translate(gx(x), gy(y));
            canvas.scale(unitU * scale, unitU * scale);
            useFill(color);
            canvas.drawRoundRect(-6.5f, -1.8f, 6.5f, 2.0f, 1.9f, 1.9f, fillPaint);
            canvas.drawCircle(-2.8f, -1.6f, 2.7f, fillPaint);
            canvas.drawCircle(1.2f, -2.6f, 3.4f, fillPaint);
            canvas.drawCircle(4.3f, -1.2f, 2.1f, fillPaint);
            canvas.restore();
        }

        private void drawRunner(Canvas canvas) {
            int skyTop = colors.night
                    ? mix(colors.background, colors.accent, 0.10f)
                    : mix(colors.gradientStart, colors.card, 0.35f);
            int skyBottom = colors.night
                    ? mix(colors.background, colors.card, 0.55f)
                    : colors.gradientEnd;
            drawSceneGradient(canvas, skyTop, skyBottom);

            // 太阳/月亮与柔光
            float sunX = gx(79f);
            float sunY = gy(18f);
            useFill(alphaColor(colors.accent, colors.night ? 0x28 : 0x20));
            canvas.drawCircle(sunX, sunY, gs(13f), fillPaint);
            useFill(colors.night ? mix(artCream, colors.card, 0.25f) : mix(Color.WHITE, artYellow, 0.22f));
            canvas.drawCircle(sunX, sunY, gs(8.2f), fillPaint);
            useFill(alphaColor(colors.card, colors.night ? 0x50 : 0x90));
            canvas.drawCircle(sunX - gs(2.2f), sunY - gs(1.6f), gs(2.0f), fillPaint);
            useFill(alphaColor(colors.card, colors.night ? 0x38 : 0x70));
            canvas.drawCircle(sunX + gs(2.6f), sunY + gs(2.0f), gs(1.3f), fillPaint);

            // 视差云层
            int cloudColor = alphaColor(colors.night ? colors.card : Color.WHITE, colors.night ? 0x3A : 0xA8);
            drawCloud(canvas, mod(12f - runMeters * 0.045f, 132f) - 16f, 15f, 1.0f, cloudColor);
            drawCloud(canvas, mod(48f - runMeters * 0.032f, 132f) - 16f, 24f, 0.72f, cloudColor);
            drawCloud(canvas, mod(86f - runMeters * 0.055f, 132f) - 16f, 11f, 0.84f, cloudColor);

            // 远处城市剪影：几何楼群与窗格
            int buildingA = mix(skyBottom, colors.accent, colors.night ? 0.24f : 0.16f);
            int buildingB = mix(skyBottom, colors.text, colors.night ? 0.10f : 0.06f);
            float scroll = mod(runMeters * 0.12f, 140f);
            float cursor = -scroll - 20f;
            for (int i = 0; i < skyWidths.length; i++) {
                float w = skyWidths[i];
                float h = skyHeights[i];
                float leftU = cursor;
                float rightU = cursor + w;
                if (rightU > -4f && leftU < 104f) {
                    float lpx = gx(leftU);
                    float rpx = gx(rightU);
                    float topPx = gy(RUN_GROUND - h);
                    float groundPx = gy(RUN_GROUND);
                    useFill((i & 1) == 0 ? buildingA : buildingB);
                    canvas.drawRect(lpx, topPx, rpx, groundPx, fillPaint);
                    useFill(alphaColor(colors.card, colors.night ? 30 : 70));
                    canvas.drawRect(lpx, topPx, rpx, topPx + gs(0.8f), fillPaint);

                    int cols = Math.max(1, (int) (w / 5.2f));
                    float stepX = (w - 4.0f) / cols;
                    useFill(alphaColor(colors.card, colors.night ? 58 : 128));
                    for (int col = 0; col < cols; col++) {
                        for (int row = 0; row < 3; row++) {
                            float wy = RUN_GROUND - h + 3.6f + row * 5.6f;
                            if (wy + 2.1f > RUN_GROUND - 1.8f) continue;
                            float wx = leftU + 2.0f + col * stepX + stepX * 0.22f;
                            float ww = Math.max(0.9f, stepX * 0.45f);
                            canvas.drawRect(gx(wx), gy(wy), gx(wx + ww), gy(wy + 2.1f), fillPaint);
                        }
                    }
                }
                cursor += w;
            }

            // 人行道与马路
            int sidewalk = colors.night
                    ? mix(colors.card, colors.background, 0.20f)
                    : mix(colors.card, colors.accent, 0.10f);
            useFill(sidewalk);
            canvas.drawRect(board.left, gy(RUN_GROUND), board.right, gy(RUN_GROUND + 3.2f), fillPaint);
            int road = colors.night
                    ? mix(colors.background, colors.text, 0.07f)
                    : mix(colors.card, colors.accent, 0.16f);
            useFill(road);
            canvas.drawRect(board.left, gy(RUN_GROUND + 3.2f), board.right, board.bottom, fillPaint);
            useFill(alphaColor(colors.accent, colors.night ? 0xD0 : 0xB0));
            canvas.drawRect(board.left, gy(RUN_GROUND), board.right, gy(RUN_GROUND + 0.45f), fillPaint);

            useFill(alphaColor(colors.accent, colors.night ? 0xAA : 0x88));
            float dashPeriod = 15f;
            float dashOffset = mod(runMeters, dashPeriod);
            for (int i = 0; i < 9; i++) {
                float x0 = i * dashPeriod - dashOffset - 4f;
                if (x0 > 100f || x0 + 6.5f < 0f) continue;
                canvas.drawRoundRect(gx(x0), gy(RUN_GROUND + 7.6f), gx(x0 + 6.5f), gy(RUN_GROUND + 8.6f),
                        gs(0.5f), gs(0.5f), fillPaint);
            }

            // 路障与投影
            for (int i = 0; i < runObstacles.size(); i++) {
                RunObstacle o = runObstacles.get(i);
                float ox = gx(o.x + o.w * 0.5f);
                useFill(Color.argb(colors.night ? 86 : 38, 0, 0, 0));
                canvas.drawOval(ox - gs(o.w * 0.52f), gy(RUN_GROUND + 0.45f),
                        ox + gs(o.w * 0.52f), gy(RUN_GROUND + 2.0f), fillPaint);
                drawRunObstacle(canvas, o);
            }

            // 小纸盒投影
            float jump = Math.max(0f, runJumpY);
            float shadowScale = 1f - Math.min(0.55f, jump * 0.045f);
            float scx = gx(23.25f);
            float shadowY = gy(RUN_GROUND + 1.1f);
            useFill(Color.argb(colors.night ? 96 : 46, 0, 0, 0));
            canvas.drawOval(scx - gs(6.2f * shadowScale), shadowY - gs(1.2f * shadowScale),
                    scx + gs(6.2f * shadowScale), shadowY + gs(1.2f * shadowScale), fillPaint);

            drawRunnerBox(canvas);

            if (runLandFx > 0f) {
                float a = runLandFx;
                float rr = gs(0.55f + (1f - a) * 0.85f);
                float cy = gy(RUN_GROUND - 0.3f - (1f - a) * 0.8f);
                useFill(alphaColor(artCream, (int) (a * 140f)));
                canvas.drawCircle(gx(23.25f - 4.4f - (1f - a) * 3.2f), cy, rr, fillPaint);
                canvas.drawCircle(gx(23.25f + 4.4f + (1f - a) * 3.2f), cy, rr, fillPaint);
                canvas.drawCircle(gx(23.25f), cy + gs(0.5f), rr * 0.7f, fillPaint);
            }
        }

        private void drawLocalBox(Canvas canvas, float left, float top, float width, float height, int body) {
            float r = Math.min(0.8f, Math.min(width, height) * 0.18f);
            useFill(body);
            canvas.drawRoundRect(left, top, left + width, top + height, r, r, fillPaint);
            useFill(alphaColor(artCream, 62));
            canvas.drawRoundRect(left + 0.35f, top + 0.35f, left + width - 0.35f, top + height * 0.34f,
                    r * 0.5f, r * 0.5f, fillPaint);
            float tw = Math.max(0.55f, width * 0.16f);
            useFill(artTape);
            canvas.drawRect(left + (width - tw) * 0.5f, top, left + (width + tw) * 0.5f, top + height, fillPaint);
            useFill(alphaColor(artCardboardDark, 150));
            canvas.drawRect(left + width * 0.64f, top + height * 0.60f,
                    left + width * 0.84f, top + height * 0.60f + 0.36f, fillPaint);
            useStroke(alphaColor(artInk, 72), 0.26f);
            canvas.drawRoundRect(left, top, left + width, top + height, r, r, strokePaint);
        }

        private void drawRunObstacle(Canvas canvas, RunObstacle o) {
            canvas.save();
            canvas.translate(gx(o.x), gy(RUN_GROUND));
            canvas.scale(unitU, unitU);

            if (o.type == 0) {
                // 几何路锥
                workPath.reset();
                workPath.moveTo(o.w * 0.5f, -o.h);
                workPath.lineTo(o.w - 0.9f, -1.5f);
                workPath.lineTo(0.9f, -1.5f);
                workPath.close();
                useFill(artOrange);
                canvas.drawPath(workPath, fillPaint);
                canvas.save();
                canvas.clipPath(workPath);
                useFill(artCream);
                canvas.drawRect(0f, -o.h * 0.58f, o.w, -o.h * 0.35f, fillPaint);
                useFill(alphaColor(artOrangeDark, 70));
                canvas.drawRect(o.w * 0.58f, -o.h, o.w, -1.4f, fillPaint);
                canvas.restore();
                useStroke(artOrangeDark, 0.30f);
                canvas.drawPath(workPath, strokePaint);
                useFill(artOrangeDark);
                canvas.drawRoundRect(0.3f, -1.6f, o.w - 0.3f, 0f, 0.65f, 0.65f, fillPaint);
                useFill(alphaColor(artCream, 95));
                canvas.drawRoundRect(0.9f, -1.25f, o.w * 0.45f, -0.55f, 0.3f, 0.3f, fillPaint);
            } else if (o.type == 1) {
                // 条纹路障
                useFill(artOrangeDark);
                canvas.drawRoundRect(1.1f, -o.h + 3.6f, 3.0f, 0f, 0.45f, 0.45f, fillPaint);
                canvas.drawRoundRect(o.w - 3.0f, -o.h + 3.6f, o.w - 1.1f, 0f, 0.45f, 0.45f, fillPaint);
                float bt = -o.h;
                float bb = -o.h + 4.1f;
                workPath.reset();
                workPath.addRoundRect(0f, bt, o.w, bb, 0.85f, 0.85f, Path.Direction.CW);
                useFill(artOrange);
                canvas.drawPath(workPath, fillPaint);
                canvas.save();
                canvas.clipPath(workPath);
                useFill(artCream);
                for (float sx = -3.4f; sx < o.w + 2.0f; sx += 4.3f) {
                    workPath.reset();
                    workPath.moveTo(sx, bb);
                    workPath.lineTo(sx + 2.1f, bb);
                    workPath.lineTo(sx + 2.1f + 1.9f, bt);
                    workPath.lineTo(sx + 1.9f, bt);
                    workPath.close();
                    canvas.drawPath(workPath, fillPaint);
                }
                canvas.restore();
                useFill(artOrangeDark);
                canvas.drawRoundRect(0f, bt - 0.32f, o.w, bt + 0.48f, 0.38f, 0.38f, fillPaint);
                useStroke(alphaColor(artOrangeDark, 170), 0.28f);
                canvas.drawRoundRect(0f, bt, o.w, bb, 0.85f, 0.85f, strokePaint);
            } else {
                // 堆叠纸箱路障
                float bh = o.h * 0.54f;
                drawLocalBox(canvas, 0.4f, -bh, o.w - 0.8f, bh, artCardboardDark);
                float tw = o.w * 0.72f;
                float tx = (o.w - tw) * 0.5f;
                drawLocalBox(canvas, tx, -o.h, tw, o.h - bh, artCardboard);
            }
            canvas.restore();
        }

        private void drawRunnerBox(Canvas canvas) {
            float bobUnits = runGrounded ? Math.abs((float) Math.sin(runMeters * 1.45f)) * 0.30f : 0f;
            float centerY = gy(RUN_GROUND - runJumpY - 4.5f - bobUnits);
            float centerX = gx(23.25f);
            float tilt = !runGrounded ? Math.max(-9f, Math.min(9f, -runVy * 0.12f)) : 0f;
            float sqx = 1f + 0.11f * runLandFx;
            float sqy = 1f - 0.11f * runLandFx;

            canvas.save();
            canvas.translate(centerX, centerY);
            canvas.rotate(tilt);
            canvas.scale(unitU * sqx, unitU * sqy);

            // 盒盖翻耳
            workPath.reset();
            workPath.moveTo(-5.0f, -2.9f);
            workPath.lineTo(-4.2f, -4.75f);
            workPath.lineTo(-0.8f, -4.1f);
            workPath.lineTo(-0.3f, -2.8f);
            workPath.close();
            useFill(artCardboardDark);
            canvas.drawPath(workPath, fillPaint);
            workPath.reset();
            workPath.moveTo(5.0f, -2.9f);
            workPath.lineTo(4.2f, -4.75f);
            workPath.lineTo(0.8f, -4.1f);
            workPath.lineTo(0.3f, -2.8f);
            workPath.close();
            useFill(artCardboardDark);
            canvas.drawPath(workPath, fillPaint);

            // 盒身
            useFill(artCardboard);
            canvas.drawRoundRect(-5.05f, -3.25f, 5.05f, 4.45f, 1.25f, 1.25f, fillPaint);
            useFill(alphaColor(artCardboardDark, 120));
            canvas.drawRoundRect(2.55f, -3.0f, 4.75f, 4.2f, 0.95f, 0.95f, fillPaint);
            useFill(artTape);
            canvas.drawRoundRect(-0.75f, -4.15f, 0.75f, -2.25f, 0.35f, 0.35f, fillPaint);
            useFill(alphaColor(artCream, 80));
            canvas.drawRoundRect(-4.4f, -2.9f, 4.2f, -2.35f, 0.28f, 0.28f, fillPaint);

            // 表情
            useFill(alphaColor(artRed, 90));
            canvas.drawCircle(-3.15f, 1.15f, 0.5f, fillPaint);
            canvas.drawCircle(3.05f, 1.15f, 0.5f, fillPaint);
            useFill(artInk);
            canvas.drawCircle(-1.75f, -0.35f, 0.62f, fillPaint);
            canvas.drawCircle(1.75f, -0.35f, 0.62f, fillPaint);
            useFill(artCream);
            canvas.drawCircle(-1.95f, -0.55f, 0.20f, fillPaint);
            canvas.drawCircle(1.55f, -0.55f, 0.20f, fillPaint);
            workPath.reset();
            workPath.moveTo(-1.15f, 0.75f);
            workPath.quadTo(0f, 1.75f, 1.15f, 0.75f);
            useStroke(artInk, 0.38f);
            canvas.drawPath(workPath, strokePaint);

            useStroke(alphaColor(artInk, 110), 0.30f);
            canvas.drawRoundRect(-5.05f, -3.25f, 5.05f, 4.45f, 1.25f, 1.25f, strokePaint);
            canvas.restore();
        }

        // ------------------------------------------------------------------
        // 小游戏二：邮差穿巷（迷宫收包裹，躲开巡逻车）
        // ------------------------------------------------------------------

        private final int[][] mazeWalls = new int[MAZE_SIZE][MAZE_SIZE];
        private final ArrayList<MazeCar> mazeCars = new ArrayList<MazeCar>();
        private final ArrayList<MazePkg> mazePackages = new ArrayList<MazePkg>();
        private int mazePlayerCol;
        private int mazePlayerRow;
        private int mazePlayerPrevCol;
        private int mazePlayerPrevRow;
        private float mazePlayerT;
        private float mazeTime;
        private float mazeReady;
        private float mazeCarAccum;
        private float mazeCarInterval;
        private int mazeCollected;
        private float mazeEatPulse;
        private boolean mazeStarted;

        private final class MazeCar {
            int col;
            int row;
            int prevCol;
            int prevRow;
            float moveT;
            int dirX;
            int dirY;

            MazeCar(int col, int row, int dirX, int dirY) {
                this.col = col;
                this.row = row;
                this.prevCol = col;
                this.prevRow = row;
                this.moveT = 1f;
                this.dirX = dirX;
                this.dirY = dirY;
            }
        }

        private final class MazePkg {
            int col;
            int row;
            float phase;

            MazePkg(int col, int row, float phase) {
                this.col = col;
                this.row = row;
                this.phase = phase;
            }
        }

        private void resetMaze() {
            mazeTime = 0f;
            mazeReady = 1.1f;
            mazeCarAccum = 0f;
            mazeCarInterval = 0.82f;
            mazeCollected = 0;
            mazeEatPulse = 0f;
            mazeStarted = false;
            mazePackages.clear();
            mazeCars.clear();

            generateMaze();
            mazePlayerCol = 1;
            mazePlayerRow = MAZE_SIZE - 2;
            mazePlayerPrevCol = mazePlayerCol;
            mazePlayerPrevRow = mazePlayerRow;
            mazePlayerT = 1f;

            mazeCars.add(new MazeCar(MAZE_SIZE - 2, 1, -1, 0));
            mazeCars.add(new MazeCar(MAZE_SIZE / 2, MAZE_SIZE / 2, 0, 1));

            for (int i = 0; i < 3; i++) {
                spawnMazePackage();
            }
        }

        private void generateMaze() {
            for (int r = 0; r < MAZE_SIZE; r++) {
                for (int c = 0; c < MAZE_SIZE; c++) {
                    mazeWalls[r][c] = 1;
                }
            }
            int[] dxs = new int[]{2, -2, 0, 0};
            int[] dys = new int[]{0, 0, 2, -2};
            int[] valid = new int[4];
            int[] stackX = new int[MAZE_SIZE * MAZE_SIZE];
            int[] stackY = new int[MAZE_SIZE * MAZE_SIZE];

            int top = 0;
            stackX[0] = 1;
            stackY[0] = 1;
            mazeWalls[1][1] = 0;
            while (top >= 0) {
                int x = stackX[top];
                int y = stackY[top];
                int count = 0;
                for (int d = 0; d < 4; d++) {
                    int nx = x + dxs[d];
                    int ny = y + dys[d];
                    if (nx < 1 || nx > MAZE_SIZE - 2 || ny < 1 || ny > MAZE_SIZE - 2) continue;
                    if (mazeWalls[ny][nx] == 0) continue;
                    valid[count++] = d;
                }
                if (count == 0) {
                    top--;
                    continue;
                }
                int d = valid[random.nextInt(count)];
                int nx = x + dxs[d];
                int ny = y + dys[d];
                mazeWalls[(y + ny) / 2][(x + nx) / 2] = 0;
                mazeWalls[ny][nx] = 0;
                top++;
                stackX[top] = nx;
                stackY[top] = ny;
            }

            // 随机打通部分隔墙形成环路，给躲避巡逻车留出回旋空间。
            int removed = 0;
            for (int attempt = 0; attempt < 90 && removed < 11; attempt++) {
                int c = 1 + random.nextInt(MAZE_SIZE - 2);
                int r = 1 + random.nextInt(MAZE_SIZE - 2);
                if (mazeWalls[r][c] != 1) continue;
                boolean horizontal = mazeWalls[r][c - 1] == 0 && mazeWalls[r][c + 1] == 0;
                boolean vertical = mazeWalls[r - 1][c] == 0 && mazeWalls[r + 1][c] == 0;
                if (horizontal || vertical) {
                    mazeWalls[r][c] = 0;
                    removed++;
                }
            }
        }

        private boolean mazeCellHasCar(int c, int r) {
            for (int i = 0; i < mazeCars.size(); i++) {
                MazeCar car = mazeCars.get(i);
                if (car.col == c && car.row == r) return true;
            }
            return false;
        }

        private boolean mazeCellHasPackage(int c, int r) {
            for (int i = 0; i < mazePackages.size(); i++) {
                MazePkg pkg = mazePackages.get(i);
                if (pkg.col == c && pkg.row == r) return true;
            }
            return false;
        }

        private boolean spawnMazePackage() {
            for (int attempt = 0; attempt < 180; attempt++) {
                int c = random.nextInt(MAZE_SIZE);
                int r = random.nextInt(MAZE_SIZE);
                if (mazeWalls[r][c] != 0) continue;
                if (c == mazePlayerCol && r == mazePlayerRow) continue;
                if (Math.abs(c - mazePlayerCol) + Math.abs(r - mazePlayerRow) < 3) continue;
                if (mazeCellHasCar(c, r) || mazeCellHasPackage(c, r)) continue;
                mazePackages.add(new MazePkg(c, r, random.nextFloat() * 6.2832f));
                return true;
            }
            for (int r = 0; r < MAZE_SIZE; r++) {
                for (int c = 0; c < MAZE_SIZE; c++) {
                    if (mazeWalls[r][c] != 0) continue;
                    if (c == mazePlayerCol && r == mazePlayerRow) continue;
                    if (mazeCellHasCar(c, r) || mazeCellHasPackage(c, r)) continue;
                    mazePackages.add(new MazePkg(c, r, random.nextFloat() * 6.2832f));
                    return true;
                }
            }
            return false;
        }

        private void mazeTryMove(int dx, int dy) {
            if (gameOver || gameIndex != GAME_MAZE) return;
            mazeStarted = true;
            int nc = mazePlayerCol + dx;
            int nr = mazePlayerRow + dy;
            if (nc < 0 || nc >= MAZE_SIZE || nr < 0 || nr >= MAZE_SIZE) return;
            if (mazeWalls[nr][nc] != 0) return;

            mazePlayerPrevCol = mazePlayerCol;
            mazePlayerPrevRow = mazePlayerRow;
            mazePlayerT = 0f;
            mazePlayerCol = nc;
            mazePlayerRow = nr;

            for (int i = 0; i < mazeCars.size(); i++) {
                MazeCar car = mazeCars.get(i);
                if (car.col == nc && car.row == nr) {
                    failGame();
                    return;
                }
            }

            for (int i = 0; i < mazePackages.size(); i++) {
                MazePkg pkg = mazePackages.get(i);
                if (pkg.col == nc && pkg.row == nr) {
                    mazePackages.remove(i);
                    score += 10;
                    mazeCollected++;
                    mazeEatPulse = 1f;
                    mazeCarInterval = Math.max(0.46f, 0.82f - mazeCollected * 0.018f);
                    spawnMazePackage();
                    break;
                }
            }
        }

        private void advanceMazeVisuals(float dt) {
            if (mazePlayerT < 1f) {
                mazePlayerT = Math.min(1f, mazePlayerT + dt / 0.11f);
            }
            for (int i = 0; i < mazeCars.size(); i++) {
                MazeCar car = mazeCars.get(i);
                if (car.moveT < 1f) {
                    car.moveT = Math.min(1f, car.moveT + dt / 0.26f);
                }
            }
            if (mazeEatPulse > 0f) {
                mazeEatPulse = Math.max(0f, mazeEatPulse - dt * 4.5f);
            }
        }

        private void stepMaze(float dt) {
            mazeTime += dt;
            advanceMazeVisuals(dt);
            if (!mazeStarted) {
                return;
            }
            if (mazeReady > 0f) {
                mazeReady -= dt;
                if (mazeReady < 0f) mazeReady = 0f;
                return;
            }
            mazeCarAccum += dt;
            int guard = 0;
            while (mazeCarAccum >= mazeCarInterval && !gameOver && guard < 2) {
                mazeCarAccum -= mazeCarInterval;
                guard++;
                for (int i = 0; i < mazeCars.size() && !gameOver; i++) {
                    moveMazeCar(mazeCars.get(i));
                }
            }
            if (mazeCarAccum > mazeCarInterval) {
                mazeCarAccum = mazeCarInterval;
            }
        }

        private boolean isOtherMazeCarAt(int c, int r, MazeCar self) {
            for (int i = 0; i < mazeCars.size(); i++) {
                MazeCar other = mazeCars.get(i);
                if (other != self && other.col == c && other.row == r) return true;
            }
            return false;
        }

        private int fillMazeCandidates(MazeCar car, boolean allowReverse, int[] out) {
            int count = 0;
            for (int d = 0; d < 4; d++) {
                int ddx = dirX[d];
                int ddy = dirY[d];
                if (!allowReverse && ddx == -car.dirX && ddy == -car.dirY) continue;
                int nx = car.col + ddx;
                int ny = car.row + ddy;
                if (nx < 0 || nx >= MAZE_SIZE || ny < 0 || ny >= MAZE_SIZE) continue;
                if (mazeWalls[ny][nx] != 0) continue;
                if (isOtherMazeCarAt(nx, ny, car)) continue;
                out[count++] = d;
            }
            return count;
        }

        private void moveMazeCar(MazeCar car) {
            int[] candidates = new int[4];
            int count = fillMazeCandidates(car, false, candidates);
            if (count == 0) {
                count = fillMazeCandidates(car, true, candidates);
            }
            if (count == 0) return;

            int chosen = candidates[random.nextInt(count)];
            if (random.nextFloat() < 0.32f) {
                int bestDist = Integer.MAX_VALUE;
                int best = chosen;
                for (int k = 0; k < count; k++) {
                    int d = candidates[k];
                    int nx = car.col + dirX[d];
                    int ny = car.row + dirY[d];
                    int dist = Math.abs(nx - mazePlayerCol) + Math.abs(ny - mazePlayerRow);
                    if (dist < bestDist) {
                        bestDist = dist;
                        best = d;
                    }
                }
                chosen = best;
            }

            car.prevCol = car.col;
            car.prevRow = car.row;
            car.moveT = 0f;
            car.col += dirX[chosen];
            car.row += dirY[chosen];
            car.dirX = dirX[chosen];
            car.dirY = dirY[chosen];

            if (car.col == mazePlayerCol && car.row == mazePlayerRow) {
                failGame();
            }
        }

        private void drawMaze(Canvas canvas) {
            int top = colors.night
                    ? mix(colors.background, colors.card, 0.62f)
                    : mix(colors.gradientStart, colors.card, 0.40f);
            int bottom = colors.night
                    ? mix(colors.background, colors.accent, 0.10f)
                    : colors.gradientEnd;
            drawSceneGradient(canvas, top, bottom);

            float cell = 100f / MAZE_SIZE;
            int wallA = colors.night
                    ? mix(colors.card, colors.accent, 0.15f)
                    : mix(colors.surfaceSubtle, colors.card, 0.30f);
            int wallB = colors.night
                    ? mix(colors.card, colors.accent, 0.23f)
                    : mix(colors.surfaceSubtle, colors.accent, 0.12f);
            int wallShadow = Color.argb(colors.night ? 72 : 26, 0, 0, 0);
            int wallBorder = alphaColor(colors.border, colors.night ? 130 : 180);

            // 街区建筑块
            for (int r = 0; r < MAZE_SIZE; r++) {
                for (int col = 0; col < MAZE_SIZE; col++) {
                    if (mazeWalls[r][col] == 0) continue;
                    float x = gx(col * cell) + gs(0.55f);
                    float y = gy(r * cell) + gs(0.55f);
                    float size = gs(cell - 1.10f);
                    float rad = gs(1.25f);

                    useFill(wallShadow);
                    canvas.drawRoundRect(x + gs(0.2f), y + gs(0.55f),
                            x + size + gs(0.2f), y + size + gs(0.55f), rad, rad, fillPaint);
                    useFill(((r + col) & 1) == 0 ? wallA : wallB);
                    canvas.drawRoundRect(x, y, x + size, y + size, rad, rad, fillPaint);
                    useFill(alphaColor(colors.card, colors.night ? 22 : 74));
                    canvas.drawRoundRect(x + gs(0.9f), y + gs(0.85f),
                            x + size - gs(0.9f), y + gs(1.75f), rad * 0.5f, rad * 0.5f, fillPaint);
                    useStroke(wallBorder, Math.max(1f, gs(0.24f)));
                    canvas.drawRoundRect(x, y, x + size, y + size, rad, rad, strokePaint);

                    int detail = (r * 5 + col * 3) % 7;
                    if (detail == 0) {
                        float dx = x + size * 0.58f;
                        float dy = y + size * 0.36f;
                        useFill(alphaColor(colors.warn, colors.night ? 190 : 150));
                        canvas.drawRoundRect(dx, dy, dx + size * 0.20f, dy + size * 0.20f,
                                gs(0.25f), gs(0.25f), fillPaint);
                    } else if (detail == 3) {
                        float ly = y + size * 0.55f;
                        useStroke(alphaColor(colors.border, 150), Math.max(1f, gs(0.24f)));
                        canvas.drawLine(x + size * 0.30f, ly, x + size * 0.70f, ly, strokePaint);
                        canvas.drawLine(x + size * 0.36f, ly + size * 0.12f,
                                x + size * 0.64f, ly + size * 0.12f, strokePaint);
                    }
                }
            }

            for (int i = 0; i < mazePackages.size(); i++) {
                drawMazePackage(canvas, mazePackages.get(i), cell);
            }
            for (int i = 0; i < mazeCars.size(); i++) {
                drawMazeCar(canvas, mazeCars.get(i), cell, i);
            }
            drawMazePostman(canvas, cell);
        }

        private void drawMazePackage(Canvas canvas, MazePkg pkg, float cell) {
            float pulse = 0.5f + 0.5f * (float) Math.sin(mazeTime * 3.1f + pkg.phase);
            float bob = (float) Math.sin(mazeTime * 2.6f + pkg.phase) * 0.28f;
            float cxp = gx((pkg.col + 0.5f) * cell);
            float cyp = gy((pkg.row + 0.5f + bob) * cell);

            useStroke(alphaColor(artYellow, (int) (55f + 85f * pulse)), Math.max(1f, gs(0.28f)));
            canvas.drawCircle(cxp, cyp, gs(cell * 0.36f + 0.28f * pulse), strokePaint);
            useFill(Color.argb(colors.night ? 82 : 32, 0, 0, 0));
            canvas.drawOval(cxp - gs(2.8f), cyp + gs(2.3f), cxp + gs(2.8f), cyp + gs(3.6f), fillPaint);

            canvas.save();
            canvas.translate(cxp, cyp);
            canvas.scale(unitU, unitU);
            canvas.rotate((float) Math.sin(mazeTime * 2.0f + pkg.phase) * 5f);

            useFill(artCardboard);
            canvas.drawRoundRect(-2.6f, -2.2f, 2.6f, 2.6f, 0.55f, 0.55f, fillPaint);
            useFill(alphaColor(artCardboardDark, 135));
            canvas.drawRoundRect(1.25f, -2.0f, 2.45f, 2.45f, 0.45f, 0.45f, fillPaint);
            useFill(artTape);
            canvas.drawRect(-0.55f, -2.2f, 0.55f, 2.6f, fillPaint);
            useFill(alphaColor(artCream, 110));
            canvas.drawRoundRect(-2.1f, -1.85f, 2.1f, -1.0f, 0.3f, 0.3f, fillPaint);
            useFill(artRed);
            canvas.drawRoundRect(1.0f, -0.9f, 1.85f, -0.2f, 0.18f, 0.18f, fillPaint);
            useStroke(alphaColor(artInk, 130), 0.28f);
            canvas.drawRoundRect(-2.6f, -2.2f, 2.6f, 2.6f, 0.55f, 0.55f, strokePaint);
            canvas.restore();
        }

        private void drawMazePostman(Canvas canvas, float cell) {
            float t = easeOut(mazePlayerT);
            float cxCell = mazePlayerPrevCol + (mazePlayerCol - mazePlayerPrevCol) * t + 0.5f;
            float cyCell = mazePlayerPrevRow + (mazePlayerRow - mazePlayerPrevRow) * t + 0.5f;
            float bob = (float) Math.sin(mazeTime * 7f) * 0.12f;
            float px = gx(cxCell * cell);
            float py = gy(cyCell * cell + bob);

            canvas.save();
            canvas.translate(px, py);
            canvas.scale(unitU * 0.86f, unitU * 0.86f);

            useFill(Color.argb(colors.night ? 95 : 40, 0, 0, 0));
            canvas.drawOval(-3.5f, 3.0f, 3.5f, 4.8f, fillPaint);

            // 鞋
            useFill(artInk);
            canvas.drawRoundRect(-2.0f, 2.4f, -0.5f, 4.25f, 0.55f, 0.55f, fillPaint);
            canvas.drawRoundRect(0.5f, 2.4f, 2.0f, 4.25f, 0.55f, 0.55f, fillPaint);

            // 邮差包
            useFill(artOrange);
            canvas.drawRoundRect(-4.2f, 0.3f, -2.0f, 2.8f, 0.65f, 0.65f, fillPaint);
            useStroke(artInk, 0.3f);
            canvas.drawRoundRect(-4.2f, 0.3f, -2.0f, 2.8f, 0.65f, 0.65f, strokePaint);
            useStroke(alphaColor(artCream, 200), 0.26f);
            workPath.reset();
            workPath.moveTo(-3.7f, 0.85f);
            workPath.lineTo(-3.1f, 1.5f);
            workPath.lineTo(-2.5f, 0.85f);
            canvas.drawPath(workPath, strokePaint);

            // 制服
            useFill(artBlue);
            canvas.drawRoundRect(-3.0f, -1.35f, 3.0f, 3.25f, 1.35f, 1.35f, fillPaint);
            useFill(alphaColor(artInk, 110));
            canvas.drawRoundRect(-2.7f, 1.35f, 2.7f, 2.0f, 0.25f, 0.25f, fillPaint);
            useFill(artYellow);
            canvas.drawRoundRect(-0.55f, 1.28f, 0.55f, 2.08f, 0.2f, 0.2f, fillPaint);
            useFill(artCream);
            canvas.drawRoundRect(-1.4f, -1.7f, 1.4f, -0.8f, 0.4f, 0.4f, fillPaint);

            // 头与邮差帽
            useFill(artCream);
            canvas.drawCircle(0f, -3.0f, 2.65f, fillPaint);
            useFill(mix(artBlue, artInk, 0.15f));
            canvas.drawRoundRect(-2.85f, -5.85f, 2.85f, -3.65f, 1.15f, 1.15f, fillPaint);
            useFill(artInk);
            canvas.drawRoundRect(-3.55f, -3.95f, 1.9f, -3.25f, 0.35f, 0.35f, fillPaint);
            useFill(artYellow);
            canvas.drawCircle(0f, -4.8f, 0.48f, fillPaint);

            useFill(artInk);
            canvas.drawCircle(-0.95f, -2.65f, 0.33f, fillPaint);
            canvas.drawCircle(0.95f, -2.65f, 0.33f, fillPaint);
            useFill(alphaColor(artRed, 85));
            canvas.drawCircle(-1.65f, -1.95f, 0.38f, fillPaint);
            canvas.drawCircle(1.65f, -1.95f, 0.38f, fillPaint);
            workPath.reset();
            workPath.moveTo(-0.75f, -1.75f);
            workPath.quadTo(0f, -1.05f, 0.75f, -1.75f);
            useStroke(artInk, 0.30f);
            canvas.drawPath(workPath, strokePaint);

            if (mazeEatPulse > 0f) {
                useStroke(alphaColor(artYellow, (int) (mazeEatPulse * 170f)), 0.34f);
                canvas.drawCircle(0f, 1.0f, 6.2f + (1f - mazeEatPulse) * 2.4f, strokePaint);
            }
            canvas.restore();
        }

        private void drawMazeCar(Canvas canvas, MazeCar car, float cell, int index) {
            float t = easeOut(car.moveT);
            float cxCell = car.prevCol + (car.col - car.prevCol) * t + 0.5f;
            float cyCell = car.prevRow + (car.row - car.prevRow) * t + 0.5f;
            float angle;
            if (car.dirX > 0) {
                angle = 0f;
            } else if (car.dirX < 0) {
                angle = 180f;
            } else if (car.dirY > 0) {
                angle = 90f;
            } else {
                angle = -90f;
            }
            float px = gx(cxCell * cell);
            float py = gy(cyCell * cell);

            canvas.save();
            canvas.translate(px, py);
            canvas.rotate(angle);
            canvas.scale(unitU * 0.86f, unitU * 0.86f);

            useFill(Color.argb(colors.night ? 92 : 36, 0, 0, 0));
            canvas.drawOval(-4.2f, -1.4f, 4.2f, 3.4f, fillPaint);

            // 车轮
            useFill(artInk);
            canvas.drawRoundRect(-3.0f, -2.75f, -1.8f, -1.75f, 0.35f, 0.35f, fillPaint);
            canvas.drawRoundRect(-3.0f, 1.75f, -1.8f, 2.75f, 0.35f, 0.35f, fillPaint);
            canvas.drawRoundRect(1.4f, -2.75f, 2.6f, -1.75f, 0.35f, 0.35f, fillPaint);
            canvas.drawRoundRect(1.4f, 1.75f, 2.6f, 2.75f, 0.35f, 0.35f, fillPaint);

            // 车身
            int carBody = colors.night ? artBlue : mix(artBlue, artInk, 0.15f);
            useFill(carBody);
            canvas.drawRoundRect(-4.3f, -2.15f, 4.3f, 2.15f, 1.15f, 1.15f, fillPaint);
            useFill(artCream);
            canvas.drawRoundRect(-4.1f, -0.62f, 4.1f, 0.62f, 0.3f, 0.3f, fillPaint);
            useFill(mix(carBody, artInk, 0.25f));
            canvas.drawRoundRect(-2.05f, -1.55f, 1.95f, 1.55f, 0.75f, 0.75f, fillPaint);
            useFill(alphaColor(artCream, 210));
            canvas.drawRoundRect(2.05f, -1.35f, 2.95f, 1.35f, 0.4f, 0.4f, fillPaint);
            useFill(alphaColor(artCream, 120));
            canvas.drawRoundRect(-3.0f, -1.15f, -2.35f, 1.15f, 0.32f, 0.32f, fillPaint);

            // 车顶警灯：红蓝交替闪烁
            useFill(artInk);
            canvas.drawRoundRect(-0.85f, -0.95f, 0.85f, 0.95f, 0.4f, 0.4f, fillPaint);
            boolean flip = (((int) (mazeTime * 7f + index * 1.3f)) & 1) == 0;
            useFill(alphaColor(artRed, 85));
            canvas.drawCircle(-0.4f, 0f, 0.45f, fillPaint);
            useFill(alphaColor(artBlue, 85));
            canvas.drawCircle(0.4f, 0f, 0.45f, fillPaint);
            if (flip) {
                useFill(artRed);
                canvas.drawCircle(-0.4f, 0f, 0.43f, fillPaint);
                useFill(alphaColor(Color.WHITE, 190));
                canvas.drawCircle(-0.5f, -0.1f, 0.15f, fillPaint);
            } else {
                useFill(artBlue);
                canvas.drawCircle(0.4f, 0f, 0.43f, fillPaint);
                useFill(alphaColor(Color.WHITE, 190));
                canvas.drawCircle(0.3f, -0.1f, 0.15f, fillPaint);
            }

            // 车灯
            useFill(artYellow);
            canvas.drawCircle(3.85f, -1.2f, 0.36f, fillPaint);
            canvas.drawCircle(3.85f, 1.2f, 0.36f, fillPaint);
            useFill(artRed);
            canvas.drawCircle(-4.0f, -1.15f, 0.28f, fillPaint);
            canvas.drawCircle(-4.0f, 1.15f, 0.28f, fillPaint);
            useStroke(alphaColor(artInk, 95), 0.28f);
            canvas.drawRoundRect(-4.3f, -2.15f, 4.3f, 2.15f, 1.15f, 1.15f, strokePaint);
            canvas.restore();
        }

        // ------------------------------------------------------------------
        // 小游戏三：包裹合并（滑动合并同等级包裹升级）
        // ------------------------------------------------------------------

        private final int[][] mergeGrid = new int[MERGE_N][MERGE_N];
        private final float[][] mergeFx = new float[MERGE_N][MERGE_N];

        private void initMergePalette() {
            if (colors.night) {
                mergeFill[1] = 0xFF3A3228;
                mergeInk[1] = 0xFFF0DFC4;
                mergeFill[2] = 0xFF574124;
                mergeInk[2] = 0xFFF8E3BF;
                mergeFill[3] = 0xFF6E4B28;
                mergeInk[3] = 0xFFFFE7C4;
                mergeFill[4] = 0xFF855930;
                mergeInk[4] = 0xFFFFEBD0;
                mergeFill[5] = 0xFF98633A;
                mergeInk[5] = 0xFFFFF0DB;
                mergeFill[6] = 0xFFA96E44;
                mergeInk[6] = 0xFFFFF3E0;
                mergeFill[7] = 0xFFB7774B;
                mergeInk[7] = 0xFFFFF5E6;
                mergeFill[8] = 0xFFC18455;
                mergeInk[8] = 0xFFFFF6E9;
                mergeFill[9] = 0xFF4F7968;
                mergeInk[9] = 0xFFF3EADB;
                mergeFill[10] = 0xFF3F6959;
                mergeInk[10] = 0xFFF3EADB;
            } else {
                mergeFill[1] = 0xFFF2E8D8;
                mergeInk[1] = 0xFF6A4C2E;
                mergeFill[2] = 0xFFF8DBAE;
                mergeInk[2] = 0xFF744615;
                mergeFill[3] = 0xFFF1BC84;
                mergeInk[3] = 0xFF6B360D;
                mergeFill[4] = 0xFFE5A36B;
                mergeInk[4] = 0xFF55290B;
                mergeFill[5] = 0xFFD78754;
                mergeInk[5] = 0xFFFFF6E6;
                mergeFill[6] = 0xFFC77047;
                mergeInk[6] = 0xFFFFF6E6;
                mergeFill[7] = 0xFFB45D3B;
                mergeInk[7] = 0xFFFFF6E6;
                mergeFill[8] = 0xFF9D4F36;
                mergeInk[8] = 0xFFFFF6E6;
                mergeFill[9] = 0xFF7A8F72;
                mergeInk[9] = 0xFFFFF6E6;
                mergeFill[10] = 0xFF4F7A66;
                mergeInk[10] = 0xFFFFF6E6;
            }
            mergeFill[0] = 0;
            mergeInk[0] = 0;
        }

        private void resetMerge() {
            for (int r = 0; r < MERGE_N; r++) {
                for (int c = 0; c < MERGE_N; c++) {
                    mergeGrid[r][c] = 0;
                    mergeFx[r][c] = 0f;
                }
            }
            spawnMergeTile();
            spawnMergeTile();
        }

        private boolean spawnMergeTile() {
            int total = MERGE_N * MERGE_N;
            int[] empties = new int[total];
            int count = 0;
            for (int r = 0; r < MERGE_N; r++) {
                for (int c = 0; c < MERGE_N; c++) {
                    if (mergeGrid[r][c] == 0) {
                        empties[count++] = r * MERGE_N + c;
                    }
                }
            }
            if (count == 0) return false;
            int pick = empties[random.nextInt(count)];
            int r = pick / MERGE_N;
            int c = pick % MERGE_N;
            mergeGrid[r][c] = random.nextFloat() < 0.82f ? 1 : 2;
            mergeFx[r][c] = 1f;
            return true;
        }

        private void decayMergeFx(float dt) {
            for (int r = 0; r < MERGE_N; r++) {
                for (int c = 0; c < MERGE_N; c++) {
                    if (mergeFx[r][c] > 0f) {
                        mergeFx[r][c] = Math.max(0f, mergeFx[r][c] - dt * 5.2f);
                    }
                }
            }
        }

        private void stepMerge(float dt) {
            decayMergeFx(dt);
        }

        private int mergeScoreFor(int level) {
            int exp = Math.min(24, Math.max(1, level - 1));
            return 10 * (1 << exp);
        }

        private void mergeResolveLine(int[] in, int[] out, boolean[] mergedOut) {
            for (int i = 0; i < MERGE_N; i++) {
                out[i] = 0;
                mergedOut[i] = false;
            }
            int w = 0;
            for (int i = 0; i < MERGE_N; i++) {
                int v = in[i];
                if (v == 0) continue;
                if (i + 1 < MERGE_N && in[i + 1] == v) {
                    int nv = v + 1;
                    out[w] = nv;
                    mergedOut[w] = true;
                    score += mergeScoreFor(nv);
                    w++;
                    i++;
                } else {
                    out[w] = v;
                    w++;
                }
            }
        }

        private void mergeSwipe(int dx, int dy) {
            if (gameOver || gameIndex != GAME_MERGE) return;
            if (dx == 0 && dy == 0) return;
            boolean moved = false;
            boolean[][] mergedFlags = new boolean[MERGE_N][MERGE_N];

            if (dx != 0) {
                for (int r = 0; r < MERGE_N; r++) {
                    int[] line = new int[MERGE_N];
                    for (int k = 0; k < MERGE_N; k++) {
                        int c = dx < 0 ? k : MERGE_N - 1 - k;
                        line[k] = mergeGrid[r][c];
                    }
                    int[] out = new int[MERGE_N];
                    boolean[] mergedLine = new boolean[MERGE_N];
                    mergeResolveLine(line, out, mergedLine);
                    for (int k = 0; k < MERGE_N; k++) {
                        int c = dx < 0 ? k : MERGE_N - 1 - k;
                        if (mergeGrid[r][c] != out[k]) moved = true;
                        mergeGrid[r][c] = out[k];
                        if (mergedLine[k]) mergedFlags[r][c] = true;
                    }
                }
            } else {
                for (int c = 0; c < MERGE_N; c++) {
                    int[] line = new int[MERGE_N];
                    for (int k = 0; k < MERGE_N; k++) {
                        int r = dy < 0 ? k : MERGE_N - 1 - k;
                        line[k] = mergeGrid[r][c];
                    }
                    int[] out = new int[MERGE_N];
                    boolean[] mergedLine = new boolean[MERGE_N];
                    mergeResolveLine(line, out, mergedLine);
                    for (int k = 0; k < MERGE_N; k++) {
                        int r = dy < 0 ? k : MERGE_N - 1 - k;
                        if (mergeGrid[r][c] != out[k]) moved = true;
                        mergeGrid[r][c] = out[k];
                        if (mergedLine[k]) mergedFlags[r][c] = true;
                    }
                }
            }

            if (!moved) return;
            for (int r = 0; r < MERGE_N; r++) {
                for (int c = 0; c < MERGE_N; c++) {
                    mergeFx[r][c] = mergedFlags[r][c] ? 1f : 0f;
                }
            }
            spawnMergeTile();
            if (!mergeCanMove()) {
                failGame();
            }
        }

        private boolean mergeCanMove() {
            for (int r = 0; r < MERGE_N; r++) {
                for (int c = 0; c < MERGE_N; c++) {
                    if (mergeGrid[r][c] == 0) return true;
                    if (c + 1 < MERGE_N && mergeGrid[r][c] == mergeGrid[r][c + 1]) return true;
                    if (r + 1 < MERGE_N && mergeGrid[r][c] == mergeGrid[r + 1][c]) return true;
                }
            }
            return false;
        }

        private String mergeLabel(int level) {
            if (level <= 0) return "";
            if (level >= 11) return "超级仓";
            return mergeLabels[Math.min(level, mergeLabels.length - 1)];
        }

        private void drawSparkle(Canvas canvas, float cx, float cy, float outer, float inner, int color) {
            workPath.reset();
            for (int i = 0; i < 8; i++) {
                float radius = (i & 1) == 0 ? outer : inner;
                double angle = -Math.PI / 2.0 + i * Math.PI / 4.0;
                float x = cx + (float) (Math.cos(angle) * radius);
                float y = cy + (float) (Math.sin(angle) * radius);
                if (i == 0) {
                    workPath.moveTo(x, y);
                } else {
                    workPath.lineTo(x, y);
                }
            }
            workPath.close();
            useFill(color);
            canvas.drawPath(workPath, fillPaint);
        }

        private void drawMerge(Canvas canvas) {
            int top = colors.night
                    ? mix(colors.background, colors.card, 0.55f)
                    : mix(colors.gradientStart, colors.card, 0.50f);
            int bottom = colors.night
                    ? mix(colors.card, colors.accent, 0.10f)
                    : mix(colors.gradientEnd, colors.card, 0.25f);
            drawSceneGradient(canvas, top, bottom);

            float pad = 4f;
            float gap = 2.2f;
            float cell = (100f - pad * 2f - gap * 3f) / 4f;
            int emptyFill = colors.night
                    ? mix(colors.background, colors.card, 0.62f)
                    : mix(colors.track, colors.card, 0.25f);
            int emptyStroke = alphaColor(colors.border, colors.night ? 90 : 120);

            for (int r = 0; r < MERGE_N; r++) {
                for (int c = 0; c < MERGE_N; c++) {
                    float x = pad + c * (cell + gap);
                    float y = pad + r * (cell + gap);
                    float rad = gs(cell * 0.14f);
                    useFill(emptyFill);
                    canvas.drawRoundRect(gx(x), gy(y), gx(x + cell), gy(y + cell), rad, rad, fillPaint);
                    useStroke(emptyStroke, Math.max(1f, gs(0.25f)));
                    canvas.drawRoundRect(gx(x), gy(y), gx(x + cell), gy(y + cell), rad, rad, strokePaint);
                }
            }
            for (int r = 0; r < MERGE_N; r++) {
                for (int c = 0; c < MERGE_N; c++) {
                    int level = mergeGrid[r][c];
                    if (level <= 0) continue;
                    float x = pad + c * (cell + gap);
                    float y = pad + r * (cell + gap);
                    drawMergeTile(canvas, r, c, x, y, cell, level);
                }
            }
        }

        private void drawMergeTile(Canvas canvas, int r, int c, float x, float y, float cell, int level) {
            int paletteIndex = Math.min(level, 10);
            int tileFill = mergeFill[paletteIndex];
            int ink = mergeInk[paletteIndex];
            float fx = clamp01(mergeFx[r][c]);
            float pop = 1f + 0.16f * fx;
            float half = cell * 0.5f - 0.25f;
            float cx = gx(x + cell * 0.5f);
            float cy = gy(y + cell * 0.5f);

            canvas.save();
            canvas.translate(cx, cy);
            canvas.scale(unitU * pop, unitU * pop);

            useFill(Color.argb(colors.night ? 92 : 36, 0, 0, 0));
            canvas.drawRoundRect(-half + 0.25f, -half + 0.9f, half + 0.25f, half + 0.9f,
                    2.6f, 2.6f, fillPaint);

            int darker = mix(tileFill, ink, colors.night ? 0.42f : 0.28f);
            useFill(darker);
            canvas.drawRoundRect(-half, -half + 0.65f, half, half + 0.65f, 2.6f, 2.6f, fillPaint);
            useFill(tileFill);
            canvas.drawRoundRect(-half, -half, half, half, 2.6f, 2.6f, fillPaint);
            useFill(alphaColor(Color.WHITE, colors.night ? 20 : 72));
            canvas.drawRoundRect(-half + 0.95f, -half + 0.75f, half - 0.95f, -half + 2.1f,
                    0.95f, 0.95f, fillPaint);
            useStroke(alphaColor(ink, colors.night ? 80 : 55), 0.24f);
            canvas.drawRoundRect(-half, -half, half, half, 2.6f, 2.6f, strokePaint);

            boolean superLevel = level >= 11;
            drawParcelIcon(canvas, paletteIndex, ink, superLevel);

            String label = mergeLabel(level);
            textPaint.setShader(null);
            textPaint.setStyle(Paint.Style.FILL);
            textPaint.setTypeface(Typeface.DEFAULT_BOLD);
            textPaint.setTextSize(3.55f);
            textPaint.setTextAlign(Paint.Align.CENTER);
            textPaint.setColor(ink);
            canvas.drawText(label, 0f, 7.85f, textPaint);
            canvas.restore();
        }

        private void drawParcelIcon(Canvas canvas, int level, int ink, boolean superLevel) {
            switch (level) {
                case 1: {
                    // 信封
                    useFill(alphaColor(ink, 34));
                    canvas.drawRoundRect(-4.8f, -6.2f, 4.8f, 1.0f, 0.8f, 0.8f, fillPaint);
                    useStroke(ink, 0.38f);
                    canvas.drawRoundRect(-4.8f, -6.2f, 4.8f, 1.0f, 0.8f, 0.8f, strokePaint);
                    workPath.reset();
                    workPath.moveTo(-4.35f, -5.75f);
                    workPath.lineTo(0f, -2.95f);
                    workPath.lineTo(4.35f, -5.75f);
                    canvas.drawPath(workPath, strokePaint);
                    useFill(ink);
                    canvas.drawRoundRect(2.6f, -5.35f, 3.9f, -4.05f, 0.25f, 0.25f, fillPaint);
                    canvas.drawRoundRect(-4.0f, -1.2f, -1.8f, -0.7f, 0.2f, 0.2f, fillPaint);
                    canvas.drawRoundRect(-4.0f, 0.0f, -2.6f, 0.5f, 0.2f, 0.2f, fillPaint);
                    break;
                }
                case 2: {
                    // 小纸盒
                    useFill(alphaColor(ink, 38));
                    canvas.drawRoundRect(-3.9f, -4.2f, 3.9f, 1.6f, 0.6f, 0.6f, fillPaint);
                    workPath.reset();
                    workPath.moveTo(-3.9f, -4.2f);
                    workPath.lineTo(-2.8f, -5.35f);
                    workPath.lineTo(2.8f, -5.35f);
                    workPath.lineTo(3.9f, -4.2f);
                    workPath.close();
                    useFill(alphaColor(ink, 64));
                    canvas.drawPath(workPath, fillPaint);
                    useStroke(ink, 0.38f);
                    canvas.drawRoundRect(-3.9f, -4.2f, 3.9f, 1.6f, 0.6f, 0.6f, strokePaint);
                    canvas.drawPath(workPath, strokePaint);
                    useFill(alphaColor(ink, 175));
                    canvas.drawRect(-0.55f, -5.3f, 0.55f, 1.55f, fillPaint);
                    break;
                }
                case 3: {
                    // 纸箱
                    useFill(alphaColor(ink, 36));
                    canvas.drawRoundRect(-4.7f, -4.3f, 4.7f, 2.0f, 0.65f, 0.65f, fillPaint);
                    workPath.reset();
                    workPath.moveTo(-4.7f, -4.3f);
                    workPath.lineTo(-3.5f, -5.5f);
                    workPath.lineTo(3.5f, -5.5f);
                    workPath.lineTo(4.7f, -4.3f);
                    workPath.close();
                    useFill(alphaColor(ink, 58));
                    canvas.drawPath(workPath, fillPaint);
                    useStroke(ink, 0.40f);
                    canvas.drawRoundRect(-4.7f, -4.3f, 4.7f, 2.0f, 0.65f, 0.65f, strokePaint);
                    canvas.drawPath(workPath, strokePaint);
                    useFill(alphaColor(ink, 175));
                    canvas.drawRect(-0.6f, -5.45f, 0.6f, 1.95f, fillPaint);
                    useStroke(alphaColor(ink, 150), 0.34f);
                    canvas.drawLine(-3.5f, -1.4f, -1.6f, -1.4f, strokePaint);
                    canvas.drawLine(-3.5f, -0.4f, -2.3f, -0.4f, strokePaint);
                    break;
                }
                case 4: {
                    // 周转箱
                    useFill(alphaColor(ink, 30));
                    canvas.drawRoundRect(-4.8f, -4.4f, 4.8f, 1.9f, 0.85f, 0.85f, fillPaint);
                    useStroke(ink, 0.42f);
                    canvas.drawRoundRect(-4.8f, -4.4f, 4.8f, 1.9f, 0.85f, 0.85f, strokePaint);
                    useStroke(alphaColor(ink, 195), 0.42f);
                    canvas.drawLine(-2.3f, -3.85f, -2.3f, 1.35f, strokePaint);
                    canvas.drawLine(0f, -3.85f, 0f, 1.35f, strokePaint);
                    canvas.drawLine(2.3f, -3.85f, 2.3f, 1.35f, strokePaint);
                    workPath.reset();
                    workPath.moveTo(-1.8f, -4.4f);
                    workPath.lineTo(-1.8f, -5.45f);
                    workPath.lineTo(1.8f, -5.45f);
                    workPath.lineTo(1.8f, -4.4f);
                    useStroke(ink, 0.5f);
                    canvas.drawPath(workPath, strokePaint);
                    useFill(ink);
                    canvas.drawRoundRect(-0.75f, -2.1f, 0.75f, -0.6f, 0.25f, 0.25f, fillPaint);
                    break;
                }
                case 5: {
                    // 托盘与两件包裹
                    useFill(alphaColor(ink, 48));
                    canvas.drawRoundRect(-4.5f, -4.8f, -0.4f, -0.1f, 0.45f, 0.45f, fillPaint);
                    useStroke(ink, 0.34f);
                    canvas.drawRoundRect(-4.5f, -4.8f, -0.4f, -0.1f, 0.45f, 0.45f, strokePaint);
                    useFill(alphaColor(ink, 72));
                    canvas.drawRoundRect(0.3f, -5.4f, 4.5f, -0.1f, 0.45f, 0.45f, fillPaint);
                    useStroke(ink, 0.34f);
                    canvas.drawRoundRect(0.3f, -5.4f, 4.5f, -0.1f, 0.45f, 0.45f, strokePaint);
                    useFill(alphaColor(ink, 170));
                    canvas.drawRect(-2.75f, -4.8f, -2.15f, -0.1f, fillPaint);
                    canvas.drawRect(1.85f, -5.4f, 2.45f, -0.1f, fillPaint);
                    useFill(ink);
                    canvas.drawRoundRect(-4.9f, 0.45f, 4.9f, 1.25f, 0.3f, 0.3f, fillPaint);
                    canvas.drawRoundRect(-4.9f, 1.75f, 4.9f, 2.55f, 0.3f, 0.3f, fillPaint);
                    canvas.drawRoundRect(-3.85f, 0.45f, -2.75f, 2.55f, 0.2f, 0.2f, fillPaint);
                    canvas.drawRoundRect(-0.55f, 0.45f, 0.55f, 2.55f, 0.2f, 0.2f, fillPaint);
                    canvas.drawRoundRect(2.75f, 0.45f, 3.85f, 2.55f, 0.2f, 0.2f, fillPaint);
                    break;
                }
                case 6: {
                    // 手推车
                    useStroke(ink, 0.6f);
                    workPath.reset();
                    workPath.moveTo(3.1f, 1.4f);
                    workPath.lineTo(3.1f, -5.2f);
                    workPath.lineTo(1.5f, -5.2f);
                    canvas.drawPath(workPath, strokePaint);
                    useFill(ink);
                    canvas.drawRoundRect(-4.8f, 1.35f, 3.9f, 2.25f, 0.4f, 0.4f, fillPaint);
                    useFill(alphaColor(ink, 48));
                    canvas.drawRoundRect(-4.3f, -3.6f, 2.1f, 1.4f, 0.5f, 0.5f, fillPaint);
                    useStroke(ink, 0.36f);
                    canvas.drawRoundRect(-4.3f, -3.6f, 2.1f, 1.4f, 0.5f, 0.5f, strokePaint);
                    useFill(alphaColor(ink, 170));
                    canvas.drawRect(-1.65f, -3.6f, -0.55f, 1.4f, fillPaint);
                    useFill(ink);
                    canvas.drawCircle(-3.0f, 2.9f, 1.0f, fillPaint);
                    canvas.drawCircle(2.2f, 2.9f, 1.0f, fillPaint);
                    useFill(alphaColor(Color.WHITE, 70));
                    canvas.drawCircle(-3.0f, 2.9f, 0.38f, fillPaint);
                    canvas.drawCircle(2.2f, 2.9f, 0.38f, fillPaint);
                    break;
                }
                case 7: {
                    // 厢式货车
                    useFill(alphaColor(ink, 42));
                    canvas.drawRoundRect(-5.0f, -5.3f, -0.4f, 1.7f, 0.5f, 0.5f, fillPaint);
                    useStroke(ink, 0.38f);
                    canvas.drawRoundRect(-5.0f, -5.3f, -0.4f, 1.7f, 0.5f, 0.5f, strokePaint);
                    useStroke(alphaColor(ink, 150), 0.3f);
                    canvas.drawLine(-3.5f, -4.7f, -3.5f, 1.1f, strokePaint);
                    canvas.drawLine(-1.9f, -4.7f, -1.9f, 1.1f, strokePaint);
                    workPath.reset();
                    workPath.moveTo(-0.35f, -2.3f);
                    workPath.lineTo(2.0f, -2.3f);
                    workPath.lineTo(4.2f, -0.1f);
                    workPath.lineTo(4.2f, 1.7f);
                    workPath.lineTo(-0.35f, 1.7f);
                    workPath.close();
                    useFill(alphaColor(ink, 85));
                    canvas.drawPath(workPath, fillPaint);
                    useStroke(ink, 0.38f);
                    canvas.drawPath(workPath, strokePaint);
                    workPath.reset();
                    workPath.moveTo(1.0f, -1.7f);
                    workPath.lineTo(2.25f, -1.7f);
                    workPath.lineTo(3.25f, -0.55f);
                    workPath.lineTo(1.0f, -0.55f);
                    workPath.close();
                    useFill(alphaColor(ink, 195));
                    canvas.drawPath(workPath, fillPaint);
                    useFill(ink);
                    canvas.drawCircle(-3.1f, 2.35f, 1.15f, fillPaint);
                    canvas.drawCircle(2.25f, 2.35f, 1.15f, fillPaint);
                    useFill(alphaColor(Color.WHITE, 75));
                    canvas.drawCircle(-3.1f, 2.35f, 0.42f, fillPaint);
                    canvas.drawCircle(2.25f, 2.35f, 0.42f, fillPaint);
                    break;
                }
                case 8: {
                    // 集装箱
                    useFill(alphaColor(ink, 38));
                    canvas.drawRoundRect(-5.1f, -4.4f, 5.1f, 1.9f, 0.45f, 0.45f, fillPaint);
                    useStroke(ink, 0.40f);
                    canvas.drawRoundRect(-5.1f, -4.4f, 5.1f, 1.9f, 0.45f, 0.45f, strokePaint);
                    useStroke(alphaColor(ink, 185), 0.32f);
                    canvas.drawLine(-3.5f, -3.9f, -3.5f, 1.4f, strokePaint);
                    canvas.drawLine(-1.75f, -3.9f, -1.75f, 1.4f, strokePaint);
                    canvas.drawLine(0f, -3.9f, 0f, 1.4f, strokePaint);
                    canvas.drawLine(1.75f, -3.9f, 1.75f, 1.4f, strokePaint);
                    canvas.drawLine(3.5f, -3.9f, 3.5f, 1.4f, strokePaint);
                    useFill(ink);
                    canvas.drawRect(-5.1f, -4.4f, -4.25f, -3.55f, fillPaint);
                    canvas.drawRect(4.25f, -4.4f, 5.1f, -3.55f, fillPaint);
                    canvas.drawRect(-5.1f, 1.05f, -4.25f, 1.9f, fillPaint);
                    canvas.drawRect(4.25f, 1.05f, 5.1f, 1.9f, fillPaint);
                    break;
                }
                case 9: {
                    // 分拨站
                    workPath.reset();
                    workPath.moveTo(-5.3f, -1.15f);
                    workPath.lineTo(0f, -5.5f);
                    workPath.lineTo(5.3f, -1.15f);
                    workPath.close();
                    useFill(alphaColor(ink, 85));
                    canvas.drawPath(workPath, fillPaint);
                    useStroke(ink, 0.40f);
                    canvas.drawPath(workPath, strokePaint);
                    useFill(alphaColor(ink, 28));
                    canvas.drawRoundRect(-4.5f, -1.15f, 4.5f, 2.1f, 0.4f, 0.4f, fillPaint);
                    useStroke(ink, 0.40f);
                    canvas.drawRoundRect(-4.5f, -1.15f, 4.5f, 2.1f, 0.4f, 0.4f, strokePaint);
                    useFill(alphaColor(ink, 155));
                    canvas.drawRect(-1.5f, -0.35f, 1.5f, 2.1f, fillPaint);
                    useStroke(alphaColor(Color.WHITE, 120), 0.26f);
                    canvas.drawLine(0f, -0.35f, 0f, 2.1f, strokePaint);
                    useFill(alphaColor(ink, 175));
                    canvas.drawRoundRect(-3.75f, 0f, -2.25f, 1.0f, 0.2f, 0.2f, fillPaint);
                    canvas.drawRoundRect(2.25f, 0f, 3.75f, 1.0f, 0.2f, 0.2f, fillPaint);
                    break;
                }
                case 10:
                default: {
                    // 物流园 / 超级仓
                    useFill(alphaColor(ink, 34));
                    canvas.drawRoundRect(-4.8f, -5.2f, 4.8f, 2.2f, 1.05f, 1.05f, fillPaint);
                    useStroke(ink, 0.44f);
                    canvas.drawRoundRect(-4.8f, -5.2f, 4.8f, 2.2f, 1.05f, 1.05f, strokePaint);
                    useFill(alphaColor(ink, 145));
                    canvas.drawRect(-0.6f, -5.15f, 0.6f, 2.15f, fillPaint);
                    canvas.drawRect(-4.55f, -1.9f, 4.55f, -0.7f, fillPaint);
                    drawSparkle(canvas, 0f, -2.0f, 2.3f, 0.72f, ink);
                    if (superLevel) {
                        drawSparkle(canvas, 3.7f, -4.4f, 1.05f, 0.34f, ink);
                    }
                    break;
                }
            }
        }

        // ------------------------------------------------------------------
        // 小游戏四：快递列车（滑动吃包裹变长）
        // ------------------------------------------------------------------

        private final int[] snakeX = new int[SNAKE_N * SNAKE_N];
        private final int[] snakeY = new int[SNAKE_N * SNAKE_N];
        private final int[] snakePrevX = new int[SNAKE_N * SNAKE_N];
        private final int[] snakePrevY = new int[SNAKE_N * SNAKE_N];
        private final int[] snakeQueueX = new int[2];
        private final int[] snakeQueueY = new int[2];
        private final float[] snakeDrawX = new float[SNAKE_N * SNAKE_N];
        private final float[] snakeDrawY = new float[SNAKE_N * SNAKE_N];
        private int snakeLen;
        private int snakeDirX;
        private int snakeDirY;
        private int snakeQueueCount;
        private int snakeFoodX;
        private int snakeFoodY;
        private float snakeAccum;
        private float snakeInterval;
        private float snakeMoveT;
        private float snakeMoveDuration;
        private float snakeReady;
        private float snakeEatFx;
        private float snakeTime;

        private void resetSnake() {
            snakeLen = 4;
            snakeDirX = 1;
            snakeDirY = 0;
            snakeQueueCount = 0;
            snakeAccum = 0f;
            snakeInterval = 0.17f;
            snakeMoveT = 1f;
            snakeMoveDuration = 0.17f;
            snakeReady = 0.65f;
            snakeEatFx = 0f;
            snakeTime = 0f;
            int cy = SNAKE_N / 2;
            int headX = SNAKE_N / 2;
            for (int i = 0; i < snakeLen; i++) {
                snakeX[i] = headX - i;
                snakeY[i] = cy;
                snakePrevX[i] = snakeX[i];
                snakePrevY[i] = snakeY[i];
            }
            spawnSnakeFood();
        }

        private boolean spawnSnakeFood() {
            int total = SNAKE_N * SNAKE_N;
            int empty = total - snakeLen;
            if (empty <= 0) return false;
            int pick = random.nextInt(empty);
            for (int idx = 0; idx < total; idx++) {
                int c = idx % SNAKE_N;
                int r = idx / SNAKE_N;
                boolean used = false;
                for (int i = 0; i < snakeLen; i++) {
                    if (snakeX[i] == c && snakeY[i] == r) {
                        used = true;
                        break;
                    }
                }
                if (used) continue;
                if (pick == 0) {
                    snakeFoodX = c;
                    snakeFoodY = r;
                    return true;
                }
                pick--;
            }
            return false;
        }

        private void snakeQueueDir(int dx, int dy) {
            if (gameOver || gameIndex != GAME_SNAKE) return;
            if (dx == 0 && dy == 0) return;
            int lastX = snakeQueueCount > 0 ? snakeQueueX[snakeQueueCount - 1] : snakeDirX;
            int lastY = snakeQueueCount > 0 ? snakeQueueY[snakeQueueCount - 1] : snakeDirY;
            if ((dx == -lastX && dy == -lastY) || (dx == lastX && dy == lastY)) return;
            if (snakeQueueCount >= 2) return;
            snakeQueueX[snakeQueueCount] = dx;
            snakeQueueY[snakeQueueCount] = dy;
            snakeQueueCount++;
        }

        private void stepSnake(float dt) {
            snakeTime += dt;
            if (snakeEatFx > 0f) {
                snakeEatFx = Math.max(0f, snakeEatFx - dt * 4.5f);
            }
            if (snakeMoveT < 1f) {
                snakeMoveT = Math.min(1f, snakeMoveT + dt / Math.max(0.001f, snakeMoveDuration));
            }
            if (snakeReady > 0f) {
                snakeReady -= dt;
                if (snakeReady < 0f) snakeReady = 0f;
                return;
            }
            snakeAccum += dt;
            int guard = 0;
            while (snakeAccum >= snakeInterval && !gameOver && guard < 3) {
                snakeAccum -= snakeInterval;
                guard++;
                stepSnakeMove();
            }
        }

        private void stepSnakeMove() {
            if (snakeQueueCount > 0) {
                snakeDirX = snakeQueueX[0];
                snakeDirY = snakeQueueY[0];
                if (snakeQueueCount > 1) {
                    snakeQueueX[0] = snakeQueueX[1];
                    snakeQueueY[0] = snakeQueueY[1];
                }
                snakeQueueCount--;
            }

            int nx = snakeX[0] + snakeDirX;
            int ny = snakeY[0] + snakeDirY;
            if (nx < 0 || nx >= SNAKE_N || ny < 0 || ny >= SNAKE_N) {
                failGame();
                return;
            }
            boolean eat = nx == snakeFoodX && ny == snakeFoodY;
            int limit = eat ? snakeLen : snakeLen - 1;
            for (int i = 0; i < limit; i++) {
                if (snakeX[i] == nx && snakeY[i] == ny) {
                    failGame();
                    return;
                }
            }

            if (eat) {
                for (int i = 0; i < snakeLen; i++) {
                    snakePrevX[i] = snakeX[i];
                    snakePrevY[i] = snakeY[i];
                }
                snakePrevX[snakeLen] = snakeX[snakeLen - 1];
                snakePrevY[snakeLen] = snakeY[snakeLen - 1];
                for (int i = snakeLen; i >= 1; i--) {
                    snakeX[i] = snakeX[i - 1];
                    snakeY[i] = snakeY[i - 1];
                }
                snakeX[0] = nx;
                snakeY[0] = ny;
                snakeLen++;
                score += 10;
                snakeEatFx = 1f;
                snakeInterval = Math.max(0.075f, 0.17f - (snakeLen - 4) * 0.0042f);
                snakeAccum = Math.min(snakeAccum, snakeInterval * 0.5f);
                if (!spawnSnakeFood()) {
                    failGame();
                }
            } else {
                for (int i = 0; i < snakeLen; i++) {
                    snakePrevX[i] = snakeX[i];
                    snakePrevY[i] = snakeY[i];
                }
                for (int i = snakeLen - 1; i >= 1; i--) {
                    snakeX[i] = snakeX[i - 1];
                    snakeY[i] = snakeY[i - 1];
                }
                snakeX[0] = nx;
                snakeY[0] = ny;
            }
            snakeMoveT = 0f;
            snakeMoveDuration = snakeInterval;
        }

        private void drawSnake(Canvas canvas) {
            int top = colors.night
                    ? mix(colors.background, colors.card, 0.66f)
                    : mix(colors.gradientStart, colors.card, 0.45f);
            int bottom = colors.night
                    ? mix(colors.background, colors.accent, 0.10f)
                    : colors.gradientEnd;
            drawSceneGradient(canvas, top, bottom);

            float cell = SNAKE_CELL;
            float originX = SNAKE_PAD;
            float originY = SNAKE_PAD;
            int parityFill = alphaColor(colors.night ? colors.card : Color.WHITE, colors.night ? 20 : 88);
            for (int r = 0; r < SNAKE_N; r++) {
                for (int c = 0; c < SNAKE_N; c++) {
                    if (((r + c) & 1) == 0) {
                        useFill(parityFill);
                        canvas.drawRect(gx(originX + c * cell), gy(originY + r * cell),
                                gx(originX + (c + 1) * cell), gy(originY + (r + 1) * cell), fillPaint);
                    }
                }
            }
            useStroke(alphaColor(colors.accent, colors.night ? 130 : 110), Math.max(1f, gs(0.45f)));
            canvas.drawRoundRect(gx(originX), gy(originY), gx(originX + SNAKE_N * cell),
                    gy(originY + SNAKE_N * cell), gs(1.2f), gs(1.2f), strokePaint);

            drawSnakeFood(canvas);

            float t = clamp01(snakeMoveT);
            for (int i = 0; i < snakeLen; i++) {
                float fcx = snakePrevX[i] + (snakeX[i] - snakePrevX[i]) * t;
                float fcy = snakePrevY[i] + (snakeY[i] - snakePrevY[i]) * t;
                snakeDrawX[i] = gx(originX + (fcx + 0.5f) * cell);
                snakeDrawY[i] = gy(originY + (fcy + 0.5f) * cell);
            }

            if (snakeLen > 1) {
                workPath.reset();
                workPath.moveTo(snakeDrawX[snakeLen - 1], snakeDrawY[snakeLen - 1]);
                for (int i = snakeLen - 2; i >= 0; i--) {
                    workPath.lineTo(snakeDrawX[i], snakeDrawY[i]);
                }
                useStroke(alphaColor(artInk, colors.night ? 200 : 170), Math.max(gs(cell * 0.28f), dp(2f)));
                canvas.drawPath(workPath, strokePaint);
                useStroke(mix(colors.accent, colors.background, 0.35f), Math.max(gs(cell * 0.16f), dp(1.2f)));
                canvas.drawPath(workPath, strokePaint);
            }

            for (int i = snakeLen - 1; i >= 0; i--) {
                if (i == 0) {
                    drawSnakeHead(canvas, snakeDrawX[0], snakeDrawY[0], cell);
                } else {
                    drawSnakeCarriage(canvas, snakeDrawX[i], snakeDrawY[i], cell, i);
                }
            }
        }

        private void drawSnakeFood(Canvas canvas) {
            float cell = SNAKE_CELL;
            float fx = SNAKE_PAD + (snakeFoodX + 0.5f) * cell;
            float fy = SNAKE_PAD + (snakeFoodY + 0.5f) * cell;
            float pulse = 0.5f + 0.5f * (float) Math.sin(snakeTime * 5.0f);
            float cxp = gx(fx);
            float cyp = gy(fy);

            useStroke(alphaColor(artYellow, (int) (60f + 100f * pulse)), Math.max(1f, gs(0.3f)));
            canvas.drawCircle(cxp, cyp, gs(cell * 0.40f + 0.25f * pulse), strokePaint);
            useFill(Color.argb(colors.night ? 85 : 32, 0, 0, 0));
            canvas.drawOval(cxp - gs(2.9f), cyp + gs(2.4f), cxp + gs(2.9f), cyp + gs(3.7f), fillPaint);

            canvas.save();
            canvas.translate(cxp, cyp);
            canvas.scale(unitU, unitU);
            float bob = (float) Math.sin(snakeTime * 4.2f) * 0.3f;
            canvas.translate(0f, bob);
            canvas.rotate((float) Math.sin(snakeTime * 2.8f) * 6f);

            useFill(artCardboard);
            canvas.drawRoundRect(-2.6f, -2.4f, 2.6f, 2.6f, 0.6f, 0.6f, fillPaint);
            useFill(alphaColor(artCardboardDark, 130));
            canvas.drawRoundRect(1.25f, -2.2f, 2.45f, 2.45f, 0.45f, 0.45f, fillPaint);
            useFill(artTape);
            canvas.drawRect(-0.55f, -2.4f, 0.55f, 2.6f, fillPaint);
            useFill(alphaColor(artCream, 110));
            canvas.drawRoundRect(-2.1f, -2.05f, 2.1f, -1.2f, 0.3f, 0.3f, fillPaint);
            useFill(artRed);
            canvas.drawRoundRect(0.95f, -1.0f, 1.85f, -0.3f, 0.18f, 0.18f, fillPaint);
            useStroke(alphaColor(artInk, 130), 0.28f);
            canvas.drawRoundRect(-2.6f, -2.4f, 2.6f, 2.6f, 0.6f, 0.6f, strokePaint);

            useFill(alphaColor(artYellow, 160 + (int) (60f * pulse)));
            canvas.drawCircle(-3.7f, -3.4f, 0.35f, fillPaint);
            canvas.drawCircle(3.9f, 2.8f, 0.28f, fillPaint);
            canvas.restore();
        }

        private void drawSnakeCarriage(Canvas canvas, float px, float py, float cell, int index) {
            float sc = cell * 0.82f;
            int bodyColor;
            int detailColor;
            if ((index & 1) == 1) {
                bodyColor = colors.accent;
                detailColor = colors.accentText;
            } else {
                bodyColor = mix(colors.primaryButtonBg, colors.card, colors.night ? 0.34f : 0.30f);
                detailColor = colors.primaryButtonText;
            }

            canvas.save();
            canvas.translate(px, py);
            canvas.scale(unitU, unitU);

            useFill(Color.argb(colors.night ? 85 : 30, 0, 0, 0));
            canvas.drawRoundRect(-sc * 0.5f + 0.25f, -sc * 0.5f + 0.65f,
                    sc * 0.5f + 0.25f, sc * 0.5f + 0.65f, sc * 0.27f, sc * 0.27f, fillPaint);
            useFill(bodyColor);
            canvas.drawRoundRect(-sc * 0.5f, -sc * 0.5f, sc * 0.5f, sc * 0.5f,
                    sc * 0.27f, sc * 0.27f, fillPaint);
            useFill(alphaColor(detailColor, colors.night ? 26 : 34));
            canvas.drawRoundRect(-sc * 0.36f, sc * 0.30f, sc * 0.36f, sc * 0.43f,
                    sc * 0.06f, sc * 0.06f, fillPaint);
            useFill(alphaColor(Color.WHITE, colors.night ? 24 : 78));
            canvas.drawRoundRect(-sc * 0.32f, -sc * 0.39f, sc * 0.32f, -sc * 0.24f,
                    sc * 0.07f, sc * 0.07f, fillPaint);

            // 车顶小包裹标记
            float b = sc * 0.17f;
            float cy = -sc * 0.02f;
            useFill(alphaColor(detailColor, 195));
            canvas.drawRoundRect(-b, cy - b, b, cy + b, b * 0.36f, b * 0.36f, fillPaint);
            useStroke(bodyColor, Math.max(0.10f, sc * 0.032f));
            canvas.drawLine(-b * 0.66f, cy, b * 0.66f, cy, strokePaint);
            canvas.drawLine(0f, cy - b * 0.66f, 0f, cy + b * 0.66f, strokePaint);

            useStroke(alphaColor(artInk, colors.night ? 70 : 55), 0.22f);
            canvas.drawRoundRect(-sc * 0.5f, -sc * 0.5f, sc * 0.5f, sc * 0.5f,
                    sc * 0.27f, sc * 0.27f, strokePaint);
            canvas.restore();
        }

        private void drawSnakeHead(Canvas canvas, float px, float py, float cell) {
            float sh = cell * (0.92f + 0.08f * snakeEatFx);
            float angle;
            if (snakeDirX > 0) {
                angle = 0f;
            } else if (snakeDirX < 0) {
                angle = 180f;
            } else if (snakeDirY > 0) {
                angle = 90f;
            } else {
                angle = -90f;
            }

            canvas.save();
            canvas.translate(px, py);
            canvas.rotate(angle);
            canvas.scale(unitU, unitU);

            useFill(Color.argb(colors.night ? 85 : 30, 0, 0, 0));
            canvas.drawRoundRect(-sh * 0.5f + 0.25f, -sh * 0.5f + 0.7f,
                    sh * 0.5f + 0.25f, sh * 0.5f + 0.7f, sh * 0.29f, sh * 0.29f, fillPaint);
            useFill(artOrange);
            canvas.drawRoundRect(-sh * 0.5f, -sh * 0.5f, sh * 0.5f, sh * 0.5f,
                    sh * 0.29f, sh * 0.29f, fillPaint);
            useFill(alphaColor(artOrangeDark, 150));
            canvas.drawRoundRect(-sh * 0.36f, sh * 0.28f, sh * 0.36f, sh * 0.43f,
                    sh * 0.06f, sh * 0.06f, fillPaint);
            useFill(alphaColor(artCream, 110));
            canvas.drawRoundRect(-sh * 0.33f, -sh * 0.40f, sh * 0.33f, -sh * 0.27f,
                    sh * 0.06f, sh * 0.06f, fillPaint);

            // 驾驶室前窗
            useFill(artCream);
            canvas.drawRoundRect(sh * 0.10f, -sh * 0.24f, sh * 0.33f, sh * 0.24f,
                    sh * 0.10f, sh * 0.10f, fillPaint);
            useStroke(alphaColor(artInk, 110), 0.22f);
            canvas.drawRoundRect(sh * 0.10f, -sh * 0.24f, sh * 0.33f, sh * 0.24f,
                    sh * 0.10f, sh * 0.10f, strokePaint);
            // 车顶检修盖
            useFill(alphaColor(artOrangeDark, 110));
            canvas.drawRoundRect(-sh * 0.30f, -sh * 0.16f, -sh * 0.04f, sh * 0.16f,
                    sh * 0.08f, sh * 0.08f, fillPaint);
            // 前保险杠与车灯
            useFill(artOrangeDark);
            canvas.drawRoundRect(sh * 0.38f, -sh * 0.30f, sh * 0.50f, sh * 0.30f,
                    sh * 0.06f, sh * 0.06f, fillPaint);
            useFill(artYellow);
            canvas.drawCircle(sh * 0.37f, -sh * 0.25f, sh * 0.065f, fillPaint);
            canvas.drawCircle(sh * 0.37f, sh * 0.25f, sh * 0.065f, fillPaint);
            useStroke(alphaColor(artInk, 100), 0.26f);
            canvas.drawRoundRect(-sh * 0.5f, -sh * 0.5f, sh * 0.5f, sh * 0.5f,
                    sh * 0.29f, sh * 0.29f, strokePaint);
            canvas.restore();
        }
    }
}
