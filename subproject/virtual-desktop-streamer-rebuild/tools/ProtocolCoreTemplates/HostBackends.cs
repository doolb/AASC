#nullable enable
using System;
using System.Collections.Generic;
using System.Net;
using System.Threading;
using System.Threading.Tasks;
using ObfN_C28B;
using VirtualDesktop.Interfaces;
using VirtualDesktop.Net;

namespace Aasc.VirtualDesktop.Host;

/// <summary>
/// 宿主身份与授权账号配置（跨 Windows / Linux 共用）。
/// </summary>
public sealed class HostIdentity
{
	/// <summary>宿主唯一标识（默认基于主机名或持久化 GUID）。</summary>
	public string Id { get; set; } = Environment.MachineName;

	/// <summary>客户端发现列表中显示的计算机名称。</summary>
	public string Name { get; set; } = Environment.MachineName;

	/// <summary>宿主描述信息（例如操作系统或 GPU 摘要）。</summary>
	public string Description { get; set; } = string.Empty;

	/// <summary>对外声明的 Streamer 协议兼容版本（与原版 1.34.19.0 保持一致）。</summary>
	public Version StreamerVersion { get; set; } = new Version(1, 34, 19, 0);

	/// <summary>允许局域网发现并连接的平台账号白名单。</summary>
	public List<PlatformAccessToken> Accounts { get; set; } = new List<PlatformAccessToken>();

	/// <summary>局域网四通道是否启用 AES-CBC 加密。</summary>
	public bool EncryptLocalTraffic { get; set; } = true;

	/// <summary>是否允许远程中继连接。</summary>
	public bool AllowRemoteConnections { get; set; } = false;
}

/// <summary>
/// 统一原协议宿主运行选项。
/// </summary>
public sealed class UnifiedHostOptions
{
	/// <summary>宿主身份配置。</summary>
	public HostIdentity Identity { get; set; } = new HostIdentity();

	/// <summary>四通道 TCP 监听绑定地址（默认 IPv6Any 双栈）。</summary>
	public IPAddress BindAddress { get; set; } = IPAddress.IPv6Any;

	/// <summary>是否启用原版 UDP 38850 RSA/AES 局域网发现监听。</summary>
	public bool EnableDiscovery { get; set; } = true;

	/// <summary>隔离预检使用另一个端口，正式宿主保持原版端口。</summary>
	public int DiscoveryPort { get; set; } = 38850;

	/// <summary>控制通道 TCP 端口（原版默认 38810，传 0 可由系统分配临时端口用于自测）。</summary>
	public int ControlPort { get; set; } = 38810;

	/// <summary>视频通道 TCP 端口（原版默认 38830）。</summary>
	public int VideoPort { get; set; } = 38830;

	/// <summary>音频通道 TCP 端口（原版默认 38840）。</summary>
	public int AudioPort { get; set; } = 38840;

	/// <summary>输入/追踪通道 TCP 端口（原版默认 38820）。</summary>
	public int InputPort { get; set; } = 38820;
}

/// <summary>
/// 跨平台显示器描述信息。
/// </summary>
public readonly record struct DisplayDescriptor
{
	public string Id { get; }
	public string Name { get; }
	public int Width { get; }
	public int Height { get; }
	public int RefreshRateHz { get; }
	public bool IsPrimary { get; }
	public int Left { get; }
	public int Top { get; }

	public DisplayDescriptor(string id, string name, int width, int height, int refreshRateHz, bool isPrimary, int left = 0, int top = 0)
	{
		Id = id;
		Name = name;
		Width = width;
		Height = height;
		RefreshRateHz = refreshRateHz;
		IsPrimary = isPrimary;
		Left = left;
		Top = top;
	}
}

/// <summary>
/// 编码后的视频帧负载，用于通过原版视频通道发送。
/// </summary>
public readonly struct VideoFramePacket
{
	/// <summary>帧时间戳（微秒或宿主单调时钟刻度）。</summary>
	public long TimestampUs { get; }

	/// <summary>帧宽度（像素）。</summary>
	public int Width { get; }

	/// <summary>帧高度（像素）。</summary>
	public int Height { get; }

	/// <summary>已编码的码流字节（Annex-B 或 AVCC，由 IsAnnexB 指明）。</summary>
	public ReadOnlyMemory<byte> Payload { get; }

	/// <summary>为 true 时原版视频通道会自动将 Annex-B 起始码转换为 AVCC 大端长度前缀。</summary>
	public bool IsAnnexB { get; }

	/// <summary>是否为关键帧（IDR）。</summary>
	public bool IsKeyFrame { get; }

	/// <summary>是否为 HDR 帧。</summary>
	public bool IsHdr { get; }

	/// <summary>流来源类型（桌面 / VR）。</summary>
	public StreamingSource Source { get; }

	public VideoFramePacket(
		long timestampUs,
		int width,
		int height,
		ReadOnlyMemory<byte> payload,
		bool isAnnexB = true,
		bool isKeyFrame = false,
		bool isHdr = false,
		StreamingSource source = StreamingSource.Desktop)
	{
		TimestampUs = timestampUs;
		Width = width;
		Height = height;
		Payload = payload;
		IsAnnexB = isAnnexB;
		IsKeyFrame = isKeyFrame;
		IsHdr = isHdr;
		Source = source;
	}
}

