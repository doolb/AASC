using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading;
using Aasc.Streamer.Plugin.Sdk;
#if NETFRAMEWORK
using System.Reflection.Emit;
using System.IO.MemoryMappedFiles;
using System.Runtime.InteropServices;
using System.ServiceModel;
#endif

namespace Aasc.Streamer.Plugin.Host
{
    /// <summary>只针对已审计的原厂程序集版本；复用其 LoopbackCapture 和输入服务。</summary>
    public sealed class NativeMediaBackend : IHostMediaBackend, IHostInputFeedbackBackend, IHostNativePeerBackend, IHostAccountBackend, IHostClipboardBackend, IHostClipboardImageBackend, IHostPointerModeBackend
    {
        internal static bool IsAuditedInputServer(string hash) =>
            hash == "a988f15dad6735d1c0c61a65fe83eb8b33bedc74b24fba804e97826c8c163a9c" ||
            hash == "0f19d2a20abe608197cae60aad5224e13f8b5b77fa9cc002407d15bad75a260b";

#if NETFRAMEWORK
        public event Action? Revoked;
        private readonly object gate = new object();
        private readonly Assembly? vendor;
        private readonly VendorMetadataResolver? metadata;
        private readonly Type? hooks;
        private object? capture;
        private Action<byte[], int, int>? publish;
        private string? audioError;
        private bool serviceConnected;
        private VendorChannel? service;
        private VendorChannel? input;
        private bool inputConnected;
        private MemoryMappedFile? mapping;
        private MemoryMappedViewAccessor? view;
        private readonly System.Collections.Generic.HashSet<ushort> keys = new System.Collections.Generic.HashSet<ushort>();
        private byte[]? inputState;
        private int stateOffset, feedbackOffset, keyOffset, mouseOffset, controllerOffset, gamepadOffset, modelOffset;
        private int keySize;
        private readonly int[] keySlots = new int[8];
        private readonly System.Collections.Generic.Dictionary<int, int> offsets = new System.Collections.Generic.Dictionary<int, int>();
        private volatile NativeInputMerge? nativeInputMerge;
        private readonly FieldInfo? nativeInputHook;
        private bool disposed, touchInputEnabled;
        private volatile bool nativePeerOwned;
        private CancellationTokenSource? nativeCancellation;
        private object? codecSettings, previousCodec;
        private PropertyInfo? codecProperty;
        private readonly System.Collections.Generic.List<System.Net.Sockets.TcpListener> nativeListeners=new System.Collections.Generic.List<System.Net.Sockets.TcpListener>();

        public NativeMediaBackend()
        {
            metadata = VendorMetadataResolver.TryCreate(Assembly.GetEntryAssembly());
            if (metadata == null) { vendor = null; return; }
            vendor = metadata.Assembly;
            hooks = vendor.GetType("Aasc.Streamer.NativeMediaBridgeV1");
            NativeEncoderBridge.Install();
            if (hooks == null) return;
            hooks.GetField("ReadStandalone")!.SetValue(null, (Action<object>)ReadStandalone);
            hooks.GetField("NativeSessionStarting")!.SetValue(null, (Action)NativeStarting);
            nativeInputHook = hooks.GetField("NativeInputMerge");
            nativeInputHook?.SetValue(null, (Func<object, object>)MergeNativeInput);
        }

        private FieldInfo Field(int token) => metadata!.ResolveField(token);
        private bool NativeActive => vendor != null && (bool)Field(0x040002DA).GetValue(null);
        public HostMediaCapabilities GetCapabilities()
        {
            bool available = !disposed && hooks != null && !NativeActive;
            bool inputAvailable = available || (!disposed && hooks != null && NativeActive && nativeInputHook != null);
            bool clipboardAvailable = !disposed && hooks != null;
            return new HostMediaCapabilities { Audio = available && audioError == null, Input = inputAvailable, Gamepad = inputAvailable,
                Rumble = available, NativePeer=available, Clipboard = clipboardAvailable, ClipboardImage = clipboardAvailable, TextInput = clipboardAvailable, UnavailableReason = hooks == null ? "media_patch_required" : NativeActive ? "native_session_active" : audioError };
        }

        public bool AuthenticateAccount(string account)
        {
            if (disposed || vendor == null || string.IsNullOrWhiteSpace(account)) return false;
            try
            {
                object? settings = vendor.GetType("VirtualDesktop.Streamer.StreamerSettings", false)
                    ?.GetProperty("Default", BindingFlags.Public | BindingFlags.Static | BindingFlags.FlattenHierarchy)
                    ?.GetValue(null);
                object? accounts = settings?.GetType().GetProperty("Accounts", BindingFlags.Public | BindingFlags.Instance)?.GetValue(settings);
                if (accounts == null) return false;
                FieldInfo? mapField = accounts.GetType().GetFields(BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic)
                    .FirstOrDefault(field => typeof(System.Collections.IDictionary).IsAssignableFrom(field.FieldType));
                if (!(mapField?.GetValue(accounts) is System.Collections.IDictionary map)) return false;
                foreach (object? entry in map.Values)
                {
                    if (!(entry is System.Collections.IEnumerable items)) continue;
                    foreach (object? value in items)
                    {
                        if (value is string id && !string.IsNullOrWhiteSpace(id) && string.Equals(id, account, StringComparison.OrdinalIgnoreCase))
                            return true;
                    }
                }
                return false;
            }
            catch (Exception) { return false; }
        }

        public HostClipboardSnapshot? GetClipboardText()
        {
            lock (gate) { if (disposed || hooks == null) throw new InvalidOperationException("当前 EXE 缺少已验证的媒体挂钩"); }
            return Win32TextClipboard.GetText();
        }

