using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Text;
using Aasc.Streamer.Plugin.Sdk;

namespace Aasc.Streamer.Plugin.RemoteGamepad
{
    /// <summary>单路H264在内存中封装；每个完整IDR独立一个fragment，尺寸变化先发新初始化段。</summary>
    internal sealed class Fmp4Muxer
    {
        private int generation=-1;
        private uint sequence;
        public string Mime { get; private set; } = "";
        public IEnumerable<byte[]> Push(DesktopVideoFrame frame)
        {
            List<byte[]> nals=Split(frame.AnnexB);
            if(generation!=frame.Generation)
            {
                byte[] sps=nals.FirstOrDefault(n=>(n[0]&31)==7) ?? throw new InvalidDataException("缺少SPS");
                byte[] pps=nals.FirstOrDefault(n=>(n[0]&31)==8) ?? throw new InvalidDataException("缺少PPS");
                if(sps.Length<4 || sps.Length>65535 || pps.Length>65535) throw new InvalidDataException("参数集长度无效");
                // MIME 必须取自真实 SPS，浏览器才能在首个初始化段前建立正确的 SourceBuffer。
                Mime="video/mp4; codecs=\"avc1."+sps[1].ToString("X2")+sps[2].ToString("X2")+sps[3].ToString("X2")+"\"";
                yield return Init(frame.Width,frame.Height,sps,pps); generation=frame.Generation;
            }
            byte[] sample=Join(nals.Where(n=>(n[0]&31)!=7 && (n[0]&31)!=8).Select(n=>Join(U32((uint)n.Length),n)).ToArray());
            byte[] Fragment(uint offset) => Box("moof",Full("mfhd",0,0,U32(++sequence)),Box("traf",
                Full("tfhd",0,0x020000,U32(1)),Full("tfdt",1,0,U64((ulong)frame.Timestamp100ns)),
                Full("trun",0,0x000701,U32(1),U32(offset),U32(checked((uint)frame.Duration100ns)),U32((uint)sample.Length),U32(frame.KeyFrame?0x02000000u:0x01010000u))));
            byte[] moof=Fragment(0); --sequence; moof=Fragment((uint)moof.Length+8);
            yield return Join(moof,Box("mdat",sample));
        }
        internal static List<byte[]> Split(byte[] data)
        {
            List<byte[]> nals=new List<byte[]>(); int start=-1;
            for(int i=0;i+2<data.Length;i++)
            {
                if(data[i]!=0 || data[i+1]!=0) continue;
                int prefix=data[i+2]==1?3:(i+3<data.Length && data[i+2]==0 && data[i+3]==1?4:0);
                if(prefix==0) continue;
                if(start>=0 && i>start) nals.Add(data.Skip(start).Take(i-start).ToArray());
                start=i+prefix; i=start-1;
            }
            if(start>=0 && start<data.Length) nals.Add(data.Skip(start).ToArray());
            if(nals.Count==0) throw new InvalidDataException("无效AnnexB帧"); return nals;
        }
        private static byte[] Init(int width,int height,byte[] sps,byte[] pps)
        {
            byte[] matrix=Join(U32(65536),U32(0),U32(0),U32(0),U32(65536),U32(0),U32(0),U32(0),U32(0x40000000));
            byte[] avcc=Box("avcC",new byte[]{1,sps[1],sps[2],sps[3],255,225},U16(sps.Length),sps,new byte[]{1},U16(pps.Length),pps);
            byte[] avc=Box("avc1",new byte[6],U16(1),new byte[16],U16(width),U16(height),U32(0x00480000),U32(0x00480000),U32(0),U16(1),new byte[32],U16(24),U16(65535),avcc);
            byte[] stbl=Box("stbl",Full("stsd",0,0,U32(1),avc),Full("stts",0,0,U32(0)),Full("stsc",0,0,U32(0)),Full("stsz",0,0,U32(0),U32(0)),Full("stco",0,0,U32(0)));
            byte[] minf=Box("minf",Full("vmhd",0,1,new byte[8]),Box("dinf",Full("dref",0,0,U32(1),Full("url ",0,1))),stbl);
            byte[] mdia=Box("mdia",Full("mdhd",0,0,U32(0),U32(0),U32(10000000),U32(0),U16(0x55c4),U16(0)),
                Full("hdlr",0,0,U32(0),Encoding.ASCII.GetBytes("vide"),new byte[12],Encoding.ASCII.GetBytes("AASC Video\0")),minf);
            byte[] trak=Box("trak",Full("tkhd",0,7,U32(0),U32(0),U32(1),U32(0),U32(0),new byte[8],new byte[8],matrix,U32((uint)width<<16),U32((uint)height<<16)),mdia);
            return Join(Box("ftyp",Encoding.ASCII.GetBytes("isom"),U32(512),Encoding.ASCII.GetBytes("isomiso6avc1mp41")),
                Box("moov",Full("mvhd",0,0,U32(0),U32(0),U32(10000000),U32(0),U32(65536),U16(256),new byte[10],matrix,new byte[24],U32(2)),trak,
                Box("mvex",Full("trex",0,0,U32(1),U32(1),U32(0),U32(0),U32(0)))));
        }
        private static byte[] U16(int n) => new[]{(byte)(n>>8),(byte)n};
        private static byte[] U32(uint n) => new[]{(byte)(n>>24),(byte)(n>>16),(byte)(n>>8),(byte)n};
        private static byte[] U64(ulong n) => Join(U32((uint)(n>>32)),U32((uint)n));
        private static byte[] Full(string name,byte version,uint flags,params byte[][] data) => Box(name,Join(new[]{version,(byte)(flags>>16),(byte)(flags>>8),(byte)flags},Join(data)));
        private static byte[] Box(string name,params byte[][] data) { byte[] body=Join(data);return Join(U32((uint)body.Length+8),Encoding.ASCII.GetBytes(name),body); }
        private static byte[] Join(params byte[][] parts) { using(MemoryStream stream=new MemoryStream()) { foreach(byte[] part in parts)stream.Write(part,0,part.Length);return stream.ToArray(); } }
    }
}
