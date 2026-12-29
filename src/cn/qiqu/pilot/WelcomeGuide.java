package cn.qiqu.pilot;

import android.animation.ObjectAnimator;
import android.animation.ValueAnimator;
import android.app.Activity;
import android.app.Application;
import android.app.Dialog;
import android.content.Context;
import android.content.DialogInterface;
import android.content.SharedPreferences;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorFilter;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.graphics.drawable.StateListDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Looper;
import android.text.TextUtils;
import android.util.StateSet;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.view.animation.AccelerateDecelerateInterpolator;
import android.view.animation.DecelerateInterpolator;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.io.ByteArrayOutputStream;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.lang.ref.WeakReference;
import java.nio.charset.StandardCharsets;

/**
 * 齐取唯一新手引导、关于弹窗与自愿支持入口。
 *
 * 首启隐私政策与许可协议确认由 PrivacyGate 独立处理；用户点击同意后进入原流程。
 * 全新安装首次从主应用打开时，隐私政策已同意且私有偏好 qiqu_welcome_guide/guide_seen 未记录时
 * 直接展示四步互动演示（不再二次弹出许可协议），展示成功后记录 guide_seen；老用户不重播。
 * 副进程不触发首次自动弹窗；设置页可随时调用 show 与 about，关于弹窗提供隐私政策阅读与撤回、
 * 许可协议阅读及可选自愿支持入口。
 * 引导为四步互动演示：点选示例平台模拟登录、点示例按钮模拟同步、点待取件示例卡片查看
 * 示例取件码和位置，再点击下一步进入仅展示探索提示的第四页；全部为本地界面状态，不登录真实账号、不发起同步、不读取用户数据。
 * 支持作者按钮只在 APK 内 assets/donation.png 存在且可完整解码时创建，仅访问应用内置资源。
 * 许可协议弹窗仅以 UTF-8 读取 APK 内 assets/LICENSE.zh.txt 与 LICENSE.en.txt，不联网、无需用户确认。
 * 全部界面使用原生控件与 Canvas 线条图标动态构建，不依赖第三方库或 XML 资源。
 */
final class WelcomeGuide {

    /** 作者的 GitHub 用户名。 */
    private static final String AUTHOR = "xmwy0712";

    /** 独立于 HomeTheme 的私有偏好文件，仅保存引导是否已展示/关闭的一个布尔值。 */
    private static final String GUIDE_PREFS = "qiqu_welcome_guide";
    private static final String KEY_GUIDE_SEEN = "guide_seen";

    /** AssetManager 相对 assets 目录的路径，即 assets/donation.png。 */
    private static final String DONATION_ASSET = "donation.png";
    /** AssetManager 相对 assets 目录的路径，即 assets/LICENSE.zh.txt 与 assets/LICENSE.en.txt。 */
    private static final String LICENSE_ZH_ASSET = "LICENSE.zh.txt";
    private static final String LICENSE_EN_ASSET = "LICENSE.en.txt";

    private static final int STEP_COUNT = 4;
    private static final String[] STEP_TITLES = {
            "选择平台登录",
            "一键同步",
            "点待取件卡片"
    };
    /** 前三步各一句极简提示，推进由用户点击高亮示例控件完成；第四步仅展示探索正文。 */
    private static final String[] STEP_HINTS = {
            "点选示例平台，模拟登录。",
            "点高亮按钮，模拟同步。",
            "点示例卡片，查看取件码与位置。"
    };

    private static WeakReference<Dialog> sGuideDialog;
    private static WeakReference<Dialog> sAboutDialog;
    private static WeakReference<Dialog> sDonationDialog;
    private static WeakReference<Dialog> sLicenseDialog;

    private WelcomeGuide() {
    }

