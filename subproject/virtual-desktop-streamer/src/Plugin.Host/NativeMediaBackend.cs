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
    public sealed class NativeMediaBackend : IHostMediaBackend
    {
#if NETFRAMEWORK
        public event Action? Revoked;
        private readonly object gate = new object();
        private readonly Assembly? vendor;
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
        private int stateOffset, keyOffset, mouseOffset, controllerOffset, gamepadOffset, modelOffset;
        private int keySize;
        private readonly int[] keySlots = new int[8];
        private readonly System.Collections.Generic.Dictionary<int, int> offsets = new System.Collections.Generic.Dictionary<int, int>();
        private bool disposed;

        public NativeMediaBackend()
        {
            vendor = Assembly.GetEntryAssembly();
            if (vendor?.GetName().Name != "VirtualDesktop.Streamer" || vendor.GetName().Version?.ToString() != "1.34.19.0" ||
                vendor.ManifestModule.ModuleVersionId != new Guid("6dea84b4-ba87-49a9-9c29-1ffaa8932b17")) { vendor = null; return; }
            hooks = vendor.GetType("Aasc.Streamer.NativeMediaBridgeV1");
            if (hooks == null) return;
            hooks.GetField("ReadStandalone")!.SetValue(null, (Action<object>)ReadStandalone);
            hooks.GetField("NativeSessionStarting")!.SetValue(null, (Action)NativeStarting);
        }

        private FieldInfo Field(int token) => vendor!.ManifestModule.ResolveField(token);
        private bool NativeActive => vendor != null && (bool)Field(0x040002DA).GetValue(null);
        public HostMediaCapabilities GetCapabilities()
        {
            bool available = !disposed && hooks != null && !NativeActive;
            return new HostMediaCapabilities { Audio = available && audioError == null, Input = available, Gamepad = available,
                Rumble = false, UnavailableReason = hooks == null ? "media_patch_required" : NativeActive ? "native_session_active" : audioError };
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

        public void SendInput(HostInputCommand command)
        {
            lock (gate)
            {
                CheckAvailable();
                EnsureInput();
                switch (command.Kind)
                {
                    case HostInputKind.KeyDown:
                    case HostInputKind.KeyUp:
                        ushort scan = (ushort)MapVirtualKey((uint)command.Code, 4);
                        if (scan == 0) throw new ArgumentException("该键没有有效扫描码");
                        if (command.Kind == HostInputKind.KeyDown && keys.Count >= 8 && !keys.Contains(scan)) throw new InvalidOperationException("最多同时按下八个按键");
                        if (command.Kind == HostInputKind.KeyDown) keys.Add(scan); else keys.Remove(scan);
                        Array.Clear(inputState!, keyOffset, keySize);
                        int index = 0;
                        foreach (ushort key in keys) { Put(keyOffset + keySlots[index], BitConverter.GetBytes(key)); inputState![keyOffset + keySlots[index] + 2] = 1; index++; }
                        break;
                    case HostInputKind.MouseMove:
                        inputState![mouseOffset] = 1;
                        Put(mouseOffset + Offset(0x04014ADD), BitConverter.GetBytes(command.X * Math.Max(1, GetSystemMetrics(0) - 1)));
                        Put(mouseOffset + Offset(0x04014ADE), BitConverter.GetBytes(command.Y * Math.Max(1, GetSystemMetrics(1) - 1)));
                        break;
                    case HostInputKind.MouseDown:
                    case HostInputKind.MouseUp:
                        inputState![mouseOffset] = 1;
                        int button = command.Code == 1 ? 1 : command.Code == 2 ? 3 : 2;
                        inputState[mouseOffset + button] = (byte)(command.Kind == HostInputKind.MouseDown ? 1 : 0);
                        break;
                    case HostInputKind.Scroll:
                        input!.Call("InjectScrollInput", (int)command.X, (int)command.Y);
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
                view!.WriteArray(stateOffset, inputState!, 0, inputState!.Length);
                Thread.MemoryBarrier();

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
                if (!File.Exists(serverPath) || Storage.Hash(File.ReadAllBytes(serverPath)) != "a988f15dad6735d1c0c61a65fe83eb8b33bedc74b24fba804e97826c8c163a9c")
                    throw new InvalidDataException("原厂输入服务版本不在已审计范围");
                input = new VendorChannel(vendor!, "IInputInjection");
                input.Call("Connect", false);
                inputConnected = true;
                input.Call("UseGamepadEmulation", true);
                int stateSize = SizeOf(vendor!.ManifestModule.ResolveType(0x02003DA1));
                int recordSize = SizeOf(vendor.ManifestModule.ResolveType(0x02003D9D));
                stateOffset = Offset(0x04014AA8);
                if (stateOffset < 0 || stateOffset + stateSize > recordSize) throw new InvalidDataException("共享状态块偏移异常");
                if (stateSize < 80 || stateSize > 512 || recordSize < stateSize || recordSize > 1024) throw new InvalidDataException("原厂共享状态布局异常");
                keyOffset = Offset(0x04014AC8); mouseOffset = Offset(0x04014AC9); gamepadOffset = Offset(0x04014ACA); controllerOffset = Offset(0x04014ACB); modelOffset = Offset(0x04014ACC);
                keySize = SizeOf(Field(0x04014AC8).FieldType);
                for (int index = 0; index < keySlots.Length; index++) keySlots[index] = Offset(0x04014ACD + index);
                if (keySize < 24 || keySize > 32 || keyOffset + keySize > mouseOffset || keySlots.Where((offset, index) => offset != index * 3).Any() ||
                    Offset(0x04014AD5) != 0 || Offset(0x04014AD6) != 2 || Enum.GetUnderlyingType(Field(0x04014AD6).FieldType) != typeof(byte))
                    throw new InvalidDataException("键盘布局异常，实际大小 " + keySize);
                inputState = new byte[stateSize];
                inputState[controllerOffset + Offset(0x04014ABD)] = 1; // 原厂绝对鼠标模式；服务端接受主屏像素，再缩放为 Win32 绝对坐标。
                inputState[modelOffset] = Convert.ToByte(Enum.Parse(Field(0x04014ACC).FieldType, "Xbox360"));
                if (GetCursorPos(out CursorPoint cursor))
                {
                    Put(mouseOffset + Offset(0x04014ADD), BitConverter.GetBytes((float)Math.Max(0, Math.Min(GetSystemMetrics(0) - 1, cursor.X))));
                    Put(mouseOffset + Offset(0x04014ADE), BitConverter.GetBytes((float)Math.Max(0, Math.Min(GetSystemMetrics(1) - 1, cursor.Y))));
                }
                mapping = MemoryMappedFile.OpenExisting("VirtualDesktop.InputInjection", MemoryMappedFileRights.ReadWrite);
                view = mapping.CreateViewAccessor(0, recordSize, MemoryMappedFileAccess.ReadWrite);
                view.WriteArray(stateOffset, inputState, 0, inputState.Length);
            }
            catch { try { ReleaseInput(); } catch (Exception) { } throw; }
        }
        public void ReleaseInput()
        {
            lock (gate)
            {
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
            try { StopAudio(); } finally { try { ReleaseInput(); } finally { disposed = true; if (hooks != null) { hooks.GetField("ReadStandalone")!.SetValue(null, null); hooks.GetField("NativeSessionStarting")!.SetValue(null, null); } } }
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
        public void ReleaseInput() { }
        public void Dispose() { }
#endif
    }
}
