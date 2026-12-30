using System;
using VirtualDesktopClient.Shared;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    internal sealed partial class OfficeEncoder
    {
        // 滚动通常让多个区域以同一距离移动。优先验证最近一次位移，找不到再做有界的一维搜索。
        // 探测点只用于排除候选，发送前逐行比对所有字节，绝不根据哈希或猜测直接复制。
        private int lastX, lastY, searchLeft;
        private bool scrolling;
        private bool[] inexact = Array.Empty<bool>();

        private void BeginMotion(bool reset, int count)
        {
            scrolling = false;
            if (reset || !extended)
            {
                lastX = lastY = 0;
                return;
            }
            if (inexact.Length != count) inexact = new bool[count];
            // 必须在本轮编码前快照。前面的区域可能已经完成补清，但对方尚未确认本帧。
            for (int i = 0; i < count; i++) inexact[i] = repair[i] != 0;
            searchLeft = 24;
        }

        private OfficeWire.Block? Copy(DesktopPixels frame, OfficeWire.Area area)
        {
            if ((lastX != 0 || lastY != 0) && Matches(frame, area, lastX, lastY))
                return CopyBlock(area);
            if (searchLeft-- <= 0) return null;
            if (Search(frame, area, false) || Search(frame, area, true)) return CopyBlock(area);
            return null;
        }

        private OfficeWire.Block CopyBlock(OfficeWire.Area area)
        {
            scrolling = true;
            int x = area.X + lastX, y = area.Y + lastY;
            return new OfficeWire.Block(area.Index, area.Mask, OfficeWire.Codec.Copy,
                new byte[] { (byte)x, (byte)(x >> 8), (byte)y, (byte)(y >> 8) });
        }

        private bool Search(DesktopPixels frame, OfficeWire.Area area, bool horizontal)
        {
            int stride = frame.Width * 4;
            int step = horizontal ? 4 : stride;
            int length = horizontal ? area.Width : area.Height;
            int backward = horizontal ? area.X : area.Y;
            int forward = (horizontal ? frame.Width : frame.Height) - backward - length;
            // 寻找内容跳变处作为锚点。文字行或单元格边框比一大片相同底色更容易定位。
            int cross = horizontal ? stride : 4;
            int width = horizontal ? area.Height : area.Width;
            int anchor = -1;
            for (int col = 0; col < width && anchor < 0; col += Math.Max(1, width / 12))
            {
                int pos = (area.Y * frame.Width + area.X) * 4 + col * cross;
                for (int i = 1; i < length; i++, pos += step)
                {
                    if (BitConverter.ToInt32(frame.Pixels, pos) == BitConverter.ToInt32(frame.Pixels, pos + step)) continue;
                    anchor = pos;
                    break;
                }
            }
            if (anchor < 0) return false;
            int first = BitConverter.ToInt32(frame.Pixels, anchor);
            int second = BitConverter.ToInt32(frame.Pixels, anchor + step);
            int maximum = Math.Min(1024, Math.Max(backward, forward));
            int probes = 0;
            for (int i = 1; i <= maximum && probes < 32; i++)
            {
                if (i <= forward && Candidate(i)) return true;
                if (i <= backward && Candidate(-i)) return true;
            }
            return false;

            bool Candidate(int offset)
            {
                int src = anchor + offset * step;
                byte[] pixels = previous!.Pixels;
                if (BitConverter.ToInt32(pixels, src) != first || BitConverter.ToInt32(pixels, src + step) != second)
                    return false;
                probes++;
                int dx = horizontal ? offset : 0, dy = horizontal ? 0 : offset;
                if (!Matches(frame, area, dx, dy)) return false;
                lastX = dx;
                lastY = dy;
                return true;
            }
        }

        private bool Matches(DesktopPixels frame, OfficeWire.Area area, int dx, int dy)
        {
            int x = area.X + dx, y = area.Y + dy;
            if (x < 0 || y < 0 || x + area.Width > frame.Width || y + area.Height > frame.Height) return false;
            // 少一个相邻像素也会改变边缘的平均色差。只有采样网格和最后一格宽高一致才能复制。
            if (planes != null && !OfficeYuv.CanCopy(planes.Codec, area, x, y, frame.Width, frame.Height)) return false;
            int cols = OfficeWire.Columns(frame.Width);
            int lastCol = (x + area.Width - 1) / OfficeWire.Region;
            int lastRow = (y + area.Height - 1) / OfficeWire.Region;
            for (int row = y / OfficeWire.Region; row <= lastRow; row++)
                for (int col = x / OfficeWire.Region; col <= lastCol; col++)
                    if (inexact[row * cols + col]) return false;
            int before = (y * frame.Width + x) * 4, now = (area.Y * frame.Width + area.X) * 4;
            int stride = frame.Width * 4, bytes = area.Width * 4;
            for (int row = 0; row < area.Height; row++, before += stride, now += stride)
                if (!SameRow(previous!.Pixels, frame.Pixels, before, now, bytes)) return false;
            return true;
        }
    }
}
