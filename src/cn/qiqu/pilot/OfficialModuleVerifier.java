package cn.qiqu.pilot;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.PublicKey;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * 官方模块非对称签名验签器（仅内置 ECDSA P-256 公钥，无私钥、无签名能力）。
 *
 * 算法：SHA256withECDSA（ASN.1 DER Base64），域分离前缀 "QIQU-OFFICIAL-MODULE-V1\n"
 * + 规范化 JSON（键按字典序排列、排除顶层 officialSig、字符串不转义 "/"）。
 * 任何缺失、格式错误、篡改或异常均保守返回 false，防止非官方模块冒充官方模块。
 */
public final class OfficialModuleVerifier {

    private static final String DOMAIN_PREFIX = "QIQU-OFFICIAL-MODULE-V1\n";
    private static final Pattern BASE64_SIG_RE = Pattern.compile("^[A-Za-z0-9+/]{64,132}={0,2}$");
    private static final String V1_SIG_CACHE_PREFS = "qiqu_official_v1_signature_cache";
    private static final String V1_SIG_CACHE_KEY_PREFIX = "sig_";

    private static final String OFFICIAL_PUBLIC_KEY_SPKI_B64 =
        "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAElzazQfspu8FxhH7mcm1Pkp8wFQ935RLndKSSIbbXQiGK1ol9ShWCbAvD24ufwrD7aCn0HDf6cpbUe/gLLHaqgg==";

    private static final Map<String, String> BUILTIN_V1_SIGNATURES;
    static {
        Map<String, String> m = new HashMap<String, String>();
        m.put("taobao", "MEUCIQCiiA9/2VM2Djva/QinHT6GycDCK9ch+B6qJsxDF2GUkAIgJjM9dLq91BXCsuymSVD+a6iUdbjli27+MOADRfmZmyU=");
        m.put("jd", "MEYCIQCx2/U0FvYXuuNUt7NvQAPQBqMgMA3Tx6JqDogmOSEsygIhAL6Zg8DwFQX/S7XvQPWd2NB90BcEAhYcPb5Yanjr+C28");
        m.put("pdd", "MEYCIQC3VCdunhugqqq+VNq7Sbzd35/jbMl8UJQWKGtnRi6lLQIhAPvC15FwRb/K+dXF/YL/tu0yG1bs7i7sEFwgA2WXQ03g");
        BUILTIN_V1_SIGNATURES = Collections.unmodifiableMap(m);
    }

    private OfficialModuleVerifier() {
    }

    /** 校验内置 v1 模块规范 JSON 是否与官方 ECDSA P-256 分离签名完全匹配。 */
    public static boolean isOfficialV1(JSONObject config) {
        if (config == null) return false;
        JSONObject meta = config.optJSONObject("meta");
        if (meta == null) return false;
        String id = meta.optString("id", "");
        String sig = BUILTIN_V1_SIGNATURES.get(id);
        if (sig == null) return false;
        try {
            return verifyPayload(canonicalJson(config, true), sig);
        } catch (Throwable ignored) {
            return false;
        }
    }

    /**
     * 先走原内置 v1 签名表；仅当未命中时，按 meta.id 读取此前已验证并缓存的分离签名，
     * 对当前配置重新验签。缓存中的签名仍必须通过同一官方公钥校验，不凭来源或标志认定官方。
     */
    public static boolean isOfficialV1(Context context, JSONObject config) {
        if (isOfficialV1(config)) return true;
        if (context == null || config == null) return false;
        try {
            JSONObject meta = config.optJSONObject("meta");
            if (meta == null) return false;
            String id = meta.optString("id", "");
            if (!BUILTIN_V1_SIGNATURES.containsKey(id)) return false;
            String cachedSig = readCachedV1Signature(context, id);
            if (cachedSig == null) return false;
            return verifyPayload(canonicalJson(config, true), cachedSig);
        } catch (Throwable ignored) {
            return false;
        }
    }

    static String readCachedV1Signature(Context context, String id) {
        if (context == null || id == null || !BUILTIN_V1_SIGNATURES.containsKey(id)) return null;
        try {
            SharedPreferences prefs = appContext(context)
                .getSharedPreferences(V1_SIG_CACHE_PREFS, Context.MODE_PRIVATE);
            String sig = prefs.getString(V1_SIG_CACHE_KEY_PREFIX + id, null);
            if (sig == null || !BASE64_SIG_RE.matcher(sig).matches()) return null;
            return sig;
        } catch (Throwable ignored) {
            return null;
        }
    }

    /** 仅在配置 meta.id 匹配且官方验签通过后，才按 id 缓存该分离签名。 */
    static boolean rememberVerifiedV1Signature(Context context, String id, JSONObject config, String sigBase64) {
        if (context == null || id == null || config == null || sigBase64 == null) return false;
        if (!BUILTIN_V1_SIGNATURES.containsKey(id)) return false;
        if (!BASE64_SIG_RE.matcher(sigBase64).matches()) return false;
        try {
            JSONObject meta = config.optJSONObject("meta");
            if (meta == null || !id.equals(meta.optString("id", ""))) return false;
            if (!verifyPayload(canonicalJson(config, true), sigBase64)) return false;
            SharedPreferences prefs = appContext(context)
                .getSharedPreferences(V1_SIG_CACHE_PREFS, Context.MODE_PRIVATE);
            return prefs.edit().putString(V1_SIG_CACHE_KEY_PREFIX + id, sigBase64).commit();
        } catch (Throwable ignored) {
            return false;
        }
    }

