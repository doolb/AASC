using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using Aasc.Streamer.Plugin.Sdk;

namespace Aasc.Streamer.Plugin.Host
{
    /// <summary>厂商对象全部留在主域；插件只接收同进程共享句柄、配置及时间戳。</summary>
    public static class NativeEncoderBridge
    {
        private const string AdapterType="Aasc.Streamer.PluginEncoderV1";
        private static readonly ConditionalWeakTable<object,State> States=new ConditionalWeakTable<object,State>();
        private static readonly Guid ExpectedMvid=new Guid("6dea84b4-ba87-49a9-9c29-1ffaa8932b17");
        private static Module? vendor;
        private static NativeEncoderConfiguration? configuration;
        private static FieldInfo? forwardConfiguration;
        private static readonly object PolicyGate=new object();
        private static bool computeEnabled=false;
        private static long measuredFrames;
        private static double encodeTotal,encodeMaximum;
        private static string lastEncoder="unknown",fallbackReason="";
        public static NativeEncoderState GetState()
        {
            // 提供者锁与策略锁不嵌套，避免插件注册/卸载期间出现反向锁序。
            bool available=HostVideoEncoders.Available;
            lock(PolicyGate) return new NativeEncoderState {Supported=true,Enabled=computeEnabled,Available=available,LastEncoder=lastEncoder,FallbackReason=fallbackReason,Frames=measuredFrames,MeanEncodeMs=measuredFrames==0?0:encodeTotal/measuredFrames,MaxEncodeMs=encodeMaximum};
        }
        public static NativeEncoderState Configure(bool enabled)
        { lock(PolicyGate) computeEnabled=enabled;return GetState(); }
        private static void Selected(string encoder,string reason="")
        { lock(PolicyGate) {lastEncoder=encoder;fallbackReason=reason;measuredFrames=0;encodeTotal=encodeMaximum=0;} }
        public static long EncodedFrames;
        public static long SentFrames;
        // 只记录会话建立、首包、关闭汇总及失败，绝不记录纹理或码流，也不逐帧写盘。
        private static void Log(string message)
        {
            Trace.TraceInformation(message);
            try
            {
                string home=Environment.GetEnvironmentVariable("VD_PLUGIN_HOME") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"AASC","VirtualDesktopStreamer");
                string directory=Path.Combine(home,"logs"); Directory.CreateDirectory(directory);
                string path=Path.Combine(directory,"plugin-encoder.log");
                if(File.Exists(path) && new FileInfo(path).Length>65536) File.WriteAllText(path,"");
                File.AppendAllText(path,DateTime.UtcNow.ToString("o")+" "+message+Environment.NewLine);
            }
            catch(Exception) { /* 诊断失败不影响编码会话。 */ }
        }
        public static void Install()
        {
            var assembly=AppDomain.CurrentDomain.GetAssemblies().FirstOrDefault(a=>a.GetName().Name=="VirtualDesktop.Streamer");
            if(assembly==null || assembly.ManifestModule.ModuleVersionId!=ExpectedMvid) return;
            var type=assembly.GetType(AdapterType);
            if(type==null) { Trace.TraceWarning("当前Streamer未安装插件编码挂钩"); return; }
            // 先完成契约绑定，最后才发布创建委托，避免部分初始化时返回缺少回调的代理。
            configuration=NativeEncoderConfiguration.Bind(assembly.ManifestModule);
            forwardConfiguration=type.GetField("ForwardConfiguration",BindingFlags.Public|BindingFlags.Instance);
            vendor=assembly.ManifestModule;
            type.GetField("Dispatch")!.SetValue(null,new Func<object,int,object[],object?>(Dispatch));
            var captureHook=type.GetField("FrameCaptured");
            NativeFrameGate.Supported=captureHook!=null;
            captureHook?.SetValue(null,new Action<object,object>(FrameCaptured));
            type.GetField("Create")!.SetValue(null,new Func<object,object>(Wrap));
        }
        private static void FrameCaptured(object encoder,object source)
        {
            if(!States.TryGetValue(encoder,out State? state)) return;
            lock(state) state.FrameGate?.Capture(source);
        }
        public static object Wrap(object original)
        {
            if(vendor==null) return original;
            // 首阶段只支持主桌面，附加显示器继续使用原厂编码器。
            if(Convert.ToInt32(vendor.ResolveField(0x04014D99)!.GetValue(original))!=0) return original;
            bool enabled;lock(PolicyGate) enabled=computeEnabled;
            bool useCompute=enabled && HostVideoEncoders.Available;
            if(!useCompute)
            {
                Selected("native",enabled?"compute_provider_unavailable":"");
                Log("original encoder selected: "+(enabled?"compute provider unavailable":"compute disabled"));
                if(!NativeFrameGate.Available) return original;
            }
            object proxy=Activator.CreateInstance(vendor.Assembly.GetType(AdapterType)!)!;
            configuration!.Copy(original,proxy);
            bool immediate=!useCompute && forwardConfiguration!=null;
            States.Add(proxy,new State(original,useCompute,immediate));
            if(immediate) forwardConfiguration!.SetValue(proxy,true);
            Log(useCompute?"plugin encoder selected":"original encoder wrapped with frame-gate");
            return proxy;
        }
        private static object? Dispatch(object owner,int token,object[] arguments)
        {
            var state=States.GetValue(owner,_=>throw new InvalidOperationException("未注册原厂编码适配实例"));
            lock(state)
            {
                if(token==0x0602153E)
                {
                    state.Close();
                    if(!state.PreferCompute) return ForwardOriginal(owner,state,token,arguments);
                    try { state.Start(owner,arguments); }
                    catch(Exception ex)
                    {
                        state.Close();
                        Selected("native","compute_initialization_failed: "+ex.GetBaseException().Message);
                        Log("插件编码初始化失败，原厂回退："+ex.GetBaseException());
                        return ForwardOriginal(owner,state,token,arguments);
                    }
                    return null;
                }
                if(token==0x0602154D) { state.Close(); ((IDisposable)state.Original).Dispose(); return null; }
                if(token==0x06021540)
                {
                    var gate=state.FrameGate;
                    if(gate!=null && !gate.Prepare(arguments[0],(bool)arguments[1])) return true;
                    bool result=state.Session!=null?state.Submit(owner,arguments[0],(bool)arguments[1]):(bool)ForwardOriginal(owner,state,token,arguments)!;
                    gate?.Complete(result);return result;
                }
                if(state.Session==null) { if(token==0x06021542) state.Close();return ForwardOriginal(owner,state,token,arguments); }
                switch(token)
                {
                    case 0x06021533: return state.Texture;
                    case 0x06021534: return state.Target;
                    case 0x06021541: throw new NotSupportedException("插件编码首阶段仅主桌面");
                    case 0x0602153F: return null; // 当前能力固定H264全IDR，不假装支持其他codec或动态码率。
                    case 0x06021542: state.Close(); return null;
                    default: throw new NotSupportedException("未知编码器调用");
                }
            }
        }
        private static object? InvokeOriginal(State state,int token,object[] arguments) => vendor!.ResolveMethod(token)!.Invoke(state.Original,arguments);
        private static object? ForwardOriginal(object owner,State state,int token,object[] arguments)
        {
            // 新代理的 setter 已实时转发通知。旧代理与 Compute 回退在进入原厂前补发差异。
            state.PrepareOriginal(owner);
            object? result=InvokeOriginal(state,token,arguments);
            configuration!.Copy(state.Original,owner);return result;
        }
        private static object Call(object target,string name,params object[] arguments)
        {
            var method=target.GetType().GetMethods().Single(m=>m.Name==name && !m.IsGenericMethod &&
                m.GetParameters().Length==arguments.Length && m.GetParameters().Select((p,i)=>p.ParameterType.IsInstanceOfType(arguments[i])).All(v=>v));
            return method.Invoke(target,arguments)!;
        }
        private static object Query(object target,string name) => target.GetType().GetMethods().Single(m=>m.Name=="QueryInterface" && m.IsGenericMethodDefinition && m.GetParameters().Length==0)
            .MakeGenericMethod(vendor!.Assembly.GetType(name)!).Invoke(target,null)!;
        private static void Set(object target,string name,object value)
        {
            var f=target.GetType().GetField(name)!;
            f.SetValue(target,f.FieldType.IsEnum?Enum.ToObject(f.FieldType,value):value);
        }
        private sealed class State
        {
            public readonly object Original;
            public readonly bool PreferCompute;
            private readonly bool immediateConfiguration;
            private int pendingConfiguration;
            private NativeFrameGate? frameGate;
            public NativeFrameGate? FrameGate => NativeFrameGate.Available ? frameGate ?? (frameGate=new NativeFrameGate(Log)) : null;
            public IPluginVideoEncoderSession? Session;
            public object? Texture,Target;
            private object? mutex;
            private object? context;
            private long sharedHandle;
            private bool locked;
            private object[]? initialization;
            private long timingFrames;
            private double handoffTotal,callTotal,acquireTotal,sendTotal,nativeTotal;
            public State(object original,bool preferCompute,bool immediateConfiguration)
            { Original=original;PreferCompute=preferCompute;this.immediateConfiguration=immediateConfiguration; }
            public void PrepareOriginal(object owner)
            {
                if(immediateConfiguration) configuration!.Copy(owner,Original);
                else configuration!.Synchronize(owner,Original,ref pendingConfiguration);
            }
            public void Start(object owner,object[] args)
            {
                initialization=args;
                if(Convert.ToInt32(args[5])!=0) throw new NotSupportedException("只支持桌面源");
                var assembly=vendor!.Assembly;
                object size=vendor.ResolveField(0x04014D91)!.GetValue(owner)!;
                int width=(int)size.GetType().GetField("Width")!.GetValue(size)!;
                int height=(int)size.GetType().GetField("Height")!.GetValue(size)!;
                object description=args[0].GetType().GetProperty("Description")!.GetValue(args[0],null)!;
                long luid=Convert.ToInt64(description.GetType().GetField("Luid")!.GetValue(description));
                object graphics=args[1];
                var conversion=graphics.GetType().GetMethods().Single(m=>m.Name=="op_Implicit" && m.ReturnType.FullName=="SharpDX.Direct3D11.Device");
                object device=conversion.Invoke(null,new[]{graphics})!;
                context=device.GetType().GetProperty("ImmediateContext")!.GetValue(device,null);
                object td=Activator.CreateInstance(assembly.GetType("SharpDX.Direct3D11.Texture2DDescription")!)!;
                Set(td,"Width",width); Set(td,"Height",height); Set(td,"MipLevels",1); Set(td,"ArraySize",1);
                Set(td,"Format",87); Set(td,"BindFlags",0x28); Set(td,"OptionFlags",0x100);
                object sample=Activator.CreateInstance(assembly.GetType("SharpDX.DXGI.SampleDescription")!)!;
                Set(sample,"Count",1); Set(td,"SampleDescription",sample);
                Texture=Activator.CreateInstance(assembly.GetType("SharpDX.Direct3D11.Texture2D")!,new[]{device,td});
                Target=Activator.CreateInstance(assembly.GetType("SharpDX.Direct3D11.RenderTargetView")!,new[]{device,Texture});
                mutex=Query(Texture!,"SharpDX.DXGI.KeyedMutex");
                var resource=Query(Texture!,"SharpDX.DXGI.Resource");
                try { sharedHandle=((IntPtr)resource.GetType().GetProperty("SharedHandle")!.GetValue(resource,null)!).ToInt64(); }
                finally { ((IDisposable)resource).Dispose(); }
                Session=HostVideoEncoders.Open(new VideoEncoderConfiguration { Width=width,Height=height,AdapterLuid=luid });
                vendor.ResolveField(0x04014D90)!.SetValue(owner,Enum.ToObject(vendor.ResolveField(0x04014D90)!.FieldType,1));
                Acquire(); Selected("compute");Log("AASC d3d12-compute encoder active: "+width+"x"+height);
            }
            private void Acquire()
            {
                object result=Call(mutex!,"Acquire",0L,5000);
                int code=Convert.ToInt32(result.GetType().GetProperty("Code")!.GetValue(result,null));
                if(code!=0) throw new TimeoutException("宿主编码纹理互斥等待失败："+code);
                locked=true;
            }
            public bool Submit(object owner,object metadata,bool keyframe)
            {
                if(!locked) throw new InvalidOperationException("未持有编码输入纹理");
                var stage=Stopwatch.StartNew();
                Call(context!,"Flush");
                Call(mutex!,"Release",0L); locked=false;
                double handoffMs=stage.Elapsed.TotalMilliseconds;
                var clock=Stopwatch.StartNew();
                var fields=metadata.GetType().GetFields(BindingFlags.Instance|BindingFlags.Public);
                FieldInfo timestamp=fields.Single(f=>f.FieldType==typeof(long));
                VideoEncoderPacket packet;
                double callMs,acquireMs;
                try
                {
                    stage.Restart();
                    packet=Session!.Encode(new VideoEncoderInput { SharedTextureHandle=sharedHandle,Timestamp=(long)timestamp.GetValue(metadata)!,ForceKeyFrame=keyframe });
                    callMs=stage.Elapsed.TotalMilliseconds;stage.Restart();
                    Acquire();
                    acquireMs=stage.Elapsed.TotalMilliseconds;
                    System.Threading.Interlocked.Increment(ref EncodedFrames);
                    lock(PolicyGate){measuredFrames++;encodeTotal+=clock.Elapsed.TotalMilliseconds;encodeMaximum=Math.Max(encodeMaximum,clock.Elapsed.TotalMilliseconds);}
                }
                catch(Exception ex)
                {
                    Selected("native","compute_encode_failed: "+ex.GetBaseException().Message);
                    Log("插件编码停止，重建原厂编码器："+ex.GetBaseException());
                    Close();
                    ForwardOriginal(owner,this,0x0602153E,initialization!);
                    return false;
                }
                if(packet.AnnexB.Length==0 || !packet.KeyFrame) throw new InvalidOperationException("插件输出不符合当前全IDR契约");
                // 主域保留原厂姿态/帧编号等元数据，只填写码流长度与实际编码耗时。
                fields.Where(f=>f.FieldType==typeof(int)).OrderBy(f=>f.MetadataToken).Last().SetValue(metadata,packet.AnnexB.Length);
                fields.Where(f=>f.FieldType==typeof(float)).OrderBy(f=>f.MetadataToken).Last().SetValue(metadata,(float)clock.Elapsed.TotalMilliseconds);
                object connection=vendor!.ResolveField(0x04014DA1)!.GetValue(owner)!;
                bool annexB=(bool)vendor.ResolveField(0x04014DA2)!.GetValue(owner)!;
                var send=connection.GetType().GetMethods().Single(m=>m.GetParameters().Length==3 &&
                    m.GetParameters()[0].ParameterType==metadata.GetType().MakeByRefType() && m.GetParameters()[1].ParameterType==typeof(IntPtr));
                GCHandle pinned=GCHandle.Alloc(packet.AnnexB,GCHandleType.Pinned);
                stage.Restart();
                try { send.Invoke(connection,new object[]{metadata,pinned.AddrOfPinnedObject(),!annexB}); }
                finally { pinned.Free(); }
                // 会话内累积，关闭时一次输出。nativeWall包含GPU等待，不称为GPU内核时间。
                timingFrames++;handoffTotal+=handoffMs;callTotal+=callMs;acquireTotal+=acquireMs;
                sendTotal+=stage.Elapsed.TotalMilliseconds;nativeTotal+=packet.EncodeMilliseconds;
                long sent=System.Threading.Interlocked.Increment(ref SentFrames);
                if(sent==1) Log("first plugin frame submitted to native transport");
                return true;
            }
            public void Close()
            {
                frameGate?.Dispose();frameGate=null;
                if(timingFrames>0)
                {
                    Log(string.Format(System.Globalization.CultureInfo.InvariantCulture,
                        "compute timing frames={0} handoffMs={1:F4} encodeCallMs={2:F4} reacquireMs={3:F4} sendMs={4:F4} nativeWallMs={5:F4}",
                        timingFrames,handoffTotal/timingFrames,callTotal/timingFrames,acquireTotal/timingFrames,sendTotal/timingFrames,nativeTotal/timingFrames));
                    timingFrames=0;handoffTotal=callTotal=acquireTotal=sendTotal=nativeTotal=0;
                }
                try { Session?.Dispose(); }
                finally
                {
                    Session=null;
                    if(locked && mutex!=null) { Call(mutex,"Release",0L); locked=false; }
                    (Target as IDisposable)?.Dispose(); (mutex as IDisposable)?.Dispose(); (Texture as IDisposable)?.Dispose();
                    Target=null; mutex=null; Texture=null;
                }
            }
        }
    }
}
