package cn.qiqu.pilot;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;
import android.util.JsonReader;
import android.util.JsonToken;

import org.json.JSONObject;

import java.io.IOException;
import java.io.StringReader;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * 官方模块在线目录验证与安装。
 *
 * 目录文件固定最大 256 KiB，外层为严格 JSON：
 * {"payload":"标准Base64无换行","signature":"DER标准Base64"}。
 * 必须先通过目录分离签名验证，才解码 payload；payload 内固定三站各一次，
 * 逐项校验 raw 哈希、ModuleStore.preview、meta.id 与模块自身分离签名，
 * 整包验证完成后才允许确认安装，并持久化已验证最高版号与 payload 摘要。
 */
final class OfficialUpdates {

    static final int MAX_CATALOG_BYTES = 256 * 1024;
    private static final int MAX_DECODED_BYTES = 256 * 1024;
    private static final int MAX_JSON_DEPTH = 12;
    private static final String PREFS_NAME = "qiqu_official_catalog_verified";
    private static final String KEY_HIGHEST_REVISION = "highest_revision";
    private static final String KEY_PAYLOAD_DIGEST = "payload_sha256";
    private static final String[] BUILTIN_IDS = {"taobao", "jd", "pdd"};
    private static final Pattern SHA256_LOWER_HEX_RE = Pattern.compile("^[0-9a-f]{64}$");
    private static final Pattern BASE64_STANDARD_RE = Pattern.compile("^[A-Za-z0-9+/]+={0,2}$");
    private static final Object VERIFIED_CATALOG_LOCK = new Object();

    private OfficialUpdates() {
    }

    static final class UpdateException extends Exception {
        UpdateException(String message) {
            super(message);
        }
    }

    static final class ModuleUpdate {
        final String id;
        final String raw;
        final JSONObject normalized;
        final String signature;
        final long catalogRevision;
        final String catalogDigest;

        ModuleUpdate(String id, String raw, JSONObject normalized, String signature,
                     long catalogRevision, String catalogDigest) {
            this.id = id;
            this.raw = raw;
            this.normalized = normalized;
            this.signature = signature;
            this.catalogRevision = catalogRevision;
            this.catalogDigest = catalogDigest;
        }

        ModuleUpdate(String id, String raw, JSONObject normalized, String signature) {
            this(id, raw, normalized, signature, 0L, null);
        }
    }

    static final class Catalog {
        final long revision;
        final String payloadDigest;
        final Map<String, ModuleUpdate> modules;

        Catalog(long revision, String payloadDigest, Map<String, ModuleUpdate> modules) {
            this.revision = revision;
            this.payloadDigest = payloadDigest;
            this.modules = Collections.unmodifiableMap(modules);
        }

        ModuleUpdate module(String id) {
            return modules.get(id);
        }
    }

