using System;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Collections;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>包内媒体程序随版本改变路径，首次启动自动建立精确的局域网 UDP 规则。</summary>
    internal static class PackageFirewall
    {
        private static object Get(object target,string name) => target.GetType().InvokeMember(name,BindingFlags.GetProperty,null,target,null)!;
        private static void Set(object target,string name,object value) => target.GetType().InvokeMember(name,BindingFlags.SetProperty,null,target,new[]{value});
        private static void Free(object? value){if(value!=null&&Marshal.IsComObject(value))Marshal.ReleaseComObject(value);}
        public static void Ensure(string version,string executable,string address)
        {
            if(Environment.OSVersion.Platform!=PlatformID.Win32NT)return;
            string name="AASC-Plugin-remote-gamepad-"+version;
            object? policy=null,rules=null,created=null;
            try
            {
                policy=Activator.CreateInstance(Type.GetTypeFromProgID("HNetCfg.FwPolicy2")!);rules=Get(policy!,"Rules");
                foreach(object rule in (IEnumerable)rules)
                {
                    try
                    {
                        if((string)Get(rule,"Name")!=name)continue;
                        if(!string.Equals((string)Get(rule,"ApplicationName"),Path.GetFullPath(executable),StringComparison.OrdinalIgnoreCase)||
                            (int)Get(rule,"Protocol")!=17||(int)Get(rule,"Direction")!=1||(int)Get(rule,"Action")!=1||
                            !(bool)Get(rule,"Enabled")||(int)Get(rule,"Profiles")!=int.MaxValue||
                            !string.Equals((string)Get(rule,"RemoteAddresses"),"LocalSubnet",StringComparison.OrdinalIgnoreCase)||
                            ((string)Get(rule,"LocalAddresses")).Split('/')[0]!=(address=="0.0.0.0"?"*":address))
                            throw new InvalidOperationException("已有插件防火墙规则不匹配");
                        return;
                    }
                    finally { Free(rule); }
                }
                created=Activator.CreateInstance(Type.GetTypeFromProgID("HNetCfg.FWRule")!);
                Set(created!,"Name",name);Set(created!,"ApplicationName",Path.GetFullPath(executable));Set(created!,"Protocol",17);
                Set(created!,"Direction",1);Set(created!,"Action",1);Set(created!,"Profiles",int.MaxValue);
                Set(created!,"LocalAddresses",address=="0.0.0.0"?"*":address);Set(created!,"RemoteAddresses","LocalSubnet");Set(created!,"Enabled",true);
                rules.GetType().InvokeMember("Add",BindingFlags.InvokeMethod,null,rules,new[]{created});
            }
            catch(Exception error){throw new InvalidOperationException("无法配置包内WebRTC局域网UDP规则；首次创建需管理员权限",error);}
            finally { Free(created);Free(rules);Free(policy); }
        }
    }
}
