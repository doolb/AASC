package com.aasc.vd.local;

import android.content.Context;
import android.util.Base64;
import com.tananaev.adblib.AdbBase64;
import com.tananaev.adblib.AdbConnection;
import com.tananaev.adblib.AdbCrypto;
import com.tananaev.adblib.AdbStream;
import java.io.File;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.Arrays;
import java.util.concurrent.TimeUnit;

// 只接受应用内调用。凭据经 ADB 原始标准输入 传递，命令行只含本包路径和固定入口。
public final class GatewayLaunch implements Runnable {
    private static GatewayLaunch current;
    private static int next;
    private final int id;
    private final Context context;
    private final int port;
    private final byte[] ticket;
    private final Thread worker = new Thread(this, "vd-authorize");
    private volatile boolean stopped;
    private volatile int status = 1;
    private volatile Socket socket;
    private volatile AdbConnection adb;
    private volatile AdbStream command;

    private GatewayLaunch(Context app, int port, byte[] ticket) {
        this.context = app.getApplicationContext();
        this.port = port;
        this.ticket = ticket.clone();
        id = ++next;
    }

    public static synchronized int begin(Context app, int port, byte[] ticket) {
        if (current != null || ticket == null || ticket.length != Agent.SIZE) return 0;
        current = new GatewayLaunch(app, port, ticket);
        current.worker.start();
        return current.id;
    }

    public static int state(int id) {
        GatewayLaunch launch;
        synchronized (GatewayLaunch.class) { launch = current; }
        if (launch == null || launch.id != id || launch.stopped) return -1;
        if (launch.status == 3) {
            try {
                if (launch.command == null || launch.command.isClosed()) return -4;
            } catch (Throwable unavailable) { return -1; }
        }
        return launch.status;
    }

    public static void end(int id) {
        GatewayLaunch launch;
        synchronized (GatewayLaunch.class) {
            if (current == null || current.id != id) return;
            launch = current;
            launch.stopped = true;
        }
        launch.worker.interrupt();
        launch.close();
        try { launch.worker.join(1800); } catch (InterruptedException ignored) {}
        synchronized (GatewayLaunch.class) {
            if (current == launch) current = null;
        }
    }

    @Override public void run() {
        try {
            if (stopped) return;
            launchAdb();
            if (stopped) return;
            status = 3;
        } catch (Throwable unavailable) {
            status = status == 1 ? -2 : -3;
        } finally {
            Arrays.fill(ticket, (byte)0);
            if (stopped || status != 3) close();
        }
    }

    private synchronized void close() {
        try { if (socket != null) socket.close(); } catch (Exception ignored) {}
        try { if (adb != null) adb.close(); } catch (Exception ignored) {}
        socket = null;
        adb = null;
    }

    // Android 调试授权对话框显示的是 ADB 公钥二进制的 MD5。仅用于人工对照，不用于验证网络证书。
    public static String fingerprint(Context ctx) {
        try {
            byte[] payload = keys(ctx.getApplicationContext()).getAdbPublicKeyPayload();
            int end = 0;
            while (end < payload.length && payload[end] != ' ') end++;
            byte[] raw = Base64.decode(payload, 0, end, Base64.DEFAULT);
            byte[] hash = java.security.MessageDigest.getInstance("MD5").digest(raw);
            StringBuilder result = new StringBuilder();
            for (byte b : hash) {
                if (result.length() > 0) result.append(':');
                result.append(String.format(java.util.Locale.ROOT, "%02X", b & 255));
            }
            return result.toString();
        } catch (Exception failure) { return null; }
    }

    // 直连远端手机与本机自带网关分开授权。只返回调试公钥或单次握手签名，不向 .NET 导出私钥。
    public static byte[] controller(Context context, byte[] token) {
        try {
            AdbCrypto identity = keys(context.getApplicationContext(), "screen-controller-adb");
            if (token.length == 0) return identity.getAdbPublicKeyPayload();
            return token.length == 20 ? identity.signAdbTokenPayload(token) : null;
        } catch (Exception failure) { return null; }
    }
    private static AdbCrypto keys(Context context) throws Exception { return keys(context, "gateway-adb"); }
    private static synchronized AdbCrypto keys(Context context, String folderName) throws Exception {
        // 本应用单独生成且仅保存在不可备份的内部目录，绝不读取或复用电脑的 ADB 密钥。
        File root = context.getNoBackupFilesDir();
        File folder = new File(root, folderName);
        AdbBase64 base64 = data -> Base64.encodeToString(data, Base64.NO_WRAP);
        if (!folder.exists()) {
            File fresh = new File(root, "gateway-key-" + java.util.UUID.randomUUID());
            if (!fresh.mkdir()) throw new IOException();
            try {
                AdbCrypto generated = AdbCrypto.generateAdbKeyPair(base64);
                generated.saveAdbKeyPair(new File(fresh, "key"), new File(fresh, "pub"));
                if (!fresh.renameTo(folder)) throw new IOException();
            } finally {
                new File(fresh, "key").delete();
                new File(fresh, "pub").delete();
                fresh.delete();
            }
        }
        return AdbCrypto.loadAdbKeyPair(base64, new File(folder, "key"), new File(folder, "pub"));
    }

    private void launchAdb() throws Exception {
        if (port < 1 || port > 65535) throw new IllegalArgumentException();
        String path = Agent.apk(context.getApplicationInfo().sourceDir);
        AdbCrypto crypto = keys(context);
        if (stopped) throw new IOException();
        Socket local = socket = new LocalAdbSocket();
        local.connect(new InetSocketAddress(InetAddress.getByAddress(new byte[]{127,0,0,1}), port), 5000);
        if (stopped) throw new IOException();
        AdbConnection connection = adb = AdbConnection.create(local, crypto);
        if (!connection.connect(90, TimeUnit.SECONDS, false) || stopped) throw new IOException();
        status = 2;
        command = connection.open("exec:CLASSPATH=" + path +
                " exec /system/bin/app_process / com.aasc.vd.local.Agent");
        if (stopped) throw new IOException();
        command.write(ticket);
    }
}
