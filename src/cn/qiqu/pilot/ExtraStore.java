package cn.qiqu.pilot;

import android.content.Context;
import android.net.Uri;
import android.os.Build;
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
import java.nio.charset.CharsetEncoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * 外部声明式模块（schema=2）的严格校验与私有 AtomicFile 存储。
 *
 * 每个外部槽位 1..8 永久绑定一个模块 id 与域名集合，永不改绑到其它模块或域名；
 * 槽位进程固定为 :extra1..:extra8（由 AndroidManifest.xml 声明，WebView 数据目录
 * 后缀由 AGY 的 ExtraActivity$SlotN 负责）。槽位记录只保存启用开关与规范化后的
 * 模块 JSON，不保存任何 Cookie、账号、登录信息或页面原文；账号态由系统 WebView
 * 的独立进程 profile 持有。ExtraStore.config(c, slot) 只返回已验证的纯模块配置。
 */
public final class ExtraStore {

    public static final int MIN_SLOT = 1;
    public static final int MAX_SLOT = 8;
    public static final int SCHEMA_VERSION = 2;

    private static final int STORE_VERSION = 2;
    private static final int MAX_CONFIG_BYTES = 64 * 1024;
    private static final int MAX_STATE_BYTES = 1024 * 1024;
    private static final int MAX_JSON_DEPTH = 8;
    private static final String STATE_FILE = "qiqu-extra-slots-v2.json";

    private static final String[] BUILTIN_ROOTS = {
        "taobao.com", "jd.com", "yangkeduo.com", "pinduoduo.com"
    };
    private static final String[] RESERVED_TLDS = {
        "localhost", "local", "localdomain", "internal", "lan", "home",
        "corp", "test", "invalid", "arpa", "onion"
    };
    private static final Set<String> STEP_WHITELIST = new HashSet<String>();
    static {
        STEP_WHITELIST.add("更多");
        STEP_WHITELIST.add("查看物流");
        STEP_WHITELIST.add("物流详情");
        STEP_WHITELIST.add("订单详情");
        STEP_WHITELIST.add("物流跟踪");
    }

    private ExtraStore() {
    }

    /**
     * 返回指定槽位已验证的外部模块纯 JSON（不包含 enabled/槽位/账号/登录信息）。
     * slot 必须为 1..8；槽位未绑定、模块缺失或持久化内容被篡改/损坏时抛出异常。
     */
    public static JSONObject config(Context c, int slot) throws Exception {
        requireContext(c);
        requireSlot(slot);
        StoreState state = loadState(c);
        SlotRecord record = state.slots.get(Integer.valueOf(slot));
        if (record == null) {
            throw new IllegalArgumentException("该槽位尚未绑定外部模块");
        }
        return record.config;
    }

    /** 严格校验导入文本并返回规范化纯模块配置；检测 id 冲突的域名差异。 */
    public static JSONObject preview(Context c, String raw) throws Exception {
        requireContext(c);
        ValidatedConfig validation = validateExternalConfig(raw);
        StoreState state = loadState(c);
        ensureHostsCompatible(state, validation);
        return validation.config;
    }

    /** 判断文本顶层是否含 schema 字段（用于把 v2 与既有 v1 模板分流）。 */
    public static boolean looksLikeV2(String raw) {
        try {
            Object parsed = parseStrictJson(raw);
            if (!(parsed instanceof Map)) return false;
            return asStringObjectMap(parsed).containsKey("schema");
        } catch (RuntimeException e) {
            return false;
        }
    }

    /** 已绑定槽位编号（升序，1..8）。 */
    public static List<Integer> boundSlots(Context c) throws Exception {
        requireContext(c);
        StoreState state = loadState(c);
        return sortedKeys(state);
    }

    /** 绑定到指定模块 id 的槽位编号（升序）。 */
    public static List<Integer> slotsForModule(Context c, String id) throws Exception {
        requireContext(c);
        if (id == null) throw new IllegalArgumentException("模块标识无效");
        StoreState state = loadState(c);
        List<Integer> out = new ArrayList<Integer>();
        for (Integer slot : sortedKeys(state)) {
            SlotRecord rec = state.slots.get(slot);
            if (rec != null && id.equals(rec.moduleId)) out.add(slot);
        }
        return out;
    }

    /** 已启用（纳入主页顺序同步）的槽位编号（升序）。 */
    public static List<Integer> enabledSlots(Context c) throws Exception {
        requireContext(c);
        StoreState state = loadState(c);
        List<Integer> out = new ArrayList<Integer>();
        for (Integer slot : sortedKeys(state)) {
            SlotRecord rec = state.slots.get(slot);
            if (rec != null && rec.enabled) out.add(slot);
        }
        return out;
    }

    private static List<Integer> sortedKeys(StoreState state) {
        List<Integer> keys = new ArrayList<Integer>(state.slots.keySet());
        java.util.Collections.sort(keys);
        return keys;
    }