        public void SetClipboardText(string text)
        {
            lock (gate) { if (disposed || hooks == null) throw new InvalidOperationException("当前 EXE 缺少已验证的媒体挂钩"); }
            Win32TextClipboard.SetText(text);
        }

        public HostClipboardSnapshot? ReadClipboardChange(long lastSequence)
        {
            lock (gate) { if (disposed || hooks == null) return null; }
            return Win32TextClipboard.ReadChange(lastSequence);
        }

        public HostClipboardSnapshot? GetClipboardImage()
        {
            lock (gate) { if (disposed || hooks == null) throw new InvalidOperationException("当前 EXE 缺少已验证的媒体挂钩"); }
            return Win32TextClipboard.GetImage();
        }

        public void SetClipboardImage(byte[] pngBytes)
        {
            lock (gate) { if (disposed || hooks == null) throw new InvalidOperationException("当前 EXE 缺少已验证的媒体挂钩"); }
            Win32TextClipboard.SetImage(pngBytes);
        }

        public HostClipboardSnapshot? ReadClipboardAnyChange(long lastSequence)
        {
            lock (gate) { if (disposed || hooks == null) return null; }
            return Win32TextClipboard.ReadAnyChange(lastSequence);
        }

        private void NativeStage(string message) {
            try { var root=Environment.GetEnvironmentVariable("VD_PLUGIN_HOME")??Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AASC","VirtualDesktopStreamer");var folder=Path.Combine(root,"logs");Directory.CreateDirectory(folder);var path=Path.Combine(folder,"native-peer-stages.log");if(File.Exists(path)&&new FileInfo(path).Length>32768)File.WriteAllText(path,"");File.AppendAllText(path,DateTime.UtcNow.ToString("o")+" "+message+Environment.NewLine); } catch(Exception){}
        }
        private object? MessageClient() => vendor!.GetType("VirtualDesktop.Streamer.ConnectionManager",true).GetMethods(BindingFlags.Public|BindingFlags.Static).Single(method=>method.ReturnType.FullName=="VirtualDesktop.Net.NetMessagingClient"&&method.GetParameters().Length==0).Invoke(null,null);
        private static int PeerStatus(object peer) {
            var field=peer.GetType().BaseType!.GetFields(BindingFlags.Instance|BindingFlags.NonPublic).Single(value=>value.FieldType.IsEnum);
            return Convert.ToInt32(field.GetValue(peer));
        }
        public HostNativePeer StartNativePeer(bool requireH264 = false) {
            lock(gate) {
                NativeStage("begin");CheckAvailable();
                var messaging=MessageClient()!;NativeStage("message-state="+PeerStatus(messaging));
                if(PeerStatus(messaging)!=0)throw new InvalidOperationException("宿主原协议正在连接或已被占用");
                var local=metadata!.GetTypeByOriginalName("\u008c.\u0001");
                var aes=(System.Security.Cryptography.Aes)local.GetFields(BindingFlags.NonPublic|BindingFlags.Static).Single(field=>field.FieldType==typeof(System.Security.Cryptography.Aes)).GetValue(null);
                var computer=local.GetFields(BindingFlags.NonPublic|BindingFlags.Static).Single(field=>field.FieldType.Name=="Computer").GetValue(null);
                bool encrypted=(bool)computer.GetType().GetProperty("EncryptLocalTraffic")!.GetValue(computer);
                var marker=local.GetMethods(BindingFlags.NonPublic|BindingFlags.Static).Single(method=>method.GetParameters().Length==1&&method.GetParameters()[0].ParameterType==typeof(bool));
                var pauseName=metadata.ResolveMethodName(local,"\u0001");
                var pause=local.GetMethods(BindingFlags.Public|BindingFlags.Static).Single(method=>method.Name==pauseName&&method.ReturnType==typeof(void)&&method.GetParameters().Length==0);
                nativePeerOwned=true;
                var lifetime=nativeCancellation=new CancellationTokenSource();
                try {
                    if(requireH264) {
                        // 网页会话租用宿主原 H264 编码器，结束后恢复用户原来的选择。
                        codecSettings=vendor.GetType("VirtualDesktop.Streamer.StreamerSettings",true).GetProperty("Default",BindingFlags.Public|BindingFlags.Static|BindingFlags.FlattenHierarchy)!.GetValue(null);
                        codecProperty=codecSettings.GetType().GetProperty("PreferredCodec")!;
                        previousCodec=codecProperty.GetValue(codecSettings);
                        codecProperty.SetValue(codecSettings,Enum.Parse(codecProperty.PropertyType,"H264"));
                    }
                    NativeStage("pause-discovery");pause.Invoke(null,null);marker.Invoke(null,new object[]{true});
                    var slotTypes=new[]{
                        vendor.GetType("VirtualDesktop.Net.NetMessagingClient",true)!,
                        metadata.GetTypeByOriginalName("\u0082\u0002.\u0003"),
                        metadata.GetTypeByOriginalName("\u008c.\u0005"),
                        metadata.GetTypeByOriginalName("\u001f.\u0005")
                    };
                    var slots=new object[4];var listeners=new System.Net.Sockets.TcpListener[4];var ports=new int[4];
                    var manager=vendor.GetType("VirtualDesktop.Streamer.ConnectionManager",true);
                    for(int index=0;index<4;index++) {
                        Type targetType=slotTypes[index];slots[index]=manager.GetMethods(BindingFlags.Public|BindingFlags.Static).Single(method=>method.ReturnType==targetType&&method.GetParameters().Length==0).Invoke(null,null);
                        var listener=new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback,0);listener.Start();nativeListeners.Add(listener);listeners[index]=listener;ports[index]=((System.Net.IPEndPoint)listener.LocalEndpoint).Port;
                    }
                    var task=System.Threading.Tasks.Task.Run(async()=>{
                        for(int index=0;index<4;index++) {
                            NativeStage("accept-begin="+index);
                            var accepted=await listeners[index].AcceptTcpClientAsync().ConfigureAwait(false);
                            if(lifetime.IsCancellationRequested){accepted.Close();return;}accepted.NoDelay=true;
                            var channel=slots[index];var baseType=channel.GetType().BaseType!;
                            var fields=baseType.GetFields(BindingFlags.Instance|BindingFlags.NonPublic);
                            var clientField=fields.Single(field=>field.FieldType==typeof(System.Net.Sockets.TcpClient));
                            var old=(System.Net.Sockets.TcpClient?)clientField.GetValue(channel);old?.Close();clientField.SetValue(channel,accepted);
                            System.IO.Stream stream=accepted.GetStream();
                            if(index==0||encrypted) {
                                var streamType=metadata.GetTypeByOriginalName("\u0094\u0002.\u0002");
                                var create=streamType.GetConstructor(BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic,null,new[]{typeof(System.IO.Stream),typeof(System.Security.Cryptography.Aes)},null)!;
                                stream=(System.IO.Stream)create.Invoke(new object[]{stream,aes});
                            }
                            fields.Single(field=>field.FieldType==typeof(System.IO.Stream)).SetValue(channel,stream);
                            var status=fields.Single(field=>field.FieldType.IsEnum);
                            var setter=baseType.GetMethods(BindingFlags.Instance|BindingFlags.Public|BindingFlags.NonPublic).Single(method=>method.ReturnType==typeof(void)&&method.GetParameters().Length==1&&method.GetParameters()[0].ParameterType==status.FieldType);
                            setter.Invoke(channel,new[]{Enum.ToObject(status.FieldType,4)});
                            listeners[index].Stop();NativeStage("accept-done="+index);
                        }
                        var mobile=vendor.GetType("VirtualDesktop.Mobile.SharedMobileSettings",true).GetProperty("Default",BindingFlags.Public|BindingFlags.Static|BindingFlags.FlattenHierarchy)!.GetValue(null);
                        await ((System.Threading.Tasks.Task)mobile.GetType().GetMethod("GetMeasuredBandwidthAsync")!.Invoke(mobile,null)).ConfigureAwait(false);
                        if(lifetime.IsCancellationRequested)return;
                        var settings=vendor.GetType("VirtualDesktop.Streamer.DynamicSettings",true).GetProperty("Default",BindingFlags.Public|BindingFlags.Static|BindingFlags.FlattenHierarchy)!.GetValue(null);
                        settings.GetType().GetProperty("IsConnected")!.SetValue(settings,true);NativeStage("activated");
                    });
                    _=task.ContinueWith(done=>{
                        if(!lifetime.IsCancellationRequested)try{marker.Invoke(null,new object[]{false});}catch(Exception){}
                        if(!done.IsFaulted)return;
                        try {
                            var root=Environment.GetEnvironmentVariable("VD_PLUGIN_HOME")??Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AASC","VirtualDesktopStreamer");
                            var directory=Path.Combine(root,"logs");Directory.CreateDirectory(directory);
                            File.WriteAllText(Path.Combine(directory,"native-peer-error.log"),done.Exception!.GetBaseException().ToString());
                        }catch(Exception){}
                    },System.Threading.Tasks.TaskScheduler.Default);
                    if(task.IsFaulted)task.GetAwaiter().GetResult();
                    return new HostNativePeer{Key=(byte[])aes.Key.Clone(),IV=(byte[])aes.IV.Clone(),Encrypted=encrypted,Ports=ports};
                }catch{RestoreCodec();nativePeerOwned=false;foreach(var listener in nativeListeners)try{listener.Stop();}catch(Exception){}nativeListeners.Clear();throw;}
            }
        }
        private void RestoreCodec() {
            if(codecSettings==null||codecProperty==null)return;
            try { codecProperty.SetValue(codecSettings,previousCodec); }
            finally { codecSettings=previousCodec=null;codecProperty=null; }
        }
        public void StopNativePeer() {
            bool disconnected;
            lock(gate) {
                if(!nativePeerOwned)return;
                nativePeerOwned=false;nativeCancellation?.Cancel();nativeCancellation=null;
                foreach(var listener in nativeListeners)try{listener.Stop();}catch(Exception){}
                nativeListeners.Clear();
                var messaging=MessageClient();disconnected=messaging==null||PeerStatus(messaging)==0;
                if(!disconnected) {
                    var socketField=messaging!.GetType().BaseType!.GetFields(BindingFlags.NonPublic|BindingFlags.Instance).Single(field=>field.FieldType==typeof(System.Net.Sockets.TcpClient));
                    var socket=(System.Net.Sockets.TcpClient?)socketField.GetValue(messaging);
                    System.Net.IPEndPoint? remote=null;try{remote=socket?.Client.RemoteEndPoint as System.Net.IPEndPoint;}catch(System.Net.Sockets.SocketException){}
                    if(remote!=null&&!System.Net.IPAddress.IsLoopback(remote.Address)){RestoreCodec();return;}
                }
            }
            // 原断线回调需要访问后端，等待原任务时不能持有媒体锁。
            var manager=vendor!.GetType("VirtualDesktop.Streamer.ConnectionManager",true);
            try {
                string name=metadata!.ResolveMethodName(manager,disconnected?"\u0002":"\u0001");
                var method=manager.GetMethods(BindingFlags.Public|BindingFlags.Static).Single(candidate=>candidate.Name==name&&candidate.ReturnType==typeof(System.Threading.Tasks.Task)&&candidate.GetParameters().Length==0);
                var task=(System.Threading.Tasks.Task)method.Invoke(null,null);
                if(!task.Wait(10000))throw new TimeoutException("原厂会话清理超时");
                task.GetAwaiter().GetResult();
            } finally { lock(gate)RestoreCodec(); }
        }
        private void CheckAvailable()
        {
            if (disposed || hooks == null) throw new InvalidOperationException("当前 EXE 缺少已验证的媒体挂钩");
            if (NativeActive) throw new InvalidOperationException("原生完整连接正在使用宿主媒体能力");
        }
        private void EnsureService()
        {
            if (serviceConnected) return;
            service = new VendorChannel(vendor!, "IServiceManager");
            try { service.Call("Connect", Process.GetCurrentProcess().Id); serviceConnected = true; }
            catch { service.Dispose(); service = null; throw; }
        }
        private void ReleaseServiceIfIdle()
        {
            if (capture != null || input != null || !serviceConnected) return;
            try { service!.Call("Disconnect", Process.GetCurrentProcess().Id); }
            finally { serviceConnected = false; service?.Dispose(); service = null; }
        }
        public void StartAudio(Action<byte[], int, int> sink)
        {
            object current;
            lock (gate)
            {
                CheckAvailable();
                if (capture != null) return;
                audioError = null;
                EnsureService();
                publish = sink;
                try
                {
                    // 只创建音频对象，不调用原 StreamerManager 的桌面/编码器启动循环。
                    Type type = vendor!.GetType("VirtualDesktop.Streamer.LoopbackCapture", true);
                    current = capture = type.GetConstructors(BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance).Single().Invoke(new object?[] { null });
                }
                catch { publish = null; ReleaseServiceIfIdle(); throw; }
            }
            try
            {
                Stopwatch timeout = Stopwatch.StartNew();
                while (Field(0x04000105).GetValue(current) == null)
                {
                    if (timeout.ElapsedMilliseconds > 6000 || !((Thread)Field(0x040000FC).GetValue(current)).IsAlive)
                        throw new InvalidOperationException("原厂音频采集未就绪，请检查音频设备与宿主音频设置");
                    Thread.Sleep(25);
                }
                object source = Field(0x04000105).GetValue(current);
                object format = source.GetType().GetProperty("WaveFormat")!.GetValue(source);
                int Get(string name) => Convert.ToInt32(format.GetType().GetProperty(name)!.GetValue(format));
                if (Get("SampleRate") != 48000 || Get("Channels") != 2 || Get("BitsPerSample") != 16) throw new InvalidDataException("厂商音频格式与已审计链不一致");
            }
            catch { StopAudio(); throw; }
        }
        private void ReadStandalone(object owner)
        {
            try
            {
                object? source = Field(0x04000105).GetValue(owner);
                Action<byte[], int, int>? sink = publish;
                if (source == null || sink == null) return;
                MethodInfo read = source.GetType().GetMethod("Read", new[] { typeof(byte[]), typeof(int), typeof(int) })!;
                byte[] buffer = new byte[4096];
                int count;
                while ((count = (int)read.Invoke(source, new object[] { buffer, 0, buffer.Length })) > 0) sink(buffer, 0, count);
            }
            catch (Exception ex) { audioError = "native_audio_" + ex.GetType().Name; }
        }
        public void StopAudio()
        {
            object? previous;
            lock (gate) { publish = null; previous = capture; }
            if (previous == null) return;
            try
            {
                // 等待原对象完成自己的设备、静音和事件清理，再归还服务连接。
                Thread thread = (Thread)Field(0x040000FC).GetValue(previous);
                Stopwatch ready = Stopwatch.StartNew();
                while (thread.IsAlive && Field(0x040000FD).GetValue(previous) == null && ready.ElapsedMilliseconds < 2000) Thread.Sleep(10);
                ((IDisposable)previous).Dispose();
                if (thread != Thread.CurrentThread && !thread.Join(5000)) throw new TimeoutException("宿主音频线程未退出");
                using (VendorChannel audio = new VendorChannel(vendor!, "IAudioService")) audio.Call("RestoreDefaultAudioDeviceRender", Process.GetCurrentProcess().Id);
            }
            finally
            {
                lock (gate)
                {
                    if (!((Thread)Field(0x040000FC).GetValue(previous)).IsAlive) capture = null;
                    audioError = null;
                    ReleaseServiceIfIdle();
                }
            }
        }
        private void NativeStarting()
        {
            // 原厂 IServiceManager.Connect 之前执行，清理同 PID 的插件连接，避免误断开原生服务。
            Revoked?.Invoke();
        }

