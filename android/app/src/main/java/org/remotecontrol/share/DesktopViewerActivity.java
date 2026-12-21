package org.remotecontrol.share;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.os.Build;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.inputmethod.InputMethodManager;
import org.json.JSONObject;
import android.graphics.Bitmap;
import android.net.http.SslError;
import android.os.Bundle;
import android.text.InputType;
import android.view.KeyEvent;
import android.view.ViewGroup;
import android.webkit.*;
import android.widget.*;
import java.io.ByteArrayInputStream;

public class DesktopViewerActivity extends Activity {
    private ScreenInsets insets;
    private LinearLayout page;
    private TrackpadWebView viewer;
    private boolean immersive;
    private boolean waitingForKeyboardFocus;
    private int keyboardRequest;
    private int clipboardSession;
    private long clipboardSince;
    private final ClipboardManager.OnPrimaryClipChangedListener clipboardListener = this::syncClipboard;

    private void setClipboardSession(int token) {
        if (token == clipboardSession) return;
        ClipboardManager manager = getSystemService(ClipboardManager.class);
        if (clipboardSession != 0) manager.removePrimaryClipChangedListener(clipboardListener);
        clipboardSession = token;
        if (token != 0) {
            clipboardSince = System.currentTimeMillis();
            manager.addPrimaryClipChangedListener(clipboardListener);
        }
    }

    private void syncClipboard() {
        if (clipboardSession == 0 || !immersive || viewer == null || !viewer.hasWindowFocus()) return;
        long now = System.currentTimeMillis();
        String text = SharedText.changed(getSystemService(ClipboardManager.class), clipboardSince);
        if (text == null) return;
        clipboardSince = now;
        viewer.evaluateJavascript("window.remoteLocalClipboard?.(" + clipboardSession + "," +
                JSONObject.quote(text) + ")", null);
    }

    private AppUpdates updates;
    private void updateState() {
        if (updates == null || viewer == null) return;
        viewer.evaluateJavascript("window.phoneUpdateState?.("+
            org.json.JSONObject.quote(updates.message())+","+updates.available()+","+updates.busy()+")",null);
    }

    private void fullScreen(boolean active) {
        immersive = active;
        if (!active) {
            setClipboardSession(0);
            waitingForKeyboardFocus = false;
            if (viewer != null) viewer.setRemoteEditorToken(0);
            setViewerFrameRate(0);
        }
        insets.setImmersive(active);
        if (android.os.Build.VERSION.SDK_INT >= 30) {
            android.view.WindowInsetsController bars = getWindow().getInsetsController();
            if (bars == null) return;
            int types = android.view.WindowInsets.Type.systemBars();
            if (active) {
                bars.setSystemBarsBehavior(android.view.WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                bars.hide(types);
            } else bars.show(types);
        } else {
            getWindow().getDecorView().setSystemUiVisibility(active
                ? android.view.View.SYSTEM_UI_FLAG_FULLSCREEN | android.view.View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | android.view.View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY : ScreenInsets.LIGHT_BARS);
        }
    }

    private void setViewerFrameRate(int fps) {
        android.view.WindowManager.LayoutParams params = getWindow().getAttributes();
        if (params.preferredRefreshRate == fps) return;
        params.preferredRefreshRate = fps;
        getWindow().setAttributes(params);
    }

    @Override public void onWindowFocusChanged(boolean focus) {
        super.onWindowFocusChanged(focus);
        if (focus && immersive) {
            fullScreen(true);
            if (viewer != null) viewer.post(this::syncClipboard);
            if (waitingForKeyboardFocus && viewer != null) showViewerKeyboard(viewer);
        }
    }

    private void showViewerKeyboard(TrackpadWebView view) {
        final int request = ++keyboardRequest;
        waitingForKeyboardFocus = true;
        view.requestFocus();
        // System UI can take window focus while entering immersive mode.
        view.postDelayed(() -> {
            if (request != keyboardRequest || viewer != view || !immersive || !view.hasWindowFocus()) return;
            waitingForKeyboardFocus = false;
            getSystemService(InputMethodManager.class).showSoftInput(view, 0);
            if (Build.VERSION.SDK_INT >= 30) {
                WindowInsetsController controller = view.getWindowInsetsController();
                if (controller != null) controller.show(WindowInsets.Type.ime());
            }
        }, 80);
    }

    @Override public boolean dispatchKeyEvent(KeyEvent event) {
        return (viewer != null && viewer.routeScreenshotKey(event)) || super.dispatchKeyEvent(event);
    }

    @Override public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        insets = new ScreenInsets(this, page);
        if(onlineMode()) showViewer("https://appassets.androidplatform.net/online.html");
        else addressForm("", null);
    }

