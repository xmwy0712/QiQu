package cn.qiqu.pilot;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * 外部模块槽位（ExtraActivity$SlotN）与内置副账号槽位（BuiltinSlot$SlotN）的
 * 统一显式内部 Intent 启动、结果回传及摘要脱敏。
 *
 * Intent 契约：输入 int extra "slot"（1..8）与 boolean extra "sync"
 * （true=自动同步，false=手动登录）；结果 RESULT_OK + 字符串 extra "summary"，
 * 最长 800 字，仅允许脱敏状态、快递公司、运单尾号、取件码与取件位置，禁止页面原文。
 * 摘要清洗会删除 URL、手机号、订单号/完整运单号长串与敏感字段行。
 */
final class SlotLauncher {

    static final int KIND_EXTERNAL = 1;
    static final int KIND_BUILTIN = 2;
    static final int MAX_SUMMARY_LENGTH = 800;

    static final String EXTRA_SLOT = "slot";
    static final String EXTRA_SYNC = "sync";
    static final String EXTRA_WIPE = "wipe";
    static final String EXTRA_SUMMARY = "summary";

    private static final String PACKAGE_NAME = "cn.qiqu.pilot";
    private static final String EXTRA_COMPONENT_PREFIX = "cn.qiqu.pilot.ExtraActivity$Slot";
    private static final String BUILTIN_COMPONENT_PREFIX = "cn.qiqu.pilot.BuiltinSlot$Slot";

    private SlotLauncher() {
    }

    static final class SlotTarget {
        final int kind;
        final int slot;
        final String label;
        final String moduleId;
        final String platform;
        final boolean enabled;

        SlotTarget(int kind, int slot, String label, String moduleId,
                   String platform, boolean enabled) {
            this.kind = kind;
            this.slot = slot;
            this.label = label == null ? "" : label;
            this.moduleId = moduleId == null ? "" : moduleId;
            this.platform = platform == null ? "" : platform;
            this.enabled = enabled;
        }
    }

    static boolean apiSupported() {
        return Build.VERSION.SDK_INT >= 28;
    }

    /** 返回外部模块的用户可读展示名：同 id 仅 1 个时直显名称，多个时依次编号。 */
    static String displayNameForExternal(Context c, int slot) {
        if (c == null || slot < ExtraStore.MIN_SLOT || slot > ExtraStore.MAX_SLOT) return "未命名模块";
        try {
            JSONObject cfg = ExtraStore.config(c, slot);
            String id = cfg.optString("id", "");
            String base = safeLabel(cfg.optString("name", id));
            List<Integer> same = ExtraStore.slotsForModule(c, id);
            if (same != null && same.size() > 1) {
                int ord = 1;
                for (int i = 0; i < same.size(); i++) {
                    if (same.get(i).intValue() == slot) {
                        ord = i + 1;
                        break;
                    }
                }
                if (ord > 1) return base + " #" + ord;
            }
            return base;
        } catch (Exception e) {
            return "未命名模块";
        }
    }

    /** 返回同类导入内置模块的用户可读展示名：如 京东 #2、拼多多 #2。 */
    static String displayNameForBuiltin(Context c, int slot) {
        if (c == null || slot < BuiltinSlotStore.MIN_SLOT || slot > BuiltinSlotStore.MAX_SLOT) return "未命名模块";
        try {
            String platform = BuiltinSlotStore.platformForSlot(c, slot);
            if (platform == null) return "未命名模块";
            String base = BuiltinSlotStore.platformLabel(platform);
            boolean mainActive = true;
            try {
                mainActive = ModuleStore.isMainModuleActive(c, platform);
            } catch (RuntimeException ignored) {
                mainActive = true;
            }
            List<Integer> same = BuiltinSlotStore.slotsForPlatform(c, platform);
            int ord = mainActive ? 2 : 1;
            if (same != null) {
                for (int i = 0; i < same.size(); i++) {
                    if (same.get(i).intValue() == slot) break;
                    ord++;
                }
            }
            if (ord <= 1 && !mainActive && (same == null || same.size() <= 1)) {
                return base;
            }
            return base + " #" + ord;
        } catch (Exception e) {
            return "未命名模块";
        }
    }

