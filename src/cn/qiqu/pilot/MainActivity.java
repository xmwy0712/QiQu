package cn.qiqu.pilot;

import android.animation.ObjectAnimator;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.res.AssetManager;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.graphics.drawable.ClipDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.LayerDrawable;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewTreeObserver;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.view.animation.DecelerateInterpolator;
import android.webkit.ClientCertRequest;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.HttpAuthHandler;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebViewDatabase;
import android.widget.Button;
import android.widget.CompoundButton;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;

/**
 * 齐取安卓可行性验证原型（主界面）。
 *
 * 拼多多独立桌面窗口由非导出子类 Activity 在独立 :pddDesktop 进程复用本界面与验证当前页逻辑；
 * 系统 WebView + 纯代码构建界面，无外部依赖、无资源文件。
 * 主进程只导航淘宝、京东官方 HTTPS 页面且不直连拼多多，桌面进程只允许拼多多平台；
 * 不启用文件访问、不启用调试、不添加 JavaScript Bridge、不唤起第三方原生应用、不记录或导出页面内容。
 */
public class MainActivity extends Activity {

    /* ------------------------------ 固定策略 ------------------------------ */

    private static final String[] PLATFORMS = {"taobao", "jd", "pdd"};
    private static final String[] PLATFORM_LABELS = {"淘宝", "京东", "拼多多"};
    private static final String[] moduleAssets = {"taobao.module.json", "jd.module.json", "pdd.module.json"};
    private static final String[] START_URLS = {
        "https://buyertrade.taobao.com/trade/itemlist/list_bought_items.htm",
        "https://order.jd.com/center/list.action",
        "https://mobile.yangkeduo.com/orders.html"
    };

    protected static final int PDD_PLATFORM_INDEX = 2;
    private static final String PDD_PLATFORM = "pdd";
    private static final String PDD_SKIPPED_LABEL = "已跳过 · 仅手动";
    private static final String PDD_CONFIRM_MESSAGE = "将使用独立的电脑网页版登录，不沿用旧移动会话。若网页提供扫码，请优先扫码。拼多多仍可能让手机退出登录。关闭窗口后保留桌面登录，可在该窗口单独清除。";
    private static final int VIEW_MODE_DEFAULT = 0;
    private static final int VIEW_MODE_PDD_DESKTOP = 1;

    /* 首页三操作窗口视觉规格：手机边距16dp/间隙10dp/左卡46% 1:1；平板 sw600 限宽680dp/边距24dp/左卡176dp。 */
    private static final float HOME_ACTION_LEFT_RATIO = 0.46f;
    private static final int HOME_ACTION_GAP_DP = 10;
    private static final int HOME_PHONE_EDGE_DP = 16;
    private static final int HOME_TABLET_EDGE_DP = 24;
    private static final int HOME_TABLET_SW_DP = 600;
    private static final int HOME_CONTENT_MAX_WIDTH_DP = 680;
    private static final int HOME_TABLET_LEFT_DP = 176;
    private static final int HOME_TILE_CORNER_DP = 24;
    private static final int HOME_TILE_STROKE_DP = 1;
    private static final int HOME_LEFT_ICON_DP = 36;
    private static final int HOME_LEFT_TEXT_SP = 16;
    private static final int HOME_LEFT_BOTTOM_DP = 20;
    private static final int HOME_RIGHT_ICON_DP = 32;
    private static final int HOME_RIGHT_TEXT_SP = 14;
    private static final int HOME_RIGHT_BOTTOM_DP = 18;
    private static final int HOME_ICON_SYNC = 0;
    private static final int HOME_ICON_MODULES = 1;
    private static final int HOME_ICON_SETTINGS = 2;
    private static final int HOME_ICON_HOME = 3;
    private static final int HOME_ICON_PROFILE = 4;
    private static final int HOME_ICON_GAMEPAD = 5;
    private static final int SPREAD_PAGE_HOME = 0;
    private static final int SPREAD_PAGE_MODULES = 1;
    private static final int SPREAD_PAGE_PROFILE = 2;
    private static final int SPREAD_PAGE_COUNT = 3;
    private static final int SPREAD_CONTENT_MAX_WIDTH_DP = 680;
    private static final int SPREAD_SYNC_FAB_DP = 64;

    private static final int LIST_TIMEOUT_MS = 40000;
    private static final int DETAIL_TIMEOUT_MS = 30000;
    private static final int MANUAL_TIMEOUT_MS = 32000;
    private static final int MAX_FLOW_NAV = 7;
    private static final int MAX_FOLLOW = 2;
    private static final long POLL_INTERVAL_MS = 180L;
    private static final int MAX_RESULT_BLOCKS = 18;
    private static final int REQ_PDD_SYNC = 4101;
    private static final int REQ_EXTRA_SYNC = 4302;
    private static final int REQ_HOME_SLOT_LOGIN = 4311;
    private static final int REQ_HOME_SLOT_SYNC = 4312;
    private static final int REQ_HOME_SLOT_WIPE = 4313;
    private static final String STATE_RUN_SEQ = "qiqu.runSeq";
    private static final String STATE_ROW_TEXTS = "qiqu.rowTexts";
    private static final String STATE_ROW_COLORS = "qiqu.rowColors";
    private static final String STATE_ROW_FROM_SCAN = "qiqu.rowFromScan";
    private static final String STATE_RESULT_BLOCKS = "qiqu.resultBlocks";
    private static final String STATE_AWAITING_PDD = "qiqu.awaitingPdd";
    private static final String STATE_AWAITING_PDD_TOKEN = "qiqu.awaitingPddToken";
    private static final String STATE_STATUS_TEXT = "qiqu.statusText";
    private static final String STATE_SYNC_PROGRESS = "qiqu.syncProgress";
    private static final String STATE_SYNC_PLAN_TOTAL = "qiqu.syncPlanTotal";
    private static final String STATE_SYNC_PLAN_DONE = "qiqu.syncPlanDone";
    private static final String STATE_DEV_MODE = "qiqu.devMode";
    private static final String STATE_SPREAD_PAGE = "qiqu.spreadPage";
    private static final String PREFS_PARCEL_SECTIONS = "qiqu_parcel_sections";
    private static final String KEY_PICKUP_BY_LOCATION = "pickup_by_location";

    private static final int FLOW_NONE = 0;
    private static final int FLOW_SCAN_LIST = 1;
    private static final int FLOW_SCAN_DETAIL = 2;
    private static final int FLOW_MANUAL_DETAIL = 3;
    private static final int FLOW_SCAN_PDD_SPA = 4;

    private static final int JOB_NONE = 0;
    private static final int JOB_LIST = 1;
    private static final int JOB_DETAIL = 2;
    private static final int JOB_SPA_DETAIL = 3;

    // 顶层页面/主框架导航严格限定四个官方根域；官方页面自身加载的 HTTPS
    // 样式/脚本等子资源（官方 CDN）允许由系统 WebView 请求，否则真实页面无法渲染和登录。
    // 非 HTTPS 子资源、非官方 iframe 与外部顶层跳转仍全部拦截。
    private static final boolean ALLOW_OFFICIAL_PAGE_HTTPS_ASSETS = true;

    // 本地界面配色。
    private static final int COLOR_BG = Color.rgb(244, 248, 248);
    private static final int COLOR_CARD = Color.rgb(255, 255, 255);
    private static final int COLOR_TEXT = Color.rgb(17, 45, 51);
    protected static final int COLOR_SECONDARY = Color.rgb(78, 101, 108);
    private static final int COLOR_BORDER = Color.rgb(214, 228, 228);
    protected static final int COLOR_PRIMARY = Color.rgb(0, 108, 102);
    private static final int COLOR_PRIMARY_SOFT = Color.rgb(219, 244, 237);
    private static final int COLOR_TRACK = Color.rgb(222, 236, 236);
    private static final int COLOR_SURFACE_SUBTLE = Color.rgb(248, 251, 251);
    protected static final int COLOR_SUCCESS = Color.rgb(0, 112, 73);
    private static final int COLOR_WARN = Color.rgb(180, 83, 9);
    private static final int COLOR_WARN_SOFT = Color.rgb(255, 247, 237);
    private static final int COLOR_DANGER = Color.rgb(166, 55, 43);
    private static final int COLOR_DANGER_SOFT = Color.rgb(254, 242, 242);

    protected static final int UI_MODE_DASHBOARD = 0;
    protected static final int UI_MODE_SYNCING = 1;
    protected static final int UI_MODE_WEB = 2;

    /* ------------------------------ 界面与运行状态 ------------------------------ */

    private Handler handler;
    private LinearLayout root;
    private FrameLayout stageFrame;
    private LinearLayout webModeLayer;
    private LinearLayout webToolbarView;
    private Button webBackToDashboardButton;
    private TextView webTitleView;
    private Button webClearDesktopButton;
    private ProgressBar webLoadProgressBar;
    private LinearLayout dashboardLayer;
    private TextView modeBadgeView;
    protected Button settingsButton;
    protected boolean developerModeEnabled = false;
    // 首页主题/外观模式仅由主应用首页窗口在 onCreate 中读取；副账号/桌面窗口不创建首页，
    // 使用默认松苔露并按系统 uiMode 匹配工具栏与进度框明暗。
    private int homeThemeId = HomeTheme.THEME_DEFAULT;
    private int homeThemeMode = HomeTheme.MODE_DEFAULT;
    private int layoutMode = HomeLayout.LAYOUT_COMPACT;
    private boolean pickupByLocation = false;
    private HomeTheme.Theme homeTheme = HomeTheme.getTheme(HomeTheme.THEME_DEFAULT);
    private HomeTheme.Colors homeColors = HomeTheme.colorsFor(HomeTheme.THEME_DEFAULT, false);
    private SyncGlassDrawable homeSyncDrawable;
    private boolean homeSyncMotionRunning = false;
    private boolean homeWindowFocused = false;
    private FrameLayout spreadContentFrame;
    private FrameLayout spreadHomePage;
    private FrameLayout spreadModulePage;
    private FrameLayout spreadProfilePage;
    private LinearLayout spreadHomeContent;
    private LinearLayout spreadProfileContent;
    private LinearLayout spreadProfileAccountsContainer;
    private ScrollView spreadHomeScroll;
    private ScrollView spreadProfileScroll;
    private FrameLayout spreadModuleHost;
    private LinearLayout spreadNavBar;
    private LinearLayout spreadNavRow;
    private View[] spreadNavItems;
    private LineIconView[] spreadNavIcons;
    private TextView[] spreadNavLabels;
    private FrameLayout spreadSyncFab;
    private FrameLayout spreadSettingsFab;
    private SyncGlassDrawable profileSettingsGlassDrawable;
    private boolean profileSettingsMotionRunning = false;
    private int currentSpreadPage = SPREAD_PAGE_HOME;
    private FrameLayout syncOverlayLayer;
    private LinearLayout syncProgressCard;
    private ProgressBar syncProgressBar;
    private TextView syncStageLabel;
    private TextView syncPercentView;
    private TextView[] summaryDotViews;
    private TextView statusView;
    private TextView pddDesktopHintView;
    private TextView[] platformStateViews;
    protected Button homeModuleManagerButton;
    protected View homeModulesSectionView;
    protected LinearLayout homeCustomModulesContainer;
    private ScrollView dashboardScroll;
    private TextView resultsCountView;
    private LinearLayout resultsListContainer;
    private ScrollView resultsScroll;
    protected View summaryPanelView;
    private View resultsPanelView;
    private final HashMap<String, String> homeSlotStatuses = new HashMap<String, String>();
    private final LinkedHashMap<String, HomeResultStore.Entry> homeResultEntries =
        new LinkedHashMap<String, HomeResultStore.Entry>();
    private boolean homeResultStoreReady = false;
    private SlotLauncher.SlotTarget pendingHomeSlotTarget = null;
    private boolean pendingHomeSlotSync = false;
    private int singleMainSyncIndex = -1;
    private FrameLayout webContainer;
    protected Button[] platformButtons;
    protected Button checkButton;
    protected Button stopButton;
    protected Button verifyButton;
    protected Button clearButton;
    private LineIconView syncActionIcon;
    private LineIconView modulesActionIcon;
    private LineIconView settingsActionIcon;
    private boolean homeRightTilesCompact = false;

    private int uiMode = UI_MODE_DASHBOARD;
    private int syncProgressPermille = 0;
    private int syncPlanTotal = 1;
    private int syncPlanDone = 0;
    private ObjectAnimator syncProgressAnimator = null;
    private Runnable finishRevealRunnable = null;
    private boolean welcomeGuideEligibleLaunch = false;
    private boolean welcomeGuideMaybeShowDone = false;
    private View.OnLayoutChangeListener welcomeGuideLayoutListener = null;
    private SyncArcade syncArcade = null;
    private boolean syncArcadeSyncActive = false;
    private boolean holdingSyncUiForArcade = false;
    private TextView syncHeadingView = null;

    private final String[] platformRowTexts = {"未检查", "未检查", "未检查"};
    private final int[] platformRowColors = {COLOR_SECONDARY, COLOR_SECONDARY, COLOR_SECONDARY};
    private final boolean[] platformRowFromScan = {false, false, false};
    private final ArrayDeque<String> resultBlocks = new ArrayDeque<String>();

    private WebView webView;
    private int webViewMode = VIEW_MODE_DEFAULT;
    // 仅在成功创建过 WebView 的本进程内为 true，避免隔离失败路径在销毁时初始化 CookieManager。
    private boolean webViewCreated = false;
    private String combinedScript;
    private boolean assetsReady;
    private String assetFailure = "";

    /* ------------------------------ 防串单代数 ------------------------------ */

    private long pageSeq = 0;
    private long injectedPageSeq = -1;
    private boolean pageLoading = false;
    private volatile String currentTopUrl = "";

    private long runSeq = 0;
    private int activeJobKind = JOB_NONE;
    private long activeJobSerial = 0;
    private String activeJobId = null;
    private long activeJobToken = -1;
    private long activeJobPageSeq = -1;
    private long activeJobDeadline = 0;
    private Runnable pendingPoll = null;
    private long jobCounter = 0;

    private int flow = FLOW_NONE;
    private long flowToken = -1;
    private String flowPlatform = "";
    private long flowDeadline = 0;
    private boolean waitingForPageLoad = false;
    private int flowNavCount = 0;
    private long flowMinPageSeq = 0;
    private int flowFollowCount = 0;
    private int watchdogGen = 0;
    private Runnable watchdogRunnable = null;

    private ScanSession scan = null;
    private boolean destroying = false;
    private boolean awaitingPddSyncResult = false;
    private long awaitingPddSyncToken = -1L;

    /* 三站正常一键完成后的启用额外槽位顺序同步状态。 */
    private ArrayList<SlotLauncher.SlotTarget> extraSlotQueue = null;
    private boolean extraSequenceRunning = false;
    private boolean awaitingExtraSlotResult = false;
    private long awaitingExtraSlotToken = -1L;
    private SlotLauncher.SlotTarget awaitingExtraSlotTarget = null;
    private int extraSlotDone = 0;
    private int extraSlotTotal = 0;

    private OnBackInvokedCallbackCompat backCompat;
    private ModuleManager moduleManager;
    private boolean activityResumed = false;
    private boolean restoreModuleManagerOnResume = false;

    private static class SpaTarget {
        final String token;
        final String label;
        final String entryMode;
        final String cardKey;
        final int sourceIndex;

        SpaTarget(String token, String label, String entryMode, String cardKey, int sourceIndex) {
            this.token = token;
            this.label = label;
            this.entryMode = entryMode;
            this.cardKey = cardKey;
            this.sourceIndex = sourceIndex;
        }
    }

    private static class ScanSession {
        final long token;
        int index = 0;
        String currentBaseSummary = "";
        String currentOrderStatusLabel = "";
        boolean currentDetailStarted = false;
        final ArrayDeque<String> pendingUrls = new ArrayDeque<>();
        final ArrayDeque<SpaTarget> pendingSpaTargets = new ArrayDeque<>();
        final HashSet<String> visitedPddCardKeys = new HashSet<>();
        final HashSet<Integer> visitedPddIndices = new HashSet<>();
        boolean pddRescanning = false;
        boolean pddNeedsListReload = false;
        int pddRescanCount = 0;
        int attempted, readable, selected, withCode, withPoint;
        final ArrayList<String> pendingSummaries = new ArrayList<String>();

        ScanSession(long token) {
            this.token = token;
        }
    }

    /** 避免在类加载阶段直接引用 API 33 窗口回调类型。 */
    private static class OnBackInvokedCallbackCompat {
        Object callback;
    }

    /* ------------------------------ 生命周期 ------------------------------ */

    /** 非桌面窗口返回 null；桌面子类在隔离失败时返回提示，阻止创建 WebView/CookieManager。 */
    protected String startupBlockedMessage() {
        return null;
    }

    /** 主界面为 false；拼多多独立桌面窗口子类为 true。 */
    protected boolean isDesktopWindow() {
        return false;
    }

    /** 仅桌面子类在由主进程一键同步拉起时返回 true。 */
    protected boolean isDesktopAutoSyncLaunch() {
        return false;
    }

    /** 仅主应用窗口拥有首页；内置副账号与 PDD 桌面窗口只有网页层和同步遮罩。 */
    protected boolean hasHomeDashboard() {
        return !isDesktopWindow() && singleSitePlatformIndex() < 0;
    }

    protected void onDesktopStartupBlocked(String message) {
        showStartupBlockedDialog(message);
    }

    protected void onDesktopSyncFinished(boolean stopped) {
    }

    /** 内置副账号子类返回固定单站索引（0/1/2）；主界面与桌面窗口默认 -1。 */
    protected int singleSitePlatformIndex() {
        return -1;
    }

    /** 仅内置副账号子类由 Intent 的 sync=true 拉起自动同步时返回 true。 */
    protected boolean isSingleSiteAutoSyncLaunch() {
        return false;
    }

    /** 内置副账号单站自动同步完成/停止 hook；主界面与桌面窗口默认空实现。 */
    protected void onSingleSiteSyncFinished(boolean stopped) {
    }

    protected String singleSiteDisplayName() {
        int idx = singleSitePlatformIndex();
        return (idx >= 0 && idx < PLATFORM_LABELS.length) ? PLATFORM_LABELS[idx] : "模块";
    }

    protected String getPlatformRowText(int idx) {
        return (idx >= 0 && idx < platformRowTexts.length) ? platformRowTexts[idx] : "";
    }

    protected int getPlatformRowColor(int idx) {
        return (idx >= 0 && idx < platformRowColors.length) ? platformRowColors[idx] : COLOR_SECONDARY;
    }

    protected ArrayList<String> copyResultBlocks() {
        return new ArrayList<String>(resultBlocks);
    }

    /** 子类可在界面构建完成后按窗口模式隐藏或调整控件。 */
    protected void customizeModeUi() {
    }

    protected String clearButtonLabel() {
        return "清除登录";
    }

    protected String clearDialogTitle() {
        return "清除主界面登录状态？";
    }

    protected String clearDialogMessage() {
        return "仅清除本主界面（淘宝、京东）的移动网页登录、缓存与表单数据。\n"
            + "拼多多桌面窗口使用独立登录存储，不会被读取、复制或清除；如需清除桌面登录，请在桌面窗口内单独操作。";
    }

    protected String clearDialogPositive() {
        return "清除主登录";
    }

    protected String clearDoneStatus() {
        return "已清除主界面登录状态、网页缓存、表单数据与本地物流详情；拼多多桌面登录独立保留。";
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        String startupBlocked = startupBlockedMessage();
        if (startupBlocked != null) {
            onDesktopStartupBlocked(startupBlocked);
            return;
        }
        if (hasHomeDashboard()) {
            if (!PrivacyGate.isAccepted(this)) {
                privacyGateActive = true;
                homeThemeId = HomeTheme.loadThemeId(this);
                homeThemeMode = HomeTheme.loadThemeMode(this);
                homeTheme = HomeTheme.getTheme(homeThemeId);
                homeColors = HomeTheme.colors(this, homeThemeId, homeThemeMode);
                PrivacyGate.show(this, homeColors);
                registerBackCallback();
                return;
            }
            if (PrivacyGate.consumeJustAcceptedRecreate(this)) {
                savedInstanceState = null;
            }
        }
        // 仅主应用首页窗口读取主题/模式与独立布局偏好；内置副账号与拼多多桌面窗口不加载偏好。
        if (hasHomeDashboard()) {
            homeThemeId = HomeTheme.loadThemeId(this);
            homeThemeMode = HomeTheme.loadThemeMode(this);
            layoutMode = HomeLayout.loadLayoutMode(this);
            pickupByLocation = loadPickupByLocation();
        } else {
            homeThemeId = HomeTheme.THEME_DEFAULT;
            homeThemeMode = HomeTheme.MODE_SYSTEM;
            layoutMode = HomeLayout.LAYOUT_COMPACT;
            pickupByLocation = false;
        }
        homeTheme = HomeTheme.getTheme(homeThemeId);
        homeColors = HomeTheme.colors(this, homeThemeId, homeThemeMode);
        handler = new Handler(Looper.getMainLooper());
        WebView.setWebContentsDebuggingEnabled(false);
        configureWindow();
        loadScriptAssets();
        if (!isDesktopWindow() && savedInstanceState != null) {
            developerModeEnabled = savedInstanceState.getBoolean(STATE_DEV_MODE, false);
        }
        buildUi();
        applyDeveloperModeUi();
        updatePddDesktopUi();
        resetPlatformRows();
        renderResults();
        createWebView();
        registerBackCallback();
        if (isDesktopWindow()) {
            setSelectedPlatformButton(PDD_PLATFORM_INDEX);
            if (isDesktopAutoSyncLaunch()) {
                startDesktopAutoSync();
            } else {
                updateWebTitle("拼多多桌面");
                loadPddDesktopOrders();
            }
        } else if (!isDesktopWindow() && singleSitePlatformIndex() >= 0) {
            int slotIdx = singleSitePlatformIndex();
            setSelectedPlatformButton(slotIdx);
            if (isSingleSiteAutoSyncLaunch()) {
                startSingleSiteAutoSync();
            } else {
                openPlatform(slotIdx);
            }
        } else {
            boolean restored = restoreSyncInstanceState(savedInstanceState);
            if (!restored) {
                setUiMode(UI_MODE_DASHBOARD);
            }
            if (savedInstanceState != null && isModuleEditingAllowed()
                && ModuleManager.shouldRestoreFromState(savedInstanceState)) {
                moduleManager = new ModuleManager(this);
                moduleManager.restoreInstanceState(savedInstanceState);
                restoreModuleManagerOnResume = true;
            }
            refreshHomeModulesUi();
            initializeHomeResults(restored);
            if (isSpreadLayoutActive() && savedInstanceState != null) {
                int restoredPage = clampInt(savedInstanceState.getInt(STATE_SPREAD_PAGE, SPREAD_PAGE_HOME),
                    SPREAD_PAGE_HOME, SPREAD_PAGE_COUNT - 1);
                if (restoredPage != SPREAD_PAGE_HOME) {
                    selectSpreadPage(restoredPage);
                }
            }
        }
        if (isOrdinaryMainHomeLaunch(savedInstanceState)) {
            welcomeGuideEligibleLaunch = true;
            armWelcomeGuideMaybeShow();
        }
    }

    private boolean privacyGateActive;

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (privacyGateActive || !hasHomeDashboard() || outState == null) return;
        outState.putLong(STATE_RUN_SEQ, runSeq);
        outState.putStringArray(STATE_ROW_TEXTS, platformRowTexts.clone());
        outState.putIntArray(STATE_ROW_COLORS, platformRowColors.clone());
        outState.putBooleanArray(STATE_ROW_FROM_SCAN, platformRowFromScan.clone());
        outState.putStringArrayList(STATE_RESULT_BLOCKS, new ArrayList<String>(resultBlocks));
        outState.putBoolean(STATE_AWAITING_PDD, awaitingPddSyncResult);
        outState.putLong(STATE_AWAITING_PDD_TOKEN, awaitingPddSyncToken);
        outState.putString(STATE_STATUS_TEXT, statusView != null ? statusView.getText().toString() : "");
        outState.putInt(STATE_SYNC_PROGRESS, syncProgressPermille);
        outState.putInt(STATE_SYNC_PLAN_TOTAL, syncPlanTotal);
        outState.putInt(STATE_SYNC_PLAN_DONE, syncPlanDone);
        outState.putBoolean(STATE_DEV_MODE, developerModeEnabled);
        outState.putInt(STATE_SPREAD_PAGE, currentSpreadPage);
        if (singleSitePlatformIndex() < 0 && moduleManager != null && moduleManager.shouldRestoreAfterRecreate()) {
            moduleManager.saveInstanceState(outState);
        }
    }

    private boolean restoreSyncInstanceState(Bundle savedInstanceState) {
        if (!hasHomeDashboard() || savedInstanceState == null) return false;
        long savedSeq = savedInstanceState.getLong(STATE_RUN_SEQ, -1L);
        if (savedSeq < 0L) return false;
        if (savedSeq > runSeq) runSeq = savedSeq;
        String[] texts = savedInstanceState.getStringArray(STATE_ROW_TEXTS);
        int[] colors = savedInstanceState.getIntArray(STATE_ROW_COLORS);
        boolean[] fromScan = savedInstanceState.getBooleanArray(STATE_ROW_FROM_SCAN);
        for (int i = 0; i < 3; i++) {
            String safeText = (texts != null && i < texts.length) ? sanitizeUiField(texts[i], 80) : "待同步";
            if (safeText.isEmpty()) safeText = "待同步";
            int safeColor = (colors != null && i < colors.length) ? sanitizeRowColor(colors[i]) : COLOR_SECONDARY;
            updatePlatformRow(i, safeText, safeColor);
            platformRowFromScan[i] = (fromScan != null && i < fromScan.length) && fromScan[i];
        }
        resultBlocks.clear();
        ArrayList<String> savedBlocks = savedInstanceState.getStringArrayList(STATE_RESULT_BLOCKS);
        if (savedBlocks != null) {
            for (int i = 0; i < savedBlocks.size() && resultBlocks.size() < MAX_RESULT_BLOCKS; i++) {
                String clean = sanitizeUiBlock(savedBlocks.get(i), 1000);
                if (!clean.isEmpty()) {
                    resultBlocks.addLast(clean);
                }
            }
        }
        renderResults();
        awaitingPddSyncResult = savedInstanceState.getBoolean(STATE_AWAITING_PDD, false);
        awaitingPddSyncToken = savedInstanceState.getLong(STATE_AWAITING_PDD_TOKEN, -1L);
        syncPlanTotal = Math.max(1, savedInstanceState.getInt(STATE_SYNC_PLAN_TOTAL, 1));
        syncPlanDone = clampInt(savedInstanceState.getInt(STATE_SYNC_PLAN_DONE, 0), 0, syncPlanTotal);
        if (awaitingPddSyncResult && awaitingPddSyncToken == runSeq) {
            ScanSession restored = new ScanSession(awaitingPddSyncToken);
            restored.index = PDD_PLATFORM_INDEX;
            scan = restored;
            automationRunning = true;
            resetSyncProgress(Math.max(syncBaseForPlatform(PDD_PLATFORM_INDEX), savedInstanceState.getInt(STATE_SYNC_PROGRESS, 667)),
                formatSyncStagePrefix(PLATFORM_LABELS[PDD_PLATFORM_INDEX]));
            setUiMode(UI_MODE_SYNCING);
            updateStatus("正在同步 " + PLATFORM_LABELS[PDD_PLATFORM_INDEX] + "…");
            releaseIdleWebViewBeforePddSync();
            return true;
        }
        awaitingPddSyncResult = false;
        awaitingPddSyncToken = -1L;
        String safeStatus = sanitizeUiField(savedInstanceState.getString(STATE_STATUS_TEXT, ""), 120);
        if (!safeStatus.isEmpty()) {
            updateStatus(safeStatus);
        }
        setUiMode(UI_MODE_DASHBOARD);
        return true;
    }

    private void releaseIdleWebViewBeforePddSync() {
        if (isDesktopWindow() || webView == null) return;
        WebView old = webView;
        webView = null;
        pageSeq++;
        injectedPageSeq = -1;
        currentTopUrl = "";
        pageLoading = false;
        waitingForPageLoad = false;
        try {
            if (webViewCreated) {
                CookieManager.getInstance().flush();
            }
        } catch (Throwable ignored) { /* ignore */ }
        try {
            old.stopLoading();
            old.onPause();
            old.clearHistory();
            if (webContainer != null) {
                webContainer.removeView(old);
            }
            old.destroy();
        } catch (Throwable ignored) { /* ignore */ }
    }

    private boolean ensureMainWebViewReady() {
        if (webView != null) return true;
        if (destroying || webContainer == null) return false;
        createWebView();
        return webView != null;
    }

    private void showStartupBlockedDialog(String message) {
        // 启动被阻止时通常发生在副进程；按系统明暗解析展示色，不读取首页偏好、不创建首页。
        homeThemeId = HomeTheme.THEME_DEFAULT;
        homeThemeMode = HomeTheme.MODE_SYSTEM;
        homeTheme = HomeTheme.getTheme(homeThemeId);
        homeColors = HomeTheme.colors(this, homeThemeId, homeThemeMode);
        try {
            AlertDialog.Builder builder = new AlertDialog.Builder(this,
                homeColors.night ? android.R.style.Theme_Material_Dialog_Alert
                    : android.R.style.Theme_Material_Light_Dialog_Alert)
                .setTitle("无法打开拼多多桌面窗口")
                .setMessage(message)
                .setCancelable(false)
                .setPositiveButton("返回", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        finish();
                    }
                });
            showThemedAlert(builder, false);
        } catch (Throwable ignored) {
            try {
                Toast.makeText(this, message, Toast.LENGTH_LONG).show();
            } catch (Throwable ignoredAgain) { /* ignore */ }
            finish();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        activityResumed = true;
        if (privacyGateActive) return;
        resumeSyncArcade();
        if (hasHomeDashboard()) {
            refreshHomeModulesUi();
            if (isSpreadLayoutActive()) {
                if (currentSpreadPage == SPREAD_PAGE_MODULES && moduleManager != null) {
                    moduleManager.ensureShowing();
                } else if (currentSpreadPage == SPREAD_PAGE_PROFILE) {
                    renderSpreadProfileAccounts();
                }
            }
        }
        homeWindowFocused = hasWindowFocus() && hasHomeDashboard() && !destroying;
        updateHomeSyncMotion();
    }

    @Override
    protected void onPostResume() {
        super.onPostResume();
        activityResumed = true;
        if (privacyGateActive) return;
        if (restoreModuleManagerOnResume && !isDesktopWindow() && singleSitePlatformIndex() < 0) {
            restoreModuleManagerOnResume = false;
            if (moduleManager != null && isModuleEditingAllowed()) {
                if (isSpreadLayoutActive()) {
                    boolean needsModulePage = moduleManager.hasPendingRequest()
                        || moduleManager.hasPendingResumeAction();
                    if (needsModulePage && currentSpreadPage != SPREAD_PAGE_MODULES) {
                        selectSpreadPage(SPREAD_PAGE_MODULES);
                    }
                    if (currentSpreadPage == SPREAD_PAGE_MODULES) {
                        moduleManager.ensureShowing();
                    }
                    moduleManager.flushPendingResumeAction();
                } else {
                    moduleManager.ensureShowing();
                    moduleManager.flushPendingResumeAction();
                }
            } else if (moduleManager != null) {
                moduleManager.clearPendingResumeAction();
            }
        }
        homeWindowFocused = hasWindowFocus() && hasHomeDashboard() && !destroying;
        updateHomeSyncMotion();
        if (welcomeGuideEligibleLaunch && !welcomeGuideMaybeShowDone) {
            armWelcomeGuideMaybeShow();
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (privacyGateActive) return;
        homeWindowFocused = hasFocus && hasHomeDashboard() && !destroying;
        updateHomeSyncMotion();
        if (hasFocus && welcomeGuideEligibleLaunch && !welcomeGuideMaybeShowDone) {
            armWelcomeGuideMaybeShow();
        }
    }

    @Override
    protected void onPause() {
        activityResumed = false;
        homeWindowFocused = false;
        if (privacyGateActive) {
            super.onPause();
            return;
        }
        updateHomeSyncMotion();
        if (!awaitingPddSyncResult && !awaitingExtraSlotResult) {
            pauseSyncArcade();
        }
        super.onPause();
        // 让系统 WebView 持久化登录 Cookie；不读取、不打印任何 Cookie 值。
        if (webViewCreated) {
            try {
                CookieManager.getInstance().flush();
            } catch (Throwable ignored) { /* 忽略持久化异常 */ }
        }
    }

    @Override
    protected void onStop() {
        activityResumed = false;
        homeWindowFocused = false;
        if (privacyGateActive) {
            super.onStop();
            return;
        }
        updateHomeSyncMotion();
        pauseSyncArcade();
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        destroying = true;
        activityResumed = false;
        homeWindowFocused = false;
        PrivacyGate.onHostDestroy(this);
        if (privacyGateActive) {
            super.onDestroy();
            return;
        }
        restoreModuleManagerOnResume = false;
        welcomeGuideEligibleLaunch = false;
        removeWelcomeGuideLayoutListener();
        disposeSyncArcade();
        updateHomeSyncMotion();
        detachHomeSyncDrawable();
        if (moduleManager != null) {
            try { moduleManager.dismiss(); } catch (Throwable ignored) { /* ignore */ }
            moduleManager = null;
        }
        runSeq++;
        clearActiveJob();
        clearFlowOnly();
        scan = null;
        automationRunning = false;
        extraSlotQueue = null;
        extraSequenceRunning = false;
        awaitingExtraSlotResult = false;
        awaitingExtraSlotToken = -1L;
        awaitingExtraSlotTarget = null;
        extraSlotDone = 0;
        extraSlotTotal = 0;
        singleMainSyncIndex = -1;
        if (syncProgressAnimator != null) {
            try { syncProgressAnimator.cancel(); } catch (Throwable ignored) { /* ignore */ }
            syncProgressAnimator = null;
        }
        if (handler != null) {
            handler.removeCallbacksAndMessages(null);
        }
        pendingPoll = null;
        watchdogRunnable = null;
        finishRevealRunnable = null;
        if (webViewCreated) {
            try {
                CookieManager.getInstance().flush();
            } catch (Throwable ignored) { /* ignore */ }
        }
        if (webView != null) {
            try {
                webView.stopLoading();
                if (webContainer != null) {
                    webContainer.removeView(webView);
                }
                webView.destroy();
            } catch (Throwable ignored) { /* ignore */ }
            webView = null;
        }
        webViewCreated = false;
        super.onDestroy();
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        handleSystemBack();
    }

    private void registerBackCallback() {
        if (Build.VERSION.SDK_INT >= 33) {
            try {
                OnBackInvokedCallbackCompat holder = new OnBackInvokedCallbackCompat();
                android.window.OnBackInvokedCallback cb = new android.window.OnBackInvokedCallback() {
                    @Override
                    public void onBackInvoked() {
                        handleSystemBack();
                    }
                };
                holder.callback = cb;
                backCompat = holder;
                getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, cb);
            } catch (Throwable ignored) {
                backCompat = null;
            }
        }
    }

    private void handleSystemBack() {
        if (privacyGateActive) {
            PrivacyGate.exitWithoutConsent(this);
            return;
        }
        if (isDesktopWindow() && isDesktopAutoSyncLaunch()) {
            cancelAllForUserAction(true);
            onDesktopSyncFinished(true);
            return;
        }
        if (uiMode == UI_MODE_SYNCING) {
            stopByUser();
            return;
        }
        if (uiMode == UI_MODE_WEB) {
            if (webView != null && webView.canGoBack()) {
                webView.goBack();
                return;
            }
            // 淘宝/京东副账号手动窗口退出网页层时直接结束当前槽位，不回退到副进程自己的首页。
            if (!isDesktopWindow() && singleSitePlatformIndex() >= 0 && !isSingleSiteAutoSyncLaunch()) {
                finish();
                return;
            }
            if (isDesktopWindow() && resultBlocks.isEmpty()) {
                finish();
                return;
            }
            setUiMode(UI_MODE_DASHBOARD);
            return;
        }
        if (uiMode == UI_MODE_DASHBOARD && isSpreadLayoutActive()
            && currentSpreadPage != SPREAD_PAGE_HOME) {
            selectSpreadPage(SPREAD_PAGE_HOME);
            return;
        }
        finish();
    }

    /* ------------------------------ 动态毛玻璃生命周期 ------------------------------ */

    /**
     * 仅主界面可见且处于前台、且当前显示的是带动态毛玻璃的首页时运行；
     * 失焦、进入网页/同步层、切到其他页、进入后台或销毁时停止。
     */
    private boolean shouldRunHomeSyncMotion() {
        if (!hasHomeDashboard() || destroying || isFinishing() || isDestroyed()) return false;
        if (homeSyncDrawable == null) return false;
        if (!activityResumed || !homeWindowFocused) return false;
        if (uiMode != UI_MODE_DASHBOARD) return false;
        if (dashboardLayer == null || dashboardLayer.getVisibility() != View.VISIBLE) return false;
        if (isSpreadLayoutActive()) {
            return currentSpreadPage == SPREAD_PAGE_HOME
                && spreadHomePage != null
                && spreadHomePage.getVisibility() == View.VISIBLE
                && spreadSyncFab != null
                && spreadSyncFab.getVisibility() == View.VISIBLE;
        }
        return true;
    }

    /**
     * 绑定当前布局唯一的 SyncGlassDrawable；切换/重建时先停止旧实例，避免重复动画或泄漏。
     * 新实例构造后默认停止，仅在主界面恢复且获得窗口焦点后由 updateHomeSyncMotion 开启。
     */
    private void attachHomeSyncDrawable(SyncGlassDrawable drawable) {
        if (drawable == null) return;
        if (homeSyncDrawable == drawable) {
            updateHomeSyncMotion();
            return;
        }
        SyncGlassDrawable old = homeSyncDrawable;
        boolean oldRunning = homeSyncMotionRunning;
        homeSyncDrawable = drawable;
        homeSyncMotionRunning = false;
        if (old != null && oldRunning) {
            try {
                old.setMotionEnabled(false);
            } catch (RuntimeException ignored) { /* 旧实例停止失败不阻断新布局 */ }
        }
        updateHomeSyncMotion();
    }

    private boolean shouldRunProfileSettingsMotion() {
        if (!isSpreadLayoutActive() || !hasHomeDashboard() || destroying || isFinishing() || isDestroyed()) {
            return false;
        }
        if (profileSettingsGlassDrawable == null) return false;
        if (!activityResumed || !homeWindowFocused) return false;
        if (uiMode != UI_MODE_DASHBOARD) return false;
        if (dashboardLayer == null || dashboardLayer.getVisibility() != View.VISIBLE) return false;
        return currentSpreadPage == SPREAD_PAGE_PROFILE
            && spreadProfilePage != null
            && spreadProfilePage.getVisibility() == View.VISIBLE
            && spreadSettingsFab != null
            && spreadSettingsFab.getVisibility() == View.VISIBLE;
    }

    private void detachHomeSyncDrawable() {
        SyncGlassDrawable old = homeSyncDrawable;
        boolean wasRunning = homeSyncMotionRunning;
        homeSyncDrawable = null;
        homeSyncMotionRunning = false;
        if (old != null && wasRunning) {
            try {
                old.setMotionEnabled(false);
            } catch (RuntimeException ignored) { /* 销毁阶段忽略 */ }
        }
        SyncGlassDrawable oldProfile = profileSettingsGlassDrawable;
        boolean profileWasRunning = profileSettingsMotionRunning;
        profileSettingsGlassDrawable = null;
        profileSettingsMotionRunning = false;
        if (oldProfile != null && profileWasRunning) {
            try {
                oldProfile.setMotionEnabled(false);
            } catch (RuntimeException ignored) { /* 销毁阶段忽略 */ }
        }
    }

    /** 幂等启停：仅在状态变化时调用 setMotionEnabled，避免重复启动/停止。 */
    private void updateHomeSyncMotion() {
        SyncGlassDrawable drawable = homeSyncDrawable;
        if (drawable == null) {
            homeSyncMotionRunning = false;
        } else {
            boolean run = shouldRunHomeSyncMotion();
            if (run != homeSyncMotionRunning) {
                try {
                    drawable.setMotionEnabled(run);
                    homeSyncMotionRunning = run;
                } catch (RuntimeException ignored) {
                    homeSyncMotionRunning = false;
                }
            }
        }
        SyncGlassDrawable profileDrawable = profileSettingsGlassDrawable;
        if (profileDrawable == null) {
            profileSettingsMotionRunning = false;
        } else {
            boolean runProfile = shouldRunProfileSettingsMotion();
            if (runProfile != profileSettingsMotionRunning) {
                try {
                    profileDrawable.setMotionEnabled(runProfile);
                    profileSettingsMotionRunning = runProfile;
                } catch (RuntimeException ignored) {
                    profileSettingsMotionRunning = false;
                }
            }
        }
    }

    /* ------------------------------ 使用指南与小游戏接线 ------------------------------ */

    /**
     * 仅主应用通过普通桌面入口首次创建且无状态恢复时允许触发首次使用指南；
     * 副账号/桌面子类、自动同步/登录、状态恢复及深链接等非普通启动一律跳过。
     */
    private boolean isOrdinaryMainHomeLaunch(Bundle savedInstanceState) {
        if (savedInstanceState != null) return false;
        if (getClass() != MainActivity.class) return false;
        if (!hasHomeDashboard()) return false;
        if (isDesktopWindow() || singleSitePlatformIndex() >= 0) return false;
        if (isDesktopAutoSyncLaunch() || isSingleSiteAutoSyncLaunch()) return false;
        Intent intent = getIntent();
        if (intent == null) return false;
        if (!Intent.ACTION_MAIN.equals(intent.getAction())) return false;
        if (intent.getData() != null || intent.getClipData() != null) return false;
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return false;
        if (!intent.hasCategory(Intent.CATEGORY_LAUNCHER)
            && !intent.hasCategory(Intent.CATEGORY_LEANBACK_LAUNCHER)) {
            return false;
        }
        if (PddDesktopLauncher.isAutoSyncIntent(intent)
            || PddDesktopLauncher.isDevModeIntent(intent)
            || intent.hasExtra(PddDesktopLauncher.EXTRA_SYNC_TOKEN)
            || intent.hasExtra(SlotLauncher.EXTRA_SLOT)
            || intent.hasExtra(SlotLauncher.EXTRA_SYNC)
            || intent.hasExtra(SlotLauncher.EXTRA_WIPE)) {
            return false;
        }
        return true;
    }

    private void armWelcomeGuideMaybeShow() {
        if (!welcomeGuideEligibleLaunch || welcomeGuideMaybeShowDone) return;
        if (destroying || isFinishing() || isDestroyed()) return;
        if (dashboardLayer == null) return;
        if (welcomeGuideLayoutListener == null) {
            welcomeGuideLayoutListener = new View.OnLayoutChangeListener() {
                @Override
                public void onLayoutChange(View v, int left, int top, int right, int bottom,
                                           int oldLeft, int oldTop, int oldRight, int oldBottom) {
                    final View anchor = dashboardLayer;
                    if (anchor == null) return;
                    anchor.post(new Runnable() {
                        @Override
                        public void run() {
                            tryShowWelcomeGuideMaybeShow();
                        }
                    });
                }
            };
            dashboardLayer.addOnLayoutChangeListener(welcomeGuideLayoutListener);
        }
        dashboardLayer.post(new Runnable() {
            @Override
            public void run() {
                tryShowWelcomeGuideMaybeShow();
            }
        });
    }

    private boolean isWelcomeGuideHomeReady() {
        if (!welcomeGuideEligibleLaunch || welcomeGuideMaybeShowDone) return false;
        if (!hasHomeDashboard() || isDesktopWindow() || singleSitePlatformIndex() >= 0) return false;
        if (isDesktopAutoSyncLaunch() || isSingleSiteAutoSyncLaunch()) return false;
        if (destroying || isFinishing() || isDestroyed()) return false;
        if (!activityResumed || uiMode != UI_MODE_DASHBOARD) return false;
        if (dashboardLayer == null || dashboardLayer.getVisibility() != View.VISIBLE
            || !dashboardLayer.isShown() || dashboardLayer.getWidth() <= 0
            || dashboardLayer.getHeight() <= 0) {
            return false;
        }
        if (syncOverlayLayer != null && syncOverlayLayer.getVisibility() == View.VISIBLE) return false;
        if (webToolbarView != null && webToolbarView.getVisibility() == View.VISIBLE) return false;
        if (automationActive() || awaitingPddSyncResult || extraSequenceRunning
            || awaitingExtraSlotResult) {
            return false;
        }
        if (moduleManager != null) return false;
        if (isSpreadLayoutActive()) {
            if (currentSpreadPage != SPREAD_PAGE_HOME) return false;
            if (spreadHomePage == null || spreadHomePage.getVisibility() != View.VISIBLE) return false;
        }
        return true;
    }

    private void tryShowWelcomeGuideMaybeShow() {
        if (!isWelcomeGuideHomeReady()) return;
        welcomeGuideMaybeShowDone = true;
        removeWelcomeGuideLayoutListener();
        WelcomeGuide.maybeShow(MainActivity.this, homeColors);
    }

    private void removeWelcomeGuideLayoutListener() {
        if (welcomeGuideLayoutListener != null && dashboardLayer != null) {
            try {
                dashboardLayer.removeOnLayoutChangeListener(welcomeGuideLayoutListener);
            } catch (Throwable ignored) { /* ignore */ }
        }
        welcomeGuideLayoutListener = null;
    }

    /** 同步真正开始加载时通知小游戏并自动直开非贪吃蛇随机游戏。 */
    private void startSyncArcadeSync() {
        if (!hasHomeDashboard()) return;
        holdingSyncUiForArcade = false;
        updateSyncHoldUi(false);
        if (syncArcadeSyncActive) return;
        syncArcadeSyncActive = true;
        SyncArcade arcade = syncArcade;
        if (arcade != null) {
            try {
                arcade.setFinished(false);
            } catch (Throwable ignored) { /* 小游戏异常不影响同步流程 */ }
        }
        if (activityResumed && !destroying && !isFinishing() && !isDestroyed()) {
            openSyncArcade(true, false);
        }
    }

    private boolean isSyncArcadeHeldByUser() {
        SyncArcade arcade = syncArcade;
        if (arcade == null) return false;
        try {
            return arcade.isSyncGameHeldByUser();
        } catch (Throwable ignored) {
            return false;
        }
    }

    private void updateSyncHoldUi(boolean holding) {
        if (syncHeadingView != null) {
            syncHeadingView.setText(holding ? "后台同步已完成" : "正在后台同步在途订单");
        }
        if (stopButton != null) {
            stopButton.setText(holding ? "查看结果" : "停止同步");
            if (homeColors != null) {
                if (holding) {
                    styleButton(stopButton, homeColors.primaryButtonBg, homeColors.primaryButtonText, homeColors.primaryButtonBg);
                } else {
                    styleButton(stopButton, homeColors.dangerSoft, homeColors.danger, homeColors.danger);
                }
            }
        }
    }

    private void exitSyncArcadeHoldToDashboard() {
        holdingSyncUiForArcade = false;
        updateSyncHoldUi(false);
        finishSyncArcadeSync(true);
        if (uiMode == UI_MODE_SYNCING) {
            setUiMode(UI_MODE_DASHBOARD);
        }
    }

    /** 同步结束/停止时标记结束并强制关闭同步模式小游戏，不影响手动「玩一局」。 */
    private void finishSyncArcadeSync() {
        finishSyncArcadeSync(true);
    }

    /** 同步结束/停止时标记结束；仅在强制结束或用户未开始游玩时自动关闭同步模式小游戏。 */
    private void finishSyncArcadeSync(boolean forceDismiss) {
        if (!hasHomeDashboard()) return;
        boolean wasActive = syncArcadeSyncActive;
        syncArcadeSyncActive = false;
        SyncArcade arcade = syncArcade;
        if (arcade != null && wasActive) {
            try {
                arcade.setFinished(true);
            } catch (Throwable ignored) { /* 小游戏异常不影响同步流程 */ }
        }
        if (!forceDismiss && uiMode == UI_MODE_SYNCING && isSyncArcadeHeldByUser()) {
            holdingSyncUiForArcade = true;
            updateSyncHoldUi(true);
            return;
        }
        holdingSyncUiForArcade = false;
        updateSyncHoldUi(false);
        if (arcade != null) {
            try {
                arcade.dismissIfSyncMode();
            } catch (Throwable ignored) { /* 小游戏异常不影响同步流程 */ }
        }
    }

    private int computeSyncOverlayAvailWidthPx() {
        if (syncOverlayLayer != null && syncOverlayLayer.getWidth() > 0) {
            return syncOverlayLayer.getWidth();
        }
        if (root != null && root.getWidth() > 0) {
            return Math.max(0, root.getWidth() - root.getPaddingLeft() - root.getPaddingRight());
        }
        return getResources().getDisplayMetrics().widthPixels;
    }

    private int computeSyncOverlayAvailHeightPx() {
        if (syncOverlayLayer != null && syncOverlayLayer.getHeight() > 0) {
            return syncOverlayLayer.getHeight();
        }
        if (root != null && root.getHeight() > 0) {
            return Math.max(0, root.getHeight() - root.getPaddingTop() - root.getPaddingBottom());
        }
        return Math.max(dp(360), getResources().getDisplayMetrics().heightPixels - dp(80));
    }

    private int syncProgressCardTopMarginPx() {
        int screenH = getResources().getDisplayMetrics().heightPixels;
        if (screenH >= dp(820)) return dp(72);
        if (screenH >= dp(660)) return dp(56);
        return dp(36);
    }

    private int computeSyncArcadeTopClearancePx() {
        LinearLayout card = syncProgressCard;
        int topMargin = syncProgressCardTopMarginPx();
        if (card != null) {
            try {
                if (card.getHeight() > 0) {
                    return card.getTop() + card.getHeight() + dp(16);
                }
                int maxCardWidth = Math.min(Math.max(dp(280), computeSyncOverlayAvailWidthPx() - dp(40)), dp(420));
                card.measure(
                    View.MeasureSpec.makeMeasureSpec(maxCardWidth, View.MeasureSpec.EXACTLY),
                    View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED));
                return topMargin + card.getMeasuredHeight() + dp(16);
            } catch (Throwable ignored) { /* 回退安全高度 */ }
        }
        return topMargin + dp(180);
    }

    private void openSyncArcade(boolean fromSyncOverlay, boolean allowSnake) {
        if (!hasHomeDashboard()) return;
        if (destroying || isFinishing() || isDestroyed()) return;
        SyncArcade arcade = syncArcade;
        if (arcade == null) {
            try {
                arcade = new SyncArcade(this, homeColors);
                arcade.setOnSyncDismissListener(new Runnable() {
                    @Override
                    public void run() {
                        if (holdingSyncUiForArcade && uiMode == UI_MODE_SYNCING
                            && !automationActive() && !destroying && !isFinishing() && !isDestroyed()) {
                            holdingSyncUiForArcade = false;
                            updateSyncHoldUi(false);
                            setUiMode(UI_MODE_DASHBOARD);
                        }
                    }
                });
                syncArcade = arcade;
            } catch (Throwable ignored) {
                return;
            }
        }
        if (arcade == null) return;
        try {
            arcade.setSyncBounds(
                fromSyncOverlay ? computeSyncOverlayAvailWidthPx() : 0,
                fromSyncOverlay ? computeSyncOverlayAvailHeightPx() : 0,
                fromSyncOverlay ? computeSyncArcadeTopClearancePx() : 0);
            arcade.setFinished(fromSyncOverlay && !syncArcadeSyncActive);
        } catch (Throwable ignored) { /* 小游戏异常不影响同步与页面流程 */ }
        try {
            if (!fromSyncOverlay) {
                arcade.open();
            } else if (allowSnake) {
                arcade.openFromSyncManual();
            } else {
                arcade.openForSync();
            }
        } catch (Throwable ignored) { /* 小游戏异常不影响同步与页面流程 */ }
    }

    private void resumeSyncArcade() {
        SyncArcade arcade = syncArcade;
        if (arcade != null) {
            try {
                arcade.resume();
            } catch (Throwable ignored) { /* ignore */ }
        }
    }

    private void pauseSyncArcade() {
        SyncArcade arcade = syncArcade;
        if (arcade != null) {
            try {
                arcade.pause();
            } catch (Throwable ignored) { /* ignore */ }
        }
    }

    private void disposeSyncArcade() {
        holdingSyncUiForArcade = false;
        syncArcadeSyncActive = false;
        SyncArcade arcade = syncArcade;
        syncArcade = null;
        if (arcade != null) {
            try {
                arcade.dispose();
            } catch (Throwable ignored) { /* ignore */ }
        }
    }

    /* ------------------------------ 窗口与系统栏 ------------------------------ */

    private boolean isTransparentAutoSyncSubWindow() {
        return (isDesktopWindow() && isDesktopAutoSyncLaunch())
            || (!isDesktopWindow() && singleSitePlatformIndex() >= 0 && isSingleSiteAutoSyncLaunch());
    }

    @SuppressWarnings("deprecation")
    private void configureWindow() {
        Window window = getWindow();
        if (isTransparentAutoSyncSubWindow()) {
            window.setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(Color.TRANSPARENT));
            window.addFlags(WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                | WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE);
            return;
        }
        if (isDesktopWindow() || singleSitePlatformIndex() >= 0) {
            window.setBackgroundDrawable(new android.graphics.drawable.ColorDrawable(homeColors.background));
            if (Build.VERSION.SDK_INT >= 30) {
                try {
                    setTranslucent(false);
                } catch (Throwable ignored) { /* ignore */ }
            }
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false);
            window.setStatusBarColor(Color.TRANSPARENT);
            window.setNavigationBarColor(Color.TRANSPARENT);
            window.setNavigationBarContrastEnforced(false);
        } else {
            window.setStatusBarColor(homeColors.statusBar);
            window.setNavigationBarColor(homeColors.navigationBar);
            applyLegacySystemBarIcons(window);
        }
    }

    @SuppressWarnings("deprecation")
    private void applyLegacySystemBarIcons(Window window) {
        if (window == null) return;
        View decor = window.getDecorView();
        if (decor == null) return;
        int flags = homeColors.night
            ? 0
            : (View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        decor.setSystemUiVisibility(flags);
    }

    private void applyModernSystemBarIcons() {
        if (Build.VERSION.SDK_INT < 30) return;
        Window window = getWindow();
        if (window == null) return;
        WindowInsetsController controller = window.getInsetsController();
        if (controller == null) return;
        int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
            | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
        int appearance = homeColors.night ? 0 : mask;
        controller.setSystemBarsAppearance(appearance, mask);
    }

    private void buildUi() {
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackground(HomeTheme.createHomeBackground(this, homeThemeId, homeThemeMode));
        if (Build.VERSION.SDK_INT >= 30) {
            root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
                @Override
                public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                    android.graphics.Insets bars = insets.getInsets(
                        WindowInsets.Type.systemBars()
                            | WindowInsets.Type.displayCutout()
                            | WindowInsets.Type.ime());
                    v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                    boolean imeVisible = insets.isVisible(WindowInsets.Type.ime());
                    setPanelsHiddenForIme(imeVisible);
                    return insets;
                }
            });
        }

        // 三层同屏容器：Layer 0 为常驻全尺寸 WebView（后台轮询时绝不 GONE/INVISIBLE），
        // Layer 1 为在途订单仪表盘，Layer 2 为全屏不透明后台同步进度层。
        stageFrame = new FrameLayout(this);
        stageFrame.setBackground(HomeTheme.createHomeBackground(this, homeThemeId, homeThemeMode));
        root.addView(stageFrame, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        buildWebModeLayer();
        // 仅主应用窗口构造首页及其控件；副账号与 PDD 桌面窗口只有网页层与同步遮罩。
        if (hasHomeDashboard()) {
            buildDashboardLayer();
        }
        buildSyncOverlayLayer();

        stageFrame.addView(webModeLayer, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        if (dashboardLayer != null) {
            stageFrame.addView(dashboardLayer, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        }
        stageFrame.addView(syncOverlayLayer, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        setContentView(root);
        if (Build.VERSION.SDK_INT >= 30) {
            if (!isTransparentAutoSyncSubWindow()) {
                applyModernSystemBarIcons();
            }
            root.requestApplyInsets();
        } else {
            if (!isTransparentAutoSyncSubWindow()) {
                applyLegacySystemBarIcons(getWindow());
            }
            root.getViewTreeObserver().addOnGlobalLayoutListener(new ViewTreeObserver.OnGlobalLayoutListener() {
                private boolean lastImeHidden = false;

                @Override
                public void onGlobalLayout() {
                    if (root == null) return;
                    Rect visible = new Rect();
                    root.getWindowVisibleDisplayFrame(visible);
                    int rootHeight = root.getRootView().getHeight();
                    int visibleHeight = visible.bottom - visible.top;
                    boolean imeHidden = rootHeight - visibleHeight > dp(140);
                    if (imeHidden != lastImeHidden) {
                        lastImeHidden = imeHidden;
                        setPanelsHiddenForIme(imeHidden);
                    }
                }
            });
        }

        styleActionButtons();
        setSelectedPlatformButton(-1);
        setUiMode(hasHomeDashboard() ? UI_MODE_DASHBOARD : UI_MODE_WEB);
        customizeModeUi();
        if (isTransparentAutoSyncSubWindow()) {
            root.setBackground(null);
            root.setAlpha(0f);
        }
    }

    private void buildWebModeLayer() {
        webModeLayer = new LinearLayout(this);
        webModeLayer.setOrientation(LinearLayout.VERTICAL);
        webModeLayer.setBackgroundColor(homeColors.background);

        webToolbarView = new LinearLayout(this);
        webToolbarView.setOrientation(LinearLayout.HORIZONTAL);
        webToolbarView.setGravity(Gravity.CENTER_VERTICAL);
        webToolbarView.setBackgroundColor(homeColors.card);
        webToolbarView.setPadding(dp(8), dp(6), dp(8), dp(6));

        webBackToDashboardButton = makeButton("返回", 12.5f);
        webBackToDashboardButton.setContentDescription("返回");
        webBackToDashboardButton.setPadding(dp(12), 0, dp(12), 0);
        webBackToDashboardButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                // 淘宝/京东副账号手动窗口没有自己的首页：退出网页层直接 finish，交给宿主首页展示。
                if ((!isDesktopWindow() && singleSitePlatformIndex() >= 0 && !isSingleSiteAutoSyncLaunch())
                    || (isDesktopWindow() && resultBlocks.isEmpty())) {
                    finish();
                } else {
                    setUiMode(UI_MODE_DASHBOARD);
                }
            }
        });
        styleButton(webBackToDashboardButton, homeColors.surfaceSubtle, homeColors.text, homeColors.border);
        webToolbarView.addView(webBackToDashboardButton, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, dp(36)));

        webTitleView = new TextView(this);
        webTitleView.setText(isDesktopWindow() ? "拼多多桌面" : "网页浏览");
        webTitleView.setTextSize(14.5f);
        webTitleView.setTypeface(Typeface.DEFAULT_BOLD);
        webTitleView.setTextColor(homeColors.text);
        webTitleView.setSingleLine(true);
        webTitleView.setEllipsize(TextUtils.TruncateAt.END);
        LinearLayout.LayoutParams wtLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        wtLp.leftMargin = dp(8);
        wtLp.rightMargin = dp(6);
        webToolbarView.addView(webTitleView, wtLp);

        boolean manualDesktop = isDesktopWindow() && !isDesktopAutoSyncLaunch();

        verifyButton = makeButton("验证当前页", 12f);
        verifyButton.setPadding(dp(10), 0, dp(10), 0);
        verifyButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                startManualVerify();
            }
        });
        LinearLayout.LayoutParams vbLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, dp(34));
        vbLp.rightMargin = manualDesktop ? dp(5) : 0;
        webToolbarView.addView(verifyButton, vbLp);
        verifyButton.setVisibility(View.GONE);

        if (manualDesktop) {
            webClearDesktopButton = makeButton("清除", 12f);
            styleButton(webClearDesktopButton, homeColors.card, homeColors.secondary, homeColors.border);
            webClearDesktopButton.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    showClearDialog();
                }
            });
            LinearLayout.LayoutParams wcLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, dp(34));
            webToolbarView.addView(webClearDesktopButton, wcLp);
        }

        webModeLayer.addView(webToolbarView, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        webLoadProgressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        webLoadProgressBar.setMax(100);
        webLoadProgressBar.setProgressDrawable(makePillProgressDrawable(homeColors.track, homeColors.accent, 0));
        webLoadProgressBar.setVisibility(View.GONE);
        webModeLayer.addView(webLoadProgressBar, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, dp(3)));

        // WebView 容器：始终 VISIBLE 并占满可用视口，保证后台轮询 DOM 布局尺寸正常。
        webContainer = new FrameLayout(this);
        webContainer.setBackgroundColor(Color.WHITE);
        webModeLayer.addView(webContainer, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
    }

    private void buildDashboardLayer() {
        if (isSpreadLayoutActive()) {
            buildSpreadDashboardLayer();
        } else {
            buildCompactDashboardLayer();
        }
    }

    private void buildCompactDashboardLayer() {
        dashboardLayer = new LinearLayout(this);
        dashboardLayer.setOrientation(LinearLayout.VERTICAL);
        // 不透明底色 + 静态柔光，完整覆盖底层 WebView，不透出底层网页。
        dashboardLayer.setBackground(HomeTheme.createHomeBackground(this, homeThemeId, homeThemeMode));
        dashboardLayer.setClickable(true);
        dashboardLayer.setFocusable(true);

        // 模块卡片、数量徽标和常驻状态行不再属于首页，统一由模块管理页承担操作。
        // 显式置空兼容字段，所有后续访问点均需空值保护，避免隐藏模块控件后出现空指针。
        homeModulesSectionView = null;
        homeCustomModulesContainer = null;
        summaryPanelView = null;
        platformButtons = null;
        statusView = null;
        modeBadgeView = null;
        platformStateViews = null;
        summaryDotViews = null;
        spreadSettingsFab = null;

        int screenWidthDp = getResources().getConfiguration().screenWidthDp;
        boolean tablet = screenWidthDp >= HOME_TABLET_SW_DP;
        int edgeDp = tablet ? HOME_TABLET_EDGE_DP : HOME_PHONE_EDGE_DP;
        int viewportDp = Math.max(1, screenWidthDp - edgeDp * 2);
        int contentWidthDp = Math.min(viewportDp, HOME_CONTENT_MAX_WIDTH_DP);
        int horizontalPadDp = edgeDp + Math.max(0, (viewportDp - contentWidthDp) / 2);
        dashboardLayer.setPadding(dp(horizontalPadDp), dp(14), dp(horizontalPadDp), dp(0));

        // 简洁标题：仅保留“齐取”，不再显示副标题、模式徽标或重复入口。
        TextView title = new TextView(this);
        title.setText("齐取");
        title.setTextSize(26f);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setTextColor(themedText(COLOR_TEXT));
        title.setSingleLine(true);
        title.setEllipsize(TextUtils.TruncateAt.END);
        LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        titleLp.topMargin = dp(2);
        titleLp.bottomMargin = dp(14);
        titleLp.leftMargin = dp(2);
        dashboardLayer.addView(title, titleLp);

        // 单一纵向滚动容器：三操作窗口与当前在途快递统一流畅滚动。
        dashboardScroll = new ScrollView(this);
        dashboardScroll.setFillViewport(true);
        dashboardScroll.setVerticalScrollBarEnabled(false);
        LinearLayout dashboardContent = new LinearLayout(this);
        dashboardContent.setOrientation(LinearLayout.VERTICAL);
        dashboardContent.setPadding(0, 0, 0, dp(20));
        dashboardScroll.addView(dashboardContent, new ScrollView.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        dashboardLayer.addView(dashboardScroll, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        // 三操作窗口拼成一块：左侧“一键同步”正方形，右侧“模块管理”“设置”上下双条且齐高。
        int leftWidthDp = tablet ? HOME_TABLET_LEFT_DP : Math.round(contentWidthDp * HOME_ACTION_LEFT_RATIO);
        int maxLeftDp = Math.max(80, contentWidthDp - HOME_ACTION_GAP_DP - 96);
        if (leftWidthDp > maxLeftDp) leftWidthDp = maxLeftDp;
        int rightWidthDp = Math.max(1, contentWidthDp - HOME_ACTION_GAP_DP - leftWidthDp);
        int tileSideDp = leftWidthDp;
        int gapDp = HOME_ACTION_GAP_DP;
        int rightTileHeightDp = Math.max(1, (tileSideDp - gapDp) / 2);
        homeRightTilesCompact = rightTileHeightDp < 66;
        int rightIconDp = homeRightTilesCompact ? 26 : HOME_RIGHT_ICON_DP;

        LinearLayout actionCluster = new LinearLayout(this);
        actionCluster.setOrientation(LinearLayout.HORIZONTAL);
        actionCluster.setBaselineAligned(false);

        checkButton = makeButton("一键同步", 15f);
        checkButton.setContentDescription("一键同步当前在途快递");
        checkButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                startOneClickScan();
            }
        });
        syncActionIcon = new LineIconView(this, HOME_ICON_SYNC, homeColors.accent);
        FrameLayout syncTile = createHomeActionTile(checkButton, syncActionIcon, true, HOME_LEFT_ICON_DP, 16, 14);
        actionCluster.addView(syncTile, new LinearLayout.LayoutParams(dp(tileSideDp), dp(tileSideDp)));

        LinearLayout rightColumn = new LinearLayout(this);
        rightColumn.setOrientation(LinearLayout.VERTICAL);
        rightColumn.setBaselineAligned(false);

        homeModuleManagerButton = makeButton("模块管理", 12f);
        homeModuleManagerButton.setContentDescription("打开" + (isDesktopWindow() ? "平台状态" : "模块") + "管理，支持登录、独立同步、导入导出、删除与启停");
        homeModuleManagerButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                openModuleManager();
            }
        });
        modulesActionIcon = new LineIconView(this, HOME_ICON_MODULES, homeColors.accent);
        FrameLayout modulesTile = createHomeActionTile(homeModuleManagerButton, modulesActionIcon, false,
            rightIconDp, 14, homeRightTilesCompact ? 4 : 8);
        rightColumn.addView(modulesTile, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, dp(rightTileHeightDp)));

        settingsButton = makeButton("设置", 12f);
        settingsButton.setContentDescription("打开应用设置");
        settingsButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                showSettingsDialog();
            }
        });
        settingsActionIcon = new LineIconView(this, HOME_ICON_SETTINGS, homeColors.accent);
        FrameLayout settingsTile = createHomeActionTile(settingsButton, settingsActionIcon, false,
            rightIconDp, 14, homeRightTilesCompact ? 4 : 8);
        LinearLayout.LayoutParams settingsTileLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, dp(rightTileHeightDp));
        settingsTileLp.topMargin = dp(gapDp);
        rightColumn.addView(settingsTile, settingsTileLp);

        LinearLayout.LayoutParams rightColumnLp = new LinearLayout.LayoutParams(dp(rightWidthDp), dp(tileSideDp));
        rightColumnLp.leftMargin = dp(gapDp);
        actionCluster.addView(rightColumn, rightColumnLp);

        LinearLayout.LayoutParams actionClusterLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        actionClusterLp.bottomMargin = dp(2);
        dashboardContent.addView(actionCluster, actionClusterLp);

        // 兼容旧子类字段：主页不再显示清除登录按钮；保留空值安全监听供历史逻辑复用。
        clearButton = makeButton(clearButtonLabel(), 12f);
        clearButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                showClearDialog();
            }
        });
        if (!isDesktopWindow() && singleSitePlatformIndex() < 0) {
            clearButton.setVisibility(View.GONE);
        }

        // 当前在途快递：保留既有订单卡片内容结构，标题与计数采用 15sp/12sp。
        LinearLayout resultsPanel = new LinearLayout(this);
        resultsPanelView = resultsPanel;
        resultsPanel.setOrientation(LinearLayout.VERTICAL);

        LinearLayout resultsHeader = new LinearLayout(this);
        resultsHeader.setOrientation(LinearLayout.HORIZONTAL);
        resultsHeader.setGravity(Gravity.CENTER_VERTICAL);
        TextView resultTitle = new TextView(this);
        resultTitle.setText("当前在途快递");
        resultTitle.setTextSize(15f);
        resultTitle.setTypeface(Typeface.DEFAULT_BOLD);
        resultTitle.setTextColor(themedText(COLOR_TEXT));
        resultsHeader.addView(resultTitle, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        resultsCountView = new TextView(this);
        resultsCountView.setText("0 单");
        resultsCountView.setTextSize(12f);
        resultsCountView.setTypeface(Typeface.DEFAULT_BOLD);
        resultsCountView.setTextColor(themedSecondary(COLOR_SECONDARY));
        resultsCountView.setPadding(dp(8), dp(3), dp(8), dp(3));
        resultsCountView.setBackground(roundedBg(themedTrack(COLOR_TRACK), dp(10), 0, 0));
        resultsHeader.addView(resultsCountView, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        LinearLayout.LayoutParams rhLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rhLp.topMargin = dp(22);
        rhLp.bottomMargin = dp(10);
        resultsPanel.addView(resultsHeader, rhLp);

        resultsScroll = null;
        resultsListContainer = new LinearLayout(this);
        resultsListContainer.setOrientation(LinearLayout.VERTICAL);
        resultsListContainer.setPadding(0, 0, 0, dp(12));
        resultsPanel.addView(resultsListContainer, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        dashboardContent.addView(resultsPanel, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // 窗口实际宽度与配置宽度在边到边/分屏下可能不同，布局完成后按真实宽度修正一次，避免右侧被裁切。
        final LinearLayout clusterRef = actionCluster;
        final FrameLayout syncTileRef = syncTile;
        final LinearLayout rightColumnRef = rightColumn;
        final FrameLayout modulesTileRef = modulesTile;
        final FrameLayout settingsTileRef = settingsTile;
        dashboardLayer.addOnLayoutChangeListener(new View.OnLayoutChangeListener() {
            private int appliedWidthDp = screenWidthDp;

            @Override
            public void onLayoutChange(View v, int left, int top, int right, int bottom,
                                       int oldLeft, int oldTop, int oldRight, int oldBottom) {
                if (dashboardLayer == null || dashboardLayer.getWidth() <= 0) return;
                float density = getResources().getDisplayMetrics().density;
                int actualWidthDp = Math.round(dashboardLayer.getWidth() / Math.max(0.1f, density));
                if (actualWidthDp == appliedWidthDp) return;
                appliedWidthDp = actualWidthDp;
                applyHomeActionMetricsForWidth(actualWidthDp, clusterRef, syncTileRef,
                    rightColumnRef, modulesTileRef, settingsTileRef);
            }
        });
    }

    /* ------------------------------ 分散型三页布局 ------------------------------ */

    boolean isSpreadLayoutActive() {
        return layoutMode == HomeLayout.LAYOUT_SPREAD
            && hasHomeDashboard()
            && !isDesktopWindow()
            && singleSitePlatformIndex() < 0;
    }

    private void buildSpreadDashboardLayer() {
        dashboardLayer = new LinearLayout(this);
        dashboardLayer.setOrientation(LinearLayout.VERTICAL);
        dashboardLayer.setBackground(HomeTheme.createHomeBackground(this, homeThemeId, homeThemeMode));
        dashboardLayer.setClickable(true);
        dashboardLayer.setFocusable(true);

        homeModulesSectionView = null;
        homeCustomModulesContainer = null;
        summaryPanelView = null;
        platformButtons = null;
        statusView = null;
        modeBadgeView = null;
        platformStateViews = null;
        summaryDotViews = null;
        spreadSettingsFab = null;
        checkButton = null;
        homeModuleManagerButton = null;
        settingsButton = null;
        clearButton = null;
        syncActionIcon = null;
        modulesActionIcon = null;
        settingsActionIcon = null;
        homeRightTilesCompact = false;

        spreadContentFrame = new FrameLayout(this);
        dashboardLayer.addView(spreadContentFrame, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        buildSpreadHomePage();
        buildSpreadModulePage();
        buildSpreadProfilePage();
        spreadContentFrame.addView(spreadHomePage, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        spreadContentFrame.addView(spreadModulePage, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        spreadContentFrame.addView(spreadProfilePage, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        buildSpreadNavBar();
        dashboardLayer.addView(spreadNavBar, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        int screenWidthDp = getResources().getConfiguration().screenWidthDp;
        currentSpreadPage = SPREAD_PAGE_HOME;
        applySpreadMetricsForWidth(screenWidthDp);
        selectSpreadPage(SPREAD_PAGE_HOME);

        dashboardLayer.addOnLayoutChangeListener(new View.OnLayoutChangeListener() {
            private int appliedWidthDp = -1;

            @Override
            public void onLayoutChange(View v, int left, int top, int right, int bottom,
                                       int oldLeft, int oldTop, int oldRight, int oldBottom) {
                if (dashboardLayer == null || dashboardLayer.getWidth() <= 0) return;
                float density = getResources().getDisplayMetrics().density;
                int actualWidthDp = Math.round(dashboardLayer.getWidth() / Math.max(0.1f, density));
                if (actualWidthDp == appliedWidthDp) return;
                appliedWidthDp = actualWidthDp;
                applySpreadMetricsForWidth(actualWidthDp);
            }
        });
    }

    private void buildSpreadHomePage() {
        spreadHomePage = new FrameLayout(this);
        spreadHomeScroll = new ScrollView(this);
        spreadHomeScroll.setFillViewport(true);
        spreadHomeScroll.setVerticalScrollBarEnabled(false);
        spreadHomeScroll.setHorizontalScrollBarEnabled(false);
        spreadHomeScroll.setOverScrollMode(View.OVER_SCROLL_IF_CONTENT_SCROLLS);

        spreadHomeContent = new LinearLayout(this);
        spreadHomeContent.setOrientation(LinearLayout.VERTICAL);
        spreadHomeContent.setPadding(dp(16), dp(14), dp(16), dp(104));
        spreadHomeScroll.addView(spreadHomeContent, new ScrollView.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        spreadHomePage.addView(spreadHomeScroll, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        TextView title = new TextView(this);
        title.setText("齐取");
        title.setTextSize(26f);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setTextColor(themedText(COLOR_TEXT));
        title.setSingleLine(true);
        title.setEllipsize(TextUtils.TruncateAt.END);
        LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        titleLp.topMargin = dp(2);
        titleLp.bottomMargin = dp(12);
        titleLp.leftMargin = dp(2);
        spreadHomeContent.addView(title, titleLp);

        LinearLayout resultsPanel = new LinearLayout(this);
        resultsPanelView = resultsPanel;
        resultsPanel.setOrientation(LinearLayout.VERTICAL);

        LinearLayout resultsHeader = new LinearLayout(this);
        resultsHeader.setOrientation(LinearLayout.HORIZONTAL);
        resultsHeader.setGravity(Gravity.CENTER_VERTICAL);
        TextView resultTitle = new TextView(this);
        resultTitle.setText("当前在途快递");
        resultTitle.setTextSize(15f);
        resultTitle.setTypeface(Typeface.DEFAULT_BOLD);
        resultTitle.setTextColor(themedText(COLOR_TEXT));
        resultsHeader.addView(resultTitle, new LinearLayout.LayoutParams(
            0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        resultsCountView = new TextView(this);
        resultsCountView.setText("0 单");
        resultsCountView.setTextSize(12f);
        resultsCountView.setTypeface(Typeface.DEFAULT_BOLD);
        resultsCountView.setTextColor(themedSecondary(COLOR_SECONDARY));
        resultsCountView.setPadding(dp(8), dp(3), dp(8), dp(3));
        resultsCountView.setBackground(roundedBg(themedTrack(COLOR_TRACK), dp(10), 0, 0));
        resultsHeader.addView(resultsCountView, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        LinearLayout.LayoutParams rhLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rhLp.topMargin = dp(4);
        rhLp.bottomMargin = dp(10);
        resultsPanel.addView(resultsHeader, rhLp);

        resultsScroll = null;
        resultsListContainer = new LinearLayout(this);
        resultsListContainer.setOrientation(LinearLayout.VERTICAL);
        resultsListContainer.setPadding(0, 0, 0, dp(12));
        resultsPanel.addView(resultsListContainer, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        spreadHomeContent.addView(resultsPanel, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        spreadSyncFab = new FrameLayout(this);
        spreadSyncFab.setClipChildren(false);
        spreadSyncFab.setClipToPadding(false);

        Button syncFabButton = makeButton("", 12f);
        syncFabButton.setPadding(0, 0, 0, 0);
        syncFabButton.setContentDescription("一键同步当前在途快递");
        syncFabButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                startOneClickScan();
            }
        });
        SyncGlassDrawable glass = new SyncGlassDrawable(homeColors, homeColors.accentSoft, dp(32), dp(1));
        attachHomeSyncDrawable(glass);
        GradientDrawable fabMask = roundedBg(Color.WHITE, dp(32), 0, 0);
        syncFabButton.setBackground(new android.graphics.drawable.RippleDrawable(
            android.content.res.ColorStateList.valueOf(homeColors.ripple), glass, fabMask));
        spreadSyncFab.addView(syncFabButton, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        LineIconView fabIcon = new LineIconView(this, HOME_ICON_SYNC, homeColors.accent);
        spreadSyncFab.addView(fabIcon, new FrameLayout.LayoutParams(
            dp(28), dp(28), Gravity.CENTER));

        FrameLayout.LayoutParams fabLp = new FrameLayout.LayoutParams(
            dp(SPREAD_SYNC_FAB_DP), dp(SPREAD_SYNC_FAB_DP), Gravity.BOTTOM | Gravity.END);
        fabLp.rightMargin = dp(16);
        fabLp.bottomMargin = dp(18);
        spreadHomePage.addView(spreadSyncFab, fabLp);
    }

    private void buildSpreadModulePage() {
        spreadModulePage = new FrameLayout(this);
        spreadModuleHost = new FrameLayout(this);
        FrameLayout.LayoutParams hostLp = new FrameLayout.LayoutParams(
            dp(320), ViewGroup.LayoutParams.MATCH_PARENT, Gravity.TOP | Gravity.CENTER_HORIZONTAL);
        hostLp.topMargin = dp(6);
        hostLp.bottomMargin = dp(6);
        spreadModulePage.addView(spreadModuleHost, hostLp);
    }

    private void buildSpreadProfilePage() {
        spreadProfilePage = new FrameLayout(this);
        spreadProfileScroll = new ScrollView(this);
        spreadProfileScroll.setFillViewport(true);
        spreadProfileScroll.setVerticalScrollBarEnabled(false);
        spreadProfileScroll.setHorizontalScrollBarEnabled(false);
        spreadProfileScroll.setOverScrollMode(View.OVER_SCROLL_IF_CONTENT_SCROLLS);

        spreadProfileContent = new LinearLayout(this);
        spreadProfileContent.setOrientation(LinearLayout.VERTICAL);
        spreadProfileContent.setPadding(dp(16), dp(14), dp(16), dp(104));
        spreadProfileScroll.addView(spreadProfileContent, new ScrollView.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        spreadProfilePage.addView(spreadProfileScroll, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        TextView title = new TextView(this);
        title.setText("个人中心");
        title.setTextSize(26f);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setTextColor(themedText(COLOR_TEXT));
        title.setSingleLine(true);
        title.setEllipsize(TextUtils.TruncateAt.END);
        LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        titleLp.topMargin = dp(2);
        titleLp.bottomMargin = dp(14);
        titleLp.leftMargin = dp(2);
        spreadProfileContent.addView(title, titleLp);

        LinearLayout arcadeCard = new LinearLayout(this);
        arcadeCard.setOrientation(LinearLayout.VERTICAL);
        arcadeCard.setBackground(themedCardBackground(16));
        applyThemedCardDepth(arcadeCard);
        arcadeCard.setPadding(dp(16), dp(16), dp(16), dp(16));
        Button playArcadeBtn = makeButton("玩一局", 13.5f);
        playArcadeBtn.setContentDescription("玩一局小游戏");
        styleButton(playArcadeBtn, homeColors.accentSoft, homeColors.accent, homeColors.border);
        playArcadeBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                openSyncArcade(false, true);
            }
        });
        arcadeCard.addView(playArcadeBtn, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, dp(42)));

        TextView accountsTitle = new TextView(this);
        accountsTitle.setText("账号登录 / 切换");
        accountsTitle.setTextSize(15f);
        accountsTitle.setTypeface(Typeface.DEFAULT_BOLD);
        accountsTitle.setTextColor(homeColors.text);
        LinearLayout.LayoutParams atLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        atLp.topMargin = dp(20);
        spreadProfileContent.addView(accountsTitle, atLp);


        spreadProfileAccountsContainer = new LinearLayout(this);
        spreadProfileAccountsContainer.setOrientation(LinearLayout.VERTICAL);
        spreadProfileContent.addView(spreadProfileAccountsContainer, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        LinearLayout.LayoutParams arcadeLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        arcadeLp.topMargin = dp(16);
        spreadProfileContent.addView(arcadeCard, arcadeLp);

        spreadSettingsFab = new FrameLayout(this);
        spreadSettingsFab.setClipChildren(false);
        spreadSettingsFab.setClipToPadding(false);

        Button settingsFabButton = makeButton("", 12f);
        settingsFabButton.setPadding(0, 0, 0, 0);
        settingsFabButton.setContentDescription("打开应用设置");
        settingsFabButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                showSettingsDialog();
            }
        });
        SyncGlassDrawable settingsGlass = new SyncGlassDrawable(homeColors, homeColors.accentSoft, dp(32), dp(1));
        profileSettingsGlassDrawable = settingsGlass;
        profileSettingsMotionRunning = false;
        GradientDrawable settingsMask = roundedBg(Color.WHITE, dp(32), 0, 0);
        settingsFabButton.setBackground(new android.graphics.drawable.RippleDrawable(
            android.content.res.ColorStateList.valueOf(homeColors.ripple), settingsGlass, settingsMask));
        spreadSettingsFab.addView(settingsFabButton, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        LineIconView settingsFabIcon = new LineIconView(this, HOME_ICON_SETTINGS, homeColors.accent);
        spreadSettingsFab.addView(settingsFabIcon, new FrameLayout.LayoutParams(
            dp(28), dp(28), Gravity.CENTER));

        FrameLayout.LayoutParams settingsFabLp = new FrameLayout.LayoutParams(
            dp(SPREAD_SYNC_FAB_DP), dp(SPREAD_SYNC_FAB_DP), Gravity.BOTTOM | Gravity.END);
        settingsFabLp.rightMargin = dp(16);
        settingsFabLp.bottomMargin = dp(18);
        spreadProfilePage.addView(spreadSettingsFab, settingsFabLp);

        refreshSpreadProfileContent();
    }

    private void buildSpreadNavBar() {
        spreadNavBar = new LinearLayout(this);
        spreadNavBar.setOrientation(LinearLayout.VERTICAL);
        spreadNavBar.setBackgroundColor(homeColors.card);
        spreadNavBar.setElevation(dp(6));

        View topLine = new View(this);
        topLine.setBackgroundColor(homeColors.border);
        spreadNavBar.addView(topLine, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, dp(1)));

        FrameLayout navWrap = new FrameLayout(this);
        navWrap.setPadding(dp(8), dp(6), dp(8), dp(6));
        spreadNavBar.addView(navWrap, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        spreadNavRow = new LinearLayout(this);
        spreadNavRow.setOrientation(LinearLayout.HORIZONTAL);
        spreadNavRow.setGravity(Gravity.CENTER);
        spreadNavRow.setBaselineAligned(false);
        FrameLayout.LayoutParams rowLp = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT,
            Gravity.CENTER_HORIZONTAL);
        navWrap.addView(spreadNavRow, rowLp);

        String[] labels = {"首页", "模块管理", "个人中心"};
        int[] icons = {HOME_ICON_HOME, HOME_ICON_MODULES, HOME_ICON_PROFILE};
        spreadNavItems = new View[SPREAD_PAGE_COUNT];
        spreadNavIcons = new LineIconView[SPREAD_PAGE_COUNT];
        spreadNavLabels = new TextView[SPREAD_PAGE_COUNT];
        for (int i = 0; i < SPREAD_PAGE_COUNT; i++) {
            final int page = i;
            LinearLayout item = new LinearLayout(this);
            item.setOrientation(LinearLayout.VERTICAL);
            item.setGravity(Gravity.CENTER);
            item.setBaselineAligned(false);
            item.setPadding(dp(6), dp(5), dp(6), dp(5));
            item.setClickable(true);
            item.setFocusable(true);

            LineIconView icon = new LineIconView(this, icons[i], homeColors.secondary);
            item.addView(icon, new LinearLayout.LayoutParams(dp(24), dp(24)));

            TextView label = new TextView(this);
            label.setText(labels[i]);
            label.setTextSize(11.5f);
            label.setGravity(Gravity.CENTER);
            label.setSingleLine(true);
            label.setEllipsize(TextUtils.TruncateAt.END);
            label.setTextColor(homeColors.secondary);
            LinearLayout.LayoutParams labelLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            labelLp.topMargin = dp(2);
            item.addView(label, labelLp);

            item.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    selectSpreadPage(page);
                }
            });
            spreadNavItems[i] = item;
            spreadNavIcons[i] = icon;
            spreadNavLabels[i] = label;
            spreadNavRow.addView(item, new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        }
        applySpreadNavSelection();
    }

    private void selectSpreadPage(int page) {
        if (!isSpreadLayoutActive() || spreadContentFrame == null
            || spreadHomePage == null || spreadModulePage == null || spreadProfilePage == null) {
            return;
        }
        page = clampInt(page, SPREAD_PAGE_HOME, SPREAD_PAGE_COUNT - 1);
        currentSpreadPage = page;
        spreadHomePage.setVisibility(page == SPREAD_PAGE_HOME ? View.VISIBLE : View.GONE);
        spreadModulePage.setVisibility(page == SPREAD_PAGE_MODULES ? View.VISIBLE : View.GONE);
        spreadProfilePage.setVisibility(page == SPREAD_PAGE_PROFILE ? View.VISIBLE : View.GONE);
        applySpreadNavSelection();
        if (page == SPREAD_PAGE_MODULES) {
            ensureSpreadModuleManagerAttached();
        } else if (page == SPREAD_PAGE_PROFILE) {
            refreshSpreadProfileContent();
        }
        updateHomeSyncMotion();
    }

    /** 分散型内单站同步完成后回到首页呈现结果；仅主界面分散型生效。 */
    void showSpreadHomeForSingleSync() {
        if (!isSpreadLayoutActive() || uiMode != UI_MODE_DASHBOARD
            || destroying || isFinishing() || isDestroyed()) {
            return;
        }
        selectSpreadPage(SPREAD_PAGE_HOME);
    }

    private void ensureSpreadModuleManagerAttached() {
        if (!isSpreadLayoutActive() || spreadModuleHost == null) return;
        if (moduleManager == null) moduleManager = new ModuleManager(this);
        ensureSpreadModuleManagerEmbedded(moduleManager);
    }

    void ensureSpreadModuleManagerEmbedded(ModuleManager manager) {
        if (!isSpreadLayoutActive() || manager == null || spreadModuleHost == null) return;
        if (!isModuleEditingAllowed()) return;
        if (moduleManager != manager) moduleManager = manager;
        if (!manager.isEmbeddedAttached()) {
            manager.attachEmbedded(spreadModuleHost);
        } else {
            manager.refreshEmbeddedCards();
        }
    }

    private void applySpreadNavSelection() {
        if (spreadNavItems == null) return;
        String[] labels = {"首页", "模块管理", "个人中心"};
        for (int i = 0; i < SPREAD_PAGE_COUNT && i < spreadNavItems.length; i++) {
            View item = spreadNavItems[i];
            if (item == null) continue;
            boolean selected = i == currentSpreadPage;
            GradientDrawable bgShape = roundedBg(
                selected ? homeColors.accentSoft : Color.TRANSPARENT,
                dp(16),
                selected ? homeColors.border : 0,
                selected ? dp(1) : 0);
            GradientDrawable mask = roundedBg(Color.WHITE, dp(16), 0, 0);
            item.setBackground(new android.graphics.drawable.RippleDrawable(
                android.content.res.ColorStateList.valueOf(homeColors.ripple), bgShape, mask));
            if (spreadNavIcons != null && i < spreadNavIcons.length && spreadNavIcons[i] != null) {
                spreadNavIcons[i].setIconColor(selected ? homeColors.accent : homeColors.secondary);
            }
            if (spreadNavLabels != null && i < spreadNavLabels.length && spreadNavLabels[i] != null) {
                spreadNavLabels[i].setTextColor(selected ? homeColors.accent : homeColors.secondary);
                spreadNavLabels[i].setTypeface(selected ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
            }
            item.setSelected(selected);
            item.setContentDescription(labels[i] + (selected ? "，已选中" : "，未选中"));
        }
    }

    private void applySpreadMetricsForWidth(int widthDp) {
        if (!isSpreadLayoutActive() || dashboardLayer == null) return;
        boolean tablet = widthDp >= HOME_TABLET_SW_DP;
        int edgeDp = tablet ? HOME_TABLET_EDGE_DP : HOME_PHONE_EDGE_DP;
        int viewportDp = Math.max(1, widthDp - edgeDp * 2);
        int contentWidthDp = Math.min(viewportDp, SPREAD_CONTENT_MAX_WIDTH_DP);
        int horizontalPadDp = edgeDp + Math.max(0, (viewportDp - contentWidthDp) / 2);

        if (spreadHomeContent != null) {
            spreadHomeContent.setPadding(dp(horizontalPadDp), dp(14), dp(horizontalPadDp), dp(104));
        }
        if (spreadProfileContent != null) {
            spreadProfileContent.setPadding(dp(horizontalPadDp), dp(14), dp(horizontalPadDp), dp(104));
        }
        if (spreadModuleHost != null) {
            ViewGroup.LayoutParams lp = spreadModuleHost.getLayoutParams();
            if (lp instanceof FrameLayout.LayoutParams) {
                FrameLayout.LayoutParams flp = (FrameLayout.LayoutParams) lp;
                flp.width = dp(contentWidthDp);
                flp.height = ViewGroup.LayoutParams.MATCH_PARENT;
                flp.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
                flp.topMargin = dp(6);
                flp.bottomMargin = dp(6);
                spreadModuleHost.setLayoutParams(flp);
            }
        }
        if (spreadNavRow != null) {
            ViewGroup.LayoutParams lp = spreadNavRow.getLayoutParams();
            if (lp instanceof FrameLayout.LayoutParams) {
                FrameLayout.LayoutParams flp = (FrameLayout.LayoutParams) lp;
                flp.width = dp(contentWidthDp);
                flp.height = ViewGroup.LayoutParams.WRAP_CONTENT;
                flp.gravity = Gravity.CENTER_HORIZONTAL;
                spreadNavRow.setLayoutParams(flp);
            }
        }
        if (spreadSyncFab != null) {
            ViewGroup.LayoutParams lp = spreadSyncFab.getLayoutParams();
            if (lp instanceof FrameLayout.LayoutParams) {
                FrameLayout.LayoutParams flp = (FrameLayout.LayoutParams) lp;
                flp.width = dp(SPREAD_SYNC_FAB_DP);
                flp.height = dp(SPREAD_SYNC_FAB_DP);
                flp.rightMargin = dp(horizontalPadDp);
                flp.bottomMargin = dp(18);
                spreadSyncFab.setLayoutParams(flp);
            }
        }
        if (spreadSettingsFab != null) {
            ViewGroup.LayoutParams lp = spreadSettingsFab.getLayoutParams();
            if (lp instanceof FrameLayout.LayoutParams) {
                FrameLayout.LayoutParams flp = (FrameLayout.LayoutParams) lp;
                flp.width = dp(SPREAD_SYNC_FAB_DP);
                flp.height = dp(SPREAD_SYNC_FAB_DP);
                flp.rightMargin = dp(horizontalPadDp);
                flp.bottomMargin = dp(18);
                spreadSettingsFab.setLayoutParams(flp);
            }
        }
    }

    private void refreshSpreadProfileContent() {
        renderSpreadProfileAccounts();
    }

    private void renderSpreadProfileAccounts() {
        LinearLayout container = spreadProfileAccountsContainer;
        if (container == null) return;
        container.removeAllViews();
        if (destroying || isFinishing()) return;
        Context app = getApplicationContext();
        if (app == null) return;
        int count = 0;

        boolean mainHeader = false;
        boolean firstInMain = true;
        for (int i = 0; i < PLATFORMS.length; i++) {
            boolean active = false;
            try {
                active = ModuleStore.isMainModuleActive(app, PLATFORMS[i]);
            } catch (RuntimeException ignored) {
                active = false;
            }
            if (!active) continue;
            if (!mainHeader) {
                addSpreadProfileSection(container, "主账号");
                mainHeader = true;
            }
            final int platformIndex = i;
            String label = PLATFORM_LABELS[i];
            String meta = "主账号 · " + label
                + (i == PDD_PLATFORM_INDEX ? "（独立桌面窗口）" : "");
            View.OnClickListener listener = new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    if (destroying || isFinishing()) return;
                    openPlatform(platformIndex);
                }
            };
            addSpreadProfileAccountRow(container, label, meta,
                "打开" + label + "官网登录或切换账号", listener, firstInMain);
            firstInMain = false;
            count++;
        }

        boolean builtinHeader = false;
        boolean firstInBuiltin = true;
        try {
            List<Integer> builtinSlots = BuiltinSlotStore.boundSlots(app);
            if (builtinSlots != null) {
                for (int i = 0; i < builtinSlots.size(); i++) {
                    int slot = builtinSlots.get(i).intValue();
                    final SlotLauncher.SlotTarget target = SlotLauncher.builtinTarget(app, slot);
                    if (target == null) continue;
                    if (!builtinHeader) {
                        addSpreadProfileSection(container, "内置副账号");
                        builtinHeader = true;
                    }
                    String platformName = BuiltinSlotStore.platformLabel(target.platform);
                    if (platformName == null || platformName.isEmpty()) platformName = target.platform;
                    String meta = "内置副账号 · " + platformName
                        + (target.enabled ? " · 已启用同步" : " · 已停用同步");
                    View.OnClickListener listener = new View.OnClickListener() {
                        @Override
                        public void onClick(View v) {
                            if (destroying || isFinishing()) return;
                            launchHomeSlot(target, false);
                        }
                    };
                    addSpreadProfileAccountRow(container, target.label, meta,
                        "打开" + target.label + "官网登录或切换账号", listener, firstInBuiltin);
                    firstInBuiltin = false;
                    count++;
                }
            }
        } catch (Exception ignored) {
            /* 槽位存储异常时跳过该组，不影响其他入口。 */
        }

        boolean externalHeader = false;
        boolean firstInExternal = true;
        try {
            List<Integer> externalSlots = ExtraStore.boundSlots(app);
            if (externalSlots != null) {
                for (int i = 0; i < externalSlots.size(); i++) {
                    int slot = externalSlots.get(i).intValue();
                    final SlotLauncher.SlotTarget target = SlotLauncher.externalTarget(app, slot);
                    if (target == null) continue;
                    if (!externalHeader) {
                        addSpreadProfileSection(container, "外部模块");
                        externalHeader = true;
                    }
                    String meta = "外部模块 · " + (target.enabled ? "已启用同步" : "已停用同步");
                    View.OnClickListener listener = new View.OnClickListener() {
                        @Override
                        public void onClick(View v) {
                            if (destroying || isFinishing()) return;
                            launchHomeSlot(target, false);
                        }
                    };
                    addSpreadProfileAccountRow(container, target.label, meta,
                        "打开" + target.label + "官网登录或切换账号", listener, firstInExternal);
                    firstInExternal = false;
                    count++;
                }
            }
        } catch (Exception ignored) {
            /* 槽位存储异常时跳过该组，不影响其他入口。 */
        }

        if (count == 0) {
            TextView empty = new TextView(this);
            empty.setText("尚未添加模块。可在「模块管理」中导入配置或恢复预置模块。");
            empty.setTextSize(12.5f);
            empty.setTextColor(homeColors.secondary);
            empty.setLineSpacing(dp(2), 1f);
            empty.setBackground(roundedBg(homeColors.card, dp(14), homeColors.border, dp(1)));
            empty.setPadding(dp(14), dp(14), dp(14), dp(14));
            container.addView(empty, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        }
    }

    private void addSpreadProfileSection(LinearLayout container, String titleText) {
        if (container == null) return;
        TextView section = new TextView(this);
        section.setText(titleText == null ? "" : titleText);
        section.setTextSize(12.5f);
        section.setTypeface(Typeface.DEFAULT_BOLD);
        section.setTextColor(homeColors.secondary);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = container.getChildCount() == 0 ? dp(4) : dp(16);
        lp.bottomMargin = dp(6);
        lp.leftMargin = dp(2);
        container.addView(section, lp);
    }

    private void addSpreadProfileAccountRow(LinearLayout container, String title, String meta,
                                            String actionDesc, View.OnClickListener listener,
                                            boolean firstInGroup) {
        if (container == null) return;
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setBackground(roundedBg(homeColors.card, dp(14), homeColors.border, dp(1)));
        row.setPadding(dp(14), dp(12), dp(14), dp(12));

        LinearLayout textCol = new LinearLayout(this);
        textCol.setOrientation(LinearLayout.VERTICAL);

        TextView name = new TextView(this);
        name.setText(title == null || title.isEmpty() ? "未命名模块" : title);
        name.setTextSize(15f);
        name.setTypeface(Typeface.DEFAULT_BOLD);
        name.setTextColor(homeColors.text);
        name.setSingleLine(true);
        name.setEllipsize(TextUtils.TruncateAt.END);
        textCol.addView(name, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView metaView = new TextView(this);
        metaView.setText(meta == null ? "" : meta);
        metaView.setTextSize(11.5f);
        metaView.setTextColor(homeColors.secondary);
        metaView.setLineSpacing(dp(1), 1f);
        LinearLayout.LayoutParams metaLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        metaLp.topMargin = dp(3);
        textCol.addView(metaView, metaLp);

        LinearLayout.LayoutParams textLp = new LinearLayout.LayoutParams(
            0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        textLp.rightMargin = dp(10);
        row.addView(textCol, textLp);

        Button action = makeButton("登录 / 切换账号", 11.5f);
        action.setContentDescription(actionDesc == null ? "登录或切换账号" : actionDesc);
        action.setPadding(dp(9), 0, dp(9), 0);
        styleButton(action, homeColors.accentSoft, homeColors.accent, homeColors.border);
        action.setOnClickListener(listener);
        row.addView(action, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, dp(36)));

        LinearLayout.LayoutParams rowLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        if (!firstInGroup) rowLp.topMargin = dp(8);
        container.addView(row, rowLp);
    }

    /** 按给定可用宽度计算三操作窗口的最终像素尺寸；手机 46%/1:1，平板 sw600 左 176dp/限宽 680dp。 */
    private void applyHomeActionMetricsForWidth(int widthDp, LinearLayout actionCluster,
                                                FrameLayout syncTile, LinearLayout rightColumn,
                                                FrameLayout modulesTile, FrameLayout settingsTile) {
        boolean tablet = widthDp >= HOME_TABLET_SW_DP;
        int edgeDp = tablet ? HOME_TABLET_EDGE_DP : HOME_PHONE_EDGE_DP;
        int viewportDp = Math.max(1, widthDp - edgeDp * 2);
        int contentWidthDp = Math.min(viewportDp, HOME_CONTENT_MAX_WIDTH_DP);
        int horizontalPadDp = edgeDp + Math.max(0, (viewportDp - contentWidthDp) / 2);
        int leftWidthDp = tablet ? HOME_TABLET_LEFT_DP : Math.round(contentWidthDp * HOME_ACTION_LEFT_RATIO);
        int maxLeftDp = Math.max(80, contentWidthDp - HOME_ACTION_GAP_DP - 96);
        if (leftWidthDp > maxLeftDp) leftWidthDp = maxLeftDp;
        int rightWidthDp = Math.max(1, contentWidthDp - HOME_ACTION_GAP_DP - leftWidthDp);
        int gapDp = HOME_ACTION_GAP_DP;
        int tileSideDp = leftWidthDp;
        int rightTileHeightDp = Math.max(1, (tileSideDp - gapDp) / 2);
        if (dashboardLayer != null) {
            dashboardLayer.setPadding(dp(horizontalPadDp), dp(14), dp(horizontalPadDp), dp(0));
        }
        if (syncTile != null) {
            syncTile.setLayoutParams(new LinearLayout.LayoutParams(dp(tileSideDp), dp(tileSideDp)));
        }
        if (rightColumn != null) {
            LinearLayout.LayoutParams rightLp = new LinearLayout.LayoutParams(dp(rightWidthDp), dp(tileSideDp));
            rightLp.leftMargin = dp(gapDp);
            rightColumn.setLayoutParams(rightLp);
        }
        if (modulesTile != null) {
            modulesTile.setLayoutParams(new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(rightTileHeightDp)));
        }
        if (settingsTile != null) {
            LinearLayout.LayoutParams settingsLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(rightTileHeightDp));
            settingsLp.topMargin = dp(gapDp);
            settingsTile.setLayoutParams(settingsLp);
        }
        if (actionCluster != null) actionCluster.requestLayout();
    }

    private void buildSyncOverlayLayer() {
        syncOverlayLayer = new FrameLayout(this);
        syncOverlayLayer.setBackground(HomeTheme.createHomeBackground(this, homeThemeId, homeThemeMode));
        syncOverlayLayer.setClickable(true);
        syncOverlayLayer.setFocusable(true);
        syncOverlayLayer.setVisibility(View.GONE);

        int maxCardWidth = Math.min(Math.max(dp(280), getResources().getDisplayMetrics().widthPixels - dp(40)), dp(420));

        LinearLayout progressCard = new LinearLayout(this);
        syncProgressCard = progressCard;
        progressCard.setOrientation(LinearLayout.VERTICAL);
        progressCard.setGravity(Gravity.CENTER_HORIZONTAL);
        progressCard.setBackground(themedCardBackground(16));
        applyThemedCardDepth(progressCard);
        progressCard.setPadding(dp(20), dp(16), dp(20), dp(16));

        TextView syncHeading = new TextView(this);
        syncHeading.setText("正在后台同步在途订单");
        syncHeadingView = syncHeading;
        syncHeading.setTextSize(16f);
        syncHeading.setTypeface(Typeface.DEFAULT_BOLD);
        syncHeading.setTextColor(themedText(COLOR_TEXT));
        syncHeading.setGravity(Gravity.CENTER);
        progressCard.addView(syncHeading, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        LinearLayout topProgressRow = new LinearLayout(this);
        topProgressRow.setOrientation(LinearLayout.HORIZONTAL);
        topProgressRow.setGravity(Gravity.CENTER_VERTICAL);

        syncStageLabel = new TextView(this);
        syncStageLabel.setText("准备中…");
        syncStageLabel.setTextSize(13.5f);
        syncStageLabel.setTypeface(Typeface.DEFAULT_BOLD);
        syncStageLabel.setTextColor(themedText(COLOR_TEXT));
        syncStageLabel.setSingleLine(true);
        syncStageLabel.setEllipsize(TextUtils.TruncateAt.END);
        topProgressRow.addView(syncStageLabel, new LinearLayout.LayoutParams(
            0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        syncPercentView = new TextView(this);
        syncPercentView.setText("0%");
        syncPercentView.setTextSize(15f);
        syncPercentView.setTypeface(Typeface.DEFAULT_BOLD);
        syncPercentView.setTextColor(themedPrimary(COLOR_PRIMARY));
        if (Build.VERSION.SDK_INT >= 21) {
            syncPercentView.setFontFeatureSettings("tnum");
        }
        LinearLayout.LayoutParams pctLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        pctLp.leftMargin = dp(10);
        topProgressRow.addView(syncPercentView, pctLp);
        LinearLayout.LayoutParams topRowLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        topRowLp.topMargin = dp(10);
        progressCard.addView(topProgressRow, topRowLp);

        syncProgressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        syncProgressBar.setMax(1000);
        syncProgressBar.setProgress(0);
        syncProgressBar.setProgressDrawable(makePillProgressDrawable(themedTrack(COLOR_TRACK), themedPrimary(COLOR_PRIMARY), dp(5)));
        LinearLayout.LayoutParams barLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, dp(10));
        barLp.topMargin = dp(8);
        progressCard.addView(syncProgressBar, barLp);

        stopButton = makeButton("停止同步", 13.5f);
        stopButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                stopByUser();
            }
        });
        LinearLayout.LayoutParams stopLp = new LinearLayout.LayoutParams(dp(148), dp(38));
        stopLp.topMargin = dp(12);
        progressCard.addView(stopButton, stopLp);

        FrameLayout.LayoutParams cardLp = new FrameLayout.LayoutParams(
            maxCardWidth, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP | Gravity.CENTER_HORIZONTAL);
        cardLp.topMargin = syncProgressCardTopMarginPx();
        syncOverlayLayer.addView(progressCard, cardLp);

        // 紧凑/分散共用同一同步遮罩；右下角圆形手柄入口与首页「同步」/个人中心「设置」FAB 风格一致。
        if (hasHomeDashboard()) {
            FrameLayout syncArcadeFab = new FrameLayout(this);
            syncArcadeFab.setClipChildren(false);
            syncArcadeFab.setClipToPadding(false);

            Button arcadeFabButton = makeButton("", 12f);
            arcadeFabButton.setPadding(0, 0, 0, 0);
            arcadeFabButton.setContentDescription("玩一局小游戏");
            arcadeFabButton.setBackground(new android.graphics.drawable.RippleDrawable(
                android.content.res.ColorStateList.valueOf(homeColors.ripple),
                new SyncGlassDrawable(homeColors, homeColors.accentSoft, dp(32), dp(1)),
                roundedBg(Color.WHITE, dp(32), 0, 0)));
            arcadeFabButton.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    openSyncArcade(true, true);
                }
            });
            syncArcadeFab.addView(arcadeFabButton, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

            LineIconView arcadeFabIcon = new LineIconView(this, HOME_ICON_GAMEPAD, homeColors.accent);
            syncArcadeFab.addView(arcadeFabIcon, new FrameLayout.LayoutParams(
                dp(30), dp(30), Gravity.CENTER));

            FrameLayout.LayoutParams arcadeFabLp = new FrameLayout.LayoutParams(
                dp(SPREAD_SYNC_FAB_DP), dp(SPREAD_SYNC_FAB_DP), Gravity.BOTTOM | Gravity.END);
            arcadeFabLp.rightMargin = dp(20);
            arcadeFabLp.bottomMargin = dp(24);
            syncOverlayLayer.addView(syncArcadeFab, arcadeFabLp);
        }
    }

    private Drawable makePillProgressDrawable(int trackColor, int fillColor, int radiusPx) {
        GradientDrawable track = roundedBg(trackColor, radiusPx, 0, 0);
        GradientDrawable fillShape = roundedBg(fillColor, radiusPx, 0, 0);
        ClipDrawable fill = new ClipDrawable(fillShape, Gravity.START, ClipDrawable.HORIZONTAL);
        LayerDrawable layer = new LayerDrawable(new Drawable[]{track, fill});
        layer.setId(0, android.R.id.background);
        layer.setId(1, android.R.id.progress);
        return layer;
    }

    protected void applyDeveloperModeUi() {
        boolean dev = developerModeEnabled && !isDesktopAutoSyncLaunch();
        if (verifyButton != null) {
            verifyButton.setVisibility(dev ? View.VISIBLE : View.GONE);
        }
        if (modeBadgeView != null && !isDesktopWindow()) {
            modeBadgeView.setVisibility(View.GONE);
        }
    }

    private void setDeveloperModeEnabled(boolean enabled) {
        developerModeEnabled = enabled;
        applyDeveloperModeUi();
        if (enabled) {
            updateStatus("已开启开发者模式（仅本次会话内存生效，网页顶栏显示「验证当前页」）。");
        } else {
            updateStatus("已关闭开发者模式（仅本次会话内存生效，网页顶栏已收起「验证当前页」）。");
        }
    }

    private void showSettingsDialog() {
        if (destroying || isFinishing()) return;
        final AlertDialog[] settingsDialogRef = new AlertDialog[1];
        final int[] pendingThemeId = {HomeTheme.normalizeThemeId(homeThemeId)};
        final int[] pendingModeId = {HomeTheme.normalizeThemeMode(homeThemeMode)};
        final int[] pendingLayoutId = {HomeLayout.normalizeLayout(layoutMode)};

        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setBackgroundColor(homeColors.card);
        panel.setPadding(dp(20), dp(14), dp(20), dp(8));

        // 首页主题与外观模式：顶部 3 段胶囊 + 下排 3 张等宽竖卡；
        // 点选只更新待应用状态并即时预览，按「完成」且空闲时才应用，按「取消」不保存。
        TextView themeTitle = new TextView(this);
        themeTitle.setText("首页主题");
        themeTitle.setTextSize(15f);
        themeTitle.setTypeface(Typeface.DEFAULT_BOLD);
        themeTitle.setTextColor(homeColors.text);
        panel.addView(themeTitle, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView themeDesc = new TextView(this);
        themeDesc.setText("外观可选跟随系统、浅色、深色；主题为松苔露、暖杏璃、雾紫晶。点选即时预览，按「完成」后空闲时应用，「取消」不保存。");
        themeDesc.setTextSize(12f);
        themeDesc.setTextColor(homeColors.secondary);
        themeDesc.setLineSpacing(dp(2), 1f);
        LinearLayout.LayoutParams themeDescLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        themeDescLp.topMargin = dp(4);
        themeDescLp.bottomMargin = dp(10);
        panel.addView(themeDesc, themeDescLp);

        final LinearLayout modePill = new LinearLayout(this);
        modePill.setOrientation(LinearLayout.HORIZONTAL);
        modePill.setBackground(roundedBg(homeColors.track, dp(22), homeColors.border, dp(1)));
        modePill.setPadding(dp(3), dp(3), dp(3), dp(3));
        modePill.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        panel.addView(modePill, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        final LinearLayout themeCardsRow = new LinearLayout(this);
        themeCardsRow.setOrientation(LinearLayout.HORIZONTAL);
        themeCardsRow.setBaselineAligned(false);
        themeCardsRow.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        LinearLayout.LayoutParams cardsLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        cardsLp.topMargin = dp(10);
        panel.addView(themeCardsRow, cardsLp);
        renderSettingsThemeControls(modePill, themeCardsRow, pendingThemeId, pendingModeId);

        View themeDivider = new View(this);
        themeDivider.setBackgroundColor(homeColors.border);
        LinearLayout.LayoutParams dividerLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, dp(1));
        dividerLp.topMargin = dp(14);
        dividerLp.bottomMargin = dp(14);
        panel.addView(themeDivider, dividerLp);

        // 布局模式独立于主题色与深浅偏好；与主题设置一起在「完成」时空闲应用。
        TextView layoutTitle = new TextView(this);
        layoutTitle.setText("布局模式");
        layoutTitle.setTextSize(15f);
        layoutTitle.setTypeface(Typeface.DEFAULT_BOLD);
        layoutTitle.setTextColor(homeColors.text);
        panel.addView(layoutTitle, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView layoutDesc = new TextView(this);
        layoutDesc.setText("紧凑型保留当前首页；分散型使用首页、模块管理、个人中心三个页面与底部固定导航。布局偏好独立保存，与主题色和深浅互不影响。");
        layoutDesc.setTextSize(12f);
        layoutDesc.setTextColor(homeColors.secondary);
        layoutDesc.setLineSpacing(dp(2), 1f);
        LinearLayout.LayoutParams layoutDescLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        layoutDescLp.topMargin = dp(4);
        layoutDescLp.bottomMargin = dp(10);
        panel.addView(layoutDesc, layoutDescLp);

        final LinearLayout layoutPill = new LinearLayout(this);
        layoutPill.setOrientation(LinearLayout.HORIZONTAL);
        layoutPill.setBackground(roundedBg(homeColors.track, dp(22), homeColors.border, dp(1)));
        layoutPill.setPadding(dp(3), dp(3), dp(3), dp(3));
        layoutPill.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        panel.addView(layoutPill, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        renderSettingsLayoutControls(layoutPill, pendingLayoutId);

        View layoutDivider = new View(this);
        layoutDivider.setBackgroundColor(homeColors.border);
        LinearLayout.LayoutParams layoutDividerLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, dp(1));
        layoutDividerLp.topMargin = dp(14);
        layoutDividerLp.bottomMargin = dp(14);
        panel.addView(layoutDivider, layoutDividerLp);

        LinearLayout devRow = new LinearLayout(this);
        devRow.setOrientation(LinearLayout.HORIZONTAL);
        devRow.setGravity(Gravity.CENTER_VERTICAL);

        LinearLayout devTextCol = new LinearLayout(this);
        devTextCol.setOrientation(LinearLayout.VERTICAL);

        TextView devTitle = new TextView(this);
        devTitle.setText("开发者模式");
        devTitle.setTextSize(15f);
        devTitle.setTypeface(Typeface.DEFAULT_BOLD);
        devTitle.setTextColor(homeColors.text);
        devTextCol.addView(devTitle, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView devDesc = new TextView(this);
        devDesc.setText("仅在网页顶栏显示「验证当前页」调试入口；仅本机内存生效，重启后默认关闭。");
        devDesc.setTextSize(12f);
        devDesc.setTextColor(homeColors.secondary);
        devDesc.setLineSpacing(dp(2), 1f);
        LinearLayout.LayoutParams devDescLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        devDescLp.topMargin = dp(4);
        devTextCol.addView(devDesc, devDescLp);

        LinearLayout.LayoutParams devTextLp = new LinearLayout.LayoutParams(
            0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        devTextLp.rightMargin = dp(12);
        devRow.addView(devTextCol, devTextLp);

        Switch devSwitch = new Switch(this);
        devSwitch.setChecked(developerModeEnabled);
        devSwitch.setContentDescription("切换开发者模式");
        devSwitch.setThumbTintList(android.content.res.ColorStateList.valueOf(homeColors.accent));
        devSwitch.setTrackTintList(android.content.res.ColorStateList.valueOf(homeColors.track));
        devSwitch.setOnCheckedChangeListener(new CompoundButton.OnCheckedChangeListener() {
            @Override
            public void onCheckedChanged(CompoundButton buttonView, boolean isChecked) {
                setDeveloperModeEnabled(isChecked);
            }
        });
        devRow.addView(devSwitch, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        panel.addView(devRow, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        Button updateButton = makeButton("检查更新", 13f);
        updateButton.setContentDescription("检查应用更新");
        styleButton(updateButton, homeColors.primaryButtonBg, homeColors.primaryButtonText,
            homeColors.primaryButtonBg);
        updateButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (destroying || isFinishing() || isDestroyed()) return;
                AppUpdater.check(MainActivity.this, homeColors);
            }
        });
        LinearLayout.LayoutParams updateLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, dp(40));
        updateLp.topMargin = dp(14);
        panel.addView(updateButton, updateLp);

        View footerDivider = new View(this);
        footerDivider.setBackgroundColor(homeColors.border);
        LinearLayout.LayoutParams footerDividerLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, dp(1));
        footerDividerLp.topMargin = dp(14);
        footerDividerLp.bottomMargin = dp(12);
        panel.addView(footerDivider, footerDividerLp);

        LinearLayout guideRow = new LinearLayout(this);
        guideRow.setOrientation(LinearLayout.HORIZONTAL);
        guideRow.setBaselineAligned(false);

        Button guideButton = makeButton("使用指南", 12.5f);
        guideButton.setContentDescription("使用指南");
        styleButton(guideButton, homeColors.surfaceSubtle, homeColors.text, homeColors.border);
        guideButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (destroying || isFinishing() || isDestroyed()) return;
                AlertDialog dialog = settingsDialogRef[0];
                if (dialog != null && dialog.isShowing()) {
                    dialog.dismiss();
                }
                WelcomeGuide.show(MainActivity.this, homeColors);
            }
        });
        LinearLayout.LayoutParams guideLp = new LinearLayout.LayoutParams(0, dp(38), 1f);
        guideRow.addView(guideButton, guideLp);

        Button aboutButton = makeButton("关于齐取", 12.5f);
        aboutButton.setContentDescription("关于齐取");
        styleButton(aboutButton, homeColors.surfaceSubtle, homeColors.text, homeColors.border);
        aboutButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (destroying || isFinishing() || isDestroyed()) return;
                AlertDialog dialog = settingsDialogRef[0];
                if (dialog != null && dialog.isShowing()) {
                    dialog.dismiss();
                }
                WelcomeGuide.about(MainActivity.this, homeColors);
            }
        });
        LinearLayout.LayoutParams aboutLp = new LinearLayout.LayoutParams(0, dp(38), 1f);
        aboutLp.leftMargin = dp(8);
        guideRow.addView(aboutButton, aboutLp);

        LinearLayout.LayoutParams guideRowLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        guideRowLp.topMargin = 0;
        guideRowLp.bottomMargin = dp(2);
        panel.addView(guideRow, guideRowLp);

        // 小屏可滚动容器，避免主题预览与开发者模式在矮屏幕上被挤出。
        final ScrollView settingsScroll = new ScrollView(this);
        settingsScroll.setFillViewport(true);
        settingsScroll.setVerticalScrollBarEnabled(true);
        settingsScroll.setBackgroundColor(homeColors.card);
        settingsScroll.addView(panel, new ScrollView.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        final AlertDialog settingsDialog = new AlertDialog.Builder(MainActivity.this,
            homeColors.night ? android.R.style.Theme_Material_Dialog_Alert
                : android.R.style.Theme_Material_Light_Dialog_Alert)
            .setTitle("设置")
            .setView(settingsScroll)
            .setNegativeButton("取消", null)
            .setPositiveButton("完成", null)
            .create();
        settingsDialogRef[0] = settingsDialog;
        settingsDialog.show();
        styleAlertDialog(settingsDialog, false);
        Window settingsWindow = settingsDialog.getWindow();
        if (settingsWindow != null) {
            int screenW = getResources().getDisplayMetrics().widthPixels;
            int screenH = getResources().getDisplayMetrics().heightPixels;
            int width = Math.min(dp(520), Math.max(dp(260), screenW - dp(24)));
            int height = Math.min(dp(760), Math.max(dp(220), Math.round(screenH * 0.88f)));
            settingsWindow.setLayout(width, height);
        }
        final Button doneButton = settingsDialog.getButton(DialogInterface.BUTTON_POSITIVE);
        if (doneButton != null) {
            doneButton.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    int selectedThemeId = HomeTheme.normalizeThemeId(pendingThemeId[0]);
                    int selectedModeId = HomeTheme.normalizeThemeMode(pendingModeId[0]);
                    int selectedLayoutId = HomeLayout.normalizeLayout(pendingLayoutId[0]);
                    boolean themeChanged = selectedThemeId != homeThemeId || selectedModeId != homeThemeMode;
                    boolean layoutChanged = selectedLayoutId != layoutMode;
                    if (!themeChanged && !layoutChanged) {
                        settingsDialog.dismiss();
                        return;
                    }
                    if (!canSwitchHomeThemeNow()) {
                        Toast.makeText(MainActivity.this,
                            "当前有同步任务进行中，请空闲后再应用主题、外观与布局模式。",
                            Toast.LENGTH_SHORT).show();
                        return;
                    }
                    settingsDialog.dismiss();
                    applyHomeAppearanceSelection(selectedThemeId, selectedModeId, selectedLayoutId);
                }
            });
        }
        final Button cancelButton = settingsDialog.getButton(DialogInterface.BUTTON_NEGATIVE);
        if (cancelButton != null) {
            cancelButton.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    // 取消只关闭对话框，不写入独立私有偏好，也不改变当前主题/模式。
                    settingsDialog.dismiss();
                }
            });
        }
    }

    /** 重绘布局模式两段胶囊；仅更新待应用值，按「完成」后与主题设置共同应用。 */
    private void renderSettingsLayoutControls(final LinearLayout layoutPill, final int[] pendingLayoutId) {
        if (layoutPill == null || pendingLayoutId == null) return;
        layoutPill.removeAllViews();
        final int[] layouts = {HomeLayout.LAYOUT_COMPACT, HomeLayout.LAYOUT_SPREAD};
        for (int i = 0; i < layouts.length; i++) {
            final int layoutId = layouts[i];
            final boolean selected = HomeLayout.normalizeLayout(pendingLayoutId[0]) == layoutId;
            String label = HomeLayout.layoutLabel(layoutId);
            TextView segment = new TextView(this);
            segment.setText(label);
            segment.setTextSize(12.5f);
            segment.setTypeface(selected ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
            segment.setGravity(Gravity.CENTER);
            segment.setSingleLine(true);
            segment.setEllipsize(TextUtils.TruncateAt.END);
            segment.setTextColor(selected ? homeColors.primaryButtonText : homeColors.secondary);
            if (selected) {
                segment.setBackground(roundedBg(homeColors.primaryButtonBg, dp(18), homeColors.accent, dp(1)));
            } else {
                segment.setBackground(roundedBg(Color.TRANSPARENT, dp(18), 0, 0));
            }
            segment.setSelected(selected);
            segment.setClickable(true);
            segment.setFocusable(true);
            segment.setContentDescription("布局模式：" + label + (selected ? "，已选中" : "，未选中"));
            segment.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    if (HomeLayout.normalizeLayout(pendingLayoutId[0]) != layoutId) {
                        pendingLayoutId[0] = layoutId;
                        renderSettingsLayoutControls(layoutPill, pendingLayoutId);
                    }
                }
            });
            LinearLayout.LayoutParams segLp = new LinearLayout.LayoutParams(0, dp(36), 1f);
            if (i > 0) segLp.leftMargin = dp(2);
            layoutPill.addView(segment, segLp);
        }
    }

    /** 重绘顶部 3 段胶囊与下排 3 张等宽竖卡；预览按待应用模式即时解析。 */
    private void renderSettingsThemeControls(final LinearLayout modePill, final LinearLayout cardsRow,
                                             final int[] pendingThemeId, final int[] pendingModeId) {
        if (modePill == null || cardsRow == null || pendingThemeId == null || pendingModeId == null) return;
        modePill.removeAllViews();
        cardsRow.removeAllViews();
        final int[] modes = {HomeTheme.MODE_SYSTEM, HomeTheme.MODE_LIGHT, HomeTheme.MODE_DARK};
        for (int i = 0; i < modes.length; i++) {
            final int modeId = modes[i];
            final boolean selected = HomeTheme.normalizeThemeMode(pendingModeId[0]) == modeId;
            String label = HomeTheme.modeLabel(modeId);
            TextView segment = new TextView(this);
            segment.setText(label);
            segment.setTextSize(12.5f);
            segment.setTypeface(selected ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
            segment.setGravity(Gravity.CENTER);
            segment.setSingleLine(true);
            segment.setEllipsize(TextUtils.TruncateAt.END);
            segment.setTextColor(selected ? homeColors.primaryButtonText : homeColors.secondary);
            if (selected) {
                segment.setBackground(roundedBg(homeColors.primaryButtonBg, dp(18), homeColors.accent, dp(1)));
            } else {
                segment.setBackground(roundedBg(Color.TRANSPARENT, dp(18), 0, 0));
            }
            segment.setSelected(selected);
            segment.setClickable(true);
            segment.setFocusable(true);
            segment.setContentDescription("外观模式：" + label + (selected ? "，已选中" : "，未选中"));
            segment.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    if (HomeTheme.normalizeThemeMode(pendingModeId[0]) != modeId) {
                        pendingModeId[0] = modeId;
                        renderSettingsThemeControls(modePill, cardsRow, pendingThemeId, pendingModeId);
                    }
                }
            });
            LinearLayout.LayoutParams segLp = new LinearLayout.LayoutParams(0, dp(34), 1f);
            if (i > 0) segLp.leftMargin = dp(2);
            modePill.addView(segment, segLp);
        }

        int[] order = HomeTheme.themeOrder();
        for (int i = 0; i < order.length; i++) {
            final int themeId = order[i];
            final boolean selected = HomeTheme.normalizeThemeId(pendingThemeId[0]) == themeId;
            View card = buildThemePreviewCard(themeId, selected, pendingModeId[0]);
            card.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    if (HomeTheme.normalizeThemeId(pendingThemeId[0]) != themeId) {
                        pendingThemeId[0] = themeId;
                        renderSettingsThemeControls(modePill, cardsRow, pendingThemeId, pendingModeId);
                    }
                }
            });
            LinearLayout.LayoutParams cardLp = new LinearLayout.LayoutParams(0, dp(172), 1f);
            if (i > 0) cardLp.leftMargin = dp(6);
            cardsRow.addView(card, cardLp);
        }
    }

    /** 单张竖卡：当前模式解析的三色渐变底 + 微缩卡片/官方徽标/主按钮实景 + 选中描边与勾标。 */
    private View buildThemePreviewCard(final int themeId, boolean selected, int modeId) {
        final HomeTheme.Theme theme = HomeTheme.getTheme(themeId);
        final HomeTheme.Colors preview = HomeTheme.colors(this, themeId, modeId);
        FrameLayout card = new FrameLayout(this);
        GradientDrawable gradient = new GradientDrawable(GradientDrawable.Orientation.TL_BR,
            new int[]{preview.gradientStart, preview.gradientMid, preview.gradientEnd});
        gradient.setShape(GradientDrawable.RECTANGLE);
        gradient.setCornerRadius(dp(16));
        gradient.setStroke(dp(selected ? 2 : 1), selected ? preview.accent : preview.border);
        card.setBackground(gradient);
        card.setClickable(true);
        card.setFocusable(true);
        card.setSelected(selected);
        String effectiveLabel = modeId == HomeTheme.MODE_SYSTEM
            ? HomeTheme.modeLabel(modeId) + "（" + (preview.night ? "深色" : "浅色") + "）"
            : HomeTheme.modeLabel(modeId);
        card.setContentDescription("首页主题预览：" + theme.name + "，" + effectiveLabel
            + (selected ? "，已选中" : "，未选中"));
        card.setElevation(dp(selected ? 3 : 1));

        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(dp(6), dp(6), dp(6), dp(6));
        content.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);

        // 微缩卡片实景：卡片底色 + 官方徽标（白字深底）+ 主/次文字色。
        LinearLayout miniCard = new LinearLayout(this);
        miniCard.setOrientation(LinearLayout.VERTICAL);
        miniCard.setBackground(roundedBg(preview.card, dp(8), preview.border, dp(1)));
        miniCard.setPadding(dp(5), dp(5), dp(5), dp(5));
        miniCard.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);

        LinearLayout miniHead = new LinearLayout(this);
        miniHead.setOrientation(LinearLayout.HORIZONTAL);
        miniHead.setGravity(Gravity.CENTER_VERTICAL);
        miniHead.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);

        TextView dot = new TextView(this);
        dot.setBackground(roundedBg(preview.accent, dp(3), 0, 0));
        miniHead.addView(dot, new LinearLayout.LayoutParams(dp(6), dp(6)));

        TextView appName = new TextView(this);
        appName.setText("齐取");
        appName.setTextSize(8f);
        appName.setTypeface(Typeface.DEFAULT_BOLD);
        appName.setTextColor(preview.text);
        appName.setSingleLine(true);
        LinearLayout.LayoutParams appLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        appLp.leftMargin = dp(3);
        miniHead.addView(appName, appLp);

        TextView miniOfficial = new TextView(this);
        miniOfficial.setText("官方");
        miniOfficial.setTextSize(6.5f);
        miniOfficial.setTypeface(Typeface.DEFAULT_BOLD);
        miniOfficial.setTextColor(Color.WHITE);
        miniOfficial.setGravity(Gravity.CENTER);
        miniOfficial.setPadding(dp(3), dp(1), dp(3), dp(1));
        miniOfficial.setBackground(roundedBg(preview.officialBg, dp(5), 0, 0));
        miniHead.addView(miniOfficial, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        miniCard.addView(miniHead, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView miniLine = new TextView(this);
        miniLine.setText("卡片 · 已启用");
        miniLine.setTextSize(7.5f);
        miniLine.setTextColor(preview.secondary);
        miniLine.setSingleLine(true);
        miniLine.setEllipsize(TextUtils.TruncateAt.END);
        LinearLayout.LayoutParams lineLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lineLp.topMargin = dp(3);
        miniCard.addView(miniLine, lineLp);

        LinearLayout.LayoutParams miniLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        content.addView(miniCard, miniLp);

        // 主按钮实景：浅色按钮深字 / 深色按钮同样按给定底字色。
        TextView miniButton = new TextView(this);
        miniButton.setText("一键同步");
        miniButton.setTextSize(8.5f);
        miniButton.setTypeface(Typeface.DEFAULT_BOLD);
        miniButton.setGravity(Gravity.CENTER);
        miniButton.setTextColor(preview.primaryButtonText);
        miniButton.setBackground(roundedBg(preview.primaryButtonBg, dp(10), preview.primaryButtonBg, 0));
        miniButton.setSingleLine(true);
        miniButton.setEllipsize(TextUtils.TruncateAt.END);
        miniButton.setPadding(dp(4), dp(2), dp(4), dp(2));
        LinearLayout.LayoutParams miniBtnLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, dp(22));
        miniBtnLp.topMargin = dp(6);
        content.addView(miniButton, miniBtnLp);

        TextView name = new TextView(this);
        name.setText(theme.name);
        name.setTextSize(10.5f);
        name.setTypeface(Typeface.DEFAULT_BOLD);
        name.setTextColor(preview.text);
        name.setGravity(Gravity.CENTER);
        name.setSingleLine(true);
        name.setEllipsize(TextUtils.TruncateAt.END);
        LinearLayout.LayoutParams nameLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        nameLp.topMargin = dp(5);
        content.addView(name, nameLp);

        card.addView(content, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // 选中勾标：强调色圆底 + 高反差勾，仅选中可见。
        TextView check = new TextView(this);
        check.setText("✓");
        check.setTextSize(11f);
        check.setTypeface(Typeface.DEFAULT_BOLD);
        check.setTextColor(preview.accentText);
        check.setGravity(Gravity.CENTER);
        check.setBackground(roundedBg(preview.accent, dp(10), dp(1), preview.card));
        check.setVisibility(selected ? View.VISIBLE : View.INVISIBLE);
        check.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        FrameLayout.LayoutParams checkLp = new FrameLayout.LayoutParams(dp(20), dp(20),
            Gravity.TOP | Gravity.END);
        checkLp.topMargin = dp(4);
        checkLp.rightMargin = dp(4);
        card.addView(check, checkLp);
        return card;
    }

    /** 仅主应用首页空闲（非同步/非网页/无自动化任务）时允许切换主题/外观/布局模式。 */
    private boolean canSwitchHomeThemeNow() {
        return hasHomeDashboard()
            && !isDesktopWindow()
            && singleSitePlatformIndex() < 0
            && !destroying
            && !isFinishing()
            && !isDestroyed()
            && uiMode == UI_MODE_DASHBOARD
            && !automationActive()
            && !awaitingPddSyncResult
            && !extraSequenceRunning
            && !awaitingExtraSlotResult;
    }

    /** 兼容旧调用：仅切换主题，外观与布局保持当前已应用值。 */
    private void applyHomeThemeSelection(int themeId) {
        applyHomeAppearanceSelection(themeId, homeThemeMode, layoutMode);
    }

    /** 兼容旧调用：仅切换主题与外观，布局保持当前已应用值。 */
    private void applyHomeThemeSelection(int themeId, int modeId) {
        applyHomeAppearanceSelection(themeId, modeId, layoutMode);
    }

    /**
     * 共同应用主题、外观与布局：主题/外观写入 HomeTheme 偏好，布局仅写入独立 HomeLayout 偏好，
     * 随后 recreate；既有结果、当前分散页与模块管理请求由状态恢复逻辑保留。
     */
    private void applyHomeAppearanceSelection(int themeId, int modeId, int layoutId) {
        if (!canSwitchHomeThemeNow()) return;
        int safeThemeId = HomeTheme.normalizeThemeId(themeId);
        int safeModeId = HomeTheme.normalizeThemeMode(modeId);
        int safeLayoutId = HomeLayout.normalizeLayout(layoutId);
        boolean themeChanged = safeThemeId != homeThemeId || safeModeId != homeThemeMode;
        boolean layoutChanged = safeLayoutId != layoutMode;
        if (!themeChanged && !layoutChanged) return;
        if (themeChanged) {
            HomeTheme.saveThemeSelection(this, safeThemeId, safeModeId);
        }
        if (layoutChanged) {
            HomeLayout.saveLayoutMode(this, safeLayoutId);
        }
        homeThemeId = safeThemeId;
        homeThemeMode = safeModeId;
        layoutMode = safeLayoutId;
        homeTheme = HomeTheme.getTheme(safeThemeId);
        homeColors = HomeTheme.colors(this, safeThemeId, safeModeId);
        recreate();
    }

    /** 展示跟随当前主题/明暗的原生对话框；删除/清除类操作以危险色高亮确认按钮。 */
    private AlertDialog showThemedAlert(AlertDialog.Builder builder, boolean destructive) {
        AlertDialog dialog = builder.create();
        dialog.show();
        styleAlertDialog(dialog, destructive);
        return dialog;
    }

    private void styleAlertDialog(AlertDialog dialog, boolean destructive) {
        if (dialog == null) return;
        Window window = dialog.getWindow();
        if (window != null) {
            window.setBackgroundDrawable(roundedBg(homeColors.card, dp(18), homeColors.border, dp(1)));
        }
        View messageView = dialog.findViewById(android.R.id.message);
        if (messageView instanceof TextView) {
            ((TextView) messageView).setTextColor(homeColors.secondary);
            ((TextView) messageView).setLineSpacing(dp(2), 1f);
        }
        styleDialogAction(dialog.getButton(DialogInterface.BUTTON_POSITIVE),
            destructive ? homeColors.dangerSoft : homeColors.primaryButtonBg,
            destructive ? homeColors.danger : homeColors.primaryButtonText,
            destructive ? homeColors.danger : homeColors.primaryButtonBg);
        styleDialogAction(dialog.getButton(DialogInterface.BUTTON_NEGATIVE),
            0, homeColors.secondary, 0);
        styleDialogAction(dialog.getButton(DialogInterface.BUTTON_NEUTRAL),
            0, destructive ? homeColors.warn : homeColors.accent, 0);
    }

    private void styleDialogAction(Button button, int bgColor, int textColor, int strokeColor) {
        if (button == null) return;
        button.setAllCaps(false);
        button.setTypeface(Typeface.DEFAULT_BOLD);
        button.setTextColor(textColor);
        if (bgColor != 0) {
            button.setBackground(new android.graphics.drawable.RippleDrawable(
                android.content.res.ColorStateList.valueOf(homeColors.ripple),
                roundedBg(bgColor, dp(12), strokeColor, dp(1)), null));
            button.setPadding(dp(14), dp(4), dp(14), dp(4));
        } else {
            button.setBackground(null);
        }
    }

    private void openModuleManager() {
        if (!hasHomeDashboard() || destroying || isFinishing()) return;
        if (!isModuleEditingAllowed()) {
            Toast.makeText(this, "同步进行中，暂不能修改模块配置。", Toast.LENGTH_SHORT).show();
            return;
        }
        if (isSpreadLayoutActive()) {
            selectSpreadPage(SPREAD_PAGE_MODULES);
            return;
        }
        if (moduleManager != null) {
            try { moduleManager.dismiss(); } catch (Throwable ignored) { /* ignore */ }
            moduleManager = null;
        }
        moduleManager = new ModuleManager(this);
        moduleManager.show();
    }

    boolean isModuleEditingAllowed() {
        return hasHomeDashboard() && !destroying && !isFinishing()
            && uiMode != UI_MODE_SYNCING && !automationActive();
    }

    boolean isActivityResumed() {
        return activityResumed && !destroying && !isFinishing() && !isDestroyed();
    }

    void requestModuleManagerResume() {
        if (hasHomeDashboard() && !destroying && !isFinishing()) {
            restoreModuleManagerOnResume = true;
        }
    }

    void onSlotStatusUpdated(String key, String summary) {
        if (key == null || key.isEmpty()) return;
        String clean = sanitizeUiField(summary == null ? "" : SlotLauncher.sanitizeSummary(summary), 120);
        if (!clean.isEmpty()) {
            homeSlotStatuses.put(key, clean);
        }
        if (homeResultStoreReady) {
            try {
                applySlotStatusFromModuleManager(key, summary);
            } catch (Throwable ignored) { /* 持久化异常不影响界面状态 */ }
        }
        refreshHomeModulesUi();
    }

    void onSlotRemoved(String key) {
        if (key == null || key.isEmpty()) return;
        homeSlotStatuses.remove(key);
        if (homeResultStoreReady) {
            try {
                if (prunePersistedHomeResultsFromModules(true)) {
                    rebuildResultBlocksFromHomeEntries();
                }
            } catch (Throwable ignored) { /* 异常不崩溃 */ }
        }
    }

    void refreshHomeModulesUi() {
        if (!hasHomeDashboard()) return;
        // 首页不实例化模块卡片/数量徽标；模块管理弹窗负责登录、同步、导入导出、增删启停。
        if (homeModulesSectionView != null) homeModulesSectionView.setVisibility(View.GONE);
        if (homeCustomModulesContainer != null) {
            homeCustomModulesContainer.removeAllViews();
            homeCustomModulesContainer.setVisibility(View.GONE);
        }
        if (platformStateViews != null) {
            for (int i = 0; i < platformStateViews.length; i++) platformStateViews[i] = null;
        }
        if (summaryDotViews != null) {
            for (int i = 0; i < summaryDotViews.length; i++) summaryDotViews[i] = null;
        }
        if (checkButton != null && !isDesktopWindow() && singleSitePlatformIndex() < 0) {
            checkButton.setText("一键同步");
        }
        if (homeResultStoreReady) {
            try {
                if (prunePersistedHomeResultsFromModules(false)) {
                    rebuildResultBlocksFromHomeEntries();
                }
            } catch (Throwable ignored) { /* 异常不崩溃 */ }
        }
    }

    /* ------------------------------ 首页摘要持久化接入 ------------------------------ */

    private boolean isHomeResultContext() {
        if (!hasHomeDashboard() || isDesktopWindow() || singleSitePlatformIndex() >= 0) return false;
        try {
            return HomeResultStore.isMainProcess(getApplicationContext());
        } catch (Throwable ignored) {
            return false;
        }
    }

    private boolean canPersistHomeResults() {
        return homeResultStoreReady && isHomeResultContext();
    }

    private void initializeHomeResults(boolean restoredFromBundle) {
        if (!isHomeResultContext()) return;
        boolean changed = false;
        try {
            ArrayList<HomeResultStore.Entry> loaded = new ArrayList<HomeResultStore.Entry>(
                HomeResultStore.load(getApplicationContext()));
            homeResultEntries.clear();
            for (int i = 0; i < loaded.size(); i++) {
                HomeResultStore.Entry entry = loaded.get(i);
                if (entry != null) homeResultEntries.put(entry.key, entry);
            }
            homeResultStoreReady = true;
            changed = prunePersistedHomeResultsFromModules(true);
        } catch (Throwable ignored) {
            homeResultEntries.clear();
            homeResultStoreReady = true;
            changed = false;
        }
        if (!restoredFromBundle || changed) {
            rebuildResultBlocksFromHomeEntries();
        }
    }

    private HashSet<String> collectValidHomeResultKeys() {
        HashSet<String> validKeys = new HashSet<String>();
        Context app = getApplicationContext();
        for (int i = 0; i < PLATFORMS.length; i++) {
            try {
                if (ModuleStore.isMainSyncEnabled(app, PLATFORMS[i])) {
                    validKeys.add(HomeResultStore.mainKey(PLATFORMS[i]));
                }
            } catch (Throwable ignored) {
                /* 读取异常按无效处理，不保留旧摘要 */
            }
        }
        for (int slot = 1; slot <= 8; slot++) {
            try {
                SlotLauncher.SlotTarget target = SlotLauncher.externalTarget(app, slot);
                if (target != null && target.enabled && target.moduleId != null
                    && !target.moduleId.isEmpty()) {
                    validKeys.add(HomeResultStore.externalKey(slot, target.moduleId));
                }
            } catch (Throwable ignored) { /* ignore broken slot */ }
        }
        for (int slot = 1; slot <= 8; slot++) {
            try {
                SlotLauncher.SlotTarget target = SlotLauncher.builtinTarget(app, slot);
                if (target != null && target.enabled && target.platform != null
                    && !target.platform.isEmpty()) {
                    validKeys.add(HomeResultStore.builtinKey(slot, target.platform));
                }
            } catch (Throwable ignored) { /* ignore broken slot */ }
        }
        return validKeys;
    }

    private boolean prunePersistedHomeResultsFromModules(boolean cleanEvenIfUnchanged) {
        if (!isHomeResultContext()) return false;
        HashSet<String> validKeys = collectValidHomeResultKeys();
        boolean changed = false;
        ArrayList<String> keys = new ArrayList<String>(homeResultEntries.keySet());
        for (int i = 0; i < keys.size(); i++) {
            if (!validKeys.contains(keys.get(i))) {
                homeResultEntries.remove(keys.get(i));
                changed = true;
            }
        }
        boolean hadEntries = !homeResultEntries.isEmpty();
        if (changed || (cleanEvenIfUnchanged && hadEntries)) {
            try {
                HomeResultStore.retainOnly(getApplicationContext(), validKeys);
            } catch (Throwable ignored) { /* 异常不崩溃 */ }
        }
        return changed;
    }

    private void rebuildResultBlocksFromHomeEntries() {
        if (!hasHomeDashboard()) return;
        resultBlocks.clear();
        ArrayList<HomeResultStore.Entry> entries =
            new ArrayList<HomeResultStore.Entry>(homeResultEntries.values());
        for (int e = 0; e < entries.size(); e++) {
            HomeResultStore.Entry entry = entries.get(e);
            if (entry == null) continue;
            for (int s = 0; s < entry.summaries.size() && resultBlocks.size() < MAX_RESULT_BLOCKS; s++) {
                String block = entry.summaries.get(s);
                if (block == null || block.trim().isEmpty()) continue;
                resultBlocks.addLast(entry.stale ? addStaleMarker(block) : block);
            }
        }
        renderResults();
    }

    private static String addStaleMarker(String block) {
        String safe = block == null ? "" : block.trim();
        if (safe.isEmpty()) return "";
        int nl = safe.indexOf('\n');
        if (nl > 0 && safe.startsWith("【") && safe.substring(0, nl).endsWith("】")) {
            return safe.substring(0, nl) + "\n" + HomeResultStore.STALE_MARKER + safe.substring(nl);
        }
        return HomeResultStore.STALE_MARKER + "\n" + safe;
    }

    private void resetVisibleResultsForSyncStart() {
        if (canPersistHomeResults()) {
            rebuildResultBlocksFromHomeEntries();
        } else {
            resultBlocks.clear();
            renderResults();
        }
    }

    private void removeHomeEntry(String key) {
        if (key == null || !canPersistHomeResults()) return;
        homeResultEntries.remove(key);
        try {
            HomeResultStore.removeEntry(getApplicationContext(), key);
        } catch (Throwable ignored) { /* 异常不崩溃 */ }
        rebuildResultBlocksFromHomeEntries();
    }

    private void markHomeEntryStale(String key) {
        if (key == null || !canPersistHomeResults()) return;
        try {
            if (!collectValidHomeResultKeys().contains(key)) {
                removeHomeEntry(key);
                return;
            }
            HomeResultStore.Entry current = homeResultEntries.get(key);
            if (current == null) {
                boolean existedOnDisk = false;
                try {
                    existedOnDisk = HomeResultStore.markStale(getApplicationContext(), key);
                } catch (Throwable ignored) { /* ignore */ }
                if (existedOnDisk) {
                    ArrayList<HomeResultStore.Entry> loaded = new ArrayList<HomeResultStore.Entry>(
                        HomeResultStore.load(getApplicationContext()));
                    if (!loaded.isEmpty()) {
                        homeResultEntries.clear();
                        for (int i = 0; i < loaded.size(); i++) {
                            HomeResultStore.Entry item = loaded.get(i);
                            if (item != null) homeResultEntries.put(item.key, item);
                        }
                    }
                }
                rebuildResultBlocksFromHomeEntries();
                return;
            }
            HomeResultStore.Entry stale = current.withStale(true);
            if (stale != null) homeResultEntries.put(key, stale);
            try {
                HomeResultStore.markStale(getApplicationContext(), key);
            } catch (Throwable ignored) { /* 内存仍标明旧 */ }
            rebuildResultBlocksFromHomeEntries();
        } catch (Throwable ignored) {
            /* 异常不崩溃 */
        }
    }

    private void commitMainPlatformSuccess(int idx, List<String> rawSummaries) {
        if (idx < 0 || idx >= PLATFORMS.length || !canPersistHomeResults()) return;
        String platform = PLATFORMS[idx];
        String key = HomeResultStore.mainKey(platform);
        try {
            if (!collectValidHomeResultKeys().contains(key)) {
                removeHomeEntry(key);
                return;
            }
        } catch (Throwable ignored) {
            removeHomeEntry(key);
            return;
        }
        HomeResultStore.Entry entry = HomeResultStore.createEntry(key, platform,
            HomeResultStore.mainAccount(), PLATFORM_LABELS[idx], false, rawSummaries);
        if (entry == null) {
            markHomeEntryStale(key);
            return;
        }
        homeResultEntries.put(key, entry);
        try {
            HomeResultStore.putEntry(getApplicationContext(), entry);
        } catch (Throwable ignored) { /* 内存仍展示新结果 */ }
        rebuildResultBlocksFromHomeEntries();
    }

    private void clearMainPlatformEntry(int idx) {
        if (idx < 0 || idx >= PLATFORMS.length || !canPersistHomeResults()) return;
        removeHomeEntry(HomeResultStore.mainKey(PLATFORMS[idx]));
    }

    private void markMainPlatformStale(int idx) {
        if (idx < 0 || idx >= PLATFORMS.length || !canPersistHomeResults()) return;
        markHomeEntryStale(HomeResultStore.mainKey(PLATFORMS[idx]));
    }

    private void markEnabledHomeTargetsStale() {
        if (!canPersistHomeResults()) return;
        for (int i = 0; i < PLATFORMS.length; i++) {
            try {
                if (ModuleStore.isMainSyncEnabled(getApplicationContext(), PLATFORMS[i])) {
                    markMainPlatformStale(i);
                }
            } catch (Throwable ignored) { /* ignore */ }
        }
        try {
            ArrayList<SlotLauncher.SlotTarget> targets =
                SlotLauncher.enabledTargets(getApplicationContext());
            for (int i = 0; i < targets.size(); i++) {
                markHomeEntryStale(homeResultKeyForSlot(targets.get(i)));
            }
        } catch (Throwable ignored) { /* ignore */ }
    }

    private static String homeResultKeyForSlot(SlotLauncher.SlotTarget target) {
        if (target == null) return null;
        if (target.kind == SlotLauncher.KIND_EXTERNAL) {
            if (target.moduleId == null || target.moduleId.isEmpty()) return null;
            return HomeResultStore.externalKey(target.slot, target.moduleId);
        }
        if (target.kind == SlotLauncher.KIND_BUILTIN) {
            if (target.platform == null || target.platform.isEmpty()) return null;
            return HomeResultStore.builtinKey(target.slot, target.platform);
        }
        return null;
    }

    private void applySlotSyncOutcome(SlotLauncher.SlotTarget target, boolean stopped, String summary) {
        if (!canPersistHomeResults() || target == null) return;
        String key = homeResultKeyForSlot(target);
        if (key == null) return;
        String cleanSummary = SlotLauncher.sanitizeSummary(summary == null ? "" : summary);
        int outcome = stopped ? HomeResultStore.OUTCOME_FAILED
            : HomeResultStore.classifySlotSummary(target.kind, cleanSummary);
        applySlotOutcome(target, key, outcome, cleanSummary);
    }

    private void applySlotStatusFromModuleManager(String key, String summary) {
        if (!canPersistHomeResults() || key == null || key.length() < 2) return;
        int kind;
        int slot;
        char prefix = key.charAt(0);
        if (prefix == 'E') {
            kind = SlotLauncher.KIND_EXTERNAL;
        } else if (prefix == 'B') {
            kind = SlotLauncher.KIND_BUILTIN;
        } else {
            return;
        }
        slot = parseSingleSlot(key.substring(1));
        if (slot < 1 || slot > 8) return;
        SlotLauncher.SlotTarget target;
        try {
            target = kind == SlotLauncher.KIND_EXTERNAL
                ? SlotLauncher.externalTarget(getApplicationContext(), slot)
                : SlotLauncher.builtinTarget(getApplicationContext(), slot);
        } catch (Throwable ignored) {
            return;
        }
        if (target == null) return;
        String targetKey = homeResultKeyForSlot(target);
        if (targetKey == null) return;
        String cleanSummary = SlotLauncher.sanitizeSummary(summary == null ? "" : summary);
        int outcome = HomeResultStore.classifySlotSummary(target.kind, cleanSummary);
        applySlotOutcome(target, targetKey, outcome, cleanSummary);
    }

    private static int parseSingleSlot(String text) {
        if (text == null || text.length() != 1) return -1;
        char ch = text.charAt(0);
        if (ch < '1' || ch > '8') return -1;
        return ch - '0';
    }

    private void applySlotOutcome(SlotLauncher.SlotTarget target, String key, int outcome,
                                  String cleanSummary) {
        if (!canPersistHomeResults() || target == null || key == null) return;
        if (outcome == HomeResultStore.OUTCOME_CLEAR) {
            removeHomeEntry(key);
            return;
        }
        if (outcome == HomeResultStore.OUTCOME_IGNORE) return;
        if (outcome == HomeResultStore.OUTCOME_SUCCESS) {
            try {
                if (!collectValidHomeResultKeys().contains(key)) {
                    removeHomeEntry(key);
                    return;
                }
            } catch (Throwable ignored) {
                removeHomeEntry(key);
                return;
            }
            String block = SlotLauncher.formatResultBlock(target, cleanSummary);
            ArrayList<String> summaries = new ArrayList<String>();
            summaries.add(block);
            String platform;
            String account;
            if (target.kind == SlotLauncher.KIND_EXTERNAL) {
                platform = "external";
                account = HomeResultStore.externalAccount(target.slot, target.moduleId);
            } else {
                platform = target.platform;
                account = HomeResultStore.builtinAccount(target.slot);
            }
            HomeResultStore.Entry entry = HomeResultStore.createEntry(key, platform,
                account, target.label, false, summaries);
            if (entry == null) {
                markHomeEntryStale(key);
                return;
            }
            homeResultEntries.put(key, entry);
            try {
                HomeResultStore.putEntry(getApplicationContext(), entry);
            } catch (Throwable ignored) { /* 内存仍展示新结果 */ }
            rebuildResultBlocksFromHomeEntries();
            return;
        }
        if (outcome == HomeResultStore.OUTCOME_EMPTY) {
            removeHomeEntry(key);
            return;
        }
        markHomeEntryStale(key);
    }

    private void clearAllHomeResults() {
        if (!isHomeResultContext()) return;
        homeResultEntries.clear();
        try {
            HomeResultStore.clear(getApplicationContext());
        } catch (Throwable ignored) { /* 异常不崩溃 */ }
        homeResultStoreReady = true;
        rebuildResultBlocksFromHomeEntries();
    }

    // 旧首页模块卡片双列排布仅保留旧静态契约，不再被任何首页流程调用。
    @SuppressWarnings("unused")
    private void layoutLegacyHomeModuleCardsForContract(ArrayList<View> cards, LinearLayout container) {
        if (cards == null || container == null) return;
        boolean twoCol = getResources().getConfiguration().screenWidthDp >= 540;
        if (!twoCol) {
            for (int i = 0; i < cards.size(); i++) {
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                if (i > 0) lp.topMargin = dp(8);
                container.addView(cards.get(i), lp);
            }
        } else {
            for (int i = 0; i < cards.size(); i += 2) {
                LinearLayout row = new LinearLayout(this);
                row.setOrientation(LinearLayout.HORIZONTAL);
                boolean hasRight = (i + 1 < cards.size());
                int leftHeight = hasRight ? ViewGroup.LayoutParams.MATCH_PARENT : ViewGroup.LayoutParams.WRAP_CONTENT;
                row.addView(cards.get(i), new LinearLayout.LayoutParams(0, leftHeight, 1f));
                if (hasRight) {
                    LinearLayout.LayoutParams rightLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f);
                    rightLp.leftMargin = dp(8);
                    row.addView(cards.get(i + 1), rightLp);
                } else {
                    View spacer = new View(this);
                    LinearLayout.LayoutParams spLp = new LinearLayout.LayoutParams(0, 0, 1f);
                    spLp.leftMargin = dp(8);
                    row.addView(spacer, spLp);
                }
                LinearLayout.LayoutParams rowLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                if (i > 0) rowLp.topMargin = dp(8);
                container.addView(row, rowLp);
            }
        }
    }
    private View buildUnifiedModuleCard(final String title, final boolean enabled, final boolean broken,
                                        final boolean hasRuleOverride, final boolean isOfficial,
                                        String statusText, int statusColor,
                                        int mainPlatformIdx, TextView unusedA, TextView unusedB,
                                        View.OnClickListener onToggle,
                                        View.OnClickListener onOpen,
                                        View.OnClickListener onSync,
                                        View.OnClickListener onDelete) {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(themedCardBackground(14));
        applyThemedCardDepth(card);
        card.setPadding(dp(12), dp(11), dp(12), dp(10));

        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);

        TextView dot = new TextView(this);
        int dotColor = broken ? homeColors.danger : (enabled
            ? (statusColor == COLOR_SECONDARY ? themedPrimary(COLOR_PRIMARY) : displaySemantic(statusColor))
            : themedBorder(COLOR_BORDER));
        dot.setBackground(roundedBg(dotColor, dp(4), 0, 0));
        LinearLayout.LayoutParams dotLp = new LinearLayout.LayoutParams(dp(7), dp(7));
        dotLp.rightMargin = dp(6);
        header.addView(dot, dotLp);

        TextView nameTv = new TextView(this);
        nameTv.setText(title);
        nameTv.setTextSize(14.5f);
        nameTv.setTypeface(Typeface.DEFAULT_BOLD);
        nameTv.setTextColor(themedText(COLOR_TEXT));
        nameTv.setSingleLine(true);
        nameTv.setEllipsize(TextUtils.TruncateAt.END);
        header.addView(nameTv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        if (isOfficial) {
            TextView officialTv = new TextView(this);
            officialTv.setText("官方");
            officialTv.setTextSize(10f);
            officialTv.setTypeface(Typeface.DEFAULT_BOLD);
            officialTv.setTextColor(Color.WHITE);
            officialTv.setBackground(roundedBg(homeColors.officialBg, dp(8), 0, 0));
            officialTv.setPadding(dp(6), dp(2), dp(6), dp(2));
            LinearLayout.LayoutParams offLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            offLp.leftMargin = dp(5);
            header.addView(officialTv, offLp);
        }

        if (hasRuleOverride) {
            TextView overrideTv = new TextView(this);
            overrideTv.setText("已改规则");
            overrideTv.setTextSize(10f);
            overrideTv.setTypeface(Typeface.DEFAULT_BOLD);
            overrideTv.setTextColor(homeColors.warn);
            overrideTv.setBackground(roundedBg(homeColors.warnSoft, dp(8), 0, 0));
            overrideTv.setPadding(dp(6), dp(2), dp(6), dp(2));
            LinearLayout.LayoutParams ovLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            ovLp.leftMargin = dp(5);
            header.addView(overrideTv, ovLp);
        }

        TextView stateBadge = new TextView(this);
        if (broken) {
            stateBadge.setText("已损坏");
            stateBadge.setTextColor(homeColors.danger);
            stateBadge.setBackground(roundedBg(homeColors.dangerSoft, dp(8), 0, 0));
        } else if (enabled) {
            stateBadge.setText("已启用");
            stateBadge.setTextColor(themedPrimary(COLOR_PRIMARY));
            stateBadge.setBackground(roundedBg(themedPrimarySoft(COLOR_PRIMARY_SOFT), dp(8), 0, 0));
        } else {
            stateBadge.setText("已停用");
            stateBadge.setTextColor(themedSecondary(COLOR_SECONDARY));
            stateBadge.setBackground(roundedBg(themedTrack(COLOR_TRACK), dp(8), 0, 0));
        }
        stateBadge.setTextSize(10.5f);
        stateBadge.setTypeface(Typeface.DEFAULT_BOLD);
        stateBadge.setPadding(dp(7), dp(2), dp(7), dp(2));
        stateBadge.setClickable(!broken && onToggle != null);
        stateBadge.setFocusable(!broken && onToggle != null);
        stateBadge.setContentDescription("切换" + title + "启用状态");
        if (!broken && onToggle != null) {
            stateBadge.setOnClickListener(onToggle);
        }
        LinearLayout.LayoutParams sbLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        sbLp.leftMargin = dp(6);
        header.addView(stateBadge, sbLp);
        card.addView(header, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView infoTv = new TextView(this);
        infoTv.setText(statusText);
        infoTv.setTextSize(11.5f);
        infoTv.setTextColor(displaySemantic(statusColor));
        infoTv.setMaxLines(2);
        infoTv.setEllipsize(TextUtils.TruncateAt.END);
        LinearLayout.LayoutParams infoLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        infoLp.topMargin = dp(6);
        card.addView(infoTv, infoLp);

        if (mainPlatformIdx >= 0 && mainPlatformIdx < 3) {
            if (platformStateViews != null) platformStateViews[mainPlatformIdx] = infoTv;
            if (summaryDotViews != null) summaryDotViews[mainPlatformIdx] = dot;
        }

        LinearLayout btnRow = new LinearLayout(this);
        btnRow.setOrientation(LinearLayout.HORIZONTAL);

        Button openBtn = makeButton("打开", 12f);
        openBtn.setContentDescription("打开" + title);
        styleButton(openBtn, themedButtonSurface(COLOR_CARD), themedPrimary(COLOR_PRIMARY), themedButtonBorder(COLOR_BORDER));
        openBtn.setEnabled(!broken);
        if (broken) openBtn.setAlpha(0.45f);
        openBtn.setOnClickListener(onOpen);
        btnRow.addView(openBtn, new LinearLayout.LayoutParams(0, dp(34), 1f));

        Button syncBtn = makeButton("立即同步", 12f);
        syncBtn.setContentDescription("立即同步" + title);
        styleButton(syncBtn, homeColors.primaryButtonBg, homeColors.primaryButtonText, homeColors.primaryButtonBg);
        syncBtn.setEnabled(!broken);
        if (broken) syncBtn.setAlpha(0.45f);
        syncBtn.setOnClickListener(onSync);
        LinearLayout.LayoutParams syncLp = new LinearLayout.LayoutParams(0, dp(34), 1f);
        syncLp.leftMargin = dp(7);
        btnRow.addView(syncBtn, syncLp);

        Button delBtn = makeButton("删除", 12f);
        delBtn.setContentDescription("删除" + title);
        styleButton(delBtn, homeColors.dangerSoft, homeColors.danger, homeColors.danger);
        delBtn.setOnClickListener(onDelete);
        LinearLayout.LayoutParams delLp = new LinearLayout.LayoutParams(0, dp(34), 0.85f);
        delLp.leftMargin = dp(7);
        btnRow.addView(delBtn, delLp);

        LinearLayout.LayoutParams rowLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rowLp.topMargin = dp(9);
        card.addView(btnRow, rowLp);
        return card;
    }

    private void toggleMainModuleFromHome(String id, boolean next) {
        if (!isModuleEditingAllowed()) {
            Toast.makeText(this, "同步进行中，暂不能修改模块状态。", Toast.LENGTH_SHORT).show();
            return;
        }
        try {
            ModuleStore.setMainSyncEnabled(getApplicationContext(), id, next);
            refreshHomeModulesUi();
            updateStatus(next ? "已启用模块。" : "已停用模块（一键同步时将跳过）。");
        } catch (RuntimeException e) {
            Toast.makeText(this, "切换模块状态失败，请重试。", Toast.LENGTH_SHORT).show();
        }
    }

    private void toggleSlotFromHome(int kind, int slot, boolean next) {
        if (!isModuleEditingAllowed()) {
            Toast.makeText(this, "同步进行中，暂不能修改模块状态。", Toast.LENGTH_SHORT).show();
            return;
        }
        try {
            if (kind == SlotLauncher.KIND_EXTERNAL) {
                ExtraStore.setEnabled(getApplicationContext(), slot, next);
            } else {
                BuiltinSlotStore.setEnabled(getApplicationContext(), slot, next);
            }
            refreshHomeModulesUi();
            updateStatus(next ? "已启用模块。" : "已停用模块（一键同步时将跳过）。");
        } catch (Exception e) {
            Toast.makeText(this, "切换模块状态失败，请重试。", Toast.LENGTH_SHORT).show();
        }
    }

    private void confirmRemoveMainModuleFromHome(final String id, final String label) {
        if (!isModuleEditingAllowed()) {
            Toast.makeText(this, "同步进行中，暂不能移除模块。", Toast.LENGTH_SHORT).show();
            return;
        }
        AlertDialog.Builder builder = new AlertDialog.Builder(this,
            homeColors.night ? android.R.style.Theme_Material_Dialog_Alert
                : android.R.style.Theme_Material_Light_Dialog_Alert)
            .setTitle("确认移除模块？")
            .setMessage("将从模块列表移除「" + label + "」（不清除登录数据，可随时在模块管理中重新添加）。")
            .setNegativeButton("取消", null)
            .setPositiveButton("确认移除", new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface dialog, int which) {
                    try {
                        ModuleStore.removeMainModule(getApplicationContext(), id);
                        refreshHomeModulesUi();
                        updateStatus("已移除「" + label + "」，可随时在模块管理中重新添加。");
                    } catch (RuntimeException e) {
                        Toast.makeText(MainActivity.this, "移除模块失败，请重试。", Toast.LENGTH_SHORT).show();
                    }
                }
            });
        showThemedAlert(builder, true);
    }

    private void launchHomeSlot(SlotLauncher.SlotTarget target, boolean sync) {
        if (!isModuleEditingAllowed()) {
            Toast.makeText(this, "同步进行中，暂不能操作单个模块。", Toast.LENGTH_SHORT).show();
            return;
        }
        if (target == null) return;
        if (Build.VERSION.SDK_INT < 28) {
            Toast.makeText(this, "独立账号模块需要 Android 9（API 28）及以上系统。", Toast.LENGTH_SHORT).show();
            return;
        }
        pendingHomeSlotTarget = target;
        pendingHomeSlotSync = sync;
        boolean ok = SlotLauncher.openForResult(this, target, sync ? REQ_HOME_SLOT_SYNC : REQ_HOME_SLOT_LOGIN, sync);
        if (!ok) {
            pendingHomeSlotTarget = null;
            pendingHomeSlotSync = false;
            Toast.makeText(this, "无法启动隔离模块（隔离失败或组件不可用）。", Toast.LENGTH_SHORT).show();
        }
    }

    private void confirmDeleteHomeSlot(final SlotLauncher.SlotTarget target, final String title, final String key) {
        if (!isModuleEditingAllowed()) {
            Toast.makeText(this, "同步进行中，暂不能删除模块。", Toast.LENGTH_SHORT).show();
            return;
        }
        if (target == null) return;
        AlertDialog.Builder builder = new AlertDialog.Builder(this,
            homeColors.night ? android.R.style.Theme_Material_Dialog_Alert
                : android.R.style.Theme_Material_Light_Dialog_Alert)
            .setTitle("确认删除模块？")
            .setMessage("将删除「" + title + "」，并清除该模块的独立登录状态与缓存。\n不影响其他模块。")
            .setNegativeButton("取消", null)
            .setPositiveButton("确认删除", new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface dialog, int which) {
                    deleteHomeSlotConfirmed(target, key);
                }
            });
        showThemedAlert(builder, true);
    }

    private void deleteHomeSlotConfirmed(SlotLauncher.SlotTarget target, String key) {
        if (!isModuleEditingAllowed() || target == null) return;
        try {
            boolean removed = (target.kind == SlotLauncher.KIND_EXTERNAL)
                ? ExtraStore.removeSlot(getApplicationContext(), target.slot)
                : BuiltinSlotStore.removeSlot(getApplicationContext(), target.slot);
            homeSlotStatuses.remove(key);
            refreshHomeModulesUi();
            if (!removed) {
                Toast.makeText(this, "该槽位已不存在。", Toast.LENGTH_SHORT).show();
                return;
            }
            SlotLauncher.openForWipe(this, target.kind, target.slot, REQ_HOME_SLOT_WIPE);
            updateStatus("已删除「" + sanitizeUiField(target.label, 30) + "」并清理独立槽位数据。");
            Toast.makeText(this, "已删除并触发独立数据清理。", Toast.LENGTH_SHORT).show();
        } catch (Exception e) {
            Toast.makeText(this, "删除失败，请稍后重试。", Toast.LENGTH_SHORT).show();
        }
    }

    private void showClearDialog() {
        AlertDialog.Builder builder = new AlertDialog.Builder(MainActivity.this,
            homeColors.night ? android.R.style.Theme_Material_Dialog_Alert
                : android.R.style.Theme_Material_Light_Dialog_Alert)
            .setTitle(clearDialogTitle())
            .setMessage(clearDialogMessage())
            .setNegativeButton("取消", null)
            .setPositiveButton(clearDialogPositive(), new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface dialog, int which) {
                    clearLoginAndLocalData();
                }
            });
        showThemedAlert(builder, true);
    }

    protected void setUiMode(int mode) {
        if (mode == UI_MODE_SYNCING) {
            startSyncArcadeSync();
        } else if (uiMode == UI_MODE_SYNCING) {
            finishSyncArcadeSync();
        }
        if (mode == UI_MODE_DASHBOARD && !hasHomeDashboard()) {
            // 副账号/PDD 桌面窗口没有首页：任何退出或异常回退都结束当前窗口，绝不显示副首页。
            if (destroying || isFinishing()) return;
            if (isDesktopWindow() && isDesktopAutoSyncLaunch()) {
                onDesktopSyncFinished(true);
            } else if (!isDesktopWindow() && singleSitePlatformIndex() >= 0
                && isSingleSiteAutoSyncLaunch()) {
                onSingleSiteSyncFinished(true);
            }
            if (!destroying && !isFinishing()) {
                finish();
            }
            return;
        }
        uiMode = mode;
        if (mode == UI_MODE_SYNCING) {
            if (syncOverlayLayer != null) syncOverlayLayer.setVisibility(View.VISIBLE);
            if (dashboardLayer != null) dashboardLayer.setVisibility(View.GONE);
            if (webToolbarView != null) webToolbarView.setVisibility(View.GONE);
            if (webLoadProgressBar != null) webLoadProgressBar.setVisibility(View.GONE);
            if (webContainer != null) {
                webContainer.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
            }
        } else if (mode == UI_MODE_WEB) {
            if (syncOverlayLayer != null) syncOverlayLayer.setVisibility(View.GONE);
            if (dashboardLayer != null) dashboardLayer.setVisibility(View.GONE);
            if (webToolbarView != null) webToolbarView.setVisibility(View.VISIBLE);
            if (webContainer != null) {
                webContainer.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
            }
        } else {
            if (syncOverlayLayer != null) syncOverlayLayer.setVisibility(View.GONE);
            if (dashboardLayer != null) dashboardLayer.setVisibility(View.VISIBLE);
            if (webToolbarView != null) webToolbarView.setVisibility(View.GONE);
            if (webLoadProgressBar != null) webLoadProgressBar.setVisibility(View.GONE);
            if (webContainer != null) {
                webContainer.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
            }
        }
        if (mode == UI_MODE_DASHBOARD && isSpreadLayoutActive()) {
            selectSpreadPage(SPREAD_PAGE_HOME);
        }
        updateHomeSyncMotion();
    }

    private void updateWebTitle(String title) {
        if (webTitleView != null) {
            webTitleView.setText(title == null || title.isEmpty() ? "网页浏览" : title);
        }
    }

    protected void resetSyncProgress(int startPermille, String stageText) {
        if (finishRevealRunnable != null && handler != null) {
            handler.removeCallbacks(finishRevealRunnable);
            finishRevealRunnable = null;
        }
        holdingSyncUiForArcade = false;
        updateSyncHoldUi(false);
        if (syncProgressAnimator != null) {
            try { syncProgressAnimator.cancel(); } catch (Throwable ignored) { /* ignore */ }
            syncProgressAnimator = null;
        }
        syncProgressPermille = clampInt(startPermille, 0, 1000);
        if (syncProgressBar != null) syncProgressBar.setProgress(syncProgressPermille);
        if (syncPercentView != null) syncPercentView.setText((syncProgressPermille / 10) + "%");
        if (syncStageLabel != null && stageText != null) syncStageLabel.setText(stageText);
    }

    private void updateSyncProgress(int targetPermille, String stageText) {
        int next = clampInt(targetPermille, 0, 1000);
        if (next > syncProgressPermille) {
            syncProgressPermille = next;
        }
        if (syncProgressBar != null) {
            if (syncProgressAnimator != null) {
                try { syncProgressAnimator.cancel(); } catch (Throwable ignored) { /* ignore */ }
            }
            int from = syncProgressBar.getProgress();
            if (syncProgressPermille > from) {
                syncProgressAnimator = ObjectAnimator.ofInt(syncProgressBar, "progress", from, syncProgressPermille);
                syncProgressAnimator.setDuration(220L);
                syncProgressAnimator.setInterpolator(new DecelerateInterpolator());
                syncProgressAnimator.start();
            } else {
                syncProgressBar.setProgress(syncProgressPermille);
            }
        }
        if (syncPercentView != null) syncPercentView.setText((syncProgressPermille / 10) + "%");
        if (syncStageLabel != null && stageText != null && !stageText.isEmpty()) {
            syncStageLabel.setText(stageText);
        }
    }

    private String formatSyncStagePrefix(String moduleName) {
        String name = (moduleName == null || moduleName.isEmpty()) ? "模块" : moduleName;
        if (syncPlanTotal > 1 && singleMainSyncIndex < 0 && singleSitePlatformIndex() < 0 && !isDesktopWindow()) {
            int ord = Math.min(syncPlanDone + 1, syncPlanTotal);
            return "正在同步 " + name + "（" + ord + "/" + syncPlanTotal + "）…";
        }
        return "正在同步 " + name + "…";
    }

    private int syncBaseForPlatform(int idx) {
        if (isDesktopWindow() && isDesktopAutoSyncLaunch()) return 667;
        if (isDesktopWindow() || singleMainSyncIndex >= 0 || singleSitePlatformIndex() >= 0) return 0;
        int total = Math.max(1, syncPlanTotal);
        return clampInt((syncPlanDone * 960) / total, 0, 960);
    }

    private int syncSpanForPlatform() {
        if (isDesktopWindow() && isDesktopAutoSyncLaunch()) return 333;
        if (isDesktopWindow() || singleMainSyncIndex >= 0 || singleSitePlatformIndex() >= 0) return 960;
        int total = Math.max(1, syncPlanTotal);
        return Math.max(40, 960 / total);
    }

    private void setPanelsHiddenForIme(boolean hidden) {
        if (uiMode != UI_MODE_DASHBOARD) return;
        int visibility = hidden ? View.GONE : View.VISIBLE;
        if (summaryPanelView != null && summaryPanelView.getVisibility() != visibility) {
            summaryPanelView.setVisibility(visibility);
        }
        if (resultsPanelView != null && resultsPanelView.getVisibility() != visibility) {
            resultsPanelView.setVisibility(visibility);
        }
    }

    /** 供同包 ModuleManager 获取当前已应用的展示色，不暴露或修改任何业务状态。 */
    HomeTheme.Colors currentHomeColors() {
        if (homeColors == null) {
            return HomeTheme.colorsFor(HomeTheme.THEME_DEFAULT, false);
        }
        return homeColors;
    }

    /** 语义色仅用于业务判断；绘制前统一映射为当前主题/明暗的展示色，绝不改动业务值。 */
    private int displaySemantic(int semanticColor) {
        if (semanticColor == COLOR_PRIMARY) return homeColors.accent;
        if (semanticColor == COLOR_SUCCESS) return homeColors.success;
        if (semanticColor == COLOR_WARN) return homeColors.warn;
        if (semanticColor == COLOR_DANGER) return homeColors.danger;
        if (semanticColor == COLOR_SECONDARY) return homeColors.secondary;
        return homeColors.secondary;
    }

    private int themedPrimary(int legacyColor) {
        return homeColors.accent;
    }

    private int themedPrimarySoft(int legacyColor) {
        return homeColors.accentSoft;
    }

    private int themedText(int legacyColor) {
        return homeColors.text;
    }

    private int themedSecondary(int legacyColor) {
        return homeColors.secondary;
    }

    private int themedBorder(int legacyColor) {
        return homeColors.border;
    }

    private int themedTrack(int legacyColor) {
        return homeColors.track;
    }

    private int themedButtonSurface(int legacyColor) {
        return homeColors.surfaceSubtle;
    }

    private int themedButtonBorder(int legacyColor) {
        return homeColors.border;
    }

    private Drawable themedCardBackground(int legacyRadiusDp) {
        // 玻璃卡：浅色 74% 白底 + 1dp 65% 白边 + 16dp 圆角；深色给定卡片色 + 玻璃描边；静态柔光。
        return HomeTheme.createGlassCardDrawable(this, homeColors);
    }

    private void applyThemedCardDepth(View card) {
        if (card == null) return;
        card.setElevation(dp(homeColors.night ? 1 : 2));
    }

    private Button makeButton(String text, float sizeSp) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setTextSize(sizeSp);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setGravity(Gravity.CENTER);
        b.setSingleLine(true);
        b.setEllipsize(TextUtils.TruncateAt.END);
        b.setMinWidth(0);
        b.setMinimumWidth(0);
        b.setMinHeight(0);
        b.setMinimumHeight(0);
        b.setPadding(dp(6), 0, dp(6), 0);
        b.setElevation(0);
        b.setStateListAnimator(null);
        // 关闭系统 Button 主题自带的 backgroundTint，确保本地配色与描边准确。
        b.setBackgroundTintList(null);
        return b;
    }

    /** 组合真实 Button 与不可点击的原生线条图标；Button 承担全部点击、水波与无障碍语义。 */
    private FrameLayout createHomeActionTile(Button button, LineIconView icon, boolean leftCard,
                                             int iconSizeDp, int iconLeftDp, int iconTopDp) {
        FrameLayout tile = new FrameLayout(this);
        tile.setBackground(null);
        tile.setElevation(0f);
        tile.setClipToPadding(false);
        if (button != null) {
            tile.addView(button, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        }
        if (icon != null) {
            FrameLayout.LayoutParams iconLp = new FrameLayout.LayoutParams(
                dp(iconSizeDp), dp(iconSizeDp), Gravity.TOP | Gravity.START);
            iconLp.leftMargin = dp(iconLeftDp);
            iconLp.topMargin = dp(iconTopDp);
            tile.addView(icon, iconLp);
        }
        return tile;
    }

    /** 首页三操作窗口最终样式；在 buildUi 末尾统一调用，避免被旧 styleActionButtons 覆盖。 */
    private void styleActionButtons() {
        if (checkButton != null) {
            styleHomeActionButton(checkButton, true);
        }
        if (homeModuleManagerButton != null) {
            styleHomeActionButton(homeModuleManagerButton, false);
        }
        if (stopButton != null) {
            styleButton(stopButton, homeColors.dangerSoft, homeColors.danger, homeColors.danger);
        }
        if (verifyButton != null) {
            styleButton(verifyButton, homeColors.accentSoft, homeColors.accent, homeColors.accentSoft);
        }
        if (settingsButton != null) {
            styleHomeActionButton(settingsButton, false);
        }
        if (clearButton != null) {
            styleButton(clearButton, homeColors.surfaceSubtle, homeColors.secondary, homeColors.border);
        }
        refreshHomeActionIconColors();
    }

    /**
     * 三操作窗口统一视觉：24dp 圆角、1dp 描边、去阴影；左卡主题色磨砂玻璃，右卡中性面。
     * 颜色全部取自 HomeTheme.Colors，自动适配三套主题的浅色与深色。
     */
    private void styleHomeActionButton(Button b, boolean leftCard) {
        if (b == null) return;
        b.setAllCaps(false);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setTextSize(leftCard ? HOME_LEFT_TEXT_SP : HOME_RIGHT_TEXT_SP);
        b.setTextColor(homeColors.text);
        b.setGravity(Gravity.BOTTOM | Gravity.START);
        b.setIncludeFontPadding(false);
        int leftPadDp = leftCard ? 16 : 14;
        int bottomPadDp = leftCard ? HOME_LEFT_BOTTOM_DP
            : (homeRightTilesCompact ? 12 : HOME_RIGHT_BOTTOM_DP);
        b.setPadding(dp(leftPadDp), 0, dp(12), dp(bottomPadDp));
        int radiusPx = dp(HOME_TILE_CORNER_DP);
        int fillColor = leftCard ? homeColors.accentSoft : homeColors.surfaceSubtle;
        int strokeColor = homeColors.border;
        android.graphics.drawable.Drawable content;
        if (leftCard) {
            SyncGlassDrawable glass = new SyncGlassDrawable(
                homeColors, fillColor, radiusPx, dp(HOME_TILE_STROKE_DP));
            attachHomeSyncDrawable(glass);
            content = glass;
        } else {
            content = roundedBg(fillColor, radiusPx, strokeColor, dp(HOME_TILE_STROKE_DP));
        }
        GradientDrawable mask = roundedBg(Color.WHITE, radiusPx, 0, 0);
        b.setBackground(new android.graphics.drawable.RippleDrawable(
            android.content.res.ColorStateList.valueOf(homeColors.ripple), content, mask));
        b.setElevation(0f);
        b.setTranslationZ(0f);
        b.setStateListAnimator(null);
        b.setBackgroundTintList(null);
        b.setMinWidth(0);
        b.setMinimumWidth(0);
        b.setMinHeight(0);
        b.setMinimumHeight(0);
        b.setEnabled(true);
        b.setAlpha(1f);
        b.setVisibility(View.VISIBLE);
    }

    private void refreshHomeActionIconColors() {
        if (syncActionIcon != null) syncActionIcon.setIconColor(homeColors.accent);
        if (modulesActionIcon != null) modulesActionIcon.setIconColor(homeColors.accent);
        if (settingsActionIcon != null) settingsActionIcon.setIconColor(homeColors.accent);
    }

    private void styleButton(Button b, int bgColor, int textColor, int strokeColor) {
        int rippleColor = homeColors.ripple;
        b.setBackground(new android.graphics.drawable.RippleDrawable(android.content.res.ColorStateList.valueOf(rippleColor), roundedBg(bgColor, dp(12), strokeColor, dp(1)), null));
        b.setTextColor(textColor);
    }

    private void setSelectedPlatformButton(int selected) {
        if (platformButtons == null) return;
        for (int i = 0; i < platformButtons.length; i++) {
            if (platformButtons[i] == null) continue;
            if (i == selected) {
                styleButton(platformButtons[i], homeColors.accentSoft, homeColors.accent, homeColors.accent);
            } else {
                styleButton(platformButtons[i], homeColors.card, homeColors.text, homeColors.border);
            }
        }
    }

    private GradientDrawable roundedBg(int fillColor, int radiusPx, int strokeColor, int strokePx) {
        GradientDrawable d = new GradientDrawable();
        d.setShape(GradientDrawable.RECTANGLE);
        d.setColor(fillColor);
        d.setCornerRadius(radiusPx);
        if (strokePx > 0) {
            d.setStroke(strokePx, strokeColor);
        }
        return d;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    /* ------------------------------ 摘要与结果渲染 ------------------------------ */

    /**
     * 首页不再保留常驻状态行：常规进度由全屏同步层展示；
     * 失败、停止、不可用等必要反馈在主界面按需以短提示呈现，结果区仍展示已回传的在途卡片。
     */
    private void updateStatus(String text) {
        String safe = text == null ? "" : text.trim();
        if (statusView != null) {
            statusView.setText(safe);
            return;
        }
        if (shouldShowTransientFeedback(safe)) {
            showTransientFeedback(safe);
        }
    }

    private boolean shouldShowTransientFeedback(String text) {
        if (text == null || text.isEmpty()) return false;
        return text.contains("失败") || text.contains("停止") || text.contains("不可用")
            || text.contains("无法") || text.contains("未完成") || text.contains("不可查")
            || text.contains("已拦截") || text.contains("已阻止") || text.contains("缺少")
            || text.contains("缺失") || text.contains("异常") || text.contains("未识别")
            || text.contains("请重试") || text.contains("当前没有") || text.contains("没有已启用")
            || text.contains("仅允许") || text.contains("仅支持") || text.contains("未获准")
            || text.contains("不在允许") || text.contains("请先在") || text.contains("当前不是")
            || text.contains("需登录") || text.contains("已取消");
    }

    private void showTransientFeedback(String text) {
        if (!hasHomeDashboard() || text == null || text.isEmpty()
            || destroying || isFinishing()) return;
        try {
            String shortText = sanitizeUiField(text, 160);
            if (!shortText.isEmpty()) {
                Toast.makeText(this, shortText, Toast.LENGTH_SHORT).show();
            }
        } catch (Throwable ignored) {
            // 界面正在收尾时忽略短提示失败，不影响业务结果与数据保存。
        }
    }

    private void updatePddDesktopUi() {
        if (pddDesktopHintView != null) {
            if (isDesktopWindow()) {
                pddDesktopHintView.setText("独立桌面隔离会话 · 仅用于拼多多网页登录，请在主界面一键同步");
            } else {
                pddDesktopHintView.setText("拼多多使用独立桌面进程隔离存储 · 点平台行或按钮可打开网页登录");
            }
            pddDesktopHintView.setTextColor(homeColors.secondary);
        }
        if (platformButtons != null && platformButtons.length > PDD_PLATFORM_INDEX
            && platformButtons[PDD_PLATFORM_INDEX] != null) {
            Button b = platformButtons[PDD_PLATFORM_INDEX];
            if (isDesktopWindow()) {
                b.setText("拼多多订单页");
                b.setContentDescription("重新打开拼多多订单页");
            } else {
                b.setText("拼多多");
                b.setContentDescription("打开拼多多独立桌面窗口");
            }
        }
    }

    private void updatePlatformRow(int index, String stateText, int color) {
        if (index < 0 || index >= 3) return;
        String safe = stateText == null ? "" : stateText;
        platformRowTexts[index] = safe;
        platformRowColors[index] = color;
        if (platformStateViews != null && platformStateViews[index] != null) {
            platformStateViews[index].setText(safe);
            platformStateViews[index].setTextColor(displaySemantic(color));
        }
        if (summaryDotViews != null && summaryDotViews[index] != null) {
            int dotColor = (color == COLOR_SECONDARY) ? homeColors.border : displaySemantic(color);
            summaryDotViews[index].setBackground(roundedBg(dotColor, dp(4), 0, 0));
        }
    }

    private void resetPlatformRows() {
        for (int i = 0; i < 3; i++) {
            platformRowFromScan[i] = false;
            updatePlatformRow(i, "待同步", COLOR_SECONDARY);
        }
    }

    private void clearResultBlocks() {
        resultBlocks.clear();
        renderResults();
    }

    private void appendResultBlock(String block) {
        if (block == null || block.trim().isEmpty()) return;
        if (resultBlocks.size() >= MAX_RESULT_BLOCKS) {
            resultBlocks.removeFirst();
        }
        resultBlocks.addLast(block.trim());
        renderResults();
    }

    private void renderResults() {
        if (resultsListContainer == null) return;
        resultsListContainer.removeAllViews();
        if (resultsCountView != null) {
            int count = resultBlocks.size();
            resultsCountView.setText(count + " 单");
            resultsCountView.setTextColor(count > 0
                ? themedPrimary(COLOR_PRIMARY) : themedSecondary(COLOR_SECONDARY));
            resultsCountView.setBackground(roundedBg(count > 0
                ? themedPrimarySoft(COLOR_PRIMARY_SOFT) : themedTrack(COLOR_TRACK), dp(10), 0, 0));
        }
        if (resultBlocks.isEmpty()) {
            // 旧版空态长文案已精简（原：点击上方「一键同步」后，页面将在后台静默轮询，完成后以卡片形式展示当前在途/待收货订单。）。
            LinearLayout emptyCard = new LinearLayout(this);
            emptyCard.setOrientation(LinearLayout.VERTICAL);
            emptyCard.setGravity(Gravity.CENTER_HORIZONTAL);
            emptyCard.setBackground(roundedBg(homeColors.surfaceSubtle, dp(HOME_TILE_CORNER_DP),
                homeColors.border, dp(HOME_TILE_STROKE_DP)));
            emptyCard.setElevation(0f);
            emptyCard.setPadding(dp(20), dp(22), dp(20), dp(22));

            TextView emptyTitle = new TextView(this);
            emptyTitle.setText("暂无在途快递");
            emptyTitle.setTextSize(15f);
            emptyTitle.setTypeface(Typeface.DEFAULT_BOLD);
            emptyTitle.setTextColor(themedText(COLOR_TEXT));
            emptyTitle.setGravity(Gravity.CENTER);
            emptyCard.addView(emptyTitle, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

            TextView emptyHint = new TextView(this);
            emptyHint.setText(isSpreadLayoutActive() ? "点击右下角同步按钮查看" : "点击上方「一键同步」查看");
            emptyHint.setTextSize(12f);
            emptyHint.setTextColor(themedSecondary(COLOR_SECONDARY));
            emptyHint.setGravity(Gravity.CENTER);
            LinearLayout.LayoutParams hintLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            hintLp.topMargin = dp(5);
            emptyCard.addView(emptyHint, hintLp);

            resultsListContainer.addView(emptyCard, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            return;
        }

        List<String> transitBlocks = ParcelSections.transit(new ArrayList<String>(resultBlocks));
        List<String> pickupBlocks = new ArrayList<String>();
        List<ParcelSections.PickupGroup> pickupGroups = null;
        if (pickupByLocation) {
            pickupGroups = GroupOrder.arrange(ParcelSections.pickupGroups(new ArrayList<String>(resultBlocks)), ParcelSections.PickupGroup::getLocation);
            if (pickupGroups == null) pickupGroups = new ArrayList<ParcelSections.PickupGroup>();
            for (int g = 0; g < pickupGroups.size(); g++) {
                ParcelSections.PickupGroup group = pickupGroups.get(g);
                List<String> groupBlocks = group == null ? null : group.getBlocks();
                if (groupBlocks != null) pickupBlocks.addAll(groupBlocks);
            }
        } else {
            pickupBlocks = ParcelSections.pickup(new ArrayList<String>(resultBlocks), false);
        }
        if (transitBlocks == null) transitBlocks = new ArrayList<String>();
        if (pickupBlocks == null) pickupBlocks = new ArrayList<String>();

        LinearLayout transitSection = new LinearLayout(this);
        transitSection.setOrientation(LinearLayout.VERTICAL);
        addResultSectionHeader(transitSection, "运输中", transitBlocks.size());
        addResultSectionCards(transitSection, transitBlocks);
        resultsListContainer.addView(transitSection, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        LinearLayout pickupSection = new LinearLayout(this);
        pickupSection.setOrientation(LinearLayout.VERTICAL);
        pickupSection.addView(buildPickupSectionHeader(pickupBlocks.size()),
            new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        if (pickupByLocation) {
            TextView hint = new TextView(this);
            hint.setText("不同平台对地点的描述可能不同，按相似度排列，结果不一定准确。");
            hint.setTextSize(11.5f);
            hint.setTextColor(homeColors.secondary);
            hint.setLineSpacing(dp(2), 1f);
            LinearLayout.LayoutParams hintLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            hintLp.topMargin = dp(5);
            hintLp.leftMargin = dp(2);
            hintLp.rightMargin = dp(2);
            pickupSection.addView(hint, hintLp);
        }
        if (pickupByLocation) {
            if (pickupGroups != null) {
                for (int g = 0; g < pickupGroups.size(); g++) {
                    ParcelSections.PickupGroup group = pickupGroups.get(g);
                    if (group == null) continue;
                    List<String> groupBlocks = group.getBlocks();
                    if (groupBlocks == null || groupBlocks.isEmpty()) continue;
                    addPickupLocationGroupTitle(pickupSection, group);
                    addResultSectionCards(pickupSection, groupBlocks, true);
                }
            }
        } else {
            addResultSectionCards(pickupSection, pickupBlocks, true);
        }
        LinearLayout.LayoutParams pickupLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        pickupLp.topMargin = dp(16);
        resultsListContainer.addView(pickupSection, pickupLp);
    }

    private void addResultSectionHeader(LinearLayout section, String title, int count) {
        if (section == null) return;
        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setBaselineAligned(false);
        addResultSectionTitle(header, title, count);
        section.addView(header, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
    }

    private void addResultSectionTitle(LinearLayout row, String title, int count) {
        if (row == null) return;
        TextView titleView = new TextView(this);
        titleView.setText(title == null ? "" : title);
        titleView.setTextSize(13.5f);
        titleView.setTypeface(Typeface.DEFAULT_BOLD);
        titleView.setTextColor(themedText(COLOR_TEXT));
        titleView.setSingleLine(true);
        titleView.setEllipsize(TextUtils.TruncateAt.END);
        row.addView(titleView, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        int safeCount = Math.max(0, count);
        TextView countView = new TextView(this);
        countView.setText(safeCount + " 单");
        countView.setTextSize(11.5f);
        countView.setTypeface(Typeface.DEFAULT_BOLD);
        countView.setTextColor(safeCount > 0 ? homeColors.accent : themedSecondary(COLOR_SECONDARY));
        countView.setPadding(dp(7), dp(2), dp(7), dp(2));
        countView.setBackground(roundedBg(
            safeCount > 0 ? homeColors.accentSoft : themedTrack(COLOR_TRACK), dp(10), 0, 0));
        LinearLayout.LayoutParams countLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        countLp.leftMargin = dp(7);
        row.addView(countView, countLp);
    }

    private void addResultSectionCards(LinearLayout section, List<String> blocks) {
        addResultSectionCards(section, blocks, false);
    }

    private void addResultSectionCards(LinearLayout section, List<String> blocks, boolean pickupCards) {
        if (section == null || blocks == null) return;
        for (int i = 0; i < blocks.size(); i++) {
            View card = buildOrderCardView(blocks.get(i), pickupCards);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.topMargin = dp(i == 0 ? 8 : 10);
            section.addView(card, lp);
        }
    }

    private void addPickupLocationGroupTitle(LinearLayout section, ParcelSections.PickupGroup group) {
        if (section == null || group == null) return;
        String label = group.getLocation() == null ? "" : group.getLocation().trim();
        if (label.isEmpty()) label = "未知";
        TextView titleView = new TextView(this);
        titleView.setText(label + " · " + group.size() + " 件");
        titleView.setTextSize(12.5f);
        titleView.setTypeface(Typeface.DEFAULT_BOLD);
        titleView.setTextColor(themedSecondary(COLOR_SECONDARY));
        titleView.setSingleLine(true);
        titleView.setEllipsize(TextUtils.TruncateAt.END);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(12);
        lp.leftMargin = dp(2);
        lp.rightMargin = dp(2);
        section.addView(titleView, lp);
    }

    private View buildPickupSectionHeader(int count) {
        final LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setBaselineAligned(false);

        final LinearLayout titleGroup = new LinearLayout(this);
        titleGroup.setOrientation(LinearLayout.HORIZONTAL);
        titleGroup.setGravity(Gravity.CENTER_VERTICAL);
        titleGroup.setBaselineAligned(false);
        addResultSectionTitle(titleGroup, "待取件", count);
        header.addView(titleGroup, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        final View spacer = new View(this);
        header.addView(spacer, new LinearLayout.LayoutParams(0, 1, 1f));

        final LinearLayout pill = new LinearLayout(this);
        pill.setOrientation(LinearLayout.HORIZONTAL);
        pill.setGravity(Gravity.CENTER_VERTICAL);
        pill.setBaselineAligned(false);
        pill.setBackground(roundedBg(homeColors.track, dp(16), homeColors.border, dp(1)));
        pill.setPadding(dp(2), dp(2), dp(2), dp(2));
        pill.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        addPickupSortSegment(pill, false, "按平台");
        addPickupSortSegment(pill, true, "按取件位置");

        LinearLayout.LayoutParams pillLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        pillLp.leftMargin = dp(8);
        pillLp.gravity = Gravity.CENTER_VERTICAL;
        header.addView(pill, pillLp);

        final int inlineGapPx = dp(8);
        final int stackedGapPx = dp(6);
        header.addOnLayoutChangeListener(new View.OnLayoutChangeListener() {
            private boolean stacked = false;

            @Override
            public void onLayoutChange(View v, int left, int top, int right, int bottom,
                                       int oldLeft, int oldTop, int oldRight, int oldBottom) {
                int available = header.getWidth() - header.getPaddingLeft() - header.getPaddingRight();
                if (available <= 0) return;
                int titleWidth = titleGroup.getMeasuredWidth();
                int pillWidth = pill.getMeasuredWidth();
                if (titleWidth <= 0 || pillWidth <= 0) return;
                boolean needStack = titleWidth + inlineGapPx + pillWidth > available;
                int expectedOrientation = needStack ? LinearLayout.VERTICAL : LinearLayout.HORIZONTAL;
                if (header.getOrientation() == expectedOrientation && stacked == needStack) return;
                stacked = needStack;
                header.setOrientation(expectedOrientation);
                LinearLayout.LayoutParams slp = (LinearLayout.LayoutParams) spacer.getLayoutParams();
                LinearLayout.LayoutParams plp = (LinearLayout.LayoutParams) pill.getLayoutParams();
                if (needStack) {
                    header.setGravity(Gravity.START | Gravity.TOP);
                    slp.width = 0;
                    slp.height = 0;
                    slp.weight = 0f;
                    spacer.setLayoutParams(slp);
                    spacer.setVisibility(View.GONE);
                    plp.leftMargin = 0;
                    plp.topMargin = stackedGapPx;
                    plp.gravity = Gravity.END;
                    pill.setLayoutParams(plp);
                } else {
                    header.setGravity(Gravity.CENTER_VERTICAL);
                    slp.width = 0;
                    slp.height = 1;
                    slp.weight = 1f;
                    spacer.setLayoutParams(slp);
                    spacer.setVisibility(View.VISIBLE);
                    plp.leftMargin = inlineGapPx;
                    plp.topMargin = 0;
                    plp.gravity = Gravity.CENTER_VERTICAL;
                    pill.setLayoutParams(plp);
                }
            }
        });
        return header;
    }

    private void addPickupSortSegment(LinearLayout pill, final boolean byLocation, String label) {
        if (pill == null) return;
        final boolean selected = pickupByLocation == byLocation;
        TextView segment = new TextView(this);
        segment.setText(label == null ? "" : label);
        segment.setTextSize(11.5f);
        segment.setTypeface(selected ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
        segment.setGravity(Gravity.CENTER);
        segment.setSingleLine(true);
        segment.setEllipsize(TextUtils.TruncateAt.END);
        segment.setMinHeight(dp(30));
        segment.setPadding(dp(10), 0, dp(10), 0);
        segment.setTextColor(selected ? homeColors.primaryButtonText : homeColors.secondary);
        if (selected) {
            segment.setBackground(roundedBg(homeColors.primaryButtonBg, dp(14), homeColors.accent, dp(1)));
        } else {
            segment.setBackground(roundedBg(Color.TRANSPARENT, dp(14), 0, 0));
        }
        segment.setSelected(selected);
        segment.setClickable(true);
        segment.setFocusable(true);
        segment.setContentDescription("待取件排序方式：" + label + (selected ? "，已选中" : "，未选中"));
        segment.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (pickupByLocation != byLocation) {
                    setPickupByLocation(byLocation);
                }
            }
        });
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        if (pill.getChildCount() > 0) lp.leftMargin = dp(2);
        pill.addView(segment, lp);
    }

    private boolean loadPickupByLocation() {
        try {
            return getSharedPreferences(PREFS_PARCEL_SECTIONS, Context.MODE_PRIVATE)
                .getBoolean(KEY_PICKUP_BY_LOCATION, false);
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    private void savePickupByLocation(boolean byLocation) {
        try {
            getSharedPreferences(PREFS_PARCEL_SECTIONS, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(KEY_PICKUP_BY_LOCATION, byLocation)
                .apply();
        } catch (RuntimeException ignored) {
            // 偏好写入失败时保持当前会话选择，不影响同步结果与源数据。
        }
    }

    private void setPickupByLocation(boolean byLocation) {
        if (pickupByLocation == byLocation) return;
        pickupByLocation = byLocation;
        savePickupByLocation(byLocation);
        final ScrollView scroll = isSpreadLayoutActive() ? spreadHomeScroll : dashboardScroll;
        final int savedScrollY = scroll == null ? 0 : scroll.getScrollY();
        renderResults();
        if (scroll != null && savedScrollY > 0) {
            scroll.post(new Runnable() {
                @Override
                public void run() {
                    if (destroying || isFinishing() || isDestroyed()) return;
                    if (scroll.getScrollY() != savedScrollY) {
                        scroll.scrollTo(scroll.getScrollX(), savedScrollY);
                    }
                }
            });
        }
    }

    private boolean isRealPickupCode(String codeVal) {
        if (codeVal == null) return false;
        String value = codeVal.trim();
        if (value.isEmpty()) return false;
        String[] placeholders = {
            "无取件码", "暂无取件码", "未识别取件码", "没有取件码", "无码", "暂无码",
            "未识别", "无", "暂无", "未知", "未提供", "未获取", "未填写",
            "待补充", "待确认", "待更新", "不适用", "不涉及",
            "见短信", "请查看短信", "请以短信为准", "见取件码",
            "空", "没有", "无码信息", "待获取", "暂未识别", "未识别到",
            "null", "none", "nil", "na", "n/a", "-", "--", "—", "/"
        };
        for (int i = 0; i < placeholders.length; i++) {
            if (value.equalsIgnoreCase(placeholders[i])) return false;
        }
        if (value.startsWith("暂无") || value.startsWith("未识别")
                || value.startsWith("未知") || value.startsWith("无取件码")) {
            return false;
        }
        return true;
    }

    private View buildOrderCardView(String block) {
        return buildOrderCardView(block, false);
    }

    private View buildOrderCardView(String block, boolean pickupCard) {
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(themedCardBackground(14));
        applyThemedCardDepth(card);
        card.setPadding(dp(14), dp(12), dp(14), dp(12));

        String[] lines = (block == null ? "" : block).split("\n");
        String header = "";
        String orderStatus = "";
        String logisticsStatus = "";
        String pickupCode = "";
        String pickupPoint = "";
        String carrier = "";
        boolean staleResult = false;
        ArrayList<String> extraLines = new ArrayList<String>();
        for (int i = 0; i < lines.length; i++) {
            String line = lines[i] == null ? "" : lines[i].trim();
            if (line.isEmpty()) continue;
            if (line.startsWith("旧结果：")) {
                staleResult = true;
            } else if (header.isEmpty() && line.startsWith("【") && line.endsWith("】")) {
                header = line;
            } else if (orderStatus.isEmpty() && line.startsWith("订单状态：")) {
                orderStatus = line;
            } else if (logisticsStatus.isEmpty() && line.startsWith("物流状态：")) {
                logisticsStatus = line;
            } else if (pickupCode.isEmpty() && line.startsWith("取件码：")) {
                pickupCode = line;
            } else if (pickupPoint.isEmpty() && line.startsWith("取件位置：")) {
                pickupPoint = line;
            } else if (carrier.isEmpty() && line.startsWith("承运：")) {
                carrier = line;
            } else {
                extraLines.add(line);
            }
        }

        // 标题行 + 右侧状态胶囊。
        LinearLayout headRow = new LinearLayout(this);
        headRow.setOrientation(LinearLayout.HORIZONTAL);
        headRow.setGravity(Gravity.CENTER_VERTICAL);
        TextView headTv = new TextView(this);
        headTv.setText(header.isEmpty() ? "在途包裹" : header);
        headTv.setTextSize(14.5f);
        headTv.setTypeface(Typeface.DEFAULT_BOLD);
        headTv.setTextColor(themedText(COLOR_TEXT));
        headTv.setTextIsSelectable(false);
        headRow.addView(headTv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        if (staleResult) {
            TextView oldPill = new TextView(this);
            oldPill.setText("旧结果");
            oldPill.setTextSize(11f);
            oldPill.setTypeface(Typeface.DEFAULT_BOLD);
            oldPill.setSingleLine(true);
            oldPill.setTextColor(homeColors.warn);
            oldPill.setContentDescription("旧结果：上次同步失败或已取消");
            oldPill.setPadding(dp(7), dp(3), dp(7), dp(3));
            oldPill.setBackground(roundedBg(homeColors.warnSoft, dp(10), 0, 0));
            LinearLayout.LayoutParams oldLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            oldLp.leftMargin = dp(8);
            headRow.addView(oldPill, oldLp);
        }

        String badgeText = "";
        if (!logisticsStatus.isEmpty()) badgeText = logisticsStatus.substring("物流状态：".length()).trim();
        else if (!orderStatus.isEmpty()) badgeText = orderStatus.substring("订单状态：".length()).trim();
        if (!badgeText.isEmpty()) {
            boolean isPickup = badgeText.contains("待取") || badgeText.contains("驿站") || badgeText.contains("入柜");
            int pillBg = isPickup ? homeColors.warnSoft : themedPrimarySoft(COLOR_PRIMARY_SOFT);
            int pillFg = isPickup ? homeColors.warn : themedPrimary(COLOR_PRIMARY);
            TextView pill = new TextView(this);
            pill.setText(badgeText);
            pill.setTextSize(11.5f);
            pill.setTypeface(Typeface.DEFAULT_BOLD);
            pill.setTextColor(pillFg);
            pill.setPadding(dp(8), dp(3), dp(8), dp(3));
            pill.setBackground(roundedBg(pillBg, dp(10), 0, 0));
            LinearLayout.LayoutParams pillLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            pillLp.leftMargin = dp(8);
            headRow.addView(pill, pillLp);
        }
        card.addView(headRow, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        // 存在有效取件码时使用醒目主色淡底区块。
        String codeVal = pickupCode.startsWith("取件码：") ? pickupCode.substring("取件码：".length()).trim() : "";
        boolean legacyHasCode = !codeVal.isEmpty() && !"未识别".equals(codeVal) && !"无".equals(codeVal);
        boolean hasRealCode = pickupCard ? isRealPickupCode(codeVal) : legacyHasCode;
        if (pickupCard || hasRealCode) {
            LinearLayout codeBox = new LinearLayout(this);
            codeBox.setOrientation(LinearLayout.VERTICAL);
            codeBox.setBackground(roundedBg(themedPrimarySoft(COLOR_PRIMARY_SOFT), dp(10), 0, 0));
            codeBox.setPadding(dp(12), dp(10), dp(12), dp(10));
            TextView codeTv = new TextView(this);
            codeTv.setText(hasRealCode ? pickupCode : "无取件码");
            codeTv.setTextSize(19f);
            codeTv.setTypeface(Typeface.DEFAULT_BOLD);
            codeTv.setTextColor(themedPrimary(COLOR_PRIMARY));
            codeTv.setTextIsSelectable(false);
            codeBox.addView(codeTv, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            if (!pickupPoint.isEmpty() || pickupCard) {
                String pointText = pickupPoint;
                if (pickupCard) {
                    if (pointText.isEmpty() || (pointText.startsWith("取件位置：")
                            && pointText.substring("取件位置：".length()).trim().isEmpty())) {
                        pointText = "取件位置：未知";
                    }
                }
                TextView pointTv = new TextView(this);
                pointTv.setText(pointText);
                pointTv.setTextSize(12.5f);
                pointTv.setTextColor(themedText(COLOR_TEXT));
                pointTv.setTextIsSelectable(false);
                LinearLayout.LayoutParams ptLp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
                ptLp.topMargin = dp(3);
                codeBox.addView(pointTv, ptLp);
            }
            LinearLayout.LayoutParams cbLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            cbLp.topMargin = dp(8);
            card.addView(codeBox, cbLp);
        }

        // 承运商与主状态行。
        if (!carrier.isEmpty()) {
            TextView carrierTv = new TextView(this);
            carrierTv.setText(carrier);
            carrierTv.setTextSize(13.5f);
            carrierTv.setTypeface(Typeface.DEFAULT_BOLD);
            carrierTv.setTextColor(themedText(COLOR_TEXT));
            carrierTv.setTextIsSelectable(false);
            LinearLayout.LayoutParams cLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            cLp.topMargin = dp(8);
            card.addView(carrierTv, cLp);
        }

        // 保留全部已脱敏结构化字段，确保可读性与诊断脚本完整识别。
        StringBuilder meta = new StringBuilder();
        if (!orderStatus.isEmpty()) meta.append(orderStatus);
        if (!logisticsStatus.isEmpty()) {
            if (meta.length() > 0) meta.append('\n');
            meta.append(logisticsStatus);
        }
        boolean includeCodePointInMeta = !pickupCard && !legacyHasCode;
        if (includeCodePointInMeta && !pickupCode.isEmpty()) {
            if (meta.length() > 0) meta.append('\n');
            meta.append(pickupCode);
        }
        if (includeCodePointInMeta && !pickupPoint.isEmpty()) {
            if (meta.length() > 0) meta.append('\n');
            meta.append(pickupPoint);
        }
        for (int e = 0; e < extraLines.size(); e++) {
            if (meta.length() > 0) meta.append('\n');
            meta.append(extraLines.get(e));
        }
        if (meta.length() > 0) {
            TextView metaTv = new TextView(this);
            metaTv.setText(meta.toString());
            metaTv.setTextSize(12f);
            metaTv.setTextColor(themedSecondary(COLOR_SECONDARY));
            metaTv.setLineSpacing(dp(2), 1f);
            metaTv.setTextIsSelectable(false);
            LinearLayout.LayoutParams mLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            mLp.topMargin = dp(6);
            card.addView(metaTv, mLp);
        }
        return card;
    }

    /* ------------------------------ 资源与 WebView ------------------------------ */

    private void loadScriptAssets() {
        assetsReady = false;
        assetFailure = "";
        combinedScript = null;
        String moduleCore = readAssetText("platform-module-core.js");
        if (moduleCore == null || moduleCore.length() < 50) {
            assetFailure = "脚本资源缺失（assets 根目录需包含 platform-module-core.js、sync-core.js、debug-core.js、site-driver.js、pilot.js）";
            return;
        }
        String moduleBundleJson = loadBuiltinModulesJson();
        String[] names = {"sync-core.js", "debug-core.js", "site-driver.js", "pilot.js"};
        StringBuilder combined = new StringBuilder();
        if (moduleBundleJson != null) {
            // 内置模块只以 JSON 字符串数据交给引擎，再由 JSON.parse 读取；绝不拼接为可执行脚本。
            combined.append("window.__qiquBuiltinModulesJson=")
                    .append(jsStringLiteral(moduleBundleJson))
                    .append(";\n;\n");
        }
        combined.append(moduleCore);
        for (int i = 0; i < names.length; i++) {
            String content = readAssetText(names[i]);
            if (content == null || content.length() < 50) {
                assetFailure = "脚本资源缺失（assets 根目录需包含 sync-core.js、debug-core.js、site-driver.js、pilot.js）";
                return;
            }
            combined.append("\n;\n");
            combined.append(content);
        }
        combined.append("\n;window.__qiquPilot ? true : false;");
        combinedScript = combined.toString();
        assetsReady = true;
    }

    // 每次新同步前刷新脚本与模块配置，确保主进程和拼多多桌面进程都使用最新生效配置。
    private void refreshModuleConfigForSync() {
        loadScriptAssets();
        injectedPageSeq = -1;
    }

    // 从 ModuleStore 读取三站当前生效配置；缺失/异常槽位跳过并回退内核固定规则。
    private String loadBuiltinModulesJson() {
        String[] ids = {"taobao", "jd", "pdd"};
        JSONObject modules = new JSONObject();
        int loaded = 0;
        for (int i = 0; i < ids.length; i++) {
            try {
                JSONObject obj = ModuleStore.effective(getApplicationContext(), ids[i]);
                if (obj == null) continue;
                if (!"1.0".equals(obj.optString("schemaVersion"))) continue;
                JSONObject meta = obj.optJSONObject("meta");
                if (meta == null) continue;
                if (!ids[i].equals(meta.optString("id"))) continue;
                if (!"official".equals(meta.optString("trustTier"))) continue;
                if (!("builtin:v1:" + ids[i]).equals(meta.optString("signatureRef"))) continue;
                modules.put(ids[i], obj);
                loaded++;
            } catch (RuntimeException ignored) {
                /* ModuleStore 异常时跳过该槽位，由 JS 内核固定规则兜底 */
            } catch (JSONException ignored) {
                /* 无效槽位不阻断旧行为：JS 校验器也会拒绝并回退内核固定规则 */
            }
        }
        if (loaded == 0) return null;
        try {
            JSONObject bundle = new JSONObject();
            bundle.put("schemaVersion", "1.0");
            bundle.put("source", "android-assets");
            bundle.put("modules", modules);
            return bundle.toString();
        } catch (JSONException ignored) {
            return null;
        }
    }

    private String jsStringLiteral(String text) {
        String quoted = JSONObject.quote(text);
        return quoted
                .replace(String.valueOf((char) 0x2028), "\\u2028")
                .replace(String.valueOf((char) 0x2029), "\\u2029");
    }

    private String readAssetText(String name) {
        InputStream in = null;
        try {
            AssetManager am = getAssets();
            in = am.open(name);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[8192];
            int read;
            while ((read = in.read(buffer)) != -1) {
                out.write(buffer, 0, read);
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            return null;
        } finally {
            if (in != null) {
                try {
                    in.close();
                } catch (IOException ignored) { /* ignore */ }
            }
        }
    }

    @SuppressWarnings("deprecation")
    @SuppressLint("SetJavaScriptEnabled")
    private void createWebView() {
        createWebViewForMode(isDesktopWindow() ? VIEW_MODE_PDD_DESKTOP : VIEW_MODE_DEFAULT);
    }

    @SuppressWarnings("deprecation")
    @SuppressLint("SetJavaScriptEnabled")
    private void createWebViewForMode(int mode) {
        if (webContainer == null) return;
        // 主进程永远只使用默认模式且禁止拼多多；桌面窗口固定为拼多多桌面模式。
        mode = isDesktopWindow() ? VIEW_MODE_PDD_DESKTOP : VIEW_MODE_DEFAULT;
        final WebView w = new WebView(this);
        w.setBackgroundColor(Color.WHITE);
        WebSettings settings = w.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setLoadsImagesAutomatically(true);
        settings.setSupportZoom(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setSaveFormData(false);
        settings.setGeolocationEnabled(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setSafeBrowsingEnabled(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        if (mode == VIEW_MODE_PDD_DESKTOP) {
            // 新实例加载前配置桌面 UA 与宽视口；Chrome 大版本取默认 UA。
            settings.setUserAgentString(buildPddDesktopUserAgent(settings.getUserAgentString()));
            settings.setUseWideViewPort(true);
            settings.setLoadWithOverviewMode(true);
        }
        w.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        w.setWebViewClient(new PilotWebViewClient());
        w.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                if (!isCurrentWebView(view)) return;
                if (webLoadProgressBar != null) {
                    if (uiMode == UI_MODE_WEB) {
                        if (newProgress >= 100) {
                            webLoadProgressBar.setVisibility(View.GONE);
                        } else {
                            webLoadProgressBar.setVisibility(View.VISIBLE);
                            webLoadProgressBar.setProgress(clampInt(newProgress, 0, 100));
                        }
                    } else {
                        webLoadProgressBar.setVisibility(View.GONE);
                    }
                }
                if (automationRunning && scan != null && flow != FLOW_NONE && flowToken == runSeq) {
                    int base = syncBaseForPlatform(scan.index);
                    int span = syncSpanForPlatform();
                    int p = clampInt(newProgress, 0, 100);
                    if (flow == FLOW_SCAN_LIST) {
                        int listStart = base + (span * 12) / 100;
                        int listEnd = base + (span * 38) / 100;
                        updateSyncProgress(listStart + ((listEnd - listStart) * p) / 100, "");
                    } else if ((flow == FLOW_SCAN_DETAIL || flow == FLOW_SCAN_PDD_SPA) && scan.selected > 0) {
                        int dBase = base + (span * 42) / 100;
                        int dSpan = (span * 54) / 100;
                        int idx0 = Math.max(0, scan.attempted - 1);
                        int slotStart = dBase + (idx0 * dSpan) / scan.selected;
                        int slotEnd = dBase + ((idx0 + 1) * dSpan) / scan.selected;
                        updateSyncProgress(slotStart + ((slotEnd - slotStart) * p) / 100, "");
                    }
                }
            }
        });
        w.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition, String mimetype, long contentLength) {
                if (w != webView) return;
                // 禁止下载与文件落盘。
                updateStatus("已阻止文件下载");
            }
        });
        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        cm.setAcceptThirdPartyCookies(w, false);
        w.clearHistory();
        webContainer.removeAllViews();
        webContainer.addView(w, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        webViewMode = mode;
        webView = w;
        webViewCreated = true;
    }

    private static String buildPddDesktopUserAgent(String defaultUserAgent) {
        String major = "";
        if (defaultUserAgent != null) {
            int marker = defaultUserAgent.indexOf("Chrome/");
            if (marker >= 0) {
                int start = marker + "Chrome/".length();
                int end = start;
                while (end < defaultUserAgent.length()) {
                    char c = defaultUserAgent.charAt(end);
                    if (c < '0' || c > '9') break;
                    end++;
                }
                if (end > start) {
                    major = defaultUserAgent.substring(start, end);
                }
            }
        }
        if (major.isEmpty()) {
            // Android WebView 默认 UA 通常包含 Chrome/<major>；缺失时仍保持桌面 UA 骨架。
            major = "120";
        }
        return "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/"
            + major + ".0.0.0 Safari/537.36";
    }

    private boolean switchWebViewMode(int mode) {
        if (webContainer == null) return false;
        if (isDesktopWindow() || mode != VIEW_MODE_DEFAULT) return false;
        WebView old = webView;
        webView = null;
        pageSeq++;
        injectedPageSeq = -1;
        currentTopUrl = "";
        pageLoading = false;
        waitingForPageLoad = false;
        if (old != null) {
            try {
                old.stopLoading();
                old.clearHistory();
                webContainer.removeView(old);
                old.destroy();
            } catch (Throwable ignored) { /* 旧实例销毁失败时仍以新实例替换 */ }
        }
        try {
            webContainer.removeAllViews();
        } catch (Throwable ignored) { /* ignore */ }
        createWebViewForMode(mode);
        return webView != null;
    }

    private boolean isCurrentWebView(WebView view) {
        return !destroying && view != null && view == webView;
    }

    private void recoverRendererGone(WebView deadView) {
        runSeq++;
        clearActiveJob();
        clearFlowOnly();
        if (scan != null && automationRunning) {
            int idx = scan.index;
            if (idx >= 0 && idx < 3) {
                updatePlatformRow(idx, scan.currentBaseSummary.isEmpty() ? "已停止" : scan.currentBaseSummary + " · 已停止", COLOR_SECONDARY);
                platformRowFromScan[idx] = true;
                markMainPlatformStale(idx);
            }
        }
        automationRunning = false;
        scan = null;
        injectedPageSeq = -1;
        pageSeq++;
        pageLoading = false;
        waitingForPageLoad = false;
        currentTopUrl = "";
        if (webContainer != null && deadView != null) {
            webContainer.removeView(deadView);
        }
        if (deadView == webView) {
            webView = null;
            try {
                deadView.destroy();
            } catch (Throwable ignored) { /* ignore */ }
            if (!destroying) {
                createWebView();
            }
        }
        if (!destroying) {
            finishSyncArcadeSync();
            setUiMode(UI_MODE_DASHBOARD);
            updateStatus("页面渲染进程已重建，请重试");
        }
    }

    /* ------------------------------ 顶部 URL 策略 ------------------------------ */

    private static class UrlPolicy {
        private static final String[] OFFICIAL_DOMAINS = {
            "taobao.com", "jd.com", "yangkeduo.com", "pinduoduo.com"
        };

        static boolean hostMatches(String host, String base) {
            return host.equals(base) || host.endsWith("." + base);
        }

        static String allowedHost(String url) {
            if (url == null) return null;
            String s = url.trim();
            if (s.isEmpty() || s.length() > 4096) return null;
            for (int i = 0; i < s.length(); i++) {
                char c = s.charAt(i);
                if (c <= 0x20 || c == 0x7f || c == '\\') return null;
            }
            Uri uri;
            try {
                uri = Uri.parse(s);
            } catch (Throwable t) {
                return null;
            }
            if (!"https".equalsIgnoreCase(uri.getScheme())) return null;
            if (uri.getUserInfo() != null) return null;
            int port = uri.getPort();
            if (port != -1 && port != 443) return null;
            String host = uri.getHost();
            if (host == null) return null;
            host = host.toLowerCase(Locale.ROOT);
            if (host.isEmpty() || host.length() > 253 || host.startsWith(".") || host.endsWith(".")
                || host.contains("..")) {
                return null;
            }
            for (int i = 0; i < host.length(); i++) {
                char c = host.charAt(i);
                boolean ok = (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.' || c == '-';
                if (!ok) return null;
            }
            String authority = uri.getEncodedAuthority();
            if (authority == null || authority.indexOf('@') != -1) return null;
            for (int i = 0; i < OFFICIAL_DOMAINS.length; i++) {
                if (hostMatches(host, OFFICIAL_DOMAINS[i])) return host;
            }
            return null;
        }

        static boolean isAllowedHttps(String url) {
            return allowedHost(url) != null;
        }

        static String platformForUrl(String url) {
            String host = allowedHost(url);
            if (host == null) return null;
            if (hostMatches(host, "taobao.com")) return "taobao";
            if (hostMatches(host, "jd.com")) return "jd";
            if (hostMatches(host, "yangkeduo.com") || hostMatches(host, "pinduoduo.com")) return "pdd";
            return null;
        }
    }

    private static boolean isInternalBlank(String url) {
        return "about:blank".equalsIgnoreCase(url);
    }

    private static boolean isPddUrl(String url) {
        return PDD_PLATFORM.equals(UrlPolicy.platformForUrl(url));
    }

    private static boolean sameUrlIgnoringFragment(String a, String b) {
        if (a == null || b == null) return false;
        int ha = a.indexOf('#');
        int hb = b.indexOf('#');
        String sa = ha >= 0 ? a.substring(0, ha) : a;
        String sb = hb >= 0 ? b.substring(0, hb) : b;
        return sa.equals(sb);
    }

    private boolean isNavigationAllowed(String url) {
        if (!UrlPolicy.isAllowedHttps(url)) return false;
        String platform = UrlPolicy.platformForUrl(url);
        if (!isDesktopWindow()) {
            int restricted = singleSitePlatformIndex();
            if (restricted >= 0) {
                return platformIndex(platform) == restricted && webViewMode == VIEW_MODE_DEFAULT;
            }
        }
        if (PDD_PLATFORM.equals(platform)) {
            // 主进程永远禁止直连拼多多；只有独立桌面窗口进程可访问拼多多桌面页。
            return isDesktopWindow() && webViewMode == VIEW_MODE_PDD_DESKTOP;
        }
        // 桌面窗口仅允许拼多多平台，不加载淘宝或京东。
        return !isDesktopWindow() && webViewMode == VIEW_MODE_DEFAULT;
    }

    private static WebResourceResponse blockedResponse() {
        return new WebResourceResponse(
            "text/plain",
            "utf-8",
            403,
            "Forbidden",
            Collections.<String, String>emptyMap(),
            new ByteArrayInputStream(new byte[0])
        );
    }

    private static int platformIndex(String platform) {
        for (int i = 0; i < PLATFORMS.length; i++) {
            if (PLATFORMS[i].equals(platform)) return i;
        }
        return -1;
    }

    /* ------------------------------ WebViewClient ------------------------------ */

    private class PilotWebViewClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (!isCurrentWebView(view)) return true;
            if (request == null || request.getUrl() == null) return true;
            String url = request.getUrl().toString();
            if (isNavigationAllowed(url)) {
                return false;
            }
            if (request.isForMainFrame()) {
                handleBlockedTopLevel(false);
            }
            return true;
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            if (!isCurrentWebView(view)) return blockedResponse();
            if (request == null || request.getUrl() == null) return blockedResponse();
            Uri uri = request.getUrl();
            String scheme = uri.getScheme();
            String lower = scheme == null ? "" : scheme.toLowerCase(Locale.ROOT);
            if ("https".equals(lower)) {
                String url = uri.toString();
                boolean mainFrame = request.isForMainFrame();
                if (mainFrame) {
                    return isNavigationAllowed(url) ? null : blockedResponse();
                }
                if (isPddUrl(url) && !isDesktopWindow()) {
                    return blockedResponse();
                }
                if (isNavigationAllowed(url)) return null;
                // 主框架请求永远只允许当前视图获准的官方根域；只有已处于获准官方 HTTPS
                // 顶层页面时，才放行该官方页面所需的 HTTPS 子资源（避免非官方页面借道加载）。
                boolean officialTop = isNavigationAllowed(currentTopUrl);
                if (ALLOW_OFFICIAL_PAGE_HTTPS_ASSETS && officialTop) {
                    return null;
                }
                return blockedResponse();
            }
            if ("http".equals(lower) || "file".equals(lower) || "content".equals(lower)
                || "ftp".equals(lower) || "ws".equals(lower) || "wss".equals(lower)) {
                return blockedResponse();
            }
            if ("data".equals(lower) || "blob".equals(lower) || "about".equals(lower)
                || "chrome-error".equals(lower)) {
                return null;
            }
            return blockedResponse();
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            if (!isCurrentWebView(view)) return;
            pageSeq++;
            injectedPageSeq = -1;
            invalidateActiveJob();
            currentTopUrl = url == null ? "" : url;
            if (isInternalBlank(url)) {
                pageLoading = false;
                waitingForPageLoad = false;
                return;
            }
            if (!isNavigationAllowed(url)) {
                pageLoading = false;
                handleBlockedTopLevel(true);
                return;
            }
            pageLoading = true;
            if (flow != FLOW_NONE && flowToken == runSeq) {
                String urlPlatform = UrlPolicy.platformForUrl(url);
                if (urlPlatform == null || !urlPlatform.equals(flowPlatform)) {
                    pageLoading = false;
                    handleBlockedTopLevel(true);
                    return;
                }
                if (flow == FLOW_SCAN_PDD_SPA && PDD_PLATFORM.equals(flowPlatform)) {
                    if (isTrustedDetailForPlatform(url, PDD_PLATFORM)
                        || url.contains("/login") || url.contains("/captcha") || url.contains("/verify")) {
                        clearActiveJob();
                        flow = FLOW_SCAN_DETAIL;
                        if (scan != null) scan.pddNeedsListReload = true;
                        flowMinPageSeq = pageSeq;
                        flowDeadline = System.currentTimeMillis() + DETAIL_TIMEOUT_MS;
                        armWatchdog();
                    }
                    waitingForPageLoad = true;
                } else {
                    waitingForPageLoad = true;
                }
                flowNavCount++;
                if (flowNavCount > MAX_FLOW_NAV) {
                    pageLoading = false;
                    waitingForPageLoad = false;
                    if (view != null) {
                        try {
                            view.stopLoading();
                        } catch (Throwable ignored) { /* ignore */ }
                    }
                    handleFlowFailure("NAV_LIMIT");
                }
            } else {
                waitingForPageLoad = false;
            }
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (!isCurrentWebView(view)) return;
            if (destroying || url == null) return;
            if (isInternalBlank(url)) {
                pageLoading = false;
                return;
            }
            if (!isNavigationAllowed(url)) return;
            if (flow == FLOW_NONE || flowToken != runSeq) {
                currentTopUrl = url;
                pageLoading = false;
                return;
            }
            if (!waitingForPageLoad || pageSeq < flowMinPageSeq || !sameUrlIgnoringFragment(url, view.getUrl())) return;
            String urlPlatform = UrlPolicy.platformForUrl(url);
            if (urlPlatform == null || !urlPlatform.equals(flowPlatform)) {
                // 忽略旧页面的迟到回调；跨平台跳转由 onPageStarted/shouldOverride 拦截。
                return;
            }
            currentTopUrl = url;
            pageLoading = false;
            waitingForPageLoad = false;
            ensureInjectedAndStartFlowJob();
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!isCurrentWebView(view)) return;
            if (request == null || !request.isForMainFrame()) return;
            String url = request.getUrl() == null ? "" : request.getUrl().toString();
            if (isInternalBlank(url)) return;
            boolean activeFlow = flow != FLOW_NONE && flowToken == runSeq;
            if (activeFlow) {
                String urlPlatform = UrlPolicy.platformForUrl(url);
                if (urlPlatform == null || !urlPlatform.equals(flowPlatform)) return;
            }
            pageLoading = false;
            if (activeFlow) {
                String reason = error != null && error.getErrorCode() == WebViewClient.ERROR_FAILED_SSL_HANDSHAKE
                    ? "TLS_FAILED" : "LOAD_ERROR";
                handleFlowFailure(reason);
            }
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            if (handler != null) handler.cancel();
            if (!isCurrentWebView(view)) return;
            if (error == null) return;
            String url = error.getUrl();
            if (url == null || url.isEmpty() || !url.equals(currentTopUrl)
                || !isNavigationAllowed(url) || !pageLoading) {
                return;
            }
            boolean activeFlow = flow != FLOW_NONE && flowToken == runSeq;
            if (activeFlow) {
                String urlPlatform = UrlPolicy.platformForUrl(url);
                if (urlPlatform == null || !urlPlatform.equals(flowPlatform)) return;
            }
            pageLoading = false;
            if (activeFlow) {
                handleFlowFailure("TLS_FAILED");
            } else {
                updateStatus("HTTPS 证书校验失败，已阻止访问");
            }
        }

        @Override
        public void onReceivedHttpAuthRequest(WebView view, HttpAuthHandler handler, String host, String realm) {
            if (handler != null) handler.cancel();
            if (!isCurrentWebView(view)) return;
            updateStatus("已阻止 HTTP 认证请求");
        }

        @Override
        public void onReceivedClientCertRequest(WebView view, ClientCertRequest request) {
            if (request != null) request.cancel();
            if (!isCurrentWebView(view)) return;
            updateStatus("已阻止客户端证书请求");
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            if (!isCurrentWebView(view)) return true;
            recoverRendererGone(view);
            return true;
        }
    }

    /* ------------------------------ 流程与任务 ------------------------------ */

    private boolean automationActive() {
        return automationRunning || flow != FLOW_NONE || activeJobKind != JOB_NONE;
    }

    private boolean automationRunning = false;

    private void clearFlowOnly() {
        flow = FLOW_NONE;
        flowToken = -1;
        flowPlatform = "";
        flowDeadline = 0;
        waitingForPageLoad = false;
        flowNavCount = 0;
        flowMinPageSeq = 0;
        flowFollowCount = 0;
        disarmWatchdog();
    }

    private void invalidateActiveJob() {
        clearActiveJob();
    }

    private void clearActiveJob() {
        if (pendingPoll != null && handler != null) {
            handler.removeCallbacks(pendingPoll);
        }
        pendingPoll = null;
        activeJobSerial++;
        activeJobKind = JOB_NONE;
        activeJobId = null;
        activeJobToken = -1;
        activeJobPageSeq = -1;
        activeJobDeadline = 0;
    }

    private boolean isActiveJob(long serial, String jobId, long token, long seq) {
        return serial == activeJobSerial
            && jobId != null && jobId.equals(activeJobId)
            && activeJobKind != JOB_NONE
            && token == runSeq && token == activeJobToken
            && seq == pageSeq && seq == activeJobPageSeq
            && flow != FLOW_NONE && flowToken == token;
    }

    private void disarmWatchdog() {
        watchdogGen++;
        if (watchdogRunnable != null && handler != null) {
            handler.removeCallbacks(watchdogRunnable);
        }
        watchdogRunnable = null;
    }

    private void armWatchdog() {
        disarmWatchdog();
        if (handler == null) return;
        final int gen = watchdogGen;
        final long token = runSeq;
        watchdogRunnable = new Runnable() {
            @Override
            public void run() {
                if (destroying) return;
                if (gen != watchdogGen || flow == FLOW_NONE || flowToken != token || token != runSeq) return;
                handleFlowFailure("TIMEOUT");
            }
        };
        long delay = Math.max(0L, flowDeadline - System.currentTimeMillis()) + 250L;
        handler.postDelayed(watchdogRunnable, delay);
    }

    private void cancelJsInPage() {
        if (webView == null) return;
        try {
            webView.evaluateJavascript(
                "(function(){try{if(window.__qiquPilot&&window.__qiquPilot.cancelAll){window.__qiquPilot.cancelAll();}}catch(e){}})()",
                null);
        } catch (Throwable ignored) { /* ignore */ }
    }

    /**
     * 用户主动操作时中断当前自动化或手动验证；递增 runSeq 使所有旧回调与轮询失效。
     */
    private void cancelAllForUserAction(boolean stopLoad) {
        boolean hadScan = automationRunning && scan != null;
        int activeIdx = hadScan ? scan.index : -1;
        String base = hadScan ? scan.currentBaseSummary : "";
        SlotLauncher.SlotTarget activeSlot = awaitingExtraSlotTarget;
        runSeq++;
        if (awaitingPddSyncResult) {
            try { finishActivity(REQ_PDD_SYNC); } catch (Throwable ignored) { /* ignore */ }
        }
        if (awaitingExtraSlotResult) {
            try { finishActivity(REQ_EXTRA_SYNC); } catch (Throwable ignored) { /* ignore */ }
        }
        awaitingPddSyncResult = false;
        awaitingPddSyncToken = -1L;
        extraSlotQueue = null;
        extraSequenceRunning = false;
        awaitingExtraSlotResult = false;
        awaitingExtraSlotToken = -1L;
        awaitingExtraSlotTarget = null;
        extraSlotDone = 0;
        extraSlotTotal = 0;
        singleMainSyncIndex = -1;
        cancelJsInPage();
        clearActiveJob();
        clearFlowOnly();
        if (stopLoad && webView != null) {
            try {
                webView.stopLoading();
            } catch (Throwable ignored) { /* ignore */ }
        }
        if (hadScan) {
            if (activeIdx >= 0 && activeIdx < 3) {
                String row = base.isEmpty() ? "已停止" : base + " · 已停止";
                updatePlatformRow(activeIdx, row, COLOR_SECONDARY);
                platformRowFromScan[activeIdx] = true;
                markMainPlatformStale(activeIdx);
            }
        }
        if (activeSlot != null) {
            markHomeEntryStale(homeResultKeyForSlot(activeSlot));
        }
        if (automationRunning) {
            automationRunning = false;
            scan = null;
        }
        finishSyncArcadeSync();
    }

    void openPlatform(int index) {
        if (index < 0 || index >= 3) return;
        int restrictedSlotPlatform = singleSitePlatformIndex();
        if (restrictedSlotPlatform >= 0 && index != restrictedSlotPlatform) {
            updateStatus("当前模块仅允许访问所属平台页面。");
            return;
        }
        if (isDesktopWindow()) {
            if (index != PDD_PLATFORM_INDEX) {
                updateStatus("桌面窗口仅允许访问拼多多平台。");
                return;
            }
            cancelAllForUserAction(false);
            setSelectedPlatformButton(PDD_PLATFORM_INDEX);
            loadPddDesktopOrders();
            return;
        }
        if (index == PDD_PLATFORM_INDEX) {
            // 主进程不直接加载拼多多，直接拉起独立桌面窗口并保留隔离存储。
            launchPddDesktopWindow();
            return;
        }
        cancelAllForUserAction(false);
        if (webContainer == null) {
            updateStatus("页面组件不可用，请重试");
            return;
        }
        if (!ensureMainWebViewReady()) {
            updateStatus("页面组件不可用，请重试");
            return;
        }
        if (webViewMode != VIEW_MODE_DEFAULT) {
            if (!switchWebViewMode(VIEW_MODE_DEFAULT)) {
                updateStatus("页面组件不可用，请重试");
                return;
            }
        }
        if (webView == null) {
            updateStatus("页面组件不可用，请重试");
            return;
        }
        setSelectedPlatformButton(index);
        updateWebTitle(PLATFORM_LABELS[index]);
        setUiMode(UI_MODE_WEB);
        try {
            webView.stopLoading();
        } catch (Throwable ignored) { /* ignore */ }
        webView.loadUrl(START_URLS[index]);
        updateStatus("已打开" + PLATFORM_LABELS[index] + "订单页。");
    }

    private void loadPddDesktopOrders() {
        if (!isDesktopWindow()) return;
        if (webView == null) {
            updateStatus("页面组件不可用，请重试");
            return;
        }
        try {
            webView.stopLoading();
        } catch (Throwable ignored) { /* ignore */ }
        webView.loadUrl(START_URLS[PDD_PLATFORM_INDEX]);
        updateStatus("拼多多独立桌面窗口已打开，请手动登录；建议电脑端扫码，仍存在顶号/退出登录风险，无法保证杜绝。");
    }

    private void showPddDesktopConfirmDialog() {
        if (isDesktopWindow() || destroying || isFinishing()) return;
        if (Build.VERSION.SDK_INT < 28) {
            showPddDesktopUnavailableDialog(
                "拼多多独立桌面窗口需要 Android 9（API 28）及以上系统；当前系统不会打开桌面窗口，主界面也不会直连拼多多或回退到旧登录存储。");
            return;
        }
        AlertDialog.Builder builder = new AlertDialog.Builder(this,
            homeColors.night ? android.R.style.Theme_Material_Dialog_Alert
                : android.R.style.Theme_Material_Light_Dialog_Alert)
            .setTitle("打开拼多多独立桌面窗口？")
            .setMessage(PDD_CONFIRM_MESSAGE)
            .setPositiveButton("确认打开", new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface dialog, int which) {
                    launchPddDesktopWindow();
                }
            })
            .setNegativeButton("取消", new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface dialog, int which) {
                    updateStatus("已取消打开拼多多桌面窗口，未访问拼多多。");
                }
            });
        showThemedAlert(builder, false);
    }

    private void launchPddDesktopWindow() {
        if (isDesktopWindow() || destroying || isFinishing()) return;
        if (Build.VERSION.SDK_INT < 28) {
            showPddDesktopUnavailableDialog(
                "拼多多独立桌面窗口需要 Android 9（API 28）及以上系统；当前系统不会打开桌面窗口，主界面也不会直连拼多多或回退到旧登录存储。");
            return;
        }
        boolean launched = developerModeEnabled
            ? PddDesktopLauncher.openWithDevMode(this, true)
            : PddDesktopLauncher.open(this);
        if (launched) {
            updateStatus("正在打开拼多多独立桌面窗口…");
        } else {
            showPddDesktopUnavailableDialog(
                "无法启动拼多多独立桌面窗口（设备不支持或系统限制）；不会回退到主界面旧登录存储，主界面也不会直连拼多多。");
        }
    }

    private void showPddDesktopUnavailableDialog(String message) {
        if (destroying || isFinishing()) {
            updateStatus(message);
            return;
        }
        try {
            AlertDialog.Builder builder = new AlertDialog.Builder(this,
                homeColors.night ? android.R.style.Theme_Material_Dialog_Alert
                    : android.R.style.Theme_Material_Light_Dialog_Alert)
                .setTitle("无法打开拼多多桌面窗口")
                .setMessage(message)
                .setNegativeButton("知道了", null);
            showThemedAlert(builder, false);
        } catch (Throwable ignored) {
            updateStatus(message);
        }
    }

    protected void startDesktopAutoSync() {
        startDesktopSyncSession();
    }

    protected void startDesktopManualSync() {
        startDesktopSyncSession();
    }

    private void startDesktopSyncSession() {
        if (!isDesktopWindow()) return;
        refreshModuleConfigForSync();
        if (!assetsReady) {
            String msg = assetFailure.isEmpty() ? "脚本资源缺失，无法检查" : assetFailure;
            updatePlatformRow(PDD_PLATFORM_INDEX, "失败（" + failureLabel("LIBS_MISSING") + "）", COLOR_DANGER);
            updateStatus(msg);
            onDesktopSyncFinished(false);
            return;
        }
        if (webView == null) {
            updatePlatformRow(PDD_PLATFORM_INDEX, "失败（" + failureLabel("WEBVIEW_UNAVAILABLE") + "）", COLOR_DANGER);
            updateStatus("页面组件不可用，请重试");
            onDesktopSyncFinished(false);
            return;
        }
        cancelAllForUserAction(false);
        setSelectedPlatformButton(PDD_PLATFORM_INDEX);
        resetPlatformRows();
        resultBlocks.clear();
        renderResults();
        ScanSession session = new ScanSession(runSeq);
        session.index = PDD_PLATFORM_INDEX;
        scan = session;
        automationRunning = true;
        if (isDesktopAutoSyncLaunch()) {
            resetSyncProgress(667, "正在检查拼多多桌面订单页…");
        } else {
            syncPlanTotal = 1;
            syncPlanDone = 0;
            resetSyncProgress(40, "正在检查拼多多订单页…");
        }
        setUiMode(UI_MODE_SYNCING);
        updateStatus("正在同步拼多多在途订单…");
        startScanPlatformLoad();
    }

    private void startSingleSiteAutoSync() {
        int idx = singleSitePlatformIndex();
        if (idx < 0 || idx >= PLATFORMS.length || isDesktopWindow()) return;
        refreshModuleConfigForSync();
        if (!assetsReady) {
            String msg = assetFailure.isEmpty() ? "脚本资源缺失，无法检查" : assetFailure;
            updatePlatformRow(idx, "失败（" + failureLabel("LIBS_MISSING") + "）", COLOR_DANGER);
            updateStatus(msg);
            onSingleSiteSyncFinished(false);
            return;
        }
        if (!ensureMainWebViewReady()) {
            updatePlatformRow(idx, "失败（" + failureLabel("WEBVIEW_UNAVAILABLE") + "）", COLOR_DANGER);
            updateStatus("页面组件不可用，请重试");
            onSingleSiteSyncFinished(false);
            return;
        }
        cancelAllForUserAction(false);
        if (webViewMode != VIEW_MODE_DEFAULT) {
            if (!switchWebViewMode(VIEW_MODE_DEFAULT)) {
                updatePlatformRow(idx, "失败（" + failureLabel("WEBVIEW_UNAVAILABLE") + "）", COLOR_DANGER);
                updateStatus("页面组件不可用，请重试");
                onSingleSiteSyncFinished(false);
                return;
            }
        }
        setSelectedPlatformButton(idx);
        resetPlatformRows();
        resultBlocks.clear();
        renderResults();
        ScanSession session = new ScanSession(runSeq);
        session.index = idx;
        scan = session;
        automationRunning = true;
        syncPlanTotal = 1;
        syncPlanDone = 0;
        String label = singleSiteDisplayName();
        resetSyncProgress(40, "正在同步 " + label + "…");
        setUiMode(UI_MODE_SYNCING);
        updateStatus("正在同步 " + label + "…");
        startScanPlatformLoad();
    }

    private boolean hasAnyEnabledModuleForSync() {
        for (int i = 0; i < PLATFORMS.length; i++) {
            if (ModuleStore.isMainSyncEnabled(getApplicationContext(), PLATFORMS[i])) return true;
        }
        return !SlotLauncher.enabledTargets(getApplicationContext()).isEmpty();
    }

    void startSingleMainModuleSync(int idx) {
        if (idx < 0 || idx >= PLATFORMS.length) return;
        if (isDesktopWindow() || singleSitePlatformIndex() >= 0) return;
        refreshModuleConfigForSync();
        if (!assetsReady) {
            markMainPlatformStale(idx);
            updateStatus(assetFailure.isEmpty() ? "脚本资源缺失，无法检查" : assetFailure);
            return;
        }
        if (!ensureMainWebViewReady()) {
            markMainPlatformStale(idx);
            updateStatus("页面组件不可用，请重试");
            return;
        }
        cancelAllForUserAction(false);
        if (webViewMode != VIEW_MODE_DEFAULT) {
            if (!switchWebViewMode(VIEW_MODE_DEFAULT)) {
                markMainPlatformStale(idx);
                updateStatus("页面组件不可用，请重试");
                return;
            }
        }
        singleMainSyncIndex = idx;
        setSelectedPlatformButton(idx);
        resetVisibleResultsForSyncStart();
        ScanSession session = new ScanSession(runSeq);
        session.index = idx;
        scan = session;
        automationRunning = true;
        syncPlanTotal = 1;
        syncPlanDone = 0;
        resetSyncProgress(40, "正在同步 " + PLATFORM_LABELS[idx] + "…");
        setUiMode(UI_MODE_SYNCING);
        updateStatus("正在同步 " + PLATFORM_LABELS[idx] + "…");
        startScanPlatformLoad();
    }

    private void startOneClickScan() {
        if (isDesktopWindow()) {
            startDesktopManualSync();
            return;
        }
        if (singleSitePlatformIndex() >= 0) {
            updateStatus("当前模块仅支持单站同步。");
            return;
        }
        if (!hasAnyEnabledModuleForSync()) {
            updateStatus("当前没有已启用的模块，请先启用至少一个模块。");
            return;
        }
        refreshModuleConfigForSync();
        if (!assetsReady) {
            markEnabledHomeTargetsStale();
            updateStatus(assetFailure.isEmpty() ? "脚本资源缺失，无法检查" : assetFailure);
            return;
        }
        if (!ensureMainWebViewReady()) {
            markEnabledHomeTargetsStale();
            updateStatus("页面组件不可用，请重试");
            return;
        }
        cancelAllForUserAction(false);
        if (webViewMode != VIEW_MODE_DEFAULT) {
            if (!switchWebViewMode(VIEW_MODE_DEFAULT)) {
                markEnabledHomeTargetsStale();
                updateStatus("页面组件不可用，请重试");
                return;
            }
        }
        singleMainSyncIndex = -1;
        setSelectedPlatformButton(-1);
        resetPlatformRows();
        resetVisibleResultsForSyncStart();
        ScanSession session = new ScanSession(runSeq);
        scan = session;
        automationRunning = true;
        int enabledMain = 0;
        for (int i = 0; i < PLATFORMS.length; i++) {
            if (ModuleStore.isMainSyncEnabled(getApplicationContext(), PLATFORMS[i])) enabledMain++;
        }
        int enabledSlots = SlotLauncher.enabledTargets(getApplicationContext()).size();
        syncPlanTotal = Math.max(1, enabledMain + enabledSlots);
        syncPlanDone = 0;
        resetSyncProgress(40, "正在同步…");
        setUiMode(UI_MODE_SYNCING);
        updateStatus("正在同步已启用模块…");
        startScanPlatformLoad();
    }

    private void startScanPlatformLoad() {
        if (scan == null || scan.token != runSeq) return;
        int restrictedSlotIdx = singleSitePlatformIndex();
        if (restrictedSlotIdx >= 0 && scan.index != restrictedSlotIdx) {
            finishScanSession();
            return;
        }
        if (scan.index < 0 || scan.index >= 3) {
            finishScanSession();
            return;
        }
        if (singleMainSyncIndex < 0 && !isDesktopWindow() && restrictedSlotIdx < 0
            && !ModuleStore.isMainSyncEnabled(getApplicationContext(), PLATFORMS[scan.index])) {
            updatePlatformRow(scan.index, "已停用", COLOR_SECONDARY);
            clearMainPlatformEntry(scan.index);
            advanceScanPlatform();
            return;
        }
        if (scan.index == PDD_PLATFORM_INDEX && !isDesktopWindow()) {
            // 主进程仍不直连拼多多；一键同步统一联动独立 :pddDesktop 进程执行并回传脱敏结果。
            clearActiveJob();
            clearFlowOnly();
            scan.currentBaseSummary = "";
            scan.currentOrderStatusLabel = "";
            scan.currentDetailStarted = false;
            if (Build.VERSION.SDK_INT < 28) {
                updatePlatformRow(PDD_PLATFORM_INDEX, "桌面隔离不可用（需 Android 9+）", COLOR_WARN);
                platformRowFromScan[PDD_PLATFORM_INDEX] = true;
                markMainPlatformStale(PDD_PLATFORM_INDEX);
                advanceScanPlatform();
                return;
            }
            awaitingPddSyncResult = true;
            awaitingPddSyncToken = scan.token;
            updatePlatformRow(PDD_PLATFORM_INDEX, "读取订单列表中…", COLOR_PRIMARY);
            platformRowFromScan[PDD_PLATFORM_INDEX] = true;
            int pddBase = syncBaseForPlatform(PDD_PLATFORM_INDEX);
            int pddSpan = syncSpanForPlatform();
            updateSyncProgress(pddBase + (pddSpan * 12) / 100, formatSyncStagePrefix(PLATFORM_LABELS[PDD_PLATFORM_INDEX]));
            updateStatus("正在同步 " + PLATFORM_LABELS[PDD_PLATFORM_INDEX] + "…");
            releaseIdleWebViewBeforePddSync();
            if (!PddDesktopLauncher.openForSync(this, REQ_PDD_SYNC, scan.token)) {
                awaitingPddSyncResult = false;
                awaitingPddSyncToken = -1L;
                updatePlatformRow(PDD_PLATFORM_INDEX, "失败（无法启动桌面窗口）", COLOR_DANGER);
                platformRowFromScan[PDD_PLATFORM_INDEX] = true;
                markMainPlatformStale(PDD_PLATFORM_INDEX);
                advanceScanPlatform();
            }
            return;
        }
        if (webView == null) {
            int failedIdx = scan.index;
            clearActiveJob();
            clearFlowOnly();
            updatePlatformRow(failedIdx, "失败（" + failureLabel("WEBVIEW_UNAVAILABLE") + "）", COLOR_DANGER);
            platformRowFromScan[failedIdx] = true;
            markMainPlatformStale(failedIdx);
            advanceScanPlatform();
            return;
        }
        clearActiveJob();
        clearFlowOnly();
        int idx = scan.index;
        if (!scan.pddRescanning) {
            scan.currentBaseSummary = "";
            scan.pendingSummaries.clear();
        }
        scan.currentOrderStatusLabel = "";
        scan.currentDetailStarted = false;
        flow = FLOW_SCAN_LIST;
        flowToken = runSeq;
        flowPlatform = PLATFORMS[idx];
        flowDeadline = System.currentTimeMillis() + LIST_TIMEOUT_MS;
        flowNavCount = 0;
        flowMinPageSeq = pageSeq + 1;
        flowFollowCount = 0;
        waitingForPageLoad = true;
        pageLoading = true;
        platformRowFromScan[idx] = true;
        if (scan.pddRescanning && idx == PDD_PLATFORM_INDEX) {
            updatePlatformRow(idx, scan.currentBaseSummary + " · 正在读取 " + scan.attempted + "/" + scan.selected, COLOR_PRIMARY);
            int base = syncBaseForPlatform(idx);
            int span = syncSpanForPlatform();
            int nextP = base + (span * 42) / 100 + (scan.selected > 0 ? (scan.attempted * (span * 54) / 100) / scan.selected : 0);
            updateSyncProgress(nextP, "正在读取拼多多订单 " + Math.min(scan.attempted + 1, scan.selected) + "/" + scan.selected + "…");
        } else {
            updatePlatformRow(idx, "读取订单列表中…", COLOR_PRIMARY);
            int base = syncBaseForPlatform(idx);
            int span = syncSpanForPlatform();
            updateSyncProgress(base + (span * 12) / 100, formatSyncStagePrefix(PLATFORM_LABELS[idx]));
        }
        updateStatus("正在同步" + PLATFORM_LABELS[idx] + "订单页…");
        armWatchdog();
        try {
            webView.loadUrl(START_URLS[idx]);
        } catch (Throwable t) {
            handleListFailure("LOAD_ERROR");
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (AppUpdater.onResult(this, requestCode, resultCode, data)) return;
        if (moduleManager == null && !isDesktopWindow() && singleSitePlatformIndex() < 0
            && isModuleEditingAllowed()
            && ModuleManager.isHandledRequestCode(requestCode)) {
            moduleManager = new ModuleManager(this);
            restoreModuleManagerOnResume = true;
        }
        if (moduleManager != null && moduleManager.onActivityResult(requestCode, resultCode, data)) {
            return;
        }
        if (requestCode == REQ_HOME_SLOT_WIPE) {
            refreshHomeModulesUi();
            return;
        }
        if (requestCode == REQ_HOME_SLOT_LOGIN || requestCode == REQ_HOME_SLOT_SYNC) {
            SlotLauncher.SlotTarget target = pendingHomeSlotTarget;
            boolean sync = pendingHomeSlotSync || requestCode == REQ_HOME_SLOT_SYNC;
            pendingHomeSlotTarget = null;
            pendingHomeSlotSync = false;
            String summary = SlotLauncher.getResultSummary(data);
            if (target != null) {
                String k = (target.kind == SlotLauncher.KIND_EXTERNAL ? "E" : "B") + target.slot;
                if (sync) {
                    String st = summary.isEmpty() ? (resultCode == RESULT_OK ? "失败（无返回摘要）" : "失败（已取消）") : summary;
                    if (canPersistHomeResults()) {
                        try {
                            applySlotSyncOutcome(target,
                                resultCode != RESULT_OK || isStoppedSummary(st), st);
                        } catch (Throwable ignored) { /* ignore persistence error */ }
                    }
                    homeSlotStatuses.put(k, sanitizeUiField(st, 120));
                    updateStatus(SlotLauncher.targetTitle(target) + "：" + sanitizeUiField(st, 80));
                } else if (!summary.isEmpty()) {
                    if (canPersistHomeResults()) {
                        try {
                            if (HomeResultStore.classifySlotSummary(target.kind, summary)
                                == HomeResultStore.OUTCOME_CLEAR) {
                                String targetKey = homeResultKeyForSlot(target);
                                applySlotOutcome(target, targetKey, HomeResultStore.OUTCOME_CLEAR, summary);
                            }
                        } catch (Throwable ignored) { /* ignore persistence error */ }
                    }
                    homeSlotStatuses.put(k, sanitizeUiField(summary, 120));
                }
            }
            refreshHomeModulesUi();
            return;
        }
        if (requestCode == REQ_EXTRA_SYNC) {
            handleExtraSlotResult(resultCode, data);
            return;
        }
        if (requestCode != REQ_PDD_SYNC || isDesktopWindow()) return;
        if (!awaitingPddSyncResult || scan == null || scan.token != runSeq || scan.index != PDD_PLATFORM_INDEX) {
            return;
        }
        long expectedToken = awaitingPddSyncToken;
        awaitingPddSyncResult = false;
        awaitingPddSyncToken = -1L;
        if (data != null) {
            long returnedToken = PddDesktopLauncher.getResultSyncToken(data);
            if (returnedToken != -1L && returnedToken != expectedToken) {
                return;
            }
        }
        boolean stopped = (resultCode == RESULT_CANCELED) || PddDesktopLauncher.getResultStopped(data, false);
        String rawRow = PddDesktopLauncher.getResultRowText(data);
        String safeRow = sanitizeUiField(rawRow, 80);
        if (safeRow.isEmpty()) {
            safeRow = stopped ? "已停止" : "失败（页面识别失败）";
        }
        int safeColor = sanitizeRowColor(PddDesktopLauncher.getResultRowColor(data, stopped ? COLOR_SECONDARY : COLOR_DANGER));
        updatePlatformRow(PDD_PLATFORM_INDEX, safeRow, safeColor);
        platformRowFromScan[PDD_PLATFORM_INDEX] = true;
        ArrayList<String> blocks = PddDesktopLauncher.getResultBlocks(data);
        ArrayList<String> cleanBlocks = new ArrayList<String>();
        if (blocks != null) {
            for (int i = 0; i < blocks.size() && i < 6; i++) {
                String cleanBlock = sanitizeUiBlock(blocks.get(i), 1000);
                if (!cleanBlock.isEmpty()) {
                    cleanBlocks.add(cleanBlock);
                }
            }
        }
        boolean persistHomeResult = canPersistHomeResults();
        if (stopped) {
            if (persistHomeResult) {
                markMainPlatformStale(PDD_PLATFORM_INDEX);
            } else {
                for (int i = 0; i < cleanBlocks.size(); i++) {
                    appendResultBlock(cleanBlocks.get(i));
                }
            }
            clearActiveJob();
            clearFlowOnly();
            automationRunning = false;
            scan = null;
            finishSyncArcadeSync();
            setUiMode(UI_MODE_DASHBOARD);
            updateStatus("已手动停止，旧结果保留并标记为旧。");
            return;
        }
        if (persistHomeResult) {
            if (safeColor == COLOR_SECONDARY && isAbsentOrdersSummary(safeRow)) {
                clearMainPlatformEntry(PDD_PLATFORM_INDEX);
            } else if (safeColor == COLOR_SUCCESS && !cleanBlocks.isEmpty()) {
                commitMainPlatformSuccess(PDD_PLATFORM_INDEX, cleanBlocks);
            } else {
                markMainPlatformStale(PDD_PLATFORM_INDEX);
            }
        } else {
            for (int i = 0; i < cleanBlocks.size(); i++) {
                appendResultBlock(cleanBlocks.get(i));
            }
        }
        advanceScanPlatform();
    }

    private static boolean isAbsentOrdersSummary(String rowText) {
        if (rowText == null) return false;
        String s = rowText.trim();
        return s.contains("暂无") && (s.contains("在途订单") || s.contains("待收货订单"))
            && !s.contains("失败") && !s.contains("错误");
    }

    private int sanitizeRowColor(int color) {
        if (color == COLOR_PRIMARY || color == COLOR_SUCCESS || color == COLOR_WARN
            || color == COLOR_DANGER || color == COLOR_SECONDARY) {
            return color;
        }
        return COLOR_SECONDARY;
    }

    private void advanceScanPlatform() {
        clearActiveJob();
        if (scan == null || scan.token != runSeq) return;
        int doneIdx = scan.index;
        if (doneIdx >= 0 && doneIdx < 3 && platformRowFromScan[doneIdx]) {
            syncPlanDone++;
            updateSyncProgress(syncBaseForPlatform(doneIdx), "");
        }
        scan.index++;
        if (singleMainSyncIndex >= 0) {
            finishScanSession();
            return;
        }
        if (!isDesktopWindow() && singleSitePlatformIndex() >= 0) {
            finishScanSession();
            return;
        }
        if (scan.index >= PLATFORMS.length) {
            finishScanSession();
            return;
        }
        startScanPlatformLoad();
    }

    private void finishScanSession() {
        clearActiveJob();
        clearFlowOnly();
        if (singleMainSyncIndex >= 0) {
            int doneSingle = singleMainSyncIndex;
            singleMainSyncIndex = -1;
            scan = null;
            automationRunning = false;
            updateSyncProgress(1000, "同步完成");
            updateStatus(PLATFORM_LABELS[doneSingle] + " 同步结束。");
            finishSyncArcadeSync(false);
            revealDashboardAfterFinish();
            return;
        }
        if (!isDesktopWindow() && singleSitePlatformIndex() >= 0) {
            scan = null;
            automationRunning = false;
            updateSyncProgress(1000, "同步完成");
            updateStatus("同步结束。");
            finishSyncArcadeSync();
            onSingleSiteSyncFinished(false);
            return;
        }
        if (automationRunning && !isDesktopWindow() && !extraSequenceRunning
            && singleSitePlatformIndex() < 0) {
            ArrayList<SlotLauncher.SlotTarget> targets =
                SlotLauncher.enabledTargets(getApplicationContext());
            if (!targets.isEmpty()) {
                scan = null;
                startExtraSlotSequence(targets);
                return;
            }
        }
        scan = null;
        automationRunning = false;
        updateSyncProgress(1000, "同步完成");
        updateStatus(isDesktopWindow() ? "拼多多同步结束。" : "同步结束。");
        finishSyncArcadeSync(isDesktopWindow());
        if (isDesktopWindow()) {
            if (isDesktopAutoSyncLaunch()) {
                onDesktopSyncFinished(false);
            } else {
                setUiMode(UI_MODE_DASHBOARD);
            }
            return;
        }
        revealDashboardAfterFinish();
    }

    private void revealDashboardAfterFinish() {
        if (holdingSyncUiForArcade || (uiMode == UI_MODE_SYNCING && isSyncArcadeHeldByUser())) {
            holdingSyncUiForArcade = true;
            updateSyncHoldUi(true);
            return;
        }
        final long finishedRunSeq = runSeq;
        if (handler != null && uiMode == UI_MODE_SYNCING) {
            if (finishRevealRunnable != null) handler.removeCallbacks(finishRevealRunnable);
            finishRevealRunnable = new Runnable() {
                @Override
                public void run() {
                    finishRevealRunnable = null;
                    if (destroying || finishedRunSeq != runSeq || automationRunning) return;
                    if (holdingSyncUiForArcade || (uiMode == UI_MODE_SYNCING && isSyncArcadeHeldByUser())) {
                        holdingSyncUiForArcade = true;
                        updateSyncHoldUi(true);
                        return;
                    }
                    setUiMode(UI_MODE_DASHBOARD);
                }
            };
            handler.postDelayed(finishRevealRunnable, 220L);
        } else {
            setUiMode(UI_MODE_DASHBOARD);
        }
    }

    private void startExtraSlotSequence(ArrayList<SlotLauncher.SlotTarget> targets) {
        if (destroying || targets == null || targets.isEmpty()) {
            finishExtraSlotSequence();
            return;
        }
        extraSlotQueue = new ArrayList<SlotLauncher.SlotTarget>(targets);
        extraSequenceRunning = true;
        automationRunning = true;
        extraSlotDone = 0;
        extraSlotTotal = extraSlotQueue.size();
        awaitingExtraSlotResult = false;
        awaitingExtraSlotToken = -1L;
        awaitingExtraSlotTarget = null;
        updateStatus("正在顺序同步启用模块（共 " + extraSlotTotal + " 个）…");
        runNextExtraSlot();
    }

    private void runNextExtraSlot() {
        if (destroying || !automationRunning || !extraSequenceRunning
            || extraSlotQueue == null || extraSlotQueue.isEmpty()) {
            finishExtraSlotSequence();
            return;
        }
        SlotLauncher.SlotTarget target = extraSlotQueue.remove(0);
        awaitingExtraSlotResult = true;
        awaitingExtraSlotToken = runSeq;
        awaitingExtraSlotTarget = target;
        String title = SlotLauncher.targetTitle(target);
        int base = syncBaseForPlatform(0);
        int span = syncSpanForPlatform();
        updateSyncProgress(base + (span * 20) / 100, formatSyncStagePrefix(title));
        updateStatus("正在同步 " + title + "…");
        boolean opened = SlotLauncher.openForResult(this, target, REQ_EXTRA_SYNC, true);
        if (!opened) {
            awaitingExtraSlotResult = false;
            awaitingExtraSlotTarget = null;
            awaitingExtraSlotToken = -1L;
            if (canPersistHomeResults()) {
                markHomeEntryStale(homeResultKeyForSlot(target));
            } else {
                appendResultBlock(sanitizeUiBlock(SlotLauncher.formatResultBlock(
                    target, "状态：失败（无法启动隔离槽位）"), 1000));
            }
            extraSlotDone++;
        syncPlanDone++;
        updateSyncProgress(syncBaseForPlatform(0), "");
            runNextExtraSlot();
        }
    }

    private void handleExtraSlotResult(int resultCode, Intent data) {
        if (!extraSequenceRunning || !awaitingExtraSlotResult
            || awaitingExtraSlotToken != runSeq || !automationRunning) {
            return;
        }
        SlotLauncher.SlotTarget target = awaitingExtraSlotTarget;
        awaitingExtraSlotResult = false;
        awaitingExtraSlotTarget = null;
        awaitingExtraSlotToken = -1L;
        if (target == null) {
            if (extraSlotQueue == null || extraSlotQueue.isEmpty()) {
                finishExtraSlotSequence();
            } else {
                runNextExtraSlot();
            }
            return;
        }
        String summary = SlotLauncher.getResultSummary(data);
        boolean stopped = (resultCode == RESULT_CANCELED) || isStoppedSummary(summary);
        if (summary.isEmpty()) {
            summary = stopped ? "状态：已停止" : "状态：失败（无返回摘要）";
        }
        String slotKey = (target.kind == SlotLauncher.KIND_EXTERNAL ? "E" : "B") + target.slot;
        homeSlotStatuses.put(slotKey, sanitizeUiField(summary, 120));
        refreshHomeModulesUi();
        if (canPersistHomeResults()) {
            try {
                applySlotSyncOutcome(target, stopped, summary);
            } catch (Throwable ignored) { /* ignore persistence error */ }
        } else {
            appendResultBlock(sanitizeUiBlock(
                SlotLauncher.formatResultBlock(target, summary), 1000));
        }
        extraSlotDone++;
        syncPlanDone++;
        updateSyncProgress(syncBaseForPlatform(0), "");
        if (stopped) {
            extraSlotQueue = null;
            extraSequenceRunning = false;
            awaitingExtraSlotResult = false;
            awaitingExtraSlotToken = -1L;
            awaitingExtraSlotTarget = null;
            scan = null;
            automationRunning = false;
            updateSyncProgress(1000, "同步完成");
            updateStatus("已停止，后续模块未运行。");
            finishSyncArcadeSync();
            revealDashboardAfterFinish();
            return;
        }
        if (extraSlotQueue == null || extraSlotQueue.isEmpty()) {
            finishExtraSlotSequence();
        } else {
            runNextExtraSlot();
        }
    }

    private static boolean isStoppedSummary(String summary) {
        if (summary == null) return false;
        String s = summary.trim();
        return s.startsWith("状态：已停止") || s.startsWith("状态:已停止")
            || s.startsWith("已停止") || s.startsWith("停止");
    }

    private void finishExtraSlotSequence() {
        extraSlotQueue = null;
        extraSequenceRunning = false;
        awaitingExtraSlotResult = false;
        awaitingExtraSlotToken = -1L;
        awaitingExtraSlotTarget = null;
        scan = null;
        automationRunning = false;
        updateSyncProgress(1000, "同步完成");
        updateStatus("同步结束。");
        finishSyncArcadeSync(false);
        revealDashboardAfterFinish();
    }

    private void startManualVerify() {
        if (!developerModeEnabled) return;
        refreshModuleConfigForSync();
        if (!assetsReady) {
            updateStatus(assetFailure.isEmpty() ? "脚本资源缺失，无法验证" : assetFailure);
            return;
        }
        if (!ensureMainWebViewReady()) {
            updateStatus("页面组件不可用，请重试");
            return;
        }
        cancelAllForUserAction(false);
        String url = currentTopUrlSafe();
        if (url.isEmpty() || isInternalBlank(url) || !UrlPolicy.isAllowedHttps(url)) {
            updateStatus("请先在下方网页中打开三平台官方 HTTPS 页面并手动进入订单详情。");
            return;
        }
        String platform = UrlPolicy.platformForUrl(url);
        if (platform == null) {
            updateStatus("当前页面不在允许的三平台官方 HTTPS 域名内。");
            return;
        }
        if (!isNavigationAllowed(url)) {
            updateStatus("当前页面未获准访问，请先单击对应平台按钮打开页面。");
            return;
        }
        flow = FLOW_MANUAL_DETAIL;
        flowToken = runSeq;
        flowPlatform = platform;
        flowDeadline = System.currentTimeMillis() + MANUAL_TIMEOUT_MS;
        flowNavCount = 0;
        flowMinPageSeq = 0;
        flowFollowCount = 0;
        waitingForPageLoad = pageLoading;
        armWatchdog();
        updateStatus("正在验证当前页（只读订单详情，不执行任何订单操作）…");
        if (waitingForPageLoad) return;
        ensureInjectedAndStartFlowJob();
    }

    private String currentTopUrlSafe() {
        String url = currentTopUrl;
        if (webView != null) {
            try {
                String live = webView.getUrl();
                if (live != null && !live.isEmpty()) url = live;
            } catch (Throwable ignored) { /* ignore */ }
        }
        return url == null ? "" : url;
    }

    private void stopByUser() {
        if (isDesktopWindow() && isDesktopAutoSyncLaunch()) {
            cancelAllForUserAction(true);
            onDesktopSyncFinished(true);
            return;
        }
        if (!isDesktopWindow() && singleSitePlatformIndex() >= 0) {
            if (!automationActive()) {
                updateStatus("当前没有进行中的检查或验证。");
                return;
            }
            cancelAllForUserAction(true);
            onSingleSiteSyncFinished(true);
            return;
        }
        if (holdingSyncUiForArcade && !automationActive()) {
            exitSyncArcadeHoldToDashboard();
            return;
        }
        if (!automationActive()) {
            updateStatus("当前没有进行中的检查或验证。");
            return;
        }
        cancelAllForUserAction(true);
        finishSyncArcadeSync();
        setUiMode(UI_MODE_DASHBOARD);
        updateStatus("已手动停止，保留已完成的部分结果。");
    }

    private void clearLoginAndLocalData() {
        cancelAllForUserAction(true);
        runSeq++;
        automationRunning = false;
        scan = null;
        resetPlatformRows();
        resultBlocks.clear();
        renderResults();
        if (isHomeResultContext()) {
            clearAllHomeResults();
        }
        finishSyncArcadeSync();
        setUiMode(UI_MODE_DASHBOARD);
        setSelectedPlatformButton(isDesktopWindow() ? PDD_PLATFORM_INDEX : -1);
        try {
            if (webView != null) {
                webView.stopLoading();
                webView.loadUrl("about:blank");
                webView.clearCache(true);
                webView.clearFormData();
                webView.clearHistory();
            }
            final CookieManager cm = CookieManager.getInstance();
            cm.setAcceptCookie(true);
            cm.removeAllCookies(new ValueCallback<Boolean>() {
                @Override
                public void onReceiveValue(Boolean value) {
                    try {
                        cm.flush();
                    } catch (Throwable ignored) { /* ignore */ }
                }
            });
            WebStorage.getInstance().deleteAllData();
            WebViewDatabase db = WebViewDatabase.getInstance(this);
            db.clearFormData();
            db.clearHttpAuthUsernamePassword();
            db.clearUsernamePassword();
            cm.flush();
        } catch (Throwable ignored) { /* 清理尽力而为，不记录异常内容 */ }
        updateStatus(clearDoneStatus());
    }

    /* ------------------------------ 注入与任务启动 ------------------------------ */

    private void ensureInjectedAndStartFlowJob() {
        if (flow == FLOW_NONE || flowToken != runSeq) return;
        if (!assetsReady || combinedScript == null) {
            handleFlowFailure("LIBS_MISSING");
            return;
        }
        if (webView == null) {
            handleFlowFailure("WEBVIEW_UNAVAILABLE");
            return;
        }
        if (injectedPageSeq == pageSeq) {
            startFlowJob();
            return;
        }
        final long token = runSeq;
        final long seq = pageSeq;
        final int flowAtStart = flow;
        try {
            webView.evaluateJavascript(combinedScript, new ValueCallback<String>() {
                @Override
                public void onReceiveValue(String value) {
                    if (destroying) return;
                    if (token != runSeq || seq != pageSeq || flow != flowAtStart || flowToken != token) return;
                    if (!"true".equals(value)) {
                        handleFlowFailure("SCRIPT_INJECT_FAILED");
                        return;
                    }
                    injectedPageSeq = seq;
                    startFlowJob();
                }
            });
        } catch (Throwable t) {
            handleFlowFailure("SCRIPT_INJECT_FAILED");
        }
    }

    private JSONObject makeParams(String platform, String orderStatusLabel, String source, String scope) {
        JSONObject params = new JSONObject();
        try {
            params.put("platform", platform);
            if (orderStatusLabel != null && !orderStatusLabel.isEmpty()) {
                params.put("orderStatusLabel", orderStatusLabel);
            }
            if (source != null && !source.isEmpty()) {
                params.put("source", source);
            }
            if (scope != null && !scope.isEmpty()) {
                params.put("scope", scope);
            }
        } catch (JSONException ignored) { /* 固定字段不会失败 */ }
        return params;
    }

    private JSONObject makeSpaParams(String platform, String token, String orderStatusLabel, String scope) {
        JSONObject params = new JSONObject();
        try {
            params.put("platform", platform);
            if (token != null && !token.isEmpty()) {
                params.put("token", token);
            }
            if (orderStatusLabel != null && !orderStatusLabel.isEmpty()) {
                params.put("orderStatusLabel", orderStatusLabel);
            }
            if (scope != null && !scope.isEmpty()) {
                params.put("scope", scope);
            }
        } catch (JSONException ignored) { /* 固定字段不会失败 */ }
        return params;
    }

    private void startFlowJob() {
        if (flow == FLOW_NONE || flowToken != runSeq || webView == null) return;
        if (flow == FLOW_SCAN_LIST) {
            if (scan == null || scan.token != runSeq || scan.index < 0 || scan.index >= PLATFORMS.length
                || !PLATFORMS[scan.index].equals(flowPlatform)) {
                clearFlowOnly();
                return;
            }
            JSONObject listParams = makeParams(flowPlatform, "", "", "current");
            if (scan != null && scan.pddRescanning) {
                try { listParams.put("isRescan", true); } catch (JSONException ignored) { /* ignore */ }
            }
            startJsJob(JOB_LIST, "listScan", listParams, runSeq, pageSeq, flowDeadline);
        } else if (flow == FLOW_SCAN_DETAIL) {
            String label = scan != null ? scan.currentOrderStatusLabel : "";
            startJsJob(JOB_DETAIL, "detailScan", makeParams(flowPlatform, label, "auto", "current"), runSeq, pageSeq, flowDeadline);
        } else if (flow == FLOW_MANUAL_DETAIL) {
            startJsJob(JOB_DETAIL, "detailScan", makeParams(flowPlatform, "", "manual", ""), runSeq, pageSeq, flowDeadline);
        }
    }

    private void startJsJob(final int kind, final String kindName, JSONObject params,
                            final long token, final long seq, final long deadline) {
        if (webView == null) {
            handleFlowFailure("WEBVIEW_UNAVAILABLE");
            return;
        }
        clearActiveJob();
        final long serial = ++activeJobSerial;
        final String jobId = "j" + (++jobCounter);
        activeJobKind = kind;
        activeJobId = jobId;
        activeJobToken = token;
        activeJobPageSeq = seq;
        activeJobDeadline = deadline;
        String script = "(function(){try{if(!window.__qiquPilot||typeof window.__qiquPilot.startJob!=='function')return null;"
            + "return window.__qiquPilot.startJob(" + JSONObject.quote(kindName) + ","
            + params.toString() + "," + JSONObject.quote(jobId) + ");}catch(e){return null;}})()";
        try {
            webView.evaluateJavascript(script, new ValueCallback<String>() {
                @Override
                public void onReceiveValue(String value) {
                    if (!isActiveJob(serial, jobId, token, seq)) return;
                    if (value == null || "null".equals(value)) {
                        failActiveJob("SCRIPT_START_FAILED");
                        return;
                    }
                    scheduleJobPoll(serial, jobId, token, seq, 0);
                }
            });
        } catch (Throwable t) {
            failActiveJob("SCRIPT_START_FAILED");
        }
    }

    private void scheduleJobPoll(final long serial, final String jobId, final long token,
                                 final long seq, final int attempt) {
        if (!isActiveJob(serial, jobId, token, seq)) return;
        if (System.currentTimeMillis() >= activeJobDeadline) {
            failActiveJob("TIMEOUT");
            return;
        }
        Runnable poll = new Runnable() {
            @Override
            public void run() {
                if (destroying || !isActiveJob(serial, jobId, token, seq)) return;
                if (System.currentTimeMillis() >= activeJobDeadline) {
                    failActiveJob("TIMEOUT");
                    return;
                }
                if (webView == null) {
                    failActiveJob("WEBVIEW_UNAVAILABLE");
                    return;
                }
                // 返回 JSON 字符串，避免不同 WebView 版本对对象返回值序列化差异；
                // 原生端用 JSONTokener 解出字符串后再解析为 JSONObject。
                String script = "(function(){try{return window.__qiquPilot?JSON.stringify(window.__qiquPilot.getJob("
                    + JSONObject.quote(jobId) + ")):null;}catch(e){return null;}})()";
                try {
                    webView.evaluateJavascript(script, new ValueCallback<String>() {
                        @Override
                        public void onReceiveValue(String raw) {
                            if (!isActiveJob(serial, jobId, token, seq)) return;
                            if (raw == null || "null".equals(raw)) {
                                failActiveJob("SCRIPT_LOST");
                                return;
                            }
                            JSONObject snapshot = decodeEvaluateJson(raw);
                            if (snapshot == null) {
                                if (attempt >= 3) failActiveJob("SCRIPT_BAD_RESULT");
                                else scheduleJobPoll(serial, jobId, token, seq, attempt + 1);
                                return;
                            }
                            if (!snapshot.optBoolean("exists", false)) {
                                failActiveJob("SCRIPT_LOST");
                                return;
                            }
                            if (!snapshot.optBoolean("done", false)) {
                                scheduleJobPoll(serial, jobId, token, seq, attempt + 1);
                                return;
                            }
                            JSONObject result = snapshot.optJSONObject("result");
                            finishActiveJob(result);
                        }
                    });
                } catch (Throwable t) {
                    failActiveJob("SCRIPT_POLL_FAILED");
                }
            }
        };
        pendingPoll = poll;
        handler.postDelayed(poll, POLL_INTERVAL_MS);
    }

    /**
     * 兼容两种 evaluateJavascript 返回：JSON 字符串（再套一层 JSON 引号）或直接对象 JSON。
     */
    private static JSONObject decodeEvaluateJson(String raw) {
        if (raw == null || "null".equals(raw)) return null;
        try {
            Object parsed = new JSONTokener(raw).nextValue();
            if (parsed instanceof JSONObject) return (JSONObject) parsed;
            if (parsed instanceof String) {
                try {
                    Object inner = new JSONTokener((String) parsed).nextValue();
                    if (inner instanceof JSONObject) return (JSONObject) inner;
                } catch (JSONException ignored) { /* ignore */ }
            }
        } catch (JSONException ignored) { /* ignore */ }
        return null;
    }

    private void finishActiveJob(JSONObject result) {
        if (activeJobKind == JOB_NONE) return;
        int kind = activeJobKind;
        long token = activeJobToken;
        long seq = activeJobPageSeq;
        clearActiveJob();
        if (token != runSeq || seq != pageSeq) return;
        if (kind == JOB_LIST) {
            handleListResult(result);
        } else if (kind == JOB_DETAIL || kind == JOB_SPA_DETAIL) {
            handleDetailResult(result);
        }
    }

    private void failActiveJob(String reason) {
        if (activeJobKind == JOB_NONE) return;
        int kind = activeJobKind;
        long token = activeJobToken;
        long seq = activeJobPageSeq;
        clearActiveJob();
        if (token != runSeq || seq != pageSeq) return;
        if (kind == JOB_LIST) {
            handleListFailure(reason);
        } else if (kind == JOB_DETAIL || kind == JOB_SPA_DETAIL) {
            handleDetailFailure(reason);
        }
    }

    private void handleFlowFailure(String reason) {
        if (flow == FLOW_NONE || flowToken != runSeq) return;
        if (flow == FLOW_SCAN_LIST) {
            handleListFailure(reason);
        } else {
            handleDetailFailure(reason);
        }
    }

    private void handleBlockedTopLevel(boolean stopCurrentLoad) {
        if (stopCurrentLoad && webView != null) {
            try {
                webView.stopLoading();
            } catch (Throwable ignored) { /* ignore */ }
        }
        boolean wasActive = flow != FLOW_NONE && flowToken == runSeq;
        int previousFlow = flow;
        if (wasActive) {
            cancelJsInPage();
            clearActiveJob();
            pageLoading = false;
            waitingForPageLoad = false;
            if (previousFlow == FLOW_SCAN_LIST) {
                handleListFailure("BLOCKED_NAVIGATION");
                return;
            }
            if (previousFlow == FLOW_SCAN_DETAIL || previousFlow == FLOW_SCAN_PDD_SPA) {
                handleDetailFailure("BLOCKED_NAVIGATION");
                return;
            }
            if (previousFlow == FLOW_MANUAL_DETAIL) {
                handleDetailFailure("BLOCKED_NAVIGATION");
                if (stopCurrentLoad && webView != null) {
                    try {
                        webView.loadUrl("about:blank");
                    } catch (Throwable ignored) { /* ignore */ }
                }
                return;
            }
        }
        if (automationRunning && scan != null) {
            int idx = scan.index;
            clearActiveJob();
            clearFlowOnly();
            pageLoading = false;
            if (idx >= 0 && idx < 3) {
                updatePlatformRow(idx, "失败（" + failureLabel("BLOCKED_NAVIGATION") + "）", COLOR_DANGER);
                platformRowFromScan[idx] = true;
                markMainPlatformStale(idx);
            }
            advanceScanPlatform();
            return;
        }
        clearFlowOnly();
        updateStatus("已拦截非官方 HTTPS 页面或外部跳转。");
        if (stopCurrentLoad && webView != null) {
            try {
                webView.loadUrl("about:blank");
            } catch (Throwable ignored) { /* ignore */ }
        }
    }

    private void handleListFailure(String reason) {
        if (scan == null || flow != FLOW_SCAN_LIST || flowToken != runSeq) return;
        int idx = scan.index;
        if (idx == PDD_PLATFORM_INDEX && scan.pddRescanning) {
            scan.pddRescanning = false;
            clearActiveJob();
            clearFlowOnly();
            finishHistoryDetail(idx, "部分已完成", COLOR_WARN, true);
            return;
        }
        String label = failureLabel(reason);
        clearActiveJob();
        clearFlowOnly();
        updatePlatformRow(idx, "失败（" + label + "）", COLOR_DANGER);
        platformRowFromScan[idx] = true;
        markMainPlatformStale(idx);
        advanceScanPlatform();
    }

    /* ------------------------------ 列表结果处理 ------------------------------ */

    private void handleListResult(JSONObject result) {
        if (scan == null || scan.token != runSeq || flow != FLOW_SCAN_LIST || flowToken != runSeq) return;
        int idx = scan.index;
        if (idx < 0 || idx >= 3) return;
        String platform = PLATFORMS[idx];
        if (!platform.equals(flowPlatform)) return;
        clearActiveJob();
        clearFlowOnly();
        boolean wasPddRescan = PDD_PLATFORM.equals(platform) && scan.pddRescanning;
        scan.pddRescanning = false;
        if (result == null) {
            if (wasPddRescan) {
                finishHistoryDetail(idx, "部分已完成", COLOR_WARN, true);
                return;
            }
            updatePlatformRow(idx, "失败（" + failureLabel("SCRIPT_EMPTY") + "）", COLOR_DANGER);
            platformRowFromScan[idx] = true;
            markMainPlatformStale(idx);
            advanceScanPlatform();
            return;
        }
        String state = result.optString("state", "failure");
        if ("login".equals(state)) {
            if (wasPddRescan) {
                finishHistoryDetail(idx, "详情需登录", COLOR_WARN, true);
                return;
            }
            updatePlatformRow(idx, "需登录", COLOR_WARN);
            platformRowFromScan[idx] = true;
            markMainPlatformStale(idx);
            advanceScanPlatform();
            return;
        }
        if ("captcha".equals(state)) {
            if (wasPddRescan) {
                finishHistoryDetail(idx, "详情需验证", COLOR_WARN, true);
                return;
            }
            updatePlatformRow(idx, "需验证", COLOR_WARN);
            platformRowFromScan[idx] = true;
            markMainPlatformStale(idx);
            advanceScanPlatform();
            return;
        }
        if ("empty".equals(state)) {
            if (wasPddRescan) {
                finishHistoryDetail(idx, "部分已完成", COLOR_WARN, true);
                return;
            }
            updatePlatformRow(idx, "暂无当前在途订单", COLOR_SECONDARY);
            platformRowFromScan[idx] = true;
            clearMainPlatformEntry(idx);
            advanceScanPlatform();
            return;
        }
        if ("stopped".equals(state)) {
            updatePlatformRow(idx, "已停止", COLOR_SECONDARY);
            platformRowFromScan[idx] = true;
            markMainPlatformStale(idx);
            advanceScanPlatform();
            return;
        }
        if (!"ok".equals(state)) {
            if (wasPddRescan) {
                finishHistoryDetail(idx, "部分已完成", COLOR_WARN, true);
                return;
            }
            String reason = result.optString("reason", "");
            updatePlatformRow(idx, "失败（" + failureLabel(reason) + "）", COLOR_DANGER);
            platformRowFromScan[idx] = true;
            markMainPlatformStale(idx);
            advanceScanPlatform();
            return;
        }
        int orderCount = clampInt(result.optInt("orderCount", 0), 0, 9999);
        if (orderCount <= 0) {
            if (wasPddRescan) {
                finishHistoryDetail(idx, "部分已完成", COLOR_WARN, true);
                return;
            }
            updatePlatformRow(idx, "失败（" + failureLabel("LIST_UNRECOGNIZED") + "）", COLOR_DANGER);
            platformRowFromScan[idx] = true;
            markMainPlatformStale(idx);
            advanceScanPlatform();
            return;
        }
        if (wasPddRescan) {
            scan.pendingSpaTargets.clear();
            JSONArray rescanSpa = result.optJSONArray("spaTargets");
            int remaining = Math.max(0, scan.selected - scan.attempted);
            for (int n = 0; rescanSpa != null && n < rescanSpa.length() && scan.pendingSpaTargets.size() < remaining; n++) {
                JSONObject st = rescanSpa.optJSONObject(n);
                if (st == null) continue;
                String tok = st.optString("token", "");
                if (tok.isEmpty()) continue;
                String cardKey = st.optString("cardKey", "");
                if (scan.visitedPddIndices.contains(n)) continue;
                if (!cardKey.isEmpty() && scan.visitedPddCardKeys.contains(cardKey)) continue;
                scan.pendingSpaTargets.addLast(new SpaTarget(
                    tok,
                    sanitizeUiField(st.optString("label", ""), 24),
                    st.optString("entryMode", ""),
                    cardKey,
                    n
                ));
            }
            if (scan.pendingSpaTargets.isEmpty()) {
                finishHistoryDetail(idx, "", COLOR_WARN, true);
                return;
            }
            loadNextHistoryDetail();
            return;
        }
        int eligibleCount = clampInt(result.optInt("eligibleCount", 0), 0, 9999);
        if (eligibleCount == 0) {
            updatePlatformRow(idx, "暂无当前在途订单", COLOR_SECONDARY);
            platformRowFromScan[idx] = true;
            clearMainPlatformEntry(idx);
            advanceScanPlatform();
            return;
        }
        String base = "读到 " + eligibleCount + " 单";
        scan.currentBaseSummary = base;
        scan.pendingUrls.clear();
        scan.pendingSpaTargets.clear();
        scan.visitedPddCardKeys.clear();
        scan.visitedPddIndices.clear();
        scan.pddRescanning = false;
        scan.pddNeedsListReload = false;
        scan.pddRescanCount = 0;
        scan.attempted = scan.readable = scan.withCode = scan.withPoint = 0;
        JSONArray targets = result.optJSONArray("detailTargets");
        if (targets != null) {
            for (int n = 0; n < Math.min(5, targets.length()); n++) {
                JSONObject target = targets.optJSONObject(n);
                if (target == null) continue;
                String url = target.optString("url", "");
                if (isTrustedDetailForPlatform(url, platform) && !scan.pendingUrls.contains(url)) {
                    scan.pendingUrls.addLast(url);
                }
            }
        }
        String first = result.optString("autoDetailUrl", "");
        if (scan.pendingUrls.isEmpty() && isTrustedDetailForPlatform(first, platform)) {
            scan.pendingUrls.addLast(first);
        }
        if (PDD_PLATFORM.equals(platform)) {
            JSONArray spaArr = result.optJSONArray("spaTargets");
            int room = Math.max(0, 5 - scan.pendingUrls.size());
            for (int n = 0; spaArr != null && n < spaArr.length() && scan.pendingSpaTargets.size() < room; n++) {
                JSONObject st = spaArr.optJSONObject(n);
                if (st == null) continue;
                String tok = st.optString("token", "");
                if (tok.isEmpty()) continue;
                scan.pendingSpaTargets.addLast(new SpaTarget(
                    tok,
                    sanitizeUiField(st.optString("label", ""), 24),
                    st.optString("entryMode", ""),
                    st.optString("cardKey", ""),
                    n
                ));
            }
        }
        scan.selected = scan.pendingUrls.size() + scan.pendingSpaTargets.size();
        if (scan.selected == 0) {
            String reason = result.optString("targetReason", "");
            String hint = "未找到可用物流入口";
            if (result.optInt("eligibleCount", -1) == 0) hint = "没有符合条件的订单";
            else if (reason.contains("JD_DETAIL_URL_REJECTED")) hint = "详情地址与订单未能对应";
            else if (reason.contains("JD_WINDOW_OPEN_NOT_CALLED")) hint = "订单详情未返回链接";
            else if (reason.contains("JD_ORDER_ID_AMBIGUOUS")) hint = "订单号不唯一"; else if (reason.contains("JD_DETAIL_CONTROL_AMBIGUOUS")) hint = "详情按钮不唯一"; else if (reason.contains("JD_WINDOW_OPEN_AMBIGUOUS")) hint = "详情弹窗不唯一"; else if(reason.contains("AMBIGUOUS")) hint = "其他入口不唯一";
            else if (reason.contains("JD_ORDER_ID_MISSING")) hint = "无法确认订单号";
            else if (reason.contains("JD_CARD_NOT_COMPLETED")) hint = "订单状态暂不可查";
            else if (reason.contains("JD_CARD_NO_LOGISTICS")) hint = "无物流摘要";
            else if (reason.contains("JD_DETAIL_CONTROL_MISSING")) hint = "未找到订单详情入口";
            else if (reason.contains("JD_DETAIL_CONTROL_UNSAFE")) hint = "详情入口未通过安全校验";
            else if (reason.contains("JD_DETAIL_HREF_REJECTED")) hint = "详情链接未通过校验";
            updatePlatformRow(idx, base + " · " + hint, COLOR_WARN);
            platformRowFromScan[idx] = true;
            markMainPlatformStale(idx);
            advanceScanPlatform();
            return;
        }
        int pBase = syncBaseForPlatform(idx);
        int pSpan = syncSpanForPlatform();
        updateSyncProgress(pBase + (pSpan * 42) / 100, "正在读取" + PLATFORM_LABELS[idx] + "在途订单（共 " + scan.selected + " 单）…");
        loadNextHistoryDetail();
    }

    private void loadNextHistoryDetail() {
        if (scan == null || scan.token != runSeq || !automationRunning) return;
        final int idx = scan.index;
        if (idx < 0 || idx >= PLATFORMS.length || (idx == PDD_PLATFORM_INDEX && !isDesktopWindow())) {
            advanceScanPlatform();
            return;
        }
        if (idx == PDD_PLATFORM_INDEX && !scan.pendingSpaTargets.isEmpty() && !scan.pddNeedsListReload) {
            SpaTarget target = scan.pendingSpaTargets.removeFirst();
            scan.visitedPddIndices.add(target.sourceIndex);
            if (target.cardKey != null && !target.cardKey.isEmpty()) {
                scan.visitedPddCardKeys.add(target.cardKey);
            } else {
                scan.visitedPddCardKeys.add("slot:" + scan.attempted);
            }
            scan.attempted++;
            scan.currentOrderStatusLabel = target.label == null ? "" : target.label;
            scan.currentDetailStarted = true;
            flow = FLOW_SCAN_PDD_SPA;
            flowToken = runSeq;
            flowPlatform = PDD_PLATFORM;
            flowDeadline = System.currentTimeMillis() + DETAIL_TIMEOUT_MS;
            flowNavCount = flowFollowCount = 0;
            waitingForPageLoad = false;
            pageLoading = false;
            updatePlatformRow(idx, scan.currentBaseSummary + " · 正在读取 " + scan.attempted + "/" + scan.selected, COLOR_PRIMARY);
            updateStatus("正在同步拼多多物流 " + scan.attempted + "/" + scan.selected);
            {
                int base = syncBaseForPlatform(idx);
                int span = syncSpanForPlatform();
                int dBase = base + (span * 42) / 100;
                int dSpan = (span * 54) / 100;
                int nextP = dBase + (scan.selected > 0 ? ((scan.attempted - 1) * dSpan) / scan.selected : 0);
                updateSyncProgress(nextP, "正在读取拼多多物流 " + scan.attempted + "/" + scan.selected + "…");
            }
            armWatchdog();
            startJsJob(JOB_SPA_DETAIL, "spaDetail", makeSpaParams(PDD_PLATFORM, target.token, scan.currentOrderStatusLabel, "current"), runSeq, pageSeq, flowDeadline);
            return;
        }
        if (scan.pendingUrls.isEmpty()) {
            if (idx == PDD_PLATFORM_INDEX && scan.pddNeedsListReload && scan.attempted < scan.selected && scan.pddRescanCount < 5) {
                scan.pendingSpaTargets.clear();
                scan.pddRescanning = true;
                scan.pddRescanCount++;
                scan.pddNeedsListReload = false;
                startScanPlatformLoad();
                return;
            }
            advanceScanPlatform();
            return;
        }
        String url = scan.pendingUrls.removeFirst();
        if (idx == PDD_PLATFORM_INDEX) {
            scan.pddNeedsListReload = true;
        }
        scan.attempted++;
        scan.currentOrderStatusLabel = "";
        scan.currentDetailStarted = true;
        flow = FLOW_SCAN_DETAIL;
        flowToken = runSeq;
        flowPlatform = PLATFORMS[idx];
        flowDeadline = System.currentTimeMillis() + DETAIL_TIMEOUT_MS;
        flowNavCount = flowFollowCount = 0;
        flowMinPageSeq = pageSeq + 1;
        waitingForPageLoad = pageLoading = true;
        updatePlatformRow(idx, scan.currentBaseSummary + " · 正在读取 " + scan.attempted + "/" + scan.selected, COLOR_PRIMARY);
        updateStatus("正在同步" + PLATFORM_LABELS[idx] + "物流 " + scan.attempted + "/" + scan.selected);
        {
            int base = syncBaseForPlatform(idx);
            int span = syncSpanForPlatform();
            int dBase = base + (span * 42) / 100;
            int dSpan = (span * 54) / 100;
            int nextP = dBase + (scan.selected > 0 ? ((scan.attempted - 1) * dSpan) / scan.selected : 0);
            updateSyncProgress(nextP, "正在读取" + PLATFORM_LABELS[idx] + "物流 " + scan.attempted + "/" + scan.selected + "…");
        }
        armWatchdog();
        try {
            if ("jd".equals(flowPlatform) && scan.selected == 1 && url.toLowerCase(Locale.ROOT).startsWith("https://details.jd.com/normal/item.action?orderid=")) {
                final long generation = runSeq, page = pageSeq;
                final WebView active = webView;
                if (active == null) {
                    handleDetailFailure("WEBVIEW_UNAVAILABLE");
                    return;
                }
                String js = "(function(){try{var d=window.QiquSiteDriver;return !!(d&&typeof d.navigateJdDetail==='function'&&d.navigateJdDetail(" + JSONObject.quote(url) + "));}catch(e){return null;}})()";
                active.evaluateJavascript(js, new ValueCallback<String>() {
                    @Override public void onReceiveValue(String result) {
                        if (destroying || active != webView || generation != runSeq || page != pageSeq ||
                            flow != FLOW_SCAN_DETAIL || !waitingForPageLoad || !automationRunning) return;
                        if ("false".equals(result)) active.loadUrl(url);
                        else if (!"true".equals(result)) handleDetailFailure("BLOCKED_NAVIGATION");
                    }
                });
                return;
            }
            webView.loadUrl(url);
        } catch (RuntimeException e) {
            handleDetailFailure("LOAD_ERROR");
        }
    }

    private void finishHistoryDetail(int idx, String suffix, int color, boolean halt) {
        if (scan == null || scan.token != runSeq || idx != scan.index) return;
        if (color == COLOR_SUCCESS) scan.readable++;
        platformRowFromScan[idx] = true;
        boolean hasMorePddReload = idx == PDD_PLATFORM_INDEX && scan.pddNeedsListReload
            && scan.attempted < scan.selected && scan.pddRescanCount < 5;
        if (!halt && (!scan.pendingUrls.isEmpty() || !scan.pendingSpaTargets.isEmpty() || hasMorePddReload)) {
            loadNextHistoryDetail();
            return;
        }
        scan.pendingUrls.clear();
        scan.pendingSpaTargets.clear();
        String summary = scan.currentBaseSummary + " · 物流 " + scan.readable + "/" + scan.selected;
        if (scan.readable > 0) summary += " · 取件码 " + scan.withCode + " · 位置 " + scan.withPoint;
        if ((halt || scan.readable == 0) && suffix != null && !suffix.isEmpty()) summary += " · " + suffix;
        updatePlatformRow(idx, summary, scan.readable == scan.selected ? COLOR_SUCCESS : COLOR_WARN);
        boolean fullSuccess = color == COLOR_SUCCESS && !halt
            && scan.readable > 0 && scan.readable == scan.selected;
        if (fullSuccess) {
            commitMainPlatformSuccess(idx, scan.pendingSummaries);
        } else {
            markMainPlatformStale(idx);
        }
        scan.pendingSummaries.clear();
        advanceScanPlatform();
    }

    private boolean isTrustedDetailForPlatform(String url, String platform) {
        if (url == null || platform == null) return false;
        if (!UrlPolicy.isAllowedHttps(url)) return false;
        String urlPlatform = UrlPolicy.platformForUrl(url);
        if (!platform.equals(urlPlatform) || !isNavigationAllowed(url)) return false;
        Uri dest = Uri.parse(url);
        String host = dest.getHost();
        String path = dest.getEncodedPath();
        if (host == null || path == null || path.contains("..") || path.contains("%")) return false;
        if ("jd".equals(platform)) {
            if (host.equals("details.jd.com")) return path.equals("/normal/item.action");
            if (host.equals("wl.jd.com")) return path.matches("/track(\\.action)?(/.*)?");
            if (host.equals("track.jd.com")) return path.matches("/((track|tracking|waybill|detail)(/.*)?)?");
            if (host.equals("order.jd.com")) return path.matches("/center/(orderDetail|order_detail|detail|order/).*");
            return host.equals("m.jd.com") && path.matches("/order/(orderDetail|detail|track|logistics).*");
        }
        if ("taobao".equals(platform)) {
            if (host.equals("market.m.taobao.com")) return path.equals("/app/dinamic/pc-trade-logistics/home.html");
            if (host.equals("detail.i56.taobao.com")) return path.equals("/trace/trace_detail.htm");
            return host.matches("(buyertrade|trade|wuliu|h5\\.m|m)\\.taobao\\.com")
                && path.matches("/(trade/detail/.*|user/order_detail\\.htm|user/logistics.*|wuliu/.*|logistics/.*)");
        }
        return PDD_PLATFORM.equals(platform)
            && host.matches("(mobile|www)\\.(yangkeduo|pinduoduo)\\.com")
            && path.matches("(?i)/(goods_express|order_detail|logistics)\\.html");
    }

    /* ------------------------------ 详情结果处理 ------------------------------ */

    private JSONObject syntheticDetailError(String reason) {
        JSONObject o = new JSONObject();
        try {
            o.put("state", "failure");
            o.put("reason", reason == null ? "DETAIL_READ_FAILED" : reason);
            o.put("outcome", "");
        } catch (JSONException ignored) { /* ignore */ }
        return o;
    }

    private void handleDetailResult(JSONObject result) {
        if (flow != FLOW_SCAN_DETAIL && flow != FLOW_MANUAL_DETAIL && flow != FLOW_SCAN_PDD_SPA) return;
        if (flowToken != runSeq) return;
        JSONObject res = result == null ? syntheticDetailError("SCRIPT_EMPTY") : result;
        String state = res.optString("state", "failure");
        if ("follow".equals(state)) {
            String followUrl = res.optString("followUrl", "");
            boolean canFollow = flowFollowCount < MAX_FOLLOW
                && System.currentTimeMillis() < flowDeadline
                && webView != null
                && isTrustedDetailForPlatform(followUrl, flowPlatform);
            if (canFollow) {
                if (flow == FLOW_SCAN_PDD_SPA && scan != null) {
                    flow = FLOW_SCAN_DETAIL;
                    scan.pddNeedsListReload = true;
                }
                flowFollowCount++;
                clearActiveJob();
                flowMinPageSeq = pageSeq + 1;
                waitingForPageLoad = true;
                pageLoading = true;
                updateStatus("正在跟随可信物流详情页…");
                try {
                    webView.loadUrl(followUrl);
                } catch (Throwable t) {
                    handleDetailFailure("LOAD_ERROR");
                }
                return;
            }
            res = syntheticDetailError("DETAIL_FOLLOW_FAILED");
            state = "failure";
        }

        if (flow == FLOW_SCAN_DETAIL || flow == FLOW_SCAN_PDD_SPA) {
            boolean wasPddSpa = flow == FLOW_SCAN_PDD_SPA;
            if (scan == null || scan.token != runSeq) {
                clearFlowOnly();
                return;
            }
            if (wasPddSpa && !res.optBoolean("restored", true)) {
                scan.pddNeedsListReload = true;
            }
            String platform = flowPlatform;
            int idx = platformIndex(platform);
            if (idx < 0) {
                clearFlowOnly();
                return;
            }
            clearActiveJob();
            clearFlowOnly();
            String detailBlock = formatDetailBlock(idx, true, res);
            appendResultBlock(detailBlock);
            String suffix;
            int color;
            boolean isOkState = "ok".equals(state);
            String outcome = res.optString("outcome", "");
            if ("login".equals(state)) {
                suffix = "详情需登录";
                color = COLOR_WARN;
            } else if ("captcha".equals(state)) {
                suffix = "详情需验证";
                color = COLOR_WARN;
            } else if ("unexpected_page".equals(state)) {
                suffix = "详情页不可用";
                color = COLOR_DANGER;
            } else if (isOkState || "no_logistics".equals(state) || "ambiguous".equals(state)
                || "unrecognized".equals(state) || "timeout".equals(state)) {
                if ("ok".equals(outcome)) {
                    suffix = "详情可读";
                    color = COLOR_SUCCESS;
                } else if ("no_logistics".equals(outcome)) {
                    suffix = "详情无物流";
                    color = COLOR_WARN;
                } else if ("timeout".equals(outcome)) {
                    suffix = "详情超时";
                    color = COLOR_WARN;
                } else {
                    suffix = "详情失败";
                    color = COLOR_DANGER;
                }
            } else {
                suffix = "详情失败";
                color = COLOR_DANGER;
            }
            if (color == COLOR_SUCCESS) {
                JSONArray packages = res.optJSONArray("packages");
                boolean hasCode = false, hasPoint = false;
                for (int p = 0; packages != null && p < Math.min(5, packages.length()); p++) {
                    JSONObject item = packages.optJSONObject(p);
                    if (item == null) continue;
                    hasCode |= !sanitizePickupCode(item.optString("pickupCode", "")).isEmpty();
                    String point = sanitizeUiField(item.optString("pickupPoint", ""), 80);
                    hasPoint |= !point.isEmpty() && !point.startsWith("未识别");
                }
                if (hasCode) scan.withCode++;
                if (hasPoint) scan.withPoint++;
                scan.pendingSummaries.add(detailBlock);
            }
            finishHistoryDetail(idx, suffix, color, "login".equals(state) || "captcha".equals(state) || "unexpected_page".equals(state) || "stopped".equals(state));
            return;
        }

        // 手动验证当前页。
        String platform = flowPlatform;
        int idx = platformIndex(platform);
        clearActiveJob();
        clearFlowOnly();
        if (idx < 0) return;
        appendResultBlock(formatDetailBlock(idx, false, res));
        String outcome = res.optString("outcome", "");
        String manualSummary;
        int rowColor;
        String statusText;
        if ("login".equals(state)) {
            manualSummary = "需登录";
            rowColor = COLOR_WARN;
            statusText = "当前页需要登录，请在页面中手动登录后重试。";
        } else if ("captcha".equals(state)) {
            manualSummary = "需验证";
            rowColor = COLOR_WARN;
            statusText = "当前页需要完成验证，请先在页面中手动完成验证。";
        } else if ("unexpected_page".equals(state)) {
            manualSummary = "非详情页";
            rowColor = COLOR_WARN;
            statusText = "当前不是可信订单详情页；请手动打开订单详情后再点“验证当前页”。";
        } else if ("ok".equals(state) || "no_logistics".equals(state) || "ambiguous".equals(state)
            || "unrecognized".equals(state) || "timeout".equals(state)) {
            if ("ok".equals(outcome)) {
                manualSummary = "已读详情";
                rowColor = COLOR_SUCCESS;
                statusText = "验证完成：已提取状态、取件码与位置，仅在本机界面展示。";
            } else if ("no_logistics".equals(outcome)) {
                manualSummary = "无物流";
                rowColor = COLOR_WARN;
                statusText = "验证完成：详情页明确显示暂无物流信息，或未读取到物流信息。";
            } else if ("timeout".equals(outcome)) {
                manualSummary = "读取超时";
                rowColor = COLOR_WARN;
                statusText = "验证完成：详情页读取超时，请等待页面加载后重试。";
            } else {
                manualSummary = "识别失败";
                rowColor = COLOR_DANGER;
                statusText = "验证完成：未识别到有效物流信息（仅显示脱敏失败原因）。";
            }
        } else {
            manualSummary = "验证失败";
            rowColor = COLOR_DANGER;
            statusText = "详情验证失败（" + failureLabel(res.optString("reason", "")) + "）。";
        }
        if (!platformRowFromScan[idx]) {
            updatePlatformRow(idx, "手动验证：" + manualSummary, rowColor);
        }
        updateStatus(statusText);
        if (uiMode == UI_MODE_WEB) {
            setUiMode(UI_MODE_DASHBOARD);
        }
    }

    private void handleDetailFailure(String reason) {
        if ((flow == FLOW_SCAN_DETAIL || flow == FLOW_SCAN_PDD_SPA) && flowToken == runSeq) {
            if (scan == null || scan.token != runSeq) {
                clearFlowOnly();
                return;
            }
            String platform = flowPlatform;
            int idx = platformIndex(platform);
            if (idx < 0) {
                clearFlowOnly();
                return;
            }
            JSONObject res = syntheticDetailError(reason);
            clearActiveJob();
            clearFlowOnly();
            appendResultBlock(formatDetailBlock(idx, true, res));
            finishHistoryDetail(idx, failureLabel(reason), COLOR_DANGER, true);
            return;
        }
        if (flow == FLOW_MANUAL_DETAIL && flowToken == runSeq) {
            String platform = flowPlatform;
            int idx = platformIndex(platform);
            JSONObject res = syntheticDetailError(reason);
            clearActiveJob();
            clearFlowOnly();
            if (idx < 0) return;
            appendResultBlock(formatDetailBlock(idx, false, res));
            if (!platformRowFromScan[idx]) {
                updatePlatformRow(idx, "手动验证：" + ("TIMEOUT".equals(reason) ? "读取超时" : "失败"), COLOR_DANGER);
            }
            updateStatus("详情验证未完成（" + failureLabel(reason) + "）。");
            if (uiMode == UI_MODE_WEB) {
                setUiMode(UI_MODE_DASHBOARD);
            }
        }
    }

    /* ------------------------------ 固定文案与结果格式 ------------------------------ */

    private String failureLabel(String reason) {
        if (reason == null) return "页面识别失败";
        if ("TIMEOUT".equals(reason)) return "读取超时";
        if ("TLS_FAILED".equals(reason)) return "HTTPS 证书校验失败";
        if ("LOAD_ERROR".equals(reason)) return "页面加载失败";
        if ("BLOCKED_NAVIGATION".equals(reason) || "UNTRUSTED_TOP_URL".equals(reason) || "PAGE_UNEXPECTED".equals(reason)) {
            return "页面被拦截或不在允许范围";
        }
        if ("NAV_LIMIT".equals(reason)) return "页面跳转过多";
        if ("SCRIPT_INJECT_FAILED".equals(reason) || "SCRIPT_START_FAILED".equals(reason)
            || "SCRIPT_LOST".equals(reason) || "SCRIPT_UNAVAILABLE".equals(reason)
            || "LIBS_MISSING".equals(reason) || "SCRIPT_BAD_RESULT".equals(reason)
            || "SCRIPT_POLL_FAILED".equals(reason) || "SCRIPT_EMPTY".equals(reason)) {
            return "页面脚本未就绪";
        }
        if ("DETAIL_FOLLOW_FAILED".equals(reason)) return "物流详情链接跟随失败";
        if ("PERMISSION_DENIED".equals(reason)) return "无页面访问权限";
        if ("DETAIL_DRIVER_ERROR".equals(reason) || "DETAIL_PARSE_FAILED".equals(reason)) return "页面读取失败";
        if ("DETAIL_READ_FAILED".equals(reason)) return "未读取到物流信息";
        if ("NOT_LIST_PAGE".equals(reason)) return "当前未停留在订单列表页";
        if ("SPA_DETAIL_NOT_OPENED".equals(reason)) return "点击查看物流未打开详情";
        if ("PDD_MORE_DETAIL_NOT_FOUND".equals(reason)) return "更多菜单未找到查看物流";
        if ("PDD_MORE_DETAIL_UNSAFE".equals(reason)) return "更多菜单入口未通过安全校验";
        if ("PDD_MORE_DETAIL_AMBIGUOUS".equals(reason)) return "更多菜单物流入口不唯一";
        if ("PDD_MORE_CONTROL_UNAVAILABLE".equals(reason) || "SPA_CONTROL_UNAVAILABLE".equals(reason)) {
            return "物流按钮已失效";
        }
        if ("SPA_DYNAMIC_TIMEOUT".equals(reason)) return "动态详情加载超时";
        if ("SPA_UNTRUSTED_NAVIGATION".equals(reason)) return "跳转不在官方可信范围";
        if ("CARD_TOKEN_MISSING".equals(reason)) return "订单卡片标识已失效";
        if ("EXPLICIT_NO_LOGISTICS".equals(reason)) return "暂无物流信息";
        if ("DETAIL_EMPTY_SHELL".equals(reason)) return "详情页为空或未就绪";
        if ("MULTIPLE_PACKAGES_UNSPLIT".equals(reason)) return "多个包裹或标识无法安全拆分";
        if ("NO_LOGISTICS_IDENTIFIER".equals(reason)) return "未识别到有效运单号或取件码";
        if ("RENDERER_GONE".equals(reason)) return "页面渲染中断";
        if ("WEBVIEW_UNAVAILABLE".equals(reason)) return "页面组件不可用";
        if ("LIST_PREPARE_FAILED".equals(reason) || "LIST_SCAN_FAILED".equals(reason)
            || "LIST_UNRECOGNIZED".equals(reason)) {
            return "页面识别失败";
        }
        return "页面识别失败";
    }

    private String formatDetailBlock(int platformIdx, boolean auto, JSONObject result) {
        String platformLabel = platformIdx >= 0 && platformIdx < PLATFORM_LABELS.length
            ? PLATFORM_LABELS[platformIdx] : "平台";
        StringBuilder sb = new StringBuilder();
        sb.append("【").append(platformLabel).append(" · ").append(auto && scan != null ? "在途订单 " + scan.attempted : "手动验证").append("】\n");
        if (result == null) {
            sb.append("结果：读取失败（").append(failureLabel("SCRIPT_EMPTY")).append("）");
            return sb.toString();
        }
        String state = result.optString("state", "failure");
        String reason = result.optString("reason", "");
        String outcome = result.optString("outcome", "");
        String orderLabel = sanitizeUiField(result.optString("orderStatusLabel", ""), 24);
        if (!orderLabel.isEmpty()) {
            sb.append("订单状态：").append(orderLabel).append("\n");
        }

        boolean extractionState = "ok".equals(state) || "no_logistics".equals(state)
            || "ambiguous".equals(state) || "unrecognized".equals(state) || "timeout".equals(state);
        if (!extractionState) {
            if ("login".equals(state)) {
                sb.append("结果：需登录（请手动登录后重试）");
            } else if ("captcha".equals(state)) {
                sb.append("结果：需验证（请手动完成验证后重试）");
            } else if ("unexpected_page".equals(state)) {
                if ("NOT_DETAIL_PAGE".equals(reason)) {
                    sb.append("结果：当前页不是订单详情页，请手动打开详情后再验证");
                } else {
                    sb.append("结果：当前页未通过可信页面校验，已阻止读取");
                }
            } else if ("stopped".equals(state)) {
                sb.append("结果：已停止");
            } else {
                sb.append("结果：读取失败（").append(failureLabel(reason)).append("）");
            }
            return sb.toString();
        }

        JSONArray packages = result.optJSONArray("packages");
        int packageCount = Math.max(result.optInt("packageCount", 0), packages == null ? 0 : packages.length());
        if (packages == null || packages.length() == 0) {
            String label;
            if ("ok".equals(outcome)) label = "已读取";
            else if ("no_logistics".equals(outcome)) label = "无物流信息";
            else if ("timeout".equals(outcome)) label = "读取超时";
            else label = "未识别到有效物流信息";
            sb.append("结果：").append(label);
            if (!reason.isEmpty()) {
                sb.append("\n原因：").append(failureLabel(mapDebugReason(reason)));
            }
            return sb.toString();
        }

        int shown = 0;
        for (int i = 0; i < packages.length() && shown < 5; i++) {
            JSONObject p = packages.optJSONObject(i);
            if (p == null) continue;
            if (shown > 0) sb.append("\n");
            String pState = p.optString("state", "");
            String stateLabel = sanitizeUiField(p.optString("stateLabel", ""), 30);
            boolean readable = "ok".equals(pState) || "no_pickup_code".equals(pState) || "trace_only".equals(pState);
            if (packageCount > 1) {
                sb.append("包裹 ").append(i + 1).append("/").append(packageCount).append(" · ")
                    .append(stateLabel.isEmpty() ? (readable ? "已读取" : "未读取") : stateLabel).append("\n");
            } else if (!stateLabel.isEmpty() && readable) {
                sb.append("结果：").append(stateLabel).append("\n");
            }
            if (readable) {
                String status = sanitizeUiField(p.optString("logisticsStatus", ""), 30);
                if (!status.isEmpty()) sb.append("物流状态：").append(status).append("\n");
                String code = sanitizePickupCode(p.optString("pickupCode", ""));
                sb.append("取件码：").append(code.isEmpty() ? "未识别" : code).append("\n");
                String loc = sanitizeUiField(p.optString("pickupPoint", ""), 80);
                sb.append("取件位置：").append(loc.isEmpty() ? "未识别取件位置" : loc).append("\n");
                String carrier = sanitizeUiField(p.optString("carrier", ""), 24);
                if (!carrier.isEmpty() && !"未识别快递公司".equals(carrier)) {
                    sb.append("承运：").append(carrier).append("\n");
                }
                String node = sanitizeUiField(p.optString("latestNode", ""), 160);
                String time = sanitizeUiField(p.optString("latestNodeTime", ""), 32);
                if (!node.isEmpty()) {
                    sb.append("最新节点：").append(node);
                    if (!time.isEmpty()) sb.append("（").append(time).append("）");
                    sb.append("\n");
                }
                String warn = sanitizeUiField(p.optString("historicalCodeWarning", ""), 40);
                if (!code.isEmpty() && !warn.isEmpty()) {
                    sb.append("提示：").append(warn).append("\n");
                }
            } else {
                String fail = sanitizeUiField(p.optString("failureReasonLabel", ""), 80);
                sb.append("状态：").append(stateLabel.isEmpty() ? "未读取到物流信息" : stateLabel).append("\n");
                if (!fail.isEmpty()) sb.append("原因：").append(fail).append("\n");
            }
            shown++;
        }
        if (packageCount > shown) {
            sb.append("另有 ").append(packageCount - shown).append(" 个包裹未在当前界面展开。\n");
        }
        while (sb.length() > 0 && sb.charAt(sb.length() - 1) == '\n') {
            sb.setLength(sb.length() - 1);
        }
        return sb.toString();
    }

    private String mapDebugReason(String reason) {
        if (reason == null) return "";
        if (reason.indexOf("EXPLICIT_NO_LOGISTICS") >= 0) return "EXPLICIT_NO_LOGISTICS";
        if (reason.indexOf("EMPTY_SHELL") >= 0) return "DETAIL_EMPTY_SHELL";
        if (reason.indexOf("MULTIPLE") >= 0 || reason.indexOf("AMBIGUOUS") >= 0) return "MULTIPLE_PACKAGES_UNSPLIT";
        return reason;
    }

    private String sanitizePickupCode(String value) {
        if (value == null) return "";
        String s = value.replaceAll("\\s+", "").toUpperCase(Locale.ROOT);
        if (s.length() < 1 || s.length() > 20) return "";
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (!((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-')) return "";
        }
        return s;
    }

    private String sanitizeUiField(String value, int max) {
        if (value == null) return "";
        StringBuilder sb = new StringBuilder();
        boolean lastSpace = false;
        for (int i = 0; i < value.length() && sb.length() < max + 32; i++) {
            char c = value.charAt(i);
            if (c == '\n' || c == '\r' || c == '\t' || c == ' ' || c == '\u00a0') {
                if (!lastSpace && sb.length() > 0) {
                    sb.append(' ');
                    lastSpace = true;
                }
            } else if (c < 0x20 || c == 0x7f) {
                // 丢弃控制字符
            } else {
                sb.append(c);
                lastSpace = false;
            }
        }
        String s = sb.toString().trim();
        s = s.replaceAll("(?i)https?://\\S+", " ");
        s = s.replaceAll("(?i)javascript:\\S+", " ");
        s = s.replaceAll("\\s+", " ").trim();
        if (s.length() > max) s = s.substring(0, max).trim();
        return s;
    }

    private String sanitizeUiBlock(String value, int max) {
        if (value == null) return "";
        String[] lines = value.replace("\r\n", "\n").replace('\r', '\n').split("\n");
        StringBuilder out = new StringBuilder();
        for (int i = 0; i < lines.length; i++) {
            String clean = sanitizeUiField(lines[i], 200);
            if (clean.isEmpty()) continue;
            if (out.length() > 0) out.append('\n');
            out.append(clean);
            if (out.length() >= max) break;
        }
        String s = out.toString().trim();
        if (s.length() > max) s = s.substring(0, max).trim();
        return s;
    }

    private int clampInt(int value, int min, int max) {
        if (value < min) return min;
        if (value > max) return max;
        return value;
    }

    /** 原生自绘圆头线条图标：同步、模块、设置；不依赖字体、emoji 或外部资源。 */
    private final class LineIconView extends View {
        private final Paint iconPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF arcRect = new RectF();
        private final Path iconPath = new Path();
        private final int kind;
        private int iconColor;

        LineIconView(Context context, int kind, int color) {
            super(context);
            this.kind = kind;
            this.iconColor = color;
            setWillNotDraw(false);
            setClickable(false);
            setFocusable(false);
            setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
            iconPaint.setAntiAlias(true);
            iconPaint.setStyle(Paint.Style.STROKE);
            iconPaint.setStrokeCap(Paint.Cap.ROUND);
            iconPaint.setStrokeJoin(Paint.Join.ROUND);
            iconPaint.setColor(color);
        }

        void setIconColor(int color) {
            if (iconColor == color) return;
            iconColor = color;
            iconPaint.setColor(color);
            invalidate();
        }

        @Override
        protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            int width = getWidth();
            int height = getHeight();
            if (canvas == null || width <= 0 || height <= 0) return;
            float size = Math.min(width, height);
            float cx = width * 0.5f;
            float cy = height * 0.5f;
            float stroke = Math.max(dp(2), size * 0.068f);
            iconPaint.setColor(iconColor);
            iconPaint.setStyle(Paint.Style.STROKE);
            iconPaint.setStrokeWidth(stroke);
            iconPaint.setStrokeCap(Paint.Cap.ROUND);
            iconPaint.setStrokeJoin(Paint.Join.ROUND);

            if (kind == HOME_ICON_SYNC) {
                float radius = size * 0.30f;
                arcRect.set(cx - radius, cy - radius, cx + radius, cy + radius);
                canvas.drawArc(arcRect, -62f, 292f, false, iconPaint);
                float endAngle = 230f;
                float rad = (float) Math.toRadians(endAngle);
                float tipX = cx + radius * (float) Math.cos(rad);
                float tipY = cy + radius * (float) Math.sin(rad);
                float arrowLen = size * 0.17f;
                float backAngle = endAngle - 90f;
                for (int i = -1; i <= 1; i += 2) {
                    float wingAngle = (float) Math.toRadians(backAngle + i * 34f);
                    canvas.drawLine(tipX, tipY,
                        tipX + arrowLen * (float) Math.cos(wingAngle),
                        tipY + arrowLen * (float) Math.sin(wingAngle), iconPaint);
                }
            } else if (kind == HOME_ICON_MODULES) {
                float gap = size * 0.085f;
                float side = (size * 0.60f - gap) * 0.5f;
                float left = cx - (side + gap * 0.5f);
                float top = cy - (side + gap * 0.5f);
                float corner = side * 0.26f;
                for (int row = 0; row < 2; row++) {
                    for (int col = 0; col < 2; col++) {
                        float x = left + col * (side + gap);
                        float y = top + row * (side + gap);
                        canvas.drawRoundRect(x, y, x + side, y + side, corner, corner, iconPaint);
                    }
                }
            } else if (kind == HOME_ICON_HOME) {
                float left = cx - size * 0.29f;
                float right = cx + size * 0.29f;
                float eaveY = cy - size * 0.04f;
                float topY = cy - size * 0.29f;
                float bottomY = cy + size * 0.28f;
                canvas.drawLine(cx - size * 0.35f, eaveY, cx, topY, iconPaint);
                canvas.drawLine(cx, topY, cx + size * 0.35f, eaveY, iconPaint);
                canvas.drawLine(left, eaveY, left, bottomY, iconPaint);
                canvas.drawLine(right, eaveY, right, bottomY, iconPaint);
                canvas.drawLine(left, bottomY, right, bottomY, iconPaint);
                float doorHalf = size * 0.075f;
                float doorTop = cy + size * 0.11f;
                canvas.drawLine(cx - doorHalf, bottomY, cx - doorHalf, doorTop, iconPaint);
                canvas.drawLine(cx + doorHalf, bottomY, cx + doorHalf, doorTop, iconPaint);
                canvas.drawLine(cx - doorHalf, doorTop, cx + doorHalf, doorTop, iconPaint);
            } else if (kind == HOME_ICON_PROFILE) {
                canvas.drawCircle(cx, cy - size * 0.14f, size * 0.135f, iconPaint);
                arcRect.set(cx - size * 0.28f, cy + size * 0.06f,
                    cx + size * 0.28f, cy + size * 0.36f);
                canvas.drawArc(arcRect, 200f, 140f, false, iconPaint);
            } else if (kind == HOME_ICON_GAMEPAD) {
                float topY = cy - size * 0.20f;
                float bridgeY = cy + size * 0.10f;
                iconPath.reset();
                iconPath.moveTo(cx - size * 0.20f, topY);
                iconPath.lineTo(cx + size * 0.20f, topY);
                iconPath.cubicTo(cx + size * 0.32f, topY,
                    cx + size * 0.37f, cy - size * 0.06f,
                    cx + size * 0.37f, cy + size * 0.10f);
                iconPath.cubicTo(cx + size * 0.37f, cy + size * 0.23f,
                    cx + size * 0.26f, cy + size * 0.27f,
                    cx + size * 0.19f, cy + size * 0.21f);
                iconPath.quadTo(cx + size * 0.13f, bridgeY, cx + size * 0.09f, bridgeY);
                iconPath.lineTo(cx - size * 0.09f, bridgeY);
                iconPath.quadTo(cx - size * 0.13f, bridgeY, cx - size * 0.19f, cy + size * 0.21f);
                iconPath.cubicTo(cx - size * 0.26f, cy + size * 0.27f,
                    cx - size * 0.37f, cy + size * 0.23f,
                    cx - size * 0.37f, cy + size * 0.10f);
                iconPath.cubicTo(cx - size * 0.37f, cy - size * 0.06f,
                    cx - size * 0.32f, topY,
                    cx - size * 0.20f, topY);
                iconPath.close();
                canvas.drawPath(iconPath, iconPaint);

                float padCx = cx - size * 0.17f;
                float padCy = cy - size * 0.04f;
                float arm = size * 0.075f;
                canvas.drawLine(padCx - arm, padCy, padCx + arm, padCy, iconPaint);
                canvas.drawLine(padCx, padCy - arm, padCx, padCy + arm, iconPaint);

                iconPaint.setStyle(Paint.Style.FILL);
                float dotR = Math.max(dp(1), size * 0.042f);
                canvas.drawCircle(cx + size * 0.13f, cy - size * 0.01f, dotR, iconPaint);
                canvas.drawCircle(cx + size * 0.22f, cy - size * 0.08f, dotR, iconPaint);
                iconPaint.setStyle(Paint.Style.STROKE);
            } else {
                float left = cx - size * 0.31f;
                float right = cx + size * 0.31f;
                float knobRadius = size * 0.075f;
                float knobGap = knobRadius + stroke * 1.2f;
                float[] knobX = {cx - size * 0.11f, cx + size * 0.13f, cx - size * 0.02f};
                float[] rowY = {cy - size * 0.21f, cy, cy + size * 0.21f};
                for (int i = 0; i < 3; i++) {
                    float y = rowY[i];
                    float kx = knobX[i];
                    if (kx - knobGap > left) {
                        canvas.drawLine(left, y, kx - knobGap, y, iconPaint);
                    }
                    if (right > kx + knobGap) {
                        canvas.drawLine(kx + knobGap, y, right, y, iconPaint);
                    }
                    canvas.drawCircle(kx, y, knobRadius, iconPaint);
                }
            }
        }
    }
}
