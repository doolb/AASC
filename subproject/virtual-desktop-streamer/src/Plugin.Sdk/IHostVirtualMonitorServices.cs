using System;
using System.Runtime.Serialization;

namespace Aasc.Streamer.Plugin.Sdk
{
    /// <summary>可选显示控制能力；原有媒体接口不新增必选成员，旧插件可以继续使用。</summary>
    public interface IHostVirtualMonitorServices
    {
        VirtualMonitorState GetVirtualMonitorState();
        VirtualMonitorState EnsureVirtualMonitor(int width, int height);
        VirtualMonitorState AddVirtualMonitor(int width, int height);
        VirtualMonitorState RemoveVirtualMonitor(string target);
        VirtualMonitorState SetVirtualMonitorMode(string target, int width, int height);
    }

    /// <summary>可选会话控制。驱动操作前由宿主在同一串行队列内复核外部输出和自建目标。</summary>
    public interface IHostSessionDisplayServices
    {
        VirtualMonitorState AddSessionDisplay(int width,int height);
        VirtualMonitorState SetSessionDisplay(string target,int width,int height);
        VirtualMonitorState RemoveSessionDisplay(string target);
    }

    [Serializable, DataContract]
    public sealed class VirtualMonitorOutput
    {
        [DataMember(Name="target")] public string Target { get; set; } = "";
        [DataMember(Name="source")] public string Source { get; set; } = "";
        [DataMember(Name="name")] public string Name { get; set; } = "";
        [DataMember(Name="driver")] public string Driver { get; set; } = "";
        [DataMember(Name="vendorMonitor")] public bool VendorMonitor { get; set; }
        [DataMember(Name="valid")] public bool Valid { get; set; }
        [DataMember(Name="owned")] public bool Owned { get; set; }
        [DataMember(Name="width")] public int Width { get; set; }
        [DataMember(Name="height")] public int Height { get; set; }
        [DataMember(Name="refreshRate")] public int RefreshRate { get; set; }
    }

    [Serializable, DataContract]
    public sealed class VirtualMonitorState
    {
        [DataMember(Name="supported")] public bool Supported { get; set; }
        [DataMember(Name="serviceReady")] public bool ServiceReady { get; set; }
        [DataMember(Name="outputs")] public VirtualMonitorOutput[] Outputs { get; set; } = new VirtualMonitorOutput[0];
        [DataMember(Name="error", EmitDefaultValue=false)] public string? Error { get; set; }
    }
}
