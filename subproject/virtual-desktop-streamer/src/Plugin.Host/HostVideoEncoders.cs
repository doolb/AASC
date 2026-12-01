using System;
using System.Collections.Generic;
using Aasc.Streamer.Plugin.Sdk;

namespace Aasc.Streamer.Plugin.Host
{
    /// <summary>主域拥有注册与撤销；在插件域卸载前等待同步编码返回并关闭全部会话。</summary>
    public static class HostVideoEncoders
    {
        private static readonly object Gate = new object();
        private static readonly List<Registration> Providers = new List<Registration>();
        public static IDisposable Register(IPluginVideoEncoder provider)
        {
            if(provider==null) throw new ArgumentNullException(nameof(provider));
            var capabilities=provider.GetEncoderCapabilities();
            if(capabilities.Version!=1 || !capabilities.H264) throw new NotSupportedException("插件编码器契约不兼容");
            var registration=new Registration(provider);
            lock(Gate) Providers.Add(registration);
            try { NativeEncoderBridge.Install(); }
            catch { registration.Dispose(); throw; }
            return registration;
        }
        public static bool Available { get { lock(Gate) return Providers.Count>0; } }
        public static IPluginVideoEncoderSession Open(VideoEncoderConfiguration configuration)
        {
            lock(Gate)
            {
                if(Providers.Count==0) throw new NotSupportedException("没有启用的插件编码器");
                var registration=Providers[0];
                var inner=registration.Provider.CreateEncoder(configuration) ?? throw new InvalidOperationException("插件返回空编码会话");
                var session=new Session(registration,inner);
                registration.Sessions.Add(session); return session;
            }
        }
        private sealed class Registration : IDisposable
        {
            public readonly IPluginVideoEncoder Provider;
            public readonly List<Session> Sessions = new List<Session>();
            public bool Revoked;
            public Registration(IPluginVideoEncoder provider) { Provider=provider; }
            public void Dispose()
            {
                lock(Gate)
                {
                    if(Revoked) return;
                    Revoked=true; Providers.Remove(this);
                    Exception? failure=null;
                    foreach(var session in Sessions.ToArray())
                    {
                        try { session.Dispose(); }
                        catch(Exception ex) { failure=failure??ex; }
                    }
                    if(failure!=null) throw new InvalidOperationException("部分编码会话关闭失败",failure);
                }
            }
        }
        private sealed class Session : IPluginVideoEncoderSession
        {
            private readonly Registration registration;
            private IPluginVideoEncoderSession? inner;
            public Session(Registration registration,IPluginVideoEncoderSession inner) { this.registration=registration; this.inner=inner; }
            public VideoEncoderPacket Encode(VideoEncoderInput input)
            {
                lock(Gate)
                {
                    if(registration.Revoked || inner==null) throw new ObjectDisposedException("插件编码会话");
                    return inner.Encode(input);
                }
            }
            public void Dispose()
            {
                lock(Gate)
                {
                    var closing=inner; inner=null;
                    registration.Sessions.Remove(this); closing?.Dispose();
                }
            }
        }
    }
}
