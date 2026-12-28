package cn.qiqu.pilot;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.Application;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.res.AssetManager;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ClientCertRequest;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.GeolocationPermissions;
import android.webkit.HttpAuthHandler;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.webkit.PermissionRequest;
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
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * External module isolated account runner (slots 1..8).
 *
 * Each concrete subclass Slot1..Slot8 runs in its own non-exported process (:extra1..:extra8)
 * with an isolated WebView data directory suffix set strictly before any WebView or CookieManager
 * initialization. Only read-only JS evaluation is used (no JS bridge, no raw data retention).
 */
public class ExtraActivity extends Activity {

    /* ------------------------------ Public Contract ------------------------------ */

    public static final String EXTRA_SLOT = "slot";
    public static final String EXTRA_SYNC = "sync";
    public static final String EXTRA_WIPE = "wipe";
    public static final String EXTRA_SUMMARY = "summary";

    public static final class Slot1 extends ExtraActivity {
        @Override protected int boundSlot() { return 1; }
    }

    public static final class Slot2 extends ExtraActivity {
        @Override protected int boundSlot() { return 2; }
    }

    public static final class Slot3 extends ExtraActivity {
        @Override protected int boundSlot() { return 3; }
    }

    public static final class Slot4 extends ExtraActivity {
        @Override protected int boundSlot() { return 4; }
    }

    public static final class Slot5 extends ExtraActivity {
        @Override protected int boundSlot() { return 5; }
    }

    public static final class Slot6 extends ExtraActivity {
        @Override protected int boundSlot() { return 6; }
    }

    public static final class Slot7 extends ExtraActivity {
        @Override protected int boundSlot() { return 7; }
    }

    public static final class Slot8 extends ExtraActivity {
        @Override protected int boundSlot() { return 8; }
    }

    protected int boundSlot() {
        return -1;
    }

    /* ------------------------------ Process Isolation Gate ------------------------------ */

    private static final Object ISOLATION_LOCK = new Object();
    private static int sIsolatedSlot = -1;
    private static boolean sIsolationFailed = false;
    private static String sBoundHostsKey = null;

    /* ------------------------------ Fixed Limits & Policies ------------------------------ */

    private static final int MIN_SLOT = 1;
    private static final int MAX_SLOT = 8;
    private static final int MAX_SUMMARY_CHARS = 800;
    private static final int MAX_DRIVER_BYTES = 256 * 1024;
    private static final int MAX_URL_LENGTH = 4096;
    private static final int MAX_HOSTS = 16;
    private static final int MAX_NAME_LENGTH = 40;
    private static final int MAX_SELECTOR_LENGTH = 128;
    private static final int MAX_PHRASE_ITEMS = 32;
    private static final int MAX_PHRASE_LENGTH = 40;
    private static final int MAX_TARGETS_LIMIT = 20;

    private static final int MAX_NAV_PER_LOAD = 6;
    private static final int MAX_LIST_PAGES = 5;
    private static final int MAX_CARD_SCAN_PER_PAGE = 60;
    private static final int MAX_LIST_POLLS = 50;
    private static final int MAX_DETAIL_POLLS = 45;
    private static final int MAX_STEP_WAITS = 6;
    private static final int MAX_MORE_WAITS_PER_STEP = 3;
    private static final int MAX_JS_ERRORS = 3;

    private static final long LIST_TIMEOUT_MS = 25000L;
    private static final long DETAIL_TIMEOUT_MS = 20000L;
    private static final long SETTLE_DELAY_MS = 250L;
    private static final long SPA_POLL_DELAY_MS = 350L;
    private static final long NEXT_CARD_DELAY_MS = 20L;
    private static final long LIST_POLL_INTERVAL_MS = 300L;
    private static final long DETAIL_POLL_INTERVAL_MS = 320L;
    private static final long EMPTY_CONFIRM_DELAY_MS = 600L;

    private static final String DRIVER_ASSET_NAME = "extra-driver.js";

    private static final int STATE_IDLE = 0;
    private static final int STATE_LIST_LOADING = 1;
    private static final int STATE_LIST_SCANNING = 2;
    private static final int STATE_STEP_CLICKING = 3;
    private static final int STATE_DETAIL_LOADING = 4;
    private static final int STATE_DETAIL_POLLING = 5;
    private static final int STATE_MORE_CLICKING = 6;
    private static final int STATE_DONE = 7;

    private static final Set<String> BUILTIN_IDS = Collections.unmodifiableSet(
        new HashSet<String>(Arrays.asList("taobao", "jd", "pdd"))
    );

    private static final Set<String> BUILTIN_DOMAINS = Collections.unmodifiableSet(
        new HashSet<String>(Arrays.asList(
            "taobao.com", "tmall.com", "jd.com", "yangkeduo.com", "pinduoduo.com"
        ))
    );

    private static final String[] RESERVED_HOST_SUFFIXES = {
        "localhost", "local", "localdomain", "internal", "lan", "home", "home.arpa", "arpa", "invalid"
    };

    private static final Set<String> APPROVED_STEPS = Collections.unmodifiableSet(
        new HashSet<String>(Arrays.asList(
            "更多", "查看物流", "物流详情", "订单详情", "物流跟踪"
        ))
    );

    private static final Set<String> FORBIDDEN_CONFIG_KEYS = Collections.unmodifiableSet(
        new HashSet<String>(Arrays.asList(
            "script", "scripts", "js", "javascript", "eval", "hook", "hooks",
            "handler", "onload", "onclick", "fetch", "xmlhttprequest",
            "permission", "permissions", "import", "require", "module",
            "exports", "process", "globalthis", "window", "document",
            "__proto__", "prototype", "constructor"
        ))
    );

    private static final Set<String> FORBIDDEN_SELECTOR_TAGS = Collections.unmodifiableSet(
        new HashSet<String>(Arrays.asList(
            "html", "head", "body", "script", "style", "iframe", "frame",
            "object", "embed", "form", "input", "textarea", "select",
            "option", "link", "meta", "base"
        ))
    );

    private static final Set<String> DANGEROUS_PATH_TOKENS = Collections.unmodifiableSet(
        new HashSet<String>(Arrays.asList(
            "pay", "payment", "cashier", "checkout", "prepay", "recharge",
            "topup", "withdraw", "transfer", "wallet", "billing", "settle", "settlement",
            "tradepay", "trade_pay", "trade-pay",
            "confirmreceipt", "confirm_receipt", "confirm-receipt",
            "confirmreceive", "confirm_receive", "confirm-receive",
            "receiptconfirm", "receipt_confirm", "receipt-confirm",
            "receiveconfirm", "receive_confirm", "receive-confirm",
            "confirmorder", "confirm_order", "confirm-order",
            "confirmpay", "confirm_pay", "confirm-pay",
            "cancel", "cancelorder", "cancel_order", "cancel-order",
            "delete", "deleteorder", "delete_order", "delete-order",
            "delorder", "del_order", "removeorder", "remove_order",
            "refund", "aftersale", "after_sale", "after-sale",
            "returngoods", "return_goods", "return-goods",
            "dispute", "arbitration", "chargeback",
            "cart", "shopcart", "shoppingcart", "shopping_cart", "shopping-cart",
            "addcart", "add_cart", "add-cart",
            "buy", "buynow", "buy_now", "buy-now", "purchase",
            "submitorder", "submit_order", "submit-order",
            "createorder", "create_order", "create-order",
            "placeorder", "place_order", "place-order",
            "urge", "delayreceive", "delay_receive", "delay-receive",
            "editaddress", "edit_address", "modifyaddress", "modify_address", "address_edit",
            "deleteaccount", "delete_account", "closeaccount", "close_account",
            "unbind", "logout", "signout", "sign_out", "sign-out",
            "changepassword", "change_password", "resetpassword", "reset_password"
        ))
    );

    private static final String[] DANGEROUS_PATH_PAIRS = {
        "/confirm/receipt", "/confirm/receive", "/confirm/order", "/confirm/pay",
        "/order/confirm", "/receipt/confirm", "/receive/confirm", "/trade/confirm",
        "/trade/pay", "/trade/buy", "/trade/create", "/trade/submit", "/trade/cancel"
    };

    private static final String[] DANGEROUS_PATH_CN = {
        "确认收货", "确认签收", "确认付款", "立即付款", "去支付", "付款", "支付", "结算", "收银台",
        "取消订单", "删除订单", "申请退款", "退款", "退货", "售后", "修改地址",
        "加入购物车", "购物车", "提交订单", "立即购买", "催发货", "延期收货", "拒收", "注销"
    };

    private static final Set<String> DANGEROUS_QUERY_KEYS = Collections.unmodifiableSet(
        new HashSet<String>(Arrays.asList("action", "op", "cmd", "method", "act", "do"))
    );

    private static final Set<String> DANGEROUS_QUERY_VALUES = Collections.unmodifiableSet(
        new HashSet<String>(Arrays.asList(
            "pay", "checkout", "settle", "buy", "cart",
            "confirm", "confirm_receipt", "confirmreceipt", "confirm-receipt",
            "cancel", "delete", "refund", "submit", "logout"
        ))
    );

    private static final Set<String> LOGIN_VERIFY_PATH_TOKENS = Collections.unmodifiableSet(
        new HashSet<String>(Arrays.asList(
            "login", "signin", "sign_in", "sign-in", "passport", "oauth",
            "captcha", "verify", "challenge", "punish", "antispam", "risk", "sec"
        ))
    );

    private static final String[] SENSITIVE_PLACE_PREFIXES = {
        "收货地址", "收件地址", "收货人", "收件人", "签收人", "联系人", "联系电话", "手机号码", "手机号", "电话"
    };

    /* ------------------------------ Theme Colors ------------------------------ */

    // 副进程不创建首页、不读取首页偏好；按系统 uiMode 解析默认松苔露明暗展示色。
    private HomeTheme.Colors colors = HomeTheme.colorsFor(HomeTheme.THEME_DEFAULT, false);

    /* ------------------------------ Instance State ------------------------------ */

    private int slot = -1;
    private boolean syncMode = false;
    private ExtraConfig config = null;
    private String driverSource = null;

    private Handler handler = null;
    private LinearLayout rootView = null;
    private FrameLayout stageFrame = null;
    private LinearLayout webModeLayer = null;
    private LinearLayout webToolbarView = null;
    private TextView webTitleView = null;
    private TextView webDomainView = null;
    private ProgressBar webLoadProgressBar = null;
    private TextView statusView = null;
    private FrameLayout webContainer = null;
    private FrameLayout syncOverlayLayer = null;
    private TextView syncDomainView = null;
    private TextView syncStatusView = null;

    private WebView webView = null;
    private boolean webViewCreated = false;
    private boolean destroying = false;
    private boolean resultSent = false;

    private volatile String currentTopUrl = "";
    private volatile String pendingLoadUrl = "";
    private boolean pageLoading = false;
    private boolean waitingForPageLoad = false;
    private long pageSeq = 0L;
    private long expectedMinPageSeq = 0L;
    private int mainFrameHttpError = 0;
    private long mainFrameHttpErrorPageSeq = -1L;

    private long runSeq = 0L;
    private long opSeq = 0L;
    private int syncState = STATE_IDLE;
    private boolean evalInFlight = false;
    private Runnable scheduledTask = null;
    private Runnable stageWatchdog = null;
    private Runnable globalWatchdog = null;
    private int stageWatchdogGen = 0;
    private int globalWatchdogGen = 0;
    private long stageDeadline = 0L;

    private int navCountForLoad = 0;
    private int totalNavCount = 0;
    private int maxTotalNav = 32;

    private int listPagesVisited = 0;
    private String currentListUrl = "";
    private String nextPageUrl = "";
    private int cardIndex = 0;
    private int listPolls = 0;
    private int jsErrorCount = 0;
    private boolean emptyConfirmPending = false;
    private boolean confirmedEmpty = false;
    private int blockedLinkCount = 0;

    private final HashSet<String> visitedListUrls = new HashSet<String>();
    private final HashSet<String> visitedDetailUrls = new HashSet<String>();
    private final ArrayDeque<Integer> pendingStepIndices = new ArrayDeque<Integer>();
    private final ArrayDeque<String> pendingLinks = new ArrayDeque<String>();

    private int targetsAttempted = 0;
    private int targetsFailed = 0;
    private final ArrayList<DetailItem> readItems = new ArrayList<DetailItem>();

    private boolean needListReloadForStep = false;
    private int reloadingForStepIndex = -1;
    private int activeStepCardIndex = -1;
    private boolean activeTargetViaStep = false;
    private int stepWaits = 0;

    private int detailPolls = 0;
    private int detailPollsSinceLastAction = 0;
    private int moreStepIndex = 1;
    private int moreWaitsForCurrentStep = 0;

    private boolean loginRequired = false;
    private String partialFailureReason = null;

    private OnBackInvokedCallbackCompat backCompat = null;

    /* ------------------------------ Data Models ------------------------------ */

    private static final class OnBackInvokedCallbackCompat {
        Object callback;
    }

    private static final class DetailItem {
        final String status;
        final String carrier;
        final String numberTail;
        final String code;
        final String place;

        DetailItem(String status, String carrier, String numberTail, String code, String place) {
            this.status = status;
            this.carrier = carrier;
            this.numberTail = numberTail;
            this.code = code;
            this.place = place;
        }
    }

    private static final class ExtraConfig {
        final int schema;
        final String id;
        final String name;
        final Set<String> hosts;
        final String loginUrl;
        final String listUrl;
        final boolean desktop;
        final String[] steps;
        final int maxTargets;
        final String canonicalJson;
        final String domainLockKey;
        final String listPath;