    /**
     * 严格验证一个目录文件。只有目录签名、三站全部模块、版本/摘要检查均通过后，
     * 才返回结果并持久化已验证的最高版本及 payload SHA-256。
     */
    static Catalog verifyCatalog(Context context, byte[] catalogBytes) throws UpdateException {
        Context app = requireAppContext(context);
        if (catalogBytes == null || catalogBytes.length == 0) {
            throw new UpdateException("更新目录为空");
        }
        if (catalogBytes.length > MAX_CATALOG_BYTES) {
            throw new UpdateException("更新目录超过 256 KiB 上限");
        }
        String envelopeText = decodeUtf8Strict(catalogBytes);
        if (envelopeText == null) {
            throw new UpdateException("更新目录不是有效的 UTF-8 文本");
        }
        Object parsedEnvelope;
        try {
            parsedEnvelope = parseStrictJson(envelopeText);
        } catch (IllegalArgumentException e) {
            throw new UpdateException("更新目录不是有效的严格 JSON");
        }
        if (!(parsedEnvelope instanceof Map)) {
            throw new UpdateException("更新目录格式无效");
        }
        Map<String, Object> envelope = asMap(parsedEnvelope);
        requireExactKeys(envelope, new String[]{"payload", "signature"}, "更新目录字段无效");
        String payloadBase64 = requireString(envelope.get("payload"), "更新目录载荷格式无效");
        String signature = requireString(envelope.get("signature"), "更新目录签名格式无效");

        boolean catalogSignatureOk;
        try {
            catalogSignatureOk = OfficialModuleVerifier.verifyPayload(
                "QIQU-CATALOG-1\n" + payloadBase64, signature);
        } catch (Throwable ignored) {
            catalogSignatureOk = false;
        }
        if (!catalogSignatureOk) {
            throw new UpdateException("更新目录签名校验失败");
        }

        // 目录签名验证成功后才解码 payload。
        byte[] payloadBytes = decodeStrictBase64(payloadBase64, MAX_DECODED_BYTES);
        if (payloadBytes == null) {
            throw new UpdateException("更新目录载荷 Base64 编码无效");
        }
        String payloadText = decodeUtf8Strict(payloadBytes);
        if (payloadText == null) {
            throw new UpdateException("更新目录载荷不是有效的 UTF-8 JSON");
        }
        Object parsedPayload;
        try {
            parsedPayload = parseStrictJson(payloadText);
        } catch (IllegalArgumentException e) {
            throw new UpdateException("更新目录载荷不是有效的严格 JSON");
        }
        if (!(parsedPayload instanceof Map)) {
            throw new UpdateException("更新目录载荷格式无效");
        }
        Map<String, Object> payloadRoot = asMap(parsedPayload);
        requireExactKeys(payloadRoot, new String[]{"schema", "revision", "modules"},
            "更新目录载荷字段无效");

        Long schemaValue = requireLong(payloadRoot.get("schema"), "更新目录 schema 无效");
        if (schemaValue.longValue() != 1L) {
            throw new UpdateException("不支持的更新目录 schema");
        }
        Long revisionValue = requireLong(payloadRoot.get("revision"), "更新目录 revision 无效");
        long revision = revisionValue.longValue();
        if (revision <= 0L) {
            throw new UpdateException("更新目录 revision 必须为正整数");
        }
        String payloadDigest = sha256Hex(payloadBytes);

        Object modulesObj = payloadRoot.get("modules");
        if (!(modulesObj instanceof List)) {
            throw new UpdateException("更新目录 modules 格式无效");
        }
        List<?> modulesList = (List<?>) modulesObj;
        if (modulesList.size() != BUILTIN_IDS.length) {
            throw new UpdateException("更新目录必须固定包含三站模块各一次");
        }

        Map<String, ModuleUpdate> verifiedModules = new LinkedHashMap<String, ModuleUpdate>();
        Set<String> seenIds = new HashSet<String>();
        for (int i = 0; i < modulesList.size(); i++) {
            Object itemObj = modulesList.get(i);
            if (!(itemObj instanceof Map)) {
                throw new UpdateException("更新目录模块条目格式无效");
            }
            Map<String, Object> item = asMap(itemObj);
            requireExactKeys(item, new String[]{"id", "raw", "sha256", "sig"},
                "更新目录模块条目字段无效");
            String id = requireString(item.get("id"), "更新目录模块 id 无效");
            if (!isBuiltinId(id)) {
                throw new UpdateException("更新目录包含未知模块");
            }
            if (!seenIds.add(id)) {
                throw new UpdateException("更新目录模块重复");
            }
            String rawBase64 = requireString(item.get("raw"), "更新目录模块 raw 无效");
            String expectedSha256 = requireString(item.get("sha256"), "更新目录模块 sha256 无效");
            String moduleSig = requireString(item.get("sig"), "更新目录模块 sig 无效");
            if (!SHA256_LOWER_HEX_RE.matcher(expectedSha256).matches()) {
                throw new UpdateException("更新目录模块 sha256 格式无效");
            }
            byte[] rawBytes = decodeStrictBase64(rawBase64, MAX_DECODED_BYTES);
            if (rawBytes == null) {
                throw new UpdateException("更新目录模块 raw Base64 编码无效");
            }
            if (!sha256Hex(rawBytes).equals(expectedSha256)) {
                throw new UpdateException("更新目录模块原始哈希不匹配");
            }
            String rawText = decodeUtf8Strict(rawBytes);
            if (rawText == null) {
                throw new UpdateException("更新目录模块不是有效的 UTF-8 文本");
            }
            JSONObject normalized;
            try {
                normalized = ModuleStore.preview(app, rawText);
            } catch (RuntimeException e) {
                throw new UpdateException("更新目录模块未通过严格校验");
            }
            if (normalized == null) {
                throw new UpdateException("更新目录模块未通过严格校验");
            }
            JSONObject meta = normalized.optJSONObject("meta");
            if (meta == null || !id.equals(meta.optString("id", ""))) {
                throw new UpdateException("更新目录模块 meta.id 不匹配");
            }
            boolean moduleSignatureOk;
            try {
                moduleSignatureOk = OfficialModuleVerifier.verifyPayload(
                    OfficialModuleVerifier.canonicalJson(normalized, true), moduleSig);
            } catch (Throwable ignored) {
                moduleSignatureOk = false;
            }
            if (!moduleSignatureOk) {
                throw new UpdateException("更新目录模块签名校验失败");
            }
            verifiedModules.put(id, new ModuleUpdate(id, rawText, normalized, moduleSig,
                revision, payloadDigest));
        }
        for (int i = 0; i < BUILTIN_IDS.length; i++) {
            if (!verifiedModules.containsKey(BUILTIN_IDS[i])) {
                throw new UpdateException("更新目录必须固定包含三站模块各一次");
            }
        }

        synchronized (VERIFIED_CATALOG_LOCK) {
            SharedPreferences prefs = app.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            long storedRevision = prefs.getLong(KEY_HIGHEST_REVISION, 0L);
            String storedDigest = prefs.getString(KEY_PAYLOAD_DIGEST, null);
            if (storedRevision > 0L) {
                if (revision < storedRevision) {
                    throw new UpdateException("已拒绝回退到旧版更新目录");
                }
                if (revision == storedRevision) {
                    if (storedDigest == null || !storedDigest.equals(payloadDigest)) {
                        throw new UpdateException("已拒绝同版号不同内容的更新目录");
                    }
                }
            }
            if (!(storedRevision == revision && payloadDigest.equals(storedDigest))) {
                boolean stored = prefs.edit()
                    .putLong(KEY_HIGHEST_REVISION, revision)
                    .putString(KEY_PAYLOAD_DIGEST, payloadDigest)
                    .commit();
                if (!stored) {
                    throw new UpdateException("更新目录验证记录保存失败");
                }
            }
        }
        return new Catalog(revision, payloadDigest, verifiedModules);
    }

