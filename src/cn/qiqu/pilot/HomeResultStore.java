package cn.qiqu.pilot;
import java.security.KeyStore;

import android.app.ActivityManager;
import android.content.Context;
import android.os.Process;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.lang.reflect.Method;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * 主进程首页在途摘要的加密持久化。
 *
 * 仅在应用主进程且仅由主界面首页读写：密文文件位于 getNoBackupFilesDir()，使用
 * AndroidKeyStore 内不可导出的 AES-GCM 密钥加密，通过 AtomicFile 原子替换；读取与
 * 写入均限制条目数、摘要条数与总字节数，任何异常均静默降级为空/保存失败，不崩溃。
 * 仅保存经过白名单脱敏的展示摘要（状态/承运/取件码/取件位置等），不保存网页或订单
 * 原文、凭据、历史调试信息与错误内容。条目按主账号、内置副账号槽位、外部槽位模块
 * 标识隔离，支持单条替换、标记旧摘要、单条删除与按有效集合清理。
 */
final class HomeResultStore {

    static final int KIND_EXTERNAL = 1;
    static final int KIND_BUILTIN = 2;

    static final int OUTCOME_IGNORE = 0;
    static final int OUTCOME_SUCCESS = 1;
    static final int OUTCOME_EMPTY = 2;
    static final int OUTCOME_FAILED = 3;
    static final int OUTCOME_CLEAR = 4;

    /** 仅用于运行时卡片渲染的旧结果标记行，不写入持久化摘要。 */
    static final String STALE_MARKER = "旧结果：上次同步失败或已取消，以下为旧摘要";

    private static final String FILE_NAME = "qiqu-home-results-v1.bin";
    private static final String KEY_ALIAS = "qiqu_home_results_v1";
    private static final String KEYSTORE_PROVIDER = "AndroidKeyStore";
    private static final String CIPHER_TRANSFORMATION = "AES/GCM/NoPadding";
    private static final String AAD_TEXT = "cn.qiqu.pilot.home-results.v1";
    private static final byte[] FILE_MAGIC = {'Q', 'H', 'R', '1'};
    private static final byte FORMAT_VERSION = 1;
    private static final int FORMAT_HEADER_BYTES = 6;
    private static final int MAX_FILE_BYTES = 100 * 1024;
    private static final int MAX_PLAIN_BYTES = 96 * 1024;
    private static final int MAX_ENTRIES = 19;
    private static final int MAX_SUMMARIES_PER_ENTRY = 5;
    private static final int MAX_BLOCK_CHARS = 800;
    private static final int MAX_LABEL_CHARS = 40;
    private static final int MIN_IV_BYTES = 12;
    private static final int MAX_IV_BYTES = 32;
    private static final int GCM_TAG_BYTES = 16;
    private static final int GCM_TAG_BITS = 128;

    private static final String[] PLATFORMS = {"taobao", "jd", "pdd"};
    private static final Pattern MODULE_ID_PATTERN = Pattern.compile("^[a-z][a-z0-9_-]{1,31}$");
    private static final Pattern EXTERNAL_STATUS_SYNC_PATTERN = Pattern.compile("^已同步([1-9]\\d*)单$");
    private static final Pattern BUILTIN_STATUS_SYNC_PATTERN = Pattern.compile(
        "^读到\\s*\\d+\\s*单\\s*·\\s*物流\\s*(\\d+)/(\\d+)(?:\\s*·.*)?$");
    private static final Pattern PACKAGE_LINE_PATTERN = Pattern.compile("^包裹\\s+\\d+/\\d+\\s*·\\s*.{1,60}$");
    private static final Pattern NUMBERED_DETAIL_PATTERN = Pattern.compile("^\\d{1,2}\\.\\s+.*$");
    private static final Pattern MORE_LINE_PATTERN = Pattern.compile("^更多\\s*[:：]\\s*另有\\s*\\d{1,3}\\s*单$");
    private static final Pattern SITE_LINE_PATTERN = Pattern.compile(
        "^站点\\s*[:：].*状态\\s*[:：]\\s*已同步[1-9]\\d*单$");

    private static final String[] SENSITIVE_TOKENS = {
        "手机号", "收货地址", "收件人", "收货人", "订单号", "完整运单", "身份证",
        "联系电话", "电话：", "电话:", "姓名：", "姓名:", "密码", "验证码",
        "cookie", "session", "token", "authorization", "bearer",
        "最新节点", "原因：", "原因:", "提示：", "提示:",
        "失败", "错误", "异常", "超时", "拦截", "已停止", "已取消", "手动停止",
        "需登录", "需验证", "不可用", "未读取", "部分未读", "后续需登录", "无返回摘要",
        "未完成", "已阻止"
    };

    private static final Object LOCK = new Object();
    private static volatile int sMainProcessGate = 0;

    private HomeResultStore() {
    }

    /** 不可变单条摘要记录。 */
    static final class Entry {
        final String key;
        final String platform;
        final String account;
        final String label;
        final boolean stale;
        final List<String> summaries;

