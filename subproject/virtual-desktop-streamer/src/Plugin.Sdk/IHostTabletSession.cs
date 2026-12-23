namespace Aasc.Streamer.Plugin.Sdk
{
    /// <summary>可选的本次媒体会话多点能力。触点按编号、归一化 X、Y 组成完整帧。释放仍走统一的 ReleaseInput。</summary>
    public interface IHostTabletSession
    {
        bool TabletAvailable { get; }
        void SendTablet(string phase, int[] contacts);
    }
}