        ExtraConfig(int schema, String id, String name, Set<String> hosts,
                    String loginUrl, String listUrl, boolean desktop,
                    String[] steps, int maxTargets, String canonicalJson,
                    String domainLockKey) {
            this.schema = schema;
            this.id = id;
            this.name = name;
            this.hosts = hosts;
            this.loginUrl = loginUrl;
            this.listUrl = listUrl;
            this.desktop = desktop;
            this.steps = steps;
            this.maxTargets = maxTargets;
            this.canonicalJson = canonicalJson;
            this.domainLockKey = domainLockKey;
            this.listPath = safeLowerPath(Uri.parse(listUrl));
        }

        static ExtraConfig parse(JSONObject raw) {
            if (raw == null) return null;
            if (containsForbiddenKeyRecursive(raw, 0, false)) return null;

            if (!isExactInt(raw, "schema", 2)) return null;
            String id = readSafeString(raw, "id", 1, 64);
            if (id == null || !isValidModuleId(id)) return null;
            if (BUILTIN_IDS.contains(id.toLowerCase(Locale.ROOT))) return null;

            String name = readSafeString(raw, "name", 1, MAX_NAME_LENGTH);
            if (name == null || !isValidModuleName(name)) return null;

            JSONArray rawHosts = raw.optJSONArray("hosts");
            if (rawHosts == null || rawHosts.length() < 1 || rawHosts.length() > MAX_HOSTS) return null;
            Set<String> hostSet = new HashSet<String>();
            JSONArray canonicalHosts = new JSONArray();
            List<String> sortedHosts = new ArrayList<String>();
            for (int i = 0; i < rawHosts.length(); i++) {
                Object entry = rawHosts.opt(i);
                if (!(entry instanceof String)) return null;
                String h = (String) entry;
                if (!isValidPublicExactHost(h, true)) return null;
                if (hostSet.add(h)) {
                    canonicalHosts.put(h);
                    sortedHosts.add(h);
                }
            }
            if (hostSet.isEmpty()) return null;
            Collections.sort(sortedHosts);

            String loginUrl = readSafeString(raw, "loginUrl", 1, MAX_URL_LENGTH);
            String listUrl = readSafeString(raw, "listUrl", 1, MAX_URL_LENGTH);
            if (!isAllowedMainFrameUrl(loginUrl, hostSet) || !isAllowedMainFrameUrl(listUrl, hostSet)) {
                return null;
            }

            Object desktopObj = raw.opt("desktop");
            if (!(desktopObj instanceof Boolean)) return null;
            boolean desktop = ((Boolean) desktopObj).booleanValue();

            JSONObject rawDriver = raw.optJSONObject("driver");
            if (rawDriver == null) return null;
            String selCard = readSafeString(rawDriver, "card", 1, MAX_SELECTOR_LENGTH);
            String selLink = readSafeString(rawDriver, "link", 1, MAX_SELECTOR_LENGTH);
            String selNext = readSafeOptionalEmptyString(rawDriver, "next", MAX_SELECTOR_LENGTH);
            String selDetail = readSafeString(rawDriver, "detail", 1, MAX_SELECTOR_LENGTH);
            if (!isSafeSimpleSelector(selCard, false)
                || !isSafeSimpleSelector(selLink, false)
                || !isSafeSimpleSelector(selNext, true)
                || !isSafeSimpleSelector(selDetail, false)) {
                return null;
            }

            JSONArray excludeArr = readPhraseArray(rawDriver, "exclude", true);
            JSONArray includeArr = readPhraseArray(rawDriver, "include", true);
            JSONArray emptyArr = readPhraseArray(rawDriver, "empty", false);
            JSONArray loginArr = readPhraseArray(rawDriver, "login", false);
            if (excludeArr == null || includeArr == null || emptyArr == null || loginArr == null) {
                return null;
            }

            JSONArray rawSteps = rawDriver.optJSONArray("steps");
            if (rawSteps == null || rawSteps.length() > APPROVED_STEPS.size()) return null;
            JSONArray canonicalSteps = new JSONArray();
            List<String> stepList = new ArrayList<String>();
            Set<String> seenSteps = new HashSet<String>();
            for (int i = 0; i < rawSteps.length(); i++) {
                Object entry = rawSteps.opt(i);
                if (!(entry instanceof String)) return null;
                String s = (String) entry;
                if (!APPROVED_STEPS.contains(s)) return null;
                if (seenSteps.add(s)) {
                    canonicalSteps.put(s);
                    stepList.add(s);
                }
            }

            Integer maxTargetsObj = readExactInt(rawDriver, "maxTargets");
            if (maxTargetsObj == null) return null;
            int maxTargets = maxTargetsObj.intValue();
            if (maxTargets < 1 || maxTargets > MAX_TARGETS_LIMIT) return null;

            JSONObject rawExtract = raw.optJSONObject("extract");
            if (rawExtract == null) return null;
            JSONArray exCode = readPhraseArray(rawExtract, "code", false);
            JSONArray exPlace = readPhraseArray(rawExtract, "place", false);
            JSONArray exCarrier = readPhraseArray(rawExtract, "carrier", false);
            JSONArray exNumber = readPhraseArray(rawExtract, "number", false);
            JSONArray exStatus = readPhraseArray(rawExtract, "status", false);
            if (exCode == null || exPlace == null || exCarrier == null
                || exNumber == null || exStatus == null) {
                return null;
            }

            try {
                JSONObject driverObj = new JSONObject();
                driverObj.put("card", selCard);
                driverObj.put("link", selLink);
                driverObj.put("next", selNext);
                driverObj.put("detail", selDetail);
                driverObj.put("exclude", excludeArr);
                driverObj.put("include", includeArr);
                driverObj.put("empty", emptyArr);
                driverObj.put("login", loginArr);
                driverObj.put("steps", canonicalSteps);
                driverObj.put("maxTargets", maxTargets);

                JSONObject extractObj = new JSONObject();
                extractObj.put("code", exCode);
                extractObj.put("place", exPlace);
                extractObj.put("carrier", exCarrier);
                extractObj.put("number", exNumber);
                extractObj.put("status", exStatus);

                JSONObject canonical = new JSONObject();
                canonical.put("schema", 2);
                canonical.put("id", id);
                canonical.put("name", name);
                canonical.put("hosts", canonicalHosts);
                canonical.put("loginUrl", loginUrl);
                canonical.put("listUrl", listUrl);
                canonical.put("desktop", desktop);
                canonical.put("driver", driverObj);
                canonical.put("extract", extractObj);

                String json = escapeJsLineSeparators(canonical.toString());
                StringBuilder lockKey = new StringBuilder();
                lockKey.append(id).append('|');
                for (int i = 0; i < sortedHosts.size(); i++) {
                    if (i > 0) lockKey.append(',');
                    lockKey.append(sortedHosts.get(i));
                }

                return new ExtraConfig(
                    2, id, name, Collections.unmodifiableSet(hostSet),
                    loginUrl, listUrl, desktop,
                    stepList.toArray(new String[0]), maxTargets, json,
                    lockKey.toString()
                );
            } catch (JSONException e) {
                return null;
            }
        }
    }

    /* ------------------------------ Lifecycle & Isolation Gate ------------------------------ */

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        colors = HomeTheme.colors(this, HomeTheme.THEME_DEFAULT, HomeTheme.MODE_SYSTEM);

        final Intent intent = getIntent();
        syncMode = readSyncFlag(intent);

        // 1. Refuse API < 28 before touching WebView or CookieManager.
        if (Build.VERSION.SDK_INT < 28) {
            rejectStartup("需 Android 9 及以上系统", syncMode);
            return;
        }

        // 2. Bind subclass slot number strictly to Intent "slot" integer extra.
        final int bound = boundSlot();
        if (bound < MIN_SLOT || bound > MAX_SLOT || !intentMatchesSlot(intent, bound)) {
            rejectStartup("槽位编号校验失败", syncMode);
            return;
        }
        slot = bound;

        // 3. Verify dedicated process (:extra1..:extra8) and set isolated WebView data directory
        //    STRICTLY BEFORE any WebView or CookieManager static/instance call.
        String expectedProcess = getPackageName() + ":extra" + bound;
        String actualProcess;
        try {
            actualProcess = Application.getProcessName();
        } catch (Throwable t) {
            actualProcess = null;
        }
        if (actualProcess == null || !expectedProcess.equals(actualProcess)) {
            rejectStartup("独立进程隔离校验失败", syncMode);
            return;
        }

        // 3b. Handle isolated slot deletion wipe without requiring stored config.
        if (readWipeFlag(intent)) {
            performIsolatedWipeAndFinish(bound);
            return;
        }

        synchronized (ISOLATION_LOCK) {
            if (sIsolationFailed) {
                rejectStartup("独立数据目录隔离失败", syncMode);
                return;
            }
            if (sIsolatedSlot == -1) {
                try {
                    WebView.setDataDirectorySuffix("extra_slot_" + bound);
                    sIsolatedSlot = bound;
                } catch (Throwable t) {
                    sIsolationFailed = true;
                    rejectStartup("独立数据目录创建失败", syncMode);
                    return;
                }
            } else if (sIsolatedSlot != bound) {
                rejectStartup("槽位进程隔离冲突", syncMode);
                return;
            }
        }

        // 4. Load and defensively validate external module config from DSH Host.
        JSONObject rawConfig;
        try {
            rawConfig = ExtraStore.config(getApplicationContext(), bound);
        } catch (Throwable t) {
            rejectStartup("模块配置读取失败", syncMode);
            return;
        }
        ExtraConfig parsed = ExtraConfig.parse(rawConfig);
        if (parsed == null) {
            rejectStartup("模块配置未通过安全校验", syncMode);
            return;
        }

        // 5. Enforce that the same slot process never switches module id or domains.
        synchronized (ISOLATION_LOCK) {
            if (sBoundHostsKey == null) {
                sBoundHostsKey = parsed.domainLockKey;
            } else if (!sBoundHostsKey.equals(parsed.domainLockKey)) {
                rejectStartup("同一槽位禁止切换模块或域名", syncMode);
                return;
            }
        }
        config = parsed;
        maxTotalNav = 12 + config.maxTargets * 5;

        // 6. All isolation and validation checks passed; safe to initialize WebView now.
        try {
            WebView.setWebContentsDebuggingEnabled(false);
        } catch (Throwable ignored) {
            // Safe to ignore on locked-down WebView providers.
        }
        handler = new Handler(Looper.getMainLooper());
        configureWindow();
        buildUi(syncMode);
        if (!createWebView()) {
            rejectStartup("网页组件不可用", syncMode);
            return;
        }
        registerBackCallback();

        if (syncMode) {
            startAutoSync();
        } else {
            startManualLogin();
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        // Never allow an existing slot process to switch slot, mode, or domain.
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        // Never persist order text, summary, URLs, or credentials across lifecycle saves.
        super.onSaveInstanceState(outState);
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (webViewCreated) {
            try {
                CookieManager.getInstance().flush();
            } catch (Throwable ignored) {
                // Ignore persistence errors.
            }
        }
    }

    @Override
    protected void onDestroy() {
        destroying = true;
        runSeq++;
        opSeq++;
        clearAllTimers();
        if (handler != null) {
            handler.removeCallbacksAndMessages(null);
        }
        if (webViewCreated) {
            try {
                CookieManager.getInstance().flush();
            } catch (Throwable ignored) {
                // Ignore persistence errors.
            }
        }
        destroyWebViewQuietly(webView);
        webView = null;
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
        if (syncMode) {
            stopByUser();
            return;
        }
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        finishManualMode();
    }

    private static boolean readSyncFlag(Intent intent) {
        if (intent == null) return false;
        try {
            return intent.getBooleanExtra(EXTRA_SYNC, false);
        } catch (Throwable t) {
            return false;
        }
    }

    private static boolean readWipeFlag(Intent intent) {
        if (intent == null) return false;
        try {
            return intent.getBooleanExtra(EXTRA_WIPE, false);
        } catch (Throwable t) {
            return false;
        }
    }

    private void performIsolatedWipeAndFinish(final int bound) {
        final String suffix = "extra_slot_" + bound;
        boolean needLiveClear = false;
        synchronized (ISOLATION_LOCK) {
            if (sIsolatedSlot == -1) {
                deleteIsolatedSuffixDirs(suffix);
                sBoundHostsKey = null;
            } else if (sIsolatedSlot == bound) {
                sBoundHostsKey = null;
                needLiveClear = true;
            } else {
                rejectStartup("槽位进程隔离冲突", true);
                try { overridePendingTransition(0, 0); } catch (Throwable ignored) { /* ignore */ }
                return;
            }
        }
        if (!needLiveClear) {
            finishWithResult(RESULT_OK, "状态：已清除槽位数据");
            try { overridePendingTransition(0, 0); } catch (Throwable ignored) { /* ignore */ }
            return;
        }
        final Handler h = new Handler(Looper.getMainLooper());
        final Runnable fallback = new Runnable() {
            @Override
            public void run() {
                finishWithResult(RESULT_OK, "状态：已清除槽位数据");
                try { overridePendingTransition(0, 0); } catch (Throwable ignored) { /* ignore */ }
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
                    finishWithResult(RESULT_OK, "状态：已清除槽位数据");
                    try { overridePendingTransition(0, 0); } catch (Throwable ignored) { /* ignore */ }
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
            finishWithResult(RESULT_OK, "状态：已清除槽位数据");
            try { overridePendingTransition(0, 0); } catch (Throwable ignored) { /* ignore */ }
        }
    }

    private void deleteIsolatedSuffixDirs(String suffix) {
        if (suffix == null || !suffix.startsWith("extra_slot_")) return;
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

    private static boolean intentMatchesSlot(Intent intent, int bound) {
        if (intent == null) return false;
        try {
            Bundle extras = intent.getExtras();
            if (extras == null) return false;
            Object raw = extras.get(EXTRA_SLOT);
            if (!(raw instanceof Integer)) return false;
            return ((Integer) raw).intValue() == bound;
        } catch (Throwable t) {
            return false;
        }
    }

    private void rejectStartup(String reason, boolean autoSync) {
        String safeReason = sanitizeShortText(reason, 80);
        if (safeReason.isEmpty()) safeReason = "启动校验失败";
        sendResultOnly(RESULT_CANCELED, capSummary("状态:已拒绝 原因:" + safeReason));
        if (autoSync) {
            finish();
            return;
        }
        try {
            AlertDialog.Builder builder = new AlertDialog.Builder(this,
                colors.night ? android.R.style.Theme_Material_Dialog_Alert
                    : android.R.style.Theme_Material_Light_Dialog_Alert)
                .setTitle("已拒绝打开")
                .setMessage(safeReason)
                .setCancelable(false)
                .setPositiveButton("返回", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        finish();
                    }
                });
            AlertDialog dialog = builder.create();
            dialog.show();
            styleAlertDialog(dialog, false);
        } catch (Throwable ignored) {
            try {
                Toast.makeText(this, safeReason, Toast.LENGTH_LONG).show();
            } catch (Throwable ignoredAgain) {
                // Ignore toast failure.
            }
            finish();
        }
    }