    public static boolean isEnabled(Context c, int slot) throws Exception {
        requireContext(c);
        requireSlot(slot);
        StoreState state = loadState(c);
        SlotRecord rec = state.slots.get(Integer.valueOf(slot));
        if (rec == null) throw new IllegalArgumentException("该槽位尚未绑定外部模块");
        return rec.enabled;
    }

    public static void setEnabled(Context c, int slot, boolean enabled) throws Exception {
        requireContext(c);
        requireSlot(slot);
        synchronized (ExtraStore.class) {
            StoreState state = loadState(c);
            SlotRecord rec = state.slots.get(Integer.valueOf(slot));
            if (rec == null) throw new IllegalArgumentException("该槽位尚未绑定外部模块");
            if (rec.enabled == enabled) return;
            SlotRecord changed = new SlotRecord(rec.moduleId, rec.hosts, rec.config, enabled);
            state.slots.put(Integer.valueOf(slot), changed);
            saveState(c, state);
        }
    }

    /**
     * 新增一个独立空白账号槽位并写入给定模块规则。
     * 首次导入与重复导入选择“新增独立空白账号”都走这里；只分配未使用槽位，
     * 绝不覆盖或改绑既有槽位。API<28 拒绝新增。
     */
    public static int addAccount(Context c, String raw) throws Exception {
        requireContext(c);
        if (Build.VERSION.SDK_INT < 28) {
            throw new IllegalArgumentException("新增独立账号需要 Android 9（API 28）及以上系统");
        }
        ValidatedConfig validation = validateExternalConfig(raw);
        synchronized (ExtraStore.class) {
            StoreState state = loadState(c);
            ensureHostsCompatible(state, validation);
            int free = firstFreeSlot(state);
            if (free < 0) {
                throw new IllegalStateException("外部账号槽位已满（最多 8 个独立账号）");
            }
            SlotRecord rec = new SlotRecord(validation.id, validation.hosts,
                validation.config, true);
            state.slots.put(Integer.valueOf(free), rec);
            saveState(c, state);
            return free;
        }
    }

    /**
     * 对同一 id 且同 hosts 的全部已绑定槽位更新规则（不改变槽位编号、账号与域名）。
     * 返回被更新的槽位数量。
     */
    public static int updateAllSlotRules(Context c, String raw) throws Exception {
        requireContext(c);
        ValidatedConfig validation = validateExternalConfig(raw);
        synchronized (ExtraStore.class) {
            StoreState state = loadState(c);
            ensureHostsCompatible(state, validation);
            int updated = 0;
            for (Integer slot : new ArrayList<Integer>(state.slots.keySet())) {
                SlotRecord rec = state.slots.get(slot);
                if (rec == null || !validation.id.equals(rec.moduleId)) continue;
                if (!rec.hostsSet.equals(validation.hostsSet)) {
                    throw new IllegalArgumentException("相同模块标识的域名不一致，已拒绝更新");
                }
                SlotRecord changed = new SlotRecord(rec.moduleId, validation.hosts,
                    validation.config, rec.enabled);
                state.slots.put(slot, changed);
                updated++;
            }
            if (updated == 0) {
                throw new IllegalArgumentException("尚未导入该模块，无法更新槽位规则");
            }
            saveState(c, state);
            return updated;
        }
    }

    /** 删除指定外部槽位绑定记录（原子写盘并复读校验）。 */
    public static boolean removeSlot(Context c, int slot) throws Exception {
        requireContext(c);
        requireSlot(slot);
        synchronized (ExtraStore.class) {
            StoreState state = loadState(c);
            SlotRecord removed = state.slots.remove(Integer.valueOf(slot));
            if (removed == null) return false;
            saveState(c, state);
            return true;
        }
    }

    /** 是否有空闲外部槽位（不抛异常，仅用于 UI 提示；存储损坏时返回 false）。 */
    public static boolean hasFreeSlot(Context c) {
        try {
            return firstFreeSlot(loadState(c)) >= 0;
        } catch (Exception e) {
            return false;
        }
    }

    /* ------------------------------ 存储状态 ------------------------------ */

    private static final class SlotRecord {
        final String moduleId;
        final List<String> hosts;
        final Set<String> hostsSet;
        final JSONObject config;
        final boolean enabled;

        SlotRecord(String moduleId, List<String> hosts, JSONObject config, boolean enabled) {
            this.moduleId = moduleId;
            this.hosts = new ArrayList<String>(hosts);
            this.hostsSet = new LinkedHashSet<String>(hosts);
            this.config = config;
            this.enabled = enabled;
        }
    }

    private static final class StoreState {
        final LinkedHashMap<Integer, SlotRecord> slots = new LinkedHashMap<Integer, SlotRecord>();
    }

    private static final class ValidatedConfig {
        final String id;
        final String name;
        final List<String> hosts;
        final Set<String> hostsSet;
        final JSONObject config;

