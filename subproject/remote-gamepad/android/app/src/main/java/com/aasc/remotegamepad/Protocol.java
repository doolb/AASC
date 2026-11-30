package com.aasc.remotegamepad;

import java.io.DataInputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;

final class Protocol {
    static byte[] pad(int buttons, int lt, int rt, int lx, int ly, int rx, int ry) {
        return ByteBuffer.allocate(12).order(ByteOrder.LITTLE_ENDIAN).putShort((short) buttons)
            .put((byte) lt).put((byte) rt).putShort((short) lx).putShort((short) ly)
            .putShort((short) rx).putShort((short) ry).array();
    }
    static byte[] key(int operation, int key, int x, int y) {
        return ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN).put((byte) operation)
            .put((byte) key).put((byte) 0).put((byte) 0).putShort((short) x).putShort((short) y).array();
    }
    static int readInt(DataInputStream in) throws IOException {
        return Integer.reverseBytes(in.readInt());
    }
    static byte[] readBytes(DataInputStream in, int count) throws IOException {
        if (count < 0 || count > 1048576) throw new IOException("数据长度无效");
        byte[] data = new byte[count];
        in.readFully(data);
        return data;
    }
    // WASAPI 常用的可扩展格式以子格式 GUID 区分 PCM 和浮点。
    static AudioFormat parseFormat(byte[] bytes) throws IOException {
        if (bytes.length < 18 || bytes.length > 128) throw new IOException("音频格式长度无效");
        ByteBuffer b = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);
        int tag = b.getShort() & 65535, channels = b.getShort() & 65535;
        int rate = b.getInt(), average = b.getInt(), align = b.getShort() & 65535;
        int bits = b.getShort() & 65535, extra = b.getShort() & 65535;
        if (18 + extra > bytes.length) throw new IOException("音频格式扩展不完整");
        if (tag == 0xfffe) {
            if (extra < 22 || bytes.length < 40) throw new IOException("扩展音频格式不完整");
            byte[] tail = {0,0,16,0,(byte)128,0,0,(byte)170,0,56,(byte)155,113};
            for (int i = 0; i < tail.length; i++) if (bytes[28 + i] != tail[i]) throw new IOException("不支持的音频子格式");
            tag = ByteBuffer.wrap(bytes, 24, 4).order(ByteOrder.LITTLE_ENDIAN).getInt();
        }
        if ((tag != 1 && tag != 3) || (channels != 1 && channels != 2) || rate < 8000 || rate > 192000 ||
            (bits != 16 && bits != 24 && bits != 32) || (tag == 3 && bits != 32) ||
            align != channels * bits / 8 || average != rate * align) throw new IOException("不支持的音频格式：" + channels + " 声道 " + bits + " 位");
        return new AudioFormat(tag, channels, rate, bits, align);
    }
    static final class AudioFormat {
        final int tag, channels, rate, bits, align;
        AudioFormat(int tag, int channels, int rate, int bits, int align) { this.tag=tag; this.channels=channels; this.rate=rate; this.bits=bits; this.align=align; }
        byte[] toPcm16(byte[] in) throws IOException {
            if (in.length == 0 || in.length % align != 0) throw new IOException("音频帧未对齐");
            ByteBuffer src = ByteBuffer.wrap(in).order(ByteOrder.LITTLE_ENDIAN);
            ByteBuffer dst = ByteBuffer.allocate(in.length / (bits / 8) * 2).order(ByteOrder.LITTLE_ENDIAN);
            while (src.hasRemaining()) {
                int sample;
                if (tag == 3) { float f = src.getFloat(); sample = !Float.isNaN(f) && !Float.isInfinite(f) ? (int)(Math.max(-1f, Math.min(1f, f)) * 32767f) : 0; }
                else if (bits == 16) sample = src.getShort();
                else if (bits == 24) { src.get(); int lo = src.get() & 255; sample = (short)(lo | (src.get() << 8)); }
                else sample = src.getInt() >> 16;
                dst.putShort((short) sample);
            }
            return dst.array();
        }
    }
}
