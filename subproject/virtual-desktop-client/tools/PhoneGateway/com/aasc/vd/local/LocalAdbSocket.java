package com.aasc.vd.local;

import java.io.FilterInputStream;
import java.io.InputStream;
import java.io.IOException;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;

// adblib 1.3 按照收到的包头字段分配数组。先在本机端口外层按协商的 4 KiB 上限检查，再交给库。
final class LocalAdbSocket extends Socket {
    @Override public InputStream getInputStream() throws IOException {
        return new FilterInputStream(super.getInputStream()) {
            private final byte[] header = new byte[24];
            private int used, left;
            @Override public int read(byte[] bytes, int offset, int count) throws IOException {
                if (count == 0) return 0;
                if (left > 0) {
                    int n = super.read(bytes, offset, Math.min(left, count));
                    if (n > 0) left -= n;
                    return n;
                }
                int n = super.read(bytes, offset, Math.min(header.length - used, count));
                if (n <= 0) return n;
                System.arraycopy(bytes, offset, header, used, n);
                used += n;
                if (used == header.length) {
                    int length = ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN).getInt(12);
                    if (length < 0 || length > 4096) throw new IOException();
                    left = length;
                    used = 0;
                }
                return n;
            }
        };
    }
}