        ValidatedConfig(String id, String name, List<String> hosts, JSONObject config) {
            this.id = id;
            this.name = name;
            this.hosts = hosts;
            this.hostsSet = new LinkedHashSet<String>(hosts);
            this.config = config;
        }
    }

    private static int firstFreeSlot(StoreState state) {
        for (int slot = MIN_SLOT; slot <= MAX_SLOT; slot++) {
            if (!state.slots.containsKey(Integer.valueOf(slot))) return slot;
        }
        return -1;
    }

    private static void ensureHostsCompatible(StoreState state, ValidatedConfig validation) {
        for (Integer slot : state.slots.keySet()) {
            SlotRecord rec = state.slots.get(slot);
            if (rec == null || !validation.id.equals(rec.moduleId)) continue;
            if (!rec.hostsSet.equals(validation.hostsSet)) {
                throw new IllegalArgumentException("相同模块标识的域名与已有账号不一致，已拒绝导入");
            }
        }
    }

    private static StoreState loadState(Context c) throws Exception {
        File file = stateFile(c);
        if (!file.exists()) return new StoreState();
        byte[] bytes;
        InputStream in = null;
        try {
            AtomicFile atomicFile = new AtomicFile(file);
            in = atomicFile.openRead();
            bytes = readLimited(in, MAX_STATE_BYTES);
        } catch (IOException e) {
            throw new IllegalStateException("外部模块存储不可用");
        } finally {
            if (in != null) {
                try { in.close(); } catch (IOException ignored) { /* ignore */ }
            }
        }
        if (bytes == null) throw new IllegalStateException("外部模块存储超过大小限制");
        String text = decodeUtf8Strict(bytes);
        if (text == null) throw new IllegalStateException("外部模块存储编码无效");
        Object parsed;
        try {
            parsed = parseStrictJson(text, MAX_STATE_BYTES);
        } catch (IllegalArgumentException e) {
            throw new IllegalStateException("外部模块存储内容无效");
        }
        if (!(parsed instanceof Map)) throw new IllegalStateException("外部模块存储内容无效");
        Map<String, Object> root = asStringObjectMap(parsed);
        requireExactKeys(root, "version", "slots");
        long version = requireLong(root, "version");
        if (version != (long) STORE_VERSION) {
            throw new IllegalStateException("外部模块存储版本不支持");
        }
        Object slotsValue = root.get("slots");
        if (!(slotsValue instanceof Map)) throw new IllegalStateException("外部模块存储内容无效");
        Map<String, Object> slotsMap = asStringObjectMap(slotsValue);
        StoreState state = new StoreState();
        Map<String, Set<String>> moduleHosts = new HashMap<String, Set<String>>();
        for (Map.Entry<String, Object> entry : slotsMap.entrySet()) {
            int slot = parseSlotKey(entry.getKey());
            Object wrapperValue = entry.getValue();
            if (!(wrapperValue instanceof Map)) throw new IllegalStateException("外部模块存储内容无效");
            Map<String, Object> wrapper = asStringObjectMap(wrapperValue);
            requireExactKeys(wrapper, "enabled", "config");
            Object enabledValue = wrapper.get("enabled");
            if (!(enabledValue instanceof Boolean)) throw new IllegalStateException("外部模块存储内容无效");
            Object configValue = wrapper.get("config");
            if (!(configValue instanceof Map)) throw new IllegalStateException("外部模块存储内容无效");
            ValidatedConfig validation = validateConfigMap(asStringObjectMap(configValue));
            Set<String> seenHosts = moduleHosts.get(validation.id);
            if (seenHosts != null && !seenHosts.equals(validation.hostsSet)) {
                throw new IllegalStateException("外部模块存储域名不一致");
            }
            moduleHosts.put(validation.id, validation.hostsSet);
            state.slots.put(Integer.valueOf(slot), new SlotRecord(
                validation.id, validation.hosts, validation.config,
                ((Boolean) enabledValue).booleanValue()));
        }
        return state;
    }

    private static void saveState(Context c, StoreState state) throws Exception {
        JSONObject root = new JSONObject();
        try {
            root.put("version", STORE_VERSION);
            JSONObject slotsObj = new JSONObject();
            for (Map.Entry<Integer, SlotRecord> entry : state.slots.entrySet()) {
                SlotRecord rec = entry.getValue();
                JSONObject wrapper = new JSONObject();
                wrapper.put("enabled", rec.enabled);
                wrapper.put("config", rec.config);
                slotsObj.put(String.valueOf(entry.getKey().intValue()), wrapper);
            }
            root.put("slots", slotsObj);
        } catch (JSONException e) {
            throw new IllegalStateException("外部模块存储序列化失败");
        }
        byte[] bytes = root.toString().getBytes(StandardCharsets.UTF_8);
        if (bytes.length > MAX_STATE_BYTES) {
            throw new IllegalStateException("外部模块存储超过大小限制");
        }
        File file = stateFile(c);
        try {
            writeAtomicFile(file, bytes);
        } catch (IOException e) {
            throw new IllegalStateException("外部模块保存失败");
        }
        StoreState persisted = loadState(c);
        if (persisted.slots.size() != state.slots.size()) {
            throw new IllegalStateException("外部模块保存校验失败");
        }
        for (Map.Entry<Integer, SlotRecord> entry : state.slots.entrySet()) {
            SlotRecord expected = entry.getValue();
            SlotRecord actual = persisted.slots.get(entry.getKey());
            if (actual == null || actual.enabled != expected.enabled
                || !expected.moduleId.equals(actual.moduleId)
                || !expected.hostsSet.equals(actual.hostsSet)
                || !expected.config.toString().equals(actual.config.toString())) {
                throw new IllegalStateException("外部模块保存校验失败");
            }
        }
    }

