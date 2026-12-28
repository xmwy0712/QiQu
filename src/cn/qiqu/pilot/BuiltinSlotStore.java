package cn.qiqu.pilot;

import android.content.Context;
import android.os.Build;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 内置三站副账号槽位（1..8）私有 AtomicFile 存储。
 *
 * 每个槽位永久绑定一个内置平台与独立隔离进程（:builtin1..:builtin8）及固定 WebView
 * profile 后缀；只保存平台标识与启用开关，不保存账号、Cookie 或登录信息。
 * 同一槽位永不改绑平台或账号；新增账号只分配未使用槽位。API<28 拒绝新增。
 */
public final class BuiltinSlotStore {

    public static final int MIN_SLOT = 1;
    public static final int MAX_SLOT = 8;

    private static final int STORE_VERSION = 1;
    private static final int MAX_STATE_BYTES = 64 * 1024;
    private static final String STATE_FILE = "qiqu-builtin-slots-v1.json";
    private static final String[] PLATFORMS = {"taobao", "jd", "pdd"};

    private BuiltinSlotStore() {
    }

    /** 新增一个独立空白内置副账号，返回分配到的槽位编号（1..8）。 */
    public static int addAccount(Context c, String platform) throws Exception {
        requireContext(c);
        if (Build.VERSION.SDK_INT < 28) {
            throw new IllegalArgumentException("新增独立账号需要 Android 9（API 28）及以上系统");
        }
        requirePlatform(platform);
        synchronized (BuiltinSlotStore.class) {
            StoreState state = loadState(c);
            int free = firstFreeSlot(state);
            if (free < 0) {
                throw new IllegalStateException("内置副账号槽位已满（最多 8 个）");
            }
            state.slots.put(Integer.valueOf(free), new SlotRecord(platform, true));
            saveState(c, state);
            return free;
        }
    }

    /** 槽位绑定的内置平台 id；未绑定返回 null；存储损坏抛出异常。 */
    public static String platformForSlot(Context c, int slot) throws Exception {
        requireContext(c);
        requireSlot(slot);
        SlotRecord rec = loadState(c).slots.get(Integer.valueOf(slot));
        return rec == null ? null : rec.platform;
    }

    public static boolean isEnabled(Context c, int slot) throws Exception {
        requireContext(c);
        requireSlot(slot);
        SlotRecord rec = loadState(c).slots.get(Integer.valueOf(slot));
        if (rec == null) throw new IllegalArgumentException("该槽位尚未绑定内置副账号");
        return rec.enabled;
    }

    public static void setEnabled(Context c, int slot, boolean enabled) throws Exception {
        requireContext(c);
        requireSlot(slot);
        synchronized (BuiltinSlotStore.class) {
            StoreState state = loadState(c);
            SlotRecord rec = state.slots.get(Integer.valueOf(slot));
            if (rec == null) throw new IllegalArgumentException("该槽位尚未绑定内置副账号");
            if (rec.enabled == enabled) return;
            state.slots.put(Integer.valueOf(slot), new SlotRecord(rec.platform, enabled));
            saveState(c, state);
        }
    }

    public static List<Integer> boundSlots(Context c) throws Exception {
        requireContext(c);
        return sortedKeys(loadState(c));
    }

    public static List<Integer> slotsForPlatform(Context c, String platform) throws Exception {
        requireContext(c);
        requirePlatform(platform);
        StoreState state = loadState(c);
        List<Integer> out = new ArrayList<Integer>();
        for (Integer slot : sortedKeys(state)) {
            SlotRecord rec = state.slots.get(slot);
            if (rec != null && platform.equals(rec.platform)) out.add(slot);
        }
        return out;
    }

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

    /** 删除指定内置副账号槽位绑定记录（原子写盘并复读校验）。 */
    public static boolean removeSlot(Context c, int slot) throws Exception {
        requireContext(c);
        requireSlot(slot);
        synchronized (BuiltinSlotStore.class) {
            StoreState state = loadState(c);
            SlotRecord removed = state.slots.remove(Integer.valueOf(slot));
            if (removed == null) return false;
            saveState(c, state);
            return true;
        }
    }

    public static boolean hasFreeSlot(Context c) {
        try {
            return firstFreeSlot(loadState(c)) >= 0;
        } catch (Exception e) {
            return false;
        }
    }

    public static String platformLabel(String platform) {
        if ("taobao".equals(platform)) return "淘宝";
        if ("jd".equals(platform)) return "京东";
        if ("pdd".equals(platform)) return "拼多多";
        return "未知平台";
    }

    public static int platformIndex(String platform) {
        for (int i = 0; i < PLATFORMS.length; i++) {
            if (PLATFORMS[i].equals(platform)) return i;
        }
        return -1;
    }

    /* ------------------------------ 状态读写 ------------------------------ */

    private static final class SlotRecord {
        final String platform;
        final boolean enabled;

        SlotRecord(String platform, boolean enabled) {
            this.platform = platform;
            this.enabled = enabled;
        }
    }

    private static final class StoreState {
        final LinkedHashMap<Integer, SlotRecord> slots = new LinkedHashMap<Integer, SlotRecord>();
    }

    private static int firstFreeSlot(StoreState state) {
        for (int slot = MIN_SLOT; slot <= MAX_SLOT; slot++) {
            if (!state.slots.containsKey(Integer.valueOf(slot))) return slot;
        }
        return -1;
    }