        private Entry(String key, String platform, String account, String label,
                      boolean stale, List<String> summaries) {
            this.key = key;
            this.platform = platform;
            this.account = account;
            this.label = label;
            this.stale = stale;
            this.summaries = Collections.unmodifiableList(new ArrayList<String>(summaries));
        }

        Entry withStale(boolean newStale) {
            return createEntry(key, platform, account, label, newStale, summaries);
        }
    }

    static String mainKey(String platform) {
        return "main:" + platform;
    }

    static String builtinKey(int slot, String platform) {
        return "builtin:" + slot + ":" + platform;
    }

    static String externalKey(int slot, String moduleId) {
        return "external:" + slot + ":" + moduleId;
    }

    static String mainAccount() {
        return "main";
    }

    static String builtinAccount(int slot) {
        return "builtin:" + slot;
    }

    static String externalAccount(int slot, String moduleId) {
        return "external:" + slot + ":" + moduleId;
    }

    static String labelForPlatform(String platform) {
        if ("taobao".equals(platform)) return "淘宝";
        if ("jd".equals(platform)) return "京东";
        if ("pdd".equals(platform)) return "拼多多";
        return "模块";
    }

    static Entry createEntry(String key, String platform, String account, String label,
                             boolean stale, List<String> rawSummaries) {
        try {
            return sanitizeEntry(key, platform, account, label, stale, rawSummaries);
        } catch (Throwable ignored) {
            return null;
        }
    }

    /* ------------------------------ 进程与读写入口 ------------------------------ */

    /** 仅应用主进程返回 true；副进程失败关闭，绝不创建密钥或触碰密文目录。 */
    static boolean isMainProcess(Context c) {
        if (c == null) return false;
        int gate = sMainProcessGate;
        if (gate != 0) return gate == 1;
        synchronized (LOCK) {
            gate = sMainProcessGate;
            if (gate != 0) return gate == 1;
            boolean main = false;
            try {
                String packageName = c.getPackageName();
                String processName = currentProcessName(c);
                main = packageName != null && !packageName.isEmpty()
                    && processName != null && packageName.equals(processName);
            } catch (Throwable ignored) {
                main = false;
            }
            sMainProcessGate = main ? 1 : -1;
            return main;
        }
    }

    private static String currentProcessName(Context c) {
        String name = readProcCmdline();
        if (!name.isEmpty()) return name;
        name = reflectedApplicationProcessName();
        if (!name.isEmpty()) return name;
        try {
            Object service = c.getSystemService(Context.ACTIVITY_SERVICE);
            if (service instanceof ActivityManager) {
                List<ActivityManager.RunningAppProcessInfo> list =
                    ((ActivityManager) service).getRunningAppProcesses();
                int pid = Process.myPid();
                if (list != null) {
                    for (int i = 0; i < list.size(); i++) {
                        ActivityManager.RunningAppProcessInfo info = list.get(i);
                        if (info != null && info.pid == pid && info.processName != null
                            && !info.processName.isEmpty()) {
                            return info.processName;
                        }
                    }
                }
            }
        } catch (Throwable ignored) {
            /* fall through to empty, fail closed */
        }
        return "";
    }

    private static String readProcCmdline() {
        InputStream in = null;
        try {
            in = new FileInputStream("/proc/self/cmdline");
            byte[] buf = new byte[256];
            int read = in.read(buf);
            if (read <= 0) return "";
            int len = 0;
            while (len < read && buf[len] != 0) len++;
            if (len <= 0) return "";
            return new String(buf, 0, len, StandardCharsets.UTF_8).trim();
        } catch (Throwable ignored) {
            return "";
        } finally {
            if (in != null) {
                try { in.close(); } catch (IOException ignored) { /* ignore */ }
            }
        }
    }

    private static String reflectedApplicationProcessName() {
        try {
            Class<?> appClass = Class.forName("android.app.Application");
            Method method = appClass.getMethod("getProcessName");
            Object value = method.invoke(null);
            return value instanceof String ? ((String) value).trim() : "";
        } catch (Throwable ignored) {
            return "";
        }
    }

    static List<Entry> load(Context c) {
        if (c == null || !isMainProcess(c)) return new ArrayList<Entry>();
        try {
            synchronized (LOCK) {
                return loadInternal(c);
            }
        } catch (Throwable ignored) {
            return new ArrayList<Entry>();
        }
    }

