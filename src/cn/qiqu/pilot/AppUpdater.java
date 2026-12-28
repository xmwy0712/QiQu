package cn.qiqu.pilot;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.Application;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.content.res.ColorStateList;
import android.content.res.Resources;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.InsetDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.view.Window;
import android.widget.Button;
import android.widget.TextView;
import android.widget.Toast;

import java.io.Closeable;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.ref.WeakReference;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLConnection;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.TreeSet;
import java.util.concurrent.atomic.AtomicBoolean;

import javax.net.ssl.HttpsURLConnection;

/**
 * 齐取设置页“检查更新”的唯一实现。
 *
 * 设置页“检查更新”按钮点击时在 UI 线程调用 {@link #check(Activity, HomeTheme.Colors)}。
 * API 26-28 使用系统 ACTION_CREATE_DOCUMENT 保存安装包，调用方需在
 * Activity.onActivityResult 中先调用
 * {@link #onResult(Activity, int, int, Intent)}；返回 true 表示该结果已由本类消费。
 * 本类不修改权限、不请求权限、不自动安装，也不记录网络或证书敏感日志。
 */
public final class AppUpdater {

    private static final String UPDATE_URL =
            "https://update.xmwy0712.dpdns.org/qiqu/app/latest.apk";
    private static final int REQUEST_CODE_SAVE = 5734;
    private static final String APK_MIME_TYPE = "application/vnd.android.package-archive";
    private static final long MAX_APK_BYTES = 8L * 1024L * 1024L;
    private static final int CONNECT_TIMEOUT_MS = 15000;
    private static final int READ_TIMEOUT_MS = 20000;
    private static final long TOTAL_TIMEOUT_MS = 60000L;
    private static final String TEMP_PREFIX = "qiqu-update-";

    private static final int KIND_LATEST = 1;
    private static final int KIND_UPDATE = 2;
    private static final int KIND_ERR_NETWORK = 3;
    private static final int KIND_ERR_INVALID = 4;
    private static final int KIND_ERR_INCOMPATIBLE = 5;
    private static final int KIND_ERR_STORAGE = 6;

    private static final int SAVE_OK = 1;
    private static final int SAVE_FAILED = 2;
    private static final int SAVE_INVALID = 3;

    private static final int PHASE_NONE = 0;
    private static final int PHASE_NETWORK = 1;
    private static final int PHASE_CONFIRM = 2;
    private static final int PHASE_SAVING = 3;
    private static final int PHASE_SAF_PICKER = 4;

    private static final Handler MAIN_HANDLER = new Handler(Looper.getMainLooper());
    private static final AtomicBoolean sBusy = new AtomicBoolean(false);

    // 以下会话字段只在主线程读写；不持有 Activity 强引用。
    private static Application sApp;
    private static HomeTheme.Colors sColors;
    private static ForegroundTracker sTracker;
    private static PendingSave sPending;
    private static int sPhase = PHASE_NONE;

    private AppUpdater() {
    }

    /**
     * 设置页“检查更新”入口：仅由用户主动点击触发；后台 GET、校验并弹窗，
     * 确认后保存安装包，不自动安装。
     */
    public static void check(final Activity a, final HomeTheme.Colors colors) {
        if (a == null) return;
        if (Looper.myLooper() != Looper.getMainLooper()) {
            MAIN_HANDLER.post(new Runnable() {
                @Override
                public void run() {
                    check(a, colors);
                }
            });
            return;
        }
        if (a.isFinishing() || a.isDestroyed()) return;
        if (!sBusy.compareAndSet(false, true)) {
            if (a.hasWindowFocus()) {
                showToast(a.getApplicationContext(), "正在处理更新，请稍候");
            }
            return;
        }

        Application app = a.getApplication();
        if (app == null) {
            sBusy.set(false);
            return;
        }
        HomeTheme.Colors resolvedColors = colors;
        if (resolvedColors == null) {
            resolvedColors = HomeTheme.colors(app, HomeTheme.loadThemeId(app),
                    HomeTheme.loadThemeMode(app));
        }
        if (resolvedColors == null) {
            sBusy.set(false);
            return;
        }

        sApp = app;
        sColors = resolvedColors;
        sPending = null;
        sPhase = PHASE_NETWORK;
        if (!startTracker(a)) {
            sApp = null;
            sColors = null;
            sPhase = PHASE_NONE;
            sBusy.set(false);
            return;
        }
        try {
            startCheckWorker(app);
        } catch (RuntimeException | OutOfMemoryError e) {
            finishSession();
            showToast(app, "检查更新失败");
        }
    }

    /**
     * 转交 Activity.onActivityResult。仅 requestCode 5734 由本类消费；
     * 其它请求码一律返回 false 且不触碰任何状态。
     */
    public static boolean onResult(final Activity a, final int requestCode,
                                   final int resultCode, final Intent data) {
        if (requestCode != REQUEST_CODE_SAVE) return false;
        if (Looper.myLooper() != Looper.getMainLooper()) {
            MAIN_HANDLER.post(new Runnable() {
                @Override
                public void run() {
                    handleCreateDocumentResult(a, resultCode, data);
                }
            });
            return true;
        }
        handleCreateDocumentResult(a, resultCode, data);
        return true;
    }