    private void sendResultOnly(int resultCode, String summary) {
        if (resultSent) return;
        resultSent = true;
        Intent out = new Intent();
        out.putExtra(EXTRA_SUMMARY, capSummary(summary));
        setResult(resultCode, out);
    }

    private void finishWithResult(int resultCode, String summary) {
        if (resultSent) return;
        runSeq++;
        opSeq++;
        syncState = STATE_DONE;
        evalInFlight = false;
        clearAllTimers();
        if (webView != null) {
            try {
                webView.stopLoading();
            } catch (Throwable ignored) {
                // Ignore stop errors.
            }
        }
        if (webViewCreated) {
            try {
                CookieManager.getInstance().flush();
            } catch (Throwable ignored) {
                // Ignore flush errors.
            }
        }
        sendResultOnly(resultCode, summary);
        finish();
    }

    /* ------------------------------ Window & Pure-Java UI ------------------------------ */

    @SuppressWarnings("deprecation")
    private void configureWindow() {
        Window window = getWindow();
        if (window == null) return;
        window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        if (Build.VERSION.SDK_INT >= 30) {
            window.setDecorFitsSystemWindows(false);
            window.setStatusBarColor(Color.TRANSPARENT);
            window.setNavigationBarColor(Color.TRANSPARENT);
            window.setNavigationBarContrastEnforced(false);
        } else {
            window.setStatusBarColor(colors.statusBar);
            window.setNavigationBarColor(colors.navigationBar);
            applyLegacySystemBarIcons(window);
        }
    }

