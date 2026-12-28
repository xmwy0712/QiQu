package cn.qiqu.pilot;

import android.os.SystemClock;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLConnection;

import javax.net.ssl.HttpsURLConnection;

/**
 * 官方模块目录下载客户端：集中承载固定目录地址、请求参数与 HTTPS 下载安全限制，
 * 避免模块管理界面直接依赖网络 API。
 */
final class OfficialCatalogClient {

    // 固定官方模块公开目录地址。
    private static final String OFFICIAL_CATALOG_URL =
        "https://update.xmwy0712.dpdns.org/qiqu/v1/catalog.json";
    private static final int OFFICIAL_CATALOG_MAX_BYTES = 256 * 1024;
    private static final int OFFICIAL_CONNECT_TIMEOUT_MS = 10 * 1000;
    private static final int OFFICIAL_READ_TIMEOUT_MS = 15 * 1000;
    private static final long OFFICIAL_TOTAL_TIMEOUT_MS = 25 * 1000L;

    private OfficialCatalogClient() {
    }

    static byte[] fetchCatalogBytes() throws IOException {
        URL url = new URL(OFFICIAL_CATALOG_URL);
        if (!"https".equalsIgnoreCase(url.getProtocol())) {
            throw new IOException("仅支持 HTTPS 更新地址");
        }
        HttpsURLConnection connection = null;
        InputStream in = null;
        try {
            URLConnection opened = url.openConnection();
            if (!(opened instanceof HttpsURLConnection)) {
                throw new IOException("更新地址必须使用 HTTPS");
            }
            connection = (HttpsURLConnection) opened;
            connection.setInstanceFollowRedirects(false);
            connection.setRequestMethod("GET");
            connection.setDoOutput(false);
            connection.setUseCaches(false);
            connection.setConnectTimeout(OFFICIAL_CONNECT_TIMEOUT_MS);
            connection.setReadTimeout(OFFICIAL_READ_TIMEOUT_MS);
            // 仅使用平台默认 TLS 证书与主机名校验，不加载网页。
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("Accept-Encoding", "identity");
            // 固定匿名公开目录请求：不携带登录身份；显式空 Cookie 阻止全局 Cookie 自动注入。
            connection.setRequestProperty("Cookie", "");
            long deadline = SystemClock.elapsedRealtime() + OFFICIAL_TOTAL_TIMEOUT_MS;
            int responseCode = connection.getResponseCode();
            if (SystemClock.elapsedRealtime() > deadline) {
                throw new IOException("更新请求超时");
            }
            if (responseCode != HttpURLConnection.HTTP_OK) {
                throw new IOException("更新服务返回异常状态");
            }
            in = connection.getInputStream();
            if (in == null) {
                throw new IOException("无法读取更新目录");
            }
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            int total = 0;
            int read;
            while ((read = in.read(buffer)) != -1) {
                if (read == 0) continue;
                if (SystemClock.elapsedRealtime() > deadline) {
                    throw new IOException("更新请求超时");
                }
                if (total > OFFICIAL_CATALOG_MAX_BYTES - read) {
                    throw new IOException("更新目录超过 256 KiB 上限");
                }
                out.write(buffer, 0, read);
                total += read;
            }
            if (SystemClock.elapsedRealtime() > deadline) {
                throw new IOException("更新请求超时");
            }
            return out.toByteArray();
        } finally {
            if (in != null) {
                try { in.close(); } catch (IOException ignored) { /* ignore */ }
            }
            if (connection != null) {
                try { connection.disconnect(); } catch (RuntimeException ignored) { /* ignore */ }
            }
        }
    }
}