    private static void startCheckWorker(final Context app) {
        Thread thread = new Thread(new Runnable() {
            @Override
            public void run() {
                CheckResult result;
                try {
                    result = downloadAndVerify(app);
                } catch (Throwable t) {
                    result = CheckResult.error(KIND_ERR_NETWORK);
                }
                if (result == null) {
                    result = CheckResult.error(KIND_ERR_NETWORK);
                }
                final CheckResult finalResult = result;
                boolean posted = MAIN_HANDLER.post(new Runnable() {
                    @Override
                    public void run() {
                        deliverCheckResult(finalResult);
                    }
                });
                if (!posted) {
                    deleteQuietly(finalResult.tempFile);
                }
            }
        }, "qiqu-app-update-check");
        thread.start();
    }

    private static CheckResult downloadAndVerify(Context app) {
        File temp;
        try {
            File cacheDir = app.getCacheDir();
            if (cacheDir == null) {
                return CheckResult.error(KIND_ERR_STORAGE);
            }
            if (!cacheDir.exists() && !cacheDir.mkdirs() && !cacheDir.isDirectory()) {
                return CheckResult.error(KIND_ERR_STORAGE);
            }
            temp = File.createTempFile(TEMP_PREFIX, ".apk", cacheDir);
        } catch (Exception e) {
            return CheckResult.error(KIND_ERR_STORAGE);
        }

        boolean keepTemp = false;
        HttpsURLConnection connection = null;
        InputStream in = null;
        FileOutputStream out = null;
        try {
            URL url = new URL(UPDATE_URL);
            if (!"https".equalsIgnoreCase(url.getProtocol())) {
                return CheckResult.error(KIND_ERR_NETWORK);
            }
            URLConnection raw = url.openConnection();
            if (!(raw instanceof HttpsURLConnection)) {
                return CheckResult.error(KIND_ERR_NETWORK);
            }
            connection = (HttpsURLConnection) raw;

            // 只用 HTTPS 默认 TLS 与默认主机名校验；不设置自定义 SSL、重定向、缓存或 Cookie。
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setDoInput(true);
            connection.setDoOutput(false);
            connection.setRequestMethod("GET");
            connection.setConnectTimeout(CONNECT_TIMEOUT_MS);
            connection.setReadTimeout(READ_TIMEOUT_MS);
            connection.setRequestProperty("Cookie", "");
            connection.setRequestProperty("Cache-Control", "no-cache, no-store");
            connection.setRequestProperty("Pragma", "no-cache");
            connection.setRequestProperty("Accept-Encoding", "identity");

            long startedAt = SystemClock.elapsedRealtime();
            int code = connection.getResponseCode();
            if (code != HttpURLConnection.HTTP_OK) {
                return CheckResult.error(KIND_ERR_NETWORK);
            }
            long contentLength = connection.getContentLengthLong();
            if (contentLength > MAX_APK_BYTES) {
                return CheckResult.error(KIND_ERR_NETWORK);
            }

            in = connection.getInputStream();
            if (in == null) {
                return CheckResult.error(KIND_ERR_NETWORK);
            }
            out = new FileOutputStream(temp);
            byte[] buffer = new byte[16 * 1024];
            long total = 0L;
            int read;
            while ((read = in.read(buffer)) != -1) {
                if (read == 0) continue;
                total += read;
                if (total > MAX_APK_BYTES
                        || SystemClock.elapsedRealtime() - startedAt > TOTAL_TIMEOUT_MS) {
                    return CheckResult.error(KIND_ERR_NETWORK);
                }
                out.write(buffer, 0, read);
            }
            out.flush();
            out.close();
            out = null;
            in.close();
            in = null;
            connection.disconnect();
            connection = null;

            if (total <= 0L) {
                return CheckResult.error(KIND_ERR_INVALID);
            }
            CheckResult result = inspectDownloadedApk(app, temp);
            if (result.kind == KIND_UPDATE) {
                keepTemp = true;
            }
            return result;
        } catch (Exception e) {
            return CheckResult.error(KIND_ERR_NETWORK);
        } finally {
            closeQuietly(out);
            closeQuietly(in);
            if (connection != null) {
                try {
                    connection.disconnect();
                } catch (RuntimeException ignored) {
                    // 断开失败不覆盖既有结果，也不记录敏感内容。
                }
            }
            if (!keepTemp) {
                deleteQuietly(temp);
            }
        }
    }

