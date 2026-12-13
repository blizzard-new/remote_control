package org.remotecontrol.share;

import android.content.Context;
import android.content.SharedPreferences;
import androidx.test.platform.app.InstrumentationRegistry;
import org.json.JSONObject;
import org.junit.Test;
import static org.junit.Assert.*;

/** Run on a disposable emulator, with an actual adb install -r between phases. */
public class UpdateRetentionTest {
    @Test public void pairsAndSettingsSurviveReplacement() throws Exception {
        String phase = InstrumentationRegistry.getArguments().getString("upgrade");
        if (phase == null) return;
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        PhoneDevices devices = new PhoneDevices(context);
        SharedPreferences prefs = context.getSharedPreferences("ShareActivity", Context.MODE_PRIVATE);
        String relay = "https://example.test";
        String[] ids = {"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"};
        if ("before".equals(phase)) {
            devices.setDisplayName("測試平板");
            assertTrue(prefs.edit().putString("relay", relay).commit());
            for (int i = 0; i < ids.length; i++) {
                devices.update("save", new JSONObject().put("listen", ids[i]).put("dial", ids[1-i])
                    .put("name", "PC" + i).put("address", relay)
                    .put("grant", i == 0 ? "control" : "view").toString());
            }
        }
        assertEquals("測試平板", devices.displayName());
        assertEquals(relay, prefs.getString("relay", ""));
        for (int i = 0; i < ids.length; i++) {
            boolean found = false;
            for (JSONObject item : devices.list()) {
                if (!ids[i].equals(item.getString("listen"))) continue;
                assertEquals(ids[1-i], item.getString("dial"));
                assertEquals("PC" + i, item.getString("name"));
                assertEquals(i == 0 ? "control" : "view", item.getString("grant"));
                assertEquals(relay, item.getString("address"));
                found = true;
            }
            assertTrue(found);
        }
    }
}
