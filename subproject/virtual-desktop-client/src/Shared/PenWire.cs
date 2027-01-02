using System;

namespace VirtualDesktopClient.Shared
{
    /// <summary>
    /// 远程数位板（Wintab）高频二进制帧编解码。
    /// 插件 WebSocket 前缀字节固定为 6（与 1 音频/2 视频/3 截图/4 剪贴板图/5 办公帧不冲突），载荷定长 24 字节小端。
    /// 同时兼容 net471 与 net10.0。
    /// </summary>
    internal static class PenWire
    {
        internal const byte Kind = 6;
        internal const byte Version = 1;
        internal const int PayloadLength = 24;
        internal const int MaxPressure = 8191;
        internal const int MaxTiltDeciDeg = 900;
        internal const int MaxTwistDeciDeg = 3599;
        internal const int MaxDistance = 255;

        internal const ushort FlagInRange = 1 << 0;
        internal const ushort FlagTipDown = 1 << 1;
        internal const ushort FlagBarrel1 = 1 << 2;
        internal const ushort FlagBarrel2 = 1 << 3;
        internal const ushort FlagEraser = 1 << 4;
        internal const ushort FlagCancel = 1 << 5;
        internal const ushort ValidFlagsMask = 0x003F;

        /// <summary>无平台依赖的笔数据包值结构，供客户端与插件层共享。</summary>
        internal struct Packet
        {
            public uint Sequence;
            public ushort X;
            public ushort Y;
            public ushort Pressure;
            public short TiltX;
            public short TiltY;
            public ushort Twist;
            public ushort Distance;
            public ushort Flags;
        }

        internal static byte[] Encode(in Packet packet)
        {
            byte[] payload = new byte[PayloadLength];
            EncodeInto(in packet, payload, 0);
            return payload;
        }

        internal static void EncodeInto(in Packet packet, byte[] buffer, int offset)
        {
            if (buffer == null || offset < 0 || buffer.Length - offset < PayloadLength)
                throw new ArgumentException("invalid_pen_buffer");

            ushort flags = (ushort)(packet.Flags & ValidFlagsMask);
            bool tipActive = (flags & (FlagInRange | FlagTipDown)) == (FlagInRange | FlagTipDown) && (flags & FlagCancel) == 0;
            ushort pressure = tipActive ? (ushort)Math.Min((int)packet.Pressure, MaxPressure) : (ushort)0;
            short tiltX = (short)Math.Max(-MaxTiltDeciDeg, Math.Min(MaxTiltDeciDeg, (int)packet.TiltX));
            short tiltY = (short)Math.Max(-MaxTiltDeciDeg, Math.Min(MaxTiltDeciDeg, (int)packet.TiltY));
            ushort twist = (ushort)(packet.Twist % 3600);
            ushort distance = (flags & FlagCancel) != 0 || (flags & FlagInRange) == 0
                ? (ushort)0
                : tipActive ? (ushort)0 : (ushort)Math.Min((int)packet.Distance, MaxDistance);

            buffer[offset + 0] = Version;
            buffer[offset + 1] = 0;
            WriteU16(buffer, offset + 2, flags);
            WriteU32(buffer, offset + 4, packet.Sequence);
            WriteU16(buffer, offset + 8, packet.X);
            WriteU16(buffer, offset + 10, packet.Y);
            WriteU16(buffer, offset + 12, pressure);
            WriteU16(buffer, offset + 14, unchecked((ushort)tiltX));
            WriteU16(buffer, offset + 16, unchecked((ushort)tiltY));
            WriteU16(buffer, offset + 18, twist);
            WriteU16(buffer, offset + 20, distance);
            WriteU16(buffer, offset + 22, 0);
        }

        internal static bool TryDecode(byte[]? payload, int offset, int count, out Packet packet)
        {
            packet = default;
            if (payload == null || offset < 0 || count != PayloadLength || payload.Length - offset < PayloadLength)
                return false;
            if (payload[offset] != Version || payload[offset + 1] != 0)
                return false;

            ushort flags = ReadU16(payload, offset + 2);
            uint seq = ReadU32(payload, offset + 4);
            ushort x = ReadU16(payload, offset + 8);
            ushort y = ReadU16(payload, offset + 10);
            ushort pressure = ReadU16(payload, offset + 12);
            short tiltX = unchecked((short)ReadU16(payload, offset + 14));
            short tiltY = unchecked((short)ReadU16(payload, offset + 16));
            ushort twist = ReadU16(payload, offset + 18);
            ushort distance = ReadU16(payload, offset + 20);
            ushort reserved1 = ReadU16(payload, offset + 22);

            if (reserved1 != 0 || (flags & ~ValidFlagsMask) != 0) return false;
            if (pressure > MaxPressure || tiltX < -MaxTiltDeciDeg || tiltX > MaxTiltDeciDeg ||
                tiltY < -MaxTiltDeciDeg || tiltY > MaxTiltDeciDeg ||
                twist > MaxTwistDeciDeg || distance > MaxDistance)
                return false;

            bool tipActive = (flags & (FlagInRange | FlagTipDown)) == (FlagInRange | FlagTipDown) && (flags & FlagCancel) == 0;
            packet = new Packet
            {
                Sequence = seq,
                X = x,
                Y = y,
                Pressure = tipActive ? pressure : (ushort)0,
                TiltX = tiltX,
                TiltY = tiltY,
                Twist = twist,
                Distance = tipActive ? (ushort)0 : distance,
                Flags = flags
            };
            return true;
        }

