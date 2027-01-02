package com.aasc.vd.local;

import android.os.Build;
import android.os.SystemClock;
import java.io.ByteArrayInputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Arrays;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

// 本机 ADB 的固定 app_process 入口。只运行于 shell UID，既不监听局域网也不接收任意命令。
public final class Agent {
    static final int SIZE = 67;
    private static final int PHONE = 1, DEX = 2, EXTERNAL = 4, INPUT = 8, PREVIEW = 16, AUDIO = 32;
    private static final byte[] EMPTY = new byte[0];
    private static final String SNAPSHOT =
        "echo --VD-DISPLAY--; dumpsys display | grep -E 'DisplayDeviceInfo|mCurrentLayerStack=|mDisplayId=|mLayerStack=|mHasContent=|mPrimaryDisplayDevice=|mBaseDisplayInfo=|mOverrideDisplayInfo=|mIsEnabled='; " +
        "echo --VD-DEX--; dumpsys desktopmode 2>/dev/null | grep -E '^ *m(DesktopDisplayId|ConnectedDisplay)='; " +
        "echo --VD-INPUT--; dumpsys input | grep -E 'ViewportExternal:|Viewport: displayId=|FocusedDisplayId|Focused display id'; " +
        "dumpsys window displays | grep -E 'mTopFocusedDisplayId=|mFocusedDisplayId=|^  Display: mDisplayId=|^    mCurrentFocus=' | " +
        "sed -E 's/(Window\\{[0-9a-fA-F]+).*/\\1}/'; " +
        "dumpsys window windows | grep '^  mCurrentFocus=Window' | cut -d' ' -f3 | sed 's/mCurrentFocus=/vdGlobalFocus=/'; true";

    private final Socket raw = new Socket();
    private final AgentAssets assets;
    private final MediaLane[] lanes = new MediaLane[2];
    private boolean directMode;
    private int flags;
    private DataOutputStream output;
    private Process keys;

    Agent(String path) { this(new AgentAssets(apk(path))); }
    private Agent(AgentAssets bundle) { assets = bundle; }

    // 直连只接收已获 Android 授权的 ADB 标准流。此入口不监听端口，不依赖被控设备上的应用。
    static void direct(String path) throws Exception {
        if (android.os.Process.myUid() != 2000 || path == null ||
                !path.matches("/data/local/tmp/vd-adb-[a-f0-9]{32}/screen[.]jar")) throw new SecurityException();
        Agent agent = new Agent(new AgentAssets(path));
        try {
            agent.directMode = true;
            agent.flags = PHONE | DEX | EXTERNAL | INPUT | PREVIEW | AUDIO;
            agent.output = new DataOutputStream(new java.io.BufferedOutputStream(
                    new java.io.FileOutputStream(java.io.FileDescriptor.out), 16387));
            agent.output.writeInt(0x56444131);
            agent.output.flush();
            agent.serve(new DataInputStream(new java.io.FileInputStream(java.io.FileDescriptor.in)));
        } finally {
            agent.stop();
            agent.shutdown();
        }
    }

    static String apk(String path) {
        if (path == null || !path.matches("(?:/data|/mnt/expand/[A-Za-z0-9-]+)/app/(?:[A-Za-z0-9_~+=-]+/)?" +
                "com\\.aasc\\.virtualdesktopclient(?:\\.validation)?-[A-Za-z0-9_~+=-]+/base\\.apk"))
            throw new SecurityException();
        return path;
    }

    public static void main(String[] args) {
        try {
            if (args.length != 0 || android.os.Process.myUid() != 2000) throw new SecurityException();
            Agent agent = new Agent(System.getenv("CLASSPATH"));
            byte[] ticket = new byte[SIZE];
            DataInputStream stdin = new DataInputStream(System.in);
            stdin.readFully(ticket);
            Child.thread("vd-owner", () -> {
                try { stdin.read(); } catch (IOException ignored) {}
                agent.stop();
            });
            agent.run(ticket);
        } catch (Throwable ignored) { System.exit(1); }
    }

    private static final class Identity implements X509TrustManager {
        private final byte[] expected;
        Identity(byte[] expected) { this.expected = expected; }
        @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
        @Override public void checkClientTrusted(X509Certificate[] chain, String method) throws CertificateException {
            throw new CertificateException();
        }
        @Override public void checkServerTrusted(X509Certificate[] chain, String method) throws CertificateException {
            if (chain == null || chain.length == 0) throw new CertificateException();
            try {
                chain[0].checkValidity();
                byte[] hash = MessageDigest.getInstance("SHA-256").digest(chain[0].getEncoded());
                if (!MessageDigest.isEqual(hash, expected)) throw new CertificateException();
            } catch (Exception error) { throw new CertificateException(error); }
        }
    }