    protected boolean onlineMode() {
        return true;
    }

    private void addressForm(String address, String error) {
        closeViewer();
        page.removeAllViews();
        int space = (int) (20 * getResources().getDisplayMetrics().density);
        page.setPadding(space, space * 2, space, space);
        TextView title = new TextView(this);
        title.setText("連接電腦");
        title.setTextSize(24);
        page.addView(title);
        TextView help = new TextView(this);
        help.setText(error != null ? error : "輸入電腦顯示的 HTTPS 觀看網址。連線後再輸入連線碼。");
        page.addView(help);
        EditText input = new EditText(this);
        input.setSingleLine();
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setHint("https://192.168.1.20:8443/");
        input.setText(address);
        page.addView(input);
        Button connect = new Button(this);
        connect.setText("開啟觀看頁");
        connect.setOnClickListener(v -> {
            try { showViewer(DesktopOrigin.viewerUrl(input.getText().toString().trim())); }
            catch (IllegalArgumentException invalid) { input.setError("請輸入 HTTPS 觀看網址。主機專用的 #host= 連結只供電腦使用。"); }
        });
        page.addView(connect);
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void showViewer(String address) {
        String origin = DesktopOrigin.of(address);
        boolean bundled = onlineMode() && origin.equals("https://appassets.androidplatform.net");
        page.removeAllViews();
        page.setPadding(0, 0, 0, 0);
        TrackpadWebView view = new TrackpadWebView(this, origin);
        viewer = view;
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(bundled);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);
        if (bundled) {
            updates = new AppUpdates(this,new LinearLayout(this),this::updateState);
            view.addJavascriptInterface(new Object() {
                @JavascriptInterface public void refresh() { runOnUiThread(() -> updateState()); }
                @JavascriptInterface public void action(boolean install) { runOnUiThread(() -> {
                    if (viewer == view && !immersive && updates!=null) updates.action(install);
                }); }
            },"PhoneUpdates");
            view.addJavascriptInterface(new PhoneDevices(this), "PhoneDevices");
            view.addJavascriptInterface(new Object() {
                @JavascriptInterface public void setRemoteEditor(int token) {
                    runOnUiThread(() -> { if (viewer == view) view.setRemoteEditorToken(immersive ? token : 0); });
                }
                @JavascriptInterface public void keyboard(boolean show) {
                    runOnUiThread(() -> {
                        if (viewer != view) return;
                        if (show) showViewerKeyboard(view);
                        else {
                            ++keyboardRequest;
                            waitingForKeyboardFocus = false;
                            getSystemService(InputMethodManager.class).hideSoftInputFromWindow(view.getWindowToken(), 0);
                        }
                    });
                }
                @JavascriptInterface public void openRemoteLogin() {
                    runOnUiThread(() -> {
                        // Available from both the saved-PC dashboard and the locked viewer.
                        if (viewer != view || !view.hasWindowFocus()) return;
                        try {
                            startActivity(new android.content.Intent(android.content.Intent.ACTION_VIEW,
                                    android.net.Uri.parse("https://remotedesktop.google.com/access/")));
                        } catch (android.content.ActivityNotFoundException unavailable) {
                            Toast.makeText(DesktopViewerActivity.this, "找不到可開啟連結的瀏覽器", Toast.LENGTH_SHORT).show();
                        }
                    });
                }
                @JavascriptInterface public void setClipboardSync(int token) {
                    runOnUiThread(() -> {
                        if (viewer == view) setClipboardSession(immersive ? token : 0);
                    });
                }
                @JavascriptInterface public void writeRemoteClipboard(int request, String text) {
                    runOnUiThread(() -> {
                        if (viewer != view || !immersive) return;
                        boolean stored = view.hasWindowFocus() &&
                                SharedText.write(getSystemService(ClipboardManager.class), text);
                        view.evaluateJavascript("window.remoteCopyStored?.(" + request + "," + stored + ")", null);
                    });
                }
                @JavascriptInterface public void pasteFromClipboard(int request) {
                    runOnUiThread(() -> {
                        if (viewer != view || !immersive || !view.hasWindowFocus()) return;
                        ClipboardManager clipboard = getSystemService(ClipboardManager.class);
                        String value = "null";
                        try {
                            ClipData clip = clipboard.getPrimaryClip();
                            CharSequence text = clip != null && clip.getItemCount() > 0 ? clip.getItemAt(0).getText() : null;
                            if (text != null && text.length() <= 16384) value = JSONObject.quote(text.toString());
                            else if (text != null) value = "false";
                        } catch (SecurityException denied) { /* The page offers manual paste. */ }
                        view.evaluateJavascript("window.remoteClipboardText?.(" + request + "," + value + ")", null);
                    });
                }
                @JavascriptInterface public void setActive(boolean active) {
                    runOnUiThread(() -> { if (viewer == view) fullScreen(active); });
                }
                @JavascriptInterface public void setTargetFps(int fps) {
                    runOnUiThread(() -> {
                        if (viewer == view && immersive) setViewerFrameRate(VideoQuality.frameRate(fps));
                    });
                }
                @JavascriptInterface public void setScreenshotEnabled(boolean enabled) {
                    runOnUiThread(() -> { if (viewer == view) view.setScreenshotEnabled(enabled); });
                }
            }, "ViewerScreen");
        }
        settings.setSupportZoom(false);
        settings.setSupportMultipleWindows(false);
        view.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView web, WebResourceRequest request) {
                return !DesktopOrigin.matches(origin, request.getUrl().toString());
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView web, WebResourceRequest request) {
                if (bundled && DesktopOrigin.matches(origin,request.getUrl().toString())) {
                    String path=request.getUrl().getPath();
                    if(path!=null && (path.equals("/icons/uniway-remote.png") || path.matches("/icons/[a-z0-9-]+\\.svg") || path.matches("/(online\\.html|dashboard\\.css|style\\.css|online\\.mjs|relay\\.mjs|video\\.mjs|pairing\\.mjs|devices\\.mjs|presence\\.mjs|input\\.mjs|viewer-tools\\.mjs)"))) {
                        String mime=path.endsWith("png")?"image/png":path.endsWith("html")?"text/html":path.endsWith("css")?"text/css":path.endsWith("svg")?"image/svg+xml":"text/javascript";
                        try { return new WebResourceResponse(mime,"utf-8",200,"OK",java.util.Collections.singletonMap("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; connect-src wss:; media-src blob:; img-src 'self' data: blob:; frame-src 'none'; object-src 'none'; base-uri 'none'"),
                                getAssets().open(path.substring(1))); }
                        catch(java.io.IOException unavailable) { /* fall through to the denied response */ }
                    }
                } else if (!bundled && DesktopOrigin.matches(origin, request.getUrl().toString())) return null;
                return new WebResourceResponse("text/plain", "utf-8", 403, "Forbidden",
                        java.util.Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
            }
            @Override public void onPageStarted(WebView web, String url, Bitmap favicon) {
                setClipboardSession(0);
                view.navigationStarted();
                if (!DesktopOrigin.matches(origin, url)) fail("請直接輸入目標電腦的 HTTPS 觀看網址。");
            }
            @Override public void onPageCommitVisible(WebView web, String url) { view.navigationCommitted(url); }
            @Override public void onReceivedSslError(WebView web, SslErrorHandler handler, SslError problem) {
                handler.cancel();
                // The bundled dashboard is local. Failed relay sockets report their
                // own error (including availability checks for other saved hosts).
                if (bundled) return;
                fail("無法驗證主機憑證。請核對主機上的根憑證指紋，在 Android 安裝相符的 CA 憑證後重試。");
            }
            @Override public void onReceivedError(WebView web, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) fail("無法開啟觀看頁，請確認電腦已啟動分享、網址正確且網路互通。");
            }
            private void fail(String message) {
                view.post(() -> { if (viewer == view) addressForm(address, message); });
            }
        });
        page.addView(view, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        view.loadUrl(address);
    }

    private void closeViewer() {
        if (viewer == null) return;
        TrackpadWebView closing = viewer;
        viewer = null;
        if (updates!=null) {updates.close(); updates=null;}
        fullScreen(false);
        closing.navigationStarted();
        page.removeView(closing);
        closing.stopLoading();
        closing.setWebViewClient(new WebViewClient());
        closing.destroy();
    }

    @Override protected void onNewIntent(android.content.Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (onlineMode() && viewer != null) viewer.evaluateJavascript("window.openDeviceList?.()", null);
    }

    boolean viewing() { return immersive; }

    @Override public void onPause() {
        if (updates != null) updates.paused();
        if (viewer != null) viewer.onPause();
        super.onPause();
    }

    @Override public void onResume() {
        super.onResume();
        if (viewer != null) {
            viewer.onResume();
            if (onlineMode()) viewer.evaluateJavascript("window.refreshDashboard?.()", null);
        }
        if (updates != null) updates.resumed();
    }

    @Override public void onDestroy() {
        closeViewer();
        super.onDestroy();
    }
}
