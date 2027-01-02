using System.Text.Json;

namespace VirtualDesktopClient.Shared;

/// <summary>三端界面的语义与本地设备元信息；不在此模型中保存认证令牌。</summary>
internal sealed record DeviceEntry(string Address="192.168.1.101",int Port=38960,string Mac="",string Account="");

internal static class ClientUi
{
    public const string Brand="#3A7BFC", Background="#F0F4F7", Ink="#18243B";
    public static readonly string[] Tools={"画面与声音","键盘与鼠标","手柄","设备"};
    public static readonly (string Label,int VirtualKey,ushort Scan)[] Keys={
        ("Esc",27,1),("Tab",9,15),("Ctrl",162,29),("Shift",160,42),("Alt",164,56),
        ("W",87,17),("A",65,30),("S",83,31),("D",68,32),("空格",32,57),("回车",13,28),
        ("↑",38,57416),("↓",40,57424),("←",37,57419),("→",39,57421)
    };
    public static readonly (string Label,int Bit)[] PadButtons={
        ("↑",1),("↓",2),("←",4),("→",8),("A",4096),("B",8192),("X",16384),("Y",32768),
        ("LB",256),("RB",512),("Back",32),("Start",16),("L3",64),("R3",128)
    };
    internal static string Controllers(JsonElement message)=>message.ValueKind==JsonValueKind.Object&&
        message.TryGetProperty("controllerCount",out var count)&&count.TryGetInt32(out int n)&&n>=0?
        $"当前插件控制者 {n} 人":"宿主未提供控制者人数";
    public static bool Capability(JsonElement message,string name)=>message.TryGetProperty(name,out var value)&&value.ValueKind==JsonValueKind.True;
    // 历史插件可能不返回分项权限。明确下发的列表为上限，旧端保留原已声明能力。
    internal static bool Permitted(JsonElement message,string scope)
    {
        if(message.ValueKind!=JsonValueKind.Object)return false;
        if(!message.TryGetProperty("access",out var list))return true;
        return list.ValueKind==JsonValueKind.Array&&list.EnumerateArray().Any(item=>item.ValueKind==JsonValueKind.String&&item.GetString()==scope);
    }
    internal static bool CanInput(JsonElement message)=>Permitted(message,"input")&&
        (!message.TryGetProperty("input",out var enabled)||enabled.ValueKind==JsonValueKind.True);
    internal static bool IsInput(object message)
    {
        var json=JsonSerializer.SerializeToElement(message);
        return json.TryGetProperty("type",out var type)&&type.GetString() is "input.send" or "input.touch" or "input.androidNav";
    }
    public static string Telemetry(JsonElement message)
    {
        using var document=JsonDocument.Parse(message.GetProperty("data").GetString()??"{}");
        var value=document.RootElement;
        string Number(string name,string suffix,double scale=1)=>value.TryGetProperty(name,out var number)&&number.ValueKind==JsonValueKind.Number&&number.TryGetDouble(out double n)?$"{n/scale:F1}{suffix}":"不可用";
        string Text(string name)=>value.TryGetProperty(name,out var item)&&item.ValueKind==JsonValueKind.String?item.GetString()??"不可用":"不可用";
        string video=value.TryGetProperty("videoFps",out _) ? $"\n视频  {Number("videoFps"," FPS")} · {Number("videoKbps"," kbps")}" : "";
        return $"CPU  {Number("cpuPercent"," %")} · {Number("cpuPowerWatts"," W")}\n内存  {Number("memoryUsedBytes"," MB",1048576)} / {Number("memoryTotalBytes"," MB",1048576)}\nGPU  {Text("gpuName")} · {Number("gpuPercent"," %")}\n前台  {Text("foregroundApp")} · {Number("foregroundFps"," FPS")}{video}";
    }
}