        private object MergeNativeInput(object state) => nativeInputMerge?.Apply(state) ?? state;

        public void SendInput(HostInputCommand command)
        {
            if (command.Kind == HostInputKind.TextInput)
            {
                lock (gate)
                {
                    if (disposed || hooks == null) throw new InvalidOperationException("当前 EXE 缺少已验证的媒体挂钩");
                    if (string.IsNullOrEmpty(command.Text)) throw new ArgumentException("文本输入不能为空");
                }
                try
                {
                    Win32TextClipboard.SendUnicodeText(command.Text!);
                }
                catch (System.ComponentModel.Win32Exception)
                {
                    // 普通权限宿主向管理员窗口调用 SendInput 会触发 UIPI 拦截，回退至 SYSTEM 级共享输入注入 Ctrl+V。
                    PasteUnicodeTextViaInputInjection(command.Text!);
                }
                return;
            }
            lock (gate)
            {
                bool native = NativeActive;
                if (native)
                {
                    if (nativeInputHook == null) throw new InvalidOperationException("原协议输入合并挂钩未安装");
                    EnsureNativeInput();
                }
                else
                {
                    if (nativeInputMerge != null) { nativeInputMerge.Clear(); nativeInputMerge = null; inputState = null; keys.Clear(); }
                    CheckAvailable();
                    EnsureInput();
                }
                int pressedSlotOffset = -1;
                switch (command.Kind)
                {
                    case HostInputKind.KeyDown:
                    case HostInputKind.KeyUp:
                        ushort scan = ToExtendedScanCode(command.Code, (ushort)MapVirtualKey((uint)command.Code, 4));
                        if (scan == 0) throw new ArgumentException("该键没有有效扫描码");
                        if (command.Kind == HostInputKind.KeyDown && keys.Count >= 8 && !keys.Contains(scan)) throw new InvalidOperationException("最多同时按下八个按键");
                        if (command.Kind == HostInputKind.KeyDown) keys.Add(scan); else keys.Remove(scan);
                        Array.Clear(inputState!, keyOffset, keySize);
                        int index = 0;
                        foreach (ushort key in keys)
                        {
                            int slotOffset = keyOffset + keySlots[index];
                            Put(slotOffset, BitConverter.GetBytes(key));
                            // KeyDown 为本次目标扫描码写入 Down|Pressed(3) 以支持长按连发，其余保持 Down(1)。
                            bool isPressed = command.Kind == HostInputKind.KeyDown && key == scan;
                            inputState![slotOffset + 2] = (byte)(isPressed ? 3 : 1);
                            if (isPressed) pressedSlotOffset = slotOffset;
                            index++;
                        }
                        break;
                    case HostInputKind.MouseMove:
                        if (command.VirtualDesktop)
                        {
                            // 仍使用原宿主 Win32 输入包装；增加虚拟桌面标志以覆盖副屏与负坐标布局。
                            inputState![controllerOffset + Offset(0x04014ABD)] = 0;
                            inputState[mouseOffset] = 1;
                            Put(mouseOffset + Offset(0x04014ADD), BitConverter.GetBytes(0f));
                            Put(mouseOffset + Offset(0x04014ADE), BitConverter.GetBytes(0f));
                            if (native) nativeInputMerge!.Publish(inputState, true); else view!.WriteArray(stateOffset,inputState,0,inputState.Length);
                            VendorMouse(0x8001 | 0x4000, (int)(command.X * 65535), (int)(command.Y * 65535));
                            return;
                        }
                        inputState![controllerOffset + Offset(0x04014ABD)] = 1;
                        inputState![mouseOffset] = 1;
                        Put(mouseOffset + Offset(0x04014ADD), BitConverter.GetBytes(command.X * Math.Max(1, GetSystemMetrics(0) - 1)));
                        Put(mouseOffset + Offset(0x04014ADE), BitConverter.GetBytes(command.Y * Math.Max(1, GetSystemMetrics(1) - 1)));
                        break;
                    case HostInputKind.MouseRelative:
                        inputState![controllerOffset + Offset(0x04014ABD)] = 0;
                        inputState[mouseOffset] = 1;
                        Put(mouseOffset + Offset(0x04014ADD), BitConverter.GetBytes(0f));
                        Put(mouseOffset + Offset(0x04014ADE), BitConverter.GetBytes(0f));
                        break;
                    case HostInputKind.MouseDown:
                    case HostInputKind.MouseUp:
                        inputState![mouseOffset] = 1;
                        int button = new[] { 0, 1, 3, 2, 4, 5 }[command.Code];
                        inputState[mouseOffset + button] = (byte)(command.Kind == HostInputKind.MouseDown ? 1 : 0);
                        break;
                    case HostInputKind.Scroll:
                        if (native) { using (var channel = new VendorChannel(vendor!, "IInputInjection")) channel.Call("InjectScrollInput", (int)command.X, (int)command.Y); }
                        else input!.Call("InjectScrollInput", (int)command.X, (int)command.Y);
                        return;
                    case HostInputKind.Gamepad:
                        Put(gamepadOffset, BitConverter.GetBytes((ushort)command.Buttons));
                        inputState![gamepadOffset + Offset(0x04014ABF)] = (byte)command.LeftTrigger;
                        inputState[gamepadOffset + Offset(0x04014AC0)] = (byte)command.RightTrigger;
                        int[] axes = { command.LeftX, command.LeftY, command.RightX, command.RightY };
                        for (int axis = 0; axis < axes.Length; axis++) Put(gamepadOffset + Offset(0x04014AC1 + axis), BitConverter.GetBytes((short)axes[axis]));
                        inputState[gamepadOffset + Offset(0x04014AC5)] = 1;
                        break;
                }
                // 原厂服务按共享快照处理按键、鼠标与手柄；原子性边界是单控制租约。
                if (native)
                {
                    try { nativeInputMerge!.Publish(inputState!, command.Kind == HostInputKind.MouseMove || command.Kind == HostInputKind.MouseDown || command.Kind == HostInputKind.MouseUp); }
                    catch { nativeInputMerge!.Clear(); inputState = null; keys.Clear(); nativeInputMerge = null; throw; }
                }
                else view!.WriteArray(stateOffset, inputState!, 0, inputState!.Length);
                if (pressedSlotOffset >= 0 && inputState != null) inputState[pressedSlotOffset + 2] = 1;
                Thread.MemoryBarrier();
                if(command.Kind==HostInputKind.MouseRelative) VendorMouse(1,(int)command.X,(int)command.Y);
                if (inputState![controllerOffset + Offset(0x04014ABD)] == 0)
                {
                    // 相对移动通过原厂包装执行一次，共享状态只保留按钮，避免轮询或下一条按键重放位移。
                    Put(mouseOffset + Offset(0x04014ADD), BitConverter.GetBytes(0f));
                    Put(mouseOffset + Offset(0x04014ADE), BitConverter.GetBytes(0f));
                }
            }
        }
        public bool GetTouchInputEnabled() { lock (gate) return touchInputEnabled; }
        public bool SetTouchInputEnabled(bool enabled)
        {
            lock (gate)
            {
                touchInputEnabled = enabled;
                if (vendor == null) return touchInputEnabled;
                try
                {
                    Type? settingsType = vendor.GetType("VirtualDesktop.Streamer.StreamerSettings", false);
                    object? settings = settingsType?.GetProperty("Default", BindingFlags.Public | BindingFlags.Static | BindingFlags.FlattenHierarchy)?.GetValue(null, null);
                    settingsType?.GetProperty("UseTouchInput", BindingFlags.Public | BindingFlags.Instance)?.SetValue(settings, enabled, null);
                }
                catch (Exception) { }
                try
                {
                    if (input != null) input.Call("UseTouchInput", enabled);
                    else if (NativeActive) { using (var channel = new VendorChannel(vendor, "IInputInjection")) channel.Call("UseTouchInput", enabled); }
                }
                catch (Exception) { }
                return touchInputEnabled;
            }
        }
        private static ushort ToExtendedScanCode(int virtualKey, ushort scan)
        {
            if (scan == 0 || (scan & 0xFF00) != 0) return scan;
            // Win32 MapVirtualKey(vk, 4) 对方向键/导航键返回小键盘扫描码，需补齐 0xE000 扩展前缀。
            bool extended = (virtualKey >= 0x21 && virtualKey <= 0x28) || virtualKey == 0x2D || virtualKey == 0x2E ||
                            (virtualKey >= 0x5B && virtualKey <= 0x5D) || virtualKey == 0x6F || virtualKey == 0xA3 || virtualKey == 0xA5;
            return extended ? (ushort)(scan | 0xE000) : scan;
        }
        private void PasteUnicodeTextViaInputInjection(string text)
        {
            HostClipboardSnapshot? previous = null;
            try { previous = Win32TextClipboard.GetText(); } catch (Exception) { }
            Win32TextClipboard.SetText(text);
            const int VkLeftControl = 0xA2;
            const int VkV = 0x56;
            bool ctrlDown = false, vDown = false;
            try
            {
                SendInput(new HostInputCommand { Kind = HostInputKind.KeyDown, Code = VkLeftControl });
                ctrlDown = true;
                SendInput(new HostInputCommand { Kind = HostInputKind.KeyDown, Code = VkV });
                vDown = true;
                Thread.Sleep(40);
            }
            finally
            {
                if (vDown) try { SendInput(new HostInputCommand { Kind = HostInputKind.KeyUp, Code = VkV }); } catch (Exception) { }
                if (ctrlDown) try { SendInput(new HostInputCommand { Kind = HostInputKind.KeyUp, Code = VkLeftControl }); } catch (Exception) { }
                if (!string.IsNullOrEmpty(previous?.Text) && previous!.Text != text)
                {
                    Thread.Sleep(80);
                    try { Win32TextClipboard.SetText(previous.Text); } catch (Exception) { }
                }
            }
        }
        private void VendorMouse(int flags, int x, int y)
        {
            MethodInfo method = vendor!.GetType("VirtualDesktop.Win32.User32", true).GetMethods(BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic)
                .Single(candidate => candidate.GetParameters().Length == 5 && candidate.GetParameters()[0].ParameterType.IsEnum && candidate.GetParameters().Skip(1).All(value => value.ParameterType == typeof(int)));
            method.Invoke(null, new[] { Enum.ToObject(method.GetParameters()[0].ParameterType, flags), (object)x, y, 0, 0 });
        }
        public HostGamepadFeedback? ReadInputFeedback()
        {
            lock (gate)
            {
                if (view == null || !inputConnected || NativeActive) return null;
                byte left = view.ReadByte(feedbackOffset + Offset(0x04014A90));
                byte right = view.ReadByte(feedbackOffset + Offset(0x04014A91));
                if (left == 0 && right == 0) return null;
                // 与原 DesktopStreamer 一致，读取后消费反馈；客户端按帧脉冲播放并设置过期归零。
                view.Write(feedbackOffset + Offset(0x04014A90), (byte)0);
                view.Write(feedbackOffset + Offset(0x04014A91), (byte)0);
                return new HostGamepadFeedback { LeftMotor = left / 255f, RightMotor = right / 255f, TimestampUtcTicks = DateTime.UtcNow.Ticks };
            }
        }
        private void Put(int offset, byte[] bytes) => Buffer.BlockCopy(bytes, 0, inputState!, offset, bytes.Length);
        private int Offset(int token)
        {
            if (offsets.TryGetValue(token, out int cached)) return cached;
            FieldInfo field = Field(token);
            DynamicMethod method = new DynamicMethod("AascFieldOffset", typeof(int), Type.EmptyTypes, typeof(NativeMediaBackend).Module, true);
            ILGenerator il = method.GetILGenerator();
            LocalBuilder local = il.DeclareLocal(field.DeclaringType!);
            il.Emit(OpCodes.Ldloca, local); il.Emit(OpCodes.Ldflda, field); il.Emit(OpCodes.Conv_I);
            il.Emit(OpCodes.Ldloca, local); il.Emit(OpCodes.Conv_I); il.Emit(OpCodes.Sub); il.Emit(OpCodes.Conv_I4); il.Emit(OpCodes.Ret);
            int result = ((Func<int>)method.CreateDelegate(typeof(Func<int>)))();
            offsets.Add(token, result);
            return result;
        }
        private int SizeOf(Type type)
        {
            DynamicMethod method = new DynamicMethod("AascManagedSize", typeof(int), Type.EmptyTypes, typeof(NativeMediaBackend).Module, true);
            ILGenerator il = method.GetILGenerator(); il.Emit(OpCodes.Sizeof, type); il.Emit(OpCodes.Ret);
            return ((Func<int>)method.CreateDelegate(typeof(Func<int>)))();
        }
        private void EnsureInput()
        {
            if (input != null) return;
            EnsureService();
            try
            {
                // 服务端是另一套独立安装的原厂二进制；共享内存布局也必须限定到实测版本。
                string serverPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Virtual Desktop", "VirtualDesktop.Server.exe");
                if (!File.Exists(serverPath) || !IsAuditedInputServer(Storage.Hash(File.ReadAllBytes(serverPath))))
                    throw new InvalidDataException("原厂输入服务版本不在已审计范围");
                input = new VendorChannel(vendor!, "IInputInjection");
                input.Call("Connect", false);
                inputConnected = true;
                input.Call("UseGamepadEmulation", true);
                try { input.Call("UseTouchInput", touchInputEnabled); } catch (Exception) { }
                int recordSize = InitializeInputLayout();
                int stateSize = SizeOf(metadata!.ResolveType(0x02003DA1));
                InitializeInputState(stateSize);
                mapping = MemoryMappedFile.OpenExisting("VirtualDesktop.InputInjection", MemoryMappedFileRights.ReadWrite);
                view = mapping.CreateViewAccessor(0, recordSize, MemoryMappedFileAccess.ReadWrite);
                view.WriteArray(stateOffset, inputState, 0, inputState!.Length);
            }
            catch { try { ReleaseInput(); } catch (Exception) { } throw; }
        }

