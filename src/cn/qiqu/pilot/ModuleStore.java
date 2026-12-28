package cn.qiqu.pilot;

import android.content.Context;
import android.content.res.AssetManager;
import android.util.AtomicFile;
import android.util.JsonReader;
import android.util.JsonToken;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.StringReader;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * 平台模块本地覆盖存储（仅声明式配置，不执行外部输入）。
 *
 * 导入只接受三站内置原始模板，在保留内置固定字段与数组原前缀的前提下，仅允许：
 * driver.maxTargets 收窄、driver.cardHints.selectorHints 追加简单 .class/#id、
 * driver.safeActionLabels 追加内核只读物流标签、extract 四个已有词组数组追加纯汉字词组，
 * 以及 extract 三个可选字段 pickupCodeLabels/pickupPlaceLabels/emptyListLabels。
 * 规范化结果从内置配置重建并应用以上已校验规则；其余字段必须与内置完全一致。
 * 本地覆盖始终属于“本地未签名”来源，展示层不得将其视为官方签名模块。
 * 状态按平台完整配置写入应用私有目录的 AtomicFile（主副账号进程共享同一平台规则），
 * 每次直接读取磁盘，无跨进程偏好缓存，不保存外部原始文本；旧版仅含 maxTargets 覆盖的
 * version=1 状态按相同结构自动兼容。停用或删除覆盖只回退内置配置，不关闭平台、不改原同步路径。
 */
public final class ModuleStore {

    private static final int MAX_UTF8_BYTES = 64 * 1024;
    private static final int MAX_JSON_DEPTH = 20;
    private static final int STORE_VERSION = 1;
    private static final String[] BUILTIN_IDS = {"taobao", "jd", "pdd"};

    private static final int MAX_SELECTOR_HINTS = 12;
    private static final int MAX_SELECTOR_LENGTH = 64;
    private static final int MAX_SAFE_ACTION_LABELS = 20;
    private static final int MAX_OPTIONAL_LABELS = 12;
    private static final int MAX_OPTIONAL_SELECTORS = 12;
    private static final int MAX_RECOMMEND_HEADINGS = 32;
    private static final int MAX_CARRIER_NOISE_WORDS = 32;
    private static final int MAX_EXTRA_STATUS_KEYWORDS = 24;

    // 与 platform-module-core.js 内核 SAFE_DETAIL_LABELS 保持一致；只用于校验追加项。
    private static final String[] KERNEL_SAFE_DETAIL_LABELS = {
        "查看物流", "物流详情", "查看物流详情", "查看包裹物流", "物流跟踪",
        "查看跟踪", "京东物流跟踪", "跟踪物流", "查看配送信息", "查看运单",
        "跟踪", "订单跟踪", "物流信息"
    };
    private static final String[] PICKUP_CODE_SUFFIXES = {
        "取件码", "提货码", "取货码", "自提码", "领件码", "提取码"
    };
    private static final String[] PICKUP_PLACE_SUFFIXES = {
        "取件点", "取件位置", "自提点", "领取地点", "取货地址", "代收地址", "驿站地址"
    };
    private static final String[] WAYBILL_LABEL_SUFFIXES = {
        "运单号", "运单编号", "运单号码", "运单编码", "快递单号", "物流单号",
        "包裹单号", "货运单号", "快件单号", "配送单号", "承运单号"
    };
    private static final String[] CARRIER_LABEL_SUFFIXES = {
        "承运商", "承运公司", "承运方", "快递公司", "物流公司", "物流服务商",
        "物流商", "配送公司", "配送方", "快递品牌", "快递服务商", "承运单位"
    };
    private static final String[] EMPTY_LIST_MARKERS = {"暂无", "没有", "无待收"};
    private static final String[] EMPTY_LIST_TARGETS = {"订单", "包裹", "待收货"};

    private static final Pattern APPENDED_SELECTOR_RE = Pattern.compile("^[.#][A-Za-z][A-Za-z0-9_-]*$");
    private static final Pattern PURE_HAN_2_24_RE = Pattern.compile("^[\\u4e00-\\u9fff]{2,24}$");
    private static final Pattern PURE_HAN_2_16_RE = Pattern.compile("^[\\u4e00-\\u9fff]{2,16}$");
    // 三个新增字段的禁用危险词/敏感词（纯汉字短语按子串检查）。
    private static final Pattern DANGEROUS_EXTRACT_WORD_RE = Pattern.compile(
        "(?:验证码|校验码|动态码|短信码|支付密码|登录密码|密码|口令|手机|电话|联系方式|联系人|收货人|收件人|签收人|"
            + "收货地址|收件地址|详细地址|身份证|银行卡|卡号|账号|用户名|邮箱|电子邮件|订单号|订单编号|交易|支付|付款|"
            + "退款|退货|售后|取消|删除|确认收货|确认签收|确认验货|确认付款|立即付款|去支付|修改订单|修改地址|联系客服|"
            + "再次购买|加入购物车|提交订单|评价|晒单|查看发票|催发货|延期收货|拒收)");
    // 追加到已有四个词组数组时的危险词检查；不误伤“已评价/待评价”等合法状态词。
    private static final Pattern DANGEROUS_APPENDED_WORD_RE = Pattern.compile(
        "(?:验证码|校验码|动态码|短信码|支付密码|登录密码|密码|口令|手机|电话|联系方式|联系人|收货人|收件人|签收人|"
            + "收货地址|收件地址|详细地址|身份证|银行卡|卡号|账号|用户名|邮箱|电子邮件|订单号|订单编号|交易|支付|付款|"
            + "退款|退货|售后|取消|删除|确认收货|确认签收|确认验货|确认付款|立即付款|去支付|修改订单|修改地址|联系客服|"
            + "再次购买|加入购物车|提交订单|晒单|查看发票|催发货|延期收货|拒收)");

    private ModuleStore() {
    }

    public static JSONObject builtin(Context c, String id) {
        requireContext(c);
        requireBuiltinId(id);
        Map<String, Object> tree = loadBuiltinTree(c, id);
        return toNormalizedObject(tree);
    }

    public static JSONObject effective(Context c, String id) {
        requireContext(c);
        requireBuiltinId(id);
        try {
            StoredState state = readState(c, id);
            if (state != null && state.enabled) {
                return state.config;
            }
        } catch (RuntimeException ignored) {
            // 本地覆盖读取或校验异常时回退内置配置。
        }
        return builtin(c, id);
    }