    static boolean putEntry(Context c, Entry entry) {
        if (c == null || entry == null || !isMainProcess(c)) return false;
        try {
            final Entry clean = sanitizeEntry(entry.key, entry.platform, entry.account,
                entry.label, entry.stale, entry.summaries);
            if (clean == null) return false;
            synchronized (LOCK) {
                LinkedHashMap<String, Entry> map = toMap(loadInternal(c));
                for (int keep = clean.summaries.size(); keep >= 1; keep--) {
                    Entry candidate = keep == clean.summaries.size() ? clean
                        : sanitizeEntry(clean.key, clean.platform, clean.account, clean.label,
                            clean.stale, clean.summaries.subList(0, keep));
                    if (candidate == null) continue;
                    map.put(candidate.key, candidate);
                    byte[] plain = encodeEntries(map.values());
                    if (plain == null) continue;
                    byte[] encrypted = encryptOrNull(plain);
                    if (encrypted == null) continue;
                    return writeEncryptedFile(c, encrypted);
                }
                return false;
            }
        } catch (Throwable ignored) {
            return false;
        }
    }

    static boolean markStale(Context c, String key) {
        if (c == null || key == null || !isMainProcess(c)) return false;
        try {
            synchronized (LOCK) {
                LinkedHashMap<String, Entry> map = toMap(loadInternal(c));
                Entry current = map.get(key);
                if (current == null) return false;
                if (current.stale) return true;
                Entry stale = sanitizeEntry(current.key, current.platform, current.account,
                    current.label, true, current.summaries);
                if (stale == null) return false;
                map.put(key, stale);
                return writeEntries(c, map.values());
            }
        } catch (Throwable ignored) {
            return false;
        }
    }

    static boolean removeEntry(Context c, String key) {
        if (c == null || key == null || !isMainProcess(c)) return false;
        try {
            synchronized (LOCK) {
                LinkedHashMap<String, Entry> map = toMap(loadInternal(c));
                if (map.remove(key) == null) return false;
                return writeEntries(c, map.values());
            }
        } catch (Throwable ignored) {
            return false;
        }
    }

    /** 仅保留给定 key 集合；集合为空时删除密文文件，不留下空壳或旧条目。 */
    static boolean retainOnly(Context c, Set<String> validKeys) {
        if (c == null || !isMainProcess(c)) return false;
        try {
            synchronized (LOCK) {
                LinkedHashMap<String, Entry> map = toMap(loadInternal(c));
                if (validKeys == null) {
                    map.clear();
                } else {
                    Iterator<Map.Entry<String, Entry>> it = map.entrySet().iterator();
                    while (it.hasNext()) {
                        if (!validKeys.contains(it.next().getKey())) it.remove();
                    }
                }
                if (map.isEmpty()) return deleteEncryptedFile(c);
                // 重新写入可同时清掉读取时被跳过的无效条目。
                return writeEntries(c, map.values());
            }
        } catch (Throwable ignored) {
            return false;
        }
    }

    static boolean clear(Context c) {
        if (c == null || !isMainProcess(c)) return false;
        try {
            synchronized (LOCK) {
                return deleteEncryptedFile(c);
            }
        } catch (Throwable ignored) {
            return false;
        }
    }

    /* ------------------------------ 摘要分类与脱敏 ------------------------------ */

    /** 对子进程回传或模块管理回传的槽位摘要分类；仅正常同步更新持久化。 */
    static int classifySlotSummary(int kind, String raw) {
        if (raw == null) return OUTCOME_FAILED;
        String text = raw.replace("\r\n", "\n").replace('\r', '\n').trim();
        if (text.isEmpty()) return OUTCOME_FAILED;
        String firstLine = text;
        int nl = firstLine.indexOf('\n');
        if (nl >= 0) firstLine = firstLine.substring(0, nl).trim();
        if (text.startsWith("失败") || text.startsWith("已停止")
            || text.contains("无返回摘要") || text.contains("失败（已取消）")) {
            return OUTCOME_FAILED;
        }
        String status = extractStatusValue(firstLine);
        if (kind == KIND_EXTERNAL) {
            if (status == null) {
                if (text.contains("暂无待收货订单")) return OUTCOME_EMPTY;
                if (isManualExitText(text)) return OUTCOME_CLEAR;
                return OUTCOME_FAILED;
            }
            if (isManualExitText(status)) return OUTCOME_CLEAR;
            if (status.contains("同步失败") || status.contains("失败")
                || status.contains("已停止") || status.contains("手动停止")
                || status.contains("部分未读") || status.contains("后续需登录")
                || status.contains("需登录") || status.contains("需验证")
                || status.contains("不可用") || status.contains("超时")
                || status.contains("拦截") || status.contains("异常")
                || status.contains("错误") || status.contains("已取消")) {
                return OUTCOME_FAILED;
            }
            if (status.startsWith("暂无待收货订单")) return OUTCOME_EMPTY;
            if (EXTERNAL_STATUS_SYNC_PATTERN.matcher(status).matches()) return OUTCOME_SUCCESS;
            return OUTCOME_FAILED;
        }
        if (kind == KIND_BUILTIN) {
            if (status == null) {
                if (text.contains("暂无当前在途订单") || text.contains("暂无待收货订单")
                    || text.contains("暂无在途订单")) {
                    return OUTCOME_EMPTY;
                }
                if (isManualExitText(text)) return OUTCOME_CLEAR;
                return OUTCOME_FAILED;
            }
            if (isManualExitText(status)) return OUTCOME_CLEAR;
            if (status.startsWith("暂无当前在途订单") || status.startsWith("暂无待收货订单")
                || status.startsWith("暂无在途订单")) {
                return OUTCOME_EMPTY;
            }
            if (status.contains("失败") || status.contains("已停止")
                || status.contains("手动停止") || status.contains("需登录")
                || status.contains("需验证") || status.contains("不可用")
                || status.contains("超时") || status.contains("拦截")
                || status.contains("异常") || status.contains("错误")
                || status.contains("已取消")) {
                return OUTCOME_FAILED;
            }
            Matcher matcher = BUILTIN_STATUS_SYNC_PATTERN.matcher(status);
            if (matcher.matches()) {
                try {
                    int readable = Integer.parseInt(matcher.group(1));
                    int selected = Integer.parseInt(matcher.group(2));
                    return readable > 0 && readable == selected ? OUTCOME_SUCCESS : OUTCOME_FAILED;
                } catch (NumberFormatException ignored) {
                    return OUTCOME_FAILED;
                }
            }
            return OUTCOME_FAILED;
        }
        return OUTCOME_IGNORE;
    }