        private int InitializeInputLayout()
        {
                int stateSize = SizeOf(metadata!.ResolveType(0x02003DA1));
                int recordSize = SizeOf(metadata.ResolveType(0x02003D9D));
                stateOffset = Offset(0x04014AA8);
                feedbackOffset = Offset(0x04014AA9);
                if (stateOffset < 0 || stateOffset + stateSize > recordSize) throw new InvalidDataException("共享状态块偏移异常");
                if (feedbackOffset < 0 || feedbackOffset + 2 > recordSize || feedbackOffset < stateOffset + stateSize && feedbackOffset + 2 > stateOffset)
                    throw new InvalidDataException("共享反馈块偏移异常");
                if (stateSize < 80 || stateSize > 512 || recordSize < stateSize || recordSize > 1024) throw new InvalidDataException("原厂共享状态布局异常");
                keyOffset = Offset(0x04014AC8); mouseOffset = Offset(0x04014AC9); gamepadOffset = Offset(0x04014ACA); controllerOffset = Offset(0x04014ACB); modelOffset = Offset(0x04014ACC);
                keySize = SizeOf(Field(0x04014AC8).FieldType);
                for (int index = 0; index < keySlots.Length; index++) keySlots[index] = Offset(0x04014ACD + index);
                if (keySize < 24 || keySize > 32 || keyOffset + keySize > mouseOffset || keySlots.Where((offset, index) => offset != index * 3).Any() ||
                    Offset(0x04014AD5) != 0 || Offset(0x04014AD6) != 2 || Enum.GetUnderlyingType(Field(0x04014AD6).FieldType) != typeof(byte))
                    throw new InvalidDataException("键盘布局异常，实际大小 " + keySize);
                return recordSize;
        }

