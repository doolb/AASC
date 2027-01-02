using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.WebSockets;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Aasc.Streamer.Plugin.Sdk;
using VirtualDesktopClient.Shared;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    [DataContract]
    public sealed class RemoteRequest
    {
#if VD_SERVER
        [DataMember(Name="desktopAudio",EmitDefaultValue=false)] public string? DesktopAudio {get;set;}
        [DataMember(Name="desktopRtp",EmitDefaultValue=false)] public bool DesktopRtp {get;set;}
#endif
        [DataMember(Name="contacts",EmitDefaultValue=false)] public int[]? Contacts {get;set;}
        [DataMember(Name="tabletStream",EmitDefaultValue=false)] public string? TabletStream {get;set;}
        [DataMember(Name="inkRoom",EmitDefaultValue=false)] public string? InkRoom {get;set;}
        [DataMember(Name="inkPen",EmitDefaultValue=false)] public int InkPen {get;set;}
        [DataMember(Name="ink",EmitDefaultValue=false)] public int[]? Ink {get;set;}
        [DataMember(Name="turnTicket",EmitDefaultValue=false)] public string? TurnTicket {get;set;}
        [DataMember(Name="revision",EmitDefaultValue=false)] public string? Revision {get;set;}
        // 仅 window.list 使用。省略表示一次普通轮询，明确的 false 才表示本连接主动撤销。
        [DataMember(Name="taskbarAutoHide",EmitDefaultValue=false)] public bool? TaskbarAutoHide {get;set;}
        // 仅 window.activate 使用。为 true 时激活并置顶目标窗口但保持其原尺寸（单窗口独立显示模式）。
        [DataMember(Name="noMaximize",EmitDefaultValue=false)] public bool NoMaximize {get;set;}
        [DataMember(Name="fileName")] public string? FileName {get;set;}
        [DataMember(Name="fileSize")] public long? FileSize {get;set;}
        [DataMember(Name="fileOffset")] public long? FileOffset {get;set;}
        [DataMember(Name="fileStamp")] public long? FileStamp {get;set;}
        [DataMember(Name="fileHash")] public string? FileHash {get;set;}
        [DataMember(Name="batchId",EmitDefaultValue=false)] public string? BatchId {get;set;}
        [DataMember(Name="transfer")] public string? Transfer {get;set;}
        [DataMember(Name = "type")] public string Type { get; set; } = "";
        [DataMember(Name="nativeComputeEnabled",EmitDefaultValue=false)] public bool? NativeComputeEnabled { get; set; }
        [DataMember(Name="mediaSource",EmitDefaultValue=false)] public string? MediaSource { get; set; }
        [DataMember(Name="encodingResolution",EmitDefaultValue=false)] public string? EncodingResolution { get; set; }
        [DataMember(Name="maxWidth")] public int MaxWidth { get; set; }
        [DataMember(Name="maxHeight")] public int MaxHeight { get; set; }
        [DataMember(Name="monitorMode", EmitDefaultValue=false)] public string? MonitorMode { get; set; }
        [DataMember(Name="target", EmitDefaultValue=false)] public string? Target { get; set; }
        [DataMember(Name="width")] public int Width { get; set; }
        [DataMember(Name="height")] public int Height { get; set; }
        [DataMember(Name = "scope", EmitDefaultValue=false)] public string? Scope { get; set; }
        [DataMember(Name = "id", EmitDefaultValue=false)] public string? Id { get; set; }
        [DataMember(Name = "protocol")] public int Protocol { get; set; }
        [DataMember(Name = "data", EmitDefaultValue=false)] public string? Data { get; set; }
        [DataMember(Name = "token")] public string? Token { get; set; }
        [DataMember(Name = "virtualDesktop")] public bool VirtualDesktop { get; set; }
        [DataMember(Name = "autoSleep")] public bool AutoSleep { get; set; }
        [DataMember(Name = "enabled", EmitDefaultValue = false)] public bool? Enabled { get; set; }
        [DataMember(Name = "browserBandwidth",EmitDefaultValue=false)] public string? BrowserBandwidth { get; set; }
        [DataMember(Name = "stunServer",EmitDefaultValue=false)] public string? StunServer { get; set; }
        [DataMember(Name = "mediaUdpPort",EmitDefaultValue=false)] public int? MediaUdpPort { get; set; }
        [DataMember(Name = "turnController",EmitDefaultValue=false)] public string? TurnController { get; set; }
        [DataMember(Name = "originalBind",EmitDefaultValue=false)] public string? OriginalBind { get; set; }
        [DataMember(Name = "enablePlugin",EmitDefaultValue=false)] public bool EnablePlugin { get; set; }
        [DataMember(Name = "enableForward",EmitDefaultValue=false)] public bool EnableForward { get; set; }
        [DataMember(Name = "forwardOnly",EmitDefaultValue=false)] public bool ForwardOnly { get; set; }
        [DataMember(Name = "transport",EmitDefaultValue=false)] public string? Transport { get; set; }
        [DataMember(Name = "turnTcp",EmitDefaultValue=false)] public bool TurnTcp { get; set; }
        [DataMember(Name = "capture", EmitDefaultValue = false)] public string? Capture { get; set; }
        [DataMember(Name = "quality")] public int Quality { get; set; }
        [DataMember(Name = "kind")] public string? Kind { get; set; }
        [DataMember(Name = "code")] public int Code { get; set; }
        [DataMember(Name = "x")] public float X { get; set; }
        [DataMember(Name = "y")] public float Y { get; set; }
        [DataMember(Name = "buttons")] public int Buttons { get; set; }
        [DataMember(Name = "leftTrigger")] public int LeftTrigger { get; set; }
        [DataMember(Name = "rightTrigger")] public int RightTrigger { get; set; }
        [DataMember(Name = "leftX")] public int LeftX { get; set; }
        [DataMember(Name = "leftY")] public int LeftY { get; set; }
        [DataMember(Name = "rightX")] public int RightX { get; set; }
        [DataMember(Name = "rightY")] public int RightY { get; set; }
        [DataMember(Name = "absolutePointerMode")] public string? AbsolutePointerMode { get; set; }
        [DataMember(Name = "sequence", EmitDefaultValue = false)] public long Sequence { get; set; }
        [IgnoreDataMember] public byte[]? BinaryData { get; set; }
    }

    [DataContract]
    internal sealed class HostAuthenticationReply
    {
        [DataMember(Name="supported")] public bool Supported { get; set; }
        [DataMember(Name="configured")] public bool Configured { get; set; }
        [DataMember(Name="revision")] public long Revision { get; set; }
        // 旧版统一网页未识别 scope，仍须看到同一个权威 autoSleep，不能误清空其界面状态。
        [DataMember(Name="autoSleep")] public bool AutoSleep { get; set; }
    }

    [DataContract]
    public sealed class RemoteX11DisplayItem
    {
        [DataMember(Name="display")] public string Display { get; set; } = "";
        [DataMember(Name="width")] public int Width { get; set; }
        [DataMember(Name="height")] public int Height { get; set; }
        [DataMember(Name="monitors",EmitDefaultValue=false)] public int Monitors { get; set; }
    }

    [DataContract]
    public sealed class RemoteScreenItem
    {
        [DataMember(Name="index")] public int Index { get; set; }
        [DataMember(Name="width")] public int Width { get; set; }
        [DataMember(Name="height")] public int Height { get; set; }
        [DataMember(Name="primary",EmitDefaultValue=false)] public bool Primary { get; set; }
        [DataMember(Name="name",EmitDefaultValue=false)] public string? Name { get; set; }
    }

    [DataContract]
    public sealed class RemoteReply
    {
#if !VD_SERVER
        [DataMember(Name="lanAddress",EmitDefaultValue=false)] public string? LanAddress {get;set;}
        [DataMember(Name="lanPort",EmitDefaultValue=false)] public int LanPort {get;set;}
#endif
        [DataMember(Name="hostName",EmitDefaultValue=false)] public string? HostName {get;set;}
        [DataMember(Name="x11Display",EmitDefaultValue=false)] public string? X11Display {get;set;}
        [DataMember(Name="x11Displays",EmitDefaultValue=false)] public RemoteX11DisplayItem[]? X11Displays {get;set;}
        [DataMember(Name="monitor",EmitDefaultValue=false)] public int? Monitor {get;set;}
        [DataMember(Name="screens",EmitDefaultValue=false)] public RemoteScreenItem[]? Screens {get;set;}
        [DataMember(Name="officeRfx",EmitDefaultValue=false)] public bool OfficeRfx {get;set;}
        [DataMember(Name="officeYuv",EmitDefaultValue=false)] public bool OfficeYuv {get;set;}
        [DataMember(Name="office",EmitDefaultValue=false)] public bool Office {get;set;}
        [DataMember(Name="windowSwitch",EmitDefaultValue=false)] public bool WindowSwitch {get;set;}
        [DataMember(Name="windowSingle",EmitDefaultValue=false)] public bool WindowSingle {get;set;}
        [DataMember(Name="windowMove",EmitDefaultValue=false)] public bool WindowMove {get;set;}
        [DataMember(Name="target",EmitDefaultValue=false)] public string? Target {get;set;}
        [DataMember(Name="cursor",EmitDefaultValue=false)] public int Cursor {get;set;}
        [DataMember(Name="desktopWidth",EmitDefaultValue=false)] public int DesktopWidth {get;set;}
        [DataMember(Name="desktopHeight",EmitDefaultValue=false)] public int DesktopHeight {get;set;}
        [DataMember(Name="taskbarAutoHide",EmitDefaultValue=false)] public bool TaskbarAutoHide {get;set;}
        [DataMember(Name="taskbarStatus",EmitDefaultValue=false)] public string? TaskbarStatus {get;set;}
        [DataMember(Name="windowRevision",EmitDefaultValue=false)] public string? WindowRevision {get;set;}
        [DataMember(Name="windows",EmitDefaultValue=false)] public RemoteWindowItem[]? Windows {get;set;}
        [DataMember(Name="windowBounds",EmitDefaultValue=false)] public RemoteWindowBounds? WindowBounds {get;set;}
        [DataMember(Name="maximized",EmitDefaultValue=false)] public bool? Maximized {get;set;}
        [DataMember(Name="workstationLock",EmitDefaultValue=false)] public bool WorkstationLock {get;set;}
        [DataMember(Name="endpointMute",EmitDefaultValue=false)] public bool EndpointMute {get;set;}
        [DataMember(Name="sessionDisplay",EmitDefaultValue=false)] public bool SessionDisplay {get;set;}
        [DataMember(Name="displayResolution",EmitDefaultValue=false)] public bool DisplayResolution {get;set;}
        [DataMember(Name="displayTarget",EmitDefaultValue=false)] public string? DisplayTarget {get;set;}
        [DataMember(Name="displayBusy",EmitDefaultValue=false)] public bool DisplayBusy {get;set;}
        [DataMember(Name="annotations",EmitDefaultValue=false)] public bool Annotations {get;set;}
        [DataMember(Name="inkRoom",EmitDefaultValue=false)] public string? InkRoom {get;set;}
        [DataMember(Name="inkPen",EmitDefaultValue=false)] public int InkPen {get;set;}
        [DataMember(Name="inkFor",EmitDefaultValue=false)] public int InkFor {get;set;}
        [DataMember(Name="ink",EmitDefaultValue=false)] public int[]? Ink {get;set;}
        [DataMember(Name="tabletTouch",EmitDefaultValue=false)] public bool TabletTouch {get;set;}
        [DataMember(Name="tabletStream",EmitDefaultValue=false)] public string? TabletStream {get;set;}
        [DataMember(Name="pen",EmitDefaultValue=false)] public bool Pen {get;set;}
        [DataMember(Name="penBackend",EmitDefaultValue=false)] public string? PenBackend {get;set;}
        [DataMember(Name="mediaTurn",EmitDefaultValue=false)] public bool MediaTurn {get;set;}
        [DataMember(Name="mediaTurnTcp",EmitDefaultValue=false)] public bool MediaTurnTcp {get;set;}
        [DataMember(Name="shortcuts",EmitDefaultValue=false)] public bool Shortcuts {get;set;}
        [DataMember(Name="assistanceHost",EmitDefaultValue=false)] public bool AssistanceHost {get;set;}
        [DataMember(Name="assisted",EmitDefaultValue=false)] public bool Assisted {get;set;}
        [DataMember(Name="controllerCount",EmitDefaultValue=false)] public int? ControllerCount {get;set;}
        [DataMember(Name="fileRead",EmitDefaultValue=false)] public bool FileRead {get;set;}
        [DataMember(Name="fileWrite",EmitDefaultValue=false)] public bool FileWrite {get;set;}
        [DataMember(Name="fileLimit",EmitDefaultValue=false)] public long FileLimit {get;set;}
        [DataMember(Name="file",EmitDefaultValue=false)] public RemoteFileEntry? File {get;set;}
        [DataMember(Name="fileEntries",EmitDefaultValue=false)] public RemoteFileEntry[]? FileEntries {get;set;}
        [DataMember(Name="access",EmitDefaultValue=false)] public string[]? Access {get;set;}
        [DataMember(Name="accessExpiresAt",EmitDefaultValue=false)] public long AccessExpiresAt {get;set;}
        [DataMember(Name = "type")] public string Type { get; set; } = "";
        [DataMember(Name = "scope", EmitDefaultValue=false)] public string? Scope { get; set; }
        [DataMember(Name = "authentication", EmitDefaultValue=false)] public HostAuthenticationState? Authentication { get; set; }
        [DataMember(Name = "id", EmitDefaultValue=false)] public string? Id { get; set; }
        [DataMember(Name = "protocol")] public int Protocol { get; set; }
        [DataMember(Name = "data", EmitDefaultValue=false)] public string? Data { get; set; }
        [DataMember(Name = "error", EmitDefaultValue = false)] public string? Error { get; set; }
        [DataMember(Name = "video")] public bool Video { get; set; }
        [DataMember(Name = "webrtc")] public bool WebRtc { get; set; }
        [DataMember(Name = "originalTunnel", EmitDefaultValue=false)] public bool OriginalTunnel { get; set; }
        [DataMember(Name = "originalTunnelPlugin", EmitDefaultValue=false)] public bool OriginalTunnelPlugin { get; set; }
        [DataMember(Name = "originalTunnelForward", EmitDefaultValue=false)] public bool OriginalTunnelForward { get; set; }
        [DataMember(Name = "originalTunnelQuic", EmitDefaultValue=false)] public bool OriginalTunnelQuic { get; set; }
        [DataMember(Name = "originalAccount", EmitDefaultValue=false)] public string? OriginalAccount { get; set; }
        [DataMember(Name = "originalGatewayRunning", EmitDefaultValue=false)] public bool OriginalGatewayRunning { get; set; }
        [DataMember(Name = "originalGatewayError", EmitDefaultValue=false)] public string? OriginalGatewayError { get; set; }
        [DataMember(Name = "originalRelayRunning", EmitDefaultValue=false)] public bool OriginalRelayRunning { get; set; }
        [DataMember(Name = "originalRelayConnected", EmitDefaultValue=false)] public bool OriginalRelayConnected { get; set; }
        [DataMember(Name = "originalRelayError", EmitDefaultValue=false)] public string? OriginalRelayError { get; set; }
        [DataMember(Name = "snapshot")] public bool Snapshot { get; set; }
        [DataMember(Name = "captures", EmitDefaultValue = false)] public string[]? Captures { get; set; }
        [DataMember(Name = "telemetry")] public bool Telemetry { get; set; }
        [DataMember(Name = "power")] public bool Power { get; set; }
        [DataMember(Name = "audio")] public bool Audio { get; set; }
        [DataMember(Name = "input")] public bool Input { get; set; }
        [DataMember(Name = "gamepad")] public bool Gamepad { get; set; }
        [DataMember(Name = "rumble")] public bool Rumble { get; set; }
        [DataMember(Name = "clipboard")] public bool Clipboard { get; set; }
        [DataMember(Name = "clipboardImage")] public bool ClipboardImage { get; set; }
        [DataMember(Name = "clipboardFiles", EmitDefaultValue = false)] public bool ClipboardFiles { get; set; }
        [DataMember(Name = "clipboardFileLimit", EmitDefaultValue = false)] public long ClipboardFileLimit { get; set; }
        [DataMember(Name = "clipboardFileItems", EmitDefaultValue = false)] public ClipboardFileItem[]? ClipboardFileItems { get; set; }
        [DataMember(Name = "fileOffset", EmitDefaultValue = false)] public long FileOffset { get; set; }
        [DataMember(Name = "eof", EmitDefaultValue = false)] public bool Eof { get; set; }
        [DataMember(Name = "fileHash", EmitDefaultValue = false)] public string? FileHash { get; set; }
        [DataMember(Name = "textInput")] public bool TextInput { get; set; }
        [DataMember(Name = "sequence", EmitDefaultValue = false)] public long Sequence { get; set; }
        [DataMember(Name = "size", EmitDefaultValue = false)] public int Size { get; set; }
        [DataMember(Name = "sampleRate")] public int SampleRate { get; set; }
        [DataMember(Name = "channels")] public int Channels { get; set; }
        [DataMember(Name = "bitsPerSample")] public int BitsPerSample { get; set; }
    }

    [DataContract]
    public sealed class RemoteConfig
    {
        [DataMember(Name = "port")] public int Port { get; set; } = 38960;
        [DataMember(Name = "corePath")] public string CorePath { get; set; } = "";
        [DataMember(Name = "browserMediaPath")] public string BrowserMediaPath { get; set; } = "";
        [DataMember(Name = "featuresPath")] public string FeaturesPath { get; set; } = "";
        [DataMember(Name = "assembliesDirectory")] public string AssembliesDirectory { get; set; } = "";
        [DataMember(Name = "ffmpegPath")] public string FfmpegPath { get; set; } = "";
        [DataMember(Name = "account")] public string Account { get; set; } = "";
    }

    [DataContract]
    public sealed class ClipboardFileItem
    {
        [DataMember(Name = "token", EmitDefaultValue = false)] public string? Token { get; set; }
        [DataMember(Name = "name")] public string Name { get; set; } = "";
        [DataMember(Name = "size")] public long Size { get; set; }
    }

}
