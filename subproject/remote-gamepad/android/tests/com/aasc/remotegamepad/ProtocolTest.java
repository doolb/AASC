package com.aasc.remotegamepad;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.Arrays;

public final class ProtocolTest {
    private static void check(boolean condition, String message) { if (!condition) throw new AssertionError(message); }
    public static void main(String[] args) throws Exception {
        check(Arrays.equals(Protocol.pad(0x1001,255,128,-32767,32767,2,-2), new byte[]{1,16,(byte)255,(byte)128,1,(byte)128,(byte)255,127,2,0,(byte)254,(byte)255}), "手柄报告小端编码");
        check(Arrays.equals(Protocol.key(9,0,-2,3),new byte[]{9,0,0,0,(byte)254,(byte)255,3,0}), "鼠标增量小端编码");
        byte[] format=ByteBuffer.allocate(18).order(ByteOrder.LITTLE_ENDIAN).putShort((short)3).putShort((short)2).putInt(48000).putInt(384000).putShort((short)8).putShort((short)32).putShort((short)0).array();
        Protocol.AudioFormat f=Protocol.parseFormat(format);
        byte[] samples=ByteBuffer.allocate(8).order(ByteOrder.LITTLE_ENDIAN).putFloat(-1f).putFloat(1f).array();
        check(Arrays.equals(f.toPcm16(samples),new byte[]{1,(byte)128,(byte)255,127}),"浮点音频转换");
        byte[] ext=ByteBuffer.allocate(40).order(ByteOrder.LITTLE_ENDIAN).putShort((short)0xfffe).putShort((short)2).putInt(48000).putInt(192000).putShort((short)4).putShort((short)16).putShort((short)22).putShort((short)16).putInt(3).putInt(1).put(new byte[]{0,0,16,0,(byte)128,0,0,(byte)170,0,56,(byte)155,113}).array();
        check(Protocol.parseFormat(ext).tag==1,"扩展 PCM 格式");
        ext[28]=1; boolean rejected=false; try { Protocol.parseFormat(ext); } catch (java.io.IOException expected) { rejected=true; }
        check(rejected,"未知子格式应拒绝");
        rejected=false; try { f.toPcm16(new byte[3]); } catch (java.io.IOException expected) { rejected=true; }
        check(rejected,"未对齐音频应拒绝");
        System.out.println("Android 协议测试通过");
    }
}
