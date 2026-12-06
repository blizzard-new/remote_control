package org.remotecontrol.share;

import android.content.Context;
import android.view.InputDevice;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.view.inputmethod.InputConnectionWrapper;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.ViewConfiguration;
import android.webkit.WebView;
import org.json.JSONObject;

/** Routes Android scroll axes to the same input channel as browser wheel events. */
final class TrackpadWebView extends WebView {
    private final String origin;
    private final ViewConfiguration config;
    private int documentVersion;
    private volatile int remoteEditorToken;
    private boolean committed;
    private boolean screenshotEnabled, screenshotHeld;

    TrackpadWebView(Context context, String origin) {
        super(context);
        this.origin = origin;
        config = ViewConfiguration.get(context);
    }

    void navigationStarted() {
        documentVersion++;
        committed = false;
        remoteEditorToken = 0;
        setScreenshotEnabled(false);
    }

    void navigationCommitted(String address) {
        committed = DesktopOrigin.matches(origin, address);
    }

    void setScreenshotEnabled(boolean enabled) {
        screenshotEnabled = enabled;
        screenshotHeld = false;
    }

    void setRemoteEditorToken(int token) {
        remoteEditorToken = committed && DesktopOrigin.matches(origin, getUrl()) ? token : 0;
    }

    @Override public InputConnection onCreateInputConnection(EditorInfo info) {
        InputConnection base = super.onCreateInputConnection(info);
        if (base == null || !"https://appassets.androidplatform.net".equals(origin)) return base;
        return new InputConnectionWrapper(base, false) {
            // A keyboard can start composition and delete a candidate in one IME batch,
            // before the corresponding DOM compositionstart reaches the Java bridge.
            private int composingToken;
            @Override public boolean setComposingText(CharSequence text, int position) {
                composingToken = text != null && text.length() > 0 ? remoteEditorToken : 0;
                return super.setComposingText(text, position);
            }
            @Override public boolean setComposingRegion(int start, int end) {
                composingToken = start != end ? remoteEditorToken : 0;
                return super.setComposingRegion(start, end);
            }
            @Override public boolean finishComposingText() {
                composingToken = 0;
                return super.finishComposingText();
            }
            @Override public boolean commitText(CharSequence text, int position) {
                composingToken = 0;
                return super.commitText(text, position);
            }
            private boolean remoteDelete(int before, int after) {
                int token = remoteEditorToken;
                if (token == 0 || token == composingToken || before < 0 || after < 0 ||
                        (before == 0) == (after == 0) || Math.max(before, after) > 128) return false;
                // The remote document owns the real caret. Editing WebView's tiny placeholder
                // instead lets Chromium overwrite its restored selection at the end of the batch.
                int count = after - before;
                return post(() -> {
                    if (remoteEditorToken != token || !hasWindowFocus() || !DesktopOrigin.matches(origin, getUrl())) return;
                    evaluateJavascript("document.activeElement?.dataset.remoteEditor === '" + token +
                            "' && document.activeElement.dispatchEvent(new CustomEvent('remote-delete',{detail:" + count + "}))", null);
                });
            }
            @Override public boolean deleteSurroundingText(int before, int after) {
                return remoteDelete(before, after) || super.deleteSurroundingText(before, after);
            }
            @Override public boolean deleteSurroundingTextInCodePoints(int before, int after) {
                return remoteDelete(before, after) || super.deleteSurroundingTextInCodePoints(before, after);
            }
        };
    }

    static boolean isScreenshotKey(KeyEvent event) {
        int key = event.getKeyCode();
        return key == KeyEvent.KEYCODE_SYSRQ || key == KeyEvent.KEYCODE_SCREENSHOT ||
                (key == KeyEvent.KEYCODE_UNKNOWN && event.isFromSource(InputDevice.SOURCE_KEYBOARD) &&
                        (event.getScanCode() == 99 || event.getScanCode() == 210));
    }

    boolean routeScreenshotKey(KeyEvent event) {
        if (!screenshotEnabled || !committed || !DesktopOrigin.matches(origin, getUrl()) ||
                !isScreenshotKey(event) ||
                (event.getAction() != KeyEvent.ACTION_DOWN && event.getAction() != KeyEvent.ACTION_UP))
            return false;
        boolean down = event.getAction() == KeyEvent.ACTION_DOWN;
        if (!event.isCanceled() && !screenshotHeld && event.getRepeatCount() == 0)
            evaluateJavascript("location.origin===" + JSONObject.quote(origin) +
                    " && window.remoteControlAndroidScreenshot?.()", null);
        screenshotHeld = down;
        return true;
    }

    @Override public boolean onGenericMotionEvent(MotionEvent event) {
        if (!committed || event.getActionMasked() != MotionEvent.ACTION_SCROLL ||
                !(event.isFromSource(InputDevice.SOURCE_CLASS_POINTER) || event.isFromSource(InputDevice.SOURCE_TOUCHPAD)) ||
                !DesktopOrigin.matches(origin, getUrl())) return super.onGenericMotionEvent(event);
        String arguments = wheelArguments(event.getX(), event.getY(), event.getAxisValue(MotionEvent.AXIS_HSCROLL),
                event.getAxisValue(MotionEvent.AXIS_VSCROLL), config.getScaledHorizontalScrollFactor(),
                config.getScaledVerticalScrollFactor(), getWidth(), getHeight());
        if (arguments == null) return super.onGenericMotionEvent(event);
        MotionEvent original = MotionEvent.obtain(event);
        int version = documentVersion;
        // This is one-way page evaluation. The page has no native interface.
        String route = "location.origin===" + JSONObject.quote(origin)
                + " && typeof window.remoteControlAndroidWheel==='function' && window.remoteControlAndroidWheel("
                + arguments + ")===true";
        evaluateJavascript(route, handled -> {
            try {
                if (version == documentVersion && committed && !"true".equals(handled)
                        && DesktopOrigin.matches(origin, getUrl()) && isAttachedToWindow()) {
                    // Restore the original browser event over controls, letterboxing, and normal webpages.
                    super.onGenericMotionEvent(original);
                }
            } finally { original.recycle(); }
        });
        return true;
    }

    static String wheelArguments(float x, float y, float horizontal, float vertical, float factorX, float factorY,
                                int width, int height) {
        if (width <= 0 || height <= 0 || (horizontal == 0 && vertical == 0)) return null;
        double dx = (double) horizontal * factorX / width;
        double dy = -(double) vertical * factorY / height;
        if (!Float.isFinite(x) || !Float.isFinite(y) || !Double.isFinite(dx) || !Double.isFinite(dy)) return null;
        return (double) x / width + "," + (double) y / height + "," + dx + "," + dy;
    }

    @Override public void destroy() {
        navigationStarted();
        super.destroy();
    }
}