    /**
     * 安装一个已验证的模块更新。复用 ModuleStore.install，保留原有主模块/停用/自定义状态；
     * 已是最新且当前生效配置等于服务器时不写入、不启用、不覆盖。安装前后与目录验证记录
     * 共用同步锁，提交前复验 revision 与 payload 摘要仍与已验证记录一致，不一致则拒绝安装。
     * 任何失败都尽量回滚到安装前的状态。
     */
    static void installVerifiedModule(Context context, ModuleUpdate update) throws UpdateException {
        final Context app = requireAppContext(context);
        if (update == null || !isBuiltinId(update.id) || update.raw == null
            || update.normalized == null || update.signature == null) {
            throw new UpdateException("模块更新信息无效");
        }
        final String id = update.id;
        JSONObject meta = update.normalized.optJSONObject("meta");
        if (meta == null || !id.equals(meta.optString("id", ""))) {
            throw new UpdateException("模块更新信息无效");
        }
        if (update.catalogRevision <= 0L || update.catalogDigest == null
            || !SHA256_LOWER_HEX_RE.matcher(update.catalogDigest).matches()) {
            throw new UpdateException("更新目录验证记录无效，未执行安装");
        }

        synchronized (VERIFIED_CATALOG_LOCK) {
            requireVerifiedCatalogLocked(app, update.catalogRevision, update.catalogDigest);

            final boolean prevMainActive;
            final JSONObject prevLocal;
            final boolean prevLocalEnabled;
            final String prevCachedSig;
            try {
                prevMainActive = ModuleStore.isMainModuleActive(app, id);
                prevLocal = ModuleStore.local(app, id);
                prevLocalEnabled = prevLocal != null && ModuleStore.enabled(app, id);
                prevCachedSig = OfficialModuleVerifier.readCachedV1Signature(app, id);
            } catch (RuntimeException e) {
                throw new UpdateException("读取模块当前状态失败，未执行更新");
            }

            boolean alreadyLatest = false;
            if (prevMainActive) {
                try {
                    JSONObject currentEffective = ModuleStore.effective(app, id);
                    if (currentEffective == null) {
                        currentEffective = prevLocalEnabled ? prevLocal : ModuleStore.builtin(app, id);
                    }
                    alreadyLatest = sameConfig(currentEffective, update.normalized);
                } catch (RuntimeException e) {
                    throw new UpdateException("读取模块当前状态失败，未执行更新");
                }
            }

            // 读取状态后、任何写入/提前返回前再次复验，避免旧目录回调继续生效。
            requireVerifiedCatalogLocked(app, update.catalogRevision, update.catalogDigest);
            if (alreadyLatest) {
                // 含已停用本地自定义且当前生效配置已等于服务器：保留现状，不自动启用或覆盖。
                return;
            }

            try {
                if (!prevMainActive) {
                    ModuleStore.restoreMainModule(app, id);
                }
                ModuleStore.install(app, update.raw);
                if (!OfficialModuleVerifier.rememberVerifiedV1Signature(
                    app, id, update.normalized, update.signature)) {
                    throw new IllegalStateException("官方签名缓存保存失败");
                }
            } catch (RuntimeException e) {
                boolean rolledBack = rollbackState(app, id, prevMainActive,
                    prevLocal, prevLocalEnabled, prevCachedSig);
                throw new UpdateException(rolledBack
                    ? "安装失败，已保留或回滚原状态"
                    : "安装失败，回滚未完成，请检查模块状态");
            }
        }
    }