    private static boolean isManualExitText(String text) {
        return text.contains("手动登录已退出") || text.contains("登录窗口已关闭");
    }

    private static String extractStatusValue(String line) {
        if (line == null) return null;
        int idx = line.indexOf("状态：");
        int len = 3;
        int ascii = line.indexOf("状态:");
        if (idx < 0 || (ascii >= 0 && ascii < idx)) {
            idx = ascii;
            len = 3;
        }
        if (idx < 0) return null;
        String value = line.substring(idx + len).trim();
        return value.isEmpty() ? null : value;
    }

    /**
     * 白名单清洗展示块：仅保留标题与状态/承运/取件码/取件位置/结果及外部槽位摘要
     * 行，丢弃最新节点、提示、原因、失败/错误行、敏感行与 URL/手机号/长编号等。
     */
    static String sanitizeCardBlock(String raw) {
        if (raw == null || raw.isEmpty()) return "";
        String normalized = raw.replace("\r\n", "\n").replace('\r', '\n');
        String[] lines = normalized.split("\n", -1);
        StringBuilder out = new StringBuilder();
        for (int i = 0; i < lines.length; i++) {
            String clean = sanitizeCardLine(lines[i]);
            if (clean == null || clean.isEmpty()) continue;
            int need = clean.length() + (out.length() > 0 ? 1 : 0);
            if (out.length() + need > MAX_BLOCK_CHARS) break;
            if (out.length() > 0) out.append('\n');
            out.append(clean);
        }
        return out.toString().trim();
    }

    private static String sanitizeCardLine(String rawLine) {
        if (rawLine == null) return null;
        String line = compactLine(rawLine, 360);
        if (line.isEmpty()) return null;
        if (line.startsWith("旧结果：")) return null;
        if (containsSensitiveToken(line)) return null;

        if (line.startsWith("【") && line.endsWith("】") && line.length() >= 3) {
            String inner = sanitizeFreeText(line.substring(1, line.length() - 1), 60);
            if (inner.isEmpty()) return null;
            return "【" + inner + "】";
        }
        String status = sanitizeFieldLine(line, "订单状态", 30);
        if (status != null) return status;
        status = sanitizeFieldLine(line, "物流状态", 30);
        if (status != null) return status;
        status = sanitizeFieldLine(line, "承运", 24);
        if (status != null) return status;
        status = sanitizeFieldLine(line, "结果", 40);
        if (status != null) return status;
        status = sanitizeFieldLine(line, "状态", 120);
        if (status != null) return status;

        String pickupCode = sanitizePrefixedValue(line, "取件码");
        if (pickupCode != null) {
            String code = sanitizePickupCodeValue(pickupCode);
            return code == null ? null : "取件码：" + code;
        }
        String pickupPoint = sanitizePrefixedValue(line, "取件位置");
        if (pickupPoint != null) {
            String place = sanitizeFreeText(pickupPoint, 80);
            if (place.isEmpty()) return null;
            return "取件位置：" + place;
        }
        if (line.startsWith("站点:") || line.startsWith("站点：")) {
            String clean = sanitizeFreeText(line, 180);
            if (SITE_LINE_PATTERN.matcher(clean).matches()) return clean;
            return null;
        }
        if (PACKAGE_LINE_PATTERN.matcher(line).matches()) {
            String clean = sanitizeFreeText(line, 100);
            return PACKAGE_LINE_PATTERN.matcher(clean).matches() ? clean : null;
        }
        if (NUMBERED_DETAIL_PATTERN.matcher(line).matches()) {
            String clean = sanitizeFreeText(line, 180);
            if (!NUMBERED_DETAIL_PATTERN.matcher(clean).matches()) return null;
            if (!clean.contains("状态:") && !clean.contains("状态：")) return null;
            return clean;
        }
        if (MORE_LINE_PATTERN.matcher(line).matches()) {
            return line;
        }
        return null;
    }

