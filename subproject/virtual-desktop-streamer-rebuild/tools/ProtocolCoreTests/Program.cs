using System;
using System.Buffers.Binary;
using System.Collections.Generic;
using System.IO;
using System.IO.Hashing;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.Loader;
using System.Runtime.Serialization;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Xml;
using Aasc.VirtualDesktop.Host;
using K4os.Compression.LZ4;
using ObfN_1002;
using ObfN_1C02;
using ObfN_C28702;
using ObfN_C28B;
using ObfN_C29402;
using VirtualDesktop.Core;
using VirtualDesktop.Interfaces;
using VirtualDesktop.Net;

namespace ProtocolCoreTests;

internal static class Program
{
	private static readonly byte[] DiscoveryAesKey =
	{
		32, 71, 236, 94, 194, 34, 85, 255, 165, 172,
		187, 150, 6, 104, 106, 57, 57, 62, 244, 114,
		75, 174, 237, 9, 48, 36, 239, 82, 57, 98,
		205, 80
	};

	private static readonly byte[] DiscoveryAesIv =
	{
		82, 200, 129, 118, 144, 104, 249, 4, 62, 20,
		120, 110, 20, 180, 63, 31
	};

	public static async Task<int> Main(string[] args)
	{
		// 支持 --serve-discovery <account> <seconds> 供跨机真实 DiscoverySmoke 客户端直连验收
		if (args.Length >= 2 && args[0] == "--serve-discovery")
		{
			string account = args[1];
			int seconds = args.Length >= 3 && int.TryParse(args[2], out int s) ? s : 10;
			return await ServeDiscoveryAsync(account, seconds);
		}

		var tests = new (string Name, Func<Task> Run)[]
		{
			("T1_CrossPlatformAssemblyAndMetadata", TestAssemblyMetadataAsync),
			("T2_Udp38850DiscoveryAndPairingAndKnock", TestUdp38850DiscoveryAsync),
			("T3_FourChannelAesLoopbackControlVideoAudioInput", () => TestFourChannelLoopbackAsync(encrypt: true)),
			("T4_FourChannelPlainLoopbackControlVideoAudioInput", () => TestFourChannelLoopbackAsync(encrypt: false)),
			("T5_CredentialRotationAndCleanDispose", TestCredentialRotationAsync),
			("T6_UnmodifiedClientDirectProtocolDiscovery", TestUnmodifiedClientDllDiscoveryAsync)
		};

		int passed = 0;
		foreach (var (name, run) in tests)
		{
			try
			{
				await run();
				Console.WriteLine($"[PASS] {name}");
				passed++;
			}
			catch (Exception ex)
			{
				Console.WriteLine($"[FAIL] {name}: {ex}");
				return 1;
			}
		}

		Console.WriteLine($"[SUMMARY] ProtocolCoreTests {passed}/{tests.Length} PASSED on {Environment.OSVersion} (.NET {Environment.Version})");
		return 0;
	}

	private static async Task<int> ServeDiscoveryAsync(string account, int seconds)
	{
		var options = new UnifiedHostOptions
		{
			EnableDiscovery = true,
			ControlPort = 0,
			VideoPort = 0,
			AudioPort = 0,
			InputPort = 0,
			Identity = new HostIdentity
			{
				Id = "AASC-LINUX-HOST-01",
				Name = "AASC-Arch0-Net10",
				Description = "Linux .NET 10 UnifiedProtocolHost",
				Accounts = new List<PlatformAccessToken>
				{
					new PlatformAccessToken(Platform.OculusQuest, account)
				},
				EncryptLocalTraffic = true
			}
		};

		await using var host = new UnifiedProtocolHost(options);
		await host.StartAsync();
		Console.WriteLine($"[DISCOVERY_READY] account={account} seconds={seconds}");
		await Task.Delay(TimeSpan.FromSeconds(seconds));
		return 0;
	}

