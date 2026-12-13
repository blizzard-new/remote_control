package org.remotecontrol.share;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.provider.Settings;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.*;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.Signature;
import android.os.Build;
import android.os.SystemClock;
import org.remotecontrol.share.UpdateCache.Offer;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;

final class AppUpdates {
    private static final String REPO = "blizzard-new/remote_control";
    private static final String APK = "RemoteControl-Android.apk";
    private static final String API = "https://api.github.com/repos/" + REPO + "/releases/latest";
    private final SharedPreferences cacheInfo;
    private final File directory;
    private final Activity activity;
    private final TextView status;
    private final Button check, install;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final OkHttpClient http = new OkHttpClient.Builder().followSslRedirects(false)
        .callTimeout(3, TimeUnit.MINUTES).addNetworkInterceptor(chain -> {
            String host = chain.request().url().host();
            if (!chain.request().url().isHttps() || !(host.equals("github.com") || host.equals("api.github.com")
                || host.equals("release-assets.githubusercontent.com") || host.equals("objects.githubusercontent.com")))
                throw new IOException("更新下載位置無效。");
            return chain.proceed(chain.request());
        }).build();
    private Offer offer;
    private boolean waitingForPermission, foreground, closed;
    private long lastCheck;

    private Runnable observer;
    AppUpdates(Activity activity, LinearLayout page) { this(activity,page,null); }
    AppUpdates(Activity activity, LinearLayout page, Runnable observer) {
        this.observer=observer;
        this.activity = activity;
        cacheInfo = activity.getSharedPreferences("android-update", Activity.MODE_PRIVATE);
        directory = new File(activity.getCacheDir(), "updates");
        status = new TextView(activity);
        check = new Button(activity); check.setText("檢查更新");
        install = new Button(activity); install.setText("立即更新");
        install.setVisibility(View.GONE);
        page.addView(status); page.addView(check); page.addView(install);
        check.setOnClickListener(v -> check());
        install.setOnClickListener(v -> install());
        check();
    }

    static int compare(String a, String b) {
        String[] x = a.split("\\.", -1), y = b.split("\\.", -1);
        if (x.length != 3 || y.length != 3) throw new IllegalArgumentException("無效版本。");
        for (int i = 0; i < 3; i++) {
            int difference = Integer.compare(Integer.parseInt(x[i]), Integer.parseInt(y[i]));
            if (difference != 0) return difference;
        }
        return 0;
    }

    private Response get(String url) throws IOException {
        Response response = http.newCall(new Request.Builder().url(url)
            .header("User-Agent","Uniway-RemoteControl-Android").build()).execute();
        if (!response.isSuccessful() || response.body() == null) {
            int code = response.code(); response.close(); throw new IOException("GitHub HTTP " + code);
        }
        return response;
    }

    private static String downloadUrl(String version) {
        return "https://github.com/" + REPO + "/releases/download/v" + version + "/" + APK;
    }

    private Offer latest(String current) throws Exception {
        JSONObject release;
        try (Response response = get(API)) { release = new JSONObject(response.body().string()); }
        String tag = release.getString("tag_name");
        if (release.getBoolean("draft") || release.getBoolean("prerelease") || !tag.matches("v[0-9]+\\.[0-9]+\\.[0-9]+"))
            throw new IOException("無法辨識正式版版本。");
        String version = tag.substring(1);
        if (compare(version, current) <= 0) return null;
        String url = downloadUrl(version);
        JSONArray assets = release.getJSONArray("assets");
        for (int i = 0; i < assets.length(); i++) {
            JSONObject asset = assets.getJSONObject(i);
            String digest = asset.optString("digest");
            long size = asset.optLong("size");
            if (APK.equals(asset.optString("name")) && url.equals(asset.optString("browser_download_url"))
                && "uploaded".equals(asset.optString("state")) && digest.matches("sha256:[0-9a-f]{64}"))
                return new Offer(version, digest.substring(7), size);
        }
        throw new IOException("Android 新版安裝檔尚未就緒。");
    }

    String message() { return status.getText().toString(); }
    boolean available() { return offer != null; }
    boolean busy() { return !check.isEnabled(); }
    void action(boolean installing) { if (!closed && !busy()) { if (installing) install(); else check(); } }

    private void pending(String text) {
        if (closed) return;
        if (offer == null) install.setVisibility(View.GONE);
        check.setEnabled(false); install.setEnabled(false); status.setText(text);
        if(observer!=null) observer.run();
    }

    private void show(String text) {
        if (closed || activity.isFinishing() || activity.isDestroyed()) return;
        status.setText(text); check.setEnabled(true); install.setEnabled(true);
        install.setVisibility(offer == null ? View.GONE : View.VISIBLE);
        if(observer!=null) observer.run();
    }

    private Offer cached() {
        try {
            Offer saved = new Offer(cacheInfo.getString("version", ""), cacheInfo.getString("hash", ""),
                cacheInfo.getLong("size", 0));
            if (compare(saved.version, BuildConfig.VERSION_NAME) > 0) return saved;
        } catch (IllegalArgumentException ignored) { /* No valid cached offer. */ }
        return null;
    }