    static boolean restoreCachedV1Signature(Context context, String id, String sigBase64) {
        if (context == null || id == null || !BUILTIN_V1_SIGNATURES.containsKey(id)) return false;
        if (sigBase64 != null && !BASE64_SIG_RE.matcher(sigBase64).matches()) return false;
        try {
            SharedPreferences prefs = appContext(context)
                .getSharedPreferences(V1_SIG_CACHE_PREFS, Context.MODE_PRIVATE);
            SharedPreferences.Editor editor = prefs.edit();
            if (sigBase64 == null) {
                editor.remove(V1_SIG_CACHE_KEY_PREFIX + id);
            } else {
                editor.putString(V1_SIG_CACHE_KEY_PREFIX + id, sigBase64);
            }
            return editor.commit();
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static Context appContext(Context context) {
        Context app = context.getApplicationContext();
        return app != null ? app : context;
    }

    /** 校验外部 v2 模块的顶层 officialSig 字段（无有效签名一律返回 false）。 */
    public static boolean isOfficialV2(JSONObject config) {
        if (config == null) return false;
        Object sigObj = config.opt("officialSig");
        if (!(sigObj instanceof String)) return false;
        return verifyV2(config, (String) sigObj);
    }

    /** 校验不含或排除顶层 officialSig 的 v2 模块载荷与给定 Base64 DER 签名是否匹配。 */
    public static boolean verifyV2(JSONObject configWithoutSig, String sigBase64) {
        if (configWithoutSig == null || sigBase64 == null) return false;
        try {
            return verifyPayload(canonicalJson(configWithoutSig, true), sigBase64);
        } catch (Throwable ignored) {
            return false;
        }
    }

    static boolean verifyPayload(String canonicalBody, String sigBase64) {
        if (canonicalBody == null || sigBase64 == null) return false;
        if (!BASE64_SIG_RE.matcher(sigBase64).matches()) return false;
        try {
            byte[] pubBytes = Base64.decode(OFFICIAL_PUBLIC_KEY_SPKI_B64, Base64.NO_WRAP);
            byte[] sigBytes = Base64.decode(sigBase64, Base64.NO_WRAP);
            if (pubBytes == null || pubBytes.length == 0 || sigBytes == null || sigBytes.length < 48) {
                return false;
            }
            KeyFactory kf = KeyFactory.getInstance("EC");
            PublicKey pub = kf.generatePublic(new X509EncodedKeySpec(pubBytes));
            Signature verifier = Signature.getInstance("SHA256withECDSA");
            verifier.initVerify(pub);
            byte[] msg = (DOMAIN_PREFIX + canonicalBody).getBytes(StandardCharsets.UTF_8);
            verifier.update(msg);
            return verifier.verify(sigBytes);
        } catch (Throwable ignored) {
            return false;
        }
    }

    static String canonicalJson(Object value, boolean excludeTopLevelSig) {
        StringBuilder sb = new StringBuilder();
        appendCanonical(sb, value, excludeTopLevelSig);
        return sb.toString();
    }

    private static void appendCanonical(StringBuilder sb, Object value, boolean isTopLevel) {
        if (value == null || value == JSONObject.NULL) {
            sb.append("null");
            return;
        }
        if (value instanceof Boolean) {
            sb.append(((Boolean) value).booleanValue() ? "true" : "false");
            return;
        }
        if (value instanceof Integer || value instanceof Long || value instanceof Short || value instanceof Byte) {
            sb.append(value.toString());
            return;
        }
        if (value instanceof Number) {
            double d = ((Number) value).doubleValue();
            if (Double.isNaN(d) || Double.isInfinite(d)) {
                throw new IllegalArgumentException("Non-finite number");
            }
            if (d == Math.rint(d) && d >= Long.MIN_VALUE && d <= Long.MAX_VALUE) {
                sb.append((long) d);
            } else {
                sb.append(Double.toString(d));
            }
            return;
        }
        if (value instanceof String) {
            appendEscapedString(sb, (String) value);
            return;
        }
        if (value instanceof JSONArray) {
            JSONArray arr = (JSONArray) value;
            sb.append('[');
            for (int i = 0; i < arr.length(); i++) {
                if (i > 0) sb.append(',');
                appendCanonical(sb, arr.opt(i), false);
            }
            sb.append(']');
            return;
        }
        if (value instanceof JSONObject) {
            JSONObject obj = (JSONObject) value;
            List<String> keys = new ArrayList<String>();
            Iterator<String> it = obj.keys();
            while (it.hasNext()) {
                String k = it.next();
                if (isTopLevel && "officialSig".equals(k)) continue;
                keys.add(k);
            }
            Collections.sort(keys);
            sb.append('{');
            for (int i = 0; i < keys.size(); i++) {
                if (i > 0) sb.append(',');
                String k = keys.get(i);
                appendEscapedString(sb, k);
                sb.append(':');
                appendCanonical(sb, obj.opt(k), false);
            }
            sb.append('}');
            return;
        }
        throw new IllegalArgumentException("Unsupported JSON value");
    }

    private static void appendEscapedString(StringBuilder sb, String s) {
        sb.append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '"') sb.append("\\\"");
            else if (c == '\\') sb.append("\\\\");
            else if (c == '\b') sb.append("\\b");
            else if (c == '\f') sb.append("\\f");
            else if (c == '\n') sb.append("\\n");
            else if (c == '\r') sb.append("\\r");
            else if (c == '\t') sb.append("\\t");
            else if (c < 0x20) {
                String hex = Integer.toHexString(c).toLowerCase(Locale.ROOT);
                sb.append("\\u");
                for (int p = hex.length(); p < 4; p++) sb.append('0');
                sb.append(hex);
            } else {
                sb.append(c);
            }
        }
        sb.append('"');
    }
}