	private static Task TestAssemblyMetadataAsync()
	{
		var asm = typeof(UnifiedProtocolHost).Assembly;
		var refs = asm.GetReferencedAssemblies().Select(r => r.Name ?? string.Empty).ToArray();
		string[] forbiddenRefs = { "PresentationCore", "PresentationFramework", "WindowsBase", "System.Windows.Forms", "System.ServiceModel", "SharpDX" };
		foreach (string forbidden in forbiddenRefs)
		{
			if (refs.Any(r => r.Equals(forbidden, StringComparison.OrdinalIgnoreCase)))
			{
				throw new Exception($"协议核心程序集不应引用 Windows/WPF/WCF/SharpDX 程序集: {forbidden}");
			}
		}

		// 验证无头后端默认实现与内存存储正常工作
		var store = new InMemoryHostSettingsStore();
		var id = new HostIdentity { Name = "UnitTestHost" };
		store.SaveIdentityAsync(id, CancellationToken.None).GetAwaiter().GetResult();
		var loaded = store.LoadIdentityAsync(CancellationToken.None).GetAwaiter().GetResult();
		if (loaded == null || loaded.Name != "UnitTestHost")
		{
			throw new Exception("InMemoryHostSettingsStore 读写不一致");
		}

		return Task.CompletedTask;
	}

	private static async Task TestUdp38850DiscoveryAsync()
	{
		var pairingTriggered = new TaskCompletionSource<(Platform Platform, string Account)>(TaskCreationOptions.RunContinuationsAsynchronously);
		var knockReceived = new TaskCompletionSource<ObfT_3DC4>(TaskCreationOptions.RunContinuationsAsynchronously);

		var pairingBackend = new CallbackPairingBackend((p, acc) =>
		{
			pairingTriggered.TrySetResult((p, acc));
			return Task.FromResult(true);
		});

		var options = new UnifiedHostOptions
		{
			EnableDiscovery = true,
			ControlPort = 0,
			VideoPort = 0,
			AudioPort = 0,
			InputPort = 0,
			Identity = new HostIdentity
			{
				Id = "LINUX-TEST-ID",
				Name = "LinuxProtocolCoreHost",
				Description = "AASC .NET 10 Discovery Test",
				Accounts = new List<PlatformAccessToken>
				{
					new PlatformAccessToken(Platform.OculusQuest, "authorized-user")
				},
				EncryptLocalTraffic = true
			}
		};

		await using var host = new UnifiedProtocolHost(options, pairingBackend);
		host.DiscoveryClientKnockReceived += (_, e) => knockReceived.TrySetResult(e);
		await host.StartAsync();

		// 等待后台 UDP 38850 绑定就绪
		await Task.Delay(200);

		// 1. 已授权账号发送真实原协议 RSA-1024 + AES-256-CBC 发现包并验证 Computer 解密与反序列化
		Computer discovered = await SendDiscoveryProbeAsync(Platform.OculusQuest, "authorized-user");
		if (discovered.Name != "LinuxProtocolCoreHost" || discovered.ID != "LINUX-TEST-ID")
		{
			throw new Exception($"Computer 反序列化结果不匹配: Name={discovered.Name}, ID={discovered.ID}");
		}
		if (!discovered.ConnectionID.SequenceEqual(host.ComputerInfo.ConnectionID))
		{
			throw new Exception("发现返回的 ConnectionID 与宿主不一致");
		}
		if (!discovered.Key.SequenceEqual(host.SessionAes.Key) || !discovered.IV.SequenceEqual(host.SessionAes.IV))
		{
			throw new Exception("发现返回的会话 AES Key/IV 与宿主不一致");
		}

		// 2. 未授权账号触发配对回调，批准后再探查应成功发现
		await SendDiscoveryProbeNoWaitAsync(Platform.OculusQuest, "new-paired-user");
		var paired = await pairingTriggered.Task.WaitAsync(TimeSpan.FromSeconds(5));
		if (paired.Platform != Platform.OculusQuest || paired.Account != "new-paired-user")
		{
			throw new Exception($"配对回调参数不匹配: {paired}");
		}
		await Task.Delay(250); // 等待宿主将新账号加入白名单并重启发现监听
		Computer pairedDiscovered = await SendDiscoveryProbeAsync(Platform.OculusQuest, "new-paired-user");
		if (pairedDiscovered.Name != "LinuxProtocolCoreHost")
		{
			throw new Exception("配对批准后重新发现失败");
		}

		// 3. 发送 17 字节 ConnectionID + Platform 唤醒包，验证宿主触发 DiscoveryClientKnockReceived
		byte[] knock = new byte[17];
		Buffer.BlockCopy(discovered.ConnectionID, 0, knock, 0, 16);
		knock[16] = (byte)Platform.OculusQuest;
		using (var udp = new UdpClient())
		{
			await udp.SendAsync(knock, knock.Length, new IPEndPoint(IPAddress.Loopback, 38850));
		}
		var knockEvent = await knockReceived.Task.WaitAsync(TimeSpan.FromSeconds(5));
		if (!knockEvent.ObfM_213DC())
		{
			throw new Exception("唤醒事件未正确携带 EncryptLocalTraffic=true");
		}
	}

