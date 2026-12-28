package cn.qiqu.pilot;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.TextUtils;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.widget.BaseAdapter;
import android.widget.Button;
import android.widget.Checkable;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ListAdapter;
import android.widget.ListView;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.CharBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CharsetEncoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * 原生模块管理界面：主界面与设置均可直接打开（无需开发者模式），非同步时可操作。
 * 保留三站 v1 本地覆盖管理，并增量接入外部 v2 模块、8 个外部槽位与 8 个内置副账号的
 * 启停/登录/同步/导出/删除；只通过 ModuleStore/ExtraStore/BuiltinSlotStore 读写私有配置。
 */
final class ModuleManager {

    private static final int REQ_IMPORT_FILE = 4201;
    private static final int REQ_EXPORT_FILE = 4202;
    private static final int REQ_SLOT_LOGIN = 4211;
    private static final int REQ_SLOT_SYNC = 4212;
    private static final int REQ_SLOT_WIPE = 4213;
    private static final int MAX_CONFIG_BYTES = 64 * 1024;
    private static final String STATE_OPEN = "qiqu.mm.open";
    private static final String STATE_PENDING_REQ = "qiqu.mm.pendingReq";
    private static final String STATE_EXPORT_KIND = "qiqu.mm.exportKind";
    private static final String STATE_EXPORT_ID = "qiqu.mm.exportId";
    private static final String STATE_EXPORT_SLOT = "qiqu.mm.exportSlot";
    private static final String STATE_SLOT_KIND = "qiqu.mm.slotKind";
    private static final String STATE_SLOT_NUM = "qiqu.mm.slotNum";
    private static final String STATE_SLOT_SYNC = "qiqu.mm.slotSync";
    private static final int EXPORT_KIND_NONE = 0;
    private static final int EXPORT_KIND_BUILTIN = 1;
    private static final int EXPORT_KIND_EXTERNAL = 2;
    private static final String[] MODULE_IDS = {"taobao", "jd", "pdd"};
    private static final String[] MODULE_LABELS = {"淘宝", "京东", "拼多多"};

    private final MainActivity activity;
    private final HomeTheme.Colors colors;
    private AlertDialog dialog;
    private AlertDialog activeSubDialog;
    private boolean officialCheckInFlight;
    private long officialCheckToken;
    private LinearLayout cardsContainer;
    private FrameLayout embeddedHost;
    private boolean embedded;
    private String pendingExportRaw;
    private int pendingRequestCode = 0;
    private int pendingExportKind = EXPORT_KIND_NONE;
    private String pendingExportId = "";
    private int pendingExportSlot = 0;
    private SlotLauncher.SlotTarget pendingSlotTarget;
    private int pendingSlotKind = 0;
    private int pendingSlotNum = 0;
    private boolean pendingSlotSync;
    private Runnable pendingResumeAction;
    private final Map<String, String> slotStatus = new HashMap<String, String>();

    private static final class ImportReadResult {
        final String raw;
        final String error;

        ImportReadResult(String raw, String error) {
            this.raw = raw;
            this.error = error;
        }
    }

    private static final class OfficialModuleChoice {
        final OfficialUpdates.ModuleUpdate update;
        final String label;
        final String status;
        final String confirmDetail;
        final boolean needsWrite;
        final boolean touchesLocal;
        final boolean removed;

        OfficialModuleChoice(OfficialUpdates.ModuleUpdate update, String label, String status,
                             String confirmDetail, boolean needsWrite,
                             boolean touchesLocal, boolean removed) {
            this.update = update;
            this.label = label;
            this.status = status;
            this.confirmDetail = confirmDetail;
            this.needsWrite = needsWrite;
            this.touchesLocal = touchesLocal;
            this.removed = removed;
        }
    }

    /** 多选列表适配器：不可写项禁用，确保无法勾选。 */
    private static final class OfficialChoiceAdapter extends BaseAdapter {
        private final ListAdapter delegate;
        private final List<OfficialModuleChoice> choices;

        OfficialChoiceAdapter(ListAdapter delegate, List<OfficialModuleChoice> choices) {
            this.delegate = delegate;
            this.choices = choices;
        }

        @Override
        public int getCount() {
            return delegate.getCount();
        }

        @Override
        public Object getItem(int position) {
            return delegate.getItem(position);
        }

        @Override
        public long getItemId(int position) {
            return delegate.getItemId(position);
        }

        @Override
        public boolean hasStableIds() {
            return delegate.hasStableIds();
        }

        @Override
        public int getViewTypeCount() {
            return Math.max(1, delegate.getViewTypeCount());
        }

        @Override
        public int getItemViewType(int position) {
            return delegate.getItemViewType(position);
        }

        @Override
        public boolean isEmpty() {
            return delegate.isEmpty();
        }

        @Override
        public boolean areAllItemsEnabled() {
            for (int i = 0; i < choices.size(); i++) {
                if (!choices.get(i).needsWrite) return false;
            }
            return true;
        }

        @Override
        public boolean isEnabled(int position) {
            return position >= 0 && position < choices.size()
                && choices.get(position).needsWrite;
        }

        @Override
        public View getView(int position, View convertView, ViewGroup parent) {
            View row = delegate.getView(position, convertView, parent);
            if (row != null) {
                boolean enabled = isEnabled(position);
                row.setEnabled(enabled);
                row.setAlpha(enabled ? 1f : 0.45f);
                if (!enabled && row instanceof Checkable) {
                    ((Checkable) row).setChecked(false);
                }
            }
            return row;
        }
    }

    ModuleManager(MainActivity activity) {
        this.activity = activity;
        HomeTheme.Colors resolved = activity != null ? activity.currentHomeColors() : null;
        this.colors = resolved != null ? resolved
            : HomeTheme.colorsFor(HomeTheme.THEME_DEFAULT, false);
    }

    static boolean isHandledRequestCode(int requestCode) {
        return requestCode == REQ_IMPORT_FILE || requestCode == REQ_EXPORT_FILE
            || requestCode == REQ_SLOT_LOGIN || requestCode == REQ_SLOT_SYNC
            || requestCode == REQ_SLOT_WIPE;
    }

    static boolean shouldRestoreFromState(Bundle state) {
        if (state == null) return false;
        return state.getBoolean(STATE_OPEN, false)
            || isHandledRequestCode(state.getInt(STATE_PENDING_REQ, 0));
    }

    boolean isEmbeddedAttached() {
        return embedded && embeddedHost != null && cardsContainer != null
            && embeddedHost.getChildCount() > 0;
    }

    void refreshEmbeddedCards() {
        if (isEmbeddedAttached()) refreshCards();
    }

    boolean hasPendingRequest() {
        return isHandledRequestCode(pendingRequestCode);
    }

    boolean hasPendingResumeAction() {
        return pendingResumeAction != null;
    }

    boolean shouldRestoreAfterRecreate() {
        return (dialog != null && dialog.isShowing()) || isEmbeddedAttached()
            || isHandledRequestCode(pendingRequestCode);
    }

    /** 仅保存非敏感的界面/请求路由元数据，严禁写入配置原文、URI、文件名或账号摘要。 */
    void saveInstanceState(Bundle outState) {
        if (outState == null || !shouldRestoreAfterRecreate()) return;
        outState.putBoolean(STATE_OPEN, true);
        int req = isHandledRequestCode(pendingRequestCode) ? pendingRequestCode : 0;
        outState.putInt(STATE_PENDING_REQ, req);
        if (req == REQ_EXPORT_FILE) {
            if (pendingExportKind == EXPORT_KIND_BUILTIN && labelForId(pendingExportId) != null) {
                outState.putInt(STATE_EXPORT_KIND, EXPORT_KIND_BUILTIN);
                outState.putString(STATE_EXPORT_ID, pendingExportId);
            } else if (pendingExportKind == EXPORT_KIND_EXTERNAL && pendingExportSlot >= 1 && pendingExportSlot <= 8) {
                outState.putInt(STATE_EXPORT_KIND, EXPORT_KIND_EXTERNAL);
                outState.putInt(STATE_EXPORT_SLOT, pendingExportSlot);
            }
        } else if (req == REQ_SLOT_LOGIN || req == REQ_SLOT_SYNC) {
            if ((pendingSlotKind == SlotLauncher.KIND_EXTERNAL || pendingSlotKind == SlotLauncher.KIND_BUILTIN)
                && pendingSlotNum >= 1 && pendingSlotNum <= 8) {
                outState.putInt(STATE_SLOT_KIND, pendingSlotKind);
                outState.putInt(STATE_SLOT_NUM, pendingSlotNum);
                outState.putBoolean(STATE_SLOT_SYNC, pendingSlotSync);
            }
        }
    }

    void restoreInstanceState(Bundle savedInstanceState) {
        if (savedInstanceState == null) return;
        int req = savedInstanceState.getInt(STATE_PENDING_REQ, 0);
        pendingRequestCode = isHandledRequestCode(req) ? req : 0;
        pendingExportKind = EXPORT_KIND_NONE;
        pendingExportId = "";
        pendingExportSlot = 0;
        pendingSlotTarget = null;
        pendingSlotKind = 0;
        pendingSlotNum = 0;
        pendingSlotSync = false;
        if (pendingRequestCode == REQ_EXPORT_FILE) {
            int kind = savedInstanceState.getInt(STATE_EXPORT_KIND, EXPORT_KIND_NONE);
            if (kind == EXPORT_KIND_BUILTIN) {
                String id = savedInstanceState.getString(STATE_EXPORT_ID, "");
                if (labelForId(id) != null) {
                    pendingExportKind = EXPORT_KIND_BUILTIN;
                    pendingExportId = id;
                }
            } else if (kind == EXPORT_KIND_EXTERNAL) {
                int slot = savedInstanceState.getInt(STATE_EXPORT_SLOT, 0);
                if (slot >= 1 && slot <= 8) {
                    pendingExportKind = EXPORT_KIND_EXTERNAL;
                    pendingExportSlot = slot;
                }
            }
        } else if (pendingRequestCode == REQ_SLOT_LOGIN || pendingRequestCode == REQ_SLOT_SYNC) {
            int kind = savedInstanceState.getInt(STATE_SLOT_KIND, 0);
            int slot = savedInstanceState.getInt(STATE_SLOT_NUM, 0);
            boolean sync = savedInstanceState.getBoolean(STATE_SLOT_SYNC, pendingRequestCode == REQ_SLOT_SYNC);
            if ((kind == SlotLauncher.KIND_EXTERNAL || kind == SlotLauncher.KIND_BUILTIN) && slot >= 1 && slot <= 8) {
                pendingSlotKind = kind;
                pendingSlotNum = slot;
                pendingSlotSync = sync;
                pendingSlotTarget = rebuildSlotTarget(kind, slot);
            }
        }
    }

    void ensureShowing() {
        if (activity != null && activity.isSpreadLayoutActive()) {
            activity.ensureSpreadModuleManagerEmbedded(this);
            return;
        }
        if (isEmbeddedAttached()) {
            refreshCards();
            return;
        }
        if (dialog != null && dialog.isShowing()) {
            refreshCards();
            return;
        }
        show();
    }

    void flushPendingResumeAction() {
        Runnable action = pendingResumeAction;
        pendingResumeAction = null;
        if (action != null && ensureEditable()) {
            action.run();
        }
    }

    void clearPendingResumeAction() {
        pendingResumeAction = null;
    }

    private void dispatchWhenResumed(Runnable action) {
        if (action == null) return;
        if (activity != null && activity.isActivityResumed()) {
            ensureShowing();
            action.run();
        } else if (activity != null) {
            pendingResumeAction = action;
            activity.requestModuleManagerResume();
        }
    }

    private void trackSubDialog(final AlertDialog sub) {
        if (sub == null) return;
        if (activeSubDialog != null && activeSubDialog != sub) {
            try { activeSubDialog.dismiss(); } catch (Throwable ignored) { /* ignore */ }
        }
        activeSubDialog = sub;
        sub.setOnDismissListener(new DialogInterface.OnDismissListener() {
            @Override
            public void onDismiss(DialogInterface dialogInterface) {
                if (activeSubDialog == sub) {
                    activeSubDialog = null;
                }
            }
        });
    }

    private SlotLauncher.SlotTarget rebuildSlotTarget(int kind, int slot) {
        if (slot < 1 || slot > 8) return null;
        Context ctx = appContext();
        if (ctx == null) return null;
        if (kind == SlotLauncher.KIND_EXTERNAL) {
            return SlotLauncher.externalTarget(ctx, slot);
        }
        if (kind == SlotLauncher.KIND_BUILTIN) {
            return SlotLauncher.builtinTarget(ctx, slot);
        }
        return null;
    }

    void show() {
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) return;
        if (activity.isSpreadLayoutActive()) {
            activity.ensureSpreadModuleManagerEmbedded(this);
            return;
        }
        if (!activity.isModuleEditingAllowed()) {
            toast("同步进行中，暂不能修改模块配置。");
            return;
        }
        if (dialog != null && dialog.isShowing()) {
            refreshCards();
            return;
        }
        embedded = false;
        embeddedHost = null;
        LinearLayout panel = buildPanel(false);
        ScrollView scroll = new ScrollView(activity);
        scroll.addView(panel, new ScrollView.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        final AlertDialog created = new AlertDialog.Builder(activity,
            colors.night ? android.R.style.Theme_Material_Dialog_Alert
                : android.R.style.Theme_Material_Light_Dialog_Alert)
            .setView(scroll)
            .setPositiveButton("关闭", null)
            .create();
        created.setOnDismissListener(new DialogInterface.OnDismissListener() {
            @Override
            public void onDismiss(DialogInterface dialogInterface) {
                invalidateOfficialCheckCallbacks();
                if (dialog == created) {
                    dialog = null;
                    cardsContainer = null;
                    if (activity != null) activity.refreshHomeModulesUi();
                }
            }
        });
        dialog = created;
        refreshCards();
        created.show();
        styleDialogButtons(created, false);
        Window window = created.getWindow();
        if (window != null) {
            DisplayMetrics dm = activity.getResources().getDisplayMetrics();
            int width = Math.min(dp(720), Math.max(dp(220), dm.widthPixels - dp(24)));
            int height = Math.min(dp(760), Math.max(dp(200), dm.heightPixels - dp(80)));
            window.setLayout(width, height);
        }
    }

