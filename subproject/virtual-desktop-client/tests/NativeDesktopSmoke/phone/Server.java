package com.genymobile.scrcpy;

import android.net.LocalSocket;
import android.net.LocalSocketAddress;
import java.io.DataOutputStream;
import java.util.Arrays;
import java.util.List;

// 仅打入临时测试 dex。这个桩没有图像采集、输入和文件读取代码。
public final class Server {
    public static void main(String[] args) throws Exception {
        List<String> options=Arrays.asList(args);
        for (String option : new String[]{"4.1","tunnel_forward=false","send_device_meta=false",
                "display_id=0","audio=false","control=false","max_size=1024","max_fps=30","video_bit_rate=3000000"})
            if (!options.contains(option)) throw new IllegalArgumentException("unexpected test profile");
        String name=args[1];
        if (!name.matches("scid=[0-7][0-9a-f]{7}")) throw new IllegalArgumentException("unexpected test id");
        try (LocalSocket socket=new LocalSocket()) {
            socket.connect(new LocalSocketAddress("scrcpy_"+name.substring(5)));
            DataOutputStream out=new DataOutputStream(socket.getOutputStream());
            out.writeInt(0x68323634);
            out.writeInt(0x80000000);
            out.writeInt(320);
            out.writeInt(240);
            out.writeLong(1L<<62);
            out.writeInt(4);
            out.writeInt(0x01020304);
            out.flush();
        }
    }
}