    @SuppressWarnings("deprecation")
    private static CheckResult inspectDownloadedApk(Context app, File file) {
        if (file == null) return CheckResult.error(KIND_ERR_INVALID);
        long length = file.length();
        if (!file.isFile() || length <= 0L || length > MAX_APK_BYTES) {
            return CheckResult.error(KIND_ERR_INVALID);
        }
        PackageManager pm = app.getPackageManager();
        if (pm == null) return CheckResult.error(KIND_ERR_INVALID);

        InstalledInfo installed = loadInstalledInfo(app, pm);
        if (installed == null) return CheckResult.error(KIND_ERR_INVALID);

        ArchiveInfo archive = loadArchive(pm, file);
        if (archive == null) return CheckResult.error(KIND_ERR_INVALID);

        if (!installed.packageName.equals(archive.packageName)) {
            return CheckResult.error(KIND_ERR_INVALID);
        }
        if (!Arrays.equals(installed.signers, archive.signers)) {
            return CheckResult.error(KIND_ERR_INVALID);
        }
        if (archive.versionCode <= installed.versionCode) {
            return CheckResult.latest(installed.versionLabel);
        }
        if (archive.minSdkVersion > Build.VERSION.SDK_INT) {
            return CheckResult.error(KIND_ERR_INCOMPATIBLE);
        }
        return CheckResult.update(installed.versionLabel, archive.versionLabel,
                archive.versionCode, file);
    }

    @SuppressWarnings("deprecation")
    private static InstalledInfo loadInstalledInfo(Context app, PackageManager pm) {
        String packageName = app.getPackageName();
        if (packageName == null || packageName.length() == 0) return null;
        int flags = Build.VERSION.SDK_INT >= 28
                ? PackageManager.GET_SIGNING_CERTIFICATES
                : PackageManager.GET_SIGNATURES;
        PackageInfo info;
        try {
            info = pm.getPackageInfo(packageName, flags);
        } catch (Exception e) {
            return null;
        }
        if (info == null) return null;
        String[] signers = extractSignerDigests(info, Build.VERSION.SDK_INT >= 28);
        if (signers == null || signers.length == 0) return null;
        long versionCode = getVersionCode(info);
        if (versionCode < 0L) return null;
        String versionLabel = formatVersion(info.versionName, versionCode);
        return new InstalledInfo(packageName, versionCode, versionLabel, signers);
    }

    @SuppressWarnings("deprecation")
    private static ArchiveInfo loadArchive(PackageManager pm, File file) {
        int flags = Build.VERSION.SDK_INT >= 28
                ? PackageManager.GET_SIGNING_CERTIFICATES
                : PackageManager.GET_SIGNATURES;
        PackageInfo info;
        try {
            // 仅通过 PackageManager.getPackageArchiveInfo 读取 APK 清单与签名信息。
            info = pm.getPackageArchiveInfo(file.getAbsolutePath(), flags);
        } catch (Exception e) {
            return null;
        }
        if (info == null || info.packageName == null
                || info.packageName.length() == 0 || info.applicationInfo == null) {
            return null;
        }
        String[] signers = extractSignerDigests(info, Build.VERSION.SDK_INT >= 28);
        if (signers == null || signers.length == 0) return null;
        long versionCode = getVersionCode(info);
        if (versionCode < 0L) return null;
        int minSdkVersion = info.applicationInfo.minSdkVersion;
        String versionLabel = formatVersion(info.versionName, versionCode);
        return new ArchiveInfo(info.packageName, versionCode, versionLabel,
                minSdkVersion, signers);
    }

    @SuppressWarnings("deprecation")
    private static long getVersionCode(PackageInfo info) {
        if (Build.VERSION.SDK_INT >= 28) {
            return info.getLongVersionCode();
        }
        return info.versionCode;
    }

    private static String[] extractSignerDigests(PackageInfo info, boolean useSigningInfo) {
        Signature[] signatures;
        try {
            if (useSigningInfo) {
                signatures = Api28Signers.apkContentsSigners(info);
            } else {
                signatures = info.signatures;
            }
        } catch (RuntimeException e) {
            return null;
        }
        if (signatures == null || signatures.length == 0) return null;

        TreeSet<String> digests = new TreeSet<>();
        for (Signature signature : signatures) {
            if (signature == null) return null;
            byte[] bytes = signature.toByteArray();
            if (bytes == null || bytes.length == 0) return null;
            try {
                MessageDigest sha256 = MessageDigest.getInstance("SHA-256");
                digests.add(toHex(sha256.digest(bytes)));
            } catch (Exception e) {
                return null;
            }
        }
        if (digests.isEmpty()) return null;
        return digests.toArray(new String[digests.size()]);
    }

    private static String toHex(byte[] bytes) {
        char[] hex = "0123456789abcdef".toCharArray();
        char[] result = new char[bytes.length * 2];
        for (int i = 0; i < bytes.length; i++) {
            int value = bytes[i] & 0xFF;
            result[i * 2] = hex[value >>> 4];
            result[i * 2 + 1] = hex[value & 0x0F];
        }
        return new String(result);
    }

    private static String formatVersion(String versionName, long versionCode) {
        String cleaned = sanitizeLabel(versionName, 32);
        if (cleaned.length() == 0) {
            return String.valueOf(versionCode);
        }
        return cleaned + " (" + versionCode + ")";
    }

