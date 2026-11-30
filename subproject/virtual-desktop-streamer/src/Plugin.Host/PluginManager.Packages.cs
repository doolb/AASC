using System;
using System.IO;

namespace Aasc.Streamer.Plugin.Host
{
    public sealed partial class PluginManager
    {
        public void InstallPackage(string id,string archivePath,string expectedHash)
        {
            Storage.ValidateId(id);
            lock(gate)
            {
                CheckOpen();
                if(errors.ContainsKey(id)&&running.ContainsKey(id))throw new InvalidOperationException("请先处理卸载错误");
                PackageManifest manifest=packages.Install(id,archivePath,expectedHash);
                ActivePackage? current=packages.Current(id);
                if(current?.Version==manifest.Version)return;
                string? previous=current?.Version??(File.Exists(DllPath(id))?"":null);
                SwitchPackage(id,new ActivePackage { Version=manifest.Version,PreviousVersion=previous });
            }
        }
        public void RollbackPackage(string id)
        {
            Storage.ValidateId(id);
            lock(gate)
            {
                CheckOpen();ActivePackage? current=packages.Current(id);
                if(current?.PreviousVersion==null)throw new InvalidOperationException("没有上一版本");
                if(errors.ContainsKey(id)&&running.ContainsKey(id))throw new InvalidOperationException("请先处理卸载错误");
                ActivePackage? target=current.PreviousVersion.Length==0?null:new ActivePackage { Version=current.PreviousVersion,PreviousVersion=current.Version };
                if(target==null&&!File.Exists(DllPath(id)))throw new FileNotFoundException("旧 DLL 不存在");
                if(target!=null)packages.Verify(id,target.Version);
                SwitchPackage(id,target);
            }
        }
        private void SwitchPackage(string id,ActivePackage? target)
        {
            ActivePackage? original=packages.Current(id);
            bool resume=enabled.Contains(id)||running.ContainsKey(id);
            // 停止失败时原指针不变，不能同时拉起两个实例争用端口、输入或媒体。
            if(running.TryGetValue(id,out IPluginRuntime? old))Release(id,old);
            try
            {
                if(resume)Start(id,target?.Version,legacy:target==null);
                string pointer=packages.PointerPath(id);
                if(target==null){Storage.RejectLinks(pointer);File.Delete(pointer);}
                else Storage.Save(pointer,Storage.Json(target));
                errors.Remove(id);
            }
            catch(Exception failure)
            {
                try
                {
                    if(running.TryGetValue(id,out IPluginRuntime? candidate))Release(id,candidate);
                    // 指针仅在启动成功后提交；写入失败仍加载原包，不把失败候选设成权威版本。
                    if(resume)Start(id,original?.Version,legacy:original==null);
                }
                catch(Exception rollbackFailure)
                {
                    errors[id]="package_rollback_failed";
                    throw new InvalidOperationException("插件更新失败且旧版本恢复失败",new AggregateException(failure,rollbackFailure));
                }
                throw new InvalidOperationException("插件更新失败，已恢复原版本",failure);
            }
        }
    }
}
