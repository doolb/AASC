namespace VirtualDesktopClient.Shared;

// 画面顺时针旋转角规范化与点击坐标逆变换（WPF 与 Android 共用，确保任意旋转角下点击精准落点）。
internal static class VideoRotation
{
    internal static int Normalize(int degrees) => ((((degrees % 360) + 360) % 360)) switch
    {
        90 => 90,
        180 => 180,
        270 => 270,
        _ => 0
    };

    internal static void InverseMap(float x, float y, int degrees, out float rx, out float ry)
    {
        x = Math.Clamp(x, 0f, 1f);
        y = Math.Clamp(y, 0f, 1f);
        switch (Normalize(degrees))
        {
            case 90:  rx = y;      ry = 1f - x; break;
            case 180: rx = 1f - x; ry = 1f - y; break;
            case 270: rx = 1f - y; ry = x;      break;
            default:  rx = x;      ry = y;      break;
        }
    }
}