	private static async Task TestFourChannelLoopbackAsync(bool encrypt)
	{
		var receivedControl = new TaskCompletionSource<(MessageType Type, byte[] Payload)>(TaskCreationOptions.RunContinuationsAsynchronously);
		var receivedInput = new TaskCompletionSource<ObfT_3DA1>(TaskCreationOptions.RunContinuationsAsynchronously);
		var inputBackend = new RecordingInputBackend();

		var options = new UnifiedHostOptions
		{
			EnableDiscovery = false,
			BindAddress = IPAddress.IPv6Any,
			ControlPort = 0,
			VideoPort = 0,
			AudioPort = 0,
			InputPort = 0,
			Identity = new HostIdentity
			{
				Name = "LoopbackHost",
				EncryptLocalTraffic = encrypt
			}
		};

		await using var host = new UnifiedProtocolHost(options, inputBackend: inputBackend);
		host.ControlMessageReceived += (_, msg) =>
		{
			receivedControl.TrySetResult((msg.ObfM_21470(), msg.ObfM_2147A().ToArray()));
		};
		host.InputStateReceived += (_, state) =>
		{
			receivedInput.TrySetResult(state);
		};

		int controlPort = host.ControlPort;
		int videoPort = host.VideoPort;
		int audioPort = host.AudioPort;
		int inputPort = host.InputPort;

		using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
		Task acceptTask = host.AcceptSessionAsync(cts.Token);

		// 等待四个通道 TcpListener 启动
		await Task.Delay(150, cts.Token);

		// 客户端通过 IPv4 Loopback 连接双栈四通道，并控制始终加密，媒体与输入按 encrypt 协商原版 ObfT_3DC0 AES 流
		using TcpClient cControl = new TcpClient();
		using TcpClient cVideo = new TcpClient();
		using TcpClient cAudio = new TcpClient();
		using TcpClient cInput = new TcpClient();

		await Task.WhenAll(
			cControl.ConnectAsync(IPAddress.Loopback, controlPort, cts.Token).AsTask(),
			cVideo.ConnectAsync(IPAddress.Loopback, videoPort, cts.Token).AsTask(),
			cAudio.ConnectAsync(IPAddress.Loopback, audioPort, cts.Token).AsTask(),
			cInput.ConnectAsync(IPAddress.Loopback, inputPort, cts.Token).AsTask());

		await acceptTask.WaitAsync(TimeSpan.FromSeconds(10));
		if (!host.IsSessionConnected)
		{
			throw new Exception("四通道接入后 IsSessionConnected 应为 true");
		}

		using Stream sControl = WrapClientStream(cControl.GetStream(), host.SessionAes, true);
		using Stream sVideo = WrapClientStream(cVideo.GetStream(), host.SessionAes, encrypt);
		using Stream sAudio = WrapClientStream(cAudio.GetStream(), host.SessionAes, encrypt);
		using Stream sInput = WrapClientStream(cInput.GetStream(), host.SessionAes, encrypt);

		// 1. Control 通道双向验证：客户端 -> 宿主，宿主 -> 客户端（原版 NetMessage 长度头为大端 int32）
		byte[] clientMsgPayload = Encoding.UTF8.GetBytes("hello-from-client-net10");
		byte[] clientMsgFrame = new byte[5 + clientMsgPayload.Length];
		clientMsgFrame[0] = (byte)MessageType.BeginStreaming;
		BinaryPrimitives.WriteInt32BigEndian(clientMsgFrame.AsSpan(1, 4), clientMsgPayload.Length);
		Buffer.BlockCopy(clientMsgPayload, 0, clientMsgFrame, 5, clientMsgPayload.Length);
		await sControl.WriteAsync(clientMsgFrame, cts.Token);
		await sControl.FlushAsync(cts.Token);

		var gotControl = await receivedControl.Task.WaitAsync(TimeSpan.FromSeconds(5));
		if (gotControl.Type != MessageType.BeginStreaming || !gotControl.Payload.SequenceEqual(clientMsgPayload))
		{
			throw new Exception($"控制通道上行消息不匹配: type={gotControl.Type}, len={gotControl.Payload.Length}");
		}

		byte[] hostReplyPayload = Encoding.UTF8.GetBytes("clipboard-from-unified-host");
		NetMessage reply = NetMessage.ObfM_21480(MessageType.ClipboardText);
		hostReplyPayload.CopyTo(reply.ObfM_2147C());
		reply.ObfM_2147D(hostReplyPayload.Length);
		host.SendControlMessage(reply);

		byte[] replyHdr = await ReadExactAsync(sControl, 5, cts.Token);
		if ((MessageType)replyHdr[0] != MessageType.ClipboardText)
		{
			throw new Exception($"控制通道下行消息类型错误: {(MessageType)replyHdr[0]}");
		}
		int replyLen = BinaryPrimitives.ReadInt32BigEndian(replyHdr.AsSpan(1, 4));
		byte[] replyBody = await ReadExactAsync(sControl, replyLen, cts.Token);
		if (!replyBody.SequenceEqual(hostReplyPayload))
		{
			throw new Exception("控制通道下行消息内容不一致");
		}

		// 2. Video 通道验证：Annex-B (SPS + PPS + IDR) -> 自动转换为 AVCC + ObfT_3DD2 头
		byte[] naluSps = { 0x67, 0x42, 0xC0, 0x1F, 0xDA };
		byte[] naluPps = { 0x68, 0xCE, 0x3C, 0x80 };
		byte[] naluIdr = { 0x65, 0x88, 0x84, 0x21, 0xA0, 0x11, 0x22 };
		byte[] annexB = BuildAnnexB(naluSps, naluPps, naluIdr);
		byte[] expectedAvcc = BuildAvcc(naluSps, naluPps, naluIdr);

		var videoPacket = new VideoFramePacket(
			timestampUs: 123456789L,
			width: 1920,
			height: 1080,
			payload: annexB,
			isAnnexB: true,
			isKeyFrame: true,
			isHdr: false,
			source: StreamingSource.Desktop);
		host.SendVideoFrame(in videoPacket);

		int headerSize = MarshalHelper.ObfM_21109<ObfT_3DD2>();
		byte[] videoTypeAndHdr = await ReadExactAsync(sVideo, 1 + headerSize, cts.Token);
		if (videoTypeAndHdr[0] != 0)
		{
			throw new Exception($"视频包类型字节错误: {videoTypeAndHdr[0]}");
		}
		ObfT_3DD2 decodedHeader = ReadStruct<ObfT_3DD2>(videoTypeAndHdr.AsSpan(1, headerSize));
		if (decodedHeader.ObfF_14C5D != 123456789L ||
		    decodedHeader.ObfF_14C68.Width != 1920 ||
		    decodedHeader.ObfF_14C68.Height != 1080 ||
		    !decodedHeader.ObfF_14C60 ||
		    decodedHeader.ObfF_14C69 != expectedAvcc.Length)
		{
			throw new Exception($"视频帧头不匹配: ts={decodedHeader.ObfF_14C5D}, size={decodedHeader.ObfF_14C68.Width}x{decodedHeader.ObfF_14C68.Height}, len={decodedHeader.ObfF_14C69} vs {expectedAvcc.Length}");
		}
		byte[] videoPayload = await ReadExactAsync(sVideo, decodedHeader.ObfF_14C69, cts.Token);
		if (!videoPayload.SequenceEqual(expectedAvcc))
		{
			throw new Exception("视频通道 Annex-B -> AVCC 转换结果逐字节不一致");
		}

		// 3. Audio 通道验证：48kHz 2ch 16-bit 10ms PCM (1920 字节) 逐字节一致
		byte[] pcm = new byte[1920];
		for (int i = 0; i < pcm.Length; i++) pcm[i] = (byte)((i * 37 + 13) & 0xFF);
		host.SendAudioPcm(pcm);

		byte[] audioLenBuf = await ReadExactAsync(sAudio, 4, cts.Token);
		int audioLen = BinaryPrimitives.ReadInt32LittleEndian(audioLenBuf);
		if (audioLen != pcm.Length)
		{
			throw new Exception($"音频包长度头不匹配: {audioLen} != {pcm.Length}");
		}
		byte[] audioBody = await ReadExactAsync(sAudio, audioLen, cts.Token);
		if (!audioBody.SequenceEqual(pcm))
		{
			throw new Exception("音频通道 PCM 数据逐字节不一致");
		}

		// 4. Input 通道验证：客户端使用 LZ4 + XxHash3 编码 ObfT_3DA1 并由宿主解包派发到 IInputInjectionBackend
		ObfT_3DA1 sentInput = default;
		sentInput.ObfF_14ACC = GamepadModel.Xbox360;
		byte[] inputWire = EncodeInputPacket(sentInput);
		await sInput.WriteAsync(inputWire, cts.Token);
		await sInput.FlushAsync(cts.Token);

		ObfT_3DA1 gotInput = await receivedInput.Task.WaitAsync(TimeSpan.FromSeconds(5));
		if (gotInput.ObfF_14ACC != GamepadModel.Xbox360)
		{
			throw new Exception($"输入通道解包结果不匹配: GamepadModel={gotInput.ObfF_14ACC}");
		}
		await inputBackend.WaitAtLeastOneAsync(TimeSpan.FromSeconds(5));
	}

