using System.Buffers.Binary;
using System.Net;
using System.Net.Sockets;
using System.Text.Json;

namespace Aasc.Streamer.BrowserMedia;

internal static class OriginalTunnelProgram
{
    public static async Task<int> Run(string[] args)
    {
        if(args.Length!=4 || !IPAddress.TryParse(args[1],out var bind) || !IsLocal(bind) || !int.TryParse(args[2],out int port) || (port!=0 && (port<1024 || port>65534 || (port&1)!=0)))return 2;
        using var stop=new CancellationTokenSource();object outputGate=new();
        void Reply(string type,object? data,string? error)
        {
            string? value=data==null?null:data is string text?text:JsonSerializer.Serialize(data);
            lock(outputGate)Console.WriteLine(JsonSerializer.Serialize(new{type,data=value,error}));
        }
        OriginalTunnelPeer? peer=null;
        try {
            peer=new OriginalTunnelPeer(bind,port,args[3],Reply,stop);
            var input=Console.OpenStandardInput();var header=new byte[5];
            while(!stop.IsCancellationRequested) {
                int first=await input.ReadAsync(header.AsMemory(0,1),stop.Token);if(first==0)break;
                await input.ReadExactlyAsync(header.AsMemory(1),stop.Token);
                int length=BinaryPrimitives.ReadInt32LittleEndian(header.AsSpan(1));
                if(header[0]!=5 || length<1 || length>131072)throw new InvalidDataException("invalid_original_pipe_packet");
                var bytes=new byte[length];await input.ReadExactlyAsync(bytes,stop.Token);await peer.SignalAsync(bytes);
            }
            return peer.Failed?1:0;
        } catch(OperationCanceledException) when(stop.IsCancellationRequested) {return peer?.Failed==true?1:0;}
        catch(Exception error) {Reply("rtc.error",null,error.GetType().Name);return 1;}
        finally {if(peer!=null)try{await peer.StopAsync();}catch(Exception){}}
    }

    private static bool IsLocal(IPAddress address)
    {
        if(address.AddressFamily!=AddressFamily.InterNetwork)return false;
        byte[] b=address.GetAddressBytes();
        return b[0]==127 || b[0]==10 || (b[0]==172 && b[1]>=16 && b[1]<=31) || (b[0]==192 && b[1]==168) || (b[0]==169 && b[1]==254);
    }
}
