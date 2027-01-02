package com.aasc.vd.local;

// 仅编入直连的临时组件。ADB 已由 Android 授权，所有输入参数经 Agent 白名单校验。
public final class Screen {
    private Screen() {}
    public static void main(String[] args) {
        try {
            if (args.length != 0) throw new SecurityException();
            Agent.direct(System.getenv("CLASSPATH"));
        } catch (Throwable ignored) {
            System.exit(1);
        }
    }
}