    private static List<Integer> sortedKeys(StoreState state) {
        List<Integer> keys = new ArrayList<Integer>(state.slots.keySet());
        Collections.sort(keys);
        return keys;
    }

    private static StoreState loadState(Context c) throws Exception {
        File file = ExtraStore.stateFile(c, STATE_FILE);
        if (!file.exists()) return new StoreState();
        byte[] bytes;
        try {
            bytes = ExtraStore.readAtomicFile(file, MAX_STATE_BYTES);
        } catch (IOException e) {
            throw new IllegalStateException("内置副账号存储不可用");
        }
        if (bytes == null) throw new IllegalStateException("内置副账号存储超过大小限制");
        String text = ExtraStore.decodeUtf8Strict(bytes);
        if (text == null) throw new IllegalStateException("内置副账号存储编码无效");
        Object parsed;
        try {
            parsed = ExtraStore.parseStrictJson(text, MAX_STATE_BYTES);
        } catch (IllegalArgumentException e) {
            throw new IllegalStateException("内置副账号存储内容无效");
        }
        if (!(parsed instanceof Map)) throw new IllegalStateException("内置副账号存储内容无效");
        @SuppressWarnings("unchecked")
        Map<String, Object> root = (Map<String, Object>) parsed;
        if (root.size() != 2 || !root.containsKey("version") || !root.containsKey("slots")) {
            throw new IllegalStateException("内置副账号存储内容无效");
        }
        Object versionValue = root.get("version");
        if (!(versionValue instanceof Long) || ((Long) versionValue).longValue() != (long) STORE_VERSION) {
            throw new IllegalStateException("内置副账号存储版本不支持");
        }
        Object slotsValue = root.get("slots");
        if (!(slotsValue instanceof Map)) throw new IllegalStateException("内置副账号存储内容无效");
        @SuppressWarnings("unchecked")
        Map<String, Object> slotsMap = (Map<String, Object>) slotsValue;
        StoreState state = new StoreState();
        for (Map.Entry<String, Object> entry : slotsMap.entrySet()) {
            int slot = parseSlotKey(entry.getKey());
            Object wrapperValue = entry.getValue();
            if (!(wrapperValue instanceof Map)) throw new IllegalStateException("内置副账号存储内容无效");
            @SuppressWarnings("unchecked")
            Map<String, Object> wrapper = (Map<String, Object>) wrapperValue;
            if (wrapper.size() != 2 || !wrapper.containsKey("platform") || !wrapper.containsKey("enabled")) {
                throw new IllegalStateException("内置副账号存储内容无效");
            }
            Object platformValue = wrapper.get("platform");
            if (!(platformValue instanceof String)) throw new IllegalStateException("内置副账号存储内容无效");
            String platform = (String) platformValue;
            if (!isPlatform(platform)) throw new IllegalStateException("内置副账号存储平台无效");
            Object enabledValue = wrapper.get("enabled");
            if (!(enabledValue instanceof Boolean)) throw new IllegalStateException("内置副账号存储内容无效");
            state.slots.put(Integer.valueOf(slot), new SlotRecord(
                platform, ((Boolean) enabledValue).booleanValue()));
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
                wrapper.put("platform", rec.platform);
                wrapper.put("enabled", rec.enabled);
                slotsObj.put(String.valueOf(entry.getKey().intValue()), wrapper);
            }
            root.put("slots", slotsObj);
        } catch (JSONException e) {
            throw new IllegalStateException("内置副账号存储序列化失败");
        }
        byte[] bytes = root.toString().getBytes(StandardCharsets.UTF_8);
        if (bytes.length > MAX_STATE_BYTES) {
            throw new IllegalStateException("内置副账号存储超过大小限制");
        }
        File file = ExtraStore.stateFile(c, STATE_FILE);
        try {
            ExtraStore.writeAtomicFile(file, bytes);
        } catch (IOException e) {
            throw new IllegalStateException("内置副账号保存失败");
        }
        StoreState persisted = loadState(c);
        if (persisted.slots.size() != state.slots.size()) {
            throw new IllegalStateException("内置副账号保存校验失败");
        }
        for (Map.Entry<Integer, SlotRecord> entry : state.slots.entrySet()) {
            SlotRecord expected = entry.getValue();
            SlotRecord actual = persisted.slots.get(entry.getKey());
            if (actual == null || actual.enabled != expected.enabled
                || !expected.platform.equals(actual.platform)) {
                throw new IllegalStateException("内置副账号保存校验失败");
            }
        }
    }

    private static int parseSlotKey(String key) {
        if (key == null) throw new IllegalStateException("内置副账号存储槽位无效");
        for (int slot = MIN_SLOT; slot <= MAX_SLOT; slot++) {
            if (String.valueOf(slot).equals(key)) return slot;
        }
        throw new IllegalStateException("内置副账号存储槽位无效");
    }

    private static boolean isPlatform(String platform) {
        for (int i = 0; i < PLATFORMS.length; i++) {
            if (PLATFORMS[i].equals(platform)) return true;
        }
        return false;
    }

    private static void requirePlatform(String platform) {
        if (!isPlatform(platform)) {
            throw new IllegalArgumentException("内置平台标识无效");
        }
    }

    private static void requireContext(Context c) {
        if (c == null) throw new IllegalArgumentException("上下文无效");
    }

    private static void requireSlot(int slot) {
        if (slot < MIN_SLOT || slot > MAX_SLOT) {
            throw new IllegalArgumentException("槽位必须为 1 到 8 的整数");
        }
    }
}