    private static int parseSlotKey(String key) {
        if (key == null) throw new IllegalStateException("外部模块存储槽位无效");
        for (int slot = MIN_SLOT; slot <= MAX_SLOT; slot++) {
            if (String.valueOf(slot).equals(key)) return slot;
        }
        throw new IllegalStateException("外部模块存储槽位无效");
    }

    /* ------------------------------ 外部 v2 严格校验 ------------------------------ */

    private static ValidatedConfig validateExternalConfig(String raw) {
        if (raw == null || raw.isEmpty()) {
            throw new IllegalArgumentException("模块配置为空");
        }
        byte[] utf8 = encodeStrictUtf8(raw, MAX_CONFIG_BYTES);
        if (utf8 == null) {
            throw new IllegalArgumentException("模块配置超过 64 KiB 或编码无效");
        }
        Object parsed = parseStrictJson(raw);
        if (!(parsed instanceof Map)) {
            throw new IllegalArgumentException("模块配置必须为 JSON 对象");
        }
        return validateConfigMap(asStringObjectMap(parsed));
    }

    private static ValidatedConfig validateConfigMap(Map<String, Object> root) {
        String officialSig = null;
        if (root != null && root.containsKey("officialSig")) {
            officialSig = requireString(root, "officialSig", 1, 160);
            Map<String, Object> coreMap = new LinkedHashMap<String, Object>(root);
            coreMap.remove("officialSig");
            requireExactKeys(coreMap, "schema", "id", "name", "hosts", "loginUrl",
                "listUrl", "desktop", "driver", "extract");
            root = coreMap;
        } else {
            requireExactKeys(root, "schema", "id", "name", "hosts", "loginUrl",
                "listUrl", "desktop", "driver", "extract");
        }
        long schema = requireLong(root, "schema");
        if (schema != (long) SCHEMA_VERSION) {
            throw new IllegalArgumentException("仅支持 schema 为 2 的外部模块");
        }
        String id = requireString(root, "id", 2, 32);
        validateModuleId(id);
        String name = requireString(root, "name", 1, 40);
        validateDisplayName(name);

        Object hostsValue = root.get("hosts");
        List<String> hosts = validateHosts(hostsValue);
        Set<String> hostsSet = new LinkedHashSet<String>(hosts);

        String loginUrl = requireString(root, "loginUrl", 8, 1024);
        validateHttpsUrl(loginUrl, hostsSet);
        String listUrl = requireString(root, "listUrl", 8, 1024);
        validateHttpsUrl(listUrl, hostsSet);
        boolean desktop = requireBoolean(root, "desktop");

        Object driverValue = root.get("driver");
        if (!(driverValue instanceof Map)) throw new IllegalArgumentException("模块 driver 字段格式无效");
        Map<String, Object> driver = asStringObjectMap(driverValue);
        requireExactKeys(driver, "card", "link", "next", "detail", "exclude",
            "include", "empty", "login", "steps", "maxTargets");
        String card = validateSelector(requireString(driver, "card", 1, 128), false);
        String link = validateSelector(requireString(driver, "link", 1, 128), false);
        String next = validateSelector(requireString(driver, "next", 0, 128), true);
        String detail = validateSelector(requireString(driver, "detail", 1, 128), false);
        List<String> exclude = validateWords(driver.get("exclude"), "exclude", 0, 24, 24);
        List<String> include = validateWords(driver.get("include"), "include", 0, 24, 24);
        List<String> empty = validateWords(driver.get("empty"), "empty", 1, 12, 24);
        List<String> login = validateWords(driver.get("login"), "login", 1, 12, 24);
        List<String> steps = validateSteps(driver.get("steps"));
        long maxTargetsLong = requireIntegerInRange(driver, "maxTargets", 1, 20);
        int maxTargets = (int) maxTargetsLong;

        Object extractValue = root.get("extract");
        if (!(extractValue instanceof Map)) throw new IllegalArgumentException("模块 extract 字段格式无效");
        Map<String, Object> extract = asStringObjectMap(extractValue);
        requireExactKeys(extract, "code", "place", "carrier", "number", "status");
        List<String> code = validateWords(extract.get("code"), "code", 1, 24, 24);
        List<String> place = validateWords(extract.get("place"), "place", 1, 24, 24);
        List<String> carrier = validateWords(extract.get("carrier"), "carrier", 1, 24, 24);
        List<String> number = validateWords(extract.get("number"), "number", 1, 24, 24);
        List<String> status = validateWords(extract.get("status"), "status", 1, 24, 24);

        JSONObject config = buildCanonicalConfig(id, name, hosts, loginUrl, listUrl,
            desktop, card, link, next, detail, exclude, include, empty, login,
            steps, maxTargets, code, place, carrier, number, status);
        if (officialSig != null) {
            if (!OfficialModuleVerifier.verifyV2(config, officialSig)) {
                throw new IllegalArgumentException("官方签名校验失败，已阻止冒充官方模块（若需作为非官方模块导入，请移除 officialSig 字段）");
            }
            try {
                config.put("officialSig", officialSig);
            } catch (JSONException e) {
                throw new IllegalStateException("模块配置规范化失败");
            }
        }
        return new ValidatedConfig(id, name, hosts, config);
    }