    /** 首页首次启动时调用：隐私政策已同意、主进程且私有偏好未记录时直接弹出四步互动引导，不再二次显示许可。 */
    static void maybeShow(Activity a, HomeTheme.Colors c) {
        if (a == null) return;
        if (Looper.myLooper() != Looper.getMainLooper()) {
            a.runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    maybeShow(a, c);
                }
            });
            return;
        }
        if (isActivityGone(a)) return;
        if (!isMainProcess(a)) return;
        if (!PrivacyGate.isAccepted(a)) return;
        if (hasSeenGuide(a)) return;
        if (isAnyDialogShowing()) return;
        showGuideDialog(a, resolveColors(a, c), true);
    }

    /** 设置页随时重看引导，不检查首次启动偏好。 */
    static void show(Activity a, HomeTheme.Colors c) {
        if (a == null) return;
        if (Looper.myLooper() != Looper.getMainLooper()) {
            a.runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    show(a, c);
                }
            });
            return;
        }
        if (isActivityGone(a)) return;
        showGuideDialog(a, resolveColors(a, c), false);
    }

    /** 设置页打开关于弹窗：齐取、应用版本、作者版权、隐私政策、许可协议与可选的自愿支持入口。 */
    static void about(Activity a, HomeTheme.Colors c) {
        if (a == null) return;
        if (Looper.myLooper() != Looper.getMainLooper()) {
            a.runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    about(a, c);
                }
            });
            return;
        }
        if (isActivityGone(a)) return;
        showAboutDialog(a, resolveColors(a, c));
    }

    private static boolean isActivityGone(Activity a) {
        return a == null || a.isFinishing() || a.isDestroyed() || a.isChangingConfigurations();
    }

    private static boolean isMainProcess(Context context) {
        if (context == null) return false;
        String packageName = context.getPackageName();
        if (packageName == null || packageName.isEmpty()) return false;
        String processName = readSelfProcessName();
        return processName != null && packageName.equals(processName);
    }

    private static String readSelfProcessName() {
        if (Build.VERSION.SDK_INT >= 28) {
            try {
                String name = Application.getProcessName();
                if (name != null) {
                    String trimmed = name.trim();
                    if (!trimmed.isEmpty()) return trimmed;
                }
            } catch (RuntimeException ignored) {
                // 无法从系统接口获取时回退读取 /proc/self/cmdline。
            }
        }
        try (FileInputStream in = new FileInputStream("/proc/self/cmdline")) {
            byte[] buf = new byte[256];
            int read = in.read(buf);
            if (read <= 0) return null;
            int end = 0;
            while (end < read && buf[end] != 0) {
                end++;
            }
            String name = new String(buf, 0, end, StandardCharsets.UTF_8).trim();
            return name.isEmpty() ? null : name;
        } catch (IOException | RuntimeException ignored) {
            return null;
        }
    }

    private static HomeTheme.Colors resolveColors(Activity a, HomeTheme.Colors c) {
        if (c != null) return c;
        return HomeTheme.colors(a, HomeTheme.loadThemeId(a), HomeTheme.loadThemeMode(a));
    }

    private static SharedPreferences guidePreferences(Context context) {
        Context app = context.getApplicationContext();
        Context target = app != null ? app : context;
        return target.getSharedPreferences(GUIDE_PREFS, Context.MODE_PRIVATE);
    }

    private static boolean hasSeenGuide(Context context) {
        try {
            return guidePreferences(context).getBoolean(KEY_GUIDE_SEEN, false);
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    private static void markGuideSeen(Context context) {
        try {
            guidePreferences(context).edit().putBoolean(KEY_GUIDE_SEEN, true).apply();
        } catch (RuntimeException ignored) {
            // 偏好不可写时不阻断当前引导界面。
        }
    }

    private static void showGuideDialog(
            final Activity a, final HomeTheme.Colors c, final boolean rememberOnDismiss) {
        if (isActivityGone(a) || c == null) return;
        PrivacyGate.dismissDialogs();
        dismissWeak(sLicenseDialog);
        dismissWeak(sGuideDialog);
        final Dialog dialog = new Dialog(a, android.R.style.Theme_Translucent_NoTitleBar);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        dialog.setCancelable(true);
        dialog.setCanceledOnTouchOutside(false);

        final boolean[] shown = new boolean[1];
        final ActivityDestroyWatcher[] watcherHolder = new ActivityDestroyWatcher[1];
        final GuideFlow flow = new GuideFlow(a, c, dialog);
        dialog.setContentView(flow.buildView());
        dialog.setOnDismissListener(new DialogInterface.OnDismissListener() {
            @Override
            public void onDismiss(DialogInterface unused) {
                unregisterWatcher(watcherHolder);
                flow.release();
                if (rememberOnDismiss && shown[0]) {
                    markGuideSeen(a);
                }
                clearIfSame(sGuideDialog, dialog);
            }
        });
        sGuideDialog = new WeakReference<Dialog>(dialog);
        configureWindow(dialog, c);
        if (!safelyShow(dialog)) {
            flow.release();
            clearIfSame(sGuideDialog, dialog);
            return;
        }
        shown[0] = true;
        if (rememberOnDismiss) {
            markGuideSeen(a);
        }
        watcherHolder[0] = watchActivityDestroy(a, new Runnable() {
            @Override
            public void run() {
                dismissQuietly(dialog);
            }
        });
    }

    /**
     * 四步互动引导：前三步在大留白舞台内高亮示例控件，必须真实点击才能推进；
     * 第四步仅居中展示探索提示正文。仅维护内存中的演示状态，不接入任何账号、网络或真实业务数据。
     */
    private static final class GuideFlow {

        private final Activity a;
        private final HomeTheme.Colors c;
        private final Dialog dialog;
        private final FrameLayout scrim;
        private final ScrollView sheet;
        private final FrameLayout stage;
        private final int stagePad;
        private final StepDotsView dots;
        private final LinearLayout heading;
        private final TextView titleView;
        private final TextView hintView;
        private final TextView note;
        private final TextView backButton;
        private final TextView skipButton;
        private final TextView primaryButton;

        private int step;
        private boolean busy;
        private boolean released;
        private Runnable pending;
        private PulseDrawable activePulse;
        private ObjectAnimator syncAnimator;

        GuideFlow(Activity activity, HomeTheme.Colors colors, Dialog guideDialog) {
            a = activity;
            c = colors;
            dialog = guideDialog;

            int screenW = a.getResources().getDisplayMetrics().widthPixels;
            boolean narrow = screenW < dp(a, 360);
            int padH = dp(a, narrow ? 16 : 24);
            stagePad = dp(a, narrow ? 14 : 20);

            scrim = new FrameLayout(a);
            scrim.setFitsSystemWindows(true);
            scrim.setBackgroundColor(Color.TRANSPARENT);
            scrim.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    dialog.dismiss();
                }
            });

            sheet = new ScrollView(a);
            sheet.setFillViewport(false);
            sheet.setClickable(true);
            sheet.setOverScrollMode(View.OVER_SCROLL_NEVER);
            sheet.setVerticalScrollBarEnabled(false);
            sheet.setBackground(topRoundedDrawable(a, c.card, 28f, c.border));
            sheet.setElevation(dp(a, 16));

            LinearLayout content = new LinearLayout(a);
            content.setOrientation(LinearLayout.VERTICAL);
            content.setPadding(padH, dp(a, 10), padH, dp(a, 24));
            sheet.addView(content, new ScrollView.LayoutParams(
                    ScrollView.LayoutParams.MATCH_PARENT, ScrollView.LayoutParams.WRAP_CONTENT));

            View handle = new View(a);
            handle.setBackground(roundedDrawable(c.border, dpF(a, 2f), 0, 0));
            handle.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
            LinearLayout.LayoutParams handleLp = new LinearLayout.LayoutParams(dp(a, 38), dp(a, 4));
            handleLp.gravity = Gravity.CENTER_HORIZONTAL;
            handleLp.topMargin = dp(a, 2);
            handleLp.bottomMargin = dp(a, 8);
            content.addView(handle, handleLp);

            FrameLayout header = new FrameLayout(a);
            backButton = makeTextButton(a, c, "返回", c.secondary);
            backButton.setContentDescription("返回上一步");
            backButton.setVisibility(View.INVISIBLE);
            header.addView(backButton, new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.WRAP_CONTENT, dp(a, 48),
                    Gravity.START | Gravity.CENTER_VERTICAL));

            dots = new StepDotsView(a, c);
            header.addView(dots, new FrameLayout.LayoutParams(
                    dp(a, 72), dp(a, 22), Gravity.CENTER));

            skipButton = makeTextButton(a, c, "跳过", c.secondary);
            skipButton.setContentDescription("跳过引导");
            header.addView(skipButton, new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.WRAP_CONTENT, dp(a, 48),
                    Gravity.END | Gravity.CENTER_VERTICAL));
            content.addView(header, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, dp(a, 48)));

            heading = new LinearLayout(a);
            heading.setOrientation(LinearLayout.VERTICAL);
            heading.setPadding(dp(a, 2), 0, dp(a, 2), 0);

            TextView badge = makeTextView(a, 11f, c.accentText,
                    Typeface.create("sans-serif-medium", Typeface.NORMAL), Gravity.CENTER);
            badge.setText("演示 · 示例数据");
            badge.setBackground(roundedDrawable(c.accent, dpF(a, 100f), 0, 0));
            badge.setPadding(dp(a, 10), dp(a, 5), dp(a, 10), dp(a, 5));
            LinearLayout.LayoutParams badgeLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            badgeLp.topMargin = dp(a, 10);
            heading.addView(badge, badgeLp);

            titleView = makeTextView(a, 21f, c.text,
                    Typeface.create("sans-serif-medium", Typeface.NORMAL), Gravity.START);
            titleView.setLetterSpacing(0.01f);
            titleView.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
            LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            titleLp.topMargin = dp(a, 12);
            heading.addView(titleView, titleLp);

            hintView = makeTextView(a, 14f, c.secondary,
                    Typeface.create("sans-serif", Typeface.NORMAL), Gravity.START);
            hintView.setLineSpacing(0f, 1.35f);
            LinearLayout.LayoutParams hintLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            hintLp.topMargin = dp(a, 6);
            heading.addView(hintView, hintLp);
            content.addView(heading, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

            stage = new FrameLayout(a);
            stage.setBackground(roundedDrawable(
                    c.surfaceSubtle, dpF(a, 22f), dp(a, 1), c.border));
            stage.setMinimumHeight(dp(a, 220));
            stage.setPadding(stagePad, dp(a, 18), stagePad, dp(a, 18));
            LinearLayout.LayoutParams stageLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            stageLp.topMargin = dp(a, 18);
            content.addView(stage, stageLp);

            primaryButton = makePrimaryButton(a, c);
            primaryButton.setText("完成");
            primaryButton.setContentDescription("完成引导");
            primaryButton.setVisibility(View.GONE);
            LinearLayout.LayoutParams primaryLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            primaryLp.topMargin = dp(a, 18);
            content.addView(primaryButton, primaryLp);

            note = makeTextView(a, 12f, c.secondary,
                    Typeface.create("sans-serif", Typeface.NORMAL), Gravity.CENTER);
            note.setText("仅演示，不连接真实账号。");
            LinearLayout.LayoutParams noteLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            noteLp.topMargin = dp(a, 12);
            content.addView(note, noteLp);

            backButton.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    if (step > 0) render(step - 1);
                }
            });
            skipButton.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    dialog.dismiss();
                }
            });
            primaryButton.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    if (step == STEP_COUNT - 1) {
                        dialog.dismiss();
                    } else if (step == STEP_COUNT - 2) {
                        render(STEP_COUNT - 1);
                    }
                }
            });
            dialog.setOnKeyListener(new DialogInterface.OnKeyListener() {
                @Override
                public boolean onKey(DialogInterface d, int keyCode, KeyEvent event) {
                    if (keyCode == KeyEvent.KEYCODE_BACK && step > 0) {
                        if (event != null && event.getAction() == KeyEvent.ACTION_UP) {
                            render(step - 1);
                        }
                        return true;
                    }
                    return false;
                }
            });

            FrameLayout.LayoutParams sheetLp = new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.WRAP_CONTENT,
                    Gravity.BOTTOM);
            int sheetMaxW = dp(a, 560);
            int side = Math.max(0, (screenW - sheetMaxW) / 2);
            sheetLp.leftMargin = side;
            sheetLp.rightMargin = side;
            sheetLp.topMargin = dp(a, 32);
            scrim.addView(sheet, sheetLp);

            render(0);
        }

        FrameLayout buildView() {
            return scrim;
        }

        private void render(int target) {
            if (released) return;
            cancelPending();
            cancelSyncAnimation();
            stopActivePulse();
            busy = false;
            step = Math.max(0, Math.min(STEP_COUNT - 1, target));
            dots.setCurrent(step);
            boolean explorationStep = step == STEP_COUNT - 1;
            heading.setVisibility(explorationStep ? View.GONE : View.VISIBLE);
            note.setVisibility(explorationStep ? View.GONE : View.VISIBLE);
            if (explorationStep) {
                stage.setBackground(null);
                stage.setPadding(stagePad, 0, stagePad, 0);
            } else {
                stage.setBackground(roundedDrawable(
                        c.surfaceSubtle, dpF(a, 22f), dp(a, 1), c.border));
                stage.setPadding(stagePad, dp(a, 18), stagePad, dp(a, 18));
                titleView.setText(STEP_TITLES[step]);
                hintView.setText(STEP_HINTS[step]);
            }
            backButton.setVisibility(step > 0 ? View.VISIBLE : View.INVISIBLE);
            hidePrimary();
            stage.removeAllViews();

            View panel;
            if (step == 0) {
                panel = buildLoginPanel();
            } else if (step == 1) {
                panel = buildSyncPanel();
            } else if (step == 2) {
                panel = buildPickupPanel();
            } else {
                panel = buildExplorePanel();
            }
            stage.addView(panel, new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT,
                    FrameLayout.LayoutParams.WRAP_CONTENT,
                    Gravity.CENTER));
            panel.setAlpha(0f);
            panel.setTranslationY(dp(a, 8));
            panel.animate().alpha(1f).translationY(0f)
                    .setDuration(190)
                    .setInterpolator(new DecelerateInterpolator())
                    .start();
            sheet.scrollTo(0, 0);
            if (explorationStep) {
                primaryButton.setText("完成");
                primaryButton.setContentDescription("完成引导");
                showPrimaryAnimated();
            }
        }

        private View buildLoginPanel() {
            LinearLayout panel = new LinearLayout(a);
            panel.setOrientation(LinearLayout.VERTICAL);

            final String[] names = {"示例平台甲", "示例平台乙"};
            final String[] marks = {"甲", "乙"};
            final LinearLayout[] rows = new LinearLayout[2];
            final TextView[] marksView = new TextView[2];
            final TextView[] statuses = new TextView[2];
            final PulseDrawable[] backgrounds = new PulseDrawable[2];

            for (int i = 0; i < 2; i++) {
                final int which = i;
                final LinearLayout row = new LinearLayout(a);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setMinimumHeight(dp(a, 56));
                row.setPadding(dp(a, 14), dp(a, 10), dp(a, 14), dp(a, 10));
                row.setClickable(true);
                row.setFocusable(true);
                final PulseDrawable background = new PulseDrawable(a,
                        c.card, c.accentSoft, c.border, c.accent, c.accent, 16f);
                backgrounds[i] = background;
                row.setBackground(background);
                row.setContentDescription(names[i] + "，点击模拟登录");

                LinearLayout.LayoutParams rowLp = new LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                if (i > 0) rowLp.topMargin = dp(a, 10);
                panel.addView(row, rowLp);
                rows[i] = row;

                TextView mark = makeTextView(a, 14f, c.text,
                        Typeface.create("sans-serif-medium", Typeface.NORMAL), Gravity.CENTER);
                mark.setText(marks[i]);
                mark.setBackground(roundedDrawable(c.accentSoft, dpF(a, 14f), 0, 0));
                mark.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
                marksView[i] = mark;
                row.addView(mark, new LinearLayout.LayoutParams(dp(a, 34), dp(a, 34)));

                TextView label = makeTextView(a, 14f, c.text,
                        Typeface.create("sans-serif-medium", Typeface.NORMAL), Gravity.CENTER_VERTICAL);
                label.setText(names[i]);
                label.setMaxLines(1);
                label.setEllipsize(TextUtils.TruncateAt.END);
                LinearLayout.LayoutParams labelLp = new LinearLayout.LayoutParams(0,
                        LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
                labelLp.leftMargin = dp(a, 10);
                row.addView(label, labelLp);

                TextView status = makeTextView(a, 12f, c.secondary,
                        Typeface.create("sans-serif", Typeface.NORMAL),
                        Gravity.END | Gravity.CENTER_VERTICAL);
                status.setText("演示登录");
                status.setMaxLines(1);
                statuses[i] = status;
                LinearLayout.LayoutParams statusLp = new LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                statusLp.leftMargin = dp(a, 8);
                row.addView(status, statusLp);

                row.setOnClickListener(new View.OnClickListener() {
                    @Override
                    public void onClick(View v) {
                        if (busy || released || step != 0) return;
                        busy = true;
                        stopActivePulse();
                        for (int j = 0; j < 2; j++) {
                            rows[j].setClickable(false);
                            rows[j].setFocusable(false);
                            if (j == which) {
                                backgrounds[j].setSelectedState(true);
                                statuses[j].setText("已模拟登录");
                                statuses[j].setTextColor(c.text);
                                statuses[j].setTypeface(Typeface.create(
                                        "sans-serif-medium", Typeface.NORMAL));
                                marksView[j].setTextColor(c.accentText);
                                marksView[j].setBackground(roundedDrawable(
                                        c.accent, dpF(a, 14f), 0, 0));
                                rows[j].setContentDescription(names[j] + "，已模拟登录");
                            } else {
                                rows[j].setAlpha(0.55f);
                                statuses[j].setText("未选择");
                            }
                        }
                        scheduleNext(560);
                    }
                });
            }
            setActivePulse(backgrounds[0]);
            return panel;
        }

        private View buildSyncPanel() {
            LinearLayout panel = new LinearLayout(a);
            panel.setOrientation(LinearLayout.VERTICAL);

            LinearLayout captionRow = new LinearLayout(a);
            captionRow.setOrientation(LinearLayout.HORIZONTAL);
            captionRow.setGravity(Gravity.CENTER_VERTICAL);
            TextView caption = makeTextView(a, 12f, c.secondary,
                    Typeface.create("sans-serif-medium", Typeface.NORMAL), Gravity.CENTER_VERTICAL);
            caption.setText("示例首页");
            captionRow.addView(caption, new LinearLayout.LayoutParams(0,
                    LinearLayout.LayoutParams.WRAP_CONTENT, 1f));

            final TextView count = makeTextView(a, 12f, c.secondary,
                    Typeface.create("sans-serif", Typeface.NORMAL),
                    Gravity.END | Gravity.CENTER_VERTICAL);
            count.setText("演示 · 2 项待同步");
            count.setMaxLines(1);
            count.setEllipsize(TextUtils.TruncateAt.END);
            LinearLayout.LayoutParams countLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            countLp.leftMargin = dp(a, 8);
            captionRow.addView(count, countLp);
            panel.addView(captionRow, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

            LinearLayout box = new LinearLayout(a);
            box.setOrientation(LinearLayout.VERTICAL);
            box.setBackground(roundedDrawable(c.card, dpF(a, 16f), dp(a, 1), c.border));
            box.setPadding(dp(a, 12), dp(a, 4), dp(a, 12), dp(a, 4));
            LinearLayout.LayoutParams boxLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            boxLp.topMargin = dp(a, 10);
            panel.addView(box, boxLp);

            final TextView[] statuses = new TextView[2];
            final String[] names = {"示例平台甲", "示例平台乙"};
            for (int i = 0; i < 2; i++) {
                LinearLayout row = new LinearLayout(a);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setMinimumHeight(dp(a, 38));
                row.setPadding(0, dp(a, 8), 0, dp(a, 8));

                TextView label = makeTextView(a, 13f, c.text,
                        Typeface.create("sans-serif", Typeface.NORMAL), Gravity.CENTER_VERTICAL);
                label.setText(names[i]);
                label.setMaxLines(1);
                label.setEllipsize(TextUtils.TruncateAt.END);
                row.addView(label, new LinearLayout.LayoutParams(0,
                        LinearLayout.LayoutParams.WRAP_CONTENT, 1f));

                TextView status = makeTextView(a, 12f, c.secondary,
                        Typeface.create("sans-serif", Typeface.NORMAL),
                        Gravity.END | Gravity.CENTER_VERTICAL);
                status.setText("待同步");
                status.setMaxLines(1);
                statuses[i] = status;
                LinearLayout.LayoutParams statusLp = new LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                statusLp.leftMargin = dp(a, 8);
                row.addView(status, statusLp);
                box.addView(row, new LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

                if (i == 0) {
                    View divider = new View(a);
                    divider.setBackgroundColor(c.track);
                    divider.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
                    box.addView(divider, new LinearLayout.LayoutParams(
                            LinearLayout.LayoutParams.MATCH_PARENT, Math.max(1, dp(a, 1))));
                }
            }

            final LinearLayout syncButton = new LinearLayout(a);
            syncButton.setOrientation(LinearLayout.HORIZONTAL);
            syncButton.setGravity(Gravity.CENTER);
            syncButton.setMinimumHeight(dp(a, 52));
            syncButton.setPadding(dp(a, 18), dp(a, 16), dp(a, 20), dp(a, 16));
            syncButton.setClickable(true);
            syncButton.setFocusable(true);
            syncButton.setContentDescription("一键同步，演示按钮，点击模拟同步");
            final PulseDrawable syncBackground = new PulseDrawable(a,
                    c.primaryButtonBg, c.primaryButtonBg,
                    withAlpha(c.primaryButtonText, 0x26),
                    withAlpha(c.primaryButtonText, 0x40),
                    c.accent, 18f);
            syncButton.setBackground(syncBackground);

            final GlyphView syncGlyph = new GlyphView(a, GlyphView.SYNC, c.primaryButtonText);
            LinearLayout.LayoutParams glyphLp = new LinearLayout.LayoutParams(dp(a, 20), dp(a, 20));
            glyphLp.rightMargin = dp(a, 8);
            syncButton.addView(syncGlyph, glyphLp);

            final TextView syncLabel = makeTextView(a, 14f, c.primaryButtonText,
                    Typeface.create("sans-serif-medium", Typeface.NORMAL), Gravity.CENTER);
            syncLabel.setText("一键同步（演示）");
            syncButton.addView(syncLabel, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));

            LinearLayout.LayoutParams syncLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            syncLp.topMargin = dp(a, 16);
            syncLp.gravity = Gravity.CENTER_HORIZONTAL;
            panel.addView(syncButton, syncLp);

            syncButton.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    if (busy || released || step != 1) return;
                    busy = true;
                    stopActivePulse();
                    syncButton.setClickable(false);
                    syncButton.setFocusable(false);
                    syncButton.setContentDescription("正在模拟同步");
                    syncLabel.setText("同步中…");
                    cancelSyncAnimation();
                    syncAnimator = ObjectAnimator.ofFloat(syncGlyph, View.ROTATION, 0f, 360f);
                    syncAnimator.setDuration(420);
                    syncAnimator.setInterpolator(new DecelerateInterpolator());
                    syncAnimator.start();
                    postPending(new Runnable() {
                        @Override
                        public void run() {
                            pending = null;
                            if (released || step != 1 || !busy) return;
                            count.setText("已同步 2 项");
                            count.setTextColor(c.text);
                            count.setTypeface(Typeface.create(
                                    "sans-serif-medium", Typeface.NORMAL));
                            for (int j = 0; j < 2; j++) {
                                statuses[j].setText("已同步");
                                statuses[j].setTextColor(c.accent);
                                statuses[j].setTypeface(Typeface.create(
                                        "sans-serif-medium", Typeface.NORMAL));
                            }
                            syncLabel.setText("同步完成");
                            syncButton.setContentDescription("示例同步完成");
                            scheduleNext(560);
                        }
                    }, 420);
                }
            });
            setActivePulse(syncBackground);
            return panel;
        }

        private View buildPickupPanel() {
            LinearLayout panel = new LinearLayout(a);
            panel.setOrientation(LinearLayout.VERTICAL);

            final LinearLayout card = new LinearLayout(a);
            card.setOrientation(LinearLayout.VERTICAL);
            card.setMinimumHeight(dp(a, 76));
            card.setPadding(dp(a, 14), dp(a, 12), dp(a, 14), dp(a, 12));
            card.setClickable(true);
            card.setFocusable(true);
            card.setContentDescription("示例待取件卡片，点击查看示例取件码和位置");
            final PulseDrawable cardBackground = new PulseDrawable(a,
                    c.card, c.accentSoft, c.border, c.accent, c.accent, 18f);
            card.setBackground(cardBackground);

            LinearLayout top = new LinearLayout(a);
            top.setOrientation(LinearLayout.HORIZONTAL);
            top.setGravity(Gravity.CENTER_VERTICAL);

            final FrameLayout iconWrap = new FrameLayout(a);
            iconWrap.setBackground(roundedDrawable(c.accentSoft, dpF(a, 13f), 0, 0));
            iconWrap.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
            GlyphView boxGlyph = new GlyphView(a, GlyphView.BOX, c.accent);
            iconWrap.addView(boxGlyph, new FrameLayout.LayoutParams(
                    dp(a, 22), dp(a, 22), Gravity.CENTER));
            top.addView(iconWrap, new LinearLayout.LayoutParams(dp(a, 38), dp(a, 38)));

            LinearLayout titles = new LinearLayout(a);
            titles.setOrientation(LinearLayout.VERTICAL);
            LinearLayout.LayoutParams titlesLp = new LinearLayout.LayoutParams(0,
                    LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
            titlesLp.leftMargin = dp(a, 10);
            top.addView(titles, titlesLp);

            TextView cardTitle = makeTextView(a, 15f, c.text,
                    Typeface.create("sans-serif-medium", Typeface.NORMAL), Gravity.START);
            cardTitle.setText("待取件");
            titles.addView(cardTitle, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

            TextView cardSub = makeTextView(a, 12f, c.secondary,
                    Typeface.create("sans-serif", Typeface.NORMAL), Gravity.START);
            cardSub.setText("示例包裹 · 演示");
            LinearLayout.LayoutParams subLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            subLp.topMargin = dp(a, 2);
            titles.addView(cardSub, subLp);

            final TextView action = makeTextView(a, 12f, c.accent,
                    Typeface.create("sans-serif-medium", Typeface.NORMAL),
                    Gravity.END | Gravity.CENTER_VERTICAL);
            action.setText("点击查看");
            action.setMaxLines(1);
            LinearLayout.LayoutParams actionLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            actionLp.leftMargin = dp(a, 8);
            top.addView(action, actionLp);
            card.addView(top, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

            final LinearLayout details = new LinearLayout(a);
            details.setOrientation(LinearLayout.VERTICAL);
            details.setVisibility(View.GONE);
            details.setAlpha(0f);
            card.addView(details, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

            View divider = new View(a);
            divider.setBackgroundColor(withAlpha(c.accent, 0x33));
            divider.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
            LinearLayout.LayoutParams dividerLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, Math.max(1, dp(a, 1)));
            dividerLp.topMargin = dp(a, 12);
            details.addView(divider, dividerLp);

            TextView codeLabel = makeTextView(a, 12f, c.secondary,
                    Typeface.create("sans-serif", Typeface.NORMAL), Gravity.START);
            codeLabel.setText("示例取件码");
            LinearLayout.LayoutParams codeLabelLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            codeLabelLp.topMargin = dp(a, 10);
            details.addView(codeLabel, codeLabelLp);

            TextView codeValue = makeTextView(a, 22f, c.text,
                    Typeface.create("sans-serif-medium", Typeface.NORMAL), Gravity.START);
            codeValue.setText("A-1024");
            codeValue.setLetterSpacing(0.08f);
            LinearLayout.LayoutParams codeValueLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            codeValueLp.topMargin = dp(a, 2);
            details.addView(codeValue, codeValueLp);

            TextView locationLabel = makeTextView(a, 12f, c.secondary,
                    Typeface.create("sans-serif", Typeface.NORMAL), Gravity.START);
            locationLabel.setText("示例位置");
            LinearLayout.LayoutParams locationLabelLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            locationLabelLp.topMargin = dp(a, 8);
            details.addView(locationLabel, locationLabelLp);

            TextView locationValue = makeTextView(a, 14f, c.text,
                    Typeface.create("sans-serif-medium", Typeface.NORMAL), Gravity.START);
            locationValue.setText("示例驿站 · 3 号架");
            LinearLayout.LayoutParams locationValueLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            locationValueLp.topMargin = dp(a, 2);
            details.addView(locationValue, locationValueLp);

            panel.addView(card, new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

            card.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    if (busy || released || step != 2) return;
                    busy = true;
                    stopActivePulse();
                    card.setClickable(false);
                    card.setFocusable(false);
                    card.setContentDescription(
                            "示例待取件卡片，示例取件码 A-1024，示例位置示例驿站 3 号架");
                    cardBackground.setSelectedState(true);
                    iconWrap.setBackground(roundedDrawable(c.card, dpF(a, 13f), 0, 0));
                    action.setText("已展开");
                    action.setTextColor(c.text);
                    details.setVisibility(View.VISIBLE);
                    details.setTranslationY(dp(a, 6));
                    details.animate().alpha(1f).translationY(0f)
                            .setDuration(200)
                            .setInterpolator(new DecelerateInterpolator())
                            .start();
                    primaryButton.setText("下一步");
                    primaryButton.setContentDescription("下一步，进入最后一页");
                    showPrimaryAnimated();
                }
            });
            setActivePulse(cardBackground);
            return panel;
        }

        private View buildExplorePanel() {
            TextView message = makeTextView(a, 16f, c.text,
                    Typeface.create("sans-serif", Typeface.NORMAL), Gravity.CENTER);
            message.setText("接下来，把齐取变成你喜欢的样子吧。\n\n选一抹喜欢的主题色，换一种顺手的布局。\n在模块管理里添上常用的购物平台，\n让散落各处的包裹在这里相聚。\n\n还有些小惊喜，留给你慢慢发现。");
            message.setLineSpacing(0f, 1.45f);
            message.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
            return message;
        }

        private void showPrimaryAnimated() {
            if (primaryButton.getVisibility() != View.VISIBLE) {
                primaryButton.setVisibility(View.VISIBLE);
                primaryButton.setAlpha(0f);
                primaryButton.setTranslationY(dp(a, 8));
                primaryButton.animate().alpha(1f).translationY(0f)
                        .setDuration(200)
                        .setInterpolator(new DecelerateInterpolator())
                        .start();
            }
            final int from = step;
            sheet.post(new Runnable() {
                @Override
                public void run() {
                    if (released || step != from) return;
                    if (primaryButton.getVisibility() != View.VISIBLE) return;
                    View child = sheet.getChildAt(0);
                    if (child == null) return;
                    int maxScroll = Math.max(0, child.getHeight() - sheet.getHeight());
                    sheet.smoothScrollTo(0, maxScroll);
                }
            });
        }

        private void hidePrimary() {
            primaryButton.animate().cancel();
            primaryButton.setVisibility(View.GONE);
            primaryButton.setAlpha(1f);
            primaryButton.setTranslationY(0f);
        }

        private void setActivePulse(PulseDrawable background) {
            if (activePulse == background) return;
            stopActivePulse();
            activePulse = background;
            if (activePulse != null) activePulse.setHighlighted(true);
        }

        private void stopActivePulse() {
            if (activePulse != null) {
                activePulse.setHighlighted(false);
                activePulse = null;
            }
        }

        private void cancelPending() {
            if (pending != null) {
                stage.removeCallbacks(pending);
                pending = null;
            }
        }

        private void cancelSyncAnimation() {
            if (syncAnimator != null) {
                syncAnimator.cancel();
                syncAnimator = null;
            }
        }

        private void postPending(Runnable action, long delayMs) {
            cancelPending();
            pending = action;
            stage.postDelayed(action, delayMs);
        }

        private void scheduleNext(long delayMs) {
            if (released || step >= STEP_COUNT - 1) return;
            final int from = step;
            postPending(new Runnable() {
                @Override
                public void run() {
                    pending = null;
                    if (released || step != from) return;
                    render(step + 1);
                }
            }, delayMs);
        }

        void release() {
            released = true;
            cancelPending();
            cancelSyncAnimation();
            stopActivePulse();
            primaryButton.animate().cancel();
        }
    }

    private static void showAboutDialog(final Activity a, final HomeTheme.Colors c) {
        if (isActivityGone(a) || c == null) return;
        PrivacyGate.dismissDialogs();
        dismissWeak(sAboutDialog);
        dismissWeak(sDonationDialog);
        dismissWeak(sLicenseDialog);
        final ActivityDestroyWatcher[] watcherHolder = new ActivityDestroyWatcher[1];
        final Dialog dialog = new Dialog(a, android.R.style.Theme_Translucent_NoTitleBar);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        dialog.setCancelable(true);
        dialog.setCanceledOnTouchOutside(false);

        final FrameLayout scrim = new FrameLayout(a);
        scrim.setFitsSystemWindows(true);
        scrim.setBackgroundColor(Color.TRANSPARENT);
        scrim.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                dialog.dismiss();
            }
        });

        final ScrollView card = new ScrollView(a);
        card.setFillViewport(false);
        card.setClickable(true);
        card.setOverScrollMode(View.OVER_SCROLL_NEVER);
        card.setBackground(roundedDrawable(c.card, dpF(a, 24f), dp(a, 1), c.border));
        card.setElevation(dp(a, 14));

        final LinearLayout content = new LinearLayout(a);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(dp(a, 22), dp(a, 22), dp(a, 22), dp(a, 20));
        card.addView(content, new ScrollView.LayoutParams(
                ScrollView.LayoutParams.MATCH_PARENT, ScrollView.LayoutParams.WRAP_CONTENT));

        LinearLayout header = new LinearLayout(a);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);

        TextView emblem = makeTextView(a, 20f, c.accent,
                Typeface.create("sans-serif-medium", Typeface.NORMAL), Gravity.CENTER);
        emblem.setText("齐");
        emblem.setBackground(roundedDrawable(c.accentSoft, dpF(a, 14f), 0, 0));
        emblem.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        header.addView(emblem, new LinearLayout.LayoutParams(dp(a, 44), dp(a, 44)));

        TextView appName = makeTextView(a, 24f, c.text,
                Typeface.create("sans-serif-medium", Typeface.NORMAL), Gravity.CENTER_VERTICAL);
        appName.setText("齐取");
        LinearLayout.LayoutParams nameLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        nameLp.leftMargin = dp(a, 12);
        header.addView(appName, nameLp);
        content.addView(header, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        View divider = new View(a);
        divider.setBackgroundColor(c.track);
        LinearLayout.LayoutParams dividerLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, Math.max(1, dp(a, 1)));
        dividerLp.topMargin = dp(a, 18);
        content.addView(divider, dividerLp);

        LinearLayout versionRow = new LinearLayout(a);
        versionRow.setOrientation(LinearLayout.HORIZONTAL);
        versionRow.setGravity(Gravity.CENTER_VERTICAL);
        versionRow.setPadding(0, dp(a, 14), 0, dp(a, 10));

        TextView versionLabel = makeTextView(a, 14f, c.secondary,
                Typeface.create("sans-serif", Typeface.NORMAL), Gravity.CENTER_VERTICAL);
        versionLabel.setText("应用版本");
        versionRow.addView(versionLabel, new LinearLayout.LayoutParams(
                0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));

        TextView versionValue = makeTextView(a, 14f, c.text,
                Typeface.create("sans-serif-medium", Typeface.NORMAL),
                Gravity.END | Gravity.CENTER_VERTICAL);
        versionValue.setText(appVersion(a));
        versionRow.addView(versionValue, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        content.addView(versionRow, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        TextView copyright = makeTextView(a, 13f, c.secondary,
                Typeface.create("sans-serif", Typeface.NORMAL), Gravity.START);
        copyright.setText("© " + AUTHOR);
        content.addView(copyright, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        TextView privacy = makeSecondaryButton(a, c, "隐私政策");
        LinearLayout.LayoutParams privacyLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        privacyLp.topMargin = dp(a, 16);
        privacy.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                PrivacyGate.showPrivacyPolicyDialog(a, c, new Runnable() {
                    @Override
                    public void run() {
                        dismissWeak(sGuideDialog);
                        dismissWeak(sDonationDialog);
                        dismissWeak(sLicenseDialog);
                        dismissQuietly(dialog);
                    }
                });
            }
        });
        content.addView(privacy, privacyLp);

        TextView license = makeSecondaryButton(a, c, "许可协议");
        LinearLayout.LayoutParams licenseLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        licenseLp.topMargin = dp(a, 12);
        license.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                showLicenseDialog(a, c);
            }
        });
        content.addView(license, licenseLp);

        if (hasValidDonationAsset(a)) {
            TextView support = makeSecondaryButton(a, c, "自愿支持作者");
            LinearLayout.LayoutParams supportLp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            supportLp.topMargin = dp(a, 16);
            support.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    showDonationDialog(a, c);
                }
            });
            content.addView(support, supportLp);
        }

        TextView close = makePrimaryButton(a, c);
        close.setText("关闭");
        LinearLayout.LayoutParams closeLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        closeLp.topMargin = dp(a, 18);
        close.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                dialog.dismiss();
            }
        });
        content.addView(close, closeLp);

        FrameLayout.LayoutParams cardLp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER);
        int screenW = a.getResources().getDisplayMetrics().widthPixels;
        int side = Math.max(dp(a, 20), (screenW - dp(a, 420)) / 2);
        cardLp.leftMargin = side;
        cardLp.rightMargin = side;
        cardLp.topMargin = dp(a, 24);
        cardLp.bottomMargin = dp(a, 24);
        scrim.addView(card, cardLp);

        dialog.setContentView(scrim);
        dialog.setOnDismissListener(new DialogInterface.OnDismissListener() {
            @Override
            public void onDismiss(DialogInterface unused) {
                unregisterWatcher(watcherHolder);
                PrivacyGate.dismissDialogs();
                dismissWeak(sDonationDialog);
                dismissWeak(sLicenseDialog);
                clearIfSame(sAboutDialog, dialog);
            }
        });
        sAboutDialog = new WeakReference<Dialog>(dialog);
        configureWindow(dialog, c);
        if (!safelyShow(dialog)) {
            clearIfSame(sAboutDialog, dialog);
            return;
        }
        watcherHolder[0] = watchActivityDestroy(a, new Runnable() {
            @Override
            public void run() {
                dismissQuietly(dialog);
            }
        });
    }

    /**
     * 本地许可阅读弹窗：固定标题、语言切换与关闭按钮，仅正文区域滚动；正文使用可选择的纯文本，
     * 默认中文，切换到另一语言后回到顶部。全部颜色取自 HomeTheme.Colors，随深浅主题变化。
     */
    private static void showLicenseDialog(final Activity a, final HomeTheme.Colors c) {
        showLicenseDialog(a, c, false);
    }

    private static void showLicenseDialog(
            final Activity a, final HomeTheme.Colors c, final boolean firstLaunchChain) {
        if (isActivityGone(a) || c == null) return;
        if (firstLaunchChain && isAnyDialogShowing()) return;
        dismissWeak(sLicenseDialog);
        final boolean[] userClosed = new boolean[1];
        final boolean[] shown = new boolean[1];
        final boolean[] lifecycleDestroyed = new boolean[1];
        final boolean[] chainHandled = new boolean[1];
        final ActivityDestroyWatcher[] watcherHolder = new ActivityDestroyWatcher[1];
        final Dialog dialog = new Dialog(a, android.R.style.Theme_Translucent_NoTitleBar) {
            @Override
            public void cancel() {
                if (firstLaunchChain && !lifecycleDestroyed[0] && !isActivityGone(a)) {
                    userClosed[0] = true;
                }
                super.cancel();
            }
        };
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        dialog.setCancelable(true);
        dialog.setCanceledOnTouchOutside(false);
        dialog.setOnCancelListener(new DialogInterface.OnCancelListener() {
            @Override
            public void onCancel(DialogInterface unused) {
                if (firstLaunchChain && !lifecycleDestroyed[0] && !isActivityGone(a)) {
                    userClosed[0] = true;
                }
            }
        });

        final FrameLayout scrim = new FrameLayout(a);
        scrim.setFitsSystemWindows(true);
        scrim.setBackgroundColor(Color.TRANSPARENT);
        scrim.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (firstLaunchChain && !lifecycleDestroyed[0] && !isActivityGone(a)) {
                    userClosed[0] = true;
                }
                dialog.dismiss();
            }
        });

        int screenW = a.getResources().getDisplayMetrics().widthPixels;
        int screenH = a.getResources().getDisplayMetrics().heightPixels;
        boolean narrow = screenW < dp(a, 360);
        int padH = dp(a, narrow ? 16 : 22);
        int side = Math.max(dp(a, 16), (screenW - dp(a, 560)) / 2);
        int vertical = dp(a, screenH < dp(a, 520) ? 12 : 24);

        final LinearLayout card = new LinearLayout(a);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setClickable(true);
        card.setBackground(roundedDrawable(c.card, dpF(a, 24f), dp(a, 1), c.border));
        card.setElevation(dp(a, 14));

        LinearLayout header = new LinearLayout(a);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(padH, dp(a, 6), dp(a, 10), dp(a, 4));

        final TextView title = makeTextView(a, 18f, c.text,
                Typeface.create("sans-serif-medium", Typeface.NORMAL), Gravity.CENTER_VERTICAL);
        title.setMaxLines(1);
        title.setEllipsize(TextUtils.TruncateAt.END);
        header.addView(title, new LinearLayout.LayoutParams(0,
                LinearLayout.LayoutParams.WRAP_CONTENT, 1f));

        final TextView languageToggle = makeTextButton(a, c, "English", c.accent);
        LinearLayout.LayoutParams toggleLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        toggleLp.leftMargin = dp(a, 8);
        header.addView(languageToggle, toggleLp);
        card.addView(header, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT));

        card.addView(makeLicenseDivider(a, c, padH));

        final ScrollView bodyScroll = new ScrollView(a);
        bodyScroll.setFillViewport(false);
        bodyScroll.setOverScrollMode(View.OVER_SCROLL_IF_CONTENT_SCROLLS);
        bodyScroll.setVerticalScrollBarEnabled(true);
        bodyScroll.setScrollbarFadingEnabled(false);

        final TextView bodyText = makeTextView(a, 14f, c.text,
                Typeface.create("sans-serif", Typeface.NORMAL), Gravity.START);
        bodyText.setTextIsSelectable(true);
        bodyText.setLineSpacing(0f, 1.35f);
        bodyText.setPadding(padH, dp(a, 14), padH, dp(a, 16));
        bodyText.setHorizontallyScrolling(false);
        bodyScroll.addView(bodyText, new ScrollView.LayoutParams(
                ScrollView.LayoutParams.MATCH_PARENT,
                ScrollView.LayoutParams.WRAP_CONTENT));
        card.addView(bodyScroll, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));

        card.addView(makeLicenseDivider(a, c, padH));

        LinearLayout footer = new LinearLayout(a);
        footer.setOrientation(LinearLayout.VERTICAL);
        footer.setPadding(padH, dp(a, 12), padH, dp(a, 16));
        final TextView closeButton = makePrimaryButton(a, c);
        closeButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (firstLaunchChain && !lifecycleDestroyed[0] && !isActivityGone(a)) {
                    userClosed[0] = true;
                }
                dialog.dismiss();
            }
        });
        footer.addView(closeButton, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT));
        card.addView(footer, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT));

        bindLicenseDialog(a, false, firstLaunchChain, title, languageToggle, closeButton,
                bodyScroll, bodyText);
        languageToggle.setOnClickListener(new View.OnClickListener() {
            private boolean english;

            @Override
            public void onClick(View v) {
                english = !english;
                bindLicenseDialog(a, english, firstLaunchChain, title, languageToggle, closeButton,
                        bodyScroll, bodyText);
            }
        });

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
        dialog.setOnDismissListener(new DialogInterface.OnDismissListener() {
            @Override
            public void onDismiss(DialogInterface unused) {
                unregisterWatcher(watcherHolder);
                clearIfSame(sLicenseDialog, dialog);
                if (firstLaunchChain && shown[0] && userClosed[0]
                        && !lifecycleDestroyed[0] && !chainHandled[0]
                        && !isActivityGone(a) && !isAnyDialogShowing()) {
                    chainHandled[0] = true;
                    showGuideDialog(a, c, true);
                }
            }
        });
        sLicenseDialog = new WeakReference<Dialog>(dialog);
        configureWindow(dialog, c);
        if (!safelyShow(dialog)) {
            clearIfSame(sLicenseDialog, dialog);
            return;
        }
        shown[0] = true;
        if (firstLaunchChain) {
            markGuideSeen(a);
        }
        watcherHolder[0] = watchActivityDestroy(a, new Runnable() {
            @Override
            public void run() {
                lifecycleDestroyed[0] = true;
                dismissQuietly(dialog);
            }
        });
    }

    private static View makeLicenseDivider(Context context, HomeTheme.Colors c, int inset) {
        View divider = new View(context);
        divider.setBackgroundColor(c.track);
        divider.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                Math.max(1, dp(context, 1)));
        lp.leftMargin = inset;
        lp.rightMargin = inset;
        divider.setLayoutParams(lp);
        return divider;
    }

    private static void bindLicenseDialog(Activity a, boolean english, boolean firstLaunchChain,
            TextView title, TextView languageToggle, TextView closeButton,
            ScrollView bodyScroll, TextView bodyText) {
        title.setText(english ? "License Agreement" : "许可协议");
        languageToggle.setText(english ? "中文" : "English");
        languageToggle.setContentDescription(english
                ? "Switch license language to Chinese"
                : "切换许可协议语言为英文");
        if (firstLaunchChain) {
            closeButton.setText(english ? "Continue" : "继续");
            closeButton.setContentDescription(english
                    ? "Continue to guide"
                    : "继续进入使用指南");
        } else {
            closeButton.setText(english ? "Close" : "关闭");
            closeButton.setContentDescription(english ? "Close license dialog" : "关闭许可协议");
        }
        bodyText.setText(loadLicenseText(a, english));
        bodyScroll.scrollTo(0, 0);
    }

    /**
     * 仅从 APK 内置 assets 目录以 UTF-8 读取许可纯文本；文件已自带标题与条款，不额外拼接内容。
     * 读取失败或内容为空时返回当前语言的明确错误提示，不联网、不抛出异常。
     */
    private static String loadLicenseText(Context context, boolean english) {
        String assetName = english ? LICENSE_EN_ASSET : LICENSE_ZH_ASSET;
        String displayName = "assets/" + assetName;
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
                return licenseAssetError(english, displayName, true);
            }
            return text;
        } catch (IOException | RuntimeException ignored) {
            return licenseAssetError(english, displayName, false);
        }
    }

    private static String licenseAssetError(boolean english, String displayName, boolean empty) {
        if (english) {
            return (empty ? "The license file (" : "Unable to read the license file (")
                    + displayName + (empty ? ") is empty. " : "). ")
                    + "Please check that the app assets are complete and reopen this dialog.";
        }
        return (empty ? "许可文件（" : "无法读取许可文件（") + displayName
                + (empty ? "）为空。" : "）。")
                + "请确认应用资源完整后重新打开本弹窗。";
    }

    private static void showDonationDialog(final Activity a, final HomeTheme.Colors c) {
        if (isActivityGone(a) || c == null) return;
        final Bitmap bitmap = decodeDonationBitmap(a);
        if (bitmap == null) return;
        dismissWeak(sDonationDialog);

        final ActivityDestroyWatcher[] watcherHolder = new ActivityDestroyWatcher[1];
        final Dialog dialog = new Dialog(a, android.R.style.Theme_Translucent_NoTitleBar);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        dialog.setCancelable(true);
        dialog.setCanceledOnTouchOutside(false);

        final FrameLayout scrim = new FrameLayout(a);
        scrim.setFitsSystemWindows(true);
        scrim.setBackgroundColor(Color.TRANSPARENT);
        scrim.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                dialog.dismiss();
            }
        });

        final ScrollView card = new ScrollView(a);
        card.setFillViewport(false);
        card.setClickable(true);
        card.setOverScrollMode(View.OVER_SCROLL_NEVER);
        card.setBackground(roundedDrawable(c.card, dpF(a, 24f), dp(a, 1), c.border));
        card.setElevation(dp(a, 14));

        final LinearLayout content = new LinearLayout(a);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(dp(a, 22), dp(a, 22), dp(a, 22), dp(a, 20));
        card.addView(content, new ScrollView.LayoutParams(
                ScrollView.LayoutParams.MATCH_PARENT, ScrollView.LayoutParams.WRAP_CONTENT));

        TextView title = makeTextView(a, 18f, c.text,
                Typeface.create("sans-serif-medium", Typeface.NORMAL), Gravity.CENTER);
        title.setText("支持作者");
        content.addView(title, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        TextView subtitle = makeTextView(a, 13f, c.secondary,
                Typeface.create("sans-serif", Typeface.NORMAL), Gravity.CENTER);
        subtitle.setText("自愿支持，感谢你的心意");
        LinearLayout.LayoutParams subtitleLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        subtitleLp.topMargin = dp(a, 6);
        content.addView(subtitle, subtitleLp);

        int screenW = a.getResources().getDisplayMetrics().widthPixels;
        int side = Math.max(dp(a, 20), (screenW - dp(a, 360)) / 2);
        int innerW = Math.max(1,
                Math.min(screenW - side * 2 - dp(a, 44), dp(a, 316)));
        int imgH = Math.round(innerW * (bitmap.getHeight() / (float) bitmap.getWidth()));
        if (imgH > dp(a, 340)) imgH = dp(a, 340);
        if (imgH < dp(a, 120)) imgH = dp(a, 120);

        ImageView image = new ImageView(a);
        image.setScaleType(ImageView.ScaleType.FIT_CENTER);
        image.setImageBitmap(bitmap);
        image.setContentDescription("支持作者收款码");
        image.setBackground(roundedDrawable(c.surfaceSubtle, dpF(a, 14f), 0, 0));
        image.setPadding(dp(a, 8), dp(a, 8), dp(a, 8), dp(a, 8));
        LinearLayout.LayoutParams imageLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, imgH);
        imageLp.topMargin = dp(a, 16);
        content.addView(image, imageLp);

        TextView close = makePrimaryButton(a, c);
        close.setText("关闭");
        LinearLayout.LayoutParams closeLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        closeLp.topMargin = dp(a, 18);
        close.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                dialog.dismiss();
            }
        });
        content.addView(close, closeLp);

        FrameLayout.LayoutParams cardLp = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.CENTER);
        cardLp.leftMargin = side;
        cardLp.rightMargin = side;
        cardLp.topMargin = dp(a, 20);
        cardLp.bottomMargin = dp(a, 20);
        scrim.addView(card, cardLp);

        dialog.setContentView(scrim);
        dialog.setOnDismissListener(new DialogInterface.OnDismissListener() {
            @Override
            public void onDismiss(DialogInterface unused) {
                unregisterWatcher(watcherHolder);
                clearIfSame(sDonationDialog, dialog);
            }
        });
        sDonationDialog = new WeakReference<Dialog>(dialog);
        configureWindow(dialog, c);
        if (!safelyShow(dialog)) {
            clearIfSame(sDonationDialog, dialog);
            return;
        }
        watcherHolder[0] = watchActivityDestroy(a, new Runnable() {
            @Override
            public void run() {
                dismissQuietly(dialog);
            }
        });
    }

    /** 只有 assets/donation.png 存在且能完整解码为宽高均大于 0 的位图时才视为有效。 */
    private static boolean hasValidDonationAsset(Context context) {
        Bitmap probe = decodeDonationBitmap(context);
        if (probe == null) return false;
        boolean valid = probe.getWidth() > 0 && probe.getHeight() > 0;
        probe.recycle();
        return valid;
    }

    private static Bitmap decodeDonationBitmap(Context context) {
        if (context == null) return null;
        try (InputStream boundsIn = context.getAssets().open(DONATION_ASSET)) {
            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeStream(boundsIn, null, bounds);
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null;

            int sample = 1;
            int maxDim = Math.max(bounds.outWidth, bounds.outHeight);
            while (maxDim / sample > 1600) {
                sample *= 2;
            }
            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inSampleSize = sample;
            options.inPreferredConfig = Bitmap.Config.ARGB_8888;
            try (InputStream in = context.getAssets().open(DONATION_ASSET)) {
                Bitmap bitmap = BitmapFactory.decodeStream(in, null, options);
                if (bitmap == null || bitmap.getWidth() <= 0 || bitmap.getHeight() <= 0) {
                    if (bitmap != null) bitmap.recycle();
                    return null;
                }
                return bitmap;
            }
        } catch (IOException | RuntimeException | OutOfMemoryError ignored) {
            return null;
        }
    }

    private static String appVersion(Context context) {
        try {
            String version = context.getPackageManager()
                    .getPackageInfo(context.getPackageName(), 0).versionName;
            if (version != null && version.trim().length() > 0) {
                return version.trim();
            }
        } catch (Exception ignored) {
            // 版本名读取失败时显示占位，不影响弹窗关闭。
        }
        return "未知";
    }

    private static TextView makePrimaryButton(Context context, HomeTheme.Colors c) {
        TextView button = makeBaseButton(context, c, 16f, c.primaryButtonText);
        int radius = dp(context, 16);
        GradientDrawable normal = roundedDrawable(c.primaryButtonBg, radius, 0, 0);
        GradientDrawable pressed = roundedDrawable(c.primaryButtonPressed, radius, 0, 0);
        StateListDrawable states = new StateListDrawable();
        states.addState(new int[]{android.R.attr.state_pressed}, pressed);
        states.addState(StateSet.WILD_CARD, normal);
        GradientDrawable mask = roundedDrawable(Color.WHITE, radius, 0, 0);
        button.setBackground(new RippleDrawable(
                ColorStateList.valueOf(c.ripple), states, mask));
        return button;
    }

    private static TextView makeSecondaryButton(Context context, HomeTheme.Colors c, String label) {
        TextView button = makeBaseButton(context, c, 14f, c.accent);
        button.setText(label);
        int radius = dp(context, 14);
        GradientDrawable content = roundedDrawable(
                c.accentSoft, radius, dp(context, 1), c.border);
        GradientDrawable mask = roundedDrawable(Color.WHITE, radius, 0, 0);
        button.setBackground(new RippleDrawable(
                ColorStateList.valueOf(c.ripple), content, mask));
        return button;
    }

    private static TextView makeTextButton(
            Context context, HomeTheme.Colors c, String label, int textColor) {
        TextView button = new TextView(context);
        button.setText(label);
        button.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f);
        button.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        button.setTextColor(textColor);
        button.setGravity(Gravity.CENTER);
        button.setMinWidth(dp(context, 48));
        button.setMinHeight(dp(context, 48));
        button.setPadding(dp(context, 10), dp(context, 8), dp(context, 10), dp(context, 8));
        button.setClickable(true);
        button.setFocusable(true);
        GradientDrawable mask = roundedDrawable(Color.WHITE, dpF(context, 12f), 0, 0);
        button.setBackground(new RippleDrawable(
                ColorStateList.valueOf(c.ripple), null, mask));
        return button;
    }

    private static TextView makeBaseButton(
            Context context, HomeTheme.Colors c, float sizeSp, int textColor) {
        TextView button = new TextView(context);
        button.setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp);
        button.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        button.setTextColor(textColor);
        button.setGravity(Gravity.CENTER);
        button.setMinHeight(dp(context, 52));
        button.setPadding(dp(context, 16), dp(context, 12), dp(context, 16), dp(context, 12));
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

    private static GradientDrawable topRoundedDrawable(
            Context context, int fillColor, float radiusDp, int strokeColor) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setShape(GradientDrawable.RECTANGLE);
        drawable.setColor(fillColor);
        float r = dpF(context, radiusDp);
        drawable.setCornerRadii(new float[]{r, r, r, r, 0f, 0f, 0f, 0f});
        drawable.setStroke(dp(context, 1), strokeColor);
        return drawable;
    }

    private static void configureWindow(Dialog dialog, HomeTheme.Colors c) {
        Window window = dialog.getWindow();
        if (window == null) return;
        window.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
        window.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
        WindowManager.LayoutParams lp = window.getAttributes();
        lp.width = WindowManager.LayoutParams.MATCH_PARENT;
        lp.height = WindowManager.LayoutParams.MATCH_PARENT;
        lp.gravity = Gravity.BOTTOM;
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
            // 已成功展示的窗口布局微调失败不视为未展示成功。
        }
        return true;
    }

    private static boolean isAnyDialogShowing() {
        return isDialogShowing(sGuideDialog)
                || isDialogShowing(sAboutDialog)
                || isDialogShowing(sDonationDialog)
                || isDialogShowing(sLicenseDialog)
                || PrivacyGate.isDialogShowing();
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
            // 旧弹窗已随 Activity 销毁时忽略。
        }
    }

    private static void clearIfSame(WeakReference<Dialog> ref, Dialog dialog) {
        if (ref != null && ref.get() == dialog) {
            ref.clear();
        }
    }

    private static ActivityDestroyWatcher watchActivityDestroy(Activity activity, Runnable onDestroyed) {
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

    /** 监听宿主 Activity 销毁，及时关闭弹窗并注销回调，避免 WindowLeaked 或销毁期续弹。 */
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

    private static String stepDescription(int step) {
        return "第 " + (step + 1) + " 步，共 " + STEP_COUNT + " 步";
    }

    /**
     * 单步焦点背景：填充内缩留白，外圈呼吸描边只出现在当前高亮控件上；选中后保留静态强调环。
     * 不依赖 XML、第三方库或任何系统权限。
     */
    private static final class PulseDrawable extends Drawable {
        private final Paint fillPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint strokePaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Paint ringPaint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF fillRect = new RectF();
        private final RectF ringRect = new RectF();
        private final float radiusPx;
        private final float fillInsetPx;
        private final float ringInsetPx;
        private final float strokePx;
        private final float selectedStrokePx;
        private final float ringWidthPx;
        private final float ringGrowthPx;
        private final int fillColor;
        private final int selectedFillColor;
        private final int strokeColor;
        private final int selectedStrokeColor;
        private final int ringColor;

        private boolean highlighted;
        private boolean selected;
        private boolean pressed;
        private float pulse;
        private int alpha = 255;
        private ValueAnimator animator;

        PulseDrawable(Context context, int fill, int selectedFill, int stroke,
                      int selectedStroke, int ring, float radiusDp) {
            fillColor = fill;
            selectedFillColor = selectedFill;
            strokeColor = stroke;
            selectedStrokeColor = selectedStroke;
            ringColor = ring;
            radiusPx = dpF(context, radiusDp);
            fillInsetPx = dpF(context, 4.5f);
            ringInsetPx = dpF(context, 1.6f);
            strokePx = Math.max(1f, dpF(context, 1.1f));
            selectedStrokePx = Math.max(1.5f, dpF(context, 1.5f));
            ringWidthPx = dpF(context, 1.5f);
            ringGrowthPx = dpF(context, 1.2f);
            fillPaint.setStyle(Paint.Style.FILL);
            strokePaint.setStyle(Paint.Style.STROKE);
            ringPaint.setStyle(Paint.Style.STROKE);
        }

        void setHighlighted(boolean value) {
            if (highlighted == value) return;
            highlighted = value;
            if (highlighted) {
                startPulse();
            } else {
                stopPulse();
            }
            invalidateSelf();
        }

        void setSelectedState(boolean value) {
            if (selected == value) return;
            selected = value;
            invalidateSelf();
        }

        private void startPulse() {
            stopPulse();
            animator = ValueAnimator.ofFloat(0f, 1f);
            animator.setDuration(950L);
            animator.setRepeatCount(ValueAnimator.INFINITE);
            animator.setRepeatMode(ValueAnimator.REVERSE);
            animator.setInterpolator(new AccelerateDecelerateInterpolator());
            animator.addUpdateListener(new ValueAnimator.AnimatorUpdateListener() {
                @Override
                public void onAnimationUpdate(ValueAnimator animation) {
                    Object value = animation.getAnimatedValue();
                    pulse = value instanceof Float ? (Float) value : 0f;
                    invalidateSelf();
                }
            });
            animator.start();
        }

        private void stopPulse() {
            if (animator != null) {
                animator.cancel();
                animator.removeAllUpdateListeners();
                animator = null;
            }
            pulse = 0f;
        }

        @Override
        public boolean isStateful() {
            return true;
        }

        @Override
        protected boolean onStateChange(int[] state) {
            boolean nowPressed = false;
            if (state != null) {
                for (int item : state) {
                    if (item == android.R.attr.state_pressed) {
                        nowPressed = true;
                        break;
                    }
                }
            }
            if (nowPressed != pressed) {
                pressed = nowPressed;
                invalidateSelf();
                return true;
            }
            return false;
        }

        @Override
        public void draw(Canvas canvas) {
            Rect bounds = getBounds();
            if (canvas == null || bounds == null) return;
            float width = bounds.width();
            float height = bounds.height();
            if (width <= fillInsetPx * 2f || height <= fillInsetPx * 2f) return;

            fillRect.set(bounds.left + fillInsetPx, bounds.top + fillInsetPx,
                    bounds.right - fillInsetPx, bounds.bottom - fillInsetPx);
            fillPaint.setColor(selected ? selectedFillColor : fillColor);
            fillPaint.setAlpha(pressed ? Math.round(alpha * 0.82f) : alpha);
            canvas.drawRoundRect(fillRect, radiusPx, radiusPx, fillPaint);

            strokePaint.setColor(selected ? selectedStrokeColor : strokeColor);
            strokePaint.setStrokeWidth(selected ? selectedStrokePx : strokePx);
            strokePaint.setAlpha(alpha);
            canvas.drawRoundRect(fillRect, radiusPx, radiusPx, strokePaint);

            if (highlighted || selected) {
                if (width > ringInsetPx * 2f && height > ringInsetPx * 2f) {
                    ringRect.set(bounds.left + ringInsetPx, bounds.top + ringInsetPx,
                            bounds.right - ringInsetPx, bounds.bottom - ringInsetPx);
                    float outerRadius = radiusPx + (fillInsetPx - ringInsetPx);
                    ringPaint.setColor(ringColor);
                    ringPaint.setStrokeWidth(highlighted
                            ? ringWidthPx + ringGrowthPx * pulse
                            : selectedStrokePx);
                    float ringAlpha = highlighted ? (0.38f + 0.50f * pulse) : 0.82f;
                    ringPaint.setAlpha(Math.round(alpha * ringAlpha));
                    canvas.drawRoundRect(ringRect, outerRadius, outerRadius, ringPaint);
                }
            }
        }

        @Override
        public void setAlpha(int value) {
            alpha = Math.max(0, Math.min(255, value));
            invalidateSelf();
        }

        @Override
        public int getAlpha() {
            return alpha;
        }

        @Override
        public void setColorFilter(ColorFilter colorFilter) {
            fillPaint.setColorFilter(colorFilter);
            strokePaint.setColorFilter(colorFilter);
            ringPaint.setColorFilter(colorFilter);
            invalidateSelf();
        }

        @Override
        public int getOpacity() {
            return PixelFormat.TRANSLUCENT;
        }
    }

    /** 原创 Canvas 线条小图标：循环同步箭头与示例包裹盒，随主题色与文字色绘制。 */
    private static final class GlyphView extends View {
        static final int SYNC = 0;
        static final int BOX = 1;

        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final int type;
        private int color;

        GlyphView(Context context, int type, int color) {
            super(context);
            this.type = type;
            this.color = color;
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeCap(Paint.Cap.ROUND);
            paint.setStrokeJoin(Paint.Join.ROUND);
            paint.setColor(color);
            setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            float width = getWidth();
            float height = getHeight();
            float size = Math.min(width, height);
            if (size <= 0f) return;
            float scale = size / 24f;
            canvas.save();
            canvas.translate((width - size) * 0.5f, (height - size) * 0.5f);
            canvas.scale(scale, scale);
            paint.setColor(color);
            paint.setStrokeWidth(2.0f);
            if (type == SYNC) {
                drawSync(canvas);
            } else {
                drawBox(canvas);
            }
            canvas.restore();
        }

        private void drawSync(Canvas canvas) {
            RectF oval = new RectF(5f, 5f, 19f, 19f);
            drawArcArrow(canvas, oval, 200f, 110f);
            drawArcArrow(canvas, oval, 20f, 110f);
        }

        private void drawArcArrow(Canvas canvas, RectF oval, float startAngle, float sweepAngle) {
            canvas.drawArc(oval, startAngle, sweepAngle, false, paint);
            double end = Math.toRadians(startAngle + sweepAngle);
            float cx = oval.centerX();
            float cy = oval.centerY();
            float radius = oval.width() * 0.5f;
            float ex = cx + radius * (float) Math.cos(end);
            float ey = cy + radius * (float) Math.sin(end);
            float dx = -(float) Math.sin(end);
            float dy = (float) Math.cos(end);
            float nx = -dy;
            float ny = dx;
            float head = 3.2f;
            float wing = 2.4f;
            Path arrow = new Path();
            arrow.moveTo(ex - dx * head + nx * wing, ey - dy * head + ny * wing);
            arrow.lineTo(ex + dx * 1.1f, ey + dy * 1.1f);
            arrow.lineTo(ex - dx * head - nx * wing, ey - dy * head - ny * wing);
            canvas.drawPath(arrow, paint);
        }

        private void drawBox(Canvas canvas) {
            Path box = new Path();
            box.moveTo(12f, 3.4f);
            box.lineTo(20.2f, 7.6f);
            box.lineTo(20.2f, 16.4f);
            box.lineTo(12f, 20.6f);
            box.lineTo(3.8f, 16.4f);
            box.lineTo(3.8f, 7.6f);
            box.close();
            canvas.drawPath(box, paint);
            canvas.drawLine(3.8f, 7.6f, 12f, 11.8f, paint);
            canvas.drawLine(20.2f, 7.6f, 12f, 11.8f, paint);
            canvas.drawLine(12f, 11.8f, 12f, 20.6f, paint);
        }
    }

    /** 四点进度：当前步为强调色实心圆，其余为低对比底圆加描边。 */
    private static final class StepDotsView extends View {
        private final HomeTheme.Colors colors;
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private int current;

        StepDotsView(Context context, HomeTheme.Colors colors) {
            super(context);
            this.colors = colors;
            setContentDescription(stepDescription(0));
        }

        void setCurrent(int step) {
            int safe = Math.max(0, Math.min(STEP_COUNT - 1, step));
            if (safe == current) return;
            current = safe;
            setContentDescription(stepDescription(current));
            invalidate();
        }

        @Override
        protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
            int width = resolveSize(dp(getContext(), 72), widthMeasureSpec);
            int height = resolveSize(dp(getContext(), 22), heightMeasureSpec);
            setMeasuredDimension(width, height);
        }

        @Override
        protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            float centerX = getWidth() / 2f;
            float centerY = getHeight() / 2f;
            float spacing = dpF(getContext(), 16f);
            float startX = centerX - spacing * (STEP_COUNT - 1) / 2f;
            float activeRadius = dpF(getContext(), 5f);
            float idleRadius = dpF(getContext(), 3.5f);
            float strokeWidth = dpF(getContext(), 1f);
            for (int i = 0; i < STEP_COUNT; i++) {
                float x = startX + spacing * i;
                if (i == current) {
                    paint.setStyle(Paint.Style.FILL);
                    paint.setColor(colors.accent);
                    canvas.drawCircle(x, centerY, activeRadius, paint);
                } else {
                    paint.setStyle(Paint.Style.FILL);
                    paint.setColor(colors.track);
                    canvas.drawCircle(x, centerY, idleRadius, paint);
                    paint.setStyle(Paint.Style.STROKE);
                    paint.setStrokeWidth(strokeWidth);
                    paint.setColor(colors.border);
                    canvas.drawCircle(x, centerY, idleRadius, paint);
                }
            }
        }
    }
}
