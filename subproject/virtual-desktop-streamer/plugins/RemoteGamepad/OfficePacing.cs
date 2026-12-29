using System;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>
    /// 按一次已确认的增量计算下一次采集时间，先扣除实际编码、发送与等待确认的耗时。
    /// 大变化时只等下一次最新桌面。短暂静止或微小更新可立即恢复快速采样。
    /// </summary>
    internal sealed class OfficePacing
    {
        private readonly OfficeProfile profile;
        internal int Pressure { get; private set; }

        internal OfficePacing(OfficeProfile profile) { this.profile = profile; }

        internal int Delay(long bytes, int elapsed, bool reset)
        {
            int interval = profile.Interval;
            if (reset) Pressure = 0;
            else
            {
                int target = (int)Math.Min(profile.MaxInterval, (bytes * 1000 + profile.BytesPerSecond - 1) / profile.BytesPerSecond);
                interval = Math.Max(interval, target);
                if (bytes == 0) Pressure = 0;
                else if (target > profile.Interval * 2) Pressure = Math.Min(5, Pressure + 2);
                else Pressure = Math.Max(0, Pressure - 1);
            }
            return Math.Max(0, interval - elapsed);
        }
    }
}
