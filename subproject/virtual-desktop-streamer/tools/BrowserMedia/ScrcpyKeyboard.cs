using System.Security.Cryptography;
using System.Text;
using static System.Buffers.Binary.BinaryPrimitives;

namespace Aasc.Streamer.BrowserMedia;

// 仅允许网关创建固定的六键键盘。控制端不能提供 HID 描述符、设备编号或任意原始报告。
internal sealed class ScrcpyKeyboard(Stream control)
{
    private readonly ushort id=(ushort)RandomNumberGenerator.GetInt32(32768,65536);
    private readonly HashSet<byte> keys=[];
    private byte modifiers;
    internal bool Active {get;private set;}

    internal static byte[] Create(ushort id,string title,byte[] descriptor)
    {
        byte[] name=Encoding.ASCII.GetBytes(title);
        byte[] message=new byte[10+name.Length+descriptor.Length];
        message[0]=12;WriteUInt16BigEndian(message.AsSpan(1),id);
        message[7]=(byte)name.Length;name.CopyTo(message,8);
        WriteUInt16BigEndian(message.AsSpan(8+name.Length),(ushort)descriptor.Length);
        descriptor.CopyTo(message,10+name.Length);
        return message;
    }
    internal async Task Open(CancellationToken token)
    {
        if(Active)return;
        // 修饰键字节、一个保留字节和六个普通键。锁定灯由系统管理，不接受客户端的指示灯状态。
        byte[] descriptor=Convert.FromHexString("05010906A101050719E029E715002501750195088102"+
            "75089501810105081901290575019505910275039501910105071900296515002565750895068100C0");
        await control.WriteAsync(Create(id,"VD Keyboard",descriptor),token);
        Active=true;
    }
    private static int Usage(int code)=>code switch{
        >=29 and <=54=>code-29+4,>=8 and <=16=>code-8+30,7=>39,66=>40,111=>41,67=>42,61=>43,62=>44,
        69=>45,70=>46,71=>47,72=>48,73=>49,74=>51,75=>52,68=>53,55=>54,56=>55,76=>56,
        122=>74,92=>75,112=>76,123=>77,93=>78,22=>79,21=>80,20=>81,19=>82,
        113=>224,59=>225,57=>226,114=>228,60=>229,58=>230,_=>0};
    internal async Task Key(int code,bool down,CancellationToken token)
    {
        int usage=Usage(code);
        if(!Active || usage==0)return;
        if(usage>=224)
        {
            int mask=1<<(usage-224);
            modifiers=(byte)(down?modifiers|mask:modifiers&~mask);
        }
        else if(down)
        {
            if(keys.Count>=6 || !keys.Add((byte)usage))return;
        }
        else if(!keys.Remove((byte)usage))return;
        await Report(token);
    }
    private ValueTask Report(CancellationToken token)
    {
        byte[] msg=[13,0,0,0,8,modifiers,0,0,0,0,0,0,0];
        WriteUInt16BigEndian(msg.AsSpan(1),id);
        keys.CopyTo(msg,7);
        return control.WriteAsync(msg,token);
    }
    internal async Task Close(CancellationToken token)
    {
        if(!Active)return;
        keys.Clear();modifiers=0;
        await Report(token);
        byte[] message=[14,0,0];
        WriteUInt16BigEndian(message.AsSpan(1),id);
        await control.WriteAsync(message,token);
        Active=false;
    }
}
