package org.remotecontrol.share;

import java.io.*;
import java.nio.file.Files;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.remotecontrol.share.UpdateCache.Offer;

import static org.junit.Assert.*;

public class UpdateCacheTest {
    @Rule public TemporaryFolder tmp = new TemporaryFolder();
    private final byte[] data = {97, 98, 99};
    private final String hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    private final Offer offer = new Offer("1.0.3", hash, data.length);
    private int downloads, checks;
    private final UpdateCache.Download source = () -> { downloads++; return new ByteArrayInputStream(data); };
    private final UpdateCache.Verify verify = file -> {
        checks++;
        assertArrayEquals(data, Files.readAllBytes(file.toPath()));
    };

    @Test public void prefetchThenInstallChecksTwiceButDownloadsOnce() throws Exception {
        File root = tmp.getRoot();
        File apk = UpdateCache.prepare(root, offer, source, verify);
        assertEquals(hash + ".apk", apk.getName());
        assertEquals(apk, UpdateCache.prepare(root, offer, null, verify));
        assertEquals(1, downloads);
        assertEquals(2, checks);
        Files.write(apk.toPath(), new byte[]{0, 0, 0});
        assertEquals(apk, UpdateCache.prepare(root, offer, source, verify));
        assertEquals(2, downloads);
        assertEquals(3, checks);
        assertEquals(hash, UpdateCache.fingerprint(data));
    }

    @Test public void rejectsInvalidDownloadsBeforePackageChecks() {
        for (byte[] bad : new byte[][]{{97,98},{97,98,99,0},{0,1,2}}) {
            assertThrows(IOException.class, () -> UpdateCache.prepare(tmp.getRoot(), offer,
                () -> new ByteArrayInputStream(bad), verify));
        }
        assertEquals(0, checks);
        assertEquals(0, tmp.getRoot().list().length);
    }

    @Test public void badSignatureAndNetworkFailureNeverPublish() {
        assertThrows(SecurityException.class, () -> UpdateCache.prepare(tmp.getRoot(), offer, source,
            file -> { throw new SecurityException(); }));
        assertThrows(IOException.class, () -> UpdateCache.prepare(tmp.getRoot(), offer,
            () -> { throw new IOException(); }, verify));
        assertEquals(0, tmp.getRoot().list().length);
    }

    @Test public void invalidMetadataCannotSelectPathsOrUnboundedDownloads() {
        assertThrows(IllegalArgumentException.class, () -> new Offer("../", hash, 1));
        assertThrows(IllegalArgumentException.class, () -> new Offer("1.0.0", "../", 1));
        assertThrows(IllegalArgumentException.class, () -> new Offer("1.0.0", hash, 0));
        assertThrows(IllegalArgumentException.class, () -> new Offer("1.0.0", hash, UpdateCache.LIMIT+1));
    }

    @Test public void cleanupOnlyRemovesUpdateFiles() throws Exception {
        File other = tmp.newFile("other.dat");
        File old = tmp.newFile("0".repeat(64) + ".apk");
        File apk = UpdateCache.prepare(tmp.getRoot(), offer, source, verify);
        assertFalse(old.exists());
        assertTrue(apk.exists());
        UpdateCache.cleanup(tmp.getRoot(), null);
        assertFalse(apk.exists());
        assertTrue(other.exists());
    }
}