        private void InitializeInputState(int stateSize)
        {
                inputState = new byte[stateSize];
                inputState[controllerOffset + Offset(0x04014ABD)] = 1; // 原厂绝对鼠标模式；服务端接受主屏像素，再缩放为 Win32 绝对坐标。
                inputState[modelOffset] = Convert.ToByte(Enum.Parse(Field(0x04014ACC).FieldType, "Xbox360"));
                if (GetCursorPos(out CursorPoint cursor))
                {
                    Put(mouseOffset + Offset(0x04014ADD), BitConverter.GetBytes((float)Math.Max(0, Math.Min(GetSystemMetrics(0) - 1, cursor.X))));
                    Put(mouseOffset + Offset(0x04014ADE), BitConverter.GetBytes((float)Math.Max(0, Math.Min(GetSystemMetrics(1) - 1, cursor.Y))));
                }
        }

        private void EnsureNativeInput()
        {
            if (nativeInputMerge != null) return;
            InitializeInputLayout();
            int size = SizeOf(metadata!.ResolveType(0x02003DA1));
            InitializeInputState(size);
            nativeInputMerge = new NativeInputMerge(new NativeInputLayout {
                Size = size, Keyboard = keyOffset, Keys = (int[])keySlots.Clone(), Mouse = mouseOffset,
                MouseX = mouseOffset + Offset(0x04014ADD), MouseY = mouseOffset + Offset(0x04014ADE),
                ControllerMode = controllerOffset + Offset(0x04014ABD), Gamepad = gamepadOffset,
                TriggerLeft = gamepadOffset + Offset(0x04014ABF), TriggerRight = gamepadOffset + Offset(0x04014AC0),
                GamepadActive = gamepadOffset + Offset(0x04014AC5),
                Axes = Enumerable.Range(0, 4).Select(index => gamepadOffset + Offset(0x04014AC1 + index)).ToArray()
            });
        }
        public void ReleaseInput()
        {
            lock (gate)
            {
                if (nativeInputMerge != null)
                {
                    var previous = nativeInputMerge;
                    try { if (NativeActive && inputState != null) previous.Publish(new byte[inputState.Length], false); }
                    finally { previous.Clear(); nativeInputMerge = null; inputState = null; keys.Clear(); }
                    return;
                }
                if (input == null) return;
                try
                {
                    if (inputState != null && view != null) { Array.Clear(inputState, 0, inputState.Length); view.WriteArray(stateOffset, inputState, 0, inputState.Length); }
                    if (inputConnected)
                    {
                        try { input.Call("ReleaseInput"); }
                        finally { input.Call("Disconnect"); }
                    }
                }
                finally
                {
                    view?.Dispose(); view = null; mapping?.Dispose(); mapping = null; input.Dispose(); input = null;
                    inputState = null; inputConnected = false; keys.Clear(); ReleaseServiceIfIdle();
                }
            }
        }
        [DllImport("user32.dll")] private static extern uint MapVirtualKey(uint code, uint mapType);
        [StructLayout(LayoutKind.Sequential)] private struct CursorPoint { public int X; public int Y; }
        [DllImport("user32.dll")] private static extern bool GetCursorPos(out CursorPoint point);
        [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);
        public void Dispose()
        {
            try { StopAudio(); } finally { try { ReleaseInput(); } finally { disposed = true; nativeInputHook?.SetValue(null, null); if (hooks != null) { hooks.GetField("ReadStandalone")!.SetValue(null, null); hooks.GetField("NativeSessionStarting")!.SetValue(null, null); } } }
        }