    /** 分散型第二页：把同一套模块管理面板内嵌到页面宿主，不创建弹窗。 */
    void attachEmbedded(FrameLayout host) {
        if (activity == null || host == null || activity.isFinishing() || activity.isDestroyed()) return;
        if (isEmbeddedAttached() && embeddedHost == host) {
            refreshCards();
            return;
        }
        if (dialog != null) {
            try { dialog.dismiss(); } catch (Throwable ignored) { /* ignore */ }
            dialog = null;
        }
        if (embeddedHost != null && embeddedHost != host) {
            try { embeddedHost.removeAllViews(); } catch (Throwable ignored) { /* ignore */ }
        }
        host.removeAllViews();
        embedded = true;
        embeddedHost = host;
        LinearLayout panel = buildPanel(true);
        ScrollView scroll = new ScrollView(activity);
        scroll.setFillViewport(true);
        scroll.setVerticalScrollBarEnabled(false);
        scroll.setHorizontalScrollBarEnabled(false);
        scroll.addView(panel, new ScrollView.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        host.addView(scroll, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        refreshCards();
    }

    private LinearLayout buildPanel(boolean inline) {
        LinearLayout panel = new LinearLayout(activity);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setBackgroundColor(inline ? Color.TRANSPARENT : colors.background);
        panel.setPadding(dp(16), dp(16), dp(16), dp(16));

        LinearLayout titleRow = new LinearLayout(activity);
        titleRow.setOrientation(LinearLayout.HORIZONTAL);
        titleRow.setGravity(Gravity.CENTER_VERTICAL);

        TextView title = new TextView(activity);
        title.setText("模块管理");
        title.setTextSize(21f);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setTextColor(colors.text);
        title.setSingleLine(true);
        title.setEllipsize(TextUtils.TruncateAt.END);
        titleRow.addView(title, new LinearLayout.LayoutParams(
            0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        Button officialModules = makeButton("官方模块", 12f);
        styleButton(officialModules, colors.accentSoft, colors.accent, colors.accentSoft);
        officialModules.setPadding(dp(12), 0, dp(12), 0);
        officialModules.setContentDescription("官方模块：检查更新或恢复内置模块");
        officialModules.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                showOfficialModulesDialog();
            }
        });
        LinearLayout.LayoutParams officialLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, dp(34));
        officialLp.leftMargin = dp(8);
        titleRow.addView(officialModules, officialLp);
        panel.addView(titleRow, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        LinearLayout safetyCard = new LinearLayout(activity);
        safetyCard.setOrientation(LinearLayout.VERTICAL);
        safetyCard.setBackground(roundedBg(colors.warnSoft, dp(12), colors.warn, dp(1)));
        safetyCard.setPadding(dp(12), dp(10), dp(12), dp(10));
        TextView safetyNote = new TextView(activity);
        safetyNote.setText("官方模块可保证安全性，非官方模块不保证其安全性，请仔细斟酌后启用，避免个人财产遭受损失。");
        safetyNote.setTextSize(12.5f);
        safetyNote.setTypeface(Typeface.DEFAULT_BOLD);
        safetyNote.setTextColor(colors.text);
        safetyNote.setLineSpacing(dp(2), 1f);
        safetyCard.addView(safetyNote, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        LinearLayout.LayoutParams safetyLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        safetyLp.topMargin = dp(10);
        panel.addView(safetyCard, safetyLp);

        TextView importTitle = new TextView(activity);
        importTitle.setText("导入配置");
        importTitle.setTextSize(13.5f);
        importTitle.setTypeface(Typeface.DEFAULT_BOLD);
        importTitle.setTextColor(colors.text);
        LinearLayout.LayoutParams importTitleLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        importTitleLp.topMargin = dp(16);
        panel.addView(importTitle, importTitleLp);

        Button importFile = makeButton("从文件导入", 13f);
        styleButton(importFile, colors.primaryButtonBg, colors.primaryButtonText, colors.primaryButtonBg);
        importFile.setContentDescription("从系统文件导入模块配置");
        importFile.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                startImportFromFile();
            }
        });
        Button importClipboard = makeButton("从剪贴板导入", 13f);
        styleButton(importClipboard, colors.accentSoft, colors.accent, colors.accentSoft);
        importClipboard.setContentDescription("从剪贴板导入模块配置文本");
        importClipboard.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                startImportFromClipboard();
            }
        });
        addButtonRow(panel, new Button[]{importFile, importClipboard}, 44);

        TextView modulesTitle = new TextView(activity);
        modulesTitle.setText("模块列表");
        modulesTitle.setTextSize(13.5f);
        modulesTitle.setTypeface(Typeface.DEFAULT_BOLD);
        modulesTitle.setTextColor(colors.text);
        LinearLayout.LayoutParams modulesTitleLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        modulesTitleLp.topMargin = dp(18);
        panel.addView(modulesTitle, modulesTitleLp);

        cardsContainer = new LinearLayout(activity);
        cardsContainer.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams cardsLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        cardsLp.topMargin = dp(4);
        panel.addView(cardsContainer, cardsLp);

        TextView devNoteTitle = new TextView(activity);
        devNoteTitle.setText("给模块开发者的话");
        devNoteTitle.setTextSize(13.5f);
        devNoteTitle.setTypeface(Typeface.DEFAULT_BOLD);
        devNoteTitle.setTextColor(colors.text);
        LinearLayout.LayoutParams devTitleLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        devTitleLp.topMargin = dp(20);
        panel.addView(devNoteTitle, devTitleLp);

        LinearLayout devNoteCard = new LinearLayout(activity);
        devNoteCard.setOrientation(LinearLayout.VERTICAL);
        devNoteCard.setBackground(roundedBg(colors.card, dp(12), colors.border, dp(1)));
        devNoteCard.setPadding(dp(12), dp(10), dp(12), dp(10));
        TextView devNote = new TextView(activity);
        devNote.setText("全部模块采用统一的导入、导出、启停与删除操作；每个新增实例使用独立登录存储，互不串号。\n"
            + "导入与已有模块相同的配置时，可选择「更新已有规则」（保留登录）或「作为新模块导入」（使用独立空白登录存储，保留现有规则不覆盖）。\n"
            + "安全边界：仅允许声明式 JSON（UTF-8 ≤ 64 KiB），严格校验域名、只读动作标签、选择器与脱敏规则；停用仅跳过一键同步，不清除登录。\n"
            + "官方签名校验：官方模块须通过内置 ECDSA P-256（SHA256withECDSA）公钥验签（v2 外部模块使用顶层 officialSig 字段），未通过验签或本地修改过的规则均视为非官方模块。");
        devNote.setTextSize(12f);
        devNote.setTextColor(colors.secondary);
        devNote.setLineSpacing(dp(2), 1f);
        devNoteCard.addView(devNote, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        LinearLayout.LayoutParams devNoteLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        devNoteLp.topMargin = dp(8);
        panel.addView(devNoteCard, devNoteLp);

        return panel;
    }

    private void showRestoreOfficialDialog() {
        if (!ensureEditable()) return;
        final List<String> removedIds = new ArrayList<String>();
        final List<String> removedLabels = new ArrayList<String>();
        for (int i = 0; i < MODULE_IDS.length; i++) {
            String id = MODULE_IDS[i];
            if (!ModuleStore.isMainModuleActive(appContext(), id)) {
                removedIds.add(id);
                removedLabels.add(MODULE_LABELS[i]);
            }
        }
        if (removedIds.isEmpty()) {
            toast("内置模块均已添加");
            return;
        }
        AlertDialog restore = new AlertDialog.Builder(activity,
            colors.night ? android.R.style.Theme_Material_Dialog_Alert
                : android.R.style.Theme_Material_Light_Dialog_Alert)
            .setTitle("恢复内置模块")
            .setItems(removedLabels.toArray(new CharSequence[removedLabels.size()]),
                new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialogInterface, int which) {
                        restoreMainModule(removedIds.get(which), removedLabels.get(which));
                    }
                })
            .setNegativeButton("取消", null)
            .create();
        trackSubDialog(restore);
        restore.show();
        styleDialogButtons(restore, false);
    }

    private void showOfficialModulesDialog() {
        if (!ensureEditable()) return;
        AlertDialog chooser = new AlertDialog.Builder(activity,
            colors.night ? android.R.style.Theme_Material_Dialog_Alert
                : android.R.style.Theme_Material_Light_Dialog_Alert)
            .setTitle("官方模块")
            .setItems(new CharSequence[]{"检查更新", "恢复内置模块"},
                new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialogInterface, int which) {
                        if (which == 0) {
                            startOfficialUpdateCheck();
                        } else if (which == 1) {
                            showRestoreOfficialDialog();
                        }
                    }
                })
            .setNegativeButton("取消", null)
            .create();
        trackSubDialog(chooser);
        chooser.show();
        styleDialogButtons(chooser, false);
    }

    private void startOfficialUpdateCheck() {
        if (!ensureEditable()) return;
        if (officialCheckInFlight) {
            toast("正在检查官方模块更新，请稍候。");
            return;
        }
        officialCheckInFlight = true;
        final long token = ++officialCheckToken;
        final MainActivity host = activity;
        final Context app = appContext();
        toast("正在检查官方模块更新…");
        Thread worker = new Thread(new Runnable() {
            @Override
            public void run() {
                OfficialUpdates.Catalog verifiedCatalog = null;
                String failure = null;
                try {
                    byte[] catalogBytes = OfficialCatalogClient.fetchCatalogBytes();
                    verifiedCatalog = OfficialUpdates.verifyCatalog(app, catalogBytes);
                } catch (OfficialUpdates.UpdateException e) {
                    String message = e.getMessage();
                    failure = message == null || message.isEmpty()
                        ? "检查更新失败，请稍后重试。" : message;
                } catch (IOException e) {
                    failure = "网络连接失败，请稍后重试。";
                } catch (RuntimeException e) {
                    failure = "检查更新失败，请稍后重试。";
                }
                final OfficialUpdates.Catalog result = verifiedCatalog;
                final String error = failure;
                if (host == null) return;
                host.runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        officialCheckInFlight = false;
                        if (token != officialCheckToken) return;
                        if (!ensureEditable()) return;
                        if (result == null) {
                            toast(error == null || error.isEmpty()
                                ? "检查更新失败，请稍后重试。" : error);
                            return;
                        }
                        showOfficialUpdateDialog(result);
                    }
                });
            }
        }, "qiqu-official-catalog-check");
        worker.start();
    }

    private void showOfficialUpdateDialog(final OfficialUpdates.Catalog catalog) {
        if (!ensureEditable() || catalog == null) return;
        final Context app = appContext();
        final List<OfficialModuleChoice> choices = new ArrayList<OfficialModuleChoice>();
        final CharSequence[] items = new CharSequence[MODULE_IDS.length];
        int writableCount = 0;
        for (int i = 0; i < MODULE_IDS.length; i++) {
            String id = MODULE_IDS[i];
            String label = MODULE_LABELS[i];
            OfficialUpdates.ModuleUpdate update = catalog.module(id);
            if (update == null) {
                toast("更新目录缺少模块信息。");
                return;
            }
            OfficialModuleChoice choice = classifyOfficialChoice(app, id, label, update);
            if (choice == null) {
                toast("读取模块状态失败，暂时无法更新。");
                return;
            }
            choices.add(choice);
            items[i] = label + " · " + choice.status;
            if (choice.needsWrite) writableCount++;
        }
        final boolean[] checked = writableCount > 0 ? new boolean[choices.size()] : null;
        AlertDialog.Builder builder = new AlertDialog.Builder(activity,
            colors.night ? android.R.style.Theme_Material_Dialog_Alert
                : android.R.style.Theme_Material_Light_Dialog_Alert)
            .setTitle("官方更新 · 发布版 r" + catalog.revision);
        if (writableCount == 0) {
            builder.setItems(items, null)
                .setPositiveButton("知道了", null);
        } else {
            builder.setMultiChoiceItems(items, checked, new DialogInterface.OnMultiChoiceClickListener() {
                    @Override
                    public void onClick(DialogInterface dialogInterface, int which, boolean isChecked) {
                        if (which < 0 || which >= choices.size()) return;
                        OfficialModuleChoice choice = choices.get(which);
                        if (!choice.needsWrite) {
                            checked[which] = false;
                            if (dialogInterface instanceof AlertDialog) {
                                ListView listView = ((AlertDialog) dialogInterface).getListView();
                                if (listView != null) {
                                    listView.setItemChecked(which, false);
                                }
                            }
                            return;
                        }
                        checked[which] = isChecked;
                    }
                })
                .setNegativeButton("取消", null)
                .setPositiveButton("下一步", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialogInterface, int which) {
                        List<OfficialModuleChoice> selected = new ArrayList<OfficialModuleChoice>();
                        boolean selectedNoWrite = false;
                        for (int i = 0; i < choices.size(); i++) {
                            if (!checked[i]) continue;
                            OfficialModuleChoice choice = choices.get(i);
                            if (choice.needsWrite) {
                                selected.add(choice);
                            } else {
                                selectedNoWrite = true;
                            }
                        }
                        if (selected.isEmpty()) {
                            toast(selectedNoWrite ? "所选模块无需写入。" : "请先选择要处理的模块。");
                            return;
                        }
                        showOfficialUpdateConfirm(catalog, selected);
                    }
                });
        }
        AlertDialog updateDialog = builder.create();
        trackSubDialog(updateDialog);
        updateDialog.show();
        if (writableCount > 0) {
            ListView listView = updateDialog.getListView();
            if (listView != null) {
                ListAdapter baseAdapter = listView.getAdapter();
                if (baseAdapter != null) {
                    listView.setAdapter(new OfficialChoiceAdapter(baseAdapter, choices));
                }
                for (int i = 0; i < choices.size(); i++) {
                    if (!choices.get(i).needsWrite) {
                        listView.setItemChecked(i, false);
                    }
                }
            }
        }
        styleDialogButtons(updateDialog, false);
    }

    private OfficialModuleChoice classifyOfficialChoice(Context app, String id, String label,
                                                       OfficialUpdates.ModuleUpdate update) {
        if (app == null || update == null) return null;
        try {
            boolean mainActive = ModuleStore.isMainModuleActive(app, id);
            JSONObject local = ModuleStore.local(app, id);
            boolean hasLocal = local != null;
            boolean localEnabled = hasLocal && ModuleStore.enabled(app, id);
            JSONObject builtin = ModuleStore.builtin(app, id);
            JSONObject effective = ModuleStore.effective(app, id);
            if (effective == null) effective = localEnabled ? local : builtin;
            JSONObject target = update.normalized;
            boolean sameEffective = sameJsonConfig(effective, target);
            boolean sameLocal = hasLocal && sameJsonConfig(local, target);
            boolean localCustom = hasLocal && !sameJsonConfig(local, builtin);
            String localTag = localCustom ? "本地自定义" : "本地配置";
            if (!mainActive) {
                String detail = hasLocal
                    ? "恢复并启用官方最新版，替换已有" + localTag + "（原配置将被覆盖）"
                    : "恢复并启用官方最新版";
                return new OfficialModuleChoice(update, label, "可恢复",
                    detail, true, hasLocal, true);
            }
            if (hasLocal && !localEnabled) {
                if (sameEffective) {
                    String status = localCustom ? "本地自定义（保留）" : "已是最新";
                    String detail = localCustom
                        ? "保留已停用本地自定义，无需写入"
                        : "保留已停用本地配置，无需写入";
                    return new OfficialModuleChoice(update, label, status,
                        detail, false, false, false);
                }
                if (sameLocal) {
                    String status = localCustom ? "本地自定义（可启用）" : "本地配置（可启用）";
                    String detail = localCustom
                        ? "确认后启用已停用的本地自定义（规则已与官方最新版一致）"
                        : "确认后启用已停用的本地配置（规则已与官方最新版一致）";
                    return new OfficialModuleChoice(update, label, status,
                        detail, true, true, false);
                }
                String status = localCustom ? "本地自定义（可更新）" : "本地配置（可更新）";
                String detail = localCustom
                    ? "替换已停用的本地自定义为官方最新版并启用，原自定义将被覆盖"
                    : "替换已停用的本地配置为官方最新版并启用，原配置将被覆盖";
                return new OfficialModuleChoice(update, label, status,
                    detail, true, true, false);
            }
            if (hasLocal && localEnabled) {
                if (sameEffective) {
                    String detail = localCustom
                        ? "当前生效的本地自定义已是官方最新版，无需写入"
                        : "当前生效的本地配置已是官方最新版，无需写入";
                    return new OfficialModuleChoice(update, label, "已是最新",
                        detail, false, false, false);
                }
                String status = localCustom ? "本地自定义（可更新）" : "可更新";
                String detail = localCustom
                    ? "替换本地自定义为官方最新版并保持启用，原自定义将被覆盖"
                    : "替换本地配置为官方最新版并保持启用，原配置将被覆盖";
                return new OfficialModuleChoice(update, label, status,
                    detail, true, true, false);
            }
            if (sameEffective) {
                return new OfficialModuleChoice(update, label, "已是最新",
                    "内置配置已是官方最新版，无需写入", false, false, false);
            }
            return new OfficialModuleChoice(update, label, "可更新",
                "更新并启用官方最新版", true, false, false);
        } catch (RuntimeException e) {
            return null;
        }
    }

    private void showOfficialUpdateConfirm(final OfficialUpdates.Catalog catalog,
                                           final List<OfficialModuleChoice> selected) {
        if (!ensureEditable()) return;
        StringBuilder message = new StringBuilder();
        message.append("发布版号：r").append(catalog.revision).append("\n");
        message.append("将处理以下 ").append(selected.size()).append(" 项：\n");
        boolean touchesLocal = false;
        boolean restores = false;
        for (int i = 0; i < selected.size(); i++) {
            OfficialModuleChoice choice = selected.get(i);
            message.append("· ").append(choice.label).append("：")
                .append(choice.confirmDetail).append("\n");
            if (choice.touchesLocal) touchesLocal = true;
            if (choice.removed) restores = true;
        }
        message.append("重要：规则替换会影响同平台所有账号（主模块及同平台全部账号实例）。\n");
        if (touchesLocal) {
            message.append("风险：所选包含本地配置（含已停用或自定义）；确认后将用官方最新版替换并启用，原本地配置会被覆盖；取消则保持原样，不会改变停用状态。\n");
        }
        if (restores) {
            message.append("提示：已移除模块确认后将恢复并启用官方最新版。\n");
        }
        message.append("未选中的模块不会改动，不会自动启用或覆盖本地自定义/停用配置。\n");
        message.append("不会修改登录数据，不会操作副账号，也不会触发同步；失败项会回滚原状态。");
        AlertDialog confirm = new AlertDialog.Builder(activity,
            colors.night ? android.R.style.Theme_Material_Dialog_Alert
                : android.R.style.Theme_Material_Light_Dialog_Alert)
            .setTitle("确认更新官方模块")
            .setMessage(message.toString())
            .setNegativeButton("取消", null)
            .setPositiveButton("确认", new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface dialogInterface, int which) {
                    applyOfficialUpdates(selected);
                }
            })
            .create();
        trackSubDialog(confirm);
        confirm.show();
        styleDialogButtons(confirm, true);
    }

    private void applyOfficialUpdates(List<OfficialModuleChoice> selected) {
        if (!ensureEditable()) return;
        Context app = appContext();
        int successCount = 0;
        int failureCount = 0;
        String firstFailure = "";
        for (int i = 0; i < selected.size(); i++) {
            if (activity == null || activity.isFinishing() || activity.isDestroyed()) break;
            OfficialModuleChoice choice = selected.get(i);
            try {
                OfficialUpdates.installVerifiedModule(app, choice.update);
                successCount++;
            } catch (OfficialUpdates.UpdateException e) {
                failureCount++;
                String message = e.getMessage();
                if (firstFailure.isEmpty() && message != null && !message.isEmpty()) {
                    firstFailure = message;
                }
            } catch (RuntimeException e) {
                failureCount++;
                if (firstFailure.isEmpty()) {
                    firstFailure = "安装失败，已保留或回滚原状态";
                }
            }
        }
        if (activity != null && !activity.isFinishing() && !activity.isDestroyed()) {
            refreshCards();
            activity.refreshHomeModulesUi();
            if (failureCount == 0) {
                toast("已更新 " + successCount + " 个官方模块。");
            } else if (successCount == 0) {
                toast(firstFailure.isEmpty() ? "更新失败，原状态已保留。" : firstFailure);
            } else {
                toast("已更新 " + successCount + " 个，失败 " + failureCount
                    + " 个；失败项已保留原状态。");
            }
        }
    }

    private static boolean sameJsonConfig(JSONObject left, JSONObject right) {
        if (left == null || right == null) return left == right;
        try {
            return OfficialModuleVerifier.canonicalJson(left, true)
                .equals(OfficialModuleVerifier.canonicalJson(right, true));
        } catch (Throwable ignored) {
            return false;
        }
    }

    private void invalidateOfficialCheckCallbacks() {
        officialCheckToken++;
    }

    void dismiss() {
        invalidateOfficialCheckCallbacks();
        pendingResumeAction = null;
        pendingExportRaw = null;
        pendingExportKind = EXPORT_KIND_NONE;
        pendingExportId = "";
        pendingExportSlot = 0;
        pendingSlotTarget = null;
        pendingSlotKind = 0;
        pendingSlotNum = 0;
        pendingSlotSync = false;
        pendingRequestCode = 0;
        cardsContainer = null;
        if (activeSubDialog != null) {
            try { activeSubDialog.dismiss(); } catch (Throwable ignored) { /* ignore */ }
            activeSubDialog = null;
        }
        if (dialog != null) {
            try { dialog.dismiss(); } catch (Throwable ignored) { /* ignore */ }
            dialog = null;
        }
        if (embeddedHost != null) {
            try { embeddedHost.removeAllViews(); } catch (Throwable ignored) { /* ignore */ }
            embeddedHost = null;
        }
        embedded = false;
    }

    boolean onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_SLOT_WIPE) {
            pendingRequestCode = 0;
            dispatchWhenResumed(new Runnable() {
                @Override
                public void run() {
                    refreshCards();
                    if (activity != null) activity.refreshHomeModulesUi();
                }
            });
            return true;
        }
        if (requestCode == REQ_SLOT_LOGIN || requestCode == REQ_SLOT_SYNC) {
            pendingRequestCode = 0;
            SlotLauncher.SlotTarget target = pendingSlotTarget;
            int slotKind = pendingSlotKind;
            int slotNum = pendingSlotNum;
            final boolean sync = pendingSlotSync || requestCode == REQ_SLOT_SYNC;
            pendingSlotTarget = null;
            pendingSlotKind = 0;
            pendingSlotNum = 0;
            pendingSlotSync = false;
            if (target == null && slotNum >= 1 && slotNum <= 8) {
                target = rebuildSlotTarget(slotKind, slotNum);
            }
            final SlotLauncher.SlotTarget resolvedTarget = target;
            final String summary = SlotLauncher.getResultSummary(data);
            final boolean resultOk = resultCode == Activity.RESULT_OK;
            dispatchWhenResumed(new Runnable() {
                @Override
                public void run() {
                    if (resolvedTarget == null) {
                        refreshCards();
                        return;
                    }
                    String title = SlotLauncher.targetTitle(resolvedTarget);
                    if (sync) {
                        String status = summary;
                        if (status.isEmpty()) {
                            status = resultOk ? "失败（无返回摘要）" : "失败（已取消）";
                        }
                        slotStatus.put(slotKey(resolvedTarget), status);
                        if (activity != null) activity.onSlotStatusUpdated(slotKey(resolvedTarget), status);
                        refreshCards();
                        if (embedded && activity != null) activity.showSpreadHomeForSingleSync();
                        showSlotResultDialog(title + " · 同步结果", status);
                    } else {
                        if (!summary.isEmpty()) {
                            slotStatus.put(slotKey(resolvedTarget), summary);
                            if (activity != null) activity.onSlotStatusUpdated(slotKey(resolvedTarget), summary);
                            refreshCards();
                            showSlotResultDialog(title + " · 登录", summary);
                        } else {
                            refreshCards();
                            toast("已返回模块管理。");
                        }
                    }
                }
            });
            return true;
        }
        if (requestCode == REQ_IMPORT_FILE) {
            pendingRequestCode = 0;
            if (resultCode != Activity.RESULT_OK) {
                dispatchWhenResumed(new Runnable() {
                    @Override
                    public void run() {
                        // 取消选文件时仍留在模块管理界面。
                    }
                });
                return true;
            }
            Uri uri = data == null ? null : data.getData();
            final ImportReadResult readResult = readImportFromUri(uri);
            dispatchWhenResumed(new Runnable() {
                @Override
                public void run() {
                    if (readResult.error != null) {
                        toast(readResult.error);
                        return;
                    }
                    handleImportPreview(readResult.raw);
                }
            });
            return true;
        }
        if (requestCode == REQ_EXPORT_FILE) {
            pendingRequestCode = 0;
            String raw = pendingExportRaw;
            int exportKind = pendingExportKind;
            String exportId = pendingExportId;
            int exportSlot = pendingExportSlot;
            pendingExportRaw = null;
            pendingExportKind = EXPORT_KIND_NONE;
            pendingExportId = "";
            pendingExportSlot = 0;
            if (resultCode != Activity.RESULT_OK) {
                dispatchWhenResumed(new Runnable() {
                    @Override
                    public void run() {
                        // 取消保存时仍留在模块管理界面。
                    }
                });
                return true;
            }
            if (raw == null || raw.isEmpty()) {
                if (exportKind == EXPORT_KIND_BUILTIN && labelForId(exportId) != null) {
                    raw = buildExportJson(exportId);
                } else if (exportKind == EXPORT_KIND_EXTERNAL && exportSlot >= 1 && exportSlot <= 8) {
                    raw = buildExternalExportJson(exportSlot);
                }
            }
            Uri uri = data == null ? null : data.getData();
            final String exportMessage = writeExportToUriWithMessage(uri, raw);
            dispatchWhenResumed(new Runnable() {
                @Override
                public void run() {
                    toast(exportMessage);
                }
            });
            return true;
        }
        return false;
    }

    private void refreshCards() {
        if (cardsContainer == null || activity == null) return;
        cardsContainer.removeAllViews();
        int count = 0;
        ArrayList<Integer> removedMains = new ArrayList<Integer>();
        for (int i = 0; i < MODULE_IDS.length; i++) {
            if (ModuleStore.isMainModuleActive(appContext(), MODULE_IDS[i])) {
                View card = buildPlatformCard(MODULE_IDS[i], MODULE_LABELS[i]);
                addCardView(card, count > 0 ? dp(10) : 0);
                count++;
            } else {
                removedMains.add(Integer.valueOf(i));
            }
        }

        List<Integer> extSlots = null;
        try {
            extSlots = ExtraStore.boundSlots(appContext());
        } catch (Exception e) {
            addHintCard("部分自定义模块存储不可用或内容无效，已保守停用。");
        }
        if (extSlots != null) {
            for (int i = 0; i < extSlots.size(); i++) {
                int slot = extSlots.get(i).intValue();
                addCardView(buildExternalSlotCard(slot), count > 0 ? dp(10) : 0);
                count++;
            }
        }

        List<Integer> builtinSlots = null;
        try {
            builtinSlots = BuiltinSlotStore.boundSlots(appContext());
        } catch (Exception e) {
            addHintCard("部分同类导入模块存储不可用或内容无效，已保守停用。");
        }
        if (builtinSlots != null) {
            for (int i = 0; i < builtinSlots.size(); i++) {
                int slot = builtinSlots.get(i).intValue();
                addCardView(buildBuiltinSlotCard(slot), count > 0 ? dp(10) : 0);
                count++;
            }
        }

        if (count == 0) {
            addHintCard("当前没有已添加的模块。可点击上方「从文件导入」或「从剪贴板导入」，或在下方恢复已移除模块。");
        }

        if (!removedMains.isEmpty()) {
            addSectionTitle("已移除的预置模块");
            for (int i = 0; i < removedMains.size(); i++) {
                final int idx = removedMains.get(i).intValue();
                final String id = MODULE_IDS[idx];
                final String label = MODULE_LABELS[idx];
                LinearLayout row = new LinearLayout(activity);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER_VERTICAL);
                row.setBackground(roundedBg(colors.card, dp(12), colors.border, dp(1)));
                row.setPadding(dp(12), dp(10), dp(12), dp(10));
                TextView nameTv = new TextView(activity);
                nameTv.setText(label);
                nameTv.setTextSize(14f);
                nameTv.setTypeface(Typeface.DEFAULT_BOLD);
                nameTv.setTextColor(colors.text);
                row.addView(nameTv, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
                Button restoreBtn = makeButton("重新添加", 12f);
                styleButton(restoreBtn, colors.accentSoft, colors.accent, colors.accentSoft);
                restoreBtn.setPadding(dp(14), 0, dp(14), 0);
                restoreBtn.setContentDescription("重新添加" + label + "模块");
                restoreBtn.setOnClickListener(new View.OnClickListener() {
                    @Override
                    public void onClick(View v) {
                        restoreMainModule(id, label);
                    }
                });
                row.addView(restoreBtn, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, dp(34)));
                addCardView(row, i > 0 ? dp(8) : dp(4));
            }
        }
    }

    private void addCardView(View card, int topMargin) {
        if (cardsContainer == null || card == null) return;
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = topMargin;
        cardsContainer.addView(card, lp);
    }

    private void addSectionTitle(String text) {
        if (cardsContainer == null || activity == null) return;
        TextView title = new TextView(activity);
        title.setText(text);
        title.setTextSize(13f);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setTextColor(colors.text);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(18);
        lp.bottomMargin = dp(6);
        cardsContainer.addView(title, lp);
    }

    private void addHintCard(String text) {
        if (cardsContainer == null || activity == null) return;
        TextView hint = new TextView(activity);
        hint.setText(text);
        hint.setTextSize(12f);
        hint.setTextColor(colors.secondary);
        hint.setLineSpacing(dp(2), 1f);
        hint.setBackground(roundedBg(colors.card, dp(12), colors.border, dp(1)));
        hint.setPadding(dp(12), dp(10), dp(12), dp(10));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(4);
        cardsContainer.addView(hint, lp);
    }

    private TextView makeOfficialBadge() {
        TextView officialTag = new TextView(activity);
        officialTag.setText("官方");
        officialTag.setTextSize(10.5f);
        officialTag.setTypeface(Typeface.DEFAULT_BOLD);
        officialTag.setTextColor(Color.WHITE);
        officialTag.setGravity(Gravity.CENTER);
        officialTag.setPadding(dp(7), dp(2), dp(7), dp(2));
        officialTag.setBackground(roundedBg(colors.officialBg, dp(9), 0, 0));
        return officialTag;
    }

    private LinearLayout buildPlatformCard(final String id, final String label) {
        final int platformIdx = indexForId(id);
        JSONObject builtin = safeBuiltin(id);
        JSONObject local = safeLocal(id);
        JSONObject effective = safeEffective(id);
        boolean localEnabled = safeEnabled(id);
        boolean hasLocal = local != null;
        boolean localActive = hasLocal && localEnabled;
        boolean syncEnabled = ModuleStore.isMainSyncEnabled(appContext(), id);
        if (effective == null) effective = builtin;
        if (effective == null && hasLocal) effective = local;
        boolean isOfficial = OfficialModuleVerifier.isOfficialV1(appContext(), effective);

        int effectiveMax = readMaxTargets(effective, -1);
        JSONObject scope = effective == null ? null : effective.optJSONObject("scope");
        String domains = scope == null ? "" : joinStringArray(scope.optJSONArray("allowedDomains"), "、", 6, 160);

        LinearLayout card = new LinearLayout(activity);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(roundedBg(colors.card, dp(14), colors.border, dp(1)));
        card.setPadding(dp(14), dp(14), dp(14), dp(14));

        LinearLayout header = new LinearLayout(activity);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);

        TextView name = new TextView(activity);
        name.setText(label);
        name.setTextSize(16.5f);
        name.setTypeface(Typeface.DEFAULT_BOLD);
        name.setTextColor(colors.text);
        name.setSingleLine(true);
        header.addView(name, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        if (isOfficial) {
            LinearLayout.LayoutParams offLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            offLp.leftMargin = dp(6);
            header.addView(makeOfficialBadge(), offLp);
        }

        if (localActive) {
            TextView ruleTag = new TextView(activity);
            ruleTag.setText("已改规则");
            ruleTag.setTextSize(10.5f);
            ruleTag.setTypeface(Typeface.DEFAULT_BOLD);
            ruleTag.setTextColor(colors.warn);
            ruleTag.setGravity(Gravity.CENTER);
            ruleTag.setPadding(dp(7), dp(2), dp(7), dp(2));
            ruleTag.setBackground(roundedBg(colors.warnSoft, dp(9), 0, 0));
            LinearLayout.LayoutParams rtLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            rtLp.leftMargin = dp(6);
            header.addView(ruleTag, rtLp);
        }

        TextView badge = new TextView(activity);
        badge.setText(syncEnabled ? "已启用" : "已停用");
        badge.setTextSize(11f);
        badge.setTypeface(Typeface.DEFAULT_BOLD);
        badge.setTextColor(syncEnabled ? colors.accent : colors.secondary);
        badge.setGravity(Gravity.CENTER);
        badge.setPadding(dp(8), dp(3), dp(8), dp(3));
        badge.setBackground(roundedBg(syncEnabled ? colors.accentSoft : colors.border, dp(10), 0, 0));
        LinearLayout.LayoutParams badgeLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        badgeLp.leftMargin = dp(6);
        header.addView(badge, badgeLp);
        card.addView(header, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        StringBuilder metaText = new StringBuilder();
        if (!domains.isEmpty()) metaText.append("允许域名：").append(domains);
        if (effectiveMax > 0) {
            if (metaText.length() > 0) metaText.append("\n");
            metaText.append("单次上限：").append(effectiveMax);
        }
        if (localActive) {
            if (metaText.length() > 0) metaText.append(" · ");
            metaText.append(isOfficial ? "来源：官方（签名已校验）" : "来源：非官方（本地未签名）");
        } else if (hasLocal) {
            if (metaText.length() > 0) metaText.append(" · ");
            metaText.append(isOfficial ? "来源：官方（已停用自定义规则）" : "来源：非官方（已停用自定义规则）");
        } else {
            if (metaText.length() > 0) metaText.append(" · ");
            metaText.append(isOfficial ? "来源：官方（签名已校验）" : "来源：非官方（未通过验签）");
        }
        TextView info = new TextView(activity);
        info.setText(metaText.toString());
        info.setTextSize(12f);
        info.setTextColor(colors.secondary);
        info.setLineSpacing(dp(2), 1f);
        LinearLayout.LayoutParams infoLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        infoLp.topMargin = dp(6);
        card.addView(info, infoLp);

        final boolean syncEnabledFinal = syncEnabled;
        Button toggleSync = makeButton(syncEnabled ? "停用" : "启用", 12.5f);
        styleButton(toggleSync, colors.accentSoft, colors.accent, colors.accentSoft);
        toggleSync.setContentDescription((syncEnabled ? "停用" : "启用") + label + "模块");
        toggleSync.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                toggleMainModuleSync(id, !syncEnabledFinal);
            }
        });

        Button openBtn = makeButton("打开", 12.5f);
        styleButton(openBtn, colors.card, colors.accent, colors.border);
        openBtn.setContentDescription("打开" + label);
        openBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (platformIdx >= 0 && activity != null) {
                    if (!embedded) dismiss();
                    activity.openPlatform(platformIdx);
                }
            }
        });
        addButtonRow(card, new Button[]{toggleSync, openBtn}, 40);

        Button syncBtn = makeButton("立即同步", 12.5f);
        styleButton(syncBtn, colors.primaryButtonBg, colors.primaryButtonText, colors.primaryButtonBg);
        syncBtn.setContentDescription("立即同步" + label);
        syncBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                if (platformIdx >= 0 && activity != null) {
                    if (!embedded) dismiss();
                    activity.startSingleMainModuleSync(platformIdx);
                }
            }
        });

        Button exportFile = makeButton("导出到文件", 12.5f);
        styleButton(exportFile, colors.card, colors.accent, colors.border);
        exportFile.setContentDescription("导出" + label + "当前生效配置到文件");
        exportFile.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                startExportToFile(id);
            }
        });
        addButtonRow(card, new Button[]{syncBtn, exportFile}, 40);

        Button exportClipboard = makeButton("复制到剪贴板", 12.5f);
        styleButton(exportClipboard, colors.card, colors.accent, colors.border);
        exportClipboard.setContentDescription("复制" + label + "当前生效配置到剪贴板");
        exportClipboard.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                exportToClipboard(id);
            }
        });

        Button deleteMod = makeButton("删除模块", 12.5f);
        styleButton(deleteMod, colors.dangerSoft, colors.danger, colors.danger);
        deleteMod.setContentDescription("移除" + label + "模块");
        deleteMod.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                confirmRemoveMainModule(id, label);
            }
        });
        addButtonRow(card, new Button[]{exportClipboard, deleteMod}, 40);

        if (hasLocal) {
            Button toggleRule = makeButton(localActive ? "停用自定义规则" : "启用自定义规则", 12f);
            styleButton(toggleRule, colors.warnSoft, colors.warn, colors.warnSoft);
            toggleRule.setContentDescription((localActive ? "停用" : "启用") + label + "本地配置");
            toggleRule.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    toggleLocal(id);
                }
            });

            Button reset = makeButton("恢复默认规则", 12f);
            styleButton(reset, colors.dangerSoft, colors.danger, colors.danger);
            reset.setContentDescription("确认恢复" + label + "内置配置");
            reset.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    confirmReset(id, label);
                }
            });
            addButtonRow(card, new Button[]{toggleRule, reset}, 38);
        }
        return card;
    }

    private View buildExternalSlotCard(final int slot) {
        JSONObject config = null;
        boolean enabled = false;
        try {
            config = ExtraStore.config(appContext(), slot);
            enabled = ExtraStore.isEnabled(appContext(), slot);
        } catch (Exception ignored) {
            /* handled below */
        }
        if (config == null) {
            LinearLayout broken = new LinearLayout(activity);
            broken.setOrientation(LinearLayout.VERTICAL);
            broken.setBackground(roundedBg(colors.card, dp(14), colors.border, dp(1)));
            broken.setPadding(dp(14), dp(14), dp(14), dp(14));
            TextView t = new TextView(activity);
            t.setText("模块配置不可用（已保守停用）。");
            t.setTextSize(12.5f);
            t.setTextColor(colors.danger);
            broken.addView(t);
            Button delBroken = makeButton("删除损坏槽位", 12.5f);
            styleButton(delBroken, colors.dangerSoft, colors.danger, colors.danger);
            delBroken.setContentDescription("删除损坏的外部槽位 " + slot);
            delBroken.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    confirmDeleteExternalSlot(slot, "损坏模块");
                }
            });
            addButtonRow(broken, new Button[]{delBroken}, 40);
            return broken;
        }
        final String moduleId = config.optString("id", "");
        String displayName = SlotLauncher.displayNameForExternal(appContext(), slot);
        if (displayName.isEmpty()) displayName = sanitizePreviewText(config.optString("name", moduleId), 40);
        if (displayName.isEmpty()) displayName = "未命名模块";
        final String label = displayName;
        boolean isOfficial = OfficialModuleVerifier.isOfficialV2(config);
        JSONObject driver = config.optJSONObject("driver");
        int maxTargets = driver == null ? 0 : driver.optInt("maxTargets", 0);
        String domains = joinStringArray(config.optJSONArray("hosts"), "、", 8, 180);

        LinearLayout card = new LinearLayout(activity);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(roundedBg(colors.card, dp(14), colors.border, dp(1)));
        card.setPadding(dp(14), dp(14), dp(14), dp(14));

        LinearLayout header = new LinearLayout(activity);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        TextView title = new TextView(activity);
        title.setText(label);
        title.setTextSize(16.5f);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setTextColor(colors.text);
        title.setSingleLine(true);
        title.setEllipsize(TextUtils.TruncateAt.END);
        header.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        if (isOfficial) {
            LinearLayout.LayoutParams offLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            offLp.leftMargin = dp(6);
            header.addView(makeOfficialBadge(), offLp);
        }
        TextView badge = new TextView(activity);
        badge.setText(enabled ? "已启用" : "已停用");
        badge.setTextSize(11f);
        badge.setTypeface(Typeface.DEFAULT_BOLD);
        badge.setTextColor(enabled ? colors.accent : colors.secondary);
        badge.setGravity(Gravity.CENTER);
        badge.setPadding(dp(8), dp(3), dp(8), dp(3));
        badge.setBackground(roundedBg(enabled ? colors.accentSoft : colors.border, dp(10), 0, 0));
        LinearLayout.LayoutParams badgeLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        badgeLp.leftMargin = dp(8);
        header.addView(badge, badgeLp);
        card.addView(header, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView source = new TextView(activity);
        source.setText("允许域名：" + domains + "\n单次上限：" + maxTargets + " · 独立登录存储 · "
            + (isOfficial ? "官方签名已校验" : "非官方 · 本地未签名"));
        source.setTextSize(12f);
        source.setTextColor(colors.secondary);
        source.setLineSpacing(dp(2), 1f);
        LinearLayout.LayoutParams sourceLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        sourceLp.topMargin = dp(6);
        card.addView(source, sourceLp);

        String status = slotStatus.get("E" + slot);
        if (status != null && !status.isEmpty()) {
            TextView st = new TextView(activity);
            st.setText("最近结果：" + sanitizePreviewText(status, 200));
            st.setTextSize(11.5f);
            st.setTextColor(colors.accent);
            st.setLineSpacing(dp(1), 1f);
            LinearLayout.LayoutParams stLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            stLp.topMargin = dp(6);
            card.addView(st, stLp);
        }

        final boolean enabledFinal = enabled;
        final SlotLauncher.SlotTarget target = new SlotLauncher.SlotTarget(
            SlotLauncher.KIND_EXTERNAL, slot, label, moduleId, "", enabledFinal);

        Button toggle = makeButton(enabled ? "停用" : "启用", 12.5f);
        styleButton(toggle, colors.accentSoft, colors.accent, colors.accentSoft);
        toggle.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                toggleExternalSlot(slot, !enabledFinal);
            }
        });
        Button login = makeButton("打开", 12.5f);
        styleButton(login, colors.card, colors.accent, colors.border);
        login.setContentDescription("打开" + label);
        login.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                launchSlotForManager(target, false, REQ_SLOT_LOGIN);
            }
        });
        addButtonRow(card, new Button[]{toggle, login}, 40);

        Button sync = makeButton("立即同步", 12.5f);
        styleButton(sync, colors.primaryButtonBg, colors.primaryButtonText, colors.primaryButtonBg);
        sync.setContentDescription("立即同步" + label);
        sync.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                launchSlotForManager(target, true, REQ_SLOT_SYNC);
            }
        });
        Button exportFile = makeButton("导出到文件", 12.5f);
        styleButton(exportFile, colors.card, colors.accent, colors.border);
        exportFile.setContentDescription("导出" + label + "当前配置到文件");
        exportFile.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                startExternalExportToFile(slot, moduleId);
            }
        });
        addButtonRow(card, new Button[]{sync, exportFile}, 40);

        Button clip = makeButton("复制到剪贴板", 12.5f);
        styleButton(clip, colors.card, colors.accent, colors.border);
        clip.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                exportExternalToClipboard(slot);
            }
        });
        Button deleteMod = makeButton("删除模块", 12.5f);
        styleButton(deleteMod, colors.dangerSoft, colors.danger, colors.danger);
        deleteMod.setContentDescription("删除" + label + "模块");
        deleteMod.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                confirmDeleteExternalSlot(slot, label);
            }
        });
        addButtonRow(card, new Button[]{clip, deleteMod}, 40);
        return card;
    }

    private View buildBuiltinSlotCard(final int slot) {
        String platform = null;
        boolean enabled = false;
        try {
            platform = BuiltinSlotStore.platformForSlot(appContext(), slot);
            if (platform != null) enabled = BuiltinSlotStore.isEnabled(appContext(), slot);
        } catch (Exception ignored) {
            /* handled below */
        }
        if (platform == null) {
            LinearLayout broken = new LinearLayout(activity);
            broken.setOrientation(LinearLayout.VERTICAL);
            broken.setBackground(roundedBg(colors.card, dp(14), colors.border, dp(1)));
            broken.setPadding(dp(14), dp(14), dp(14), dp(14));
            TextView t = new TextView(activity);
            t.setText("模块配置不可用（已保守停用）。");
            t.setTextSize(12.5f);
            t.setTextColor(colors.danger);
            broken.addView(t);
            Button delBroken = makeButton("删除损坏槽位", 12.5f);
            styleButton(delBroken, colors.dangerSoft, colors.danger, colors.danger);
            delBroken.setContentDescription("删除损坏的槽位 " + slot);
            delBroken.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    confirmDeleteBuiltinSlot(slot, "损坏模块");
                }
            });
            addButtonRow(broken, new Button[]{delBroken}, 40);
            return broken;
        }
        final String platformId = platform;
        final String displayName = SlotLauncher.displayNameForBuiltin(appContext(), slot);
        JSONObject effective = safeEffective(platformId);
        boolean isOfficial = OfficialModuleVerifier.isOfficialV1(appContext(), effective);
        int effectiveMax = readMaxTargets(effective, -1);
        JSONObject scope = effective == null ? null : effective.optJSONObject("scope");
        String domains = scope == null ? "" : joinStringArray(scope.optJSONArray("allowedDomains"), "、", 6, 160);

        LinearLayout card = new LinearLayout(activity);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setBackground(roundedBg(colors.card, dp(14), colors.border, dp(1)));
        card.setPadding(dp(14), dp(14), dp(14), dp(14));

        LinearLayout header = new LinearLayout(activity);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        TextView title = new TextView(activity);
        title.setText(displayName);
        title.setTextSize(16.5f);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setTextColor(colors.text);
        title.setSingleLine(true);
        title.setEllipsize(TextUtils.TruncateAt.END);
        header.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        if (isOfficial) {
            LinearLayout.LayoutParams offLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            offLp.leftMargin = dp(6);
            header.addView(makeOfficialBadge(), offLp);
        }
        TextView badge = new TextView(activity);
        badge.setText(enabled ? "已启用" : "已停用");
        badge.setTextSize(11f);
        badge.setTypeface(Typeface.DEFAULT_BOLD);
        badge.setTextColor(enabled ? colors.accent : colors.secondary);
        badge.setGravity(Gravity.CENTER);
        badge.setPadding(dp(8), dp(3), dp(8), dp(3));
        badge.setBackground(roundedBg(enabled ? colors.accentSoft : colors.border, dp(10), 0, 0));
        LinearLayout.LayoutParams badgeLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        badgeLp.leftMargin = dp(8);
        header.addView(badge, badgeLp);
        card.addView(header, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        StringBuilder metaText = new StringBuilder();
        if (!domains.isEmpty()) metaText.append("允许域名：").append(domains);
        if (metaText.length() > 0) metaText.append("\n");
        if (effectiveMax > 0) metaText.append("单次上限：").append(effectiveMax).append(" · ");
        metaText.append("独立登录存储 · ").append(isOfficial ? "来源：官方（签名已校验）" : "来源：非官方（本地未签名）");
        TextView source = new TextView(activity);
        source.setText(metaText.toString());
        source.setTextSize(12f);
        source.setTextColor(colors.secondary);
        source.setLineSpacing(dp(2), 1f);
        LinearLayout.LayoutParams sourceLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        sourceLp.topMargin = dp(6);
        card.addView(source, sourceLp);

        String status = slotStatus.get("B" + slot);
        if (status != null && !status.isEmpty()) {
            TextView st = new TextView(activity);
            st.setText("最近结果：" + sanitizePreviewText(status, 200));
            st.setTextSize(11.5f);
            st.setTextColor(colors.accent);
            st.setLineSpacing(dp(1), 1f);
            LinearLayout.LayoutParams stLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            stLp.topMargin = dp(6);
            card.addView(st, stLp);
        }

        final boolean enabledFinal = enabled;
        final SlotLauncher.SlotTarget target = new SlotLauncher.SlotTarget(
            SlotLauncher.KIND_BUILTIN, slot, displayName, "", platformId, enabledFinal);

        Button toggle = makeButton(enabled ? "停用" : "启用", 12.5f);
        styleButton(toggle, colors.accentSoft, colors.accent, colors.accentSoft);
        toggle.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                toggleBuiltinSlot(slot, !enabledFinal);
            }
        });
        Button login = makeButton("打开", 12.5f);
        styleButton(login, colors.card, colors.accent, colors.border);
        login.setContentDescription("打开" + displayName);
        login.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                launchSlotForManager(target, false, REQ_SLOT_LOGIN);
            }
        });
        addButtonRow(card, new Button[]{toggle, login}, 40);

        Button sync = makeButton("立即同步", 12.5f);
        styleButton(sync, colors.primaryButtonBg, colors.primaryButtonText, colors.primaryButtonBg);
        sync.setContentDescription("立即同步" + displayName);
        sync.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                launchSlotForManager(target, true, REQ_SLOT_SYNC);
            }
        });
        Button exportFile = makeButton("导出到文件", 12.5f);
        styleButton(exportFile, colors.card, colors.accent, colors.border);
        exportFile.setContentDescription("导出" + displayName + "当前生效配置到文件");
        exportFile.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                startExportToFile(platformId);
            }
        });
        addButtonRow(card, new Button[]{sync, exportFile}, 40);

        Button clip = makeButton("复制到剪贴板", 12.5f);
        styleButton(clip, colors.card, colors.accent, colors.border);
        clip.setContentDescription("复制" + displayName + "当前生效配置到剪贴板");
        clip.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                exportToClipboard(platformId);
            }
        });
        Button deleteSlot = makeButton("删除模块", 12.5f);
        styleButton(deleteSlot, colors.dangerSoft, colors.danger, colors.danger);
        deleteSlot.setContentDescription("删除" + displayName + "模块");
        deleteSlot.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                confirmDeleteBuiltinSlot(slot, displayName);
            }
        });
        addButtonRow(card, new Button[]{clip, deleteSlot}, 40);
        return card;
    }

    private void toggleLocal(final String id) {
        if (!ensureEditable()) return;
        if (safeLocal(id) == null) {
            refreshCards();
            toast("当前没有本地配置可操作。");
            return;
        }
        boolean next = !safeEnabled(id);
        try {
            ModuleStore.setEnabled(appContext(), id, next);
        } catch (IllegalArgumentException e) {
            toast(safeError(e, "切换本地配置失败，请重试。", null));
            return;
        } catch (IllegalStateException e) {
            toast(safeError(e, "切换本地配置失败，请重试。", null));
            return;
        } catch (RuntimeException e) {
            toast("切换本地配置失败，请重试。");
            return;
        }
        refreshCards();
        if (activity != null) activity.refreshHomeModulesUi();
        toast(next ? "已启用本地配置。" : "已停用本地配置，当前回退内置配置。");
    }

    private void confirmReset(final String id, final String label) {
        if (!ensureEditable()) return;
        if (safeLocal(id) == null) {
            refreshCards();
            toast("当前没有本地配置可恢复。");
            return;
        }
        AlertDialog confirm = new AlertDialog.Builder(activity,
            colors.night ? android.R.style.Theme_Material_Dialog_Alert
                : android.R.style.Theme_Material_Light_Dialog_Alert)
            .setTitle("确认恢复内置？")
            .setMessage("将删除「" + label + "」已保存的本地未签名配置，并回退内置配置。\n"
                + "仅回退该平台配置，不会关闭平台，也不修改原同步路径。")
            .setNegativeButton("取消", null)
            .setPositiveButton("确认恢复", new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface dialogInterface, int which) {
                    resetLocal(id);
                }
            })
            .create();
        trackSubDialog(confirm);
        confirm.show();
        styleDialogButtons(confirm, true);
    }

    private void resetLocal(final String id) {
        if (!ensureEditable()) return;
        try {
            ModuleStore.reset(appContext(), id);
        } catch (IllegalArgumentException e) {
            toast(safeError(e, "恢复内置失败，请重试。", null));
            return;
        } catch (IllegalStateException e) {
            toast(safeError(e, "恢复内置失败，请重试。", null));
            return;
        } catch (RuntimeException e) {
            toast("恢复内置失败，请重试。");
            return;
        }
        refreshCards();
        if (activity != null) activity.refreshHomeModulesUi();
        toast("已恢复内置配置。");
    }

    private void startImportFromFile() {
        if (!ensureEditable()) return;
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
            "application/json", "text/plain", "application/octet-stream"
        });
        pendingRequestCode = REQ_IMPORT_FILE;
        try {
            activity.startActivityForResult(intent, REQ_IMPORT_FILE);
        } catch (RuntimeException e) {
            pendingRequestCode = 0;
            toast("无法打开系统文件选择器。");
        }
    }

    private void startImportFromClipboard() {
        if (!ensureEditable()) return;
        ClipData clip;
        try {
            ClipboardManager cm = (ClipboardManager) activity.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm == null || !cm.hasPrimaryClip()) {
                toast("剪贴板为空或没有可导入的文本。");
                return;
            }
            clip = cm.getPrimaryClip();
        } catch (RuntimeException e) {
            toast("无法读取剪贴板文本。");
            return;
        }
        if (clip == null || clip.getItemCount() <= 0) {
            toast("剪贴板为空或没有可导入的文本。");
            return;
        }
        ClipData.Item item = clip.getItemAt(0);
        CharSequence text = item == null ? null : item.getText();
        if (text == null) {
            toast("剪贴板中没有可导入的文本配置。");
            return;
        }
        String raw = text.toString();
        if (raw.isEmpty()) {
            toast("剪贴板文本为空。");
            return;
        }
        byte[] bytes = encodeStrictUtf8(raw);
        if (bytes == null) {
            toast("剪贴板文本不是有效的 UTF-8 编码。");
            return;
        }
        if (bytes.length > MAX_CONFIG_BYTES) {
            toast("剪贴板配置超过 64 KiB 上限。");
            return;
        }
        handleImportPreview(raw);
    }

    private ImportReadResult readImportFromUri(Uri uri) {
        if (uri == null || !"content".equalsIgnoreCase(uri.getScheme())) {
            return new ImportReadResult(null, "仅支持系统文件选择器提供的 content 文件。");
        }
        InputStream in = null;
        byte[] bytes;
        try {
            in = activity.getContentResolver().openInputStream(uri);
            if (in == null) {
                return new ImportReadResult(null, "无法读取所选文件。");
            }
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            int total = 0;
            int read;
            while ((read = in.read(buffer)) != -1) {
                if (read == 0) continue;
                if (total > MAX_CONFIG_BYTES - read) {
                    return new ImportReadResult(null, "配置文件超过 64 KiB 上限。");
                }
                out.write(buffer, 0, read);
                total += read;
            }
            bytes = out.toByteArray();
        } catch (IOException e) {
            return new ImportReadResult(null, "无法读取所选文件。");
        } catch (SecurityException e) {
            return new ImportReadResult(null, "无法读取所选文件。");
        } catch (RuntimeException e) {
            return new ImportReadResult(null, "无法读取所选文件。");
        } finally {
            if (in != null) {
                try { in.close(); } catch (IOException ignored) { /* ignore */ }
            }
        }
        String raw = decodeStrictUtf8(bytes);
        if (raw == null) {
            return new ImportReadResult(null, "配置文件不是有效的 UTF-8 文本。");
        }
        return new ImportReadResult(raw, null);
    }

    private void handleImportPreview(final String raw) {
        if (!ensureEditable()) return;
        if (raw == null || raw.isEmpty()) {
            toast("导入内容为空。");
            return;
        }
        if (!isStrictUtf8WithinLimit(raw)) {
            toast("配置必须为有效的 UTF-8 文本且不超过 64 KiB。");
            return;
        }
        if (ExtraStore.looksLikeV2(raw)) {
            handleExternalImportPreview(raw);
            return;
        }
        JSONObject preview;
        try {
            preview = ModuleStore.preview(appContext(), raw);
        } catch (IllegalArgumentException e) {
            toast(safeError(e, "配置校验失败。", raw));
            return;
        } catch (IllegalStateException e) {
            toast(safeError(e, "配置校验失败。", raw));
            return;
        } catch (RuntimeException e) {
            toast("配置校验失败，请检查文件内容。");
            return;
        }
        if (preview == null) {
            toast("配置校验失败。");
            return;
        }
        JSONObject meta = preview.optJSONObject("meta");
        JSONObject scope = preview.optJSONObject("scope");
        JSONObject driver = preview.optJSONObject("driver");
        JSONObject session = preview.optJSONObject("session");
        if (meta == null || scope == null || driver == null || session == null) {
            toast("配置预览数据不完整。");
            return;
        }
        String id = meta.optString("id");
        String label = labelForId(id);
        if (label == null) {
            toast("配置平台标识无效。");
            return;
        }
        JSONObject builtin = safeBuiltin(id);
        if (builtin == null) {
            toast("内置配置暂不可用，无法导入。");
            return;
        }
        int builtinMax = readMaxTargets(builtin, -1);
        int newMax = readMaxTargets(preview, -1);
        if (builtinMax < 1) {
            toast("内置配置缺少有效上限，无法导入。");
            return;
        }
        if (newMax < 1 || newMax > builtinMax) {
            toast("目标上限必须在 1 到内置上限之间。");
            return;
        }
        JSONObject current = safeEffective(id);
        if (current == null) current = builtin;

        String domains = joinStringArray(scope.optJSONArray("allowedDomains"), "、", 8, 180);
        String actions = joinStringArray(driver.optJSONArray("safeActionLabels"), "、", 20, 220);
        String closeActions = joinStringArray(driver.optJSONArray("safeCloseLabels"), "、", 16, 180);
        if (domains.isEmpty()) {
            toast("配置缺少域名信息。");
            return;
        }
        if (actions.isEmpty()) {
            toast("配置缺少只读动作信息。");
            return;
        }
        String sessionText = sessionModeDisplay(session.optString("mode"), session.optString("processSuffix"));
        if (sessionText.isEmpty()) {
            toast("配置缺少有效的会话方式信息。");
            return;
        }
        boolean hasLocal = safeLocal(id) != null;
        boolean mainActive = ModuleStore.isMainModuleActive(appContext(), id);
        int existingBuiltinCount = 0;
        try {
            List<Integer> bSlots = BuiltinSlotStore.slotsForPlatform(appContext(), id);
            existingBuiltinCount = bSlots == null ? 0 : bSlots.size();
        } catch (Exception ignored) {
            existingBuiltinCount = 0;
        }
        boolean hasExisting = mainActive || existingBuiltinCount > 0;
        boolean canAddSlot = BuiltinSlotStore.hasFreeSlot(appContext());
        boolean previewOfficial = OfficialModuleVerifier.isOfficialV1(appContext(), preview);
        StringBuilder message = new StringBuilder();
        message.append("来源：").append(previewOfficial ? "官方（签名已校验）" : "非官方（本地未签名）").append("\n");
        message.append("模块：").append(label).append("（").append(id).append("）\n");
        message.append("允许域名：").append(domains).append("\n");
        message.append("域名风险：请核对域名拼写，模块仅允许访问声明的 HTTPS 官方域名。\n");
        message.append("只读动作：").append(actions).append("\n");
        if (!closeActions.isEmpty()) message.append("关闭动作：").append(closeActions).append("\n");
        message.append("会话方式：").append(sessionText).append("\n");
        message.append("规则变化：\n").append(describeRuleChanges(current, preview, builtinMax));
        if (hasExisting) {
            message.append("导入选项：\n");
            message.append("· 更新已有规则：更新「").append(label).append("」所有模块实例的规则，保留全部登录状态。\n");
            message.append("· 作为新模块导入：").append(canAddSlot
                ? "新增一个独立空白账号的同类模块，保留现有规则不覆盖。"
                : "同类模块槽位已满（8/8），当前仅可更新已有规则。").append("\n");
        } else {
            message.append("导入选项：确认后恢复添加「").append(label).append("」并应用本次规则。\n");
        }
        message.append("说明：").append(hasLocal
            ? "更新后可随时停用自定义规则或恢复默认规则；"
            : "").append("仅允许调整 driver.maxTargets、追加简单 .class/#id 选择器提示、追加内核只读物流标签、追加 extract 四个纯汉字词组及新增可选取件/空单/运单/承运商标签与物流详情/轨迹区域选择器字段；域名/正则/防误触/单号状态校验/外卖过滤不可改。");
        showImportConfirm(raw, id, label, hasExisting, canAddSlot, message.toString());
    }

    private void showImportConfirm(final String raw, final String id, final String label,
                                   final boolean hasExisting, boolean canAddSlot, String message) {
        if (!ensureEditable()) return;
        AlertDialog.Builder builder = new AlertDialog.Builder(activity,
            colors.night ? android.R.style.Theme_Material_Dialog_Alert
                : android.R.style.Theme_Material_Light_Dialog_Alert)
            .setTitle("确认导入模块")
            .setMessage(message)
            .setNegativeButton("取消", null);
        if (hasExisting) {
            builder.setNeutralButton("作为新模块导入", new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface dialogInterface, int which) {
                    addBuiltinSlotForPlatform(id, label, true);
                }
            });
            builder.setPositiveButton("更新已有规则", new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface dialogInterface, int which) {
                    installImportedRaw(raw);
                }
            });
        } else {
            builder.setPositiveButton("确认导入", new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface dialogInterface, int which) {
                    ModuleStore.restoreMainModule(appContext(), id);
                    installImportedRaw(raw);
                }
            });
        }
        AlertDialog confirm = builder.create();
        trackSubDialog(confirm);
        confirm.show();
        styleDialogButtons(confirm, false);
        if (hasExisting && !canAddSlot) {
            Button neutral = confirm.getButton(DialogInterface.BUTTON_NEUTRAL);
            if (neutral != null) {
                neutral.setEnabled(false);
                neutral.setAlpha(0.45f);
            }
        }
    }

    /* ------------------------------ 外部 v2 导入与槽位操作 ------------------------------ */

    private void handleExternalImportPreview(final String raw) {
        if (!ensureEditable()) return;
        if (!isStrictUtf8WithinLimit(raw)) {
            toast("配置必须为有效的 UTF-8 文本且不超过 64 KiB。");
            return;
        }
        JSONObject preview;
        List<Integer> existingSlots = null;
        try {
            preview = ExtraStore.preview(appContext(), raw);
            existingSlots = ExtraStore.slotsForModule(appContext(), preview.optString("id", ""));
        } catch (IllegalArgumentException e) {
            toast(safeError(e, "外部模块校验失败。", raw));
            return;
        } catch (IllegalStateException e) {
            toast(safeError(e, "外部模块校验失败或存储不可用。", raw));
            return;
        } catch (Exception e) {
            toast("外部模块校验失败，请检查配置内容。");
            return;
        }
        if (preview == null) {
            toast("外部模块校验失败。");
            return;
        }
        String id = preview.optString("id", "");
        String name = preview.optString("name", id);
        String domains = joinStringArray(preview.optJSONArray("hosts"), "、", 8, 200);
        if (domains.isEmpty()) {
            toast("外部模块缺少域名信息。");
            return;
        }
        String loginHost = hostOfUrl(preview.optString("loginUrl", ""));
        String listHost = hostOfUrl(preview.optString("listUrl", ""));
        JSONObject driver = preview.optJSONObject("driver");
        int maxTargets = driver == null ? 0 : driver.optInt("maxTargets", 0);
        String steps = joinStringArray(driver == null ? null : driver.optJSONArray("steps"), "、", 5, 100);
        if (steps.isEmpty()) steps = "（空）";

        int existingCount = existingSlots == null ? 0 : existingSlots.size();
        boolean canAddSlot = ExtraStore.hasFreeSlot(appContext());
        boolean previewOfficial = OfficialModuleVerifier.isOfficialV2(preview);
        StringBuilder message = new StringBuilder();
        message.append("来源：").append(previewOfficial ? "官方（签名已校验）" : "非官方（本地未签名）").append("\n");
        message.append("模块：").append(name).append("（").append(id).append("）\n");
        message.append("允许域名：").append(domains).append("\n");
        message.append("域名风险：外部域名可能收集账号信息，请仅在确认域名完全可信时登录。\n");
        message.append("登录/列表域名：").append(loginHost.isEmpty() ? "—" : loginHost)
            .append(" / ").append(listHost.isEmpty() ? "—" : listHost).append("\n");
        message.append("规则：单次上限 ").append(maxTargets).append(" · 只读步骤 ").append(steps).append("\n");
        message.append("账号说明：模块配置不含登录信息，每个新增实例拥有独立空白登录存储。\n");
        if (existingCount == 0) {
            message.append("导入选项：确认后导入为独立新模块").append(canAddSlot ? "。" : "（槽位已满，无法新增）。\n");
        } else {
            message.append("导入选项：\n");
            message.append("· 更新已有规则：更新「").append(name).append("」全部 ").append(existingCount)
                .append(" 个模块实例的规则，保留全部登录状态。\n");
            message.append("· 作为新模块导入：").append(canAddSlot
                ? "新增一个独立空白账号的同类模块，保留现有规则不覆盖。"
                : "槽位已满（8/8），当前仅可更新已有规则。").append("\n");
        }
        showExternalImportConfirm(raw, id, name, existingCount > 0, canAddSlot, message.toString());
    }

    private void showExternalImportConfirm(final String raw, final String id, final String name,
                                           final boolean hasExisting, boolean canAddSlot,
                                           String message) {
        if (!ensureEditable()) return;
        AlertDialog.Builder builder = new AlertDialog.Builder(activity,
            colors.night ? android.R.style.Theme_Material_Dialog_Alert
                : android.R.style.Theme_Material_Light_Dialog_Alert)
            .setTitle("确认导入模块")
            .setMessage(message)
            .setNegativeButton("取消", null);
        if (hasExisting) {
            builder.setPositiveButton("更新已有规则", new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface dialogInterface, int which) {
                    updateExternalRules(raw);
                }
            });
            builder.setNeutralButton("作为新模块导入", new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface dialogInterface, int which) {
                    addExternalAccount(raw);
                }
            });
        } else {
            builder.setPositiveButton("确认导入", new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface dialogInterface, int which) {
                    addExternalAccount(raw);
                }
            });
        }
        AlertDialog confirm = builder.create();
        trackSubDialog(confirm);
        confirm.show();
        styleDialogButtons(confirm, false);
        if (hasExisting && !canAddSlot) {
            Button neutral = confirm.getButton(DialogInterface.BUTTON_NEUTRAL);
            if (neutral != null) {
                neutral.setEnabled(false);
                neutral.setAlpha(0.45f);
            }
        }
    }

    private void updateExternalRules(String raw) {
        if (!ensureEditable()) return;
        if (!isStrictUtf8WithinLimit(raw)) {
            toast("配置必须为有效的 UTF-8 文本且不超过 64 KiB。");
            return;
        }
        try {
            int count = ExtraStore.updateAllSlotRules(appContext(), raw);
            refreshCards();
            if (activity != null) activity.refreshHomeModulesUi();
            toast("已更新全部槽位规则（" + count + " 个槽位）；槽位、账号与域名保持不变。");
        } catch (IllegalArgumentException e) {
            toast(safeError(e, "更新槽位规则失败。", raw));
        } catch (IllegalStateException e) {
            toast(safeError(e, "更新槽位规则失败。", raw));
        } catch (Exception e) {
            toast("更新槽位规则失败，请稍后重试。");
        }
    }

    private void addExternalAccount(String raw) {
        if (!ensureEditable()) return;
        if (Build.VERSION.SDK_INT < 28) {
            toast("新增独立账号需要 Android 9（API 28）及以上系统。");
            return;
        }
        if (!isStrictUtf8WithinLimit(raw)) {
            toast("配置必须为有效的 UTF-8 文本且不超过 64 KiB。");
            return;
        }
        try {
            int slot = ExtraStore.addAccount(appContext(), raw);
            refreshCards();
            if (activity != null) activity.refreshHomeModulesUi();
            toast("已作为新模块导入，使用独立空白登录存储。");
        } catch (IllegalArgumentException e) {
            toast(safeError(e, "新增独立账号失败。", raw));
        } catch (IllegalStateException e) {
            toast(safeError(e, "新增独立账号失败。", raw));
        } catch (Exception e) {
            toast("新增独立账号失败，请稍后重试。");
        }
    }

    private void addBuiltinSlotForPlatform(String id, String label) {
        addBuiltinSlotForPlatform(id, label, false);
    }

    private void addBuiltinSlotForPlatform(String id, String label, boolean fromV1ImportWithoutRules) {
        if (!ensureEditable()) return;
        if (Build.VERSION.SDK_INT < 28) {
            toast("新增独立账号需要 Android 9（API 28）及以上系统。");
            return;
        }
        try {
            int slot = BuiltinSlotStore.addAccount(appContext(), id);
            refreshCards();
            if (activity != null) activity.refreshHomeModulesUi();
            if (fromV1ImportWithoutRules) {
                toast("已新增" + label + "独立空白账号（槽位 " + slot + "）；未应用本次导入规则，当前生效规则保持不变。");
            } else {
                toast("已新增" + label + "独立空白账号（槽位 " + slot + "），为独立空白登录状态。");
            }
        } catch (IllegalArgumentException e) {
            toast(safeError(e, "新增独立账号失败。", null));
        } catch (IllegalStateException e) {
            toast(safeError(e, "新增独立账号失败。", null));
        } catch (Exception e) {
            toast("新增独立账号失败，请稍后重试。");
        }
    }

    private void toggleExternalSlot(int slot, boolean next) {
        if (!ensureEditable()) return;
        try {
            ExtraStore.setEnabled(appContext(), slot, next);
            refreshCards();
            if (activity != null) activity.refreshHomeModulesUi();
            toast(next ? "已启用外部槽位自动同步。" : "已停用外部槽位自动同步（手动登录仍可用）。");
        } catch (IllegalArgumentException e) {
            toast(safeError(e, "切换槽位失败。", null));
        } catch (IllegalStateException e) {
            toast(safeError(e, "切换槽位失败。", null));
        } catch (Exception e) {
            toast("切换槽位失败，请稍后重试。");
        }
    }

    private void toggleBuiltinSlot(int slot, boolean next) {
        if (!ensureEditable()) return;
        try {
            BuiltinSlotStore.setEnabled(appContext(), slot, next);
            refreshCards();
            if (activity != null) activity.refreshHomeModulesUi();
            toast(next ? "已启用模块自动同步。" : "已停用模块自动同步（手动登录仍可用）。");
        } catch (IllegalArgumentException e) {
            toast(safeError(e, "切换模块状态失败。", null));
        } catch (IllegalStateException e) {
            toast(safeError(e, "切换模块状态失败。", null));
        } catch (Exception e) {
            toast("切换模块状态失败，请稍后重试。");
        }
    }

    private void toggleMainModuleSync(String id, boolean next) {
        if (!ensureEditable()) return;
        try {
            ModuleStore.setMainSyncEnabled(appContext(), id, next);
            refreshCards();
            if (activity != null) activity.refreshHomeModulesUi();
            toast(next ? "已启用模块自动同步。" : "已停用模块自动同步（仍可手动打开）。");
        } catch (RuntimeException e) {
            toast("切换模块状态失败，请重试。");
        }
    }

    private void confirmRemoveMainModule(final String id, final String label) {
        if (!ensureEditable()) return;
        AlertDialog confirm = new AlertDialog.Builder(activity,
            colors.night ? android.R.style.Theme_Material_Dialog_Alert
                : android.R.style.Theme_Material_Light_Dialog_Alert)
            .setTitle("确认移除模块？")
            .setMessage("将从模块列表移除「" + label + "」，不清除登录数据，可随时在模块管理中重新添加。")
            .setNegativeButton("取消", null)
            .setPositiveButton("确认移除", new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface dialogInterface, int which) {
                    removeMainModule(id, label);
                }
            })
            .create();
        trackSubDialog(confirm);
        confirm.show();
        styleDialogButtons(confirm, true);
    }

    private void removeMainModule(String id, String label) {
        if (!ensureEditable()) return;
        try {
            ModuleStore.removeMainModule(appContext(), id);
            refreshCards();
            if (activity != null) activity.refreshHomeModulesUi();
            toast("已移除「" + label + "」，可随时重新添加。");
        } catch (RuntimeException e) {
            toast("移除模块失败，请重试。");
        }
    }

    private void restoreMainModule(String id, String label) {
        if (!ensureEditable()) return;
        try {
            ModuleStore.restoreMainModule(appContext(), id);
            refreshCards();
            if (activity != null) activity.refreshHomeModulesUi();
            toast("已重新添加「" + label + "」。");
        } catch (RuntimeException e) {
            toast("重新添加失败，请重试。");
        }
    }

    private static int indexForId(String id) {
        if (id == null) return -1;
        for (int i = 0; i < MODULE_IDS.length; i++) {
            if (MODULE_IDS[i].equals(id)) return i;
        }
        return -1;
    }

    private void confirmDeleteExternalSlot(final int slot, final String label) {
        if (!ensureEditable()) return;
        AlertDialog confirm = new AlertDialog.Builder(activity,
            colors.night ? android.R.style.Theme_Material_Dialog_Alert
                : android.R.style.Theme_Material_Light_Dialog_Alert)
            .setTitle("确认删除模块？")
            .setMessage("将删除「" + sanitizePreviewText(label, 40)
                + "」的配置，并清除该模块的独立登录状态与缓存。\n不影响其他模块。")
            .setNegativeButton("取消", null)
            .setPositiveButton("确认删除", new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface dialogInterface, int which) {
                    deleteExternalSlot(slot);
                }
            })
            .create();
        trackSubDialog(confirm);
        confirm.show();
        styleDialogButtons(confirm, true);
    }

    private void deleteExternalSlot(int slot) {
        if (!ensureEditable()) return;
        try {
            boolean removed = ExtraStore.removeSlot(appContext(), slot);
            slotStatus.remove("E" + slot);
            if (activity != null) activity.onSlotRemoved("E" + slot);
            refreshCards();
            if (activity != null) activity.refreshHomeModulesUi();
            if (!removed) {
                toast("该模块已不存在。");
                return;
            }
            SlotLauncher.openForWipe(activity, SlotLauncher.KIND_EXTERNAL, slot, REQ_SLOT_WIPE);
            toast("已删除模块并清理独立数据。");
        } catch (IllegalArgumentException e) {
            toast(safeError(e, "删除外部槽位失败。", null));
        } catch (IllegalStateException e) {
            toast(safeError(e, "删除外部槽位失败。", null));
        } catch (Exception e) {
            toast("删除外部槽位失败，请稍后重试。");
        }
    }

    private void confirmDeleteBuiltinSlot(final int slot, final String label) {
        if (!ensureEditable()) return;
        AlertDialog confirm = new AlertDialog.Builder(activity,
            colors.night ? android.R.style.Theme_Material_Dialog_Alert
                : android.R.style.Theme_Material_Light_Dialog_Alert)
            .setTitle("确认删除模块？")
            .setMessage("将删除「" + sanitizePreviewText(label, 40)
                + "」，并清除该模块的独立登录状态与缓存。\n不影响其他模块。")
            .setNegativeButton("取消", null)
            .setPositiveButton("确认删除", new DialogInterface.OnClickListener() {
                @Override
                public void onClick(DialogInterface dialogInterface, int which) {
                    deleteBuiltinSlot(slot);
                }
            })
            .create();
        trackSubDialog(confirm);
        confirm.show();
        styleDialogButtons(confirm, true);
    }

    private void deleteBuiltinSlot(int slot) {
        if (!ensureEditable()) return;
        try {
            boolean removed = BuiltinSlotStore.removeSlot(appContext(), slot);
            slotStatus.remove("B" + slot);
            if (activity != null) activity.onSlotRemoved("B" + slot);
            refreshCards();
            if (activity != null) activity.refreshHomeModulesUi();
            if (!removed) {
                toast("该模块已不存在。");
                return;
            }
            SlotLauncher.openForWipe(activity, SlotLauncher.KIND_BUILTIN, slot, REQ_SLOT_WIPE);
            toast("已删除模块并清理独立数据。");
        } catch (IllegalArgumentException e) {
            toast(safeError(e, "删除模块失败。", null));
        } catch (IllegalStateException e) {
            toast(safeError(e, "删除模块失败。", null));
        } catch (Exception e) {
            toast("删除模块失败，请稍后重试。");
        }
    }

    private void launchSlotForManager(SlotLauncher.SlotTarget target, boolean sync, int requestCode) {
        if (!ensureEditable()) return;
        if (target == null) {
            toast("槽位配置不可用。");
            return;
        }
        if (Build.VERSION.SDK_INT < 28) {
            toast("独立账号槽位需要 Android 9（API 28）及以上系统。");
            return;
        }
        pendingRequestCode = requestCode;
        pendingSlotKind = target.kind;
        pendingSlotNum = target.slot;
        pendingSlotTarget = target;
        pendingSlotSync = sync;
        boolean opened = SlotLauncher.openForResult(activity, target, requestCode, sync);
        if (!opened) {
            pendingRequestCode = 0;
            pendingSlotKind = 0;
            pendingSlotNum = 0;
            pendingSlotTarget = null;
            pendingSlotSync = false;
            toast("无法启动隔离槽位（隔离失败或组件不可用），不会回退主账号。");
        }
    }

    private void showSlotResultDialog(String title, String summary) {
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) return;
        String text = SlotLauncher.sanitizeSummary(summary);
        if (text.isEmpty()) text = "状态：无返回摘要";
        AlertDialog resultDialog = new AlertDialog.Builder(activity,
            colors.night ? android.R.style.Theme_Material_Dialog_Alert
                : android.R.style.Theme_Material_Light_Dialog_Alert)
            .setTitle(title)
            .setMessage(text)
            .setPositiveButton("知道了", null)
            .create();
        trackSubDialog(resultDialog);
        resultDialog.show();
        styleDialogButtons(resultDialog, isDestructiveDialogTitle(title));
    }

    private static String slotKey(SlotLauncher.SlotTarget target) {
        if (target == null) return "";
        return (target.kind == SlotLauncher.KIND_EXTERNAL ? "E" : "B") + target.slot;
    }

    private static String joinSlotList(List<Integer> slots) {
        if (slots == null || slots.isEmpty()) return "无";
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < slots.size(); i++) {
            if (i > 0) sb.append("、");
            sb.append(slots.get(i).intValue());
        }
        return sb.toString();
    }

    private static String hostOfUrl(String url) {
        if (url == null || url.isEmpty()) return "";
        try {
            Uri uri = Uri.parse(url);
            String host = uri.getHost();
            return host == null ? "" : sanitizePreviewText(host, 80);
        } catch (RuntimeException e) {
            return "";
        }
    }

    private void installImportedRaw(String raw) {
        if (!ensureEditable()) return;
        if (!isStrictUtf8WithinLimit(raw)) {
            toast("配置必须为有效的 UTF-8 文本且不超过 64 KiB。");
            return;
        }
        try {
            ModuleStore.install(appContext(), raw);
        } catch (IllegalArgumentException e) {
            toast(safeError(e, "导入失败，配置未通过校验。", raw));
            return;
        } catch (IllegalStateException e) {
            toast(safeError(e, "导入失败，无法保存本地配置。", raw));
            return;
        } catch (RuntimeException e) {
            toast("导入失败，请稍后重试。");
            return;
        }
        refreshCards();
        if (activity != null) activity.refreshHomeModulesUi();
        toast("已导入并立即启用本地配置。");
    }

    private void startExportToFile(final String id) {
        if (!ensureEditable()) return;
        String raw = buildExportJson(id);
        if (raw == null) {
            toast("无法读取当前配置，暂时不能导出。");
            return;
        }
        if (!isStrictUtf8WithinLimit(raw)) {
            toast("配置超过 64 KiB 上限，无法导出。");
            return;
        }
        pendingExportRaw = raw;
        pendingRequestCode = REQ_EXPORT_FILE;
        pendingExportKind = EXPORT_KIND_BUILTIN;
        pendingExportId = id;
        pendingExportSlot = 0;
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/json");
        intent.putExtra(Intent.EXTRA_TITLE, "qiqu-" + id + ".module.json");
        try {
            activity.startActivityForResult(intent, REQ_EXPORT_FILE);
        } catch (RuntimeException e) {
            pendingExportRaw = null;
            pendingRequestCode = 0;
            pendingExportKind = EXPORT_KIND_NONE;
            pendingExportId = "";
            pendingExportSlot = 0;
            toast("无法打开系统文件保存器。");
        }
    }

    private String writeExportToUriWithMessage(Uri uri, String raw) {
        if (raw == null || raw.isEmpty()) {
            return "没有可导出的配置内容。";
        }
        if (uri == null || !"content".equalsIgnoreCase(uri.getScheme())) {
            return "仅支持保存到系统文件选择器提供的 content 文件。";
        }
        byte[] bytes = encodeStrictUtf8(raw);
        if (bytes == null || bytes.length > MAX_CONFIG_BYTES) {
            return "配置超过 64 KiB 上限，无法导出。";
        }
        OutputStream out = null;
        try {
            out = activity.getContentResolver().openOutputStream(uri, "wt");
            if (out == null) out = activity.getContentResolver().openOutputStream(uri);
            if (out == null) {
                return "导出失败，请重试。";
            }
            out.write(bytes);
            out.flush();
            return "配置已导出。";
        } catch (IOException e) {
            return "导出失败，请重试。";
        } catch (SecurityException e) {
            return "导出失败，请重试。";
        } catch (RuntimeException e) {
            return "导出失败，请重试。";
        } finally {
            if (out != null) {
                try { out.close(); } catch (IOException ignored) { /* ignore */ }
            }
        }
    }

    private void exportToClipboard(final String id) {
        if (!ensureEditable()) return;
        String raw = buildExportJson(id);
        if (raw == null) {
            toast("无法读取当前配置，暂时不能导出。");
            return;
        }
        if (!isStrictUtf8WithinLimit(raw)) {
            toast("配置超过 64 KiB 上限，无法导出。");
            return;
        }
        try {
            ClipboardManager cm = (ClipboardManager) activity.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm == null) {
                toast("剪贴板不可用，无法复制。");
                return;
            }
            cm.setPrimaryClip(ClipData.newPlainText("齐取模块配置", raw));
            toast("已复制当前生效配置到剪贴板。");
        } catch (RuntimeException e) {
            toast("复制配置失败，请重试。");
        }
    }

    private void startExternalExportToFile(final int slot, final String id) {
        if (!ensureEditable()) return;
        String raw = buildExternalExportJson(slot);
        if (raw == null) {
            toast("无法读取外部槽位配置，暂时不能导出。");
            return;
        }
        if (!isStrictUtf8WithinLimit(raw)) {
            toast("配置超过 64 KiB 上限，无法导出。");
            return;
        }
        pendingExportRaw = raw;
        pendingRequestCode = REQ_EXPORT_FILE;
        pendingExportKind = EXPORT_KIND_EXTERNAL;
        pendingExportId = "";
        pendingExportSlot = slot;
        String safeId = id == null || id.isEmpty() ? "module" : id;
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/json");
        intent.putExtra(Intent.EXTRA_TITLE, "qiqu-" + safeId + "-slot" + slot + ".module.json");
        try {
            activity.startActivityForResult(intent, REQ_EXPORT_FILE);
        } catch (RuntimeException e) {
            pendingExportRaw = null;
            pendingRequestCode = 0;
            pendingExportKind = EXPORT_KIND_NONE;
            pendingExportId = "";
            pendingExportSlot = 0;
            toast("无法打开系统文件保存器。");
        }
    }

    private void exportExternalToClipboard(final int slot) {
        if (!ensureEditable()) return;
        String raw = buildExternalExportJson(slot);
        if (raw == null) {
            toast("无法读取外部槽位配置，暂时不能导出。");
            return;
        }
        if (!isStrictUtf8WithinLimit(raw)) {
            toast("配置超过 64 KiB 上限，无法导出。");
            return;
        }
        try {
            ClipboardManager cm = (ClipboardManager) activity.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm == null) {
                toast("剪贴板不可用，无法复制。");
                return;
            }
            cm.setPrimaryClip(ClipData.newPlainText("齐取外部模块配置", raw));
            toast("已复制外部槽位纯模块配置到剪贴板（不含账号信息）。");
        } catch (RuntimeException e) {
            toast("复制配置失败，请重试。");
        }
    }

    private String buildExternalExportJson(int slot) {
        JSONObject obj;
        try {
            obj = ExtraStore.config(appContext(), slot);
        } catch (Exception e) {
            return null;
        }
        if (obj == null) return null;
        try {
            return obj.toString(2);
        } catch (org.json.JSONException | RuntimeException e) {
            try {
                return obj.toString();
            } catch (RuntimeException ignored) {
                return null;
            }
        }
    }

    private String buildExportJson(String id) {
        JSONObject obj = safeEffective(id);
        if (obj == null) obj = safeBuiltin(id);
        if (obj == null) return null;
        try {
            return obj.toString(2);
        } catch (org.json.JSONException | RuntimeException e) {
            try {
                return obj.toString();
            } catch (RuntimeException ignored) {
                return null;
            }
        }
    }

    private JSONObject safeBuiltin(String id) {
        try {
            return ModuleStore.builtin(appContext(), id);
        } catch (RuntimeException ignored) {
            return null;
        }
    }

    private JSONObject safeLocal(String id) {
        try {
            return ModuleStore.local(appContext(), id);
        } catch (RuntimeException ignored) {
            return null;
        }
    }

    private JSONObject safeEffective(String id) {
        try {
            return ModuleStore.effective(appContext(), id);
        } catch (RuntimeException ignored) {
            return null;
        }
    }

    private boolean safeEnabled(String id) {
        try {
            return ModuleStore.enabled(appContext(), id);
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    private Context appContext() {
        Context ctx = activity == null ? null : activity.getApplicationContext();
        return ctx != null ? ctx : activity;
    }

    private boolean ensureEditable() {
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) return false;
        try {
            if (!activity.isModuleEditingAllowed()) {
                toast("同步进行中，暂不能修改模块配置。");
                return false;
            }
        } catch (RuntimeException e) {
            return false;
        }
        return true;
    }

    private static String labelForId(String id) {
        if (id == null) return null;
        for (int i = 0; i < MODULE_IDS.length; i++) {
            if (MODULE_IDS[i].equals(id)) return MODULE_LABELS[i];
        }
        return null;
    }

    private static int readMaxTargets(JSONObject module, int fallback) {
        if (module == null) return fallback;
        JSONObject driver = module.optJSONObject("driver");
        if (driver == null) return fallback;
        Object value = driver.opt("maxTargets");
        if (!(value instanceof Number)) return fallback;
        Number number = (Number) value;
        double d = number.doubleValue();
        int n = number.intValue();
        if (Double.isNaN(d) || Double.isInfinite(d) || d != (double) n) return fallback;
        return n;
    }

    private static String describeRuleChanges(JSONObject before, JSONObject after, int builtinMax) {
        StringBuilder out = new StringBuilder();
        int beforeMax = readMaxTargets(before, builtinMax);
        int afterMax = readMaxTargets(after, builtinMax);
        if (beforeMax < 1) beforeMax = builtinMax;
        if (afterMax < 1) afterMax = builtinMax;
        out.append("· 上限变化：").append(beforeMax).append(" → ").append(afterMax)
            .append("（内置上限 ").append(builtinMax).append("）\n");
        boolean changed = beforeMax != afterMax;
        changed |= appendArrayChange(out, "选择器提示", before, after, new String[]{"driver", "cardHints", "selectorHints"}, 12);
        changed |= appendArrayChange(out, "只读动作", before, after, new String[]{"driver", "safeActionLabels"}, 20);
        changed |= appendArrayChange(out, "推荐截断标题", before, after, new String[]{"extract", "recommendCutoffHeadings"}, 32);
        changed |= appendArrayChange(out, "承运噪声词", before, after, new String[]{"extract", "carrierPromoNoiseWords"}, 32);
        changed |= appendArrayChange(out, "当前状态词", before, after, new String[]{"extract", "extraCurrentStatusKeywords"}, 24);
        changed |= appendArrayChange(out, "历史状态词", before, after, new String[]{"extract", "extraHistoryStatusKeywords"}, 24);
        changed |= appendArrayChange(out, "取件码标签", before, after, new String[]{"extract", "pickupCodeLabels"}, 12);
        changed |= appendArrayChange(out, "取件点标签", before, after, new String[]{"extract", "pickupPlaceLabels"}, 12);
        changed |= appendArrayChange(out, "空单文案", before, after, new String[]{"extract", "emptyListLabels"}, 12);
        changed |= appendArrayChange(out, "物流详情区域选择器", before, after, new String[]{"extract", "detailSectionSelectors"}, 12);
        changed |= appendArrayChange(out, "物流轨迹区域选择器", before, after, new String[]{"extract", "traceSectionSelectors"}, 12);
        changed |= appendArrayChange(out, "运单标签", before, after, new String[]{"extract", "waybillLabels"}, 12);
        changed |= appendArrayChange(out, "承运商标签", before, after, new String[]{"extract", "carrierLabels"}, 12);
        if (!changed) {
            out.append("· 其他规则：与当前生效配置一致（无变化）\n");
        }
        return out.toString();
    }

    private static boolean appendArrayChange(StringBuilder out, String label, JSONObject before, JSONObject after, String[] path, int maxItems) {
        JSONArray beforeArray = ruleArray(before, path);
        JSONArray afterArray = ruleArray(after, path);
        if (sameRuleArray(beforeArray, afterArray)) {
            return false;
        }
        JSONArray added = new JSONArray();
        JSONArray removed = new JSONArray();
        int beforeLen = beforeArray == null ? 0 : beforeArray.length();
        int afterLen = afterArray == null ? 0 : afterArray.length();
        boolean[] matchedBefore = new boolean[beforeLen];
        for (int i = 0; i < afterLen; i++) {
            String item = afterArray.optString(i, "");
            boolean found = false;
            for (int j = 0; j < beforeLen; j++) {
                if (!matchedBefore[j] && item.equals(beforeArray.optString(j, ""))) {
                    matchedBefore[j] = true;
                    found = true;
                    break;
                }
            }
            if (!found) {
                added.put(item);
            }
        }
        for (int i = 0; i < beforeLen; i++) {
            if (!matchedBefore[i]) {
                removed.put(beforeArray.optString(i, ""));
            }
        }
        out.append("· ").append(label).append("：");
        boolean any = false;
        if (added.length() > 0) {
            out.append("新增 [").append(joinStringArray(added, "、", 20, 180)).append("]");
            any = true;
        }
        if (removed.length() > 0) {
            if (any) out.append("；");
            out.append("移除 [").append(joinStringArray(removed, "、", 20, 180)).append("]");
            any = true;
        }
        if (!any) {
            out.append("顺序已调整");
        }
        out.append("（共 ").append(afterLen).append("/").append(maxItems).append(" 项）\n");
        return true;
    }

    private static JSONArray ruleArray(JSONObject module, String[] path) {
        if (module == null || path == null || path.length == 0) return null;
        JSONObject current = module;
        for (int i = 0; i < path.length - 1; i++) {
            current = current.optJSONObject(path[i]);
            if (current == null) return null;
        }
        return current.optJSONArray(path[path.length - 1]);
    }

    private static boolean sameRuleArray(JSONArray left, JSONArray right) {
        int leftLen = left == null ? 0 : left.length();
        int rightLen = right == null ? 0 : right.length();
        if (leftLen != rightLen) return false;
        for (int i = 0; i < leftLen; i++) {
            if (!left.optString(i, "").equals(right.optString(i, ""))) return false;
        }
        return true;
    }

    private static String joinStringArray(JSONArray array, String separator, int maxItems, int maxLen) {
        if (array == null) return "";
        StringBuilder out = new StringBuilder();
        int limit = Math.min(array.length(), maxItems);
        for (int i = 0; i < limit; i++) {
            String item = sanitizePreviewText(array.optString(i), 48);
            if (item.isEmpty()) continue;
            int addLen = (out.length() == 0 ? 0 : separator.length()) + item.length();
            if (out.length() + addLen > maxLen) break;
            if (out.length() > 0) out.append(separator);
            out.append(item);
        }
        return out.toString();
    }

    private static String sanitizePreviewText(String value, int maxLen) {
        if (value == null || maxLen <= 0) return "";
        StringBuilder out = new StringBuilder();
        boolean lastSpace = false;
        for (int i = 0; i < value.length() && out.length() < maxLen; i++) {
            char c = value.charAt(i);
            boolean bad = c < 0x20 || c == 0x7f || (c >= 0x80 && c <= 0x9f)
                || c == 0x2028 || c == 0x2029 || c == 0x200b || c == 0x200c
                || c == 0x200d || c == 0xfeff;
            if (bad || Character.isWhitespace(c)) {
                if (!lastSpace && out.length() > 0) {
                    out.append(' ');
                    lastSpace = true;
                }
                continue;
            }
            out.append(c);
            lastSpace = false;
        }
        return out.toString().trim();
    }

    private static String sessionModeDisplay(String mode, String suffix) {
        String safeMode = sanitizePreviewText(mode, 40);
        String safeSuffix = sanitizePreviewText(suffix, 40);
        if ("default".equals(safeMode)) return "默认会话（default）";
        if ("isolatedDesktop".equals(safeMode)) {
            return safeSuffix.isEmpty()
                ? "独立隔离桌面（isolatedDesktop）"
                : "独立隔离桌面（isolatedDesktop · " + safeSuffix + "）";
        }
        return "";
    }

    private static String safeError(Throwable error, String fallback, String raw) {
        if (error == null) return fallback;
        String message = error.getMessage();
        if (message == null) return fallback;
        message = message.trim();
        if (message.isEmpty() || message.length() > 160) return fallback;
        boolean hasCjk = false;
        for (int i = 0; i < message.length(); i++) {
            char c = message.charAt(i);
            if (c < 0x20 || c == 0x7f) return fallback;
            if (c >= 0x4e00 && c <= 0x9fff) hasCjk = true;
        }
        if (!hasCjk) return fallback;
        if (raw != null && !raw.isEmpty() && raw.length() <= 160 && message.contains(raw)) return fallback;
        return message;
    }

    private static boolean isStrictUtf8WithinLimit(String raw) {
        if (raw == null || raw.isEmpty()) return false;
        byte[] bytes = encodeStrictUtf8(raw);
        return bytes != null && bytes.length <= MAX_CONFIG_BYTES;
    }

    private static byte[] encodeStrictUtf8(String raw) {
        if (raw == null) return null;
        if (raw.length() > MAX_CONFIG_BYTES) return null;
        try {
            CharsetEncoder encoder = StandardCharsets.UTF_8.newEncoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT);
            ByteBuffer encoded = encoder.encode(CharBuffer.wrap(raw));
            byte[] bytes = new byte[encoded.remaining()];
            encoded.get(bytes);
            return bytes;
        } catch (CharacterCodingException e) {
            return null;
        } catch (RuntimeException e) {
            return null;
        }
    }

    private static String decodeStrictUtf8(byte[] bytes) {
        if (bytes == null || bytes.length > MAX_CONFIG_BYTES) return null;
        try {
            CharsetDecoder decoder = StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT);
            return decoder.decode(ByteBuffer.wrap(bytes)).toString();
        } catch (CharacterCodingException e) {
            return null;
        } catch (RuntimeException e) {
            return null;
        }
    }

    private void styleDialogButtons(AlertDialog alertDialog, boolean destructive) {
        styleDialog(alertDialog, destructive);
    }

    private boolean isDestructiveDialogTitle(String title) {
        if (title == null) return false;
        return title.contains("删除") || title.contains("移除") || title.contains("恢复");
    }

    /** 原生对话框完整明暗适配：窗口背景、标题、正文与按钮；危险操作确认按钮以危险色高亮。 */
    private void styleDialog(AlertDialog alertDialog, boolean destructive) {
        if (alertDialog == null) return;
        Window window = alertDialog.getWindow();
        if (window != null) {
            window.setBackgroundDrawable(roundedBg(colors.background, dp(18), colors.border, dp(1)));
        }
        View messageView = alertDialog.findViewById(android.R.id.message);
        if (messageView instanceof TextView) {
            ((TextView) messageView).setTextColor(colors.secondary);
            ((TextView) messageView).setLineSpacing(dp(2), 1f);
        }
        styleDialogButton(alertDialog.getButton(DialogInterface.BUTTON_POSITIVE),
            destructive ? colors.dangerSoft : colors.primaryButtonBg,
            destructive ? colors.danger : colors.primaryButtonText,
            destructive ? colors.danger : colors.primaryButtonBg);
        styleDialogButton(alertDialog.getButton(DialogInterface.BUTTON_NEGATIVE),
            0, colors.secondary, 0);
        styleDialogButton(alertDialog.getButton(DialogInterface.BUTTON_NEUTRAL),
            0, destructive ? colors.warn : colors.accent, 0);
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

    private void addButtonRow(LinearLayout parent, Button[] buttons, int heightDp) {
        if (parent == null || buttons == null || buttons.length == 0) return;
        boolean stack = activity.getResources().getConfiguration().screenWidthDp < 340
            || buttons.length > 2;
        if (stack) {
            for (int i = 0; i < buttons.length; i++) {
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, dp(heightDp));
                lp.topMargin = dp(8);
                parent.addView(buttons[i], lp);
            }
            return;
        }
        LinearLayout row = new LinearLayout(activity);
        row.setOrientation(LinearLayout.HORIZONTAL);
        for (int i = 0; i < buttons.length; i++) {
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, dp(heightDp), 1f);
            if (i > 0) lp.leftMargin = dp(8);
            row.addView(buttons[i], lp);
        }
        LinearLayout.LayoutParams rowLp = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rowLp.topMargin = dp(8);
        parent.addView(row, rowLp);
    }

    private Button makeButton(String text, float sizeSp) {
        Button button = new Button(activity);
        button.setText(text);
        button.setAllCaps(false);
        button.setTextSize(sizeSp);
        button.setTypeface(Typeface.DEFAULT_BOLD);
        button.setGravity(Gravity.CENTER);
        button.setSingleLine(true);
        button.setEllipsize(TextUtils.TruncateAt.END);
        button.setMinWidth(0);
        button.setMinimumWidth(0);
        button.setMinHeight(0);
        button.setMinimumHeight(0);
        button.setPadding(dp(6), 0, dp(6), 0);
        button.setElevation(0);
        button.setStateListAnimator(null);
        button.setBackgroundTintList(null);
        return button;
    }

    private void styleButton(Button button, int bgColor, int textColor, int strokeColor) {
        button.setBackground(new RippleDrawable(
            ColorStateList.valueOf(colors.ripple),
            roundedBg(bgColor, dp(12), strokeColor, dp(1)),
            null));
        button.setTextColor(textColor);
    }

    private GradientDrawable roundedBg(int fillColor, int radiusPx, int strokeColor, int strokePx) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setShape(GradientDrawable.RECTANGLE);
        drawable.setColor(fillColor);
        drawable.setCornerRadius(radiusPx);
        if (strokePx > 0) drawable.setStroke(strokePx, strokeColor);
        return drawable;
    }

    private int dp(int value) {
        float density = activity.getResources().getDisplayMetrics().density;
        return Math.round(value * density);
    }

    private void toast(String message) {
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) return;
        try {
            Toast.makeText(activity, message, Toast.LENGTH_SHORT).show();
        } catch (RuntimeException ignored) {
            /* ignore */
        }
    }
}
