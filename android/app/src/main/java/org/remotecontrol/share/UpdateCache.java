package org.remotecontrol.share;

import java.io.*;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/** Only verified packages get a name readable by UpdatePackage. */
final class UpdateCache {
    static final long LIMIT = 160L * 1024 * 1024;

    interface Download { InputStream open() throws IOException; }
    interface Verify { void check(File file) throws Exception; }

    static final class Offer {
        final String version, hash;
        final long size;

        Offer(String version, String hash, long size) {
            if (!version.matches("[0-9]+\\.[0-9]+\\.[0-9]+") || !hash.matches("[0-9a-f]{64}")
                    || size <= 0 || size > LIMIT) throw new IllegalArgumentException("更新資料無效。");
            this.version = version;
            this.hash = hash;
            this.size = size;
        }
    }

    private static MessageDigest sha256() {
        try { return MessageDigest.getInstance("SHA-256"); }
        catch (NoSuchAlgorithmException impossible) { throw new AssertionError(impossible); }
    }

    static String fingerprint(byte[] certificate) {
        return hex(sha256().digest(certificate));
    }

    private static String hex(byte[] bytes) {
        StringBuilder result = new StringBuilder();
        for (byte b : bytes) result.append(Integer.toHexString((b & 255) | 256), 1, 3);
        return result.toString();
    }

    private static boolean matches(Offer offer, InputStream input, OutputStream copy) throws IOException {
        MessageDigest digest = sha256();
        byte[] buffer = new byte[65536];
        long total = 0;
        for (int n; (n = input.read(buffer)) != -1;) {
            if (Thread.currentThread().isInterrupted()) throw new InterruptedIOException();
            total += n;
            if (total > offer.size) return false;
            digest.update(buffer, 0, n);
            if (copy != null) copy.write(buffer, 0, n);
        }
        return total == offer.size && offer.hash.equals(hex(digest.digest()));
    }

    // The device list and the sharing activity can both check for updates.
    static synchronized File prepare(File directory, Offer offer, Download download, Verify verify) throws Exception {
        if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("無法儲存更新檔。");
        File apk = new File(directory, offer.hash + ".apk");
        if (apk.isFile() && apk.length() == offer.size) {
            try (InputStream in = new FileInputStream(apk)) {
                if (matches(offer, in, null)) {
                    verify.check(apk);
                    return apk;
                }
            }
        }
        if (apk.exists() && !apk.delete()) throw new IOException("無法清理損壞的更新檔。");
        if (download == null) throw new IOException("更新檔已清除，請重新檢查更新。");
        // Non-hex filenames cannot be opened by the installer provider.
        File temp = File.createTempFile("pending-", ".apk", directory);
        try {
            try (InputStream in = download.open(); OutputStream out = new FileOutputStream(temp)) {
                if (!matches(offer, in, out)) throw new IOException("下載不完整或檔案驗證失敗。");
            }
            verify.check(temp);
            if (!temp.renameTo(apk)) throw new IOException("無法儲存安裝檔。");
            cleanup(directory, apk);
            return apk;
        } finally {
            temp.delete();
        }
    }

    static synchronized void cleanup(File directory, File keep) {
        File[] files = directory.listFiles();
        if (files == null) return;
        for (File file : files) {
            if (!file.equals(keep) && file.getName().matches("([a-f0-9]{64}|pending-.*|download.*)\\.apk"))
                file.delete();
        }
    }

    private UpdateCache() {}
}
