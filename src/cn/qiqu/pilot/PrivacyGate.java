package cn.qiqu.pilot;

import android.app.Activity;
import android.app.Application;
import android.app.Dialog;
import android.content.ComponentName;
import android.content.Context;
import android.content.DialogInterface;
import android.content.SharedPreferences;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.graphics.drawable.StateListDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Looper;
import android.os.SystemClock;
import android.text.TextUtils;
import android.util.StateSet;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.lang.ref.WeakReference;
import java.nio.charset.StandardCharsets;

/**
 * 齐取离线隐私政策首启门禁、阅读弹窗与撤回确认。
 *
 * 独立版本化同意状态保存于私有偏好 qiqu_privacy_gate/accepted_policy_version，
 * 不复用新手引导或主题偏好；未同意当前版本时在主首页创建 WebView 与加载订单前拦截。
 * 仅从 APK 内置 assets/PRIVACY.zh.txt、LICENSE.zh.txt、LICENSE.en.txt 读取纯文本，
 * 不联网、不申请权限、不依赖第三方库或 XML 资源。
 */
final class PrivacyGate {

    private static final String PREFS_NAME = "qiqu_privacy_gate";
    private static final String KEY_ACCEPTED_VERSION = "accepted_policy_version";
    static final int POLICY_VERSION = 1;

    private static final String PRIVACY_ZH_ASSET = "PRIVACY.zh.txt";
    private static final String LICENSE_ZH_ASSET = "LICENSE.zh.txt";
    private static final String LICENSE_EN_ASSET = "LICENSE.en.txt";

    private static final int TAB_PRIVACY = 0;
    private static final int TAB_LICENSE = 1;
    private static final long POST_ACCEPT_WINDOW_MS = 10_000L;

    private static ComponentName sPendingPostAcceptComponent;
    private static long sPendingPostAcceptAtMs;
    private static WeakReference<HostGateState> sActiveGate;
    private static WeakReference<Dialog> sPrivacyDialog;
    private static WeakReference<Activity> sPrivacyDialogHost;
    private static WeakReference<Dialog> sRevokeConfirmDialog;
    private static WeakReference<Activity> sRevokeConfirmHost;

    private PrivacyGate() {
    }