    private static void requireVerifiedCatalogLocked(Context app, long expectedRevision,
                                                     String expectedDigest)
        throws UpdateException {
        SharedPreferences prefs = app.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        long storedRevision = prefs.getLong(KEY_HIGHEST_REVISION, 0L);
        String storedDigest = prefs.getString(KEY_PAYLOAD_DIGEST, null);
        if (storedRevision <= 0L || storedRevision != expectedRevision
            || storedDigest == null || !storedDigest.equals(expectedDigest)) {
            throw new UpdateException("已验证更新目录已变更，未执行安装，请重新检查更新");
        }
    }

    private static boolean rollbackState(Context app, String id, boolean prevMainActive,
                                         JSONObject prevLocal, boolean prevLocalEnabled,
                                         String prevCachedSig) {
        boolean ok = true;
        try {
            if (!prevMainActive) {
                if (ModuleStore.isMainModuleActive(app, id)) {
                    ModuleStore.removeMainModule(app, id);
                }
            }
            // 原本活跃的模块在安装过程中不会改动主模块/同步状态，无需回写。
        } catch (RuntimeException e) {
            ok = false;
        }
        try {
            JSONObject currentLocal = ModuleStore.local(app, id);
            boolean currentEnabled = currentLocal != null && ModuleStore.enabled(app, id);
            if (prevLocal == null) {
                if (currentLocal != null) {
                    ModuleStore.reset(app, id);
                }
            } else if (currentLocal == null || currentEnabled != prevLocalEnabled
                || !sameConfig(currentLocal, prevLocal)) {
                ModuleStore.install(app, prevLocal.toString());
                if (!prevLocalEnabled) {
                    ModuleStore.setEnabled(app, id, false);
                }
            }
        } catch (RuntimeException e) {
            ok = false;
        }
        try {
            String currentSig = OfficialModuleVerifier.readCachedV1Signature(app, id);
            if (!equalNullable(currentSig, prevCachedSig)) {
                if (!OfficialModuleVerifier.restoreCachedV1Signature(app, id, prevCachedSig)) {
                    ok = false;
                }
            }
        } catch (RuntimeException e) {
            ok = false;
        }
        return ok;
    }