    @SuppressWarnings("deprecation")
    private void applyLegacySystemBarIcons(Window window) {
        if (window == null) return;
        View decor = window.getDecorView();
        if (decor == null) return;
        int flags = colors.night
            ? 0
            : (View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        decor.setSystemUiVisibility(flags);
    }

    private void buildUi(boolean autoSync) {
        rootView = new LinearLayout(this);
        rootView.setOrientation(LinearLayout.VERTICAL);
        rootView.setBackgroundColor(colors.background);

        if (Build.VERSION.SDK_INT >= 30) {
            rootView.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
                @Override
                public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                    android.graphics.Insets bars = insets.getInsets(
                        WindowInsets.Type.systemBars() | WindowInsets.Type.ime());
                    v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                    return insets;
                }
            });
        }

        stageFrame = new FrameLayout(this);
        stageFrame.setBackgroundColor(colors.background);
        rootView.addView(stageFrame, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        buildWebModeLayer(autoSync);
        buildSyncOverlayLayer();

        stageFrame.addView(webModeLayer, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        stageFrame.addView(syncOverlayLayer, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        setContentView(rootView);
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                controller.setSystemBarsAppearance(colors.night ? 0 : mask, mask);
            }
            rootView.requestApplyInsets();
        } else {
            applyLegacySystemBarIcons(getWindow());
        }

        if (autoSync) {
            if (webToolbarView != null) webToolbarView.setVisibility(View.GONE);
            if (webLoadProgressBar != null) webLoadProgressBar.setVisibility(View.GONE);
            if (statusView != null) statusView.setVisibility(View.GONE);
            if (webContainer != null) {
                webContainer.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
            }
            if (syncOverlayLayer != null) syncOverlayLayer.setVisibility(View.VISIBLE);
        } else {
            if (webToolbarView != null) webToolbarView.setVisibility(View.VISIBLE);
            if (statusView != null) statusView.setVisibility(View.VISIBLE);
            if (webContainer != null) {
                webContainer.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
            }
            if (syncOverlayLayer != null) syncOverlayLayer.setVisibility(View.GONE);
        }
    }

    private void buildWebModeLayer(boolean autoSync) {
        webModeLayer = new LinearLayout(this);
        webModeLayer.setOrientation(LinearLayout.VERTICAL);
        webModeLayer.setBackgroundColor(colors.background);

        webToolbarView = new LinearLayout(this);
        webToolbarView.setOrientation(LinearLayout.HORIZONTAL);
        webToolbarView.setGravity(Gravity.CENTER_VERTICAL);
        webToolbarView.setBackgroundColor(colors.card);
        webToolbarView.setPadding(dp(8), dp(8), dp(8), dp(8));

        Button doneButton = makeButton("完成", 12.5f);
        doneButton.setContentDescription("完成并返回");
        doneButton.setPadding(dp(10), 0, dp(10), 0);
        styleButton(doneButton, colors.surfaceSubtle, colors.text, colors.border);
        doneButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                finishManualMode();
            }
        });
        webToolbarView.addView(doneButton, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, dp(36)));

        LinearLayout titleCol = new LinearLayout(this);
        titleCol.setOrientation(LinearLayout.VERTICAL);

        webTitleView = new TextView(this);
        webTitleView.setText(config.name + " · 槽位" + slot);
        webTitleView.setTextSize(14f);
        webTitleView.setTypeface(Typeface.DEFAULT_BOLD);
        webTitleView.setTextColor(colors.text);
        webTitleView.setSingleLine(true);
        webTitleView.setEllipsize(TextUtils.TruncateAt.END);
        titleCol.addView(webTitleView, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        webDomainView = new TextView(this);
        webDomainView.setText("准备加载…");
        webDomainView.setTextSize(11.5f);
        webDomainView.setTextColor(colors.accent);
        webDomainView.setSingleLine(true);
        webDomainView.setEllipsize(TextUtils.TruncateAt.MIDDLE);
        titleCol.addView(webDomainView, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        titleLp.leftMargin = dp(8);
        titleLp.rightMargin = dp(8);
        webToolbarView.addView(titleCol, titleLp);

        Button stopBtn = makeButton("停止", 12f);
        stopBtn.setContentDescription("停止当前加载");
        stopBtn.setPadding(dp(10), 0, dp(10), 0);
        styleButton(stopBtn, colors.dangerSoft, colors.danger, colors.danger);
        stopBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                stopManualLoadOrClose();
            }
        });
        LinearLayout.LayoutParams stopLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, dp(34));
        stopLp.rightMargin = dp(6);
        webToolbarView.addView(stopBtn, stopLp);

        Button clearBtn = makeButton("清除", 12f);
        clearBtn.setContentDescription("清除本槽位登录状态");
        clearBtn.setPadding(dp(10), 0, dp(10), 0);
        styleButton(clearBtn, colors.card, colors.secondary, colors.border);
        clearBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                showClearSlotDialog();
            }
        });
        webToolbarView.addView(clearBtn, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, dp(34)));

        webModeLayer.addView(webToolbarView, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        webLoadProgressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        webLoadProgressBar.setMax(100);
        webLoadProgressBar.setProgressTintList(ColorStateList.valueOf(colors.accent));
        webLoadProgressBar.setProgressBackgroundTintList(ColorStateList.valueOf(colors.track));
        webLoadProgressBar.setVisibility(View.GONE);
        webModeLayer.addView(webLoadProgressBar, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, dp(3)));

        statusView = new TextView(this);
        statusView.setBackgroundColor(colors.surfaceSubtle);
        statusView.setTextColor(colors.secondary);
        statusView.setTextSize(11.5f);
        statusView.setSingleLine(true);
        statusView.setEllipsize(TextUtils.TruncateAt.END);
        statusView.setPadding(dp(12), dp(6), dp(12), dp(6));
        statusView.setText(autoSync ? "" : "独立槽位隔离登录 · 请核对上方真实域名后手动登录，本应用不读取密码或 Cookie");
        webModeLayer.addView(statusView, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        View divider = new View(this);
        divider.setBackgroundColor(colors.border);
        webModeLayer.addView(divider, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, Math.max(1, dp(1))));

        // Keep WebView container full-size and VISIBLE even during sync overlay so SPA layout works.
        webContainer = new FrameLayout(this);
        webContainer.setBackgroundColor(Color.WHITE);
        webModeLayer.addView(webContainer, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
    }

    private void buildSyncOverlayLayer() {
        syncOverlayLayer = new FrameLayout(this);
        syncOverlayLayer.setBackgroundColor(colors.background);
        syncOverlayLayer.setClickable(true);
        syncOverlayLayer.setFocusable(true);
        syncOverlayLayer.setVisibility(View.GONE);

        int maxCardWidth = Math.min(Math.max(dp(280), getResources().getDisplayMetrics().widthPixels - dp(40)), dp(420));
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setGravity(Gravity.CENTER_HORIZONTAL);
        card.setBackground(roundedBg(colors.card, dp(16), colors.border, dp(1)));
        card.setPadding(dp(22), dp(24), dp(22), dp(22));

        TextView heading = new TextView(this);
        heading.setText("正在后台同步在途订单");
        heading.setTextSize(17f);
        heading.setTypeface(Typeface.DEFAULT_BOLD);
        heading.setTextColor(colors.text);
        heading.setGravity(Gravity.CENTER);
        card.addView(heading, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        syncDomainView = null;

        syncStatusView = new TextView(this);
        syncStatusView.setText("正在同步 " + (config != null ? config.name : "模块") + "…");
        syncStatusView.setTextSize(13.5f);
        syncStatusView.setTypeface(Typeface.DEFAULT_BOLD);
        syncStatusView.setTextColor(colors.text);
        syncStatusView.setGravity(Gravity.CENTER);
        syncStatusView.setSingleLine(true);
        syncStatusView.setEllipsize(TextUtils.TruncateAt.END);
        LinearLayout.LayoutParams stLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        stLp.topMargin = dp(16);
        card.addView(syncStatusView, stLp);

        ProgressBar spinner = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        spinner.setIndeterminate(true);
        spinner.setIndeterminateTintList(ColorStateList.valueOf(colors.accent));
        LinearLayout.LayoutParams barLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, dp(10));
        barLp.topMargin = dp(12);
        card.addView(spinner, barLp);

        Button stopButton = makeButton("停止同步", 13.5f);
        stopButton.setContentDescription("停止自动同步");
        styleButton(stopButton, colors.dangerSoft, colors.danger, colors.danger);
        stopButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                stopByUser();
            }
        });
        LinearLayout.LayoutParams stopLp = new LinearLayout.LayoutParams(dp(160), dp(42));
        stopLp.topMargin = dp(20);
        card.addView(stopButton, stopLp);

        syncOverlayLayer.addView(card, new FrameLayout.LayoutParams(
            maxCardWidth, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER));
    }

    private void updateRealDomainDisplay(String url) {
        String host = extractStrictHost(url);
        String display = (host != null && config != null && config.hosts.contains(host))
            ? ("HTTPS · " + host)
            : "准备加载…";
        if (webDomainView != null) {
            webDomainView.setText(display);
        }
        if (syncDomainView != null) {
            syncDomainView.setText(display);
        }
    }

    private void updateStatusText(String text) {
        String safe = text == null ? "" : text;
        if (statusView != null && !syncMode) {
            statusView.setText(safe);
        }
        if (syncStatusView != null && syncMode) {
            syncStatusView.setText(safe);
        }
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
        b.setElevation(0);
        b.setStateListAnimator(null);
        b.setBackgroundTintList(null);
        return b;
    }

    private void styleButton(Button b, int bgColor, int textColor, int strokeColor) {
        b.setBackground(new RippleDrawable(
            ColorStateList.valueOf(colors.ripple),
            roundedBg(bgColor, dp(10), strokeColor, dp(1)),
            null
        ));
        b.setTextColor(textColor);
    }

    /** 副进程原生对话框同样跟随系统明暗；清除类确认按钮用危险色高亮。 */
    private void styleAlertDialog(AlertDialog dialog, boolean destructive) {
        if (dialog == null) return;
        Window window = dialog.getWindow();
        if (window != null) {
            window.setBackgroundDrawable(roundedBg(colors.card, dp(18), colors.border, dp(1)));
        }
        View messageView = dialog.findViewById(android.R.id.message);
        if (messageView instanceof TextView) {
            ((TextView) messageView).setTextColor(colors.secondary);
            ((TextView) messageView).setLineSpacing(dp(2), 1f);
        }
        styleDialogButton(dialog.getButton(DialogInterface.BUTTON_POSITIVE),
            destructive ? colors.dangerSoft : colors.primaryButtonBg,
            destructive ? colors.danger : colors.primaryButtonText,
            destructive ? colors.danger : colors.primaryButtonBg);
        styleDialogButton(dialog.getButton(DialogInterface.BUTTON_NEGATIVE),
            0, colors.secondary, 0);
    }

    private void styleDialogButton(Button button, int bgColor, int textColor, int strokeColor) {
        if (button == null) return;
        button.setAllCaps(false);
        button.setTypeface(Typeface.DEFAULT_BOLD);
        button.setTextColor(textColor);
        if (bgColor != 0) {
            button.setBackground(new RippleDrawable(
                ColorStateList.valueOf(colors.ripple),
                roundedBg(bgColor, dp(12), strokeColor, dp(1)),
                null));
            button.setPadding(dp(14), dp(4), dp(14), dp(4));
        } else {
            button.setBackground(null);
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

    /* ------------------------------ WebView Hardening ------------------------------ */

    @SuppressWarnings("deprecation")
    @SuppressLint("SetJavaScriptEnabled")
    private boolean createWebView() {
        if (webContainer == null || config == null || destroying) return false;
        final WebView w;
        try {
            w = new WebView(this);
        } catch (Throwable t) {
            return false;
        }
        w.setBackgroundColor(Color.WHITE);
        WebSettings settings = w.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setSaveFormData(false);
        settings.setGeolocationEnabled(false);
        settings.setMediaPlaybackRequiresUserGesture(true);
        settings.setSafeBrowsingEnabled(true);
        settings.setLoadsImagesAutomatically(true);
        settings.setSupportZoom(true);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        if (config.desktop) {
            settings.setUserAgentString(buildDesktopUserAgent(settings.getUserAgentString()));
        }

        // Remove legacy JS bridges; never call addJavascriptInterface.
        try {
            w.removeJavascriptInterface("searchBoxJavaBridge_");
            w.removeJavascriptInterface("accessibility");
            w.removeJavascriptInterface("accessibilityTraversal");
        } catch (Throwable ignored) {
            // Ignore if unsupported.
        }

        w.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        w.setWebViewClient(new ExtraWebViewClient());
        w.setWebChromeClient(new ExtraWebChromeClient());
        w.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition,
                                        String mimetype, long contentLength) {
                if (!isCurrentWebView(w)) return;
                updateStatusText("已阻止文件下载");
            }
        });

        try {
            CookieManager cm = CookieManager.getInstance();
            cm.setAcceptCookie(true);
            cm.setAcceptThirdPartyCookies(w, false);
        } catch (Throwable ignored) {
            // Ignore cookie policy errors; never read cookies.
        }

        w.clearHistory();
        webContainer.removeAllViews();
        webContainer.addView(w, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        webView = w;
        webViewCreated = true;
        return true;
    }

    private void destroyWebViewQuietly(WebView target) {
        if (target == null) return;
        try {
            target.stopLoading();
            target.onPause();
            target.clearHistory();
            if (webContainer != null) {
                webContainer.removeView(target);
            }
            target.destroy();
        } catch (Throwable ignored) {
            // Ignore teardown errors.
        }
    }

    private boolean isCurrentWebView(WebView view) {
        return !destroying && !resultSent && view != null && view == webView;
    }

    private static String buildDesktopUserAgent(String defaultUserAgent) {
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
            major = "120";
        }
        return "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/"
            + major + ".0.0.0 Safari/537.36";
    }

    /* ------------------------------ Manual Mode Actions ------------------------------ */

    private void startManualLogin() {
        if (webView == null || config == null) return;
        updateRealDomainDisplay(config.loginUrl);
        pendingLoadUrl = config.loginUrl;
        try {
            webView.loadUrl(config.loginUrl);
        } catch (Throwable t) {
            updateStatusText("登录页面加载失败，请重试");
        }
    }

    private void stopManualLoadOrClose() {
        if (pageLoading && webView != null) {
            try {
                webView.stopLoading();
            } catch (Throwable ignored) {
                // Ignore.
            }
            pageLoading = false;
            pendingLoadUrl = "";
            if (webLoadProgressBar != null) webLoadProgressBar.setVisibility(View.GONE);
            updateStatusText("已停止加载");
            return;
        }
        finishManualMode();
    }

    private void finishManualMode() {
        finishWithResult(RESULT_OK, "站点:" + config.name + " 状态:手动登录已退出");
    }

    private void showClearSlotDialog() {
        if (destroying || isFinishing() || config == null) return;
        try {
            AlertDialog.Builder builder = new AlertDialog.Builder(this,
                colors.night ? android.R.style.Theme_Material_Dialog_Alert
                    : android.R.style.Theme_Material_Light_Dialog_Alert)
                .setTitle("清除本槽位登录状态？")
                .setMessage("仅清除槽位" + slot + "（" + config.name + "）的独立网页登录、缓存与本地存储，不影响主界面或其他槽位。")
                .setNegativeButton("取消", null)
                .setPositiveButton("清除", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        clearIsolatedSlotData();
                    }
                });
            AlertDialog dialog = builder.create();
            dialog.show();
            styleAlertDialog(dialog, true);
        } catch (Throwable ignored) {
            updateStatusText("无法弹出清除确认对话框");
        }
    }

    private void clearIsolatedSlotData() {
        pendingLoadUrl = "";
        pageLoading = false;
        currentTopUrl = "";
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
                    } catch (Throwable ignored) {
                        // Ignore.
                    }
                }
            });
            WebStorage.getInstance().deleteAllData();
            WebViewDatabase db = WebViewDatabase.getInstance(this);
            db.clearFormData();
            db.clearHttpAuthUsernamePassword();
            db.clearUsernamePassword();
            cm.flush();
        } catch (Throwable ignored) {
            // Best-effort isolated slot cleanup without logging raw errors.
        }
        updateRealDomainDisplay("");
        updateStatusText("已清除本槽位独立登录状态与缓存");
    }

    /* ------------------------------ WebChromeClient & WebViewClient ------------------------------ */

    private class ExtraWebChromeClient extends WebChromeClient {
        @Override
        public void onProgressChanged(WebView view, int newProgress) {
            if (!isCurrentWebView(view) || syncMode || webLoadProgressBar == null) return;
            if (newProgress >= 100) {
                webLoadProgressBar.setVisibility(View.GONE);
            } else {
                webLoadProgressBar.setVisibility(View.VISIBLE);
                webLoadProgressBar.setProgress(clampInt(newProgress, 0, 100));
            }
        }

        @Override
        public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture,
                                      Message resultMsg) {
            return false;
        }

        @Override
        public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> filePathCallback,
                                         FileChooserParams fileChooserParams) {
            if (filePathCallback != null) {
                try {
                    filePathCallback.onReceiveValue(null);
                } catch (Throwable ignored) {
                    // Ignore.
                }
            }
            if (!syncMode) {
                updateStatusText("已阻止文件选择");
            }
            return true;
        }

        @Override
        public void onPermissionRequest(PermissionRequest request) {
            if (request != null) {
                try {
                    request.deny();
                } catch (Throwable ignored) {
                    // Ignore.
                }
            }
        }

        @Override
        public void onGeolocationPermissionsShowPrompt(String origin,
                                                       GeolocationPermissions.Callback callback) {
            if (callback != null) {
                try {
                    callback.invoke(origin, false, false);
                } catch (Throwable ignored) {
                    // Ignore.
                }
            }
        }

        @Override
        public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
            if (result != null) result.cancel();
            return true;
        }

        @Override
        public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
            if (result != null) result.cancel();
            return true;
        }

        @Override
        public boolean onJsPrompt(WebView view, String url, String message, String defaultValue,
                                  JsPromptResult result) {
            if (result != null) result.cancel();
            return true;
        }

        @Override
        public boolean onJsBeforeUnload(WebView view, String url, String message, JsResult result) {
            if (result != null) result.cancel();
            return true;
        }
    }

    private class ExtraWebViewClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (!isCurrentWebView(view)) return true;
            if (request == null || request.getUrl() == null) return true;
            return handleOverrideUrl(request.getUrl().toString(), request.isForMainFrame());
        }

        @SuppressWarnings("deprecation")
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, String url) {
            if (!isCurrentWebView(view)) return true;
            return handleOverrideUrl(url, true);
        }

        private boolean handleOverrideUrl(String url, boolean isMainFrame) {
            if (url == null || config == null) return true;
            if (!isAllowedMainFrameUrl(url, config.hosts)) {
                if (isMainFrame) {
                    onBlockedNavigation(false);
                }
                return true;
            }
            if (syncMode && isMainFrame && isLoginOrVerifyUrl(url, config)) {
                finishWithLoginRequired();
                return true;
            }
            return false;
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            if (destroying || resultSent || config == null || request == null || request.getUrl() == null) {
                return blockedResponse();
            }
            if (view != webView) {
                return blockedResponse();
            }
            Uri uri = request.getUrl();
            String scheme = uri.getScheme();
            String lower = scheme == null ? "" : scheme.toLowerCase(Locale.ROOT);
            String url = uri.toString();

            if (request.isForMainFrame()) {
                if (isInternalBlank(url)) return null;
                if (!"https".equals(lower)) return blockedResponse();
                return isAllowedMainFrameUrl(url, config.hosts) ? null : blockedResponse();
            }

            // Subresources: only allow when top-level page is already an approved exact-host HTTPS page.
            if ("https".equals(lower)) {
                if (!isAllowedMainFrameUrl(currentTopUrl, config.hosts)) {
                    return blockedResponse();
                }
                Uri parsedSub = parseStrictHttpsUri(url, true);
                if (parsedSub == null) return blockedResponse();
                String subHost = parsedSub.getHost();
                if (subHost == null) return blockedResponse();
                subHost = subHost.toLowerCase(Locale.ROOT);
                if (!isValidPublicExactHost(subHost, false)) {
                    return blockedResponse();
                }
                if (syncMode && config.hosts.contains(subHost) && isDangerousActionUrl(parsedSub)) {
                    return blockedResponse();
                }
                return null;
            }
            if (("data".equals(lower) || "blob".equals(lower))
                && isAllowedMainFrameUrl(currentTopUrl, config.hosts)) {
                return null;
            }
            if ("about".equals(lower) && isInternalBlank(url)) {
                return null;
            }
            return blockedResponse();
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            if (!isCurrentWebView(view) || config == null) return;
            pageSeq++;
            mainFrameHttpError = 0;
            mainFrameHttpErrorPageSeq = -1L;

            if (isInternalBlank(url)) {
                currentTopUrl = "about:blank";
                pendingLoadUrl = "";
                pageLoading = false;
                waitingForPageLoad = false;
                return;
            }
            if (!isAllowedMainFrameUrl(url, config.hosts)) {
                pageLoading = false;
                onBlockedNavigation(true);
                return;
            }

            currentTopUrl = url;
            pageLoading = true;
            updateRealDomainDisplay(url);

            if (!syncMode) return;

            if (isLoginOrVerifyUrl(url, config)) {
                pageLoading = false;
                stopWebViewQuietly(view);
                finishWithLoginRequired();
                return;
            }

            if (syncState == STATE_DONE || syncState == STATE_IDLE) return;

            navCountForLoad++;
            totalNavCount++;
            if (navCountForLoad > MAX_NAV_PER_LOAD || totalNavCount > maxTotalNav) {
                pageLoading = false;
                stopWebViewQuietly(view);
                handleSyncLoadFailure("NAV_LIMIT");
                return;
            }

            if (syncState == STATE_LIST_LOADING || syncState == STATE_DETAIL_LOADING) {
                waitingForPageLoad = true;
                expectedMinPageSeq = pageSeq;
                return;
            }

            if (syncState == STATE_LIST_SCANNING) {
                cancelCurrentOp();
                syncState = STATE_LIST_LOADING;
                waitingForPageLoad = true;
                expectedMinPageSeq = pageSeq;
                stageDeadline = System.currentTimeMillis() + LIST_TIMEOUT_MS;
                armStageWatchdog();
                return;
            }

            if (syncState == STATE_STEP_CLICKING || syncState == STATE_DETAIL_POLLING
                || syncState == STATE_MORE_CLICKING) {
                boolean wasMore = syncState == STATE_MORE_CLICKING;
                cancelCurrentOp();
                if (wasMore) {
                    moreStepIndex++;
                    moreWaitsForCurrentStep = 0;
                    detailPollsSinceLastAction = 0;
                }
                syncState = STATE_DETAIL_LOADING;
                waitingForPageLoad = true;
                expectedMinPageSeq = pageSeq;
                stageDeadline = Math.max(stageDeadline, System.currentTimeMillis() + 5000L);
                armStageWatchdog();
            }
        }

        @Override
        public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
            if (!isCurrentWebView(view) || config == null || url == null) return;
            if (isInternalBlank(url)) return;
            if (!isAllowedMainFrameUrl(url, config.hosts)) {
                onBlockedNavigation(true);
                return;
            }
            currentTopUrl = url;
            updateRealDomainDisplay(url);
            if (syncMode && syncState != STATE_DONE && syncState != STATE_IDLE
                && isLoginOrVerifyUrl(url, config)) {
                stopWebViewQuietly(view);
                finishWithLoginRequired();
            }
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (!isCurrentWebView(view) || config == null || url == null) return;
            if (isInternalBlank(url)) {
                pageLoading = false;
                pendingLoadUrl = "";
                return;
            }
            if (!isAllowedMainFrameUrl(url, config.hosts)) {
                pageLoading = false;
                onBlockedNavigation(true);
                return;
            }

            String liveUrl = safeWebViewUrl(view);
            if (liveUrl != null && !liveUrl.isEmpty() && !sameUrlIgnoringFragment(url, liveUrl)) {
                return;
            }

            currentTopUrl = url;
            pendingLoadUrl = "";
            pageLoading = false;
            updateRealDomainDisplay(url);

            if (!syncMode) return;

            if (isLoginOrVerifyUrl(url, config)) {
                finishWithLoginRequired();
                return;
            }

            if (!waitingForPageLoad || pageSeq < expectedMinPageSeq) return;
            if (syncState != STATE_LIST_LOADING && syncState != STATE_DETAIL_LOADING) return;

            waitingForPageLoad = false;

            if (mainFrameHttpErrorPageSeq == pageSeq && mainFrameHttpError >= 400) {
                int code = mainFrameHttpError;
                mainFrameHttpError = 0;
                mainFrameHttpErrorPageSeq = -1L;
                if (code == 401) {
                    finishWithLoginRequired();
                } else {
                    handleSyncLoadFailure("HTTP_ERROR");
                }
                return;
            }

            onSyncPageSettled();
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!isCurrentWebView(view) || request == null || !request.isForMainFrame()) return;
            String errUrl = request.getUrl() == null ? "" : request.getUrl().toString();
            if (isInternalBlank(errUrl)) return;
            pageLoading = false;
            pendingLoadUrl = "";
            if (!syncMode) {
                updateStatusText("页面加载失败，请检查网络或返回重试");
                return;
            }
            boolean isSsl = error != null && error.getErrorCode() == WebViewClient.ERROR_FAILED_SSL_HANDSHAKE;
            handleSyncLoadFailure(isSsl ? "TLS_FAILED" : "LOAD_ERROR");
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request,
                                        WebResourceResponse errorResponse) {
            if (!isCurrentWebView(view) || request == null || !request.isForMainFrame()) return;
            if (errorResponse == null) return;
            int statusCode = errorResponse.getStatusCode();
            if (statusCode >= 400) {
                mainFrameHttpError = statusCode;
                mainFrameHttpErrorPageSeq = pageSeq;
            }
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler sslHandler, SslError error) {
            if (sslHandler != null) {
                try {
                    sslHandler.cancel();
                } catch (Throwable ignored) {
                    // Unconditionally cancel SSL errors.
                }
            }
            if (!isCurrentWebView(view)) return;
            String errUrl = error == null ? "" : error.getUrl();
            boolean relevant = pageLoading || waitingForPageLoad
                || sameUrlIgnoringFragment(errUrl, currentTopUrl)
                || sameUrlIgnoringFragment(errUrl, pendingLoadUrl);
            if (!relevant) return;
            pageLoading = false;
            pendingLoadUrl = "";
            if (syncMode) {
                handleSyncLoadFailure("TLS_FAILED");
            } else {
                updateStatusText("HTTPS 证书校验失败，已阻止访问");
            }
        }

        @Override
        public void onReceivedHttpAuthRequest(WebView view, HttpAuthHandler authHandler,
                                              String host, String realm) {
            if (authHandler != null) {
                try {
                    authHandler.cancel();
                } catch (Throwable ignored) {
                    // Ignore.
                }
            }
            if (isCurrentWebView(view) && !syncMode) {
                updateStatusText("已阻止 HTTP 认证请求");
            }
        }

        @Override
        public void onReceivedClientCertRequest(WebView view, ClientCertRequest request) {
            if (request != null) {
                try {
                    request.cancel();
                } catch (Throwable ignored) {
                    // Ignore.
                }
            }
            if (isCurrentWebView(view) && !syncMode) {
                updateStatusText("已阻止客户端证书请求");
            }
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            if (!isCurrentWebView(view)) return true;
            runSeq++;
            opSeq++;
            evalInFlight = false;
            clearAllTimers();
            pageLoading = false;
            waitingForPageLoad = false;
            pendingLoadUrl = "";
            currentTopUrl = "";
            webView = null;
            webViewCreated = false;
            destroyWebViewQuietly(view);
            if (syncMode) {
                finishWithResult(RESULT_OK, buildFailureSummary("RENDERER_GONE"));
                return true;
            }
            if (!destroying) {
                if (createWebView()) {
                    updateRealDomainDisplay("");
                    updateStatusText("页面渲染进程已中断并重建，请重新加载");
                } else {
                    finishWithResult(RESULT_CANCELED, capSummary("站点:" + config.name + " 状态:页面渲染中断"));
                }
            }
            return true;
        }
    }

    private void onBlockedNavigation(boolean stopCurrent) {
        if (stopCurrent && webView != null) {
            stopWebViewQuietly(webView);
        }
        pageLoading = false;
        pendingLoadUrl = "";
        if (!syncMode) {
            updateStatusText("已阻止非允许域名、外部跳转、不安全协议或交易路径");
            if (stopCurrent && webView != null) {
                try {
                    webView.loadUrl("about:blank");
                } catch (Throwable ignored) {
                    // Ignore.
                }
            }
            return;
        }
        handleSyncLoadFailure("BLOCKED_NAVIGATION");
    }

    private void stopWebViewQuietly(WebView view) {
        if (view == null) return;
        try {
            view.stopLoading();
        } catch (Throwable ignored) {
            // Ignore.
        }
    }

    private String safeWebViewUrl(WebView view) {
        if (view == null) return null;
        try {
            return view.getUrl();
        } catch (Throwable t) {
            return null;
        }
    }

    /* ------------------------------ Auto-Sync State Machine ------------------------------ */

    private void startAutoSync() {
        driverSource = loadDriverAsset();
        if (driverSource == null || driverSource.length() < 10) {
            finishWithResult(RESULT_OK, buildFailureSummary("DRIVER_MISSING"));
            return;
        }
        if (webView == null || config == null) {
            finishWithResult(RESULT_OK, buildFailureSummary("WEBVIEW_UNAVAILABLE"));
            return;
        }

        armGlobalWatchdog();
        loadListPage(config.listUrl, -1);
    }

    private void stopByUser() {
        if (resultSent) return;
        String summary = buildSyncSummary("已手动停止", true);
        finishWithResult(RESULT_CANCELED, summary);
    }

    private void finishWithLoginRequired() {
        if (resultSent) return;
        loginRequired = true;
        finishWithResult(RESULT_OK, buildSyncSummary(null, false));
    }

    private void finishSyncNormally() {
        if (resultSent) return;
        finishWithResult(RESULT_OK, buildSyncSummary(null, false));
    }

    private void handleSyncLoadFailure(String reason) {
        if (resultSent || destroying || syncState == STATE_DONE) return;
        boolean inDetail = (syncState == STATE_DETAIL_LOADING
            || syncState == STATE_DETAIL_POLLING
            || syncState == STATE_STEP_CLICKING
            || syncState == STATE_MORE_CLICKING);
        cancelCurrentOp();
        waitingForPageLoad = false;
        pageLoading = false;
        pendingLoadUrl = "";

        if (inDetail) {
            targetsFailed++;
            if (partialFailureReason == null) partialFailureReason = reason;
            if ("TLS_FAILED".equals(reason) || "NAV_LIMIT".equals(reason)) {
                finishWithResult(RESULT_OK, buildSyncSummary(null, false));
                return;
            }
            processNextQueuedTarget();
            return;
        }

        if (readItems.isEmpty()) {
            finishWithResult(RESULT_OK, buildFailureSummary(reason));
        } else {
            partialFailureReason = reason;
            finishSyncNormally();
        }
    }

    private void loadListPage(String url, int forStepIndex) {
        if (destroying || resultSent || webView == null || config == null) return;
        if (!isAllowedMainFrameUrl(url, config.hosts)) {
            handleSyncLoadFailure("BLOCKED_NAVIGATION");
            return;
        }
        if (isLoginOrVerifyUrl(url, config)) {
            finishWithLoginRequired();
            return;
        }

        cancelCurrentOp();
        if (forStepIndex < 0) {
            if (!visitedListUrls.add(url)) {
                processNextQueuedTarget();
                return;
            }
            listPagesVisited++;
            currentListUrl = url;
            nextPageUrl = "";
            cardIndex = 0;
            needListReloadForStep = false;
            pendingStepIndices.clear();
            emptyConfirmPending = false;
            updateStatusText("正在加载订单列表（第 " + listPagesVisited + " 页）…");
        } else {
            updateStatusText("正在返回订单列表以继续读取…");
        }

        reloadingForStepIndex = forStepIndex;
        listPolls = 0;
        jsErrorCount = 0;
        navCountForLoad = 0;
        syncState = STATE_LIST_LOADING;
        waitingForPageLoad = true;
        expectedMinPageSeq = pageSeq + 1L;
        pendingLoadUrl = url;
        stageDeadline = System.currentTimeMillis() + LIST_TIMEOUT_MS;
        updateRealDomainDisplay(url);
        armStageWatchdog();

        boolean exactSameUrl = url.equals(currentTopUrl);
        boolean hashOnlyNav = !exactSameUrl && sameUrlIgnoringFragment(currentTopUrl, url);
        try {
            if (exactSameUrl && forStepIndex >= 0) {
                webView.reload();
            } else {
                webView.loadUrl(url);
                if (hashOnlyNav) {
                    currentTopUrl = url;
                    pendingLoadUrl = "";
                    waitingForPageLoad = false;
                    expectedMinPageSeq = pageSeq;
                    syncState = STATE_LIST_SCANNING;
                    scheduleOp(SPA_POLL_DELAY_MS, new Runnable() {
                        @Override
                        public void run() {
                            pollListPhase();
                        }
                    });
                }
            }
        } catch (Throwable t) {
            handleSyncLoadFailure("LOAD_ERROR");
        }
    }

    private void startDirectDetailLoad(String url) {
        if (destroying || resultSent || webView == null || config == null) return;
        if (!isAllowedMainFrameUrl(url, config.hosts)) {
            blockedLinkCount++;
            processNextQueuedTarget();
            return;
        }
        if (isLoginOrVerifyUrl(url, config)) {
            finishWithLoginRequired();
            return;
        }
        if (!visitedDetailUrls.add(url)) {
            processNextQueuedTarget();
            return;
        }

        cancelCurrentOp();
        targetsAttempted++;
        activeTargetViaStep = false;
        activeStepCardIndex = -1;
        detailPolls = 0;
        detailPollsSinceLastAction = 0;
        moreStepIndex = 1;
        moreWaitsForCurrentStep = 0;
        jsErrorCount = 0;
        navCountForLoad = 0;
        syncState = STATE_DETAIL_LOADING;
        waitingForPageLoad = true;
        expectedMinPageSeq = pageSeq + 1L;
        pendingLoadUrl = url;
        stageDeadline = System.currentTimeMillis() + DETAIL_TIMEOUT_MS;
        updateRealDomainDisplay(url);
        updateStatusText("正在读取第 " + targetsAttempted + " 单物流详情…");
        armStageWatchdog();

        boolean hashOnlyNav = sameUrlIgnoringFragment(currentTopUrl, url) && !url.equals(currentTopUrl);
        try {
            webView.loadUrl(url);
            if (hashOnlyNav) {
                currentTopUrl = url;
                pendingLoadUrl = "";
                waitingForPageLoad = false;
                expectedMinPageSeq = pageSeq;
                syncState = STATE_DETAIL_POLLING;
                scheduleOp(SPA_POLL_DELAY_MS, new Runnable() {
                    @Override
                    public void run() {
                        pollDetailPhase();
                    }
                });
            }
        } catch (Throwable t) {
            handleSyncLoadFailure("LOAD_ERROR");
        }
    }

    private void startStepClick(int stepCardIndex) {
        if (destroying || resultSent || webView == null || config == null) return;
        if (config.steps.length == 0) {
            blockedLinkCount++;
            processNextQueuedTarget();
            return;
        }
        cancelCurrentOp();
        targetsAttempted++;
        activeTargetViaStep = true;
        activeStepCardIndex = stepCardIndex;
        needListReloadForStep = true;
        stepWaits = 0;
        detailPolls = 0;
        detailPollsSinceLastAction = 0;
        moreStepIndex = 1;
        moreWaitsForCurrentStep = 0;
        jsErrorCount = 0;
        navCountForLoad = 0;
        syncState = STATE_STEP_CLICKING;
        stageDeadline = System.currentTimeMillis() + DETAIL_TIMEOUT_MS;
        updateStatusText("正在打开第 " + targetsAttempted + " 单物流详情…");
        armStageWatchdog();
        runStepPhase();
    }

    private void onSyncPageSettled() {
        cancelCurrentOp();
        if (syncState == STATE_LIST_LOADING) {
            if (reloadingForStepIndex < 0 && !currentTopUrl.isEmpty()
                && isAllowedMainFrameUrl(currentTopUrl, config.hosts) && cardIndex == 0) {
                currentListUrl = currentTopUrl;
            }
            syncState = STATE_LIST_SCANNING;
            scheduleOp(SETTLE_DELAY_MS, new Runnable() {
                @Override
                public void run() {
                    pollListPhase();
                }
            });
            return;
        }
        if (syncState == STATE_DETAIL_LOADING) {
            syncState = STATE_DETAIL_POLLING;
            scheduleOp(SETTLE_DELAY_MS, new Runnable() {
                @Override
                public void run() {
                    pollDetailPhase();
                }
            });
        }
    }

    private void pollListPhase() {
        if (destroying || resultSent || syncState != STATE_LIST_SCANNING) return;
        if (System.currentTimeMillis() >= stageDeadline || listPolls >= MAX_LIST_POLLS) {
            if (reloadingForStepIndex >= 0) {
                targetsFailed++;
                reloadingForStepIndex = -1;
                processNextQueuedTarget();
            } else {
                handleSyncLoadFailure("TIMEOUT");
            }
            return;
        }
        if (reloadingForStepIndex < 0
            && (pendingStepIndices.size() + pendingLinks.size() + targetsAttempted >= config.maxTargets
                || cardIndex >= MAX_CARD_SCAN_PER_PAGE)) {
            processNextQueuedTarget();
            return;
        }

        final int queryIndex = reloadingForStepIndex >= 0 ? reloadingForStepIndex : cardIndex;
        listPolls++;
        evaluateDriver("list", queryIndex, new DriverCallback() {
            @Override
            public void onResult(JSONObject obj) {
                handleListPhaseResult(obj, queryIndex);
            }
        });
    }

    private void handleListPhaseResult(JSONObject obj, int queryIndex) {
        if (destroying || resultSent || syncState != STATE_LIST_SCANNING) return;
        if (obj == null) {
            jsErrorCount++;
            if (jsErrorCount >= MAX_JS_ERRORS) {
                handleSyncLoadFailure("DRIVER_ERROR");
            } else {
                scheduleListPoll(LIST_POLL_INTERVAL_MS);
            }
            return;
        }
        jsErrorCount = 0;
        String kind = obj.optString("kind", "");

        if ("login".equals(kind)) {
            finishWithLoginRequired();
            return;
        }
        if ("wait".equals(kind)) {
            scheduleListPoll(LIST_POLL_INTERVAL_MS);
            return;
        }

        if (reloadingForStepIndex >= 0) {
            int expectedIdx = reloadingForStepIndex;
            reloadingForStepIndex = -1;
            if ("step".equals(kind)) {
                startStepClick(expectedIdx);
                return;
            }
            if ("link".equals(kind)) {
                String url = obj.optString("url", "");
                if (isAllowedMainFrameUrl(url, config.hosts) && !isLoginOrVerifyUrl(url, config)
                    && !visitedDetailUrls.contains(url)) {
                    startDirectDetailLoad(url);
                    return;
                }
            }
            targetsFailed++;
            if (partialFailureReason == null) partialFailureReason = "STEP_UNAVAILABLE";
            processNextQueuedTarget();
            return;
        }

        if ("link".equals(kind)) {
            emptyConfirmPending = false;
            String url = obj.optString("url", "");
            if (!isAllowedMainFrameUrl(url, config.hosts)) {
                blockedLinkCount++;
            } else if (isLoginOrVerifyUrl(url, config)) {
                finishWithLoginRequired();
                return;
            } else if (!visitedDetailUrls.contains(url) && !pendingLinks.contains(url)) {
                pendingLinks.addLast(url);
            }
            cardIndex++;
            listPolls = 0;
            stageDeadline = System.currentTimeMillis() + LIST_TIMEOUT_MS;
            armStageWatchdog();
            if (pendingStepIndices.size() + pendingLinks.size() + targetsAttempted >= config.maxTargets
                || cardIndex >= MAX_CARD_SCAN_PER_PAGE) {
                processNextQueuedTarget();
                return;
            }
            scheduleListPoll(NEXT_CARD_DELAY_MS);
            return;
        }

        if ("step".equals(kind)) {
            emptyConfirmPending = false;
            if (config.steps.length > 0) {
                pendingStepIndices.addLast(Integer.valueOf(queryIndex));
            } else {
                blockedLinkCount++;
            }
            cardIndex++;
            listPolls = 0;
            stageDeadline = System.currentTimeMillis() + LIST_TIMEOUT_MS;
            armStageWatchdog();
            if (pendingStepIndices.size() + pendingLinks.size() + targetsAttempted >= config.maxTargets
                || cardIndex >= MAX_CARD_SCAN_PER_PAGE) {
                processNextQueuedTarget();
                return;
            }
            scheduleListPoll(NEXT_CARD_DELAY_MS);
            return;
        }

        if ("next".equals(kind)) {
            emptyConfirmPending = false;
            String url = obj.optString("url", "");
            if (isAllowedMainFrameUrl(url, config.hosts) && !isLoginOrVerifyUrl(url, config)
                && !visitedListUrls.contains(url) && listPagesVisited < MAX_LIST_PAGES) {
                nextPageUrl = url;
            } else if (!url.isEmpty() && !isAllowedMainFrameUrl(url, config.hosts)) {
                blockedLinkCount++;
            }
            processNextQueuedTarget();
            return;
        }

        if ("end".equals(kind)) {
            boolean validListTop = isAllowedMainFrameUrl(currentTopUrl, config.hosts)
                && !isLoginOrVerifyUrl(currentTopUrl, config);
            boolean looksEmptyFirstPage = validListTop
                && listPagesVisited == 1
                && cardIndex == 0
                && targetsAttempted == 0
                && readItems.isEmpty()
                && targetsFailed == 0
                && blockedLinkCount == 0
                && pendingStepIndices.isEmpty()
                && pendingLinks.isEmpty();
            if (looksEmptyFirstPage) {
                if (!emptyConfirmPending) {
                    emptyConfirmPending = true;
                    scheduleListPoll(EMPTY_CONFIRM_DELAY_MS);
                    return;
                }
                confirmedEmpty = true;
            }
            processNextQueuedTarget();
            return;
        }

        jsErrorCount++;
        if (jsErrorCount >= MAX_JS_ERRORS) {
            handleSyncLoadFailure("DRIVER_ERROR");
        } else {
            scheduleListPoll(LIST_POLL_INTERVAL_MS);
        }
    }

    private void processNextQueuedTarget() {
        if (destroying || resultSent) return;
        cancelCurrentOp();

        if (targetsAttempted < config.maxTargets) {
            if (!pendingStepIndices.isEmpty()) {
                int stepIdx = pendingStepIndices.removeFirst().intValue();
                if (!needListReloadForStep && sameUrlIgnoringFragment(currentTopUrl, currentListUrl)) {
                    startStepClick(stepIdx);
                } else {
                    loadListPage(currentListUrl, stepIdx);
                }
                return;
            }
            if (!pendingLinks.isEmpty()) {
                String url = pendingLinks.removeFirst();
                startDirectDetailLoad(url);
                return;
            }
            if (nextPageUrl != null && !nextPageUrl.isEmpty() && listPagesVisited < MAX_LIST_PAGES) {
                String next = nextPageUrl;
                nextPageUrl = "";
                loadListPage(next, -1);
                return;
            }
        }
        finishSyncNormally();
    }

    private void runStepPhase() {
        if (destroying || resultSent || syncState != STATE_STEP_CLICKING) return;
        if (System.currentTimeMillis() >= stageDeadline) {
            targetsFailed++;
            if (partialFailureReason == null) partialFailureReason = "TIMEOUT";
            processNextQueuedTarget();
            return;
        }
        evaluateDriver("step", activeStepCardIndex, new DriverCallback() {
            @Override
            public void onResult(JSONObject obj) {
                handleStepPhaseResult(obj);
            }
        });
    }

    private void handleStepPhaseResult(JSONObject obj) {
        if (destroying || resultSent || syncState != STATE_STEP_CLICKING) return;
        if (obj == null) {
            jsErrorCount++;
            if (jsErrorCount >= MAX_JS_ERRORS) {
                targetsFailed++;
                if (partialFailureReason == null) partialFailureReason = "DRIVER_ERROR";
                processNextQueuedTarget();
            } else {
                scheduleOp(SPA_POLL_DELAY_MS, new Runnable() {
                    @Override
                    public void run() {
                        runStepPhase();
                    }
                });
            }
            return;
        }
        jsErrorCount = 0;
        String kind = obj.optString("kind", "");
        if ("login".equals(kind)) {
            finishWithLoginRequired();
            return;
        }
        if ("clicked".equals(kind)) {
            syncState = STATE_DETAIL_POLLING;
            detailPollsSinceLastAction = 0;
            scheduleDetailPoll(SPA_POLL_DELAY_MS);
            return;
        }
        if ("wait".equals(kind)) {
            stepWaits++;
            if (stepWaits >= MAX_STEP_WAITS) {
                targetsFailed++;
                if (partialFailureReason == null) partialFailureReason = "STEP_TIMEOUT";
                processNextQueuedTarget();
            } else {
                scheduleOp(LIST_POLL_INTERVAL_MS, new Runnable() {
                    @Override
                    public void run() {
                        runStepPhase();
                    }
                });
            }
            return;
        }
        targetsFailed++;
        if (partialFailureReason == null) partialFailureReason = "STEP_UNAVAILABLE";
        processNextQueuedTarget();
    }

    private void pollDetailPhase() {
        if (destroying || resultSent || syncState != STATE_DETAIL_POLLING) return;
        if (System.currentTimeMillis() >= stageDeadline || detailPolls >= MAX_DETAIL_POLLS) {
            targetsFailed++;
            if (partialFailureReason == null) partialFailureReason = "TIMEOUT";
            processNextQueuedTarget();
            return;
        }
        detailPolls++;
        evaluateDriver("detail", 0, new DriverCallback() {
            @Override
            public void onResult(JSONObject obj) {
                handleDetailPhaseResult(obj);
            }
        });
    }

    private void handleDetailPhaseResult(JSONObject obj) {
        if (destroying || resultSent || syncState != STATE_DETAIL_POLLING) return;
        if (obj == null) {
            jsErrorCount++;
            if (jsErrorCount >= MAX_JS_ERRORS) {
                targetsFailed++;
                if (partialFailureReason == null) partialFailureReason = "DRIVER_ERROR";
                processNextQueuedTarget();
            } else {
                scheduleDetailPoll(DETAIL_POLL_INTERVAL_MS);
            }
            return;
        }
        jsErrorCount = 0;
        String kind = obj.optString("kind", "");
        if ("login".equals(kind)) {
            finishWithLoginRequired();
            return;
        }
        if ("detail".equals(kind)) {
            DetailItem item = sanitizeDetailItem(obj);
            if (item != null) {
                readItems.add(item);
                processNextQueuedTarget();
                return;
            }
        } else if (!"wait".equals(kind)) {
            jsErrorCount++;
            if (jsErrorCount >= MAX_JS_ERRORS) {
                targetsFailed++;
                if (partialFailureReason == null) partialFailureReason = "DRIVER_ERROR";
                processNextQueuedTarget();
                return;
            }
            scheduleDetailPoll(DETAIL_POLL_INTERVAL_MS);
            return;
        }

        detailPollsSinceLastAction++;
        int triggerAfter = activeTargetViaStep ? 2 : 4;
        if (moreStepIndex < config.steps.length && detailPollsSinceLastAction >= triggerAfter) {
            syncState = STATE_MORE_CLICKING;
            moreWaitsForCurrentStep = 0;
            runMorePhase();
            return;
        }
        scheduleDetailPoll(DETAIL_POLL_INTERVAL_MS);
    }

    private void runMorePhase() {
        if (destroying || resultSent || syncState != STATE_MORE_CLICKING) return;
        if (System.currentTimeMillis() >= stageDeadline) {
            targetsFailed++;
            if (partialFailureReason == null) partialFailureReason = "TIMEOUT";
            processNextQueuedTarget();
            return;
        }
        evaluateDriver("more", moreStepIndex, new DriverCallback() {
            @Override
            public void onResult(JSONObject obj) {
                handleMorePhaseResult(obj);
            }
        });
    }

    private void handleMorePhaseResult(JSONObject obj) {
        if (destroying || resultSent || syncState != STATE_MORE_CLICKING) return;
        if (obj != null) {
            String kind = obj.optString("kind", "");
            if ("login".equals(kind)) {
                finishWithLoginRequired();
                return;
            }
            if ("clicked".equals(kind)) {
                moreStepIndex++;
                moreWaitsForCurrentStep = 0;
                detailPollsSinceLastAction = 0;
                syncState = STATE_DETAIL_POLLING;
                scheduleDetailPoll(SPA_POLL_DELAY_MS);
                return;
            }
        }
        moreWaitsForCurrentStep++;
        if (moreWaitsForCurrentStep >= MAX_MORE_WAITS_PER_STEP) {
            moreStepIndex++;
            moreWaitsForCurrentStep = 0;
            detailPollsSinceLastAction = 0;
            syncState = STATE_DETAIL_POLLING;
            scheduleDetailPoll(DETAIL_POLL_INTERVAL_MS);
            return;
        }
        scheduleOp(DETAIL_POLL_INTERVAL_MS, new Runnable() {
            @Override
            public void run() {
                runMorePhase();
            }
        });
    }

    /* ------------------------------ JS Driver Evaluation ------------------------------ */

    private interface DriverCallback {
        void onResult(JSONObject obj);
    }

    private void evaluateDriver(String phase, int index, final DriverCallback callback) {
        if (destroying || resultSent || webView == null || config == null || driverSource == null) {
            return;
        }
        if (evalInFlight) return;
        evalInFlight = true;

        final long capturedRun = runSeq;
        final long capturedPage = pageSeq;
        final long capturedOp = opSeq;
        final String js = "(" + driverSource + ")(" + config.canonicalJson + ","
            + JSONObject.quote(phase) + "," + index + ")";

        try {
            webView.evaluateJavascript(js, new ValueCallback<String>() {
                @Override
                public void onReceiveValue(String value) {
                    if (destroying || resultSent
                        || capturedRun != runSeq
                        || capturedPage != pageSeq
                        || capturedOp != opSeq) {
                        return;
                    }
                    evalInFlight = false;
                    callback.onResult(parseJsObjectResult(value));
                }
            });
        } catch (Throwable t) {
            if (capturedRun == runSeq && capturedPage == pageSeq && capturedOp == opSeq) {
                evalInFlight = false;
                callback.onResult(null);
            }
        }
    }

    private static JSONObject parseJsObjectResult(String raw) {
        if (raw == null || raw.isEmpty() || "null".equals(raw) || "undefined".equals(raw)) {
            return null;
        }
        try {
            Object parsed = new JSONTokener(raw).nextValue();
            if (parsed instanceof JSONObject) {
                return (JSONObject) parsed;
            }
        } catch (JSONException ignored) {
            // Driver contract returns an object, not a string.
        }
        return null;
    }

    private String loadDriverAsset() {
        InputStream in = null;
        try {
            AssetManager am = getAssets();
            if (am == null) return null;
            in = am.open(DRIVER_ASSET_NAME);
            if (in == null) return null;
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int total = 0;
            int read;
            while ((read = in.read(buf)) != -1) {
                if (read == 0) continue;
                if (total > MAX_DRIVER_BYTES - read) return null;
                out.write(buf, 0, read);
                total += read;
            }
            String decoded = decodeUtf8Strict(out.toByteArray());
            if (decoded == null) return null;
            if (!decoded.isEmpty() && decoded.charAt(0) == '\uFEFF') {
                decoded = decoded.substring(1);
            }
            decoded = decoded.trim();
            while (decoded.endsWith(";")) {
                decoded = decoded.substring(0, decoded.length() - 1).trim();
            }
            return decoded.isEmpty() ? null : decoded;
        } catch (IOException e) {
            return null;
        } catch (RuntimeException e) {
            return null;
        } finally {
            if (in != null) {
                try {
                    in.close();
                } catch (IOException ignored) {
                    // Ignore close errors.
                }
            }
        }
    }

    /* ------------------------------ Timers & Watchdogs ------------------------------ */

    private void cancelCurrentOp() {
        opSeq++;
        evalInFlight = false;
        if (scheduledTask != null && handler != null) {
            handler.removeCallbacks(scheduledTask);
        }
        scheduledTask = null;
        disarmStageWatchdog();
    }

    private void clearAllTimers() {
        cancelCurrentOp();
        globalWatchdogGen++;
        if (globalWatchdog != null && handler != null) {
            handler.removeCallbacks(globalWatchdog);
        }
        globalWatchdog = null;
    }

    private void scheduleListPoll(long delayMs) {
        scheduleOp(delayMs, new Runnable() {
            @Override
            public void run() {
                pollListPhase();
            }
        });
    }

    private void scheduleDetailPoll(long delayMs) {
        scheduleOp(delayMs, new Runnable() {
            @Override
            public void run() {
                pollDetailPhase();
            }
        });
    }

    private void scheduleOp(long delayMs, final Runnable action) {
        if (handler == null || destroying || resultSent) return;
        if (scheduledTask != null) {
            handler.removeCallbacks(scheduledTask);
        }
        final long capturedRun = runSeq;
        final long capturedPage = pageSeq;
        final long capturedOp = opSeq;
        Runnable wrapper = new Runnable() {
            @Override
            public void run() {
                scheduledTask = null;
                if (destroying || resultSent
                    || capturedRun != runSeq
                    || capturedPage != pageSeq
                    || capturedOp != opSeq) {
                    return;
                }
                action.run();
            }
        };
        scheduledTask = wrapper;
        handler.postDelayed(wrapper, Math.max(0L, delayMs));
    }

    private void disarmStageWatchdog() {
        stageWatchdogGen++;
        if (stageWatchdog != null && handler != null) {
            handler.removeCallbacks(stageWatchdog);
        }
        stageWatchdog = null;
    }

    private void armStageWatchdog() {
        disarmStageWatchdog();
        if (handler == null || destroying || resultSent) return;
        final int gen = stageWatchdogGen;
        final long capturedRun = runSeq;
        final long capturedOp = opSeq;
        Runnable wd = new Runnable() {
            @Override
            public void run() {
                if (destroying || resultSent
                    || gen != stageWatchdogGen
                    || capturedRun != runSeq
                    || capturedOp != opSeq) {
                    return;
                }
                handleSyncLoadFailure("TIMEOUT");
            }
        };
        stageWatchdog = wd;
        long delay = Math.max(0L, stageDeadline - System.currentTimeMillis()) + 250L;
        handler.postDelayed(wd, delay);
    }

    private void armGlobalWatchdog() {
        globalWatchdogGen++;
        if (globalWatchdog != null && handler != null) {
            handler.removeCallbacks(globalWatchdog);
        }
        if (handler == null || destroying || resultSent || config == null) return;
        final int gen = globalWatchdogGen;
        final long capturedRun = runSeq;
        long timeoutMs = Math.min(180000L, 45000L + config.maxTargets * 15000L);
        Runnable wd = new Runnable() {
            @Override
            public void run() {
                if (destroying || resultSent || gen != globalWatchdogGen || capturedRun != runSeq) {
                    return;
                }
                if (!readItems.isEmpty()) {
                    partialFailureReason = "TIMEOUT";
                    finishSyncNormally();
                } else {
                    finishWithResult(RESULT_OK, buildFailureSummary("TIMEOUT"));
                }
            }
        };
        globalWatchdog = wd;
        handler.postDelayed(wd, timeoutMs);
    }

    /* ------------------------------ Sanitization & Short-Label Summary ------------------------------ */

    private static DetailItem sanitizeDetailItem(JSONObject obj) {
        String status = sanitizeShortText(obj.optString("status", ""), 24);
        String carrier = sanitizeShortText(obj.optString("carrier", ""), 20);
        String numberTail = sanitizeNumberTail(obj.optString("number", ""));
        String code = sanitizePickupCode(obj.optString("code", ""));
        String place = sanitizePlace(obj.optString("place", ""), 40);
        if (status.isEmpty() && carrier.isEmpty() && numberTail.isEmpty()
            && code.isEmpty() && place.isEmpty()) {
            return null;
        }
        return new DetailItem(status, carrier, numberTail, code, place);
    }

    private static String sanitizeShortText(String raw, int maxLen) {
        if (raw == null || raw.isEmpty() || maxLen <= 0) return "";
        StringBuilder sb = new StringBuilder();
        boolean lastSpace = false;
        for (int i = 0; i < raw.length() && sb.length() < maxLen + 48; i++) {
            char c = raw.charAt(i);
            if (c == '\n' || c == '\r' || c == '\t' || c == ' ' || c == '\u00a0') {
                if (!lastSpace && sb.length() > 0) {
                    sb.append(' ');
                    lastSpace = true;
                }
            } else if (c < 0x20 || c == 0x7f || (c >= 0x80 && c <= 0x9f)
                || c == '\u2028' || c == '\u2029' || c == '\ufeff') {
                // Drop control and line-separator characters.
            } else {
                sb.append(c);
                lastSpace = false;
            }
        }
        String s = sb.toString().trim();
        s = s.replaceAll("(?i)https?://\\S+", " ");
        s = s.replaceAll("(?i)javascript:\\S+", " ");
        s = s.replaceAll("(?<![A-Za-z0-9])(?:\\+?86[-\\s]?)?1[3-9]\\d{9}(?![A-Za-z0-9])", " ");
        s = s.replaceAll("\\d{8,}", " ");
        s = s.replaceAll("\\s+", " ").trim();
        if (s.length() > maxLen) {
            s = s.substring(0, maxLen).trim();
        }
        return s;
    }

    private static String sanitizeNumberTail(String raw) {
        if (raw == null || raw.isEmpty()) return "";
        StringBuilder alnum = new StringBuilder();
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            if ((c >= '0' && c <= '9') || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')) {
                alnum.append(Character.toUpperCase(c));
            }
        }
        if (alnum.length() < 4) return "";
        return alnum.substring(alnum.length() - 4);
    }

    private static String sanitizePickupCode(String raw) {
        if (raw == null || raw.isEmpty()) return "";
        String s = raw.replaceAll("[\\s\\u00a0\\u3000]+", "").toUpperCase(Locale.ROOT);
        if (s.length() < 2 || s.length() > 16) return "";
        if (s.charAt(0) == '-' || s.charAt(s.length() - 1) == '-' || s.indexOf("--") >= 0) {
            return "";
        }
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            boolean ok = (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-';
            if (!ok) return "";
        }
        String digits = s.replaceAll("[^0-9]", "");
        if (digits.length() == 11 && digits.matches("1[3-9]\\d{9}")) return "";
        return s;
    }

    private static String sanitizePlace(String raw, int maxLen) {
        if (raw == null || raw.isEmpty()) return "";
        String s = raw;
        for (int i = 0; i < SENSITIVE_PLACE_PREFIXES.length; i++) {
            String prefix = SENSITIVE_PLACE_PREFIXES[i];
            s = s.replaceAll(prefix + "\\s*[:：]?\\s*[^\\s,，;；。|｜]{0,40}", " ");
        }
        s = sanitizeShortText(s, maxLen);
        s = s.replaceAll("^[\\s:：,，;；|｜\\-]+|[\\s:：,，;；|｜\\-]+$", "").trim();
        return s;
    }

    private String buildSyncSummary(String overrideStatus, boolean stopped) {
        String name = config == null ? "外部模块" : config.name;
        if (!readItems.isEmpty()) {
            StringBuilder sb = new StringBuilder();
            sb.append("站点:").append(name).append(" 状态:");
            if (overrideStatus != null && !overrideStatus.isEmpty()) {
                sb.append(overrideStatus).append("(已读").append(readItems.size()).append("单)");
            } else if (loginRequired) {
                sb.append("已同步").append(readItems.size()).append("单(后续需登录)");
            } else if (targetsFailed > 0 || blockedLinkCount > 0 || partialFailureReason != null) {
                sb.append("已同步").append(readItems.size()).append("单(部分未读)");
            } else {
                sb.append("已同步").append(readItems.size()).append("单");
            }

            int shown = 0;
            for (int i = 0; i < readItems.size(); i++) {
                String line = formatDetailLine(i + 1, readItems.get(i));
                int remaining = readItems.size() - (i + 1);
                String tailNotice = remaining > 0 ? ("\n更多:另有" + remaining + "单") : "";
                if (sb.length() + 1 + line.length() + tailNotice.length() > MAX_SUMMARY_CHARS) {
                    int left = readItems.size() - shown;
                    if (left > 0) {
                        String overflow = "\n更多:另有" + left + "单";
                        if (sb.length() + overflow.length() <= MAX_SUMMARY_CHARS) {
                            sb.append(overflow);
                        }
                    }
                    break;
                }
                sb.append('\n').append(line);
                shown++;
            }
            return capSummary(sb.toString());
        }

        if (stopped) {
            return capSummary("站点:" + name + " 状态:已手动停止");
        }
        if (loginRequired) {
            return capSummary("站点:" + name + " 状态:需手动登录");
        }
        if (confirmedEmpty && targetsAttempted == 0 && targetsFailed == 0
            && blockedLinkCount == 0 && partialFailureReason == null) {
            return capSummary("站点:" + name + " 状态:暂无待收货订单");
        }
        if (targetsAttempted > 0) {
            return capSummary("站点:" + name + " 状态:同步失败 原因:0/" + targetsAttempted + "单可读");
        }
        if (blockedLinkCount > 0) {
            return capSummary("站点:" + name + " 状态:同步失败 原因:入口被拦截");
        }
        if (partialFailureReason != null) {
            return buildFailureSummary(partialFailureReason);
        }
        return buildFailureSummary("UNRECOGNIZED");
    }

    private String formatDetailLine(int index, DetailItem item) {
        StringBuilder line = new StringBuilder();
        line.append(index).append(".");
        if (!item.status.isEmpty()) {
            line.append(" 状态:").append(item.status);
        }
        if (!item.carrier.isEmpty()) {
            line.append(" 快递:").append(item.carrier);
        }
        if (!item.numberTail.isEmpty()) {
            line.append(" 尾号:").append(item.numberTail);
        }
        if (!item.code.isEmpty()) {
            line.append(" 取件码:").append(item.code);
        }
        if (!item.place.isEmpty()) {
            line.append(" 位置:").append(item.place);
        }
        return line.toString();
    }

    private String buildFailureSummary(String reason) {
        String name = config == null ? "外部模块" : config.name;
        return capSummary("站点:" + name + " 状态:同步失败 原因:" + failureLabel(reason));
    }

    private static String failureLabel(String reason) {
        if ("TIMEOUT".equals(reason)) return "读取超时";
        if ("TLS_FAILED".equals(reason)) return "HTTPS证书校验失败";
        if ("LOAD_ERROR".equals(reason)) return "页面加载失败";
        if ("HTTP_ERROR".equals(reason)) return "页面返回异常状态";
        if ("NAV_LIMIT".equals(reason)) return "页面跳转过多";
        if ("BLOCKED_NAVIGATION".equals(reason)) return "页面被拦截";
        if ("DRIVER_MISSING".equals(reason)) return "驱动脚本缺失";
        if ("DRIVER_ERROR".equals(reason)) return "驱动执行异常";
        if ("WEBVIEW_UNAVAILABLE".equals(reason)) return "网页组件不可用";
        if ("RENDERER_GONE".equals(reason)) return "页面渲染中断";
        if ("STEP_UNAVAILABLE".equals(reason) || "STEP_TIMEOUT".equals(reason)) return "详情入口未就绪";
        return "页面未识别";
    }

    private static String capSummary(String text) {
        if (text == null) return "";
        if (text.length() <= MAX_SUMMARY_CHARS) return text;
        return text.substring(0, MAX_SUMMARY_CHARS);
    }

    /* ------------------------------ Strict Config & URL Validation ------------------------------ */

    private static boolean isExactInt(JSONObject obj, String key, int expected) {
        Integer value = readExactInt(obj, key);
        return value != null && value.intValue() == expected;
    }

    private static Integer readExactInt(JSONObject obj, String key) {
        if (!obj.has(key) || obj.isNull(key)) return null;
        Object val = obj.opt(key);
        if (val instanceof Integer) return (Integer) val;
        if (val instanceof Long) {
            long lv = ((Long) val).longValue();
            if (lv >= Integer.MIN_VALUE && lv <= Integer.MAX_VALUE) {
                return Integer.valueOf((int) lv);
            }
        }
        return null;
    }

    private static String readSafeString(JSONObject obj, String key, int minLen, int maxLen) {
        if (!obj.has(key) || obj.isNull(key)) return null;
        Object val = obj.opt(key);
        if (!(val instanceof String)) return null;
        String s = (String) val;
        if (s.length() < minLen || s.length() > maxLen) return null;
        if (hasControlChars(s)) return null;
        return s;
    }

    private static String readSafeOptionalEmptyString(JSONObject obj, String key, int maxLen) {
        if (!obj.has(key) || obj.isNull(key)) return null;
        Object val = obj.opt(key);
        if (!(val instanceof String)) return null;
        String s = (String) val;
        if (s.length() > maxLen || hasControlChars(s)) return null;
        return s;
    }

    private static JSONArray readPhraseArray(JSONObject obj, String key, boolean allowEmpty) {
        if (!obj.has(key) || obj.isNull(key)) return null;
        JSONArray raw = obj.optJSONArray(key);
        if (raw == null) return null;
        int len = raw.length();
        if (!allowEmpty && len == 0) return null;
        if (len > MAX_PHRASE_ITEMS) return null;
        JSONArray clean = new JSONArray();
        for (int i = 0; i < len; i++) {
            Object entry = raw.opt(i);
            if (!(entry instanceof String)) return null;
            String s = (String) entry;
            if (s.isEmpty() || s.length() > MAX_PHRASE_LENGTH || hasControlChars(s)) {
                return null;
            }
            if (!s.equals(s.trim())) return null;
            clean.put(s);
        }
        return clean;
    }

    private static boolean containsForbiddenKeyRecursive(Object node, int depth, boolean insideExtract) {
        if (depth > 8) return true;
        if (node instanceof JSONObject) {
            JSONObject obj = (JSONObject) node;
            Iterator<String> keys = obj.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                if (k == null) return true;
                String lower = k.toLowerCase(Locale.ROOT);
                if (FORBIDDEN_CONFIG_KEYS.contains(lower)) return true;
                if (!insideExtract && "code".equals(lower)) return true;
                boolean childIsExtract = (depth == 0 && "extract".equals(lower));
                Object child = obj.opt(k);
                if (containsForbiddenKeyRecursive(child, depth + 1, childIsExtract)) return true;
            }
            return false;
        }
        if (node instanceof JSONArray) {
            JSONArray arr = (JSONArray) node;
            if (arr.length() > 64) return true;
            for (int i = 0; i < arr.length(); i++) {
                if (containsForbiddenKeyRecursive(arr.opt(i), depth + 1, insideExtract)) return true;
            }
        }
        return false;
    }

    private static boolean hasControlChars(String s) {
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c < 0x20 || c == 0x7f || (c >= 0x80 && c <= 0x9f)
                || c == '\u2028' || c == '\u2029' || c == '\ufeff') {
                return true;
            }
        }
        return false;
    }

    private static boolean isValidModuleId(String id) {
        if (id.isEmpty() || id.length() > 64) return false;
        char first = id.charAt(0);
        if (!isAsciiAlnum(first)) return false;
        for (int i = 1; i < id.length(); i++) {
            char c = id.charAt(i);
            if (!isAsciiAlnum(c) && c != '.' && c != '_' && c != '-') return false;
        }
        return true;
    }

    private static boolean isValidModuleName(String name) {
        if (name.isEmpty() || name.length() > MAX_NAME_LENGTH) return false;
        if (!name.equals(name.trim())) return false;
        for (int i = 0; i < name.length(); i++) {
            char c = name.charAt(i);
            boolean isCjk = c >= '\u4E00' && c <= '\u9FFF';
            boolean ok = isCjk || isAsciiAlnum(c) || c == ' ' || c == '-';
            if (!ok) return false;
        }
        return true;
    }

    private static boolean isSafeSimpleSelector(String selector, boolean allowEmpty) {
        if (selector == null) return false;
        if (selector.isEmpty()) return allowEmpty;
        if (selector.length() > MAX_SELECTOR_LENGTH) return false;
        if (!selector.equals(selector.trim())) return false;
        if (hasControlChars(selector)) return false;

        for (int i = 0; i < selector.length(); i++) {
            char c = selector.charAt(i);
            boolean ok = isAsciiAlnum(c) || c == '.' || c == '#' || c == '-' || c == '_' || c == ' ';
            if (!ok) return false;
        }

        String[] tokens = selector.split(" +");
        if (tokens.length == 0 || tokens.length > 16) return false;
        for (int i = 0; i < tokens.length; i++) {
            if (!isSafeCompoundSelectorToken(tokens[i])) return false;
        }
        return true;
    }

    private static boolean isSafeCompoundSelectorToken(String token) {
        if (token == null || token.isEmpty()) return false;
        int n = token.length();
        int i = 0;
        boolean consumed = false;

        char first = token.charAt(0);
        if (isAsciiAlpha(first)) {
            int start = 0;
            i = 1;
            while (i < n) {
                char c = token.charAt(i);
                if (isAsciiAlnum(c) || c == '-') {
                    i++;
                } else {
                    break;
                }
            }
            if (i - start > 32) return false;
            String tag = token.substring(start, i).toLowerCase(Locale.ROOT);
            if (FORBIDDEN_SELECTOR_TAGS.contains(tag)) return false;
            consumed = true;
        }

        while (i < n) {
            char marker = token.charAt(i);
            if (marker != '.' && marker != '#') return false;
            i++;
            int start = i;
            while (i < n) {
                char c = token.charAt(i);
                if (isAsciiAlnum(c) || c == '_' || c == '-') {
                    i++;
                } else {
                    break;
                }
            }
            int len = i - start;
            if (len < 1 || len > 48) return false;
            consumed = true;
        }
        return consumed;
    }

    private static boolean isValidPublicExactHost(String host, boolean requireLowercase) {
        if (host == null) return false;
        String candidate = requireLowercase ? host : host.toLowerCase(Locale.ROOT);
        if (candidate.length() < 4 || candidate.length() > 253) return false;
        if (candidate.startsWith(".") || candidate.endsWith(".") || candidate.contains("..")) {
            return false;
        }
        if (candidate.indexOf('.') <= 0) return false;

        String[] labels = candidate.split("\\.");
        if (labels.length < 2) return false;
        for (int i = 0; i < labels.length; i++) {
            String label = labels[i];
            if (label.isEmpty() || label.length() > 63) return false;
            if (!isLowerAsciiAlnum(label.charAt(0))
                || !isLowerAsciiAlnum(label.charAt(label.length() - 1))) {
                return false;
            }
            for (int j = 0; j < label.length(); j++) {
                char c = label.charAt(j);
                if (!isLowerAsciiAlnum(c) && c != '-') return false;
            }
        }

        String tld = labels[labels.length - 1];
        if (!isValidTld(tld)) return false;

        for (int i = 0; i < RESERVED_HOST_SUFFIXES.length; i++) {
            if (hostEqualsOrSubdomain(candidate, RESERVED_HOST_SUFFIXES[i])) return false;
        }
        for (String builtin : BUILTIN_DOMAINS) {
            if (hostEqualsOrSubdomain(candidate, builtin)) return false;
        }
        return true;
    }

    private static boolean isValidTld(String tld) {
        if (tld.length() < 2 || tld.length() > 63) return false;
        if (tld.startsWith("xn--")) {
            return tld.length() >= 6 && tld.length() <= 63;
        }
        for (int i = 0; i < tld.length(); i++) {
            char c = tld.charAt(i);
            if (c < 'a' || c > 'z') return false;
        }
        return true;
    }

    private static boolean hostEqualsOrSubdomain(String host, String domain) {
        return host.equals(domain) || host.endsWith("." + domain);
    }

    private static Uri parseStrictHttpsUri(String url, boolean allowPort443) {
        if (url == null || url.isEmpty() || url.length() > MAX_URL_LENGTH) return null;
        if (!url.equals(url.trim())) return null;
        for (int i = 0; i < url.length(); i++) {
            char c = url.charAt(i);
            if (c <= 0x20 || c == 0x7f || c == '\\') return null;
        }
        Uri uri;
        try {
            uri = Uri.parse(url);
        } catch (Throwable t) {
            return null;
        }
        if (uri == null) return null;
        if (!"https".equalsIgnoreCase(uri.getScheme())) return null;
        if (uri.getUserInfo() != null || uri.getEncodedUserInfo() != null) return null;
        int port = uri.getPort();
        if (allowPort443) {
            if (port != -1 && port != 443) return null;
        } else {
            if (port != -1) return null;
        }
        String host = uri.getHost();
        if (host == null || host.isEmpty()) return null;
        String lowerHost = host.toLowerCase(Locale.ROOT);
        String authority = uri.getEncodedAuthority();
        if (authority == null || authority.indexOf('@') != -1) return null;
        String lowerAuth = authority.toLowerCase(Locale.ROOT);
        if (allowPort443) {
            if (!lowerAuth.equals(lowerHost) && !lowerAuth.equals(lowerHost + ":443")) {
                return null;
            }
        } else {
            if (!lowerAuth.equals(lowerHost)) return null;
        }
        return uri;
    }

    private static String extractStrictHost(String url) {
        Uri uri = parseStrictHttpsUri(url, false);
        if (uri == null || uri.getHost() == null) return null;
        return uri.getHost().toLowerCase(Locale.ROOT);
    }

    private static boolean isAllowedMainFrameUrl(String url, Set<String> allowedHosts) {
        if (allowedHosts == null || allowedHosts.isEmpty()) return false;
        Uri uri = parseStrictHttpsUri(url, false);
        if (uri == null) return false;
        String host = uri.getHost();
        if (host == null) return false;
        if (!allowedHosts.contains(host.toLowerCase(Locale.ROOT))) return false;
        String encodedPath = uri.getEncodedPath();
        if (encodedPath != null) {
            String lowerEncoded = encodedPath.toLowerCase(Locale.ROOT);
            if (lowerEncoded.contains("..") || lowerEncoded.contains("%2e%2e")
                || lowerEncoded.contains("%2f") || lowerEncoded.contains("%5c")
                || lowerEncoded.contains("\\")) {
                return false;
            }
        }
        return !isDangerousActionUrl(uri);
    }

    private static boolean isDangerousPathText(String rawPath) {
        if (rawPath == null || rawPath.isEmpty()) return false;
        String lowerPath = rawPath.toLowerCase(Locale.ROOT);
        int q = lowerPath.indexOf('?');
        if (q >= 0) lowerPath = lowerPath.substring(0, q);
        for (int i = 0; i < DANGEROUS_PATH_CN.length; i++) {
            if (lowerPath.contains(DANGEROUS_PATH_CN[i])) return true;
        }
        for (int i = 0; i < DANGEROUS_PATH_PAIRS.length; i++) {
            if (lowerPath.contains(DANGEROUS_PATH_PAIRS[i])) return true;
        }
        String[] slashSegments = lowerPath.split("/");
        for (int i = 0; i < slashSegments.length; i++) {
            String seg = slashSegments[i];
            if (!seg.isEmpty() && DANGEROUS_PATH_TOKENS.contains(seg)) {
                return true;
            }
        }
        String[] segments = lowerPath.split("[/._-]+");
        for (int i = 0; i < segments.length; i++) {
            if (!segments[i].isEmpty() && DANGEROUS_PATH_TOKENS.contains(segments[i])) {
                return true;
            }
        }
        return false;
    }

    private static boolean isDangerousActionUrl(Uri uri) {
        if (uri == null) return true;
        if (isDangerousPathText(uri.getPath())) return true;
        String fragment = uri.getFragment();
        if (fragment != null && !fragment.isEmpty() && isDangerousPathText(fragment)) {
            return true;
        }
        try {
            Set<String> queryNames = uri.getQueryParameterNames();
            if (queryNames != null) {
                for (String key : queryNames) {
                    if (key == null) continue;
                    if (!DANGEROUS_QUERY_KEYS.contains(key.toLowerCase(Locale.ROOT))) continue;
                    List<String> values = uri.getQueryParameters(key);
                    if (values == null) continue;
                    for (int i = 0; i < values.size(); i++) {
                        String v = values.get(i);
                        if (v != null && DANGEROUS_QUERY_VALUES.contains(v.toLowerCase(Locale.ROOT).trim())) {
                            return true;
                        }
                    }
                }
            }
        } catch (Throwable ignored) {
            return true;
        }
        return false;
    }

    private static boolean hasLoginVerifyPathToken(String rawPath) {
        if (rawPath == null || rawPath.isEmpty()) return false;
        String lower = rawPath.toLowerCase(Locale.ROOT);
        int q = lower.indexOf('?');
        if (q >= 0) lower = lower.substring(0, q);
        String[] segments = lower.split("[/._-]+");
        for (int i = 0; i < segments.length; i++) {
            if (!segments[i].isEmpty() && LOGIN_VERIFY_PATH_TOKENS.contains(segments[i])) {
                return true;
            }
        }
        return false;
    }

    private static boolean isLoginOrVerifyUrl(String url, ExtraConfig cfg) {
        if (url == null || cfg == null) return false;
        if (!sameUrlIgnoringFragment(cfg.loginUrl, cfg.listUrl)
            && sameUrlIgnoringFragment(url, cfg.loginUrl)) {
            return true;
        }
        Uri uri = parseStrictHttpsUri(url, false);
        if (uri == null) return false;
        String path = safeLowerPath(uri);
        if (!path.equals(cfg.listPath) && hasLoginVerifyPathToken(path)) {
            return true;
        }
        String fragment = uri.getFragment();
        if (fragment != null && !fragment.isEmpty() && hasLoginVerifyPathToken(fragment)) {
            return true;
        }
        return false;
    }

    private static String safeLowerPath(Uri uri) {
        if (uri == null || uri.getPath() == null) return "/";
        String p = uri.getPath().toLowerCase(Locale.ROOT);
        return p.isEmpty() ? "/" : p;
    }

    private static boolean isInternalBlank(String url) {
        return "about:blank".equalsIgnoreCase(url);
    }

    private static boolean sameUrlIgnoringFragment(String a, String b) {
        if (a == null || b == null || a.isEmpty() || b.isEmpty()) return false;
        int ha = a.indexOf('#');
        int hb = b.indexOf('#');
        String sa = ha >= 0 ? a.substring(0, ha) : a;
        String sb = hb >= 0 ? b.substring(0, hb) : b;
        return sa.equals(sb);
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

    private static String escapeJsLineSeparators(String json) {
        return json
            .replace(String.valueOf((char) 0x2028), "\\u2028")
            .replace(String.valueOf((char) 0x2029), "\\u2029");
    }

    private static String decodeUtf8Strict(byte[] bytes) {
        if (bytes == null) return null;
        CharsetDecoder decoder = StandardCharsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT);
        try {
            return decoder.decode(ByteBuffer.wrap(bytes)).toString();
        } catch (CharacterCodingException e) {
            return null;
        }
    }

    private static boolean isAsciiAlpha(char c) {
        return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
    }

    private static boolean isAsciiAlnum(char c) {
        return isAsciiAlpha(c) || (c >= '0' && c <= '9');
    }

    private static boolean isLowerAsciiAlnum(char c) {
        return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9');
    }

    private static int clampInt(int value, int min, int max) {
        if (value < min) return min;
        if (value > max) return max;
        return value;
    }
}
