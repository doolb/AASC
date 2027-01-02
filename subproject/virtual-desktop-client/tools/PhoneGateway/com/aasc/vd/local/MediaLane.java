package com.aasc.vd.local;

import android.net.Credentials;
import android.net.LocalSocket;
import android.net.LocalSocketAddress;
import android.os.SystemClock;
import java.io.DataInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;

// 每路一个原版 server。抽象套接字只在本机 shell 一侧使用，核对 UID 和本轮 PID。
final class MediaLane {
    final int role, display;
    private final Agent owner;
    private final boolean preview, audio, input, powerOn;
    private final String id = String.format(Locale.ROOT, "%08x", 1 + new SecureRandom().nextInt(Integer.MAX_VALUE - 1));
    private final List<LocalSocket> sockets = new ArrayList<>();
    private final List<Thread> threads = new ArrayList<>();
    private Process child;
    private int pid;
    private OutputStream control;
    private volatile boolean closed;

    MediaLane(Agent owner, boolean preview, int role, int display, boolean audio, boolean input, boolean powerOn) {
        this.owner = owner;
        this.preview = preview;
        this.role = role;
        this.display = display;
        this.audio = audio;
        this.input = input;
        this.powerOn = powerOn;
    }

    void start(String server, int size, int fps, int bitrate) throws Exception {
        List<String> options = new ArrayList<>(Arrays.asList("4.1", "scid=" + id, "tunnel_forward=true"));
        if (!audio) options.add("audio=false");
        if (input) {
            options.add("clipboard_autosync=false");
            options.add(powerOn ? "power_on=true" : "power_on=false");
        } else options.add("control=false");
        options.add("display_id=" + display);
        options.add("max_size=" + size);
        options.add("max_fps=" + fps);
        options.add("video_bit_rate=" + bitrate);
        options.add("cleanup=false");
        child = Child.java(server, "com.genymobile.scrcpy.Server", true, options.toArray(new String[0]));
        pid = Child.pid(child);
        Child.discard(child.getInputStream());
        long end = SystemClock.elapsedRealtime() + 9000;
        LocalSocket video = connect(end);
        if (video.getInputStream().read() != 0) throw new IOException();
        LocalSocket sound = audio ? connect(end) : null;
        LocalSocket commands = input ? connect(end) : null;
        // 唯一去掉的是连接探测字节和设备名称。后面全部保持原版的会话头、配置、时间戳和编码数据。
        new DataInputStream(video.getInputStream()).readFully(new byte[64]);
        pump(video, preview ? 5 : 2);
        if (sound != null) pump(sound, 3);
        if (commands != null) {
            control = commands.getOutputStream();
            pump(commands, 4);
        }
    }

    private LocalSocket connect(long end) throws Exception {
        while (child.isAlive() && SystemClock.elapsedRealtime() < end) {
            LocalSocket peer = new LocalSocket();
            try {
                peer.connect(new LocalSocketAddress("scrcpy_" + id, LocalSocketAddress.Namespace.ABSTRACT));
            } catch (IOException retry) {
                try { peer.close(); } catch (Exception ignored) {}
                Thread.sleep(55);
                continue;
            }
            sockets.add(peer);
            Credentials credentials = peer.getPeerCredentials();
            if (credentials == null || credentials.getUid() != 2000 || credentials.getPid() != pid)
                throw new SecurityException();
            peer.setSoTimeout(3500);
            return peer;
        }
        throw new IOException();
    }

    private void pump(LocalSocket peer, int channel) throws IOException {
        peer.setSoTimeout(0);
        InputStream source = peer.getInputStream();
        threads.add(Child.thread("vd-media-" + channel, () -> {
            byte[] data = new byte[16384];
            try {
                int length;
                while (!closed && (length = source.read(data)) >= 0)
                    if (length > 0) owner.packet(channel, data, length);
            } catch (IOException ended) {
                // 只报告本路结束，不在助手中关闭另一块屏幕。
            } finally {
                if (!closed) {
                    try { owner.packet(128 | channel, data, 0); }
                    catch (IOException ended) { owner.stop(); }
                }
            }
        }));
    }

    void control(byte[] bytes) throws IOException {
        if (closed || control == null || bytes.length < 1) throw new SecurityException();
        // 拒绝剪贴板、设备电源、导航面板和任意控制类型。C# 已按当前焦点和分辨率生成了合法的原版报文。
        int n = bytes.length;
        switch (bytes[0]) {
            case 0: if (n != 14) throw new SecurityException(); break;
            case 2: if (n != 32) throw new SecurityException(); break;
            case 3: if (n != 21) throw new SecurityException(); break;
            case 12: if (n < 11 || n > 512) throw new SecurityException(); break;
            case 13: if (n != 10 && n != 13) throw new SecurityException(); break;
            case 14: if (n != 3) throw new SecurityException(); break;
            default: throw new SecurityException();
        }
        control.write(bytes);
    }

    void close() throws Exception {
        closed = true;
        for (LocalSocket socket : sockets) {
            try { socket.shutdownInput(); } catch (IOException ignored) {}
            try { socket.shutdownOutput(); } catch (IOException ignored) {}
            try { socket.close(); } catch (IOException ignored) {}
        }
        Child.stop(child);
        for (Thread thread : threads) {
            thread.join(750);
            if (thread.isAlive()) throw new IOException();
        }
    }
}
