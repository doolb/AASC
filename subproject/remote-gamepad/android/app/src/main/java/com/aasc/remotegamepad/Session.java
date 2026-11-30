package com.aasc.remotegamepad;

import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import java.io.*;
import java.net.*;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;

final class Session {
    interface Listener { void status(String channel, String value); }
    private final String host;
    private final int port;
    private final Listener listener;
    private volatile boolean running = true;
    private volatile Socket padSocket, keySocket, audioSocket;
    private final BlockingQueue<byte[]> keys = new ArrayBlockingQueue<>(256);
    private int buttons, lt, rt, lx, ly, rx, ry;
    Session(String host, int port, Listener listener) { this.host=host; this.port=port; this.listener=listener; }
    void start() { new Thread(this::padLoop, "pad").start(); new Thread(this::keyLoop, "keyboard").start(); new Thread(this::audioLoop, "audio").start(); }
    synchronized void setPad(int buttons, int lt, int rt, int lx, int ly, int rx, int ry) {
        this.buttons=buttons; this.lt=lt; this.rt=rt; this.lx=lx; this.ly=ly; this.rx=rx; this.ry=ry;
    }
    synchronized byte[] padState() { return Protocol.pad(buttons, lt, rt, lx, ly, rx, ry); }
    void key(byte[] packet) {
        if (!running) return;
        // 队列溢出时关闭通道，服务端会释放全部按键，避免产生粘键。
        if (!keys.offer(packet)) close(keySocket);
    }
    void stop() { running=false; setPad(0,0,0,0,0,0,0); keys.clear(); close(padSocket); close(keySocket); close(audioSocket); }
    private void close(Socket s) { if (s != null) try { s.close(); } catch (IOException ignored) {} }
    private Socket connect(int target) throws IOException {
        Socket s = new Socket(); s.connect(new InetSocketAddress(host, target), 4000); s.setTcpNoDelay(true); return s;
    }
    private void retry(String name, Exception e) {
        if (!running) return;
        listener.status(name, "断开：" + e.getMessage() + "，2 秒后重试");
        try { Thread.sleep(2000); } catch (InterruptedException ex) { Thread.currentThread().interrupt(); }
    }
    private void padLoop() {
        while (running) try (Socket s=connect(port)) {
            padSocket=s; if (!running) break;
            s.setSoTimeout(1500); OutputStream out=s.getOutputStream(); out.write(new byte[]{'V','G','P','2'});
            listener.status("手柄", "已连接");
            Thread reader=new Thread(() -> { try { InputStream in=s.getInputStream(); byte[] b=new byte[2]; while (running) { int p=0; while (p<2) { int n=in.read(b,p,2-p); if (n<0) throw new EOFException(); p+=n; } } } catch (IOException e) { close(s); } }, "feedback");
            reader.start();
            while (running && !s.isClosed()) { out.write(padState()); Thread.sleep(16); }
            if (running) throw new IOException("手柄连接已关闭");
        } catch (Exception e) { setPad(0,0,0,0,0,0,0); retry("手柄",e); }
        listener.status("手柄", "已停止");
    }
    private void keyLoop() {
        while (running) try (Socket s=connect(port)) {
            keySocket=s; if (!running) break; s.setSoTimeout(4000);
            OutputStream out=s.getOutputStream(); out.write(new byte[]{'V','G','K','3'});
            if (s.getInputStream().read()!=1) throw new IOException("键鼠握手失败");
            s.setSoTimeout(0); keys.clear(); listener.status("键鼠", "已连接");
            Thread reader=new Thread(() -> { try { while (s.getInputStream().read()!=-1) {} } catch (IOException ignored) {} finally { close(s); } }, "key-reader"); reader.start();
            long heartbeat=0;
            while (running && !s.isClosed()) {
                byte[] packet=keys.poll(100, java.util.concurrent.TimeUnit.MILLISECONDS);
                if (packet != null) out.write(packet);
                long now=android.os.SystemClock.elapsedRealtime();
                if (now>=heartbeat) { out.write(Protocol.key(0,0,0,0)); heartbeat=now+250; }
            }
            if (running) throw new IOException("键鼠连接已关闭");
        } catch (Exception e) { keys.clear(); retry("键鼠",e); }
        listener.status("键鼠", "已停止");
    }
    private void audioLoop() {
        while (running) {
            AudioTrack track=null;
            try (Socket s=connect(port+1)) {
                audioSocket=s; if (!running) break; s.setSoTimeout(5000);
                s.getOutputStream().write(new byte[]{'V','G','A','1'});
                DataInputStream in=new DataInputStream(s.getInputStream());
                int size=Protocol.readInt(in);
                if (size<18 || size>128) throw new IOException("音频格式长度无效");
                Protocol.AudioFormat f=Protocol.parseFormat(Protocol.readBytes(in,size));
                int channel=f.channels==1 ? AudioFormat.CHANNEL_OUT_MONO : AudioFormat.CHANNEL_OUT_STEREO;
                int min=AudioTrack.getMinBufferSize(f.rate,channel,AudioFormat.ENCODING_PCM_16BIT);
                if (min<=0) throw new IOException("设备不支持此音频格式");
                int buffer=Math.max(min, f.rate*f.channels*2/5);
                track=new AudioTrack(AudioManager.STREAM_MUSIC,f.rate,channel,AudioFormat.ENCODING_PCM_16BIT,buffer,AudioTrack.MODE_STREAM);
                if (track.getState()!=AudioTrack.STATE_INITIALIZED) throw new IOException("音频设备初始化失败");
                track.play(); s.setSoTimeout(0); listener.status("音频", "播放中："+f.rate+" Hz / "+f.channels+" 声道");
                while (running) {
                    int length=Protocol.readInt(in); if (length<=0 || length>1048576 || length%f.align!=0) throw new IOException("音频帧无效");
                    byte[] data=f.toPcm16(Protocol.readBytes(in,length));
                    int offset=0; while (running && offset<data.length) { int n=track.write(data,offset,data.length-offset); if (n<=0) throw new IOException("音频播放失败："+n); offset+=n; }
                }
            } catch (Exception e) { retry("音频",e); }
            finally { if (track!=null) { try { track.stop(); } catch (IllegalStateException ignored) {} track.release(); } }
        }
        listener.status("音频", "已停止");
    }
}