    void run(byte[] ticket) throws Exception {
        if (ticket.length != SIZE || android.os.Process.myUid() != 2000) throw new SecurityException();
        int port = (ticket[0] & 255) * 256 + (ticket[1] & 255);
        flags = ticket[66] & 255;
        if (port < 1 || flags > 63 || (flags & 7) == 0) throw new SecurityException();
        try {
            raw.setTcpNoDelay(true);
            raw.connect(new InetSocketAddress("127.0.0.1", port), 5000);
            raw.setSoTimeout(12000);
            SSLContext tls = SSLContext.getInstance("TLS");
            tls.init(null, new TrustManager[]{new Identity(Arrays.copyOfRange(ticket, 2, 34))}, null);
            try (SSLSocket app = (SSLSocket)tls.getSocketFactory().createSocket(raw, "127.0.0.1", port, true)) {
                app.setEnabledProtocols(new String[]{"TLSv1.2"});
                app.startHandshake();
                output = new DataOutputStream(new java.io.BufferedOutputStream(app.getOutputStream(), 16387));
                output.writeInt(0x56444731);
                output.write(ticket, 34, 32);
                output.flush();
                Arrays.fill(ticket, (byte)0);
                // 口令已通过。等待期间由本机服务和启动管道决定寿命，空闲时不轮询、不启动采集。
                app.setSoTimeout(0);
                serve(new DataInputStream(app.getInputStream()));
            }
        } finally {
            stop();
            Arrays.fill(ticket, (byte)0);
            shutdown();
        }
    }

    void stop() {
        try { raw.close(); } catch (Exception ignored) {}
    }
    synchronized void packet(int channel, byte[] data, int length) throws IOException {
        output.writeByte(channel);
        output.writeShort(length);
        if (length > 0) output.write(data, 0, length);
        output.flush();
    }
    private void serve(DataInputStream source) throws Exception {
        while (!raw.isClosed()) {
            int channel = source.readUnsignedByte(), length = source.readUnsignedShort();
            if ((channel != 0 && channel != 4) || length < 1 || length > 2048) throw new SecurityException();
            byte[] data = new byte[length];
            source.readFully(data);
            if (channel == 4) {
                if (!has(INPUT) || lanes[0] == null) throw new SecurityException();
                lanes[0].control(data);
                continue;
            }
            int op = data[0] & 255;
            byte status = 0;
            byte[] result = EMPTY;
            try {
                result = handle(op, new DataInputStream(new ByteArrayInputStream(data, 1, data.length - 1)));
            } catch (SecurityException invalid) {
                status = 1;
            } catch (Exception failure) {
                status = (byte)((op == 3 || op == 7 || op == 8) ? 5 : (op >= 4 ? 3 : 6));
            }
            byte[] reply = new byte[result.length + 2];
            reply[0] = (byte)op;
            reply[1] = status;
            System.arraycopy(result, 0, reply, 2, result.length);
            packet(0, reply, reply.length);
            if (op == 8 || status == 1 || status == 5) return;
        }
    }
    private boolean has(int permission) { return (flags & permission) == permission; }
    private static void require(boolean value) {
        if (!value) throw new SecurityException();
    }
    private byte[] handle(int op, DataInputStream input) throws Exception {
        int n = input.available();
        switch (op) {
            case 1: require(n == 0); return snapshot();
            case 2: require(n == 32); open(input); break;
            case 3: require(n == 4); closeLane(input.readInt()); break;
            case 4: require(n == 16); mouse(input); break;
            case 5: require(n == 4); startKeys(input.readInt()); break;
            case 6: require(n == 12); key(input); break;
            case 7: require(n == 0); stopKeys(); break;
            case 8: require(n == 0); shutdown(); break;
            default: throw new SecurityException();
        }
        return EMPTY;
    }
    private byte[] snapshot() throws Exception {
        // ADB 直连模式下若手机内屏已息屏（如 DeX 息屏省电），先自动点亮再读取屏幕拓扑。
        if (directMode) {
            try {
                Process wake = new ProcessBuilder("/system/bin/sh", "-c",
                        "if dumpsys display | grep -A 8 'mDisplayId=0$' | grep -q 'state OFF'; then input keyevent 224; sleep 0.35; fi").start();
                Child.discard(wake.getErrorStream());
                Child.discard(wake.getInputStream());
                wake.waitFor(2500, java.util.concurrent.TimeUnit.MILLISECONDS);
            } catch (Exception ignored) {}
        }
        boolean mouse = Build.VERSION.SDK_INT == 28 && has(DEX | INPUT) && assets.hasMouse();
        String prefix = Build.VERSION.SDK_INT + "\n" + (new java.io.File("/dev/uhid").canWrite() ? "yes" : "no") +
                "\n" + (mouse ? "yes" : "no") + "\n";
        Process p = new ProcessBuilder("/system/bin/sh", "-c", SNAPSHOT).start();
        Child.discard(p.getErrorStream());
        byte[] bytes = Child.output(p, 65000);
        return (prefix + new String(bytes, StandardCharsets.UTF_8)).getBytes(StandardCharsets.UTF_8);
    }