    private void check() {
        lastCheck = SystemClock.elapsedRealtime();
        offer = null;
        if (BuildConfig.DEBUG) { show("測試版無法安裝正式版更新。"); return; }
        pending("正在檢查版本…");
        worker.execute(() -> {
            try {
                Offer found;
                try {
                    found = latest(BuildConfig.VERSION_NAME);
                } catch (IOException offline) {
                    Offer saved = cached();
                    if (saved == null) throw offline;
                    prepare(saved, false);
                    ready(saved, "無法檢查最新版本，已驗證快取的 ");
                    return;
                }
                if (found == null) {
                    cacheInfo.edit().clear().apply();
                    UpdateCache.cleanup(directory, null);
                    activity.runOnUiThread(() -> show("目前版本 " + BuildConfig.VERSION_NAME + " 已是最新。"));
                    return;
                }
                activity.runOnUiThread(() -> pending("正在背景下載並驗證 " + found.version + "…"));
                prepare(found, true);
                cacheInfo.edit().putString("version", found.version).putString("hash", found.hash)
                    .putLong("size", found.size).apply();
                ready(found, "已下載並驗證新版 ");
            } catch (Exception e) {
                activity.runOnUiThread(() -> show("更新未完成，請再按「檢查更新」。" + e.getMessage()));
            }
        });
    }

    private void ready(Offer verified, String prefix) {
        activity.runOnUiThread(() -> {
            if (closed) return;
            offer = verified;
            show(prefix + verified.version + "。按「立即更新」並在 Android 確認，會保留配對與設定。");
        });
    }

    private boolean canInstall() {
        if (!foreground || CaptureService.status.running
                || (activity instanceof DesktopViewerActivity && ((DesktopViewerActivity)activity).viewing())) {
            show("請先結束連線，回到設定再按「立即更新」。");
            return false;
        }
        return true;
    }

    private void install() {
        if (offer == null || !canInstall()) return;
        if (!activity.getPackageManager().canRequestPackageInstalls()) {
            waitingForPermission = true;
            try {
                activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + activity.getPackageName())));
            } catch (android.content.ActivityNotFoundException | SecurityException e) {
                waitingForPermission = false; show("請在系統設定中允許此 App 安裝更新。");
            }
            return;
        }
        Offer chosen = offer;
        pending("正在確認安裝檔…");
        worker.execute(() -> {
            try {
                File file = prepare(chosen, true);
                activity.runOnUiThread(() -> {
                    if (closed || activity.isFinishing() || activity.isDestroyed()) return;
                    if (!canInstall()) return;
                    Uri uri = UpdatePackage.uri(activity, file.getName());
                    Intent intent = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    try { activity.startActivity(intent); show("請在 Android 安裝畫面確認更新。"); }
                    catch (android.content.ActivityNotFoundException | SecurityException e) { show("無法開啟系統安裝程式。"); }
                });
            } catch (Exception e) { activity.runOnUiThread(() -> show("無法安裝，請再按「檢查更新」。" + e.getMessage())); }
        });
    }

    private File prepare(Offer chosen, boolean online) throws Exception {
        // Closing the body stream releases the OkHttp response.
        UpdateCache.Download download = () -> get(downloadUrl(chosen.version)).body().byteStream();
        return UpdateCache.prepare(directory, chosen, online ? download : null, file -> verify(file, chosen));
    }

    @SuppressWarnings("deprecation")
    private static boolean official(PackageInfo info) {
        Signature[] signatures = Build.VERSION.SDK_INT >= 28
            ? (info.signingInfo == null ? null : info.signingInfo.getApkContentsSigners()) : info.signatures;
        return signatures != null && signatures.length == 1 &&
            BuildConfig.RELEASE_CERT_SHA256.equals(UpdateCache.fingerprint(signatures[0].toByteArray()));
    }

    @SuppressWarnings("deprecation")
    private void verify(File file, Offer chosen) throws Exception {
        PackageManager pm = activity.getPackageManager();
        int flags = Build.VERSION.SDK_INT >= 28 ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        PackageInfo current = pm.getPackageInfo(activity.getPackageName(), flags);
        PackageInfo apk = pm.getPackageArchiveInfo(file.getAbsolutePath(), flags);
        if (apk == null || apk.applicationInfo == null || !current.packageName.equals(apk.packageName))
            throw new IOException("安裝檔無效或不是 Uniway Remote。");
        if (!chosen.version.equals(apk.versionName) || compare(chosen.version, current.versionName) <= 0
                || (Build.VERSION.SDK_INT >= 28 ? apk.getLongVersionCode() <= current.getLongVersionCode()
                                              : apk.versionCode <= current.versionCode))
            throw new IOException("安裝檔版本不符或不是新版。");
        if ((apk.applicationInfo.flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0 || !official(apk))
            throw new IOException("此更新未通過正式簽章檢查，已停止安裝。");
        if (!official(current)) throw new IOException("本機簽章不同，無法保留資料覆蓋安裝。請勿直接刪除 App。");
    }

    void paused() { foreground = false; }
    void resumed() {
        foreground = true;
        if (!waitingForPermission) {
            if (!busy() && SystemClock.elapsedRealtime() - lastCheck >= TimeUnit.HOURS.toMillis(6)) check();
            return;
        }
        waitingForPermission = false;
        if (activity.getPackageManager().canRequestPackageInstalls()) install();
        else show("需在 Android 授權後才能安裝。");
    }

    void close() { closed = true; http.dispatcher().cancelAll(); worker.shutdownNow(); }
}
