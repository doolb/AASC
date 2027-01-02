package com.aasc.vd.lan;

import android.net.LocalServerSocket;
import android.net.LocalSocket;
import android.os.Process;
import android.os.Looper;

import java.io.DataInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.util.concurrent.atomic.AtomicBoolean;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Arrays;
import java.util.Locale;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * 仅供机主本次启动。地址固定为本机回环，端口、证书摘要和一次性口令由授权的
 * Android Provider 经启动器标准输入交付。对端只能选预设档号，不能指定命令或网络目的地。
 */
public final class MobileSource {
    private static final int HELLO = 0x56444d33;
    private static final int[][] QUALITY = {
        {1024,30,3000000}, {1600,60,8000000}, {2560,60,16000000}
    };

    private static final class MobileIdentity implements X509TrustManager {
        private final byte[] expected;
        MobileIdentity(byte[] pin) { expected=pin; }
        public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
        public void checkClientTrusted(X509Certificate[] chain,String method) throws CertificateException {
            throw new CertificateException("Not a TLS server");
        }
        public void checkServerTrusted(X509Certificate[] chain,String method) throws CertificateException {
            if (chain==null || chain.length==0) throw new CertificateException("Missing local certificate");
            try {
                chain[0].checkValidity();
                byte[] actual=MessageDigest.getInstance("SHA-256").digest(chain[0].getEncoded());
                if (!MessageDigest.isEqual(expected,actual)) throw new CertificateException("Wrong local identity");
            } catch (GeneralSecurityException error) {
                throw new CertificateException(error);
            }
        }
    }
    public static void main(String[] args) {
        try {
            if (Process.myUid()!=2000 || args.length!=0) throw new SecurityException("Requires adb shell");
            run();
        } catch (Exception error) {
            // 不输出口令、证书、地址或手机内容。
            System.err.println("VD local sharing stopped ("+error.getClass().getSimpleName()+")");
            System.exit(1);
        }
    }

    // 避免在 MediaCodec 仍有回调时执行 System.exit。只有 scrcpy 本身会在释放编码器后退出进程。
    private static final class StopSignal {
        private final Socket transport;
        private final AtomicBoolean requested=new AtomicBoolean();
        private volatile boolean serving;

        StopSignal(Socket transport) { this.transport=transport; }

        void stop() {
            if (!requested.compareAndSet(false,true)) return;
            Thread release=new Thread(() -> {
                // 断开也可能早于原版 server 完成主循环初始化。它在进入循环之前准备可退出的 Looper。
                boolean asked=false;
                long limit=android.os.SystemClock.elapsedRealtime()+8000;
                while (android.os.SystemClock.elapsedRealtime()<limit) {
                    if (serving && !asked) {
                        Looper loop=Looper.getMainLooper();
                        if (loop!=null) {
                            try {
                                loop.quitSafely();
                                asked=true;
                            } catch (IllegalStateException notReady) { /* 等待原版准备自己的主循环。 */ }
                        }
                    }
                    android.os.SystemClock.sleep(60);
                }
                // 仅当厂商编码器或驱动卡住时兜底。永远只针对本次进程。
                System.err.println("VD local source stop timed out");
                Process.killProcess(Process.myPid());
            },"vd-release");
            release.setDaemon(true);
            release.start();
            // 直接关本进程持有的底层 TCP，可同时唤醒疑似阻塞的 TLS 读写。
            try { transport.close(); } catch (IOException ignored) { /* 已关闭。 */ }
        }
    }