        /// <summary>
        /// 将 Wintab 球坐标 (orAzimuth, orAltitude, orTwist，单位 0.1 度) 转换为笛卡尔倾角 (tiltX, tiltY，单位 0.1 度，范围 -900..900)。
        /// Wintab 约定：orAzimuth=0 指向 12 点钟方向（-Y）顺时针递增；orAltitude=900 为垂直笔面，0 为平放，负值为笔尾倒置。
        /// </summary>
        internal static void OrientationToTilt(int azimuthDeciDeg, int altitudeDeciDeg, out short tiltXDeciDeg, out short tiltYDeciDeg)
        {
            double absAlt = Math.Abs(altitudeDeciDeg) / 10.0;
            if (absAlt >= 89.99)
            {
                tiltXDeciDeg = 0;
                tiltYDeciDeg = 0;
                return;
            }
            double altRad = Math.Max(0.0, Math.Min(90.0, absAlt)) * (Math.PI / 180.0);
            double azRad = ((azimuthDeciDeg % 3600 + 3600) % 3600) / 10.0 * (Math.PI / 180.0);
            // 单位笔杆向量在桌面坐标系 (X 向右, Y 向下, Z 向上)：
            // x = cos(alt) * sin(az), y = -cos(alt) * cos(az), z = sin(alt)
            double cosAlt = Math.Cos(altRad);
            double sinAlt = Math.Sin(altRad);
            double tx = Math.Atan2(cosAlt * Math.Sin(azRad), sinAlt) * (180.0 / Math.PI);
            double ty = Math.Atan2(-cosAlt * Math.Cos(azRad), sinAlt) * (180.0 / Math.PI);
            tiltXDeciDeg = (short)Math.Max(-MaxTiltDeciDeg, Math.Min(MaxTiltDeciDeg, (int)Math.Round(tx * 10.0)));
            tiltYDeciDeg = (short)Math.Max(-MaxTiltDeciDeg, Math.Min(MaxTiltDeciDeg, (int)Math.Round(ty * 10.0)));
        }

        /// <summary>
        /// 将笛卡尔倾角 (tiltX, tiltY，单位 0.1 度) 反算为 Wintab 球坐标 (orAzimuth 0..3599, orAltitude 0..900，单位 0.1 度)。
        /// </summary>
        internal static void TiltToOrientation(short tiltXDeciDeg, short tiltYDeciDeg, bool inverted, out int azimuthDeciDeg, out int altitudeDeciDeg)
        {
            double tx = Math.Max(-89.9, Math.Min(89.9, tiltXDeciDeg / 10.0)) * (Math.PI / 180.0);
            double ty = Math.Max(-89.9, Math.Min(89.9, tiltYDeciDeg / 10.0)) * (Math.PI / 180.0);
            double tanX = Math.Tan(tx);
            double tanY = Math.Tan(ty);
            double r = Math.Sqrt(tanX * tanX + tanY * tanY);
            if (r < 1e-6)
            {
                azimuthDeciDeg = 0;
                altitudeDeciDeg = inverted ? -900 : 900;
                return;
            }
            double altDeg = Math.Atan2(1.0, r) * (180.0 / Math.PI);
            double azDeg = Math.Atan2(tanX, -tanY) * (180.0 / Math.PI);
            if (azDeg < 0) azDeg += 360.0;
            azimuthDeciDeg = ((int)Math.Round(azDeg * 10.0)) % 3600;
            int absAlt = Math.Max(0, Math.Min(900, (int)Math.Round(altDeg * 10.0)));
            altitudeDeciDeg = inverted ? -absAlt : absAlt;
        }

        private static void WriteU16(byte[] b, int o, ushort v)
        {
            b[o] = (byte)(v & 0xFF);
            b[o + 1] = (byte)(v >> 8);
        }

        private static void WriteU32(byte[] b, int o, uint v)
        {
            b[o] = (byte)(v & 0xFF);
            b[o + 1] = (byte)((v >> 8) & 0xFF);
            b[o + 2] = (byte)((v >> 16) & 0xFF);
            b[o + 3] = (byte)((v >> 24) & 0xFF);
        }

        private static ushort ReadU16(byte[] b, int o) => (ushort)(b[o] | (b[o + 1] << 8));

        private static uint ReadU32(byte[] b, int o) =>
            (uint)(b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24));
    }
}