    private static boolean sameConfig(JSONObject left, JSONObject right) {
        if (left == null || right == null) return left == right;
        try {
            return OfficialModuleVerifier.canonicalJson(left, true)
                .equals(OfficialModuleVerifier.canonicalJson(right, true));
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static boolean equalNullable(String left, String right) {
        return left == null ? right == null : left.equals(right);
    }

    private static Context requireAppContext(Context context) throws UpdateException {
        if (context == null) {
            throw new UpdateException("上下文无效");
        }
        Context app = context.getApplicationContext();
        return app != null ? app : context;
    }

    private static boolean isBuiltinId(String id) {
        if (id == null) return false;
        for (int i = 0; i < BUILTIN_IDS.length; i++) {
            if (BUILTIN_IDS[i].equals(id)) return true;
        }
        return false;
    }

    private static void requireExactKeys(Map<String, Object> map, String[] expected, String message)
        throws UpdateException {
        if (map == null || map.size() != expected.length) {
            throw new UpdateException(message);
        }
        for (int i = 0; i < expected.length; i++) {
            if (!map.containsKey(expected[i])) {
                throw new UpdateException(message);
            }
        }
    }

    private static String requireString(Object value, String message) throws UpdateException {
        if (!(value instanceof String) || ((String) value).isEmpty()) {
            throw new UpdateException(message);
        }
        return (String) value;
    }

    private static Long requireLong(Object value, String message) throws UpdateException {
        if (!(value instanceof Long)) {
            throw new UpdateException(message);
        }
        return (Long) value;
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> asMap(Object value) {
        return (Map<String, Object>) value;
    }

    private static String sha256Hex(byte[] data) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(data);
            char[] hexChars = "0123456789abcdef".toCharArray();
            char[] out = new char[digest.length * 2];
            int pos = 0;
            for (int i = 0; i < digest.length; i++) {
                int value = digest[i] & 0xff;
                out[pos++] = hexChars[value >>> 4];
                out[pos++] = hexChars[value & 0x0f];
            }
            return new String(out);
        } catch (Exception e) {
            throw new IllegalStateException("SHA-256 不可用");
        }
    }

    private static byte[] decodeStrictBase64(String value, int maxBytes) {
        if (value == null || value.isEmpty()) return null;
        if ((value.length() & 3) != 0) return null;
        if (!BASE64_STANDARD_RE.matcher(value).matches()) return null;
        long maxEncodedLength = ((long) maxBytes + 2L) / 3L * 4L;
        if ((long) value.length() > maxEncodedLength) return null;
        byte[] decoded;
        try {
            decoded = Base64.decode(value, Base64.NO_WRAP);
        } catch (IllegalArgumentException e) {
            return null;
        }
        if (decoded == null || decoded.length > maxBytes) return null;
        if (!Base64.encodeToString(decoded, Base64.NO_WRAP).equals(value)) return null;
        return decoded;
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

    /* ------------------------------ 严格 JSON 解析 ------------------------------ */

    private static Object parseStrictJson(String text) {
        if (text == null) {
            throw new IllegalArgumentException("JSON 内容为空");
        }
        if (text.length() > MAX_CATALOG_BYTES) {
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
            return parseJsonLong(reader);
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

    private static Map<String, Object> parseJsonObject(JsonReader reader, int depth)
        throws IOException {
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

    private static List<Object> parseJsonArray(JsonReader reader, int depth)
        throws IOException {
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

    private static Long parseJsonLong(JsonReader reader) throws IOException {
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
        if (first == '0') {
            return i == n - 1;
        }
        if (first < '1' || first > '9') return false;
        for (int j = i + 1; j < n; j++) {
            char ch = raw.charAt(j);
            if (ch < '0' || ch > '9') return false;
        }
        return true;
    }
}