    private static void run() throws Exception {
        Thread waiting = new Thread(() -> {
            try { Thread.sleep(200000); System.exit(2); }
            catch (InterruptedException done) { /* 验证通过，以下由连接生命周期决定。 */ }
        },"vd-wait");
        waiting.setDaemon(true);
        waiting.start();
        DataInputStream init=new DataInputStream(System.in);
        int port=init.readUnsignedShort();
        if (port<1024) throw new IOException("Invalid local port");
        byte[] pin=new byte[32], key=new byte[32];
        init.readFully(pin);
        init.readFully(key);
        try (Socket transport=new Socket()) {
            StopSignal stop=new StopSignal(transport);
            // 标准输入只跟踪启动器存活。电脑退出、主动关闭管道或数据线断开时一律停止。
            Thread launcher=new Thread(() -> {
                try { init.read(); } catch (IOException gone) { /* 启动器已退出。 */ }
                stop.stop();
            },"vd-launcher");
            launcher.setDaemon(true);
            launcher.start();
            try {
                transport.connect(new InetSocketAddress("127.0.0.1",port),5000);
                SSLContext context=SSLContext.getInstance("TLS");
                context.init(null,new TrustManager[]{new MobileIdentity(pin)},null);
                try (SSLSocket app=(SSLSocket)context.getSocketFactory().createSocket(transport,"127.0.0.1",port,true)) {
                    share(app,key,stop,waiting);
                }
            } catch (IOException error) {
                if (!stop.requested.get()) throw error;
            }
        } finally {
            Arrays.fill(key,(byte)0);
            waiting.interrupt();
        }
    }

    private static void share(SSLSocket app,byte[] key,StopSignal stop,Thread waiting) throws Exception {
        app.setEnabledProtocols(new String[]{"TLSv1.2"});
        app.setSoTimeout(25000);
        app.startHandshake();
        app.getOutputStream().write(key);
        Arrays.fill(key,(byte)0);
        app.setSoTimeout(0);
        waiting.interrupt();
        System.err.println("VD local app verified");
        DataInputStream start=new DataInputStream(app.getInputStream());
        int hello;
        try { hello=start.readInt(); }
        catch (java.io.EOFException closed) { return; }
        if (hello!=HELLO) throw new IOException("VD version mismatch");
        int quality=start.readUnsignedByte();
        if (quality>=QUALITY.length) throw new IOException("Invalid profile");
        Thread watcher=new Thread(() -> {
            try { start.read(); } catch (IOException closed) { /* 连接已关闭。 */ }
            stop.stop();
        },"vd-owner");
        watcher.setDaemon(true);
        watcher.start();
        app.getOutputStream().write(1);
        app.getOutputStream().flush();
        if (!stop.requested.get()) stream(app,quality,stop);
    }

    private static void stream(SSLSocket app,int quality,StopSignal stop) throws Exception {
        int[] q=QUALITY[quality];
        String id=String.format(Locale.ROOT,"%08x",new SecureRandom().nextInt(Integer.MAX_VALUE-1)+1);
        String[] options={"4.1","scid="+id,"tunnel_forward=false","send_device_meta=false",
            "send_dummy_byte=false","display_id=0","audio=false","control=false","cleanup=false",
            "max_size="+q[0],"max_fps="+q[1],"video_bit_rate="+q[2]};
        // 预先独占随机名称，避免原版 server 连接错误的本机端点。两个端点都在同一进程中。
        try (LocalServerSocket local=new LocalServerSocket("scrcpy_"+id)) {
            Thread video=new Thread(() -> {
                try (LocalSocket peer=local.accept()) {
                    if (peer.getPeerCredentials().getUid()!=Process.myUid() ||
                        peer.getPeerCredentials().getPid()!=Process.myPid()) throw new IOException("Wrong source");
                    InputStream input=peer.getInputStream();
                    OutputStream out=app.getOutputStream();
                    byte[] buffer=new byte[32768];
                    for (int n;!stop.requested.get() && (n=input.read(buffer))!=-1;)
                        if (n>0 && !stop.requested.get()) out.write(buffer,0,n);
                    if (!stop.requested.get()) out.flush();
                } catch (IOException error) {
                    stop.stop();
                }
            },"vd-forward");
            video.setDaemon(true);
            video.start();
            java.lang.reflect.Method entry=Class.forName("com.genymobile.scrcpy.Server").getMethod("main",String[].class);
            stop.serving=true;
            if (stop.requested.get()) return;
            entry.invoke(null,(Object)options);
            video.join(4000);
            if (video.isAlive()) throw new IOException("Video did not close");
        }
    }
}