    private static JSONObject buildCanonicalConfig(String id, String name,
            List<String> hosts, String loginUrl, String listUrl, boolean desktop,
            String card, String link, String next, String detail,
            List<String> exclude, List<String> include, List<String> empty,
            List<String> login, List<String> steps, int maxTargets,
            List<String> code, List<String> place, List<String> carrier,
            List<String> number, List<String> status) {
        try {
            JSONObject config = new JSONObject();
            config.put("schema", SCHEMA_VERSION);
            config.put("id", id);
            config.put("name", name);
            config.put("hosts", toJsonArray(hosts));
            config.put("loginUrl", loginUrl);
            config.put("listUrl", listUrl);
            config.put("desktop", desktop);
            JSONObject driver = new JSONObject();
            driver.put("card", card);
            driver.put("link", link);
            driver.put("next", next);
            driver.put("detail", detail);
            driver.put("exclude", toJsonArray(exclude));
            driver.put("include", toJsonArray(include));
            driver.put("empty", toJsonArray(empty));
            driver.put("login", toJsonArray(login));
            driver.put("steps", toJsonArray(steps));
            driver.put("maxTargets", maxTargets);
            config.put("driver", driver);
            JSONObject extract = new JSONObject();
            extract.put("code", toJsonArray(code));
            extract.put("place", toJsonArray(place));
            extract.put("carrier", toJsonArray(carrier));
            extract.put("number", toJsonArray(number));
            extract.put("status", toJsonArray(status));
            config.put("extract", extract);
            return config;
        } catch (JSONException e) {
            throw new IllegalStateException("模块配置规范化失败");
        }
    }

    private static JSONArray toJsonArray(List<String> values) {
        JSONArray arr = new JSONArray();
        for (int i = 0; i < values.size(); i++) {
            arr.put(values.get(i));
        }
        return arr;
    }