    /** 检查用户是否已明确同意当前版本隐私政策；任何读取异常均按未同意处理。 */
    static boolean isAccepted(Context context) {
        if (context == null) return false;
        try {
            return gatePreferences(context).getInt(KEY_ACCEPTED_VERSION, 0) == POLICY_VERSION;
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    /** 消费同意后 recreate() 的一次性标记，避免把门禁期状态当作正常首页恢复状态。 */
    static boolean consumeJustAcceptedRecreate(Activity activity) {
        if (activity == null || sPendingPostAcceptComponent == null) return false;
        long elapsed = SystemClock.elapsedRealtime() - sPendingPostAcceptAtMs;
        if (elapsed < 0L || elapsed > POST_ACCEPT_WINDOW_MS) {
            sPendingPostAcceptComponent = null;
            sPendingPostAcceptAtMs = 0L;
            return false;
        }
        ComponentName current = activity.getComponentName();
        if (current != null && sPendingPostAcceptComponent.equals(current)) {
            sPendingPostAcceptComponent = null;
            sPendingPostAcceptAtMs = 0L;
            return true;
        }
        return false;
    }

    /** 在主首页 Activity 挂载全屏原生隐私政策与许可协议门禁界面。 */
    static void show(final Activity activity, final HomeTheme.Colors colors) {
        if (isActivityGone(activity)) return;
        final HomeTheme.Colors c = resolveColors(activity, colors);
        final AssetText privacyZh = loadAssetText(activity, PRIVACY_ZH_ASSET, false);
        final AssetText licenseZh = loadAssetText(activity, LICENSE_ZH_ASSET, false);
        final AssetText licenseEn = loadAssetText(activity, LICENSE_EN_ASSET, true);
        final boolean textsReady = privacyZh.ok && licenseZh.ok && licenseEn.ok;

        final HostGateState gateState = new HostGateState(activity);
        sActiveGate = new WeakReference<HostGateState>(gateState);

        int screenW = activity.getResources().getDisplayMetrics().widthPixels;
        int screenH = activity.getResources().getDisplayMetrics().heightPixels;
        float fontScale = activity.getResources().getConfiguration().fontScale;
        boolean narrow = screenW < dp(activity, 360);
        boolean compactHeight = screenH < dp(activity, 520);
        boolean stackButtons = narrow || fontScale > 1.25f;

        FrameLayout root = new FrameLayout(activity);
        root.setBackground(HomeTheme.createHomeBackground(activity, c.themeId, c.mode));

        LinearLayout container = new LinearLayout(activity);
        container.setOrientation(LinearLayout.VERTICAL);
        int side = Math.max(dp(activity, narrow ? 12 : 16), (screenW - dp(activity, 560)) / 2);
        int topPad = dp(activity, compactHeight ? 8 : 14);
        int bottomPad = dp(activity, compactHeight ? 10 : 16);
        container.setPadding(side, topPad, side, bottomPad);
        root.addView(container, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));

        LinearLayout header = new LinearLayout(activity);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);

        TextView emblem = makeTextView(activity, 17f, c.accent,
                Typeface.create("sans-serif-medium", Typeface.NORMAL), Gravity.CENTER);
        emblem.setText("齐");
        emblem.setBackground(roundedDrawable(c.accentSoft, dpF(activity, 12f), 0, 0));
        emblem.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        header.addView(emblem, new LinearLayout.LayoutParams(dp(activity, 38), dp(activity, 38)));

        LinearLayout headerText = new LinearLayout(activity);
        headerText.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams headerTextLp = new LinearLayout.LayoutParams(
                0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        headerTextLp.leftMargin = dp(activity, 10);

        TextView title = makeTextView(activity, compactHeight ? 18f : 20f, c.text,
                Typeface.create("sans-serif-medium", Typeface.NORMAL), Gravity.START);
        title.setText("欢迎使用齐取");
        title.setMaxLines(1);
        title.setEllipsize(TextUtils.TruncateAt.END);
        headerText.addView(title, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        if (!compactHeight) {
            TextView subtitle = makeTextView(activity, 13f, c.secondary,
                    Typeface.create("sans-serif", Typeface.NORMAL), Gravity.START);
            subtitle.setText("请先阅读离线隐私政策与许可协议，同意后继续使用。");
            LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            subLp.topMargin = dp(activity, 2);
            headerText.addView(subtitle, subLp);
        }
        header.addView(headerText, headerTextLp);
        container.addView(header, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        LinearLayout card = new LinearLayout(activity);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(roundedDrawable(c.card, dpF(activity, 22f), dp(activity, 1), c.border));
        card.setElevation(dp(activity, 6));
        LinearLayout.LayoutParams cardLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f);
        cardLp.topMargin = dp(activity, compactHeight ? 8 : 12);
        container.addView(card, cardLp);

        int padH = dp(activity, narrow ? 14 : 18);

        LinearLayout tabBar = new LinearLayout(activity);
        tabBar.setOrientation(LinearLayout.HORIZONTAL);
        tabBar.setPadding(dp(activity, 4), dp(activity, 4), dp(activity, 4), dp(activity, 4));
        tabBar.setBackground(roundedDrawable(
                c.surfaceSubtle, dpF(activity, 15f), dp(activity, 1), c.border));
        LinearLayout.LayoutParams tabBarLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        tabBarLp.leftMargin = padH;
        tabBarLp.rightMargin = padH;
        tabBarLp.topMargin = dp(activity, compactHeight ? 10 : 14);
        card.addView(tabBar, tabBarLp);

        final TextView privacyTab = makeTabButton(activity, "隐私政策");
        final TextView licenseTab = makeTabButton(activity, "许可协议");
        tabBar.addView(privacyTab, new LinearLayout.LayoutParams(
                0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        LinearLayout.LayoutParams licenseTabLp = new LinearLayout.LayoutParams(
                0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        licenseTabLp.leftMargin = dp(activity, 4);
        tabBar.addView(licenseTab, licenseTabLp);

        LinearLayout subHeader = new LinearLayout(activity);
        subHeader.setOrientation(LinearLayout.HORIZONTAL);
        subHeader.setGravity(Gravity.CENTER_VERTICAL);
        subHeader.setPadding(padH, dp(activity, 4), dp(activity, 8), dp(activity, 2));

        final TextView docCaption = makeTextView(activity, 13f, c.secondary,
                Typeface.create("sans-serif-medium", Typeface.NORMAL), Gravity.CENTER_VERTICAL);
        docCaption.setMaxLines(1);
        docCaption.setEllipsize(TextUtils.TruncateAt.END);
        subHeader.addView(docCaption, new LinearLayout.LayoutParams(
                0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));

        final TextView languageToggle = makeTextButton(activity, c, "English", c.accent);
        LinearLayout.LayoutParams langLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        langLp.leftMargin = dp(activity, 8);
        subHeader.addView(languageToggle, langLp);
        card.addView(subHeader, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        card.addView(makeDivider(activity, c, padH));

        final ScrollView bodyScroll = new ScrollView(activity);
        bodyScroll.setFillViewport(false);
        bodyScroll.setOverScrollMode(View.OVER_SCROLL_IF_CONTENT_SCROLLS);
        bodyScroll.setVerticalScrollBarEnabled(true);
        bodyScroll.setScrollbarFadingEnabled(false);
        bodyScroll.setDescendantFocusability(ViewGroup.FOCUS_BEFORE_DESCENDANTS);
        bodyScroll.setFocusableInTouchMode(true);

        final TextView bodyText = makeTextView(activity, 14f, c.text,
                Typeface.create("sans-serif", Typeface.NORMAL), Gravity.START);
        bodyText.setTextIsSelectable(true);
        bodyText.setLineSpacing(0f, 1.38f);
        bodyText.setPadding(padH, dp(activity, 12), padH, dp(activity, 16));
        bodyText.setHorizontallyScrolling(false);
        bodyScroll.addView(bodyText, new ScrollView.LayoutParams(
                ScrollView.LayoutParams.MATCH_PARENT,
                ScrollView.LayoutParams.WRAP_CONTENT));
        card.addView(bodyScroll, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));

        if (!textsReady) {
            TextView errorBanner = makeTextView(activity, 12.5f, c.danger,
                    Typeface.create("sans-serif-medium", Typeface.NORMAL), Gravity.START);
            errorBanner.setText(buildMissingAssetsBanner(privacyZh, licenseZh, licenseEn));
            errorBanner.setLineSpacing(0f, 1.3f);
            errorBanner.setBackground(roundedDrawable(
                    c.dangerSoft, dpF(activity, 14f), dp(activity, 1), withAlpha(c.danger, 0x66)));
            errorBanner.setPadding(dp(activity, 12), dp(activity, 10), dp(activity, 12), dp(activity, 10));
            LinearLayout.LayoutParams bannerLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            bannerLp.topMargin = dp(activity, 10);
            container.addView(errorBanner, bannerLp);
        }

        final TextView disagreeButton = makeNeutralButton(activity, c, "不同意并退出", c.card);
        disagreeButton.setContentDescription("不同意隐私政策并退出应用");

        final TextView agreeButton = makePrimaryButton(activity, c, "同意并继续");
        if (textsReady) {
            agreeButton.setContentDescription("同意隐私政策并继续使用齐取");
        } else {
            agreeButton.setEnabled(false);
            agreeButton.setClickable(false);
            agreeButton.setAlpha(0.45f);
            agreeButton.setContentDescription("离线协议文本缺失，暂无法同意");
        }

        LinearLayout footer = new LinearLayout(activity);
        footer.setOrientation(stackButtons ? LinearLayout.VERTICAL : LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams footerLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        footerLp.topMargin = dp(activity, compactHeight ? 8 : 12);
        if (stackButtons) {
            footer.addView(agreeButton, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
            LinearLayout.LayoutParams disagreeLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            disagreeLp.topMargin = dp(activity, 8);
            footer.addView(disagreeButton, disagreeLp);
        } else {
            footer.addView(disagreeButton, new LinearLayout.LayoutParams(
                    0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
            LinearLayout.LayoutParams agreeLp = new LinearLayout.LayoutParams(
                    0, LinearLayout.LayoutParams.WRAP_CONTENT, 1.25f);
            agreeLp.leftMargin = dp(activity, 10);
            footer.addView(agreeButton, agreeLp);
        }
        container.addView(footer, footerLp);

        final int[] activeTab = new int[]{TAB_PRIVACY};
        final boolean[] licenseEnglish = new boolean[]{false};
        final boolean[] handled = new boolean[]{false};

        final Runnable renderTab = new Runnable() {
            @Override
            public void run() {
                if (gateState.destroyed) return;
                boolean isPrivacy = activeTab[0] == TAB_PRIVACY;
                styleTabButton(activity, c, privacyTab, isPrivacy);
                styleTabButton(activity, c, licenseTab, !isPrivacy);
                privacyTab.setContentDescription(isPrivacy ? "隐私政策，已选中" : "隐私政策，点击切换");
                licenseTab.setContentDescription(!isPrivacy ? "许可协议，已选中" : "许可协议，点击切换");

                AssetText current;
                if (isPrivacy) {
                    docCaption.setText("隐私政策（中文）");
                    languageToggle.setVisibility(View.INVISIBLE);
                    languageToggle.setClickable(false);
                    languageToggle.setFocusable(false);
                    languageToggle.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
                    current = privacyZh;
                } else {
                    boolean en = licenseEnglish[0];
                    docCaption.setText(en ? "License Agreement (English)" : "许可协议（中文）");
                    languageToggle.setVisibility(View.VISIBLE);
                    languageToggle.setClickable(true);
                    languageToggle.setFocusable(true);
                    languageToggle.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
                    languageToggle.setText(en ? "中文" : "English");
                    languageToggle.setContentDescription(en
                            ? "Switch license language to Chinese"
                            : "切换许可协议语言为英文");
                    current = en ? licenseEn : licenseZh;
                }

                bodyText.clearFocus();
                bodyText.setTextColor(current.ok ? c.text : c.danger);
                bodyText.setText(current.text);
                bodyScroll.scrollTo(0, 0);
                bodyScroll.post(new Runnable() {
                    @Override
                    public void run() {
                        if (!gateState.destroyed) {
                            bodyScroll.scrollTo(0, 0);
                        }
                    }
                });
            }
        };

        privacyTab.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (gateState.destroyed || activeTab[0] == TAB_PRIVACY) return;
                activeTab[0] = TAB_PRIVACY;
                renderTab.run();
            }
        });
        licenseTab.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (gateState.destroyed || activeTab[0] == TAB_LICENSE) return;
                activeTab[0] = TAB_LICENSE;
                renderTab.run();
            }
        });
        languageToggle.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (gateState.destroyed || activeTab[0] != TAB_LICENSE) return;
                licenseEnglish[0] = !licenseEnglish[0];
                renderTab.run();
            }
        });

        agreeButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (!textsReady || handled[0] || gateState.destroyed || isActivityGone(activity)) {
                    return;
                }
                handled[0] = true;
                agreeButton.setEnabled(false);
                agreeButton.setClickable(false);
                disagreeButton.setEnabled(false);
                disagreeButton.setClickable(false);
                if (!saveAccepted(activity)) {
                    handled[0] = false;
                    agreeButton.setEnabled(true);
                    agreeButton.setClickable(true);
                    disagreeButton.setEnabled(true);
                    disagreeButton.setClickable(true);
                    showErrorToast(activity, "保存同意状态失败，请检查存储空间后重试。");
                    return;
                }
                sPendingPostAcceptComponent = activity.getComponentName();
                sPendingPostAcceptAtMs = SystemClock.elapsedRealtime();
                try {
                    activity.recreate();
                } catch (RuntimeException ignored) {
                    sPendingPostAcceptComponent = null;
                    sPendingPostAcceptAtMs = 0L;
                    handled[0] = false;
                    agreeButton.setEnabled(true);
                    agreeButton.setClickable(true);
                    disagreeButton.setEnabled(true);
                    disagreeButton.setClickable(true);
                    showErrorToast(activity, "进入主页失败，请重新打开应用。");
                }
            }
        });

        disagreeButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (handled[0] || gateState.destroyed || isActivityGone(activity)) {
                    return;
                }
                handled[0] = true;
                agreeButton.setEnabled(false);
                agreeButton.setClickable(false);
                disagreeButton.setEnabled(false);
                disagreeButton.setClickable(false);
                exitWithoutConsent(activity);
            }
        });

        renderTab.run();
        activity.setContentView(root);
        configureGateWindow(activity, c);
        installSafeAreaInsets(root);
    }

    /** 关于齐取入口：展示离线中文隐私政策全文，并提供撤回同意及二次确认后退出能力。 */
    static void showPrivacyPolicyDialog(
            final Activity activity, final HomeTheme.Colors colors, final Runnable onBeforeExit) {
        if (activity == null) return;
        if (Looper.myLooper() != Looper.getMainLooper()) {
            activity.runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    showPrivacyPolicyDialog(activity, colors, onBeforeExit);
                }
            });
            return;
        }
        if (isActivityGone(activity)) return;
        final HomeTheme.Colors c = resolveColors(activity, colors);
        dismissDialogs();

        final ActivityDestroyWatcher[] watcherHolder = new ActivityDestroyWatcher[1];
        final Dialog dialog = new Dialog(activity, android.R.style.Theme_Translucent_NoTitleBar);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        dialog.setCancelable(true);
        dialog.setCanceledOnTouchOutside(false);

        FrameLayout scrim = new FrameLayout(activity);
        scrim.setBackgroundColor(Color.TRANSPARENT);
        scrim.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                dialog.dismiss();
            }
        });

        int screenW = activity.getResources().getDisplayMetrics().widthPixels;
        int screenH = activity.getResources().getDisplayMetrics().heightPixels;
        float fontScale = activity.getResources().getConfiguration().fontScale;
        boolean narrow = screenW < dp(activity, 360);
        boolean stackButtons = narrow || fontScale > 1.25f;
        int padH = dp(activity, narrow ? 16 : 22);
        int side = Math.max(dp(activity, 16), (screenW - dp(activity, 560)) / 2);
        int vertical = dp(activity, screenH < dp(activity, 520) ? 12 : 24);

        LinearLayout card = new LinearLayout(activity);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setClickable(true);
        card.setBackground(roundedDrawable(c.card, dpF(activity, 24f), dp(activity, 1), c.border));
        card.setElevation(dp(activity, 14));

        LinearLayout header = new LinearLayout(activity);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(padH, dp(activity, 16), padH, dp(activity, 12));

        TextView title = makeTextView(activity, 18f, c.text,
                Typeface.create("sans-serif-medium", Typeface.NORMAL), Gravity.CENTER_VERTICAL);
        title.setText("隐私政策");
        title.setMaxLines(1);
        title.setEllipsize(TextUtils.TruncateAt.END);
        header.addView(title, new LinearLayout.LayoutParams(
                0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        card.addView(header, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        card.addView(makeDivider(activity, c, padH));

        ScrollView bodyScroll = new ScrollView(activity);
        bodyScroll.setFillViewport(false);
        bodyScroll.setOverScrollMode(View.OVER_SCROLL_IF_CONTENT_SCROLLS);
        bodyScroll.setVerticalScrollBarEnabled(true);
        bodyScroll.setScrollbarFadingEnabled(false);
        bodyScroll.setDescendantFocusability(ViewGroup.FOCUS_BEFORE_DESCENDANTS);
        bodyScroll.setFocusableInTouchMode(true);

        AssetText privacyText = loadAssetText(activity, PRIVACY_ZH_ASSET, false);
        TextView bodyText = makeTextView(activity, 14f, privacyText.ok ? c.text : c.danger,
                Typeface.create("sans-serif", Typeface.NORMAL), Gravity.START);
        bodyText.setText(privacyText.text);
        bodyText.setTextIsSelectable(true);
        bodyText.setLineSpacing(0f, 1.35f);
        bodyText.setPadding(padH, dp(activity, 14), padH, dp(activity, 16));
        bodyText.setHorizontallyScrolling(false);
        bodyScroll.addView(bodyText, new ScrollView.LayoutParams(
                ScrollView.LayoutParams.MATCH_PARENT,
                ScrollView.LayoutParams.WRAP_CONTENT));
        card.addView(bodyScroll, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));

        card.addView(makeDivider(activity, c, padH));

        LinearLayout footer = new LinearLayout(activity);
        footer.setOrientation(stackButtons ? LinearLayout.VERTICAL : LinearLayout.HORIZONTAL);
        footer.setPadding(padH, dp(activity, 12), padH, dp(activity, 16));

        TextView revokeButton = makeDangerButton(activity, c, "撤回同意");
        revokeButton.setContentDescription("撤回隐私政策同意");
        revokeButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                showRevokeConfirmDialog(activity, c, dialog, onBeforeExit);
            }
        });

        TextView closeButton = makePrimaryButton(activity, c, "关闭");
        closeButton.setContentDescription("关闭隐私政策弹窗");
        closeButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                dialog.dismiss();
            }
        });

        if (stackButtons) {
            footer.addView(revokeButton, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
            LinearLayout.LayoutParams closeLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            closeLp.topMargin = dp(activity, 10);
            footer.addView(closeButton, closeLp);
        } else {
            footer.addView(revokeButton, new LinearLayout.LayoutParams(
                    0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
            LinearLayout.LayoutParams closeLp = new LinearLayout.LayoutParams(
                    0, LinearLayout.LayoutParams.WRAP_CONTENT, 1.25f);
            closeLp.leftMargin = dp(activity, 10);
            footer.addView(closeButton, closeLp);
        }
        card.addView(footer, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        FrameLayout.LayoutParams cardLp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
                Gravity.CENTER);
        cardLp.leftMargin = side;
        cardLp.rightMargin = side;
        cardLp.topMargin = vertical;
        cardLp.bottomMargin = vertical;
        scrim.addView(card, cardLp);

        dialog.setContentView(scrim);
        installSafeAreaInsets(scrim);
        dialog.setOnDismissListener(new DialogInterface.OnDismissListener() {
            @Override
            public void onDismiss(DialogInterface unused) {
                unregisterWatcher(watcherHolder);
                dismissWeak(sRevokeConfirmDialog);
                clearDialogRef(sRevokeConfirmDialog, sRevokeConfirmHost, null);
                clearDialogRef(sPrivacyDialog, sPrivacyDialogHost, dialog);
            }
        });

        sPrivacyDialog = new WeakReference<Dialog>(dialog);
        sPrivacyDialogHost = new WeakReference<Activity>(activity);
        configureDialogWindow(dialog, c);
        if (!safelyShow(dialog)) {
            clearDialogRef(sPrivacyDialog, sPrivacyDialogHost, dialog);
            return;
        }
        watcherHolder[0] = watchActivityDestroy(activity, new Runnable() {
            @Override
            public void run() {
                dismissQuietly(dialog);
            }
        });
    }

    private static void showRevokeConfirmDialog(
            final Activity activity, final HomeTheme.Colors c,
            final Dialog privacyDialog, final Runnable onBeforeExit) {
        if (isActivityGone(activity) || c == null) return;
        dismissWeak(sRevokeConfirmDialog);

        final ActivityDestroyWatcher[] watcherHolder = new ActivityDestroyWatcher[1];
        final Dialog confirmDialog = new Dialog(activity, android.R.style.Theme_Translucent_NoTitleBar);
        confirmDialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        confirmDialog.setCancelable(true);
        confirmDialog.setCanceledOnTouchOutside(false);

        FrameLayout scrim = new FrameLayout(activity);
        scrim.setBackgroundColor(Color.TRANSPARENT);
        scrim.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                confirmDialog.dismiss();
            }
        });

        int screenW = activity.getResources().getDisplayMetrics().widthPixels;
        float fontScale = activity.getResources().getConfiguration().fontScale;
        boolean narrow = screenW < dp(activity, 360);
        boolean stackButtons = narrow || fontScale > 1.25f;
        int side = Math.max(dp(activity, 20), (screenW - dp(activity, 400)) / 2);

        ScrollView card = new ScrollView(activity);
        card.setFillViewport(false);
        card.setClickable(true);
        card.setOverScrollMode(View.OVER_SCROLL_NEVER);
        card.setBackground(roundedDrawable(c.card, dpF(activity, 24f), dp(activity, 1), c.border));
        card.setElevation(dp(activity, 16));

        LinearLayout content = new LinearLayout(activity);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(dp(activity, 22), dp(activity, 22), dp(activity, 22), dp(activity, 20));
        card.addView(content, new ScrollView.LayoutParams(
                ScrollView.LayoutParams.MATCH_PARENT, ScrollView.LayoutParams.WRAP_CONTENT));

        TextView title = makeTextView(activity, 18f, c.text,
                Typeface.create("sans-serif-medium", Typeface.NORMAL), Gravity.START);
        title.setText("撤回隐私政策同意");
        content.addView(title, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        TextView message = makeTextView(activity, 14f, c.secondary,
                Typeface.create("sans-serif", Typeface.NORMAL), Gravity.START);
        message.setText("撤回同意后将立即退出齐取。下次启动时，需要重新阅读并同意隐私政策后方可继续使用。");
        message.setLineSpacing(0f, 1.4f);
        LinearLayout.LayoutParams msgLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        msgLp.topMargin = dp(activity, 10);
        content.addView(message, msgLp);

        final boolean[] handled = new boolean[]{false};

        final TextView cancelButton = makeNeutralButton(activity, c, "取消", c.surfaceSubtle);
        cancelButton.setContentDescription("取消撤回");
        cancelButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                confirmDialog.dismiss();
            }
        });

        final TextView confirmButton = makeDangerButton(activity, c, "确认撤回并退出");
        confirmButton.setContentDescription("确认撤回隐私政策同意并退出齐取");
        confirmButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (handled[0] || isActivityGone(activity)) return;
                handled[0] = true;
                cancelButton.setEnabled(false);
                confirmButton.setEnabled(false);
                boolean revoked = revokeConsent(activity);
                if (!revoked && isAccepted(activity)) {
                    handled[0] = false;
                    cancelButton.setEnabled(true);
                    confirmButton.setEnabled(true);
                    showErrorToast(activity, "未能清除隐私同意状态，请重试。");
                    return;
                }
                dismissQuietly(confirmDialog);
                dismissQuietly(privacyDialog);
                if (onBeforeExit != null) {
                    onBeforeExit.run();
                }
                exitApp(activity);
            }
        });

        LinearLayout actions = new LinearLayout(activity);
        actions.setOrientation(stackButtons ? LinearLayout.VERTICAL : LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams actionsLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        actionsLp.topMargin = dp(activity, 20);
        if (stackButtons) {
            actions.addView(confirmButton, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
            LinearLayout.LayoutParams cancelLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            cancelLp.topMargin = dp(activity, 10);
            actions.addView(cancelButton, cancelLp);
        } else {
            actions.addView(cancelButton, new LinearLayout.LayoutParams(
                    0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
            LinearLayout.LayoutParams confirmLp = new LinearLayout.LayoutParams(
                    0, LinearLayout.LayoutParams.WRAP_CONTENT, 1.35f);
            confirmLp.leftMargin = dp(activity, 10);
            actions.addView(confirmButton, confirmLp);
        }
        content.addView(actions, actionsLp);

        FrameLayout.LayoutParams cardLp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER);
        cardLp.leftMargin = side;
        cardLp.rightMargin = side;
        cardLp.topMargin = dp(activity, 24);
        cardLp.bottomMargin = dp(activity, 24);
        scrim.addView(card, cardLp);

        confirmDialog.setContentView(scrim);
        installSafeAreaInsets(scrim);
        confirmDialog.setOnDismissListener(new DialogInterface.OnDismissListener() {
            @Override
            public void onDismiss(DialogInterface unused) {
                unregisterWatcher(watcherHolder);
                clearDialogRef(sRevokeConfirmDialog, sRevokeConfirmHost, confirmDialog);
            }
        });

        sRevokeConfirmDialog = new WeakReference<Dialog>(confirmDialog);
        sRevokeConfirmHost = new WeakReference<Activity>(activity);
        configureDialogWindow(confirmDialog, c);
        if (!safelyShow(confirmDialog)) {
            clearDialogRef(sRevokeConfirmDialog, sRevokeConfirmHost, confirmDialog);
            return;
        }
        watcherHolder[0] = watchActivityDestroy(activity, new Runnable() {
            @Override
            public void run() {
                dismissQuietly(confirmDialog);
            }
        });
    }

    /** 宿主 Activity 销毁时清理当前门禁与弹窗引用；绝不写入同意状态，不清理 recreate 标记。 */
    static void onHostDestroy(Activity activity) {
        if (sActiveGate != null) {
            HostGateState state = sActiveGate.get();
            if (state == null) {
                sActiveGate.clear();
            } else {
                Activity host = state.hostRef.get();
                if (host == null || host == activity) {
                    state.destroyed = true;
                    sActiveGate.clear();
                }
            }
        }
        dismissDialogForHost(sRevokeConfirmDialog, sRevokeConfirmHost, activity);
        dismissDialogForHost(sPrivacyDialog, sPrivacyDialogHost, activity);
    }

    /** 未同意退出（点击不同意或返回键）：不写入同意状态并退出应用。 */
    static void exitWithoutConsent(Activity activity) {
        sPendingPostAcceptComponent = null;
        sPendingPostAcceptAtMs = 0L;
        dismissDialogs();
        exitApp(activity);
    }

    static void dismissDialogs() {
        dismissWeak(sRevokeConfirmDialog);
        clearDialogRef(sRevokeConfirmDialog, sRevokeConfirmHost, null);
        dismissWeak(sPrivacyDialog);
        clearDialogRef(sPrivacyDialog, sPrivacyDialogHost, null);
    }

    static boolean isDialogShowing() {
        return isDialogShowing(sPrivacyDialog) || isDialogShowing(sRevokeConfirmDialog);
    }

    private static boolean saveAccepted(Context context) {
        if (context == null) return false;
        try {
            return gatePreferences(context)
                    .edit()
                    .putInt(KEY_ACCEPTED_VERSION, POLICY_VERSION)
                    .commit();
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    private static boolean revokeConsent(Context context) {
        sPendingPostAcceptComponent = null;
        sPendingPostAcceptAtMs = 0L;
        if (context == null) return false;
        try {
            return gatePreferences(context)
                    .edit()
                    .remove(KEY_ACCEPTED_VERSION)
                    .commit();
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    private static SharedPreferences gatePreferences(Context context) {
        Context app = context.getApplicationContext();
        Context target = app != null ? app : context;
        return target.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    private static void exitApp(Activity activity) {
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) return;
        try {
            if (activity.isTaskRoot()) {
                activity.finishAndRemoveTask();
            } else {
                activity.finishAffinity();
            }
        } catch (RuntimeException ignored) {
            try {
                activity.finish();
            } catch (RuntimeException ignoredAgain) {
                // 忽略重复结束异常。
            }
        }
    }

    private static AssetText loadAssetText(Context context, String assetName, boolean english) {
        String displayName = "assets/" + assetName;
        if (context == null) {
            return new AssetText(false, assetErrorText(english, displayName, false), displayName);
        }
        try (InputStream in = context.getAssets().open(assetName)) {
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            byte[] chunk = new byte[4096];
            int read;
            while ((read = in.read(chunk)) != -1) {
                buffer.write(chunk, 0, read);
            }
            String text = new String(buffer.toByteArray(), StandardCharsets.UTF_8);
            if (text.length() > 0 && text.charAt(0) == 0xFEFF) {
                text = text.substring(1);
            }
            text = text.replace("\r\n", "\n").replace('\r', '\n');
            if (text.trim().length() == 0) {
                return new AssetText(false, assetErrorText(english, displayName, true), displayName);
            }
            return new AssetText(true, text, displayName);
        } catch (IOException | RuntimeException ignored) {
            return new AssetText(false, assetErrorText(english, displayName, false), displayName);
        }
    }

    private static String assetErrorText(boolean english, String displayName, boolean empty) {
        if (english) {
            return (empty ? "The document file (" : "Unable to read the document file (")
                    + displayName + (empty ? ") is empty. " : "). ")
                    + "Please verify that the app assets are complete and reopen the app.";
        }
        return (empty ? "离线协议文件（" : "无法读取离线协议文件（") + displayName
                + (empty ? "）为空。" : "）。")
                + "请确认应用安装包资源完整后重新打开。";
    }

    private static String buildMissingAssetsBanner(
            AssetText privacyZh, AssetText licenseZh, AssetText licenseEn) {
        StringBuilder missing = new StringBuilder();
        appendMissing(missing, privacyZh);
        appendMissing(missing, licenseZh);
        appendMissing(missing, licenseEn);
        return "缺少或无法读取离线协议文本（" + missing + "），暂无法同意，请退出后检查应用资源完整性。";
    }

    private static void appendMissing(StringBuilder out, AssetText item) {
        if (item == null || item.ok) return;
        if (out.length() > 0) {
            out.append("、");
        }
        out.append(item.assetPath);
    }

    private static HomeTheme.Colors resolveColors(Activity activity, HomeTheme.Colors colors) {
        if (colors != null) return colors;
        return HomeTheme.colors(
                activity, HomeTheme.loadThemeId(activity), HomeTheme.loadThemeMode(activity));
    }

    private static boolean isActivityGone(Activity activity) {
        return activity == null
                || activity.isFinishing()
                || activity.isDestroyed()
                || activity.isChangingConfigurations();
    }

    private static void showErrorToast(Context context, String message) {
        if (context == null || message == null) return;
        try {
            Toast.makeText(context.getApplicationContext(), message, Toast.LENGTH_LONG).show();
        } catch (RuntimeException ignored) {
            // 忽略提示展示异常。
        }
    }

    private static void configureGateWindow(Activity activity, HomeTheme.Colors c) {
        Window window = activity.getWindow();
        if (window == null) return;
        try {
            window.addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
            window.clearFlags(WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS
                    | WindowManager.LayoutParams.FLAG_TRANSLUCENT_NAVIGATION);
            setSystemBarColorsCompat(window, c);
            boolean lightBars = !c.night;
            if (Build.VERSION.SDK_INT >= 30) {
                Api30Helper.applySystemBarsAppearance(window, lightBars);
            } else {
                applyLegacyLightSystemBars(window.getDecorView(), lightBars);
            }
        } catch (RuntimeException ignored) {
            // 系统栏外观调整失败不阻断隐私门禁展示。
        }
    }

    @SuppressWarnings("deprecation")
    private static void setSystemBarColorsCompat(Window window, HomeTheme.Colors c) {
        if (Build.VERSION.SDK_INT < 35) {
            window.setStatusBarColor(c.statusBar);
            window.setNavigationBarColor(c.navigationBar);
        }
    }

    @SuppressWarnings("deprecation")
    private static void applyLegacyLightSystemBars(View decorView, boolean lightBars) {
        if (decorView == null) return;
        int flags = decorView.getSystemUiVisibility();
        int lightMask = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        if (lightBars) {
            flags |= lightMask;
        } else {
            flags &= ~lightMask;
        }
        decorView.setSystemUiVisibility(flags);
    }

    private static void installSafeAreaInsets(View view) {
        if (view == null) return;
        view.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            @Override
            public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                if (Build.VERSION.SDK_INT >= 30) {
                    Api30Helper.applyInsetsPadding(v, insets);
                } else {
                    applyLegacyInsetsPadding(v, insets);
                }
                return insets;
            }
        });
        view.requestApplyInsets();
    }

    @SuppressWarnings("deprecation")
    private static void applyLegacyInsetsPadding(View view, WindowInsets insets) {
        if (view == null || insets == null) return;
        view.setPadding(
                insets.getSystemWindowInsetLeft(),
                insets.getSystemWindowInsetTop(),
                insets.getSystemWindowInsetRight(),
                insets.getSystemWindowInsetBottom());
    }

    private static TextView makeTabButton(Context context, String label) {
        TextView tab = new TextView(context);
        tab.setText(label);
        tab.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f);
        tab.setGravity(Gravity.CENTER);
        tab.setMinHeight(dp(context, 46));
        tab.setPadding(dp(context, 12), dp(context, 10), dp(context, 12), dp(context, 10));
        tab.setMaxLines(1);
        tab.setEllipsize(TextUtils.TruncateAt.END);
        tab.setClickable(true);
        tab.setFocusable(true);
        return tab;
    }

    private static void styleTabButton(
            Context context, HomeTheme.Colors c, TextView tab, boolean selected) {
        tab.setSelected(selected);
        tab.setTextColor(selected ? c.accentText : c.secondary);
        tab.setTypeface(Typeface.create(
                selected ? "sans-serif-medium" : "sans-serif", Typeface.NORMAL));
        float radius = dpF(context, 11f);
        GradientDrawable mask = roundedDrawable(Color.WHITE, radius, 0, 0);
        GradientDrawable fill = selected ? roundedDrawable(c.accent, radius, 0, 0) : null;
        tab.setBackground(new RippleDrawable(ColorStateList.valueOf(c.ripple), fill, mask));
    }

    private static TextView makePrimaryButton(Context context, HomeTheme.Colors c, String label) {
        TextView button = makeBaseButton(context, 15f, c.primaryButtonText, label);
        float radius = dpF(context, 16f);
        GradientDrawable normal = roundedDrawable(c.primaryButtonBg, radius, 0, 0);
        GradientDrawable pressed = roundedDrawable(c.primaryButtonPressed, radius, 0, 0);
        StateListDrawable states = new StateListDrawable();
        states.addState(new int[]{android.R.attr.state_pressed}, pressed);
        states.addState(StateSet.WILD_CARD, normal);
        GradientDrawable mask = roundedDrawable(Color.WHITE, radius, 0, 0);
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(c.ripple), states, mask));
        return button;
    }

    private static TextView makeNeutralButton(
            Context context, HomeTheme.Colors c, String label, int fillColor) {
        TextView button = makeBaseButton(context, 14.5f, c.text, label);
        float radius = dpF(context, 16f);
        GradientDrawable normal = roundedDrawable(fillColor, radius, dp(context, 1), c.border);
        GradientDrawable pressed = roundedDrawable(
                c.surfaceSubtle, radius, dp(context, 1), c.border);
        StateListDrawable states = new StateListDrawable();
        states.addState(new int[]{android.R.attr.state_pressed}, pressed);
        states.addState(StateSet.WILD_CARD, normal);
        GradientDrawable mask = roundedDrawable(Color.WHITE, radius, 0, 0);
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(c.ripple), states, mask));
        return button;
    }

    private static TextView makeDangerButton(Context context, HomeTheme.Colors c, String label) {
        TextView button = makeBaseButton(context, 14.5f, c.danger, label);
        float radius = dpF(context, 16f);
        int borderColor = withAlpha(c.danger, 0x66);
        GradientDrawable content = roundedDrawable(c.dangerSoft, radius, dp(context, 1), borderColor);
        GradientDrawable mask = roundedDrawable(Color.WHITE, radius, 0, 0);
        int rippleColor = withAlpha(c.danger, c.night ? 0x38 : 0x24);
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(rippleColor), content, mask));
        return button;
    }

    private static TextView makeTextButton(
            Context context, HomeTheme.Colors c, String label, int textColor) {
        TextView button = new TextView(context);
        button.setText(label);
        button.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f);
        button.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        button.setTextColor(textColor);
        button.setGravity(Gravity.CENTER);
        button.setMinWidth(dp(context, 48));
        button.setMinHeight(dp(context, 44));
        button.setPadding(dp(context, 10), dp(context, 6), dp(context, 10), dp(context, 6));
        button.setClickable(true);
        button.setFocusable(true);
        GradientDrawable mask = roundedDrawable(Color.WHITE, dpF(context, 12f), 0, 0);
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(c.ripple), null, mask));
        return button;
    }

    private static TextView makeBaseButton(
            Context context, float sizeSp, int textColor, String label) {
        TextView button = new TextView(context);
        button.setText(label);
        button.setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp);
        button.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        button.setTextColor(textColor);
        button.setGravity(Gravity.CENTER);
        button.setMinHeight(dp(context, 50));
        button.setPadding(dp(context, 14), dp(context, 12), dp(context, 14), dp(context, 12));
        button.setMaxLines(2);
        button.setEllipsize(TextUtils.TruncateAt.END);
        button.setClickable(true);
        button.setFocusable(true);
        return button;
    }

    private static TextView makeTextView(
            Context context, float sizeSp, int color, Typeface typeface, int gravity) {
        TextView view = new TextView(context);
        view.setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp);
        view.setTextColor(color);
        view.setTypeface(typeface);
        view.setGravity(gravity);
        return view;
    }

    private static View makeDivider(Context context, HomeTheme.Colors c, int inset) {
        View divider = new View(context);
        divider.setBackgroundColor(c.track);
        divider.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, Math.max(1, dp(context, 1)));
        lp.leftMargin = inset;
        lp.rightMargin = inset;
        divider.setLayoutParams(lp);
        return divider;
    }

    private static GradientDrawable roundedDrawable(
            int fillColor, float radiusPx, int strokeWidthPx, int strokeColor) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setShape(GradientDrawable.RECTANGLE);
        drawable.setColor(fillColor);
        drawable.setCornerRadius(radiusPx);
        if (strokeWidthPx > 0) {
            drawable.setStroke(strokeWidthPx, strokeColor);
        }
        return drawable;
    }

    private static void configureDialogWindow(Dialog dialog, HomeTheme.Colors c) {
        Window window = dialog.getWindow();
        if (window == null) return;
        window.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
        window.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
        WindowManager.LayoutParams lp = window.getAttributes();
        lp.width = WindowManager.LayoutParams.MATCH_PARENT;
        lp.height = WindowManager.LayoutParams.MATCH_PARENT;
        lp.gravity = Gravity.CENTER;
        lp.dimAmount = c.night ? 0.62f : 0.38f;
        window.setAttributes(lp);
    }

    private static boolean safelyShow(Dialog dialog) {
        if (dialog == null) return false;
        try {
            dialog.show();
            if (!dialog.isShowing()) {
                return false;
            }
        } catch (RuntimeException ignored) {
            return false;
        }
        try {
            Window window = dialog.getWindow();
            if (window != null) {
                window.setLayout(
                        WindowManager.LayoutParams.MATCH_PARENT,
                        WindowManager.LayoutParams.MATCH_PARENT);
            }
        } catch (RuntimeException ignored) {
            // 已展示成功时忽略窗口布局微调异常。
        }
        return true;
    }

    private static boolean isDialogShowing(WeakReference<Dialog> ref) {
        if (ref == null) return false;
        Dialog dialog = ref.get();
        if (dialog == null) return false;
        try {
            return dialog.isShowing();
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    private static void dismissDialogForHost(
            WeakReference<Dialog> dialogRef, WeakReference<Activity> hostRef, Activity activity) {
        if (dialogRef == null) return;
        Activity host = hostRef != null ? hostRef.get() : null;
        if (host == null || host == activity) {
            dismissWeak(dialogRef);
            clearDialogRef(dialogRef, hostRef, null);
        }
    }

    private static void dismissWeak(WeakReference<Dialog> ref) {
        if (ref == null) return;
        dismissQuietly(ref.get());
    }

    private static void dismissQuietly(Dialog dialog) {
        if (dialog == null) return;
        try {
            if (dialog.isShowing()) {
                dialog.dismiss();
            }
        } catch (RuntimeException ignored) {
            // 宿主已销毁时忽略关闭异常。
        }
    }

    private static void clearDialogRef(
            WeakReference<Dialog> dialogRef, WeakReference<Activity> hostRef, Dialog expected) {
        if (dialogRef != null && (expected == null || dialogRef.get() == expected)) {
            dialogRef.clear();
            if (hostRef != null) {
                hostRef.clear();
            }
        }
    }

    private static ActivityDestroyWatcher watchActivityDestroy(
            Activity activity, Runnable onDestroyed) {
        if (activity == null || onDestroyed == null) return null;
        Application app = activity.getApplication();
        if (app == null) return null;
        ActivityDestroyWatcher watcher = new ActivityDestroyWatcher(app, activity, onDestroyed);
        try {
            app.registerActivityLifecycleCallbacks(watcher);
            return watcher;
        } catch (RuntimeException ignored) {
            return null;
        }
    }

    private static void unregisterWatcher(ActivityDestroyWatcher[] holder) {
        if (holder == null || holder.length == 0) return;
        ActivityDestroyWatcher watcher = holder[0];
        holder[0] = null;
        if (watcher != null) {
            watcher.unregister();
        }
    }

    private static float dpF(Context context, float value) {
        if (context == null || context.getResources() == null) return value;
        return value * context.getResources().getDisplayMetrics().density;
    }

    private static int dp(Context context, float value) {
        return Math.round(dpF(context, value));
    }

    private static int withAlpha(int color, int alpha) {
        return (color & 0x00FFFFFF) | ((alpha & 0xFF) << 24);
    }

    private static final class AssetText {
        final boolean ok;
        final String text;
        final String assetPath;

        AssetText(boolean ok, String text, String assetPath) {
            this.ok = ok;
            this.text = text;
            this.assetPath = assetPath;
        }
    }

    private static final class HostGateState {
        final WeakReference<Activity> hostRef;
        boolean destroyed;

        HostGateState(Activity host) {
            this.hostRef = new WeakReference<Activity>(host);
        }
    }

    private static final class Api30Helper {
        static void applySystemBarsAppearance(Window window, boolean lightBars) {
            if (Build.VERSION.SDK_INT < 30 || window == null) return;
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                controller.setSystemBarsAppearance(lightBars ? mask : 0, mask);
            }
        }

        static void applyInsetsPadding(View view, WindowInsets insets) {
            if (Build.VERSION.SDK_INT < 30 || view == null || insets == null) return;
            Insets bars = insets.getInsets(
                    WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
        }
    }

    private static final class ActivityDestroyWatcher implements Application.ActivityLifecycleCallbacks {
        private final Application app;
        private final WeakReference<Activity> targetRef;
        private final Runnable onDestroyed;
        private boolean registered = true;

        ActivityDestroyWatcher(Application app, Activity target, Runnable onDestroyed) {
            this.app = app;
            this.targetRef = new WeakReference<Activity>(target);
            this.onDestroyed = onDestroyed;
        }

        void unregister() {
            if (!registered) return;
            registered = false;
            try {
                app.unregisterActivityLifecycleCallbacks(this);
            } catch (RuntimeException ignored) {
                // 忽略重复注销或系统异常。
            }
        }

        @Override
        public void onActivityCreated(Activity activity, Bundle savedInstanceState) {
        }

        @Override
        public void onActivityStarted(Activity activity) {
        }

        @Override
        public void onActivityResumed(Activity activity) {
        }

        @Override
        public void onActivityPaused(Activity activity) {
        }

        @Override
        public void onActivityStopped(Activity activity) {
        }

        @Override
        public void onActivitySaveInstanceState(Activity activity, Bundle outState) {
        }

        @Override
        public void onActivityDestroyed(Activity activity) {
            Activity target = targetRef.get();
            if (target == null || activity == target) {
                unregister();
                if (activity == target) {
                    onDestroyed.run();
                }
            }
        }
    }
}
