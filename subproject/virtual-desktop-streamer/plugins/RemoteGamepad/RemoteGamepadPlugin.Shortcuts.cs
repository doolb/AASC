using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.WebSockets;
using System.Threading;
using System.Threading.Tasks;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    public sealed partial class RemoteGamepadPlugin
    {
        private ShortcutCatalog? shortcuts;
        internal Action<ShortcutTarget>? TestShortcut {get;set;}
        private readonly SemaphoreSlim shortcutGate=new SemaphoreSlim(1,1);

        private async Task ShortcutsAsync(WebSocket socket,SemaphoreSlim send,RemoteAccess access,AssistedPeer participant,
            RemoteRequest? request,bool mediaBusy,CancellationToken cancel)
        {
            bool initial=request==null;
            if(initial&&!access.HasShortcuts)return;
            request??=new RemoteRequest{Type="shortcut.list"};
            bool save=request.Type=="config.set";
            var result=new RemoteReply{Type=save||initial?"config.current":"shortcut.current",Scope="access.shortcuts",Id=request.Id};
            await shortcutGate.WaitAsync(cancel).ConfigureAwait(false);
            try{
                try{
                    if(!initial&&(string.IsNullOrEmpty(request.Id)||!request.Id!.StartsWith("quick-",StringComparison.Ordinal)||request.Id.Length>80))
                        throw new ShortcutFailure("shortcut_invalid");
                    var state=shortcuts!.Execute(access,request,()=>mediaBusy||assistance.OtherController(participant),cancel);
                    result.Data=Json(state);
                }catch(Exception ex){
                    result.Type="operation.error";
                    result.Error=ex is ShortcutFailure?ex.Message:"shortcut_unavailable";
                }
                await ReplyAsync(socket,send,result,cancel).ConfigureAwait(false);
                if(!save||result.Error!=null)return;
                // 只通知相同有效委派。其他会话的本地占用可能不同，下次实际操作还要由宿主重新判定。
                KeyValuePair<WebSocket,SemaphoreSlim>[] peers;
                lock(gate)peers=authenticated.Where(p=>p.Key!=socket&&accessBySocket[p.Key].Profile?.TokenHash==access.Profile!.TokenHash).ToArray();
                result.Id=null;
                await Task.WhenAll(peers.Select(async p=>{
                    try{
                        using var timeout=new CancellationTokenSource(2000);
                        await ReplyAsync(p.Key,p.Value,result,timeout.Token).ConfigureAwait(false);
                    }catch(Exception){ /* 目标已经离线，重连时重新发送权威值。 */ }
                })).ConfigureAwait(false);
            }finally{shortcutGate.Release();}
        }
    }
}
