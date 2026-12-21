package org.remotecontrol.share;

import android.app.Instrumentation;
import android.content.Context;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.graphics.Insets;
import android.graphics.Point;
import android.os.Build;
import android.os.SystemClock;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.WebView;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.uiautomator.UiDevice;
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

    private Point toolCenter(WebView web) throws Exception {
        org.json.JSONArray coords = new org.json.JSONArray(evaluate(web, """
            (() => {
                const b = document.querySelector('#viewer-tools-toggle').getBoundingClientRect();
                const v = window.visualViewport;
                return [(b.x + b.width / 2 - v.offsetLeft) / v.width,
                        (b.y + b.height / 2 - v.offsetTop) / v.width];
            })()
            """));
        double x = coords.getDouble(0), y = coords.getDouble(1);
        Point point = new Point();
        test.runOnMainSync(() -> {
            int[] origin = new int[2];
            web.getLocationOnScreen(origin);
            point.set(origin[0] + (int)Math.round(x * web.getWidth()), origin[1] + (int)Math.round(y * web.getWidth()));
        });
        return point;
    }

    @Test public void floatingRemoteToolsOpenAfterTouchDrag() throws Exception {
        Context context = test.getTargetContext();
        Intent intent = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TASK | Intent.FLAG_ACTIVITY_NEW_TASK);
        DesktopViewerActivity home = (DesktopViewerActivity) test.startActivitySync(intent);
        try {
            WebView web = findWebView(home.findViewById(android.R.id.content));
            long deadline = SystemClock.elapsedRealtime() + 12000;
            while (!"true".equals(evaluate(web, "document.querySelector('#self-name')?.textContent === PhoneDevices.name()"))
                    && SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(100);
            evaluate(web, """
                (() => {
                    ViewerScreen.setActive(true);
                    document.querySelector('#stage').hidden = false;
                    window.testToolEvents = [];
                    for (const type of ['pointerdown','pointerup','pointercancel'])
                        document.addEventListener(type, e => testToolEvents.push([type,e.target.id,e.clientX,e.clientY]), true);
                })()
                """);
            String collapsed = "document.querySelector('#viewer-tools').hidden";
            assertEquals("true", evaluate(web, collapsed));
            UiDevice device = UiDevice.getInstance(test);
            device.waitForIdle();
            Point start = toolCenter(web);
            int destinationX = device.getDisplayWidth() / 4;
            int destinationY = device.getDisplayHeight() * 2 / 3;
            assertTrue(device.swipe(start.x, start.y, destinationX, destinationY, 20));
            device.waitForIdle();
            Point moved = toolCenter(web);
            String trace = evaluate(web, "[testToolEvents,innerWidth,innerHeight,visualViewport.width,visualViewport.height]");
            assertTrue("Swipe from " + start + " toward " + destinationX + "," + destinationY + " landed at " + moved + " " + trace,
                    Math.abs(moved.x - destinationX) < 16 && Math.abs(moved.y - destinationY) < 16);
            assertEquals("true", evaluate(web, collapsed));
            assertTrue(device.click(moved.x, moved.y));
            device.waitForIdle();
            assertEquals("false", evaluate(web, collapsed));
            assertTrue(device.click(moved.x, moved.y));
            device.waitForIdle();
            assertEquals("true", evaluate(web, collapsed));
            evaluate(web, "localStorage.removeItem('rc-floating-tools-position')");
        } finally {
            test.runOnMainSync(home::finish);
        }
    }

    @Test public void focusedRemoteEditorShowsSoftwareKeyboardAndReadsExplicitPaste() throws Exception {
        Context context = test.getTargetContext();
        Intent intent = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TASK | Intent.FLAG_ACTIVITY_NEW_TASK);
        DesktopViewerActivity home = (DesktopViewerActivity) test.startActivitySync(intent);
        try {
            WebView web = findWebView(home.findViewById(android.R.id.content));
            long deadline = SystemClock.elapsedRealtime() + 10000;
            String ready = "document.querySelector('#self-name')?.textContent === PhoneDevices.name()";
            while (!"true".equals(evaluate(web, ready)) &&
                    SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(100);
            assertEquals("true", evaluate(web, ready));
            assertEquals("true", evaluate(web, """
                (() => {
                    ViewerScreen.setActive(true);
                    document.querySelector('#stage').hidden = false;
                    const editor = document.querySelector('#ime');
                    editor.hidden = false;
                    editor.value = String.fromCharCode(8203, 8203);
                    editor.focus();
                    editor.setSelectionRange(1, 1);
                    window.editRequests = [];
                    window.editEvents = [];
                    for (const type of ['beforeinput','input','keydown','remote-delete'])
                        editor.addEventListener(type, e => {
                            editEvents.push([type,e.inputType || e.key,e.cancelable]);
                            if (type === 'input') editRequests.push(e.inputType);
                            if (type === 'remote-delete') editRequests.push(e.detail < 0 ? 'deleteContentBackward' : 'deleteContentForward');
                        });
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
            // Exercise the same InputConnection method that Android keyboards use
            // when repeating deletion, including the forward-delete direction.
            assertEquals(evaluate(web, "[typeof ViewerScreen.setRemoteEditor, location.href, document.activeElement.id]"),
                    "true", evaluate(web,"Number(document.activeElement.dataset.remoteEditor) > 0"));
            AtomicReference<android.view.inputmethod.InputConnection> connection = new AtomicReference<>();
            test.runOnMainSync(() -> connection.set(web.onCreateInputConnection(new android.view.inputmethod.EditorInfo())));
            assertNotNull(connection.get());
            android.os.Handler handler = connection.get().getHandler();
            if (handler == null) handler = new android.os.Handler(android.os.Looper.getMainLooper());
            for (int i = 0; i < 6; i++) {
                boolean backward = i < 3;
                CountDownLatch submitted = new CountDownLatch(1);
                handler.post(() -> {
                    if (backward) connection.get().deleteSurroundingText(1, 0);
                    else connection.get().deleteSurroundingTextInCodePoints(0, 1);
                    submitted.countDown();
                });
                assertTrue(submitted.await(4, TimeUnit.SECONDS));
                deadline = SystemClock.elapsedRealtime() + 3000;
                String expectedCount = String.valueOf(i + 1);
                while (!expectedCount.equals(evaluate(web, "editRequests.length")) &&
                       SystemClock.elapsedRealtime() < deadline) SystemClock.sleep(40);
                assertEquals(evaluate(web, "[editEvents,editRequests,document.activeElement.value.length,document.activeElement.selectionStart,document.activeElement.dataset.remoteEditor]"),
                        expectedCount, evaluate(web, "editRequests.length"));
            }
            assertEquals("true", evaluate(web, "editRequests.every((v,i) => v === (i < 3 ? 'deleteContentBackward' : 'deleteContentForward'))"));
            assertEquals("true", evaluate(web,
                    "document.activeElement.value === String.fromCharCode(8203,8203) && document.activeElement.selectionStart === 1"));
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

    @Test public void loginConsoleUsesPackagedAssetsAndLocalPairOnly() throws Exception {
        Context context = test.getTargetContext();
        PhoneDevices store = new PhoneDevices(context);
        org.json.JSONObject pc = new org.json.JSONObject()
                .put("name", "Boot test").put("platform", "Windows")
                .put("address", "https://example.invalid")
                .put("listen", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")
                .put("dial", "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB");
        String endpoint = "wss://private.example.invalid/websockify";
        store.update("save", pc.put("console", endpoint).toString());
        Intent intent = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TASK | Intent.FLAG_ACTIVITY_NEW_TASK);
        DesktopViewerActivity home = (DesktopViewerActivity) test.startActivitySync(intent);
        try {
            WebView web = findWebView(home.findViewById(android.R.id.content));
            long deadline = SystemClock.elapsedRealtime() + 18000;
            String ready = "!!window.refreshDashboard && !!document.querySelector('#remembered button')";
            while (!"true".equals(evaluate(web, ready)) && SystemClock.elapsedRealtime() < deadline)
                SystemClock.sleep(100);
            evaluate(web, """
                (() => {
                  import(location.origin+'/vendor/novnc/core/rfb.js')
                    .then(m => window.loginLoaded = typeof m.default === 'function');
                  Array.from(document.querySelectorAll('#remembered button'))
                    .find(b => b.textContent.includes('Boot test')).click();
                  document.querySelector('#advanced-login summary').click();
                  document.getElementById('private-login').click();
                })()
                """);
            String visible = "!!window.loginLoaded && document.getElementById('login-console').open";
            while (!"true".equals(evaluate(web, visible)) && SystemClock.elapsedRealtime() < deadline)
                SystemClock.sleep(100);
            assertEquals("true", evaluate(web, visible));
            assertEquals("\"\"", evaluate(web, "document.getElementById('login-url').value"));
            evaluate(web, "document.getElementById('login-exit').click()");
            assertTrue(store.update("console", pc.toString()).contains("private.example.invalid"));
            assertTrue(store.update("identify", pc.put("console", "wss://other.invalid/").toString())
                    .contains("private.example.invalid"));
            assertEquals("null", store.update("console", pc.put("console", "ws://unsafe.invalid/").toString()));
        } finally {
            store.update("forget", pc.toString());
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