        /// <summary>直接使用厂商程序集中的服务契约，避免复制同名契约造成 WCF Action 不一致。</summary>
        private sealed class VendorChannel : IDisposable
        {
            private readonly Type contract;
            private readonly object factory;
            private object channel;
            public VendorChannel(Assembly vendorAssembly, string name)
            {
                contract = vendorAssembly.GetType("VirtualDesktop.Interfaces." + name, true);
                NetNamedPipeBinding binding = new NetNamedPipeBinding(NetNamedPipeSecurityMode.None) { OpenTimeout = TimeSpan.FromSeconds(1), SendTimeout = TimeSpan.FromSeconds(5), CloseTimeout = TimeSpan.FromSeconds(2) };
                factory = Activator.CreateInstance(typeof(ChannelFactory<>).MakeGenericType(contract), binding, new EndpointAddress("net.pipe://localhost/VirtualDesktop/" + name));
                channel = factory.GetType().GetMethod("CreateChannel", Type.EmptyTypes)!.Invoke(factory, null);
            }
            public void Call(string name, params object[] args)
            {
                Stopwatch budget = Stopwatch.StartNew();
                for (int attempt = 0; ; attempt++)
                {
                    try { contract.GetMethod(name)!.Invoke(channel, args); return; }
                    catch (TargetInvocationException ex) when (ex.InnerException is EndpointNotFoundException && attempt < 19 && budget.ElapsedMilliseconds < 5000)
                    {
                        // 端点不存在时请求尚未送达，才可以安全重试带引用计数的 Connect。
                        ((ICommunicationObject)channel).Abort();
                        Thread.Sleep(250);
                        channel = factory.GetType().GetMethod("CreateChannel", Type.EmptyTypes)!.Invoke(factory, null);
                    }
                }
            }
            public void Dispose() { ((ICommunicationObject)channel).Abort(); ((ICommunicationObject)factory).Abort(); }
        }
#else
        public event Action? Revoked { add { } remove { } }
        public NativeMediaBackend() { }
        public HostMediaCapabilities GetCapabilities() => new HostMediaCapabilities { UnavailableReason = "windows_framework_required" };
        public void StartAudio(Action<byte[], int, int> publish) => throw new PlatformNotSupportedException();
        public void StopAudio() { }
        public void SendInput(HostInputCommand command) => throw new PlatformNotSupportedException();
        public HostGamepadFeedback? ReadInputFeedback() => null;
        public HostNativePeer StartNativePeer(bool requireH264 = false) => throw new PlatformNotSupportedException();
        public void StopNativePeer() { }
        public bool AuthenticateAccount(string account) => false;
        public HostClipboardSnapshot? GetClipboardText() => throw new PlatformNotSupportedException();
        public void SetClipboardText(string text) => throw new PlatformNotSupportedException();
        public HostClipboardSnapshot? ReadClipboardChange(long lastSequence) => null;
        public HostClipboardSnapshot? GetClipboardImage() => throw new PlatformNotSupportedException();
        public void SetClipboardImage(byte[] pngBytes) => throw new PlatformNotSupportedException();
        public HostClipboardSnapshot? ReadClipboardAnyChange(long lastSequence) => null;
        public bool GetTouchInputEnabled() => false;
        public bool SetTouchInputEnabled(bool enabled) => enabled;
        public void ReleaseInput() { }
        public void Dispose() { }
#endif
    }
}