    private static String sanitizeLabel(String value, int maxLength) {
        if (value == null) return "";
        StringBuilder builder = new StringBuilder();
        for (int i = 0; i < value.length() && builder.length() < maxLength; i++) {
            char ch = value.charAt(i);
            if (ch >= 0x20 && ch != 0x7F) {
                builder.append(ch);
            }
        }
        return builder.toString().trim();
    }

    private static void deliverCheckResult(final CheckResult result) {
        if (!sBusy.get() || sPhase != PHASE_NETWORK) {
            deleteQuietly(result.tempFile);
            return;
        }
        ForegroundTracker tracker = sTracker;
        Activity activity = tracker != null ? tracker.getActivity() : null;
        boolean foreground = tracker != null && tracker.isForeground();
        HomeTheme.Colors colors = sColors;

        if (result.kind == KIND_UPDATE) {
            if (!foreground || activity == null || colors == null
                    || result.tempFile == null || !result.tempFile.isFile()) {
                deleteQuietly(result.tempFile);
                finishSession();
                return;
            }
            PendingSave pending = new PendingSave(result.tempFile, result.localVersion,
                    result.newVersion, result.versionCode, colors);
            sPending = pending;
            sPhase = PHASE_CONFIRM;
            if (!showUpdateDialog(activity, pending)) {
                if (sPending == pending && sPhase == PHASE_CONFIRM) {
                    cancelPendingAndFinish();
                }
            }
            return;
        }

        finishSession();
        if (!foreground || activity == null) return;
        if (colors == null) {
            Application app = activity.getApplication();
            if (app == null) return;
            colors = HomeTheme.colors(app, HomeTheme.loadThemeId(app),
                    HomeTheme.loadThemeMode(app));
        }
        if (colors == null) return;
        if (result.kind == KIND_LATEST) {
            showMessageDialog(activity, colors, "已是最新版本",
                    "当前版本：" + result.localVersion);
        } else {
            showMessageDialog(activity, colors, "检查更新失败",
                    errorMessage(result.kind));
        }
    }

    private static String errorMessage(int kind) {
        switch (kind) {
            case KIND_ERR_INVALID:
                return "安装包校验失败，请稍后重试。";
            case KIND_ERR_INCOMPATIBLE:
                return "新版本与当前系统不兼容。";
            case KIND_ERR_STORAGE:
                return "缓存目录不可用，请稍后重试。";
            case KIND_ERR_NETWORK:
            default:
                return "无法获取更新，请检查网络后重试。";
        }
    }