    private static String sanitizeFieldLine(String line, String key, int maxValue) {
        String value = sanitizePrefixedValue(line, key);
        if (value == null) return null;
        String clean = sanitizeFreeText(value, maxValue);
        if (clean.isEmpty()) return null;
        return key + "：" + clean;
    }

    private static String sanitizePrefixedValue(String line, String key) {
        if (line.startsWith(key + "：")) return line.substring(key.length() + 1).trim();
        if (line.startsWith(key + ":")) return line.substring(key.length() + 1).trim();
        return null;
    }

    private static String sanitizePickupCodeValue(String raw) {
        if (raw == null) return null;
        String compact = raw.replaceAll("[\\s\\u00a0\\u3000]+", " ").trim();
        if ("未识别".equals(compact) || "无".equals(compact)) return compact;
        String code = compact.replace(" ", "").toUpperCase(Locale.ROOT);
        if (code.length() < 1 || code.length() > 20) return null;
        for (int i = 0; i < code.length(); i++) {
            char ch = code.charAt(i);
            if (!((ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '-')) {
                return null;
            }
        }
        if (code.matches("1[3-9]\\d{9}")) return null;
        return code;
    }

    static String sanitizeFreeText(String value, int max) {
        if (value == null || value.isEmpty() || max <= 0) return "";
        String cleaned = value
            .replaceAll("(?i)https?://\\S+", " ")
            .replaceAll("(?i)javascript:\\S+", " ")
            .replaceAll("(?i)\\bwww\\.\\S+", " ")
            .replaceAll("[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}", " ")
            .replaceAll("(?<!\\d)1[3-9]\\d{9}(?!\\d)", " ")
            .replaceAll("\\d{11,}", " ")
            .replaceAll("(?=[A-Za-z0-9-]{12,})(?=[A-Za-z0-9-]*\\d)[A-Za-z0-9-]+", " ")
            .replaceAll("\\s+", " ")
            .trim();
        if (cleaned.length() > max) {
            int end = max;
            if (end > 0 && Character.isHighSurrogate(cleaned.charAt(end - 1))) end--;
            cleaned = cleaned.substring(0, end).trim();
        }
        return cleaned;
    }

    private static String compactLine(String value, int maxChars) {
        if (value == null) return "";
        StringBuilder sb = new StringBuilder();
        boolean lastSpace = false;
        int limit = Math.max(maxChars, 0);
        for (int i = 0; i < value.length() && sb.length() <= limit + 32; i++) {
            char ch = value.charAt(i);
            if (ch == '\n' || ch == '\r' || ch == '\t' || ch == ' ' || ch == '\u00a0'
                || ch == '\u3000') {
                if (!lastSpace && sb.length() > 0) {
                    sb.append(' ');
                    lastSpace = true;
                }
            } else if (ch < 0x20 || ch == 0x7f || (ch >= 0x80 && ch <= 0x9f)
                || ch == 0x2028 || ch == 0x2029 || ch == 0x200b || ch == 0x200c
                || ch == 0x200d || ch == 0x200e || ch == 0x200f || ch == 0xfeff) {
                /* drop control and bidi characters */
            } else if (Character.isHighSurrogate(ch)) {
                if (i + 1 < value.length() && Character.isLowSurrogate(value.charAt(i + 1))) {
                    sb.append(ch).append(value.charAt(++i));
                    lastSpace = false;
                }
            } else if (Character.isLowSurrogate(ch)) {
                /* drop unpaired low surrogate */
            } else {
                sb.append(ch);
                lastSpace = false;
            }
        }
        String s = sb.toString().trim();
        if (s.length() > limit + 32) {
            int end = limit + 32;
            if (end > 0 && Character.isHighSurrogate(s.charAt(end - 1))) end--;
            s = s.substring(0, end).trim();
        }
        return s;
    }

    private static boolean containsSensitiveToken(String line) {
        if (line == null) return true;
        String lower = line.toLowerCase(Locale.ROOT);
        for (int i = 0; i < SENSITIVE_TOKENS.length; i++) {
            if (lower.contains(SENSITIVE_TOKENS[i])) return true;
        }
        return false;
    }

    /* ------------------------------ 条目校验与编解码 ------------------------------ */

    private static Entry sanitizeEntry(String key, String platform, String account, String label,
                                       boolean stale, List<String> rawSummaries) {
        if (key == null || platform == null || account == null || rawSummaries == null) return null;
        if (key.length() > 64 || key.indexOf('\n') >= 0 || key.indexOf('\r') >= 0) return null;
        if (!validateIdentity(key, platform, account)) return null;
        ArrayList<String> summaries = new ArrayList<String>();
        for (int i = 0; i < rawSummaries.size() && summaries.size() < MAX_SUMMARIES_PER_ENTRY; i++) {
            String clean = sanitizeCardBlock(rawSummaries.get(i));
            if (!clean.isEmpty()) summaries.add(clean);
        }
        if (summaries.isEmpty()) return null;
        String cleanLabel = sanitizeFreeText(label, MAX_LABEL_CHARS);
        if (cleanLabel.isEmpty()) cleanLabel = labelForPlatform(platform);
        return new Entry(key, platform, account, cleanLabel, stale, summaries);
    }

    private static boolean validateIdentity(String key, String platform, String account) {
        if (key.startsWith("main:")) {
            if (!isPlatform(platform) || !"main".equals(account)) return false;
            return key.equals(mainKey(platform));
        }
        String[] parts = key.split(":", -1);
        if (key.startsWith("builtin:")) {
            if (parts.length != 3 || !"builtin".equals(parts[0]) || !isPlatform(platform)) return false;
            int slot = parseSlot(parts[1]);
            if (slot < 0 || !platform.equals(parts[2])) return false;
            return account.equals(builtinAccount(slot));
        }
        if (key.startsWith("external:")) {
            if (parts.length != 3 || !"external".equals(parts[0]) || !"external".equals(platform)) {
                return false;
            }
            int slot = parseSlot(parts[1]);
            String moduleId = parts[2];
            if (slot < 0 || !MODULE_ID_PATTERN.matcher(moduleId).matches()) return false;
            return key.equals(externalKey(slot, moduleId))
                && account.equals(externalAccount(slot, moduleId));
        }
        return false;
    }

    private static int parseSlot(String text) {
        if (text == null || text.length() != 1) return -1;
        char ch = text.charAt(0);
        if (ch < '1' || ch > '8') return -1;
        return ch - '0';
    }

    private static boolean isPlatform(String platform) {
        for (int i = 0; i < PLATFORMS.length; i++) {
            if (PLATFORMS[i].equals(platform)) return true;
        }
        return false;
    }

    private static LinkedHashMap<String, Entry> toMap(List<Entry> entries) {
        LinkedHashMap<String, Entry> map = new LinkedHashMap<String, Entry>();
        if (entries != null) {
            for (int i = 0; i < entries.size() && map.size() < MAX_ENTRIES; i++) {
                Entry entry = entries.get(i);
                if (entry != null && !map.containsKey(entry.key)) map.put(entry.key, entry);
            }
        }
        return map;
    }

    private static List<Entry> loadInternal(Context c) {
        try {
            File file = existingStoreFile(c);
            if (file == null) return new ArrayList<Entry>();
            byte[] encrypted = readLimitedFromFile(file, MAX_FILE_BYTES);
            if (encrypted == null || encrypted.length < FORMAT_HEADER_BYTES + MIN_IV_BYTES + GCM_TAG_BYTES) {
                return new ArrayList<Entry>();
            }
            byte[] plain = decryptOrNull(encrypted);
            if (plain == null || plain.length > MAX_PLAIN_BYTES) return new ArrayList<Entry>();
            String text = decodeUtf8Strict(plain);
            if (text == null) return new ArrayList<Entry>();
            return decodeEntries(text);
        } catch (Throwable ignored) {
            return new ArrayList<Entry>();
        }
    }

    private static List<Entry> decodeEntries(String text) {
        ArrayList<Entry> out = new ArrayList<Entry>();
        try {
            JSONObject root = new JSONObject(text);
            if (!hasExactKeys(root, new String[]{"version", "entries"})) return out;
            Object version = root.opt("version");
            if (!(version instanceof Integer) && !(version instanceof Long)) return out;
            if (((Number) version).intValue() != FORMAT_VERSION) return out;
            JSONArray array = root.optJSONArray("entries");
            if (array == null) return out;
            LinkedHashMap<String, Entry> map = new LinkedHashMap<String, Entry>();
            for (int i = 0; i < array.length() && map.size() < MAX_ENTRIES; i++) {
                JSONObject obj = array.optJSONObject(i);
                if (obj == null) continue;
                if (!hasExactKeys(obj, new String[]{
                    "key", "platform", "account", "label", "stale", "summaries"})) {
                    continue;
                }
                Object keyObj = obj.opt("key");
                Object platformObj = obj.opt("platform");
                Object accountObj = obj.opt("account");
                Object labelObj = obj.opt("label");
                Object staleObj = obj.opt("stale");
                JSONArray summariesArr = obj.optJSONArray("summaries");
                if (!(keyObj instanceof String) || !(platformObj instanceof String)
                    || !(accountObj instanceof String) || !(labelObj instanceof String)
                    || !(staleObj instanceof Boolean) || summariesArr == null) {
                    continue;
                }
                ArrayList<String> summaries = new ArrayList<String>();
                for (int s = 0; s < summariesArr.length()
                    && summaries.size() < MAX_SUMMARIES_PER_ENTRY; s++) {
                    Object item = summariesArr.opt(s);
                    if (item instanceof String) summaries.add((String) item);
                }
                Entry entry = sanitizeEntry((String) keyObj, (String) platformObj,
                    (String) accountObj, (String) labelObj,
                    ((Boolean) staleObj).booleanValue(), summaries);
                if (entry != null) map.put(entry.key, entry);
            }
            out.addAll(map.values());
        } catch (Throwable ignored) {
            out.clear();
        }
        return out;
    }

    private static boolean hasExactKeys(JSONObject obj, String[] expected) {
        if (obj == null || expected == null) return false;
        Set<String> keys = new HashSet<String>(Arrays.asList(expected));
        int count = 0;
        try {
            Iterator<String> it = obj.keys();
            while (it.hasNext()) {
                String key = it.next();
                if (!keys.contains(key)) return false;
                count++;
            }
        } catch (Throwable ignored) {
            return false;
        }
        return count == expected.length;
    }

    private static byte[] encodeEntries(java.util.Collection<Entry> entries) {
        try {
            JSONObject root = new JSONObject();
            root.put("version", Integer.valueOf(FORMAT_VERSION));
            JSONArray array = new JSONArray();
            int count = 0;
            if (entries != null) {
                for (Entry entry : entries) {
                    if (entry == null || count >= MAX_ENTRIES) continue;
                    JSONObject obj = new JSONObject();
                    obj.put("key", entry.key);
                    obj.put("platform", entry.platform);
                    obj.put("account", entry.account);
                    obj.put("label", entry.label);
                    obj.put("stale", entry.stale);
                    JSONArray summaries = new JSONArray();
                    for (int i = 0; i < entry.summaries.size()
                        && i < MAX_SUMMARIES_PER_ENTRY; i++) {
                        summaries.put(entry.summaries.get(i));
                    }
                    obj.put("summaries", summaries);
                    array.put(obj);
                    count++;
                }
            }
            root.put("entries", array);
            byte[] bytes = root.toString().getBytes(StandardCharsets.UTF_8);
            return bytes.length > MAX_PLAIN_BYTES ? null : bytes;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static boolean writeEntries(Context c, java.util.Collection<Entry> entries) {
        if (entries == null || entries.isEmpty()) return deleteEncryptedFile(c);
        byte[] plain = encodeEntries(entries);
        if (plain == null) return false;
        byte[] encrypted = encryptOrNull(plain);
        if (encrypted == null) return false;
        return writeEncryptedFile(c, encrypted);
    }

    private static String decodeUtf8Strict(byte[] bytes) {
        if (bytes == null) return null;
        CharsetDecoder decoder = StandardCharsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT);
        try {
            return decoder.decode(ByteBuffer.wrap(bytes)).toString();
        } catch (CharacterCodingException ignored) {
            return null;
        }
    }

    /* ------------------------------ AndroidKeyStore 与原子文件 ------------------------------ */

    private static SecretKey getOrCreateKey() throws Exception {
        KeyStore keyStore = KeyStore.getInstance(KEYSTORE_PROVIDER);
        keyStore.load(null);
        if (keyStore.containsAlias(KEY_ALIAS)) {
            try {
                KeyStore.Entry entry = keyStore.getEntry(KEY_ALIAS, null);
                if (entry instanceof KeyStore.SecretKeyEntry) {
                    SecretKey key = ((KeyStore.SecretKeyEntry) entry).getSecretKey();
                    if (key != null && "AES".equalsIgnoreCase(key.getAlgorithm())) return key;
                }
            } catch (Throwable ignored) {
                /* 损坏/不可用旧别名在下方删除后重新生成 */
            }
            try { keyStore.deleteEntry(KEY_ALIAS); } catch (Throwable ignored) { /* try regenerate */ }
        }
        try {
            return generateAesKey(256);
        } catch (Throwable ignored256) {
            try { keyStore.deleteEntry(KEY_ALIAS); } catch (Throwable ignored) { /* ignore */ }
            return generateAesKey(128);
        }
    }

    private static SecretKey generateAesKey(int bits) throws Exception {
        KeyGenerator generator = KeyGenerator.getInstance(
            KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER);
        KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(bits)
            .setRandomizedEncryptionRequired(true)
            .build();
        generator.init(spec);
        return generator.generateKey();
    }

    private static byte[] encryptOrNull(byte[] plain) {
        if (plain == null || plain.length > MAX_PLAIN_BYTES) return null;
        try {
            SecretKey key = getOrCreateKey();
            Cipher cipher = Cipher.getInstance(CIPHER_TRANSFORMATION);
            cipher.init(Cipher.ENCRYPT_MODE, key);
            byte[] iv = cipher.getIV();
            if (iv == null || iv.length < MIN_IV_BYTES || iv.length > MAX_IV_BYTES) return null;
            cipher.updateAAD(AAD_TEXT.getBytes(StandardCharsets.UTF_8));
            byte[] ciphertext = cipher.doFinal(plain);
            if (ciphertext == null) return null;
            ByteArrayOutputStream out = new ByteArrayOutputStream(
                FORMAT_HEADER_BYTES + iv.length + ciphertext.length);
            out.write(FILE_MAGIC, 0, FILE_MAGIC.length);
            out.write(FORMAT_VERSION);
            out.write(iv.length);
            out.write(iv);
            out.write(ciphertext);
            byte[] result = out.toByteArray();
            return result.length > MAX_FILE_BYTES ? null : result;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static byte[] decryptOrNull(byte[] data) {
        if (data == null || data.length > MAX_FILE_BYTES
            || data.length < FORMAT_HEADER_BYTES + MIN_IV_BYTES + GCM_TAG_BYTES) {
            return null;
        }
        try {
            for (int i = 0; i < FILE_MAGIC.length; i++) {
                if (data[i] != FILE_MAGIC[i]) return null;
            }
            if ((data[4] & 0xFF) != (FORMAT_VERSION & 0xFF)) return null;
            int ivLength = data[5] & 0xFF;
            if (ivLength < MIN_IV_BYTES || ivLength > MAX_IV_BYTES
                || FORMAT_HEADER_BYTES + ivLength + GCM_TAG_BYTES > data.length) {
                return null;
            }
            byte[] iv = Arrays.copyOfRange(data, FORMAT_HEADER_BYTES,
                FORMAT_HEADER_BYTES + ivLength);
            byte[] ciphertext = Arrays.copyOfRange(data,
                FORMAT_HEADER_BYTES + ivLength, data.length);
            SecretKey key = getOrCreateKey();
            Cipher cipher = Cipher.getInstance(CIPHER_TRANSFORMATION);
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
            cipher.updateAAD(AAD_TEXT.getBytes(StandardCharsets.UTF_8));
            byte[] plain = cipher.doFinal(ciphertext);
            if (plain == null || plain.length > MAX_PLAIN_BYTES) return null;
            return plain;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static File existingStoreFile(Context c) {
        try {
            File dir = c.getNoBackupFilesDir();
            if (dir == null || !dir.isDirectory()) return null;
            File file = new File(dir, FILE_NAME);
            if (file.isFile()) return file;
            // AtomicFile.openRead 可恢复崩溃窗口中的 .bak 备份；交给它处理。
            File backup = new File(dir, FILE_NAME + ".bak");
            return backup.isFile() ? file : null;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static File writableStoreDir(Context c) throws IOException {
        File dir = c.getNoBackupFilesDir();
        if (dir == null) throw new IOException("no backup dir unavailable");
        if (!dir.exists()) {
            if (!dir.mkdirs() && !dir.isDirectory()) throw new IOException("no backup dir mkdir failed");
        }
        if (!dir.isDirectory()) throw new IOException("no backup path is not directory");
        return dir;
    }

    private static byte[] readLimitedFromFile(File file, int maxBytes) {
        InputStream in = null;
        try {
            AtomicFile atomicFile = new AtomicFile(file);
            in = atomicFile.openRead();
            return readLimited(in, maxBytes);
        } catch (Throwable ignored) {
            return null;
        } finally {
            if (in != null) {
                try { in.close(); } catch (IOException ignored) { /* ignore */ }
            }
        }
    }

    private static byte[] readLimited(InputStream in, int maxBytes) throws IOException {
        if (in == null || maxBytes <= 0) return null;
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[4096];
        int total = 0;
        int read;
        while ((read = in.read(buffer)) != -1) {
            total += read;
            if (total > maxBytes) return null;
            out.write(buffer, 0, read);
        }
        return out.toByteArray();
    }

    private static boolean writeEncryptedFile(Context c, byte[] encrypted) {
        if (encrypted == null || encrypted.length > MAX_FILE_BYTES) return false;
        FileOutputStream out = null;
        try {
            File dir = writableStoreDir(c);
            File file = new File(dir, FILE_NAME);
            AtomicFile atomicFile = new AtomicFile(file);
            try {
                out = atomicFile.startWrite();
                out.write(encrypted);
                out.flush();
                atomicFile.finishWrite(out);
                out = null;
                return true;
            } catch (Throwable writeError) {
                if (out != null) {
                    try { atomicFile.failWrite(out); } catch (Throwable ignored) { /* ignore */ }
                }
                return false;
            }
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static boolean deleteEncryptedFile(Context c) {
        try {
            File dir = c.getNoBackupFilesDir();
            if (dir == null) return false;
            File file = new File(dir, FILE_NAME);
            try { new AtomicFile(file).delete(); } catch (Throwable ignored) { /* best effort */ }
            deleteExactChild(dir, FILE_NAME + ".new");
            deleteExactChild(dir, FILE_NAME + ".bak");
            return !file.exists();
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static void deleteExactChild(File dir, String name) {
        if (dir == null || name == null || name.isEmpty()) return;
        try {
            File child = new File(dir, name);
            if (child.exists() && child.getParentFile() != null
                && child.getParentFile().equals(dir)) {
                child.delete();
            }
        } catch (Throwable ignored) {
            /* best effort */
        }
    }
}
