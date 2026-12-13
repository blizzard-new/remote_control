package org.remotecontrol.share;

import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;

/** Foreground text exchange. Never resolve content URIs or read the clip at pairing time. */
final class SharedText {
    static final String LABEL = "Uniway Remote";
    private SharedText() {}

    static boolean valid(String text) {
        if (text == null || text.isEmpty() || text.length() > 16384 ||
                text.codePointCount(0, text.length()) > 8192) return false;
        return text.codePoints().noneMatch(c -> (c < 32 && c != 9 && c != 10 && c != 13)
                || (c >= 0xd800 && c <= 0xdfff));
    }

    static boolean write(ClipboardManager clipboard, String text) {
        if (!valid(text)) return false;
        try {
            clipboard.setPrimaryClip(ClipData.newPlainText(LABEL, text));
            return true;
        } catch (SecurityException denied) {
            return false;
        }
    }

    private static boolean fresh(ClipDescription info, long since) {
        if (info == null || info.getTimestamp() <= since ||
                LABEL.equals(String.valueOf(info.getLabel()))) return false;
        // ClipDescription.EXTRA_IS_SENSITIVE, including pre-33 devices.
        return info.getExtras() == null || !info.getExtras().getBoolean("android.content.extra.IS_SENSITIVE");
    }

    static String changed(ClipboardManager clipboard, long since) {
        try {
            if (!fresh(clipboard.getPrimaryClipDescription(), since)) return null;
            ClipData clip = clipboard.getPrimaryClip();
            if (clip == null || !fresh(clip.getDescription(), since) || clip.getItemCount() < 1) return null;
            CharSequence value = clip.getItemAt(0).getText();
            if (value == null || value.length() > 16384) return null;
            String text = value.toString();
            return valid(text) ? text : null;
        } catch (SecurityException denied) {
            return null;
        }
    }
}