    private static boolean showUpdateDialog(final Activity activity, final PendingSave pending) {
        final boolean[] decided = new boolean[]{false};
        AlertDialog dialog = buildAndShowDialog(
                activity,
                pending.colors,
                "发现新版本",
                "当前版本：" + pending.localVersion + "\n新版本：" + pending.newVersion,
                "保存安装包",
                new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialogInterface, int which) {
                        if (decided[0]) return;
                        decided[0] = true;
                        if (sPending == pending && sPhase == PHASE_CONFIRM) {
                            confirmSave(activity, pending);
                        }
                    }
                },
                "取消",
                new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialogInterface, int which) {
                        decided[0] = true;
                        if (sPending == pending && sPhase == PHASE_CONFIRM) {
                            cancelPendingAndFinish();
                        }
                    }
                },
                new DialogInterface.OnDismissListener() {
                    @Override
                    public void onDismiss(DialogInterface dialogInterface) {
                        if (!decided[0] && sPending == pending
                                && sPhase == PHASE_CONFIRM) {
                            cancelPendingAndFinish();
                        }
                    }
                });
        return dialog != null;
    }

    private static void confirmSave(final Activity activity, final PendingSave pending) {
        if (Build.VERSION.SDK_INT >= 29) {
            Application app = sApp != null ? sApp : activity.getApplication();
            if (app == null) {
                cancelPendingAndFinish();
                showToast(activity.getApplicationContext(), "保存失败");
                return;
            }
            sPhase = PHASE_SAVING;
            try {
                startMediaStoreSave(app, pending);
            } catch (RuntimeException | OutOfMemoryError e) {
                deliverSaveResult(SaveResult.failed(), pending, true);
            }
        } else {
            launchCreateDocument(activity, pending);
        }
    }

    private static void launchCreateDocument(Activity activity, PendingSave pending) {
        Context appContext = activity.getApplicationContext();
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(APK_MIME_TYPE);
        intent.putExtra(Intent.EXTRA_TITLE,
                makeApkFileName(pending.newVersion, pending.newVersionCode));
        try {
            activity.startActivityForResult(intent, REQUEST_CODE_SAVE);
        } catch (RuntimeException e) {
            cancelPendingAndFinish();
            showToast(appContext, "无法打开保存界面");
            return;
        }
        // 保留观察回调：配置重建时等待 onResult，Activity 真正结束时回收临时文件。
        sPhase = PHASE_SAF_PICKER;
    }

    private static void startMediaStoreSave(final Context app, final PendingSave pending) {
        Thread thread = new Thread(new Runnable() {
            @Override
            public void run() {
                SaveResult result;
                try {
                    result = saveToDownloads(app, pending);
                } catch (Throwable t) {
                    result = SaveResult.failed();
                }
                if (result == null) result = SaveResult.failed();
                final SaveResult finalResult = result;
                boolean posted = MAIN_HANDLER.post(new Runnable() {
                    @Override
                    public void run() {
                        deliverSaveResult(finalResult, pending, true);
                    }
                });
                if (!posted) {
                    deleteQuietly(pending.tempFile);
                }
            }
        }, "qiqu-app-update-save");
        thread.start();
    }

    private static SaveResult saveToDownloads(Context app, PendingSave pending) {
        if (Build.VERSION.SDK_INT < 29) return SaveResult.failed();
        if (!verifyBeforeSave(app, pending)) return SaveResult.invalid();
        return Api29Saver.save(app, pending);
    }

    private static boolean verifyBeforeSave(Context app, PendingSave pending) {
        if (app == null || pending == null || pending.tempFile == null) return false;
        File file = pending.tempFile;
        if (!file.isFile()) return false;
        long length = file.length();
        if (length <= 0L || length > MAX_APK_BYTES) return false;
        CheckResult checked = inspectDownloadedApk(app, file);
        return checked != null && checked.kind == KIND_UPDATE
                && checked.versionCode == pending.newVersionCode;
    }

    private static void startSafSave(final Context app, final PendingSave pending,
                                     final Uri uri) {
        Thread thread = new Thread(new Runnable() {
            @Override
            public void run() {
                SaveResult result;
                try {
                    result = saveToDocument(app, pending, uri);
                } catch (Throwable t) {
                    result = SaveResult.failed();
                }
                if (result == null) result = SaveResult.failed();
                final SaveResult finalResult = result;
                boolean posted = MAIN_HANDLER.post(new Runnable() {
                    @Override
                    public void run() {
                        deliverSaveResult(finalResult, pending, false);
                    }
                });
                if (!posted) {
                    deleteQuietly(pending.tempFile);
                }
            }
        }, "qiqu-app-update-save");
        thread.start();
    }

    private static void handleCreateDocumentResult(Activity activity, int resultCode, Intent data) {
        if (sPhase != PHASE_SAF_PICKER) {
            return;
        }
        final PendingSave pending = sPending;
        if (pending == null) {
            finishSession();
            return;
        }
        Uri uri = (resultCode == Activity.RESULT_OK && data != null) ? data.getData() : null;
        if (activity == null || activity.isFinishing() || activity.isDestroyed() || uri == null
                || !ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) {
            sPending = null;
            deleteQuietly(pending.tempFile);
            finishSession();
            return;
        }
        Application app = activity.getApplication();
        if (app == null) {
            sPending = null;
            deleteQuietly(pending.tempFile);
            finishSession();
            return;
        }
        sApp = app;
        sPhase = PHASE_SAVING;
        if (!startTracker(activity)) {
            sPending = null;
            deleteQuietly(pending.tempFile);
            finishSession();
            return;
        }
        try {
            startSafSave(app, pending, uri);
        } catch (RuntimeException | OutOfMemoryError e) {
            deliverSaveResult(SaveResult.failed(), pending, false);
        }
    }

    private static SaveResult saveToDocument(Context app, PendingSave pending, Uri uri) {
        ContentResolver resolver = app.getContentResolver();
        if (resolver == null || uri == null) return SaveResult.failed();
        OutputStream out = null;
        boolean success = false;
        try {
            // 保存前使用 PackageManager.getPackageArchiveInfo 再次完整复验。
            if (!verifyBeforeSave(app, pending)) {
                return SaveResult.invalid();
            }
            out = resolver.openOutputStream(uri, "w");
            if (out == null) return SaveResult.failed();
            if (!copyFile(pending.tempFile, out)) return SaveResult.failed();
            out.close();
            out = null;
            success = true;
            return SaveResult.success();
        } catch (Exception e) {
            return SaveResult.failed();
        } finally {
            closeQuietly(out);
            if (!success) {
                try {
                    // 仅清理本次由系统文档选择器新建的目标文档。
                    DocumentsContract.deleteDocument(resolver, uri);
                } catch (Exception ignored) {
                    // 无权限或提供方不支持删除时忽略，不记录敏感内容。
                }
            }
        }
    }

    private static boolean copyFile(File source, OutputStream out) {
        if (source == null || out == null) return false;
        long expected = source.length();
        if (expected <= 0L || expected > MAX_APK_BYTES) return false;
        FileInputStream in = null;
        try {
            in = new FileInputStream(source);
            byte[] buffer = new byte[16 * 1024];
            long total = 0L;
            int read;
            while ((read = in.read(buffer)) != -1) {
                if (read == 0) continue;
                total += read;
                if (total > MAX_APK_BYTES) return false;
                out.write(buffer, 0, read);
            }
            out.flush();
            return total == expected;
        } catch (IOException | RuntimeException e) {
            return false;
        } finally {
            closeQuietly(in);
        }
    }

    private static void deliverSaveResult(final SaveResult result, final PendingSave pending,
                                          final boolean mediaStore) {
        if (pending == null || sPending != pending) {
            deleteQuietly(pending != null ? pending.tempFile : null);
            return;
        }
        sPending = null;
        if (pending != null) {
            deleteQuietly(pending.tempFile);
        }
        ForegroundTracker tracker = sTracker;
        Activity activity = tracker != null ? tracker.getActivity() : null;
        boolean foreground = tracker != null && tracker.isForeground();
        HomeTheme.Colors colors = pending != null && pending.colors != null
                ? pending.colors : sColors;
        finishSession();
        if (!foreground || activity == null || colors == null) return;

        if (result != null && result.kind == SAVE_OK) {
            String versionText = pending != null && pending.newVersion != null
                    ? pending.newVersion : "";
            String message;
            if (mediaStore) {
                message = "新版本 " + versionText + " 已保存到“下载”目录。\n"
                        + "请前往“下载”目录点击该 APK 安装。";
            } else {
                message = "新版本 " + versionText + " 已保存到你选择的位置。\n"
                        + "请在文件管理器中点击该 APK 安装。";
            }
            showMessageDialog(activity, colors, "保存成功", message);
        } else {
            String message = result != null && result.kind == SAVE_INVALID
                    ? "安装包复验失败，未保存。"
                    : "安装包保存失败，请稍后重试。";
            showMessageDialog(activity, colors, "保存失败", message);
        }
    }

    private static AlertDialog buildAndShowDialog(final Activity activity,
                                                  HomeTheme.Colors colors,
                                                  String title,
                                                  String message,
                                                  String positiveText,
                                                  DialogInterface.OnClickListener positiveListener,
                                                  String negativeText,
                                                  DialogInterface.OnClickListener negativeListener,
                                                  DialogInterface.OnDismissListener dismissListener) {
        if (activity == null || activity.isFinishing() || activity.isDestroyed()
                || activity.getWindow() == null) {
            return null;
        }
        final HomeTheme.Colors safeColors = colors != null
                ? colors
                : HomeTheme.colors(activity.getApplicationContext(),
                        HomeTheme.loadThemeId(activity), HomeTheme.loadThemeMode(activity));
        if (safeColors == null) return null;
        int themeResId = safeColors.night
                ? android.R.style.Theme_Material_Dialog_Alert
                : android.R.style.Theme_Material_Light_Dialog_Alert;
        try {
            AlertDialog.Builder builder = new AlertDialog.Builder(activity, themeResId);
            builder.setTitle(title);
            builder.setMessage(message);
            if (positiveText != null) {
                builder.setPositiveButton(positiveText, positiveListener);
            }
            if (negativeText != null) {
                builder.setNegativeButton(negativeText, negativeListener);
            }
            final AlertDialog dialog = builder.create();
            dialog.setCanceledOnTouchOutside(false);
            if (dismissListener != null) {
                dialog.setOnDismissListener(dismissListener);
            }
            dialog.setOnShowListener(new DialogInterface.OnShowListener() {
                @Override
                public void onShow(DialogInterface dialogInterface) {
                    try {
                        applyDialogColors(activity, (AlertDialog) dialogInterface, safeColors);
                    } catch (RuntimeException ignored) {
                        // 着色失败时保留系统默认主题样式，不影响对话框可用性。
                    }
                }
            });
            dialog.show();
            return dialog;
        } catch (RuntimeException e) {
            return null;
        }
    }

    private static void applyDialogColors(Activity activity, AlertDialog dialog,
                                          HomeTheme.Colors colors) {
        Window window = dialog.getWindow();
        if (window != null) {
            GradientDrawable card = new GradientDrawable();
            card.setShape(GradientDrawable.RECTANGLE);
            card.setColor(colors.card);
            card.setCornerRadius(dp(activity, 18));
            card.setStroke(dp(activity, 1), colors.border);
            int inset = dp(activity, 16);
            window.setBackgroundDrawable(new InsetDrawable(card, inset, inset, inset, inset));
        }
        int titleId = Resources.getSystem().getIdentifier("alertTitle", "id", "android");
        if (titleId != 0) {
            TextView title = dialog.findViewById(titleId);
            if (title != null) {
                title.setTextColor(colors.text);
            }
        }
        TextView message = dialog.findViewById(android.R.id.message);
        if (message != null) {
            message.setTextColor(colors.secondary);
        }
        ColorStateList positiveColors = new ColorStateList(
                new int[][]{new int[]{android.R.attr.state_pressed}, new int[]{}},
                new int[]{colors.accentPressed, colors.accent});
        Button positive = dialog.getButton(AlertDialog.BUTTON_POSITIVE);
        if (positive != null) {
            positive.setTextColor(positiveColors);
        }
        ColorStateList negativeColors = new ColorStateList(
                new int[][]{new int[]{android.R.attr.state_pressed}, new int[]{}},
                new int[]{colors.text, colors.secondary});
        Button negative = dialog.getButton(AlertDialog.BUTTON_NEGATIVE);
        if (negative != null) {
            negative.setTextColor(negativeColors);
        }
    }

    private static void showMessageDialog(Activity activity, HomeTheme.Colors colors,
                                          String title, String message) {
        buildAndShowDialog(activity, colors, title, message, "知道了", null,
                null, null, null);
    }

    private static int dp(Context context, int value) {
        if (context == null) return value;
        return Math.round(value * context.getResources().getDisplayMetrics().density);
    }

    private static String makeApkFileName(String versionLabel, long versionCode) {
        String source = versionLabel != null ? versionLabel : "";
        StringBuilder safe = new StringBuilder();
        for (int i = 0; i < source.length() && safe.length() < 24; i++) {
            char ch = source.charAt(i);
            if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')
                    || (ch >= '0' && ch <= '9') || ch == '.' || ch == '_' || ch == '-') {
                safe.append(ch);
            } else {
                safe.append('_');
            }
        }
        if (safe.length() == 0) safe.append("new");
        return "qiqu-" + safe.toString() + "-" + versionCode + "-"
                + System.currentTimeMillis() + ".apk";
    }

    private static boolean startTracker(Activity activity) {
        stopTracker();
        if (activity == null) return false;
        Application app = activity.getApplication();
        if (app == null) return false;
        ForegroundTracker tracker = new ForegroundTracker(app, activity);
        try {
            app.registerActivityLifecycleCallbacks(tracker);
        } catch (RuntimeException e) {
            return false;
        }
        sTracker = tracker;
        return true;
    }

    private static void stopTracker() {
        ForegroundTracker tracker = sTracker;
        sTracker = null;
        if (tracker != null) {
            tracker.release();
        }
    }

    private static void cancelPendingAndFinish() {
        PendingSave pending = sPending;
        sPending = null;
        if (pending != null) {
            deleteQuietly(pending.tempFile);
        }
        finishSession();
    }

    private static void finishSession() {
        sPending = null;
        sColors = null;
        sApp = null;
        sPhase = PHASE_NONE;
        stopTracker();
        sBusy.set(false);
    }

    private static void deleteQuietly(File file) {
        if (file == null) return;
        try {
            if (file.exists()) {
                file.delete();
            }
        } catch (SecurityException ignored) {
            // 删除失败不抛出，避免影响主流程。
        }
    }

    private static void closeQuietly(Closeable closeable) {
        if (closeable == null) return;
        try {
            closeable.close();
        } catch (Exception ignored) {
            // 关闭失败不覆盖既有结果。
        }
    }

    private static void showToast(Context context, String text) {
        if (context == null || text == null) return;
        try {
            Toast.makeText(context, text, Toast.LENGTH_SHORT).show();
        } catch (RuntimeException ignored) {
            // 界面不可用时忽略提示，不影响后台收尾。
        }
    }

    /** API 28+ 独立类，避免旧系统加载 SigningInfo 相关引用。 */
    private static final class Api28Signers {
        private Api28Signers() {
        }

        static Signature[] apkContentsSigners(PackageInfo info) {
            SigningInfo signingInfo = info.signingInfo;
            if (signingInfo == null) return null;
            return signingInfo.getApkContentsSigners();
        }
    }

    /** API 29+ 独立类，使用 MediaStore.Downloads 与 IS_PENDING 写入下载目录。 */
    private static final class Api29Saver {
        private Api29Saver() {
        }

        static SaveResult save(Context app, PendingSave pending) {
            ContentResolver resolver = app.getContentResolver();
            if (resolver == null) return SaveResult.failed();
            Uri uri = null;
            OutputStream out = null;
            boolean committed = false;
            try {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME,
                        makeApkFileName(pending.newVersion, pending.newVersionCode));
                values.put(MediaStore.Downloads.MIME_TYPE, APK_MIME_TYPE);
                values.put(MediaStore.Downloads.RELATIVE_PATH,
                        Environment.DIRECTORY_DOWNLOADS + "/");
                values.put(MediaStore.Downloads.IS_PENDING, 1);
                Uri collection = MediaStore.Downloads.getContentUri(
                        MediaStore.VOLUME_EXTERNAL_PRIMARY);
                uri = resolver.insert(collection, values);
                if (uri == null) return SaveResult.failed();

                out = resolver.openOutputStream(uri, "w");
                if (out == null) return SaveResult.failed();
                if (!copyFile(pending.tempFile, out)) return SaveResult.failed();
                out.close();
                out = null;

                ContentValues publish = new ContentValues();
                publish.put(MediaStore.Downloads.IS_PENDING, 0);
                int updated = resolver.update(uri, publish, null, null);
                if (updated <= 0) return SaveResult.failed();
                committed = true;
                return SaveResult.success();
            } catch (Exception e) {
                return SaveResult.failed();
            } finally {
                closeQuietly(out);
                if (!committed && uri != null) {
                    try {
                        // 失败时删除本次新建的 MediaStore 项及其未发布文件。
                        resolver.delete(uri, null, null);
                    } catch (Exception ignored) {
                        // 清理异常不覆盖失败结果，不记录敏感内容。
                    }
                }
            }
        }
    }

    private static final class CheckResult {
        final int kind;
        final String localVersion;
        final String newVersion;
        final long versionCode;
        final File tempFile;

        private CheckResult(int kind, String localVersion, String newVersion,
                            long versionCode, File tempFile) {
            this.kind = kind;
            this.localVersion = localVersion;
            this.newVersion = newVersion;
            this.versionCode = versionCode;
            this.tempFile = tempFile;
        }

        static CheckResult latest(String localVersion) {
            return new CheckResult(KIND_LATEST, localVersion, null, 0L, null);
        }

        static CheckResult update(String localVersion, String newVersion,
                                  long versionCode, File tempFile) {
            return new CheckResult(KIND_UPDATE, localVersion, newVersion,
                    versionCode, tempFile);
        }

        static CheckResult error(int kind) {
            return new CheckResult(kind, null, null, 0L, null);
        }
    }

    private static final class InstalledInfo {
        final String packageName;
        final long versionCode;
        final String versionLabel;
        final String[] signers;

        InstalledInfo(String packageName, long versionCode, String versionLabel,
                      String[] signers) {
            this.packageName = packageName;
            this.versionCode = versionCode;
            this.versionLabel = versionLabel;
            this.signers = signers;
        }
    }

    private static final class ArchiveInfo {
        final String packageName;
        final long versionCode;
        final String versionLabel;
        final int minSdkVersion;
        final String[] signers;

        ArchiveInfo(String packageName, long versionCode, String versionLabel,
                    int minSdkVersion, String[] signers) {
            this.packageName = packageName;
            this.versionCode = versionCode;
            this.versionLabel = versionLabel;
            this.minSdkVersion = minSdkVersion;
            this.signers = signers;
        }
    }

    private static final class PendingSave {
        final File tempFile;
        final String localVersion;
        final String newVersion;
        final long newVersionCode;
        final HomeTheme.Colors colors;

        PendingSave(File tempFile, String localVersion, String newVersion,
                    long newVersionCode, HomeTheme.Colors colors) {
            this.tempFile = tempFile;
            this.localVersion = localVersion;
            this.newVersion = newVersion;
            this.newVersionCode = newVersionCode;
            this.colors = colors;
        }
    }

    private static final class SaveResult {
        final int kind;

        private SaveResult(int kind) {
            this.kind = kind;
        }

        static SaveResult success() {
            return new SaveResult(SAVE_OK);
        }

        static SaveResult failed() {
            return new SaveResult(SAVE_FAILED);
        }

        static SaveResult invalid() {
            return new SaveResult(SAVE_INVALID);
        }
    }

    /**
     * 只观察目标 Activity 的前后台变化；仅弱引用 Activity，释放时注销回调。
     * 结果回到主线程时据此避免在后台弹窗。
     */
    private static final class ForegroundTracker implements Application.ActivityLifecycleCallbacks {
        private final Application app;
        private final WeakReference<Activity> activityRef;
        private volatile boolean resumed;

        ForegroundTracker(Application app, Activity activity) {
            this.app = app;
            this.activityRef = new WeakReference<>(activity);
            this.resumed = true;
        }

        Activity getActivity() {
            return activityRef.get();
        }

        boolean isForeground() {
            Activity activity = activityRef.get();
            return resumed && activity != null
                    && !activity.isFinishing() && !activity.isDestroyed();
        }

        private boolean isTarget(Activity activity) {
            return activity != null && activity == activityRef.get();
        }

        void release() {
            try {
                app.unregisterActivityLifecycleCallbacks(this);
            } catch (RuntimeException ignored) {
                // 注销失败不影响收尾；回调只弱引用 Activity。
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
            if (isTarget(activity)) {
                resumed = true;
            }
        }

        @Override
        public void onActivityPaused(Activity activity) {
            if (isTarget(activity)) {
                resumed = false;
            }
        }

        @Override
        public void onActivityStopped(Activity activity) {
            if (isTarget(activity)) {
                resumed = false;
            }
        }

        @Override
        public void onActivitySaveInstanceState(Activity activity, Bundle outState) {
        }

        @Override
        public void onActivityDestroyed(Activity activity) {
            if (!isTarget(activity)) return;
            resumed = false;
            final boolean trulyFinishing = activity.isFinishing()
                    && !activity.isChangingConfigurations();
            final ForegroundTracker self = this;
            MAIN_HANDLER.post(new Runnable() {
                @Override
                public void run() {
                    if (sTracker != self) return;
                    if (sPending != null && sPhase == PHASE_CONFIRM) {
                        cancelPendingAndFinish();
                    } else if (trulyFinishing && sPending != null
                            && sPhase == PHASE_SAF_PICKER) {
                        cancelPendingAndFinish();
                    }
                }
            });
        }
    }
}