    public static JSONObject local(Context c, String id) {
        requireContext(c);
        requireBuiltinId(id);
        try {
            StoredState state = readState(c, id);
            return state == null ? null : state.config;
        } catch (RuntimeException ignored) {
            return null;
        }
    }

    public static boolean enabled(Context c, String id) {
        requireContext(c);
        requireBuiltinId(id);
        try {
            StoredState state = readState(c, id);
            return state != null && state.enabled;
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    public static JSONObject preview(Context c, String raw) {
        return validateForImport(c, raw).config;
    }

    public static void install(Context c, String raw) {
        ModuleConfig module = validateForImport(c, raw);
        synchronized (ModuleStore.class) {
            writeState(c, module.id, true, module.config);
        }
    }

    public static void setEnabled(Context c, String id, boolean on) {
        requireContext(c);
        requireBuiltinId(id);
        synchronized (ModuleStore.class) {
            StoredState state = readState(c, id);
            if (state == null) {
                if (on) {
                    throw new IllegalStateException("尚未安装本地模块");
                }
                return;
            }
            if (state.enabled == on) {
                return;
            }
            writeState(c, id, on, state.config);
        }
    }

    private static final String MAIN_STATE_FILE = "qiqu-main-module-state-v1.json";
    private static final int MAIN_STATE_VERSION = 1;

    private static final class MainModuleState {
        boolean active;
        boolean syncEnabled;

        MainModuleState(boolean active, boolean syncEnabled) {
            this.active = active;
            this.syncEnabled = syncEnabled;
        }
    }

    public static boolean isMainModuleActive(Context c, String id) {
        requireContext(c);
        requireBuiltinId(id);
        try {
            MainModuleState st = readMainModuleStateMap(c).get(id);
            return st == null ? true : st.active;
        } catch (RuntimeException ignored) {
            return true;
        }
    }

    public static boolean isMainSyncEnabled(Context c, String id) {
        requireContext(c);
        requireBuiltinId(id);
        try {
            MainModuleState st = readMainModuleStateMap(c).get(id);
            return st == null ? true : (st.active && st.syncEnabled);
        } catch (RuntimeException ignored) {
            return true;
        }
    }

    public static void setMainSyncEnabled(Context c, String id, boolean enabled) {
        requireContext(c);
        requireBuiltinId(id);
        synchronized (ModuleStore.class) {
            Map<String, MainModuleState> map = readMainModuleStateMap(c);
            MainModuleState cur = map.get(id);
            if (cur == null) {
                cur = new MainModuleState(true, enabled);
                map.put(id, cur);
            } else {
                if (!cur.active) {
                    throw new IllegalStateException("该模块已被移除");
                }
                if (cur.syncEnabled == enabled) return;
                cur.syncEnabled = enabled;
            }
            writeMainModuleStateMap(c, map);
        }
    }

    public static void removeMainModule(Context c, String id) {
        requireContext(c);
        requireBuiltinId(id);
        synchronized (ModuleStore.class) {
            Map<String, MainModuleState> map = readMainModuleStateMap(c);
            map.put(id, new MainModuleState(false, false));
            writeMainModuleStateMap(c, map);
            try {
                reset(c, id);
            } catch (RuntimeException ignored) {
                /* 已标记移除；忽略不存在的覆盖文件 */
            }
        }
    }

    public static void restoreMainModule(Context c, String id) {
        requireContext(c);
        requireBuiltinId(id);
        synchronized (ModuleStore.class) {
            Map<String, MainModuleState> map = readMainModuleStateMap(c);
            MainModuleState cur = map.get(id);
            if (cur != null && cur.active && cur.syncEnabled) return;
            map.put(id, new MainModuleState(true, true));
            writeMainModuleStateMap(c, map);
        }
    }

    private static Map<String, MainModuleState> readMainModuleStateMap(Context c) {
        Map<String, MainModuleState> out = new LinkedHashMap<String, MainModuleState>();
        for (int i = 0; i < BUILTIN_IDS.length; i++) {
            out.put(BUILTIN_IDS[i], new MainModuleState(true, true));
        }
        File file = mainStateFile(c);
        if (!file.exists()) return out;
        AtomicFile atomicFile = new AtomicFile(file);
        InputStream in = null;
        byte[] bytes;
        try {
            in = atomicFile.openRead();
            bytes = readLimited(in, MAX_UTF8_BYTES);
        } catch (IOException e) {
            return out;
        } finally {
            if (in != null) {
                try { in.close(); } catch (IOException ignored) { /* ignore */ }
            }
        }
        if (bytes == null) return out;
        String text = decodeUtf8Strict(bytes);
        if (text == null) return out;
        Object parsed;
        try {
            parsed = parseStrictJson(text);
        } catch (IllegalArgumentException e) {
            return out;
        }
        if (!(parsed instanceof Map)) return out;
        Map<String, Object> root = asStringObjectMap(parsed);
        Object ver = root.get("version");
        Object modulesVal = root.get("modules");
        if (!(ver instanceof Long) || ((Long) ver).longValue() != (long) MAIN_STATE_VERSION) return out;
        if (!(modulesVal instanceof Map)) return out;
        Map<String, Object> modules = asStringObjectMap(modulesVal);
        for (int i = 0; i < BUILTIN_IDS.length; i++) {
            String id = BUILTIN_IDS[i];
            Object entryVal = modules.get(id);
            if (!(entryVal instanceof Map)) continue;
            Map<String, Object> entry = asStringObjectMap(entryVal);
            Object activeVal = entry.get("active");
            Object syncVal = entry.get("syncEnabled");
            if (activeVal instanceof Boolean && syncVal instanceof Boolean) {
                boolean active = ((Boolean) activeVal).booleanValue();
                boolean syncEnabled = active && ((Boolean) syncVal).booleanValue();
                out.put(id, new MainModuleState(active, syncEnabled));
            }
        }
        return out;
    }

    private static void writeMainModuleStateMap(Context c, Map<String, MainModuleState> map) {
        byte[] bytes;
        try {
            JSONObject root = new JSONObject();
            root.put("version", Integer.valueOf(MAIN_STATE_VERSION));
            JSONObject modules = new JSONObject();
            for (int i = 0; i < BUILTIN_IDS.length; i++) {
                String id = BUILTIN_IDS[i];
                MainModuleState st = map.get(id);
                boolean active = st == null ? true : st.active;
                boolean syncEnabled = st == null ? true : (active && st.syncEnabled);
                JSONObject entry = new JSONObject();
                entry.put("active", Boolean.valueOf(active));
                entry.put("syncEnabled", Boolean.valueOf(syncEnabled));
                modules.put(id, entry);
            }
            root.put("modules", modules);
            bytes = root.toString().getBytes(StandardCharsets.UTF_8);
        } catch (JSONException e) {
            throw new IllegalStateException("模块状态保存失败");
        }
        if (bytes.length > MAX_UTF8_BYTES) {
            throw new IllegalStateException("模块状态保存失败");
        }
        File file = mainStateFile(c);
        AtomicFile atomicFile = new AtomicFile(file);
        FileOutputStream out = null;
        try {
            out = atomicFile.startWrite();
            out.write(bytes);
            out.flush();
            atomicFile.finishWrite(out);
            out = null;
        } catch (IOException e) {
            if (out != null) atomicFile.failWrite(out);
            throw new IllegalStateException("模块状态保存失败");
        }
        Map<String, MainModuleState> persisted = readMainModuleStateMap(c);
        for (int i = 0; i < BUILTIN_IDS.length; i++) {
            String id = BUILTIN_IDS[i];
            MainModuleState exp = map.get(id);
            MainModuleState act = persisted.get(id);
            boolean expA = exp == null ? true : exp.active;
            boolean expS = exp == null ? true : (expA && exp.syncEnabled);
            if (act == null || act.active != expA || act.syncEnabled != expS) {
                throw new IllegalStateException("模块状态保存校验失败");
            }
        }
    }

    private static File mainStateFile(Context c) {
        File dir = c.getFilesDir();
        if (dir == null) {
            throw new IllegalStateException("本地模块存储不可用");
        }
        return new File(dir, MAIN_STATE_FILE);
    }

    public static void reset(Context c, String id) {
        requireContext(c);
        requireBuiltinId(id);
        synchronized (ModuleStore.class) {
            File file = storeFile(c, id);
            AtomicFile atomicFile = new AtomicFile(file);
            atomicFile.delete();
            if (file.exists()) {
                throw new IllegalStateException("本地模块删除失败");
            }
        }
    }

    /* ------------------------------ 导入校验与规范化 ------------------------------ */

    private static ModuleConfig validateForImport(Context c, String raw) {
        requireContext(c);
        Object parsed = parseStrictJson(raw);
        if (!(parsed instanceof Map)) {
            throw new IllegalArgumentException("模块配置必须为 JSON 对象");
        }
        Map<String, Object> root = asStringObjectMap(parsed);
        Object metaValue = root.get("meta");
        if (!(metaValue instanceof Map)) {
            throw new IllegalArgumentException("模块元数据格式无效");
        }
        Object idValue = asStringObjectMap(metaValue).get("id");
        if (!(idValue instanceof String)) {
            throw new IllegalArgumentException("模块元数据格式无效");
        }
        String id = (String) idValue;
        if (!isBuiltinId(id)) {
            throw new IllegalArgumentException("仅支持内置平台模块模板");
        }
        Map<String, Object> builtinTree = loadBuiltinTree(c, id);
        JSONObject normalized = validateAgainstBuiltin(builtinTree, root);
        int maxTargets = readConfigMaxTargets(normalized);
        return new ModuleConfig(id, maxTargets, normalized);
    }

    private static JSONObject validateAgainstBuiltin(Map<String, Object> builtin, Map<String, Object> actual) {
        requireSameKeys(builtin, actual);
        for (String key : builtin.keySet()) {
            if ("driver".equals(key) || "extract".equals(key)) {
                continue;
            }
            compareExact(builtin.get(key), actual.get(key));
        }
        JSONObject normalized = toNormalizedObject(builtin);
        validateAndApplyDriver(builtin, actual, normalized);
        validateAndApplyExtract(builtin, actual, normalized);
        return normalized;
    }

    private interface ItemValidator {
        void validate(String item);
    }

    private static JSONObject toNormalizedObject(Map<String, Object> builtin) {
        try {
            Object converted = toJsonValue(builtin);
            if (!(converted instanceof JSONObject)) {
                throw new IllegalStateException("内置模块不可用");
            }
            return (JSONObject) converted;
        } catch (JSONException e) {
            throw new IllegalStateException("内置模块不可用");
        }
    }

    private static void putValue(JSONObject target, String key, Object value) {
        try {
            target.put(key, value);
        } catch (JSONException e) {
            throw new IllegalStateException("本地模块处理失败");
        }
    }

    private static void putStringArray(JSONObject target, String key, List<String> values) {
        JSONArray array = new JSONArray();
        for (int i = 0; i < values.size(); i++) {
            array.put(values.get(i));
        }
        putValue(target, key, array);
    }

    private static void validateAndApplyDriver(Map<String, Object> builtin, Map<String, Object> actual, JSONObject normalized) {
        Object builtinDriverValue = builtin.get("driver");
        Object actualDriverValue = actual.get("driver");
        if (!(builtinDriverValue instanceof Map)) {
            throw new IllegalStateException("内置模块不可用");
        }
        if (!(actualDriverValue instanceof Map)) {
            throw new IllegalArgumentException("字段类型与内置配置不一致");
        }
        Map<String, Object> builtinDriver = asStringObjectMap(builtinDriverValue);
        Map<String, Object> actualDriver = asStringObjectMap(actualDriverValue);
        requireSameKeys(builtinDriver, actualDriver);
        JSONObject driverJson = normalized.optJSONObject("driver");
        if (driverJson == null) {
            throw new IllegalStateException("内置模块不可用");
        }
        int builtinMax = resolveBuiltinMaxTargets(builtin);
        boolean sawMaxTargets = false;
        for (String key : builtinDriver.keySet()) {
            Object expected = builtinDriver.get(key);
            Object actualValue = actualDriver.get(key);
            if ("maxTargets".equals(key)) {
                if (!(actualValue instanceof Long)) {
                    throw new IllegalArgumentException("目标数量必须为整数");
                }
                long value = ((Long) actualValue).longValue();
                if (value < 1L || value > (long) builtinMax) {
                    throw new IllegalArgumentException("目标数量超出允许范围");
                }
                putValue(driverJson, "maxTargets", Integer.valueOf((int) value));
                sawMaxTargets = true;
            } else if ("safeActionLabels".equals(key)) {
                List<String> labels = validatePrefixedArray(expected, actualValue, "driver.safeActionLabels", MAX_SAFE_ACTION_LABELS, new ItemValidator() {
                    @Override
                    public void validate(String item) {
                        if (!isKernelSafeDetailLabel(item)) {
                            throw new IllegalArgumentException("driver.safeActionLabels 只能追加内核只读物流标签");
                        }
                    }
                });
                putStringArray(driverJson, "safeActionLabels", labels);
            } else if ("cardHints".equals(key)) {
                validateAndApplyCardHints(expected, actualValue, driverJson);
            } else {
                compareExact(expected, actualValue);
            }
        }
        if (!sawMaxTargets) {
            throw new IllegalStateException("内置模块不可用");
        }
    }

    private static void validateAndApplyCardHints(Object expectedValue, Object actualValue, JSONObject driverJson) {
        if (!(expectedValue instanceof Map)) {
            throw new IllegalStateException("内置模块不可用");
        }
        if (!(actualValue instanceof Map)) {
            throw new IllegalArgumentException("字段类型与内置配置不一致");
        }
        Map<String, Object> expectedMap = asStringObjectMap(expectedValue);
        Map<String, Object> actualMap = asStringObjectMap(actualValue);
        requireSameKeys(expectedMap, actualMap);
        JSONObject hintsJson = driverJson.optJSONObject("cardHints");
        if (hintsJson == null) {
            throw new IllegalStateException("内置模块不可用");
        }
        for (String key : expectedMap.keySet()) {
            Object expected = expectedMap.get(key);
            Object actual = actualMap.get(key);
            if ("selectorHints".equals(key)) {
                List<String> selectors = validatePrefixedArray(expected, actual, "driver.cardHints.selectorHints", MAX_SELECTOR_HINTS, new ItemValidator() {
                    @Override
                    public void validate(String item) {
                        if (item.length() > MAX_SELECTOR_LENGTH || !APPENDED_SELECTOR_RE.matcher(item).matches()) {
                            throw new IllegalArgumentException("选择器提示只允许追加简单 .class/#id");
                        }
                    }
                });
                putStringArray(hintsJson, "selectorHints", selectors);
            } else {
                compareExact(expected, actual);
            }
        }
    }

    private static void validateAndApplyExtract(Map<String, Object> builtin, Map<String, Object> actual, JSONObject normalized) {
        Object builtinExtractValue = builtin.get("extract");
        Object actualExtractValue = actual.get("extract");
        if (!(builtinExtractValue instanceof Map)) {
            throw new IllegalStateException("内置模块不可用");
        }
        if (!(actualExtractValue instanceof Map)) {
            throw new IllegalArgumentException("字段类型与内置配置不一致");
        }
        Map<String, Object> builtinExtract = asStringObjectMap(builtinExtractValue);
        Map<String, Object> actualExtract = asStringObjectMap(actualExtractValue);
        Set<String> allowed = new HashSet<String>(builtinExtract.keySet());
        allowed.add("pickupCodeLabels");
        allowed.add("pickupPlaceLabels");
        allowed.add("emptyListLabels");
        allowed.add("detailSectionSelectors");
        allowed.add("traceSectionSelectors");
        allowed.add("waybillLabels");
        allowed.add("carrierLabels");
        for (String key : actualExtract.keySet()) {
            if (!allowed.contains(key)) {
                throw new IllegalArgumentException("extract 出现未知字段: " + key);
            }
        }
        for (String key : builtinExtract.keySet()) {
            if (!actualExtract.containsKey(key)) {
                throw new IllegalArgumentException("extract 缺少必要字段: " + key);
            }
        }
        JSONObject extractJson = normalized.optJSONObject("extract");
        if (extractJson == null) {
            throw new IllegalStateException("内置模块不可用");
        }
        final ItemValidator appendedHan = new ItemValidator() {
            @Override
            public void validate(String item) {
                if (item.length() < 2 || item.length() > 24 || !PURE_HAN_2_24_RE.matcher(item).matches()) {
                    throw new IllegalArgumentException("extract 新增词组必须为 2-24 个纯汉字");
                }
                if (DANGEROUS_APPENDED_WORD_RE.matcher(item).find()) {
                    throw new IllegalArgumentException("extract 新增词组包含危险词");
                }
            }
        };
        for (String key : builtinExtract.keySet()) {
            Object expected = builtinExtract.get(key);
            Object actualValue = actualExtract.get(key);
            if ("recommendCutoffHeadings".equals(key)) {
                putStringArray(extractJson, key, validatePrefixedArray(expected, actualValue, "extract." + key, MAX_RECOMMEND_HEADINGS, appendedHan));
            } else if ("carrierPromoNoiseWords".equals(key)) {
                putStringArray(extractJson, key, validatePrefixedArray(expected, actualValue, "extract." + key, MAX_CARRIER_NOISE_WORDS, appendedHan));
            } else if ("extraCurrentStatusKeywords".equals(key)) {
                putStringArray(extractJson, key, validatePrefixedArray(expected, actualValue, "extract." + key, MAX_EXTRA_STATUS_KEYWORDS, appendedHan));
            } else if ("extraHistoryStatusKeywords".equals(key)) {
                putStringArray(extractJson, key, validatePrefixedArray(expected, actualValue, "extract." + key, MAX_EXTRA_STATUS_KEYWORDS, appendedHan));
            } else {
                compareExact(expected, actualValue);
            }
        }
        String[] optionalKeys = {"pickupCodeLabels", "pickupPlaceLabels", "emptyListLabels", "waybillLabels", "carrierLabels"};
        for (int i = 0; i < optionalKeys.length; i++) {
            String key = optionalKeys[i];
            if (actualExtract.containsKey(key)) {
                putStringArray(extractJson, key, validateOptionalLabelArray(key, actualExtract.get(key)));
            }
        }
        String[] optionalSelectorKeys = {"detailSectionSelectors", "traceSectionSelectors"};
        for (int i = 0; i < optionalSelectorKeys.length; i++) {
            String key = optionalSelectorKeys[i];
            if (actualExtract.containsKey(key)) {
                putStringArray(extractJson, key, validateOptionalSelectorArray(key, actualExtract.get(key)));
            }
        }
    }

    private static List<String> validatePrefixedArray(Object expectedValue, Object actualValue, String loc, int maxItems, ItemValidator validator) {
        if (!(expectedValue instanceof List)) {
            throw new IllegalStateException("内置模块不可用");
        }
        if (!(actualValue instanceof List)) {
            throw new IllegalArgumentException(loc + " 应为数组");
        }
        List<?> expectedList = (List<?>) expectedValue;
        List<?> actualList = (List<?>) actualValue;
        if (expectedList.size() > maxItems) {
            throw new IllegalStateException("内置模块不可用");
        }
        if (actualList.size() < expectedList.size()) {
            throw new IllegalArgumentException(loc + " 必须保留原数组前缀");
        }
        if (actualList.size() > maxItems) {
            throw new IllegalArgumentException(loc + " 元素数超过上限 " + maxItems);
        }
        List<String> result = new ArrayList<String>();
        Set<String> seen = new HashSet<String>();
        for (int i = 0; i < expectedList.size(); i++) {
            Object expectedItem = expectedList.get(i);
            if (!(expectedItem instanceof String)) {
                throw new IllegalStateException("内置模块不可用");
            }
            Object actualItem = actualList.get(i);
            if (!(actualItem instanceof String) || !expectedItem.equals(actualItem)) {
                throw new IllegalArgumentException(loc + " 必须保留原数组前缀");
            }
            String prefixItem = (String) expectedItem;
            result.add(prefixItem);
            seen.add(normalizeToken(prefixItem));
        }
        for (int i = expectedList.size(); i < actualList.size(); i++) {
            Object actualItem = actualList.get(i);
            if (!(actualItem instanceof String)) {
                throw new IllegalArgumentException(loc + " 新增元素必须为字符串");
            }
            String item = (String) actualItem;
            validator.validate(item);
            String normalizedItem = normalizeToken(item);
            if (seen.contains(normalizedItem)) {
                throw new IllegalArgumentException(loc + " 拒绝新增重复元素");
            }
            seen.add(normalizedItem);
            result.add(item);
        }
        return result;
    }

    private static List<String> validateOptionalLabelArray(String key, Object value) {
        String loc = "extract." + key;
        if (!(value instanceof List)) {
            throw new IllegalArgumentException(loc + " 应为数组");
        }
        List<?> list = (List<?>) value;
        if (list.size() > MAX_OPTIONAL_LABELS) {
            throw new IllegalArgumentException(loc + " 元素数超过上限 " + MAX_OPTIONAL_LABELS);
        }
        List<String> result = new ArrayList<String>();
        Set<String> seen = new HashSet<String>();
        for (int i = 0; i < list.size(); i++) {
            Object raw = list.get(i);
            if (!(raw instanceof String)) {
                throw new IllegalArgumentException(loc + " 元素必须为字符串");
            }
            String item = (String) raw;
            if (item.length() < 2 || item.length() > 16 || !PURE_HAN_2_16_RE.matcher(item).matches()) {
                throw new IllegalArgumentException(loc + " 元素必须为 2-16 个纯汉字");
            }
            if (DANGEROUS_EXTRACT_WORD_RE.matcher(item).find()) {
                throw new IllegalArgumentException(loc + " 包含危险词");
            }
            if ("pickupCodeLabels".equals(key)) {
                if (!endsWithAny(item, PICKUP_CODE_SUFFIXES)) {
                    throw new IllegalArgumentException(loc + " 必须以取件码类后缀结尾");
                }
            } else if ("pickupPlaceLabels".equals(key)) {
                if (!endsWithAny(item, PICKUP_PLACE_SUFFIXES)) {
                    throw new IllegalArgumentException(loc + " 必须以取件点类后缀结尾");
                }
            } else if ("emptyListLabels".equals(key)) {
                if (!containsAny(item, EMPTY_LIST_MARKERS) || !containsAny(item, EMPTY_LIST_TARGETS)) {
                    throw new IllegalArgumentException(loc + " 必须为明确空单文案");
                }
            } else if ("waybillLabels".equals(key)) {
                if (!endsWithAny(item, WAYBILL_LABEL_SUFFIXES)) {
                    throw new IllegalArgumentException(loc + " 必须以运单号类后缀结尾");
                }
            } else if ("carrierLabels".equals(key)) {
                if (!endsWithAny(item, CARRIER_LABEL_SUFFIXES)) {
                    throw new IllegalArgumentException(loc + " 必须以承运商类后缀结尾");
                }
            } else {
                throw new IllegalArgumentException("extract 出现未知字段: " + key);
            }
            String normalizedItem = normalizeToken(item);
            if (!seen.add(normalizedItem)) {
                throw new IllegalArgumentException(loc + " 存在重复元素");
            }
            result.add(item);
        }
        return result;
    }

    private static List<String> validateOptionalSelectorArray(String key, Object value) {
        String loc = "extract." + key;
        if (!(value instanceof List)) {
            throw new IllegalArgumentException(loc + " 应为数组");
        }
        List<?> list = (List<?>) value;
        if (list.size() > MAX_OPTIONAL_SELECTORS) {
            throw new IllegalArgumentException(loc + " 元素数超过上限 " + MAX_OPTIONAL_SELECTORS);
        }
        List<String> result = new ArrayList<String>();
        Set<String> seen = new HashSet<String>();
        for (int i = 0; i < list.size(); i++) {
            Object raw = list.get(i);
            if (!(raw instanceof String)) {
                throw new IllegalArgumentException(loc + " 元素必须为字符串");
            }
            String item = (String) raw;
            if (item.length() < 2 || item.length() > MAX_SELECTOR_LENGTH || !APPENDED_SELECTOR_RE.matcher(item).matches()) {
                throw new IllegalArgumentException(loc + " 只允许简单 .class/#id 选择器");
            }
            String normalizedItem = normalizeToken(item);
            if (!seen.add(normalizedItem)) {
                throw new IllegalArgumentException(loc + " 存在重复元素");
            }
            result.add(item);
        }
        return result;
    }

    private static boolean isKernelSafeDetailLabel(String label) {
        for (int i = 0; i < KERNEL_SAFE_DETAIL_LABELS.length; i++) {
            if (KERNEL_SAFE_DETAIL_LABELS[i].equals(label)) {
                return true;
            }
        }
        return false;
    }

    private static boolean endsWithAny(String value, String[] suffixes) {
        for (int i = 0; i < suffixes.length; i++) {
            if (value.endsWith(suffixes[i])) {
                return true;
            }
        }
        return false;
    }

    private static boolean containsAny(String value, String[] words) {
        for (int i = 0; i < words.length; i++) {
            if (value.contains(words[i])) {
                return true;
            }
        }
        return false;
    }

    private static String normalizeToken(String value) {
        StringBuilder sb = new StringBuilder(value.length());
        for (int i = 0; i < value.length(); i++) {
            char ch = value.charAt(i);
            if (Character.isWhitespace(ch)) {
                continue;
            }
            sb.append(Character.toLowerCase(ch));
        }
        return sb.toString();
    }

    private static int readConfigMaxTargets(JSONObject config) {
        JSONObject driver = config == null ? null : config.optJSONObject("driver");
        if (driver == null) {
            throw new IllegalStateException("本地模块处理失败");
        }
        Object value = driver.opt("maxTargets");
        if (!(value instanceof Number)) {
            throw new IllegalStateException("本地模块处理失败");
        }
        Number number = (Number) value;
        int n = number.intValue();
        if (number.doubleValue() != (double) n) {
            throw new IllegalStateException("本地模块处理失败");
        }
        return n;
    }

    private static void compareExact(Object expected, Object actual) {
        if (expected instanceof Map) {
            if (!(actual instanceof Map)) {
                throw new IllegalArgumentException("字段类型与内置配置不一致");
            }
            Map<String, Object> expectedMap = asStringObjectMap(expected);
            Map<String, Object> actualMap = asStringObjectMap(actual);
            requireSameKeys(expectedMap, actualMap);
            for (String key : expectedMap.keySet()) {
                compareExact(expectedMap.get(key), actualMap.get(key));
            }
            return;
        }
        if (expected instanceof List) {
            if (!(actual instanceof List)) {
                throw new IllegalArgumentException("字段类型与内置配置不一致");
            }
            List<?> expectedList = (List<?>) expected;
            List<?> actualList = (List<?>) actual;
            if (expectedList.size() != actualList.size()) {
                throw new IllegalArgumentException("字段内容与内置配置不一致");
            }
            for (int i = 0; i < expectedList.size(); i++) {
                compareExact(expectedList.get(i), actualList.get(i));
            }
            return;
        }
        if (expected instanceof String) {
            if (!(actual instanceof String)) {
                throw new IllegalArgumentException("字段类型与内置配置不一致");
            }
            if (!expected.equals(actual)) {
                throw new IllegalArgumentException("字段内容与内置配置不一致");
            }
            return;
        }
        if (expected instanceof Boolean) {
            if (!(actual instanceof Boolean)) {
                throw new IllegalArgumentException("字段类型与内置配置不一致");
            }
            if (!expected.equals(actual)) {
                throw new IllegalArgumentException("字段内容与内置配置不一致");
            }
            return;
        }
        if (expected instanceof Long) {
            if (!(actual instanceof Long)) {
                throw new IllegalArgumentException("字段类型与内置配置不一致");
            }
            if (!expected.equals(actual)) {
                throw new IllegalArgumentException("字段内容与内置配置不一致");
            }
            return;
        }
        if (expected == null) {
            if (actual != null) {
                throw new IllegalArgumentException("字段类型与内置配置不一致");
            }
            return;
        }
        throw new IllegalStateException("内置模块不可用");
    }

    private static void requireSameKeys(Map<String, Object> expected, Map<String, Object> actual) {
        if (actual == null || expected.size() != actual.size() || !expected.keySet().equals(actual.keySet())) {
            throw new IllegalArgumentException("导入内容包含未知字段或缺少必要字段");
        }
    }

    private static Object toJsonValue(Object value) throws JSONException {
        if (value instanceof Map) {
            Map<String, Object> map = asStringObjectMap(value);
            JSONObject object = new JSONObject();
            for (Map.Entry<String, Object> entry : map.entrySet()) {
                object.put(entry.getKey(), toJsonValue(entry.getValue()));
            }
            return object;
        }
        if (value instanceof List) {
            List<?> list = (List<?>) value;
            JSONArray array = new JSONArray();
            for (int i = 0; i < list.size(); i++) {
                array.put(toJsonValue(list.get(i)));
            }
            return array;
        }
        if (value instanceof Long) {
            long number = ((Long) value).longValue();
            if (number >= Integer.MIN_VALUE && number <= Integer.MAX_VALUE) {
                return Integer.valueOf((int) number);
            }
            return value;
        }
        if (value == null) {
            return JSONObject.NULL;
        }
        if (value instanceof String || value instanceof Boolean) {
            return value;
        }
        throw new IllegalStateException("内置模块不可用");
    }

    /* ------------------------------ 内置资产读取 ------------------------------ */

    private static Map<String, Object> loadBuiltinTree(Context c, String id) {
        String assetName = assetNameFor(id);
        if (assetName == null) {
            throw new IllegalArgumentException("不支持的平台标识");
        }
        byte[] bytes = readAssetLimited(c, assetName);
        String text = decodeUtf8Strict(bytes);
        if (text == null) {
            throw new IllegalStateException("内置模块不可用");
        }
        Object parsed;
        try {
            parsed = parseStrictJson(text);
        } catch (IllegalArgumentException e) {
            throw new IllegalStateException("内置模块不可用");
        }
        if (!(parsed instanceof Map)) {
            throw new IllegalStateException("内置模块不可用");
        }
        Map<String, Object> root = asStringObjectMap(parsed);
        Object schemaValue = root.get("schemaVersion");
        if (!(schemaValue instanceof String) || !"1.0".equals(schemaValue)) {
            throw new IllegalStateException("内置模块不可用");
        }
        Object metaValue = root.get("meta");
        if (!(metaValue instanceof Map)) {
            throw new IllegalStateException("内置模块不可用");
        }
        Object idValue = asStringObjectMap(metaValue).get("id");
        if (!(idValue instanceof String) || !id.equals(idValue)) {
            throw new IllegalStateException("内置模块不可用");
        }
        resolveBuiltinMaxTargets(root);
        return root;
    }

    private static int resolveBuiltinMaxTargets(Map<String, Object> builtinTree) {
        Object driverValue = builtinTree.get("driver");
        if (!(driverValue instanceof Map)) {
            throw new IllegalStateException("内置模块不可用");
        }
        Object maxValue = asStringObjectMap(driverValue).get("maxTargets");
        if (!(maxValue instanceof Long)) {
            throw new IllegalStateException("内置模块不可用");
        }
        long max = ((Long) maxValue).longValue();
        if (max < 1L || max > Integer.MAX_VALUE) {
            throw new IllegalStateException("内置模块不可用");
        }
        return (int) max;
    }

    private static String assetNameFor(String id) {
        if ("taobao".equals(id)) {
            return "taobao.module.json";
        }
        if ("jd".equals(id)) {
            return "jd.module.json";
        }
        if ("pdd".equals(id)) {
            return "pdd.module.json";
        }
        return null;
    }

    private static byte[] readAssetLimited(Context c, String assetName) {
        InputStream in = null;
        try {
            AssetManager assets = c.getAssets();
            if (assets == null) {
                throw new IllegalStateException("内置模块不可用");
            }
            in = assets.open(assetName);
            if (in == null) {
                throw new IllegalStateException("内置模块不可用");
            }
            byte[] bytes = readLimited(in, MAX_UTF8_BYTES);
            if (bytes == null) {
                throw new IllegalStateException("内置模块不可用");
            }
            return bytes;
        } catch (IOException e) {
            throw new IllegalStateException("内置模块不可用");
        } finally {
            if (in != null) {
                try {
                    in.close();
                } catch (IOException ignored) {
                    /* ignore */
                }
            }
        }
    }

    /* ------------------------------ 严格 JSON 解析 ------------------------------ */

    private static Object parseStrictJson(String text) {
        if (text == null) {
            throw new IllegalArgumentException("JSON 内容为空");
        }
        if (text.length() > MAX_UTF8_BYTES) {
            throw new IllegalArgumentException("JSON 超过大小限制");
        }
        byte[] utf8 = text.getBytes(StandardCharsets.UTF_8);
        if (utf8.length > MAX_UTF8_BYTES) {
            throw new IllegalArgumentException("JSON 超过大小限制");
        }
        StringReader stringReader = new StringReader(text);
        JsonReader reader = new JsonReader(stringReader);
        reader.setLenient(false);
        try {
            if (reader.peek() == JsonToken.END_DOCUMENT) {
                throw new IllegalArgumentException("JSON 内容为空");
            }
            Object root = parseJsonValue(reader, 0);
            if (reader.peek() != JsonToken.END_DOCUMENT) {
                throw new IllegalArgumentException("JSON 存在尾随内容");
            }
            return root;
        } catch (IOException e) {
            throw new IllegalArgumentException("JSON 格式无效");
        } catch (IllegalStateException e) {
            throw new IllegalArgumentException("JSON 格式无效");
        } catch (NumberFormatException e) {
            throw new IllegalArgumentException("JSON 数字格式无效");
        } finally {
            try {
                reader.close();
            } catch (IOException ignored) {
                /* ignore */
            }
        }
    }

    private static Object parseJsonValue(JsonReader reader, int depth) throws IOException {
        JsonToken token = reader.peek();
        if (token == JsonToken.BEGIN_OBJECT) {
            return parseJsonObject(reader, depth + 1);
        }
        if (token == JsonToken.BEGIN_ARRAY) {
            return parseJsonArray(reader, depth + 1);
        }
        if (token == JsonToken.STRING) {
            return reader.nextString();
        }
        if (token == JsonToken.NUMBER) {
            return parseJsonInteger(reader);
        }
        if (token == JsonToken.BOOLEAN) {
            return Boolean.valueOf(reader.nextBoolean());
        }
        if (token == JsonToken.NULL) {
            reader.nextNull();
            return null;
        }
        throw new IllegalArgumentException("JSON 格式无效");
    }

    private static Map<String, Object> parseJsonObject(JsonReader reader, int depth) throws IOException {
        if (depth > MAX_JSON_DEPTH) {
            throw new IllegalArgumentException("JSON 嵌套过深");
        }
        Map<String, Object> map = new LinkedHashMap<String, Object>();
        Set<String> keys = new HashSet<String>();
        reader.beginObject();
        while (reader.hasNext()) {
            String name = reader.nextName();
            if (!keys.add(name)) {
                throw new IllegalArgumentException("JSON 存在重复键");
            }
            map.put(name, parseJsonValue(reader, depth));
        }
        reader.endObject();
        return map;
    }

    private static List<Object> parseJsonArray(JsonReader reader, int depth) throws IOException {
        if (depth > MAX_JSON_DEPTH) {
            throw new IllegalArgumentException("JSON 嵌套过深");
        }
        List<Object> list = new ArrayList<Object>();
        reader.beginArray();
        while (reader.hasNext()) {
            list.add(parseJsonValue(reader, depth));
        }
        reader.endArray();
        return list;
    }

    private static Long parseJsonInteger(JsonReader reader) throws IOException {
        String raw = reader.nextString();
        if (raw == null || !isJsonInteger(raw)) {
            throw new IllegalArgumentException("JSON 数值类型不匹配");
        }
        try {
            return Long.valueOf(Long.parseLong(raw));
        } catch (NumberFormatException e) {
            throw new IllegalArgumentException("JSON 数字超出范围");
        }
    }

    private static boolean isJsonInteger(String raw) {
        int n = raw.length();
        if (n == 0) {
            return false;
        }
        int i = 0;
        if (raw.charAt(0) == '-') {
            if (n == 1) {
                return false;
            }
            i = 1;
        }
        if (i >= n) {
            return false;
        }
        char first = raw.charAt(i);
        if (first == '0') {
            return i == n - 1;
        }
        if (first < '1' || first > '9') {
            return false;
        }
        for (int j = i + 1; j < n; j++) {
            char ch = raw.charAt(j);
            if (ch < '0' || ch > '9') {
                return false;
            }
        }
        return true;
    }

    /* ------------------------------ 私有 AtomicFile 存储 ------------------------------ */

    private static StoredState readState(Context c, String id) {
        File file = storeFile(c, id);
        AtomicFile atomicFile = new AtomicFile(file);
        byte[] bytes;
        InputStream in = null;
        try {
            in = atomicFile.openRead();
            bytes = readLimited(in, MAX_UTF8_BYTES);
        } catch (IOException e) {
            return null;
        } finally {
            if (in != null) {
                try {
                    in.close();
                } catch (IOException ignored) {
                    /* ignore */
                }
            }
        }
        if (bytes == null) {
            return null;
        }
        String text = decodeUtf8Strict(bytes);
        if (text == null) {
            return null;
        }
        Object parsed;
        try {
            parsed = parseStrictJson(text);
        } catch (IllegalArgumentException e) {
            return null;
        }
        if (!(parsed instanceof Map)) {
            return null;
        }
        Map<String, Object> wrapper = asStringObjectMap(parsed);
        if (wrapper.size() != 3
                || !wrapper.containsKey("version")
                || !wrapper.containsKey("enabled")
                || !wrapper.containsKey("config")) {
            return null;
        }
        Object versionValue = wrapper.get("version");
        if (!(versionValue instanceof Long) || ((Long) versionValue).longValue() != (long) STORE_VERSION) {
            return null;
        }
        Object enabledValue = wrapper.get("enabled");
        if (!(enabledValue instanceof Boolean)) {
            return null;
        }
        Object configValue = wrapper.get("config");
        if (!(configValue instanceof Map)) {
            return null;
        }
        Map<String, Object> configMap = asStringObjectMap(configValue);
        Object metaValue = configMap.get("meta");
        if (!(metaValue instanceof Map)) {
            return null;
        }
        Object configIdValue = asStringObjectMap(metaValue).get("id");
        if (!(configIdValue instanceof String) || !id.equals(configIdValue)) {
            return null;
        }
        Map<String, Object> builtinTree = loadBuiltinTree(c, id);
        JSONObject normalized;
        int maxTargets;
        try {
            normalized = validateAgainstBuiltin(builtinTree, configMap);
            maxTargets = readConfigMaxTargets(normalized);
        } catch (IllegalArgumentException e) {
            return null;
        }
        return new StoredState(((Boolean) enabledValue).booleanValue(), maxTargets, normalized);
    }

    private static void writeState(Context c, String id, boolean enabled, JSONObject config) {
        Map<String, Object> builtinTree = loadBuiltinTree(c, id);
        int builtinMax = resolveBuiltinMaxTargets(builtinTree);
        if (config == null) {
            throw new IllegalStateException("本地模块保存失败");
        }
        int maxTargets;
        try {
            maxTargets = readConfigMaxTargets(config);
        } catch (RuntimeException e) {
            throw new IllegalStateException("本地模块保存失败");
        }
        if (maxTargets < 1 || maxTargets > builtinMax) {
            throw new IllegalStateException("本地模块保存失败");
        }
        byte[] bytes;
        try {
            JSONObject wrapper = new JSONObject();
            wrapper.put("version", Integer.valueOf(STORE_VERSION));
            wrapper.put("enabled", Boolean.valueOf(enabled));
            wrapper.put("config", config);
            bytes = wrapper.toString().getBytes(StandardCharsets.UTF_8);
        } catch (JSONException e) {
            throw new IllegalStateException("本地模块保存失败");
        }
        if (bytes.length > MAX_UTF8_BYTES) {
            throw new IllegalStateException("本地模块保存失败");
        }
        File file = storeFile(c, id);
        AtomicFile atomicFile = new AtomicFile(file);
        FileOutputStream out = null;
        try {
            out = atomicFile.startWrite();
            out.write(bytes);
            out.flush();
            atomicFile.finishWrite(out);
            out = null;
        } catch (IOException e) {
            if (out != null) {
                atomicFile.failWrite(out);
            }
            throw new IllegalStateException("本地模块保存失败");
        }
        StoredState persisted = readState(c, id);
        if (persisted == null || persisted.enabled != enabled || !jsonEquals(persisted.config, config)) {
            throw new IllegalStateException("本地模块保存失败");
        }
    }

    private static boolean jsonEquals(Object left, Object right) {
        if (left == null || left == JSONObject.NULL) {
            return right == null || right == JSONObject.NULL;
        }
        if (right == null || right == JSONObject.NULL) {
            return false;
        }
        if (left instanceof JSONObject && right instanceof JSONObject) {
            JSONObject a = (JSONObject) left;
            JSONObject b = (JSONObject) right;
            if (a.length() != b.length()) {
                return false;
            }
            Iterator<String> keys = a.keys();
            while (keys.hasNext()) {
                String key = keys.next();
                if (!b.has(key)) {
                    return false;
                }
                if (!jsonEquals(a.opt(key), b.opt(key))) {
                    return false;
                }
            }
            return true;
        }
        if (left instanceof JSONArray && right instanceof JSONArray) {
            JSONArray a = (JSONArray) left;
            JSONArray b = (JSONArray) right;
            if (a.length() != b.length()) {
                return false;
            }
            for (int i = 0; i < a.length(); i++) {
                if (!jsonEquals(a.opt(i), b.opt(i))) {
                    return false;
                }
            }
            return true;
        }
        if (left instanceof Number && right instanceof Number) {
            return ((Number) left).doubleValue() == ((Number) right).doubleValue();
        }
        return left.equals(right);
    }

    private static File storeFile(Context c, String id) {
        if (!isBuiltinId(id)) {
            throw new IllegalArgumentException("不支持的平台标识");
        }
        File dir = c.getFilesDir();
        if (dir == null) {
            throw new IllegalStateException("本地模块存储不可用");
        }
        return new File(dir, "qiqu-module-" + id + ".json");
    }

    private static byte[] readLimited(InputStream in, int maxBytes) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[4096];
        int total = 0;
        int read;
        while ((read = in.read(buffer)) != -1) {
            total += read;
            if (total > maxBytes) {
                return null;
            }
            out.write(buffer, 0, read);
        }
        return out.toByteArray();
    }

    private static String decodeUtf8Strict(byte[] bytes) {
        if (bytes == null) {
            return null;
        }
        CharsetDecoder decoder = StandardCharsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT);
        try {
            return decoder.decode(ByteBuffer.wrap(bytes)).toString();
        } catch (CharacterCodingException e) {
            return null;
        }
    }

    /* ------------------------------ 辅助 ------------------------------ */

    private static void requireContext(Context c) {
        if (c == null) {
            throw new IllegalArgumentException("上下文无效");
        }
    }

    private static void requireBuiltinId(String id) {
        if (!isBuiltinId(id)) {
            throw new IllegalArgumentException("不支持的平台标识");
        }
    }

    private static boolean isBuiltinId(String id) {
        if (id == null) {
            return false;
        }
        for (int i = 0; i < BUILTIN_IDS.length; i++) {
            if (BUILTIN_IDS[i].equals(id)) {
                return true;
            }
        }
        return false;
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> asStringObjectMap(Object value) {
        return (Map<String, Object>) value;
    }

    private static final class ModuleConfig {
        final String id;
        final int maxTargets;
        final JSONObject config;

        ModuleConfig(String id, int maxTargets, JSONObject config) {
            this.id = id;
            this.maxTargets = maxTargets;
            this.config = config;
        }
    }

    private static final class StoredState {
        final boolean enabled;
        final int maxTargets;
        final JSONObject config;

        StoredState(boolean enabled, int maxTargets, JSONObject config) {
            this.enabled = enabled;
            this.maxTargets = maxTargets;
            this.config = config;
        }
    }
}
