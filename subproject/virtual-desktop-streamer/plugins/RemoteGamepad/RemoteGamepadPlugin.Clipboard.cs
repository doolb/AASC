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
    public sealed partial class RemoteGamepadPlugin
    {
        // 管理员主动复制的手机邀请也可能被宿主剪贴板观察器读取。禁止向其他控制者透传这种临时密钥。
        internal static string ShareableText(string? value)
        {
            string clean=value?.Trim()??"";
            return clean.Length==48&&clean.StartsWith("vdm1.",StringComparison.Ordinal)?"":value??"";
        }
        // 主动拉取、订阅广播和其他控制端推送共享套接字。元数据和其后的图片必须成对持有同一个发送锁。
        private static async Task ClipboardPairAsync(WebSocket socket,SemaphoreSlim send,RemoteReply description,
            byte[] png,int protocol,CancellationToken cancel)
        {
            if(png.Length<33||png.Length>8*1024*1024)throw new InvalidDataException("clipboard_image_size");
            byte[] meta;
            using(var memory=new MemoryStream()){
                new DataContractJsonSerializer(typeof(RemoteReply)).WriteObject(memory,description);
                meta=memory.ToArray();
            }
            using(var limit=CancellationTokenSource.CreateLinkedTokenSource(cancel)){
                limit.CancelAfter(10000);
                await send.WaitAsync(limit.Token).ConfigureAwait(false);
                try{
                    await socket.SendAsync(new ArraySegment<byte>(meta),WebSocketMessageType.Text,true,limit.Token).ConfigureAwait(false);
                    if(protocol==2)
                        await socket.SendAsync(new ArraySegment<byte>(new byte[]{4}),WebSocketMessageType.Binary,false,limit.Token).ConfigureAwait(false);
                    await socket.SendAsync(new ArraySegment<byte>(png),WebSocketMessageType.Binary,true,limit.Token).ConfigureAwait(false);
                }catch{socket.Abort();throw;}
                finally{send.Release();}
            }
        }

        private void EnsureClipboardWatcher()
        {
            if (clipboardWatcher != null && !clipboardWatcher.IsCompleted) return;
            clipboardWatcher = Task.Run(WatchClipboardAsync);
        }

        private async Task WatchClipboardAsync()
        {
            try
            {
                while (!stop!.IsCancellationRequested)
                {
                    await Task.Delay(300, stop.Token).ConfigureAwait(false);
                    IHostClipboardSession? reader = null;
                    long seen;
                    lock (gate)
                    {
                        if (clipboardPeers.Count == 0) { clipboardWatcher = null; return; }
                        reader = clipboardPeers.Values.FirstOrDefault();
                        seen = lastClipboardSequence;
                    }
                    // 检查 Windows CF_HDROP 文件剪贴板变化（与客户端上传提交共用 fileClipboardGate 防回声；仅推送 < 32 MiB 普通文件元数据，不预推字节流）。
                    ClipboardFileSnapshot? fileChanged = null;
                    lock (fileClipboardGate)
                    {
                        long curSeenFiles;
                        lock (gate) curSeenFiles = lastFileClipboardSequence;
                        try { fileChanged = ClipboardFileBridge.ReadIfChanged(curSeenFiles, out long nextFileSeq); if (nextFileSeq != 0 && nextFileSeq != curSeenFiles) lock (gate) lastFileClipboardSequence = nextFileSeq; }
                        catch (Exception) { }
                    }
                    if (fileChanged != null)
                    {
                        KeyValuePair<WebSocket, SemaphoreSlim>[] fileTargets;
                        lock (gate)
                        {
                            fileTargets = clipboardPeers.Keys
                                .Where(peer => authenticated.ContainsKey(peer) && accessBySocket.TryGetValue(peer, out var acc) && acc.Has("files.read"))
                                .Select(peer => new KeyValuePair<WebSocket, SemaphoreSlim>(peer, authenticated[peer]))
                                .ToArray();
                        }
                        if (fileTargets.Length > 0)
                        {
                            await Task.WhenAll(fileTargets.Select(async peer =>
                            {
                                try
                                {
                                    ClipboardFileSession? fileSession;
                                    lock (gate) clipboardFileSessions.TryGetValue(peer.Key, out fileSession);
                                    if (fileSession == null) return;
                                    ClipboardFileItem[] items = fileSession.RegisterSnapshot(fileChanged);
                                    var notify = new RemoteReply { Type = "clipboard.files", Sequence = fileChanged.Sequence, ClipboardFileItems = items };
                                    using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop.Token))
                                    {
                                        timeout.CancelAfter(2000);
                                        await ReplyAsync(peer.Key, peer.Value, notify, timeout.Token).ConfigureAwait(false);
                                    }
                                }
                                catch (Exception) { peer.Key.Abort(); }
                            })).ConfigureAwait(false);
                        }
                    }
                    if (reader == null) continue;
                    HostClipboardSnapshot? changed = null;
                    try
                    {
                        changed = reader is IHostClipboardImageSession imageReader
                            ? imageReader.ReadClipboardAnyChange(seen)
                            : reader.ReadClipboardChange(seen);
                    }
                    catch (ObjectDisposedException) { continue; }
                    catch (Exception) { continue; }
                    if (changed == null || changed.Kind == HostClipboardKind.None) continue;
                    KeyValuePair<WebSocket, SemaphoreSlim>[] targets;
                    lock (gate)
                    {
                        lastClipboardSequence = changed.Sequence;
                        targets = clipboardPeers.Keys
                            .Where(peer => authenticated.ContainsKey(peer))
                            .Select(peer => new KeyValuePair<WebSocket, SemaphoreSlim>(peer, authenticated[peer]))
                            .ToArray();
                    }
                    if (targets.Length == 0) continue;
                    if (changed.Kind == HostClipboardKind.Image && changed.ImagePng != null && changed.ImagePng.Length > 0)
                    {
                        byte[] png = changed.ImagePng;
                        RemoteReply meta = new RemoteReply { Type = "clipboard.image", Sequence = changed.Sequence, Size = png.Length };
                        await Task.WhenAll(targets.Select(async peer =>
                        {
                            try
                            {
                                using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop.Token))
                                {
                                    timeout.CancelAfter(10000);
                                    await ClipboardPairAsync(peer.Key,peer.Value,meta,png,2,timeout.Token).ConfigureAwait(false);
                                }
                            }
                            catch (Exception) { peer.Key.Abort(); }
                        })).ConfigureAwait(false);
                    }
                    else
                    {
                        RemoteReply reply = new RemoteReply { Type = "clipboard.text", Data = ShareableText(changed.Text), Sequence = changed.Sequence };
                        await Task.WhenAll(targets.Select(async peer =>
                        {
                            try
                            {
                                using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop.Token))
                                {
                                    timeout.CancelAfter(2000);
                                    await ReplyAsync(peer.Key, peer.Value, reply, timeout.Token).ConfigureAwait(false);
                                }
                            }
                            catch (Exception) { peer.Key.Abort(); }
                        })).ConfigureAwait(false);
                    }
                }
            }
            catch (OperationCanceledException) { }
            finally
            {
                lock (gate) clipboardWatcher = null;
            }
        }

    }
}