    private void open(DataInputStream data) throws Exception {
        int slot = data.readInt(), role = data.readInt(), display = data.readInt();
        int audio = data.readInt(), control = data.readInt();
        int size = data.readInt(), fps = data.readInt(), rate = data.readInt();
        require((slot == 0 || slot == 1) && lanes[slot] == null);
        require((role == PHONE || role == DEX || role == EXTERNAL) && has(role));
        require(role == PHONE ? display == 0 : display > 0);
        require(control == 0 || (control == 1 && has(INPUT)));
        require(audio == 0 || (audio == 1 && has(AUDIO) && Build.VERSION.SDK_INT >= 30));
        if (slot == 1) {
            require(has(PREVIEW) && lanes[0] != null && lanes[0].display != display && audio == 0 && control == 0);
            require(size == 1024 && fps == 15 && rate == 2000000);
        } else {
            require((size == 1024 && fps == 30 && rate == 3000000) ||
                    (size == 1600 && fps == 60 && rate == 8000000) ||
                    (size == 2560 && fps == 60 && rate == 16000000));
        }
        MediaLane lane = new MediaLane(this, slot == 1, role, display, audio != 0, control != 0, directMode);
        lanes[slot] = lane;
        try { lane.start(assets.server(), size, fps, rate); }
        catch (Exception failure) { closeLane(slot); throw failure; }
    }
    private void closeLane(int slot) throws Exception {
        require(slot == 0 || slot == 1);
        if (slot == 0) stopKeys();
        if (lanes[slot] != null) lanes[slot].close();
        lanes[slot] = null;
    }
    private void checkDex(int display) {
        require(Build.VERSION.SDK_INT == 28 && has(DEX | INPUT) && display > 0 &&
                lanes[0] != null && lanes[0].display == display && lanes[0].role == DEX);
    }
    private void mouse(DataInputStream data) throws Exception {
        int display = data.readInt(), type = data.readInt(), x = data.readInt(), y = data.readInt();
        checkDex(display);
        require((type == 0 || type == 1) && x >= 0 && x < 16384 && y >= 0 && y < 16384);
        String action = type == 1 ? "tap" : "move";
        Process p = Child.java(assets.mouse(), "DexMouse", false, Integer.toString(display),
                action, Integer.toString(x), Integer.toString(y));
        String reply = new String(Child.output(p, 2048), StandardCharsets.UTF_8);
        if (!reply.startsWith("OK display=" + display + " " + action + " ")) throw new IOException();
    }
    private void startKeys(int display) throws Exception {
        checkDex(display);
        require(keys == null);
        keys = Child.java(assets.keys(), "com.aasc.vd.dex.DexKeyboard", false, Integer.toString(display));
        try { keyAck(); } catch (Exception unsupported) { stopKeys(); throw unsupported; }
    }
    private void keyAck() throws Exception {
        if (Child.read(keys, keys.getInputStream(), SystemClock.elapsedRealtime() + 2500) != 1)
            throw new IOException();
    }
    private void key(DataInputStream data) throws Exception {
        checkDex(data.readInt());
        int code = data.readInt(), action = data.readInt();
        require(keys != null && code > 0 && code <= 255 && code != 3 && code != 4 && code != 187 &&
                (action == 0 || action == 1));
        keys.getOutputStream().write(new byte[]{(byte)action, (byte)code});
        keys.getOutputStream().flush();
        keyAck();
    }
    private void stopKeys() throws Exception {
        if (keys == null) return;
        try { keys.getOutputStream().write(2); keys.getOutputStream().flush(); }
        catch (IOException ignored) {}
        Child.stop(keys);
        keys = null;
    }
    private void shutdown() throws Exception {
        try { closeLane(1); }
        finally {
            try { closeLane(0); } finally { assets.close(); }
        }
    }
}