/// <summary>
/// 音频采集 PCM 格式描述。
/// </summary>
public readonly struct AudioCaptureFormat
{
	public int SampleRate { get; }
	public int Channels { get; }
	public int BitsPerSample { get; }

	public AudioCaptureFormat() : this(48000, 2, 16) { }

	public AudioCaptureFormat(int sampleRate = 48000, int channels = 2, int bitsPerSample = 16)
	{
		SampleRate = sampleRate;
		Channels = channels;
		BitsPerSample = bitsPerSample;
	}
}

/// <summary>
/// 跨平台桌面采集与视频编码后端接口（Windows DXGI/NVENC 或 Linux X11/VAAPI/FFmpeg 实现）。
/// </summary>
public interface IDesktopCaptureBackend : IAsyncDisposable
{
	IReadOnlyList<DisplayDescriptor> EnumerateDisplays();
	Task StartCaptureAsync(string displayId, Func<VideoFramePacket, ValueTask> onEncodedFrame, CancellationToken cancellationToken);
	Task StopCaptureAsync(CancellationToken cancellationToken);
}

/// <summary>
/// 跨平台系统音频采集后端接口（Windows WASAPI 或 Linux PulseAudio/PipeWire 实现）。
/// </summary>
public interface IAudioCaptureBackend : IAsyncDisposable
{
	AudioCaptureFormat Format { get; }
	Task StartCaptureAsync(Func<ReadOnlyMemory<byte>, ValueTask> onPcmFrame, CancellationToken cancellationToken);
	Task StopCaptureAsync(CancellationToken cancellationToken);
}

/// <summary>
/// 跨平台输入注入后端接口（处理原版输入通道状态及键鼠事件）。
/// </summary>
public interface IInputInjectionBackend : IAsyncDisposable
{
	ValueTask ApplyTrackingAndGamepadStateAsync(ObfT_3DA1 state, CancellationToken cancellationToken);
	ValueTask InjectMouseMoveAsync(int x, int y, bool absolute, CancellationToken cancellationToken);
	ValueTask InjectMouseButtonAsync(int button, bool pressed, CancellationToken cancellationToken);
	ValueTask InjectKeyAsync(int keyCode, bool pressed, CancellationToken cancellationToken);
}

/// <summary>
/// 跨平台新设备配对确认回调（替代原版 Windows WPF MessageBox）。
/// </summary>
public interface IPairingPromptBackend
{
	Task<bool> ConfirmPairingAsync(Platform platform, string accountName, CancellationToken cancellationToken);
}

/// <summary>
/// 跨平台宿主配置持久化接口（替代原版 Windows 注册表/DPAPI）。
/// </summary>
public interface IHostSettingsStore
{
	Task<HostIdentity?> LoadIdentityAsync(CancellationToken cancellationToken);
	Task SaveIdentityAsync(HostIdentity identity, CancellationToken cancellationToken);
}

/// <summary>
/// 默认无头配对策略：按配置自动拒绝或自动批准未知客户端配对请求。
/// </summary>
public sealed class DefaultPairingPromptBackend : IPairingPromptBackend
{
	private readonly bool _autoApprove;

	public DefaultPairingPromptBackend(bool autoApprove = false)
	{
		_autoApprove = autoApprove;
	}

	public Task<bool> ConfirmPairingAsync(Platform platform, string accountName, CancellationToken cancellationToken)
	{
		return Task.FromResult(_autoApprove);
	}
}

/// <summary>
/// 内存配置存储（适用于测试或无持久化场景）。
/// </summary>
public sealed class InMemoryHostSettingsStore : IHostSettingsStore
{
	private HostIdentity? _identity;

	public InMemoryHostSettingsStore(HostIdentity? initial = null)
	{
		_identity = initial;
	}

	public Task<HostIdentity?> LoadIdentityAsync(CancellationToken cancellationToken)
	{
		return Task.FromResult(_identity);
	}

	public Task SaveIdentityAsync(HostIdentity identity, CancellationToken cancellationToken)
	{
		_identity = identity;
		return Task.CompletedTask;
	}
}

/// <summary>连接内可变画质，只由控制通道的权威设置与本机上限共同确定。</summary>
public readonly record struct DesktopProfile(int FramesPerSecond, int BitrateKbps, bool UseAnnexB);

public interface IOriginalDesktopCaptureBackend : IDesktopCaptureBackend
{
    void Configure(DesktopProfile profile);
    /// <summary>向支持运行期按需关键帧的采集后端（如 Linux vd-vaapi-capture）发送即时 IDR 请求，无需重启进程。</summary>
    void RequestKeyFrame() { }
}

public interface IOriginalInputBackend : IInputInjectionBackend
{
    int Feedback { get; }
    void SelectDisplay(DisplayDescriptor display);
    /// <summary>Linux 切换 X11 DISPLAY 后热重建 XTEST 输入后端，保留既有接口默认空实现以兼容单会话平台。</summary>
    void ReloadDisplay() { }
    void ReleaseGamepad();
    void ReleaseAll();
    Task<byte[]> ReadClipboardAsync(bool image, CancellationToken cancellationToken);
    Task WriteClipboardAsync(byte[] bytes, bool image, CancellationToken cancellationToken);
}
