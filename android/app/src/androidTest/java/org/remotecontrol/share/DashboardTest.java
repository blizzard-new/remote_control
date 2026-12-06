package org.remotecontrol.share;

import android.app.Instrumentation;
import android.content.Context;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.graphics.Insets;
import android.os.Build;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.WebView;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.Test;
import static org.junit.Assert.*;

public class DashboardTest {
    private final Instrumentation test = InstrumentationRegistry.getInstrumentation();

    private WebView findWebView(View view) {
        if (view instanceof WebView) return (WebView) view;
        if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) view;
            for (int i = 0; i < group.getChildCount(); i++) {
                WebView found = findWebView(group.getChildAt(i));
                if (found != null) return found;
            }
        }
        return null;
    }

    private String evaluate(WebView web, String script) throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<String> value = new AtomicReference<>();
        test.runOnMainSync(() -> web.evaluateJavascript(script, result -> {
            value.set(result);
            done.countDown();
        }));
        assertTrue(done.await(4, TimeUnit.SECONDS));
        return value.get();
    }

    @Test public void focusedRemoteEditorShowsSoftwareKeyboardAndReadsExplicitPaste() throws Exception {
        Context context = test.getTargetContext();
        Intent intent = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TASK | Intent.FLAG_ACTIVITY_NEW_TASK);
        DesktopViewerActivity home = (DesktopViewerActivity) test.startActivitySync(intent);
        try {
            WebView web = findWebView(home.findViewById(android.R.id.content));
            long deadline = SystemClock.elapsedRealtime() + 10000;
            while (!"true".equals(evaluate(web, "document.body?.dataset.page === 'devices'")) &&
                    SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(100);
            assertEquals("true", evaluate(web, """
                (() => {
                    ViewerScreen.setActive(true);
                    document.querySelector('#stage').hidden = false;
                    const editor = document.querySelector('#ime');
                    editor.hidden = false;
                    editor.focus();
                    ViewerScreen.keyboard(true);
                    return document.activeElement === editor;
                })()
                """));
            if (Build.VERSION.SDK_INT >= 30) {
                AtomicReference<Boolean> visible = new AtomicReference<>(false);
                deadline = SystemClock.elapsedRealtime() + 7000;
                do {
                    test.runOnMainSync(() -> visible.set(
                        web.getRootWindowInsets().isVisible(WindowInsets.Type.ime())));
                    if (!visible.get()) SystemClock.sleep(100);
                } while (!visible.get() && SystemClock.elapsedRealtime() < deadline);
                assertTrue("System IME should be visible above the immersive viewer", visible.get());
            }
            String sample = "中文\n平板";
            test.runOnMainSync(() -> home.getSystemService(ClipboardManager.class)
                    .setPrimaryClip(ClipData.newPlainText("test", sample)));
            evaluate(web, "window.remoteClipboardText = (request, text) => window.copied = [request,text]; ViewerScreen.pasteFromClipboard(41)");
            deadline = SystemClock.elapsedRealtime() + 5000;
            String expected = new org.json.JSONArray().put(41).put(sample).toString();
            while (!expected.equals(evaluate(web, "window.copied")) &&
                    SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(100);
            assertEquals(expected, evaluate(web, "window.copied"));
            String remote = "電腦複製的文字\n📋";
            evaluate(web, "window.remoteCopyStored=(id,ok)=>window.stored=[id,ok];"
                    + "ViewerScreen.writeRemoteClipboard(42," + org.json.JSONObject.quote(remote) + ")");
            deadline = SystemClock.elapsedRealtime() + 5000;
            while (!"[42,true]".equals(evaluate(web, "window.stored")) &&
                    SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(100);
            assertEquals("[42,true]", evaluate(web, "window.stored"));
            test.runOnMainSync(() -> {
                android.widget.EditText localField = new android.widget.EditText(home);
                home.addContentView(localField, new android.view.ViewGroup.LayoutParams(300, 100));
                localField.requestFocus();
                localField.setSelection(0);
                assertTrue(localField.onTextContextMenuItem(android.R.id.paste));
                assertEquals(remote, localField.getText().toString());
            });
        } finally {
            test.runOnMainSync(home::finish);
        }
    }

    @Test public void launcherShowsDeviceListInsideSystemBars() throws Exception {
        Context context = test.getTargetContext();
        Intent intent = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        assertNotNull(intent);
        intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TASK | Intent.FLAG_ACTIVITY_NEW_TASK);
        DesktopViewerActivity home = (DesktopViewerActivity) test.startActivitySync(intent);
        try {
            Intent old = new Intent().setClassName(context, context.getPackageName() + ".ShareActivity");
            assertEquals(DesktopViewerActivity.class.getName(), context.getPackageManager()
                    .getActivityInfo(old.getComponent(), 0).targetActivity);
            WebView web = findWebView(home.findViewById(android.R.id.content));
            assertNotNull(web);
            long deadline = SystemClock.elapsedRealtime() + 12000;
            AtomicReference<String> state = new AtomicReference<>();
            while (SystemClock.elapsedRealtime() < deadline && !"true".equals(state.get())) {
                CountDownLatch done = new CountDownLatch(1);
                test.runOnMainSync(() -> web.evaluateJavascript(
                    "document.body?.dataset.page === 'devices' && document.getElementById('self-name')?.textContent === PhoneDevices.name() && document.getElementById('connected-count')?.textContent === '0' && document.getElementById('phone-code')?.getBoundingClientRect().height > 0",
                    result -> { state.set(result); done.countDown(); }));
                assertTrue("WebView did not respond before the launcher deadline",
                        done.await(Math.max(1, deadline - SystemClock.elapsedRealtime()), TimeUnit.MILLISECONDS));
                SystemClock.sleep(100);
            }
            assertEquals("Launcher did not open the device directory", "true", state.get());
            if (Build.VERSION.SDK_INT >= 30) test.runOnMainSync(() -> {
                View decor = home.getWindow().getDecorView();
                WindowInsets insets = decor.getRootWindowInsets();
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                assertTrue("Expected a visible status bar", bars.top > 0);
                int[] pos = new int[2], origin = new int[2];
                web.getLocationInWindow(pos);
                decor.getLocationInWindow(origin);
                assertTrue(pos[1] >= origin[1] + bars.top);
                assertTrue(pos[1] + web.getHeight() <= origin[1] + decor.getHeight() - bars.bottom);
                assertTrue(pos[0] >= origin[0] + bars.left);
                assertTrue(pos[0] + web.getWidth() <= origin[0] + decor.getWidth() - bars.right);
            });
        } finally {
            test.runOnMainSync(home::finish);
        }
    }
}
