package com.aasc.vd.local;

import android.system.Os;
import java.io.Closeable;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

// 只有当前 shell 助手使用此随机目录。执行前校验固定的 APK 资源摘要并移除写位，绝不改动已有工具。
final class AgentAssets implements Closeable {
    private final File folder = new File("/data/local/tmp/vd-ondevice-" + UUID.randomUUID());
    private final String apk;
    private boolean created;
    private File server, keys, mouse;
    private static final File DEX_MOUSE = new File("/data/local/tmp/dex-mouse.dex");
    private static final String MOUSE_SHA = "1db6a86686f798c951e5f40d41a253264ce4969dee2b809932a3ff6af1bd3abf";
    AgentAssets(String apk) { this.apk = apk; }

    private File write(InputStream source, String name, String expected) throws Exception {
        if (!created) {
            Os.mkdir(folder.getPath(), 0700);
            created = true;
        }
        File file = new File(folder, name);
        if (!file.createNewFile()) throw new IOException();
        try (FileOutputStream out = new FileOutputStream(file)) {
            Os.chmod(file.getPath(), 0400);
            MessageDigest hash = MessageDigest.getInstance("SHA-256");
            byte[] buffer = new byte[16384];
            int total = 0, n;
            while ((n = source.read(buffer)) > 0) {
                total += n;
                if (total > 16777216) throw new IOException();
                hash.update(buffer, 0, n);
                out.write(buffer, 0, n);
            }
            StringBuilder actual = new StringBuilder();
            for (byte b : hash.digest()) actual.append(String.format(Locale.ROOT, "%02x", b & 255));
            if (!expected.equals(actual.toString())) throw new SecurityException();
            return file;
        } catch (Exception error) {
            file.delete();
            throw error;
        }
    }

    private File unpack(String name, String dest, String expected) throws Exception {
        try (ZipFile pkg = new ZipFile(apk)) {
            ZipEntry entry = pkg.getEntry("assets/gateway/" + name);
            if (entry == null || entry.getSize() < 1 || entry.getSize() > 16777216) throw new IOException();
            try (InputStream source = pkg.getInputStream(entry)) { return write(source, dest, expected); }
        }
    }
    String server() throws Exception {
        if (server == null) server = unpack("scrcpy-server", "screen.jar", BuildDigest.SERVER);
        return server.getAbsolutePath();
    }
    String keys() throws Exception {
        if (keys == null) keys = unpack("VD.DexKeyboard.dex", "keyboard.dex", BuildDigest.KEYS);
        return keys.getAbsolutePath();
    }
    boolean hasMouse() {
        if (mouse != null) return true;
        if (!DEX_MOUSE.isFile() || DEX_MOUSE.length() > 1048576) return false;
        try (InputStream source = new FileInputStream(DEX_MOUSE)) {
            mouse = write(source, "mouse.dex", MOUSE_SHA);
            return true;
        } catch (Exception unavailable) { return false; }
    }
    String mouse() {
        if (mouse == null) throw new SecurityException();
        return mouse.getAbsolutePath();
    }

    @Override public void close() throws IOException {
        if (!created) return;
        for (File file : new File[]{server, keys, mouse}) if (file != null) file.delete();
        // 部分 Android 运行时会在同目录生成自己的编译缓存。限定本轮文件名、扩展名和架构。
        File oat = new File(folder, "oat");
        for (String arch : new String[]{"arm", "arm64", "x86", "x86_64"}) {
            File dir = new File(oat, arch);
            if (!dir.isDirectory() || !dir.getCanonicalFile().equals(dir)) continue;
            for (String name : new String[]{"screen", "keyboard", "mouse"}) {
                for (String ext : new String[]{".odex", ".vdex", ".art"}) new File(dir, name + ext).delete();
            }
            dir.delete();
        }
        oat.delete();
        if (!folder.delete() && folder.exists()) throw new IOException();
        created = false;
    }
}
