package org.remotecontrol.share;

import static org.junit.Assert.*;
import org.junit.Test;

public class SharedTextTest {
    @Test public void acceptsOnlyBoundedPlainText() {
        assertTrue(SharedText.valid("平板\n桌機\t📋"));
        assertTrue(SharedText.valid("📋".repeat(8192)));
        assertFalse(SharedText.valid("a".repeat(8193)));
        assertFalse(SharedText.valid("a\u0000b"));
        assertFalse(SharedText.valid("\ud800"));
        assertFalse(SharedText.valid(""));
        assertFalse(SharedText.valid(null));
    }
}