	private static async Task TestCredentialRotationAsync()
	{
		var options = new UnifiedHostOptions
		{
			EnableDiscovery = false,
			ControlPort = 0,
			VideoPort = 0,
			AudioPort = 0,
			InputPort = 0
		};
		await using var host = new UnifiedProtocolHost(options);
		byte[] oldKey = host.SessionAes.Key.ToArray();
		byte[] oldCid = host.ComputerInfo.ConnectionID.ToArray();
		host.RotateSessionCredentials();
		if (host.SessionAes.Key.SequenceEqual(oldKey) || host.ComputerInfo.ConnectionID.SequenceEqual(oldCid))
		{
			throw new Exception("轮换会话凭据后 Key 或 ConnectionID 未更新");
		}
	}

	/// <summary>
	/// 加载未修改客户端所使用的原厂 direct-protocol 程序集（VirtualDesktop.Net.dll + VirtualDesktop.Interfaces.dll），
	/// 与 Linux .NET 10 UnifiedProtocolHost 执行真实 UDP 38850 RSA/AES 发现互操作验证。
	/// </summary>
	private static async Task TestUnmodifiedClientDllDiscoveryAsync()
	{
		string directProtoDir = Path.GetFullPath(Path.Combine(
			AppContext.BaseDirectory,
			"..", "..", "..", "..", "..", "..",
			"virtual-desktop-client", "artifacts", "direct-protocol"));
		string netDll = Path.Combine(directProtoDir, "VirtualDesktop.Net.dll");
		string ifaceDll = Path.Combine(directProtoDir, "VirtualDesktop.Interfaces.dll");
		if (!File.Exists(netDll) || !File.Exists(ifaceDll))
		{
			throw new FileNotFoundException($"找不到未修改客户端 direct-protocol 程序集: {directProtoDir}");
		}

		const string account = "unmodified-client-interop";
		var options = new UnifiedHostOptions
		{
			EnableDiscovery = true,
			ControlPort = 0,
			VideoPort = 0,
			AudioPort = 0,
			InputPort = 0,
			Identity = new HostIdentity
			{
				Id = "LINUX-UNIFIED-INTEROP",
				Name = "Arch0-Net10-Interop",
				Description = "Verified against unmodified client VirtualDesktop.Net.dll",
				Accounts = new List<PlatformAccessToken>
				{
					new PlatformAccessToken(Platform.OculusQuest, account)
				},
				EncryptLocalTraffic = true
			}
		};

		await using var host = new UnifiedProtocolHost(options);
		await host.StartAsync();
		await Task.Delay(200);

		var alc = new AssemblyLoadContext("UnmodifiedClientDirectProtocol", isCollectible: true);
		try
		{
			alc.Resolving += (context, name) =>
			{
				string candidate = Path.Combine(directProtoDir, name.Name + ".dll");
				return File.Exists(candidate) ? context.LoadFromAssemblyPath(candidate) : null;
			};

			Assembly netAsm = alc.LoadFromAssemblyPath(netDll);
			Assembly ifaceAsm = alc.LoadFromAssemblyPath(ifaceDll);

			Type platformEnum = ifaceAsm.GetType("VirtualDesktop.Interfaces.Platform")!;
			object questPlatform = Enum.Parse(platformEnum, "OculusQuest");
			object token = Activator.CreateInstance(
				ifaceAsm.GetType("VirtualDesktop.Interfaces.PlatformAccessToken")!,
				questPlatform,
				account)!;

			Type discoveryType = netAsm.GetType("VirtualDesktop.Net.ComputerDiscoveryClient")!;
			const BindingFlags staticFlags = BindingFlags.NonPublic | BindingFlags.Static;
			FieldInfo tokenField = discoveryType.GetField("_token", staticFlags)!;
			tokenField.SetValue(null, token);
			byte[] request = (byte[])discoveryType.GetMethod("CreateBroadcastMessage", staticFlags)!.Invoke(null, null)!;
			var rsa = (RSACryptoServiceProvider)discoveryType.GetField("_rsa", staticFlags)!.GetValue(null)!;

			using var udp = new UdpClient(new IPEndPoint(IPAddress.Loopback, 0));
			await udp.SendAsync(request, request.Length, new IPEndPoint(IPAddress.Loopback, 38850));
			var resp = await udp.ReceiveAsync().WaitAsync(TimeSpan.FromSeconds(5));
			if (resp.Buffer.Length <= 128)
			{
				throw new Exception($"原厂客户端发现响应过短: {resp.Buffer.Length}");
			}

			byte[] keyIv = rsa.Decrypt(resp.Buffer.AsSpan(0, 128).ToArray(), fOAEP: true);
			using Aes aes = Aes.Create();
			aes.Padding = PaddingMode.None;
			aes.Key = keyIv.AsSpan(0, 32).ToArray();
			aes.IV = keyIv.AsSpan(32, 16).ToArray();
			using ICryptoTransform dec = aes.CreateDecryptor();

			Type aesStreamType = netAsm.GetType("VirtualDesktop.Net.AesStream")!;
			ConstructorInfo ctor = aesStreamType.GetConstructor(
				BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance,
				null,
				new[] { typeof(Stream), typeof(ICryptoTransform) },
				null)!;
			using var mem = new MemoryStream(resp.Buffer, 128, resp.Buffer.Length - 128);
			using var aesStream = (Stream)ctor.Invoke(new object[] { mem, dec });
			using var xml = XmlReader.Create(aesStream, new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null });
			var serializer = (DataContractSerializer)discoveryType.GetField("ComputerSerializer", staticFlags)!.GetValue(null)!;
			object computerObj = serializer.ReadObject(xml) ?? throw new Exception("原厂 ComputerSerializer 反序列化返回 null");

			string? name = computerObj.GetType().GetProperty("Name")?.GetValue(computerObj) as string;
			byte[]? cid = computerObj.GetType().GetProperty("ConnectionID")?.GetValue(computerObj) as byte[];
			byte[]? key = computerObj.GetType().GetProperty("Key")?.GetValue(computerObj) as byte[];
			if (name != "Arch0-Net10-Interop" || cid == null || !cid.SequenceEqual(host.ComputerInfo.ConnectionID) || key == null || !key.SequenceEqual(host.SessionAes.Key))
			{
				throw new Exception($"原厂客户端反序列化 Computer 校验失败: Name={name}");
			}
		}
		finally
		{
			alc.Unload();
		}
	}

	private static Stream WrapClientStream(NetworkStream netStream, Aes aes, bool encrypt)
	{
		if (!encrypt) return netStream;
		// 为客户端构造独立 Aes 实例（相同 Key/IV，避免与服务端共享并发）
		Aes clientAes = Aes.Create();
		clientAes.KeySize = 256;
		clientAes.Padding = PaddingMode.None;
		clientAes.Key = aes.Key;
		clientAes.IV = aes.IV;
		return new ObfT_3DC0(netStream, clientAes);
	}

	private static async Task<Computer> SendDiscoveryProbeAsync(Platform platform, string account)
	{
		using var rsa = new RSACryptoServiceProvider(1024);
		byte[] probe = BuildDiscoveryProbePacket(rsa, platform, account);

		using var udp = new UdpClient(AddressFamily.InterNetwork);
		await udp.SendAsync(probe, probe.Length, new IPEndPoint(IPAddress.Loopback, 38850));

		var result = await udp.ReceiveAsync().WaitAsync(TimeSpan.FromSeconds(5));
		byte[] buf = result.Buffer;
		if (buf.Length <= 128)
		{
			throw new Exception($"发现响应包长度不足: {buf.Length}");
		}

		byte[] encKeyIv = new byte[128];
		Buffer.BlockCopy(buf, 0, encKeyIv, 0, 128);
		byte[] keyIv = rsa.Decrypt(encKeyIv, fOAEP: true);
		if (keyIv.Length != 48)
		{
			throw new Exception($"RSA 解密 Key+IV 长度异常: {keyIv.Length}");
		}

		using Aes respAes = Aes.Create();
		respAes.Padding = PaddingMode.None;
		respAes.Key = keyIv.Take(32).ToArray();
		respAes.IV = keyIv.Skip(32).Take(16).ToArray();

		using var ms = new MemoryStream(buf, 128, buf.Length - 128, writable: false);
		using var decStream = new ObfT_3DC0(ms, respAes);
		using var plainMs = new MemoryStream();
		decStream.CopyTo(plainMs);
		byte[] plainBytes = plainMs.ToArray();
		plainMs.Position = 0;
		var dcs = new DataContractSerializer(typeof(Computer));
		try
		{
			return (Computer)(dcs.ReadObject(plainMs) ?? throw new Exception("Computer 反序列化返回 null"));
		}
		catch (Exception ex)
		{
			string preview = Encoding.UTF8.GetString(plainBytes);
			throw new Exception($"Computer 反序列化失败 (plainLen={plainBytes.Length}, xml={preview}): {ex.Message}", ex);
		}
	}

	private static async Task SendDiscoveryProbeNoWaitAsync(Platform platform, string account)
	{
		using var rsa = new RSACryptoServiceProvider(1024);
		byte[] probe = BuildDiscoveryProbePacket(rsa, platform, account);
		using var udp = new UdpClient(AddressFamily.InterNetwork);
		await udp.SendAsync(probe, probe.Length, new IPEndPoint(IPAddress.Loopback, 38850));
	}

	private static byte[] BuildDiscoveryProbePacket(RSACryptoServiceProvider rsa, Platform platform, string account)
	{
		byte[] pubXml = Encoding.ASCII.GetBytes(rsa.ToXmlString(includePrivateParameters: false));
		if (pubXml.Length != 243)
		{
			throw new Exception($"1024-bit RSA 公钥 XML 长度预期 243，实际 {pubXml.Length}");
		}
		byte[] accBytes = Encoding.UTF8.GetBytes(account);
		byte[] plain = new byte[243 + 2 + accBytes.Length];
		Buffer.BlockCopy(pubXml, 0, plain, 0, 243);
		plain[243] = 0;
		plain[244] = (byte)platform;
		Buffer.BlockCopy(accBytes, 0, plain, 245, accBytes.Length);

		using Aes aes = Aes.Create();
		aes.Key = DiscoveryAesKey;
		aes.IV = DiscoveryAesIv;
		aes.Padding = PaddingMode.None;

		using var ms = new MemoryStream();
		using (var enc = new ObfT_3DC0(ms, aes))
		{
			enc.Write(plain, 0, plain.Length);
			enc.Flush();
		}
		return ms.ToArray();
	}

	private static byte[] BuildAnnexB(params byte[][] nalus)
	{
		using var ms = new MemoryStream();
		foreach (byte[] nalu in nalus)
		{
			ms.Write(new byte[] { 0x00, 0x00, 0x01 });
			ms.Write(nalu);
		}
		return ms.ToArray();
	}

	private static byte[] BuildAvcc(params byte[][] nalus)
	{
		using var ms = new MemoryStream();
		Span<byte> lenBuf = stackalloc byte[4];
		foreach (byte[] nalu in nalus)
		{
			BinaryPrimitives.WriteInt32BigEndian(lenBuf, nalu.Length);
			ms.Write(lenBuf);
			ms.Write(nalu);
		}
		return ms.ToArray();
	}

	private static unsafe byte[] EncodeInputPacket(ObfT_3DA1 state)
	{
		ObfT_3DB4 frame = new() { ObfF_14B40 = 1234, ObfF_14B43 = state };
		int rawLen = Unsafe.SizeOf<ObfT_3DB4>();
		byte[] raw = new byte[rawLen];
		fixed (byte* pRaw = raw)
		{
			Unsafe.Copy(pRaw, ref frame);
		}
		ulong hash = XxHash3.HashToUInt64(raw, 0L);
		byte[] compressed = new byte[LZ4Codec.MaximumOutputSize(rawLen)];
		int compLen = LZ4Codec.Encode(raw, 0, rawLen, compressed, 0, compressed.Length);
		byte[] packet = new byte[12 + compLen];
		BinaryPrimitives.WriteInt32LittleEndian(packet.AsSpan(0, 4), compLen);
		BinaryPrimitives.WriteUInt64LittleEndian(packet.AsSpan(4, 8), hash);
		Buffer.BlockCopy(compressed, 0, packet, 12, compLen);
		return packet;
	}

	private static unsafe T ReadStruct<T>(ReadOnlySpan<byte> bytes) where T : unmanaged
	{
		fixed (byte* ptr = bytes)
		{
			return *(T*)ptr;
		}
	}

	private static async Task<byte[]> ReadExactAsync(Stream stream, int length, CancellationToken ct)
	{
		byte[] buf = new byte[length];
		int offset = 0;
		while (offset < length)
		{
			int n = await stream.ReadAsync(buf.AsMemory(offset, length - offset), ct);
			if (n <= 0) throw new EndOfStreamException($"读取流提前结束: offset={offset}/{length}");
			offset += n;
		}
		return buf;
	}

	private sealed class CallbackPairingBackend : IPairingPromptBackend
	{
		private readonly Func<Platform, string, Task<bool>> _cb;
		public CallbackPairingBackend(Func<Platform, string, Task<bool>> cb) => _cb = cb;
		public Task<bool> ConfirmPairingAsync(Platform platform, string accountName, CancellationToken ct) => _cb(platform, accountName);
	}

	private sealed class RecordingInputBackend : IInputInjectionBackend
	{
		private readonly TaskCompletionSource<ObfT_3DA1> _first = new TaskCompletionSource<ObfT_3DA1>(TaskCreationOptions.RunContinuationsAsynchronously);
		public ValueTask ApplyTrackingAndGamepadStateAsync(ObfT_3DA1 state, CancellationToken ct)
		{
			_first.TrySetResult(state);
			return ValueTask.CompletedTask;
		}
		public Task<ObfT_3DA1> WaitAtLeastOneAsync(TimeSpan timeout) => _first.Task.WaitAsync(timeout);
		public ValueTask InjectMouseMoveAsync(int x, int y, bool absolute, CancellationToken ct) => ValueTask.CompletedTask;
		public ValueTask InjectMouseButtonAsync(int button, bool pressed, CancellationToken ct) => ValueTask.CompletedTask;
		public ValueTask InjectKeyAsync(int keyCode, bool pressed, CancellationToken ct) => ValueTask.CompletedTask;
		public ValueTask DisposeAsync() => ValueTask.CompletedTask;
	}
}
