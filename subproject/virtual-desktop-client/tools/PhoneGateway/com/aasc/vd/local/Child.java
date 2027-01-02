package com.aasc.vd.local;

import android.os.SystemClock;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.TimeUnit;

// 本机子进程只来自固定入口，所有参数来自已验证的整数和内置常量，输出不复制到日志。
final class Child {
    private Child() {}
    static Thread thread(String name, Runnable action) {
        Thread t = new Thread(action, name);
        t.setDaemon(true);
        t.start();
        return t;
    }
    static void discard(InputStream stream) {
        thread("vd-child-output", () -> {
            try (InputStream in = stream) {
                byte[] buffer = new byte[1024];
                while (in.read(buffer) >= 0) {}
            } catch (IOException ignored) {}
        });
    }
    static Process java(String classpath, String entry, boolean pid, String... args) throws IOException {
        List<String> cmd = new ArrayList<>();
        if (pid) cmd.addAll(Arrays.asList("/system/bin/sh", "-c", "echo $$; exec \"$@\"", "vd"));
        cmd.addAll(Arrays.asList("/system/bin/app_process", "/", entry));
        cmd.addAll(Arrays.asList(args));
        ProcessBuilder builder = new ProcessBuilder(cmd);
        builder.environment().put("CLASSPATH", classpath);
        Process process = builder.start();
        discard(process.getErrorStream());
        return process;
    }

    // Android 9 没有稳定的 Process.pid() 公共接口。子进程在 exec 前报告自己的 PID。
    static int pid(Process child) throws Exception {
        InputStream stream = child.getInputStream();
        int pid = 0;
        long end = SystemClock.elapsedRealtime() + 3000;
        for (int i = 0; i < 10; i++) {
            int b = read(child, stream, end);
            if (b == '\n' && pid > 1) return pid;
            if (b < '0' || b > '9' || pid > 10000000) throw new IOException();
            pid = pid * 10 + (b - '0');
        }
        throw new IOException();
    }
    static int read(Process child, InputStream in, long until) throws Exception {
        while (in.available() < 1) {
            if (!child.isAlive() || SystemClock.elapsedRealtime() >= until) throw new EOFException();
            Thread.sleep(8);
        }
        return in.read();
    }
    static byte[] output(Process process, int limit) throws Exception {
        ByteArrayOutputStream result = new ByteArrayOutputStream();
        try (InputStream in = process.getInputStream()) {
            byte[] buffer = new byte[4096];
            long until = SystemClock.elapsedRealtime() + 4500;
            while (true) {
                if (SystemClock.elapsedRealtime() > until) throw new IOException();
                if (in.available() == 0 && process.isAlive()) {
                    Thread.sleep(8);
                    continue;
                }
                int n = in.read(buffer);
                if (n < 0) break;
                if (result.size() + n > limit) throw new IOException();
                result.write(buffer, 0, n);
            }
            if (!process.waitFor(500, TimeUnit.MILLISECONDS) || process.exitValue() != 0) throw new IOException();
            return result.toByteArray();
        } finally { stop(process); }
    }
    static void stop(Process process) throws Exception {
        if (process == null) return;
        try { process.getOutputStream().close(); } catch (Exception ignored) {}
        if (!process.waitFor(900, TimeUnit.MILLISECONDS)) process.destroy();
        if (!process.waitFor(500, TimeUnit.MILLISECONDS)) process.destroyForcibly();
        if (!process.waitFor(500, TimeUnit.MILLISECONDS)) throw new IOException();
    }
}
