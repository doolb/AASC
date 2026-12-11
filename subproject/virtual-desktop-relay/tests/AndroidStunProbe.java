import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.security.SecureRandom;
import java.util.Arrays;

// 独立 ADB 测试进程，不启动界面、不切换前台应用、不写入应用数据。
public final class AndroidStunProbe {
    public static void main(String[] args) throws Exception {
        if (args.length != 2) throw new IllegalArgumentException("host and port required");
        byte[] request = new byte[20];
        request[1] = 1;
        request[4] = 0x21; request[5] = 0x12; request[6] = (byte) 0xa4; request[7] = 0x42;
        byte[] transaction = new byte[12]; new SecureRandom().nextBytes(transaction);
        System.arraycopy(transaction, 0, request, 8, 12);
        try (DatagramSocket socket = new DatagramSocket()) {
            socket.setSoTimeout(5000);
            socket.connect(InetAddress.getByName(args[0]), Integer.parseInt(args[1]));
            socket.send(new DatagramPacket(request, request.length));
            byte[] reply = new byte[128]; DatagramPacket response = new DatagramPacket(reply, reply.length);
            socket.receive(response);
            if (response.getLength() != 32 || reply[0] != 1 || reply[1] != 1 || reply[20] != 0 || reply[21] != 0x20 || reply[25] != 1 || !Arrays.equals(transaction, Arrays.copyOfRange(reply, 8, 20))) throw new IllegalStateException("invalid_stun_response");
            int port = (((reply[26] & 255) << 8) | (reply[27] & 255)) ^ 0x2112;
            if (port < 1) throw new IllegalStateException("invalid_mapped_port");
            System.out.println("android_stun_binding_passed");
        }
    }
}
