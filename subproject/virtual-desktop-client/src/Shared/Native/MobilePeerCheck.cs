using System.Buffers.Binary;
using System.IO;
using System.Security.Authentication;
using Org.BouncyCastle.Crypto.Agreement.JPake;
using Org.BouncyCastle.Math;

namespace VirtualDesktopClient.Native;

// 使用现有 Bouncy Castle J-PAKE 完成首次双向证明和密钥确认。只有通过认证的 TLS 才承载插件令牌。
// 双方独立构建参与者标识，不接受网络给出的证书摘要或组参数。身份包含实际 TLS 证书、方向、版本与线路。
internal static class MobilePeerCheck
{
    internal static async Task Confirm(Stream tls,byte[] digest,bool host,bool gateway,
        string own,string peer,CancellationToken token)
    {
        string id=(gateway?"vd-gateway/2/":"vd-mobile/2/")+(host?own+"/"+peer:peer+"/"+own);
        string phone=id+"/phone",viewer=id+"/viewer",remote=host?viewer:phone;
        char[] secret=new char[64];
        JPakeParticipant participant;
        try
        {
            if(!Convert.TryToHexString(digest,secret,out int n) || n!=secret.Length)throw new AuthenticationException();
            participant=new JPakeParticipant(host?phone:viewer,secret);
        }
        finally{Array.Clear(secret);}
        // 库按固定顺序完成三轮校验。每轮使用新的数据，口令和派生密钥从不作为这三轮的负载。
        var first=participant.CreateRound1PayloadToSend();
        await Write(tls,[first.Gx1,first.Gx2,..first.KnowledgeProofForX1,..first.KnowledgeProofForX2],token).ConfigureAwait(false);
        var a=await Read(tls,6,token).ConfigureAwait(false);
        participant.ValidateRound1PayloadReceived(new JPakeRound1Payload(remote,a[0],a[1],[a[2],a[3]],[a[4],a[5]]));
        token.ThrowIfCancellationRequested();
        var second=participant.CreateRound2PayloadToSend();
        await Write(tls,[second.A,..second.KnowledgeProofForX2s],token).ConfigureAwait(false);
        var b=await Read(tls,3,token).ConfigureAwait(false);
        participant.ValidateRound2PayloadReceived(new JPakeRound2Payload(remote,b[0],[b[1],b[2]]));
        token.ThrowIfCancellationRequested();
        var material=participant.CalculateKeyingMaterial();
        var final=participant.CreateRound3PayloadToSend(material);
        await Write(tls,[final.MacTag],token).ConfigureAwait(false);
        var c=await Read(tls,1,token).ConfigureAwait(false);
        participant.ValidateRound3PayloadReceived(new JPakeRound3Payload(remote,c[0]),material);
    }

    // 库默认使用 3072 位组。每个整数采用库的有符号表示，至多一个额外符号字节。
    private const int MaxBytes=385;
    private static async Task Write(Stream tls,BigInteger[] fields,CancellationToken token)
    {
        using var data=new MemoryStream();
        foreach(var field in fields)
        {
            byte[] bytes=field.ToByteArray();
            if(bytes.Length is <1 or >MaxBytes)throw new InvalidDataException();
            data.WriteByte((byte)(bytes.Length>>8));data.WriteByte((byte)bytes.Length);
            data.Write(bytes);
        }
        await tls.WriteAsync(data.GetBuffer().AsMemory(0,(int)data.Length),token).ConfigureAwait(false);
    }
    private static async Task<BigInteger[]> Read(Stream tls,int count,CancellationToken token)
    {
        var result=new BigInteger[count];
        byte[] header=new byte[2],buffer=new byte[MaxBytes];
        for(int i=0;i<count;i++)
        {
            await tls.ReadExactlyAsync(header,token).ConfigureAwait(false);
            int n=BinaryPrimitives.ReadUInt16BigEndian(header);
            if(n is <1 or >MaxBytes)throw new InvalidDataException();
            await tls.ReadExactlyAsync(buffer.AsMemory(0,n),token).ConfigureAwait(false);
            var value=new BigInteger(buffer,0,n);
            if((count!=1 && value.SignValue<0) || !value.ToByteArray().AsSpan().SequenceEqual(buffer.AsSpan(0,n)))
                throw new InvalidDataException();
            result[i]=value;
        }
        return result;
    }
}