    private static void validateModuleId(String id) {
        if (id == null || id.length() < 2 || id.length() > 32) {
            throw new IllegalArgumentException("模块 id 长度无效");
        }
        if (id.charAt(0) < 'a' || id.charAt(0) > 'z') {
            throw new IllegalArgumentException("模块 id 格式无效");
        }
        for (int i = 0; i < id.length(); i++) {
            char ch = id.charAt(i);
            boolean ok = (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9')
                || ch == '_' || ch == '-';
            if (!ok) throw new IllegalArgumentException("模块 id 格式无效");
        }
        if ("taobao".equals(id) || "jd".equals(id) || "pdd".equals(id)) {
            throw new IllegalArgumentException("模块 id 不得与内置平台冲突");
        }
    }

    private static void validateDisplayName(String name) {
        if (name == null || name.length() < 1 || name.length() > 40) {
            throw new IllegalArgumentException("模块名称长度无效");
        }
        if (!name.equals(name.trim())) {
            throw new IllegalArgumentException("模块名称首尾不得有空格");
        }
        boolean hasNonSpace = false;
        for (int i = 0; i < name.length(); i++) {
            char ch = name.charAt(i);
            boolean ok = (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')
                || (ch >= '0' && ch <= '9') || ch == '-' || ch == ' '
                || (ch >= 0x4e00 && ch <= 0x9fff);
            if (!ok) throw new IllegalArgumentException("模块名称仅允许中英数字、空格及短横线");
            if (ch != ' ') hasNonSpace = true;
        }
        if (!hasNonSpace) throw new IllegalArgumentException("模块名称不得为空白");
    }

    private static List<String> validateHosts(Object value) {
        if (!(value instanceof List)) throw new IllegalArgumentException("hosts 必须为数组");
        List<?> list = (List<?>) value;
        if (list.size() < 1 || list.size() > 8) {
            throw new IllegalArgumentException("hosts 数量必须在 1 到 8 之间");
        }
        List<String> out = new ArrayList<String>();
        Set<String> seen = new HashSet<String>();
        for (int i = 0; i < list.size(); i++) {
            Object item = list.get(i);
            if (!(item instanceof String)) throw new IllegalArgumentException("hosts 项必须为字符串");
            String host = (String) item;
            validatePublicHostname(host);
            if (!seen.add(host)) throw new IllegalArgumentException("hosts 不得包含重复域名");
            out.add(host);
        }
        return out;
    }

    private static void validatePublicHostname(String host) {
        if (host == null || host.length() < 4 || host.length() > 253) {
            throw new IllegalArgumentException("域名长度无效");
        }
        if (!host.equals(host.toLowerCase(Locale.ROOT))) {
            throw new IllegalArgumentException("域名必须使用小写规范形式");
        }
        if (host.startsWith(".") || host.endsWith(".") || host.indexOf("..") >= 0) {
            throw new IllegalArgumentException("域名格式无效");
        }
        for (int i = 0; i < host.length(); i++) {
            char ch = host.charAt(i);
            boolean ok = (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9')
                || ch == '.' || ch == '-';
            if (!ok) throw new IllegalArgumentException("域名格式无效");
        }
        String[] labels = host.split("\\.", -1);
        if (labels.length < 2) {
            throw new IllegalArgumentException("仅允许合法公网域名，不接受单标签或本地主机");
        }
        for (int i = 0; i < labels.length; i++) {
            String label = labels[i];
            if (label.length() < 1 || label.length() > 63) {
                throw new IllegalArgumentException("域名标签长度无效");
            }
            if (label.charAt(0) == '-' || label.charAt(label.length() - 1) == '-') {
                throw new IllegalArgumentException("域名标签不得以短横线开头或结尾");
            }
            for (int j = 0; j < label.length(); j++) {
                char ch = label.charAt(j);
                boolean ok = (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '-';
                if (!ok) throw new IllegalArgumentException("域名标签格式无效");
            }
        }
        String tld = labels[labels.length - 1];
        if (tld.length() < 2) throw new IllegalArgumentException("顶级域名格式无效");
        for (int i = 0; i < tld.length(); i++) {
            char ch = tld.charAt(i);
            if (ch < 'a' || ch > 'z') {
                throw new IllegalArgumentException("顶级域名格式无效");
            }
        }
        for (int i = 0; i < RESERVED_TLDS.length; i++) {
            if (tld.equals(RESERVED_TLDS[i])) {
                throw new IllegalArgumentException("拒绝本地或保留用途域名");
            }
        }
        if ("localhost".equals(host) || "local".equals(host) || "localdomain".equals(host)) {
            throw new IllegalArgumentException("拒绝本地域名");
        }
        for (int i = 0; i < BUILTIN_ROOTS.length; i++) {
            String root = BUILTIN_ROOTS[i];
            if (host.equals(root) || host.endsWith("." + root)) {
                throw new IllegalArgumentException("拒绝内置平台域名及其子域");
            }
        }
    }

    private static void validateHttpsUrl(String url, Set<String> hosts) {
        if (url == null || url.length() < 8 || url.length() > 1024) {
            throw new IllegalArgumentException("URL 长度无效");
        }
        if (!url.startsWith("https://")) {
            throw new IllegalArgumentException("URL 必须为无端口、无 userInfo 的 https 地址");
        }
        for (int i = 0; i < url.length(); i++) {
            char ch = url.charAt(i);
            if (ch <= 0x20 || ch >= 0x7f || ch == '\\') {
                throw new IllegalArgumentException("URL 含非法字符");
            }
        }
        Uri uri;
        try {
            uri = Uri.parse(url);
        } catch (RuntimeException e) {
            throw new IllegalArgumentException("URL 格式无效");
        }
        if (!"https".equals(uri.getScheme())) {
            throw new IllegalArgumentException("URL 必须使用 https");
        }
        String host = uri.getHost();
        if (host == null || !hosts.contains(host)) {
            throw new IllegalArgumentException("URL 域名不在 hosts 白名单内");
        }
        String authority = uri.getEncodedAuthority();
        if (authority == null || !authority.equals(host)) {
            throw new IllegalArgumentException("URL 不得包含端口或 userInfo");
        }
        String path = uri.getEncodedPath();
        if (path != null && (path.indexOf("..") >= 0 || path.indexOf('\\') >= 0)) {
            throw new IllegalArgumentException("URL 路径无效");
        }
    }

    private static String validateSelector(String selector, boolean allowEmpty) {
        if (selector == null) throw new IllegalArgumentException("选择器无效");
        if (selector.isEmpty()) {
            if (allowEmpty) return "";
            throw new IllegalArgumentException("选择器不得为空");
        }
        if (selector.length() > 128) throw new IllegalArgumentException("选择器超过长度限制");
        if (selector.charAt(0) == ' ' || selector.charAt(selector.length() - 1) == ' ') {
            throw new IllegalArgumentException("选择器不得以空格开头或结尾");
        }
        if (selector.indexOf("  ") >= 0 || selector.indexOf('\t') >= 0
            || selector.indexOf('\n') >= 0 || selector.indexOf('\r') >= 0) {
            throw new IllegalArgumentException("选择器只允许单空格分隔");
        }
        String[] parts = selector.split(" ", -1);
        if (parts.length > 6) throw new IllegalArgumentException("选择器层级过深");
        for (int i = 0; i < parts.length; i++) {
            validateSelectorPart(parts[i]);
        }
        return selector;
    }

    private static void validateSelectorPart(String part) {
        if (part == null || part.isEmpty() || part.length() > 64) {
            throw new IllegalArgumentException("选择器片段无效");
        }
        int i = 0;
        int n = part.length();
        boolean has = false;
        if (part.charAt(0) >= 'a' && part.charAt(0) <= 'z') {
            i = 1;
            while (i < n) {
                char ch = part.charAt(i);
                boolean ok = (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '-';
                if (!ok) break;
                i++;
            }
            has = true;
        }
        while (i < n) {
            char marker = part.charAt(i);
            if (marker != '.' && marker != '#') {
                throw new IllegalArgumentException("选择器仅允许简单标签、类名、id 及空格组合");
            }
            i++;
            int start = i;
            while (i < n && isSelectorIdentChar(part.charAt(i))) i++;
            if (i == start) throw new IllegalArgumentException("选择器标识为空");
            char first = part.charAt(start);
            boolean firstOk = (first >= 'A' && first <= 'Z') || (first >= 'a' && first <= 'z')
                || first == '_';
            if (!firstOk) throw new IllegalArgumentException("选择器标识起始字符无效");
            has = true;
        }
        if (!has) throw new IllegalArgumentException("选择器片段无效");
    }

    private static boolean isSelectorIdentChar(char ch) {
        return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')
            || (ch >= '0' && ch <= '9') || ch == '_' || ch == '-';
    }

    private static List<String> validateWords(Object value, String field, int minItems,
                                              int maxItems, int maxLen) {
        if (!(value instanceof List)) throw new IllegalArgumentException("字段必须为字符串数组");
        List<?> list = (List<?>) value;
        if (list.size() < minItems || list.size() > maxItems) {
            throw new IllegalArgumentException("数组长度超出允许范围");
        }
        List<String> out = new ArrayList<String>();
        Set<String> seen = new HashSet<String>();
        for (int i = 0; i < list.size(); i++) {
            Object item = list.get(i);
            if (!(item instanceof String)) throw new IllegalArgumentException("文本词项必须为字符串");
            String word = (String) item;
            validateWord(word, maxLen);
            if (!seen.add(word)) throw new IllegalArgumentException("文本词项不得重复");
            out.add(word);
        }
        return out;
    }

    private static void validateWord(String word, int maxLen) {
        if (word == null || word.isEmpty() || word.length() > maxLen) {
            throw new IllegalArgumentException("文本词项长度无效");
        }
        if (!word.equals(word.trim())) {
            throw new IllegalArgumentException("文本词项首尾不得有空白");
        }
        String lower = word.toLowerCase(Locale.ROOT);
        if (lower.indexOf("javascript:") >= 0) {
            throw new IllegalArgumentException("文本词项不得包含脚本协议");
        }
        for (int i = 0; i < word.length(); i++) {
            char ch = word.charAt(i);
            if (ch < 0x20 || ch == 0x7f || (ch >= 0x80 && ch <= 0x9f)
                || ch == 0x2028 || ch == 0x2029 || ch == 0x200b || ch == 0x200c
                || ch == 0x200d || ch == 0xfeff || ch == '<' || ch == '>'
                || ch == '\\' || ch == '`') {
                throw new IllegalArgumentException("文本词项含非法字符");
            }
            if (Character.isHighSurrogate(ch)) {
                if (i + 1 >= word.length() || !Character.isLowSurrogate(word.charAt(i + 1))) {
                    throw new IllegalArgumentException("文本词项编码无效");
                }
                i++;
            } else if (Character.isLowSurrogate(ch)) {
                throw new IllegalArgumentException("文本词项编码无效");
            }
        }
    }

    private static List<String> validateSteps(Object value) {
        List<String> steps = validateWords(value, "steps", 0, 5, 16);
        for (int i = 0; i < steps.size(); i++) {
            if (!STEP_WHITELIST.contains(steps.get(i))) {
                throw new IllegalArgumentException("steps 仅允许内核只读词");
            }
        }
        return steps;
    }

    private static long requireLong(Map<String, Object> map, String key) {
        Object value = map.get(key);
        if (!(value instanceof Long)) {
            throw new IllegalArgumentException("字段类型无效: " + key);
        }
        return ((Long) value).longValue();
    }

    private static long requireIntegerInRange(Map<String, Object> map, String key,
                                              long min, long max) {
        long value = requireLong(map, key);
        if (value < min || value > max) {
            throw new IllegalArgumentException("字段数值超出范围: " + key);
        }
        return value;
    }

    private static boolean requireBoolean(Map<String, Object> map, String key) {
        Object value = map.get(key);
        if (!(value instanceof Boolean)) {
            throw new IllegalArgumentException("字段类型无效: " + key);
        }
        return ((Boolean) value).booleanValue();
    }

    private static String requireString(Map<String, Object> map, String key,
                                        int minLen, int maxLen) {
        Object value = map.get(key);
        if (!(value instanceof String)) {
            throw new IllegalArgumentException("字段类型无效: " + key);
        }
        String s = (String) value;
        if (s.length() < minLen || s.length() > maxLen) {
            throw new IllegalArgumentException("字段长度超出范围: " + key);
        }
        return s;
    }

    private static void requireExactKeys(Map<String, Object> map, String... keys) {
        if (map == null || map.size() != keys.length) {
            throw new IllegalArgumentException("字段缺失或包含未知字段");
        }
        for (int i = 0; i < keys.length; i++) {
            if (!map.containsKey(keys[i])) {
                throw new IllegalArgumentException("字段缺失或包含未知字段");
            }
        }
    }

    /* ------------------------------ 严格 JSON 与 AtomicFile ------------------------------ */

    private static Object parseStrictJson(String text) {
        return parseStrictJson(text, MAX_CONFIG_BYTES);
    }

    static Object parseStrictJson(String text, int maxBytes) {
        if (text == null) throw new IllegalArgumentException("JSON 内容为空");
        if (text.length() > maxBytes) throw new IllegalArgumentException("JSON 超过大小限制");
        byte[] utf8 = text.getBytes(StandardCharsets.UTF_8);
        if (utf8.length > maxBytes) throw new IllegalArgumentException("JSON 超过大小限制");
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
            try { reader.close(); } catch (IOException ignored) { /* ignore */ }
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
        if (depth > MAX_JSON_DEPTH) throw new IllegalArgumentException("JSON 嵌套过深");
        Map<String, Object> map = new LinkedHashMap<String, Object>();
        Set<String> keys = new HashSet<String>();
        reader.beginObject();
        while (reader.hasNext()) {
            String name = reader.nextName();
            if (!keys.add(name)) throw new IllegalArgumentException("JSON 存在重复键");
            map.put(name, parseJsonValue(reader, depth));
        }
        reader.endObject();
        return map;
    }

    private static List<Object> parseJsonArray(JsonReader reader, int depth) throws IOException {
        if (depth > MAX_JSON_DEPTH) throw new IllegalArgumentException("JSON 嵌套过深");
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
        if (n == 0) return false;
        int i = 0;
        if (raw.charAt(0) == '-') {
            if (n == 1) return false;
            i = 1;
        }
        if (i >= n) return false;
        char first = raw.charAt(i);
        if (first == '0') return i == n - 1;
        if (first < '1' || first > '9') return false;
        for (int j = i + 1; j < n; j++) {
            char ch = raw.charAt(j);
            if (ch < '0' || ch > '9') return false;
        }
        return true;
    }

    static byte[] encodeStrictUtf8(String raw, int maxBytes) {
        if (raw == null) return null;
        if (raw.length() > maxBytes) return null;
        try {
            CharsetEncoder encoder = StandardCharsets.UTF_8.newEncoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT);
            ByteBuffer encoded = encoder.encode(java.nio.CharBuffer.wrap(raw));
            byte[] bytes = new byte[encoded.remaining()];
            encoded.get(bytes);
            if (bytes.length > maxBytes) return null;
            return bytes;
        } catch (CharacterCodingException e) {
            return null;
        } catch (RuntimeException e) {
            return null;
        }
    }

    static String decodeUtf8Strict(byte[] bytes) {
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

    static byte[] readLimited(InputStream in, int maxBytes) throws IOException {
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

    static void writeAtomicFile(File file, byte[] bytes) throws IOException {
        if (file == null) throw new IOException("file unavailable");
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
            throw e;
        }
    }

    static byte[] readAtomicFile(File file, int maxBytes) throws IOException {
        AtomicFile atomicFile = new AtomicFile(file);
        InputStream in = null;
        try {
            in = atomicFile.openRead();
            return readLimited(in, maxBytes);
        } finally {
            if (in != null) {
                try { in.close(); } catch (IOException ignored) { /* ignore */ }
            }
        }
    }

    static File stateFile(Context c, String name) {
        requireContext(c);
        File dir = c.getFilesDir();
        if (dir == null) throw new IllegalStateException("应用私有存储不可用");
        return new File(dir, name);
    }

    private static File stateFile(Context c) {
        return stateFile(c, STATE_FILE);
    }

    private static void requireContext(Context c) {
        if (c == null) throw new IllegalArgumentException("上下文无效");
    }

    private static void requireSlot(int slot) {
        if (slot < MIN_SLOT || slot > MAX_SLOT) {
            throw new IllegalArgumentException("槽位必须为 1 到 8 的整数");
        }
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> asStringObjectMap(Object value) {
        return (Map<String, Object>) value;
    }
}
