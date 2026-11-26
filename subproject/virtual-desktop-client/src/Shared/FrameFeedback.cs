namespace VirtualDesktopClient.Shared;

// 原协议的两个振动幅度位于视频帧元数据；无效数值归零，调用端必须自行设置停止期限。
public static class FrameFeedback
{
    public static (float Left, float Right) Read(object metadata)
    {
        float Motor(string name)
        {
            var value = metadata.GetType().GetField(name)?.GetValue(metadata);
            var amplitude = value?.GetType().GetField("Amplitude")?.GetValue(value);
            return amplitude is float n && float.IsFinite(n) ? Math.Clamp(n, 0, 1) : 0;
        }
        return (Motor("LeftVibration"), Motor("RightVibration"));
    }
}