    /** 读取一个已绑定的外部槽位；未绑定/存储异常返回 null。 */
    static SlotTarget externalTarget(Context c, int slot) {
        if (c == null || slot < ExtraStore.MIN_SLOT || slot > ExtraStore.MAX_SLOT) return null;
        try {
            JSONObject config = ExtraStore.config(c, slot);
            boolean enabled = ExtraStore.isEnabled(c, slot);
            String id = config.optString("id", "");
            String label = displayNameForExternal(c, slot);
            return new SlotTarget(KIND_EXTERNAL, slot, label, id, "", enabled);
        } catch (Exception e) {
            return null;
        }
    }

    /** 读取一个已绑定的内置副账号槽位；未绑定/存储异常返回 null。 */
    static SlotTarget builtinTarget(Context c, int slot) {
        if (c == null || slot < BuiltinSlotStore.MIN_SLOT || slot > BuiltinSlotStore.MAX_SLOT) return null;
        try {
            String platform = BuiltinSlotStore.platformForSlot(c, slot);
            if (platform == null) return null;
            boolean enabled = BuiltinSlotStore.isEnabled(c, slot);
            String label = displayNameForBuiltin(c, slot);
            return new SlotTarget(KIND_BUILTIN, slot, label, "", platform, enabled);
        } catch (Exception e) {
            return null;
        }
    }

    /**
     * 主页顺序同步的启用槽位快照：先按槽位 1..8 跑启用的外部槽，再按 1..8 跑启用的内置副账号。
     * 存储损坏或单个槽位异常时跳过该槽位，不影响旧三站流程。
     */
    static ArrayList<SlotTarget> enabledTargets(Context c) {
        ArrayList<SlotTarget> out = new ArrayList<SlotTarget>();
        if (c == null) return out;
        try {
            List<Integer> extSlots = ExtraStore.enabledSlots(c);
            for (int i = 0; i < extSlots.size(); i++) {
                SlotTarget target = externalTarget(c, extSlots.get(i).intValue());
                if (target != null && target.enabled) out.add(target);
            }
        } catch (Exception ignored) {
            /* 外部存储异常时跳过外部槽，不阻断旧流程 */
        }
        try {
            List<Integer> builtinSlots = BuiltinSlotStore.enabledSlots(c);
            for (int i = 0; i < builtinSlots.size(); i++) {
                SlotTarget target = builtinTarget(c, builtinSlots.get(i).intValue());
                if (target != null && target.enabled) out.add(target);
            }
        } catch (Exception ignored) {
            /* 内置副账号存储异常时跳过，不阻断旧流程 */
        }
        return out;
    }

    static boolean openManual(Activity from, SlotTarget target, int requestCode) {
        return openForResult(from, target, requestCode, false);
    }

    static boolean openForSync(Activity from, SlotTarget target, int requestCode) {
        return openForResult(from, target, requestCode, true);
    }

