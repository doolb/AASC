namespace VirtualDesktopClient.Media;

// 仅识别 Annex-B NAL 边界，不把普通负载中的 0x65 误认为关键帧。

internal static class AnnexB
{
    public static bool HasIdr(ReadOnlySpan<byte> data)
    {
        for(int i=0;i+3<data.Length;i++) {
            if(data[i]!=0||data[i+1]!=0)continue;
            int header=data[i+2]==1?i+3:i+4<data.Length&&data[i+2]==0&&data[i+3]==1?i+4:-1;
            if(header>=0&&(data[header]&31)==5)return true;
        }
        return false;
    }
}