    static boolean openForResult(Activity from, SlotTarget target, int requestCode, boolean sync) {
        if (from == null || target == null) return false;
        if (!apiSupported()) return false;
        if (from.isFinishing() || from.isDestroyed()) return false;
        if (target.slot < 1 || target.slot > 8) return false;
        String component;
        if (target.kind == KIND_EXTERNAL) {
            component = EXTRA_COMPONENT_PREFIX + target.slot;
        } else if (target.kind == KIND_BUILTIN) {
            component = BUILTIN_COMPONENT_PREFIX + target.slot;
        } else {
            return false;
        }
        try {
            Intent intent = new Intent();
            intent.setClassName(PACKAGE_NAME, component);
            intent.putExtra(EXTRA_SLOT, target.slot);
            intent.putExtra(EXTRA_SYNC, sync ? true : false);
            from.startActivityForResult(intent, requestCode);
            suppressTransition(from);
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    static boolean openForWipe(Activity from, int kind, int slot, int requestCode) {
        if (from == null || !apiSupported()) return false;
        if (from.isFinishing() || from.isDestroyed()) return false;
        if (slot < 1 || slot > 8) return false;
        String component;
        if (kind == KIND_EXTERNAL) {
            component = EXTRA_COMPONENT_PREFIX + slot;
        } else if (kind == KIND_BUILTIN) {
            component = BUILTIN_COMPONENT_PREFIX + slot;
        } else {
            return false;
        }
        try {
            Intent intent = new Intent();
            intent.setClassName(PACKAGE_NAME, component);
            intent.putExtra(EXTRA_SLOT, slot);
            intent.putExtra(EXTRA_SYNC, false);
            intent.putExtra(EXTRA_WIPE, true);
            from.startActivityForResult(intent, requestCode);
            suppressTransition(from);
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    static String targetTitle(SlotTarget target) {
        if (target == null) return "模块";
        return safeLabel(target.label);
    }

    static String formatResultBlock(SlotTarget target, String summary) {
        StringBuilder sb = new StringBuilder();
        if (target != null) {
            sb.append("【").append(safeLabel(target.label)).append("】");
        } else {
            sb.append("【模块】");
        }
        String clean = sanitizeSummary(summary);
        if (!clean.isEmpty()) sb.append("\n").append(clean);
        return sb.toString();
    }

    static String getResultSummary(Intent data) {
        if (data == null) return "";
        try {
            return sanitizeSummary(data.getStringExtra(EXTRA_SUMMARY));
        } catch (Throwable t) {
            return "";
        }
    }

    static void setSummaryResult(Activity activity, String summary) {
        if (activity == null) return;
        try {
            Intent data = new Intent();
            data.putExtra(EXTRA_SUMMARY, sanitizeSummary(summary));
            activity.setResult(Activity.RESULT_OK, data);
        } catch (Throwable ignored) {
            try { activity.setResult(Activity.RESULT_CANCELED); } catch (Throwable ignoredAgain) { /* ignore */ }
        }
    }

    static void finishWithSummary(Activity activity, String summary) {
        if (activity == null) return;
        setSummaryResult(activity, summary);
        try { activity.finish(); } catch (Throwable ignored) { /* ignore */ }
        suppressTransition(activity);
    }

    /**
     * 只保留脱敏后的状态/承运/尾号/取件码位置文本：移除 URL、邮箱、手机号、
     * 长数字/长单号、控制字符与明显敏感字段行，并限制最长 800 字符。
     */
    static String sanitizeSummary(String raw) {
        if (raw == null || raw.isEmpty()) return "";
        String normalized = raw.replace("\r\n", "\n").replace('\r', '\n');
        StringBuilder compact = new StringBuilder();
        boolean lastSpace = false;
        for (int i = 0; i < normalized.length(); i++) {
            char ch = normalized.charAt(i);
            if (ch == '\n') {
                if (compact.length() > 0 && compact.charAt(compact.length() - 1) != '\n') {
                    compact.append('\n');
                }
                lastSpace = false;
            } else if (ch == ' ' || ch == '\t' || ch == '\u00a0') {
                if (!lastSpace && compact.length() > 0
                    && compact.charAt(compact.length() - 1) != '\n') {
                    compact.append(' ');
                    lastSpace = true;
                }
            } else if (ch < 0x20 || ch == 0x7f || (ch >= 0x80 && ch <= 0x9f)
                || ch == 0x2028 || ch == 0x2029 || ch == 0x200b || ch == 0x200c
                || ch == 0x200d || ch == 0x200e || ch == 0x200f || ch == 0xfeff) {
                /* drop control / bidi */
            } else if (Character.isHighSurrogate(ch)) {
                if (i + 1 < normalized.length() && Character.isLowSurrogate(normalized.charAt(i + 1))) {
                    compact.append(ch).append(normalized.charAt(++i));
                    lastSpace = false;
                }
            } else if (Character.isLowSurrogate(ch)) {
                /* drop unpaired */
            } else {
                compact.append(ch);
                lastSpace = false;
            }
        }
        String[] lines = compact.toString().split("\n");
        StringBuilder out = new StringBuilder();
        for (int i = 0; i < lines.length; i++) {
            String line = lines[i].trim();
            if (line.isEmpty()) continue;
            String lower = line.toLowerCase(Locale.ROOT);
            if (isSensitiveLine(lower)) continue;
            String cleaned = line
                .replaceAll("(?i)https?://\\S+", " ")
                .replaceAll("(?i)javascript:\\S+", " ")
                .replaceAll("(?i)\\bwww\\.\\S+", " ")
                .replaceAll("[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}", " ")
                .replaceAll("(?<!\\d)1[3-9]\\d{9}(?!\\d)", " ")
                .replaceAll("\\d{11,}", " ")
                .replaceAll("(?=[A-Za-z0-9-]{12,})(?=[A-Za-z0-9-]*\\d)[A-Za-z0-9-]+", " ")
                .replaceAll("\\s+", " ")
                .trim();
            if (cleaned.isEmpty()) continue;
            if (out.length() > 0) out.append('\n');
            out.append(cleaned);
            if (out.length() >= MAX_SUMMARY_LENGTH) break;
        }
        String result = out.toString().trim();
        if (result.length() > MAX_SUMMARY_LENGTH) {
            int end = MAX_SUMMARY_LENGTH;
            if (end > 0 && Character.isHighSurrogate(result.charAt(end - 1))) end--;
            result = result.substring(0, end).trim();
        }
        return result;
    }

    private static boolean isSensitiveLine(String lowerLine) {
        return lowerLine.indexOf("手机号") >= 0
            || lowerLine.indexOf("收货地址") >= 0
            || lowerLine.indexOf("收件人") >= 0
            || lowerLine.indexOf("收货人") >= 0
            || lowerLine.indexOf("订单号") >= 0
            || lowerLine.indexOf("完整运单") >= 0
            || lowerLine.indexOf("身份证") >= 0
            || lowerLine.indexOf("联系电话") >= 0
            || lowerLine.indexOf("电话：") >= 0
            || lowerLine.indexOf("姓名：") >= 0
            || lowerLine.indexOf("密码") >= 0
            || lowerLine.indexOf("最新节点") >= 0
            || lowerLine.indexOf("订单详情") >= 0
            || lowerLine.indexOf("cookie：") >= 0
            || lowerLine.indexOf("cookie:") >= 0
            || lowerLine.indexOf("session：") >= 0
            || lowerLine.indexOf("session:") >= 0;
    }

    private static String safeLabel(String label) {
        if (label == null) return "";
        StringBuilder out = new StringBuilder();
        for (int i = 0; i < label.length() && out.length() < 48; i++) {
            char ch = label.charAt(i);
            if (ch < 0x20 || ch == 0x7f || (ch >= 0x80 && ch <= 0x9f)
                || ch == '\n' || ch == '\r' || ch == '【' || ch == '】') {
                if (ch == '\n' || ch == '\r') out.append(' ');
                continue;
            }
            out.append(ch);
        }
        String s = out.toString().trim();
        if (s.length() > 40) s = s.substring(0, 40).trim();
        return s.isEmpty() ? "未命名" : s;
    }

    @SuppressWarnings("deprecation")
    private static void suppressTransition(Activity activity) {
        if (activity == null) return;
        try { activity.overridePendingTransition(0, 0); } catch (Throwable ignored) { /* ignore */ }
    }
}
