#pragma once
#include "cavlc.h"
namespace probe::h264 {
#include "shaders/intra-core.h"
inline std::vector<int32_t> intraReference(const std::vector<int32_t>& yuv,unsigned w,unsigned h,int qp,bool bands=false) {
    if (qp<0 || qp>51 || yuv.size()!=size_t(w)*h*3/2) throw std::runtime_error("invalid intra reference");
    const unsigned mw=(w+15)/16,mh=(h+15)/16;
    std::vector<int32_t> result(size_t(mw)*mh*intraStride);
    for (unsigned my=0;my<mh;++my) for (unsigned mx=0;mx<mw;++mx) {
        int source[384],encoded[776];
        for (unsigned plane=0;plane<3;++plane) {
            const unsigned side=plane==0 ? 16 : 8,pw=plane==0 ? w : w/2,ph=plane==0 ? h : h/2;
            const unsigned from=plane==0 ? 0 : w*h+(plane-1)*w*h/4,to=plane==0 ? 0 : 256+(plane-1)*64;
            for (unsigned i=0;i<side*side;++i)
                source[to+i]=yuv[from+std::min(my*side+i/side,ph-1)*pw+std::min(mx*side+i%side,pw-1)];
        }
        int edges[64]; std::fill(edges,edges+64,128);
        const unsigned rows=(mh+15)/16;
        const bool left=bands && mx>0,top=bands && my%rows>0;
        for(unsigned plane=0;plane<3;++plane) {
            const unsigned side=plane==0?16:8,offset=plane==0?0:256+(plane-1)*64;
            const unsigned edge=plane==0?0:16+(plane-1)*8;
            for(unsigned k=0;k<side;++k) {
                if(left) edges[edge+k]=result[(my*mw+mx-1)*intraStride+392+offset+k*side+side-1];
                if(top) edges[32+edge+k]=result[((my-1)*mw+mx)*intraStride+392+offset+(side-1)*side+k];
            }
        }
        intraMacroblockEdges(source,qp,edges,(left?1:0)|(top?2:0),encoded);
        std::copy(encoded,encoded+776,result.begin()+(my*mw+mx)*intraStride);
    }
    return result;
}
inline std::vector<int32_t> reconstructed(const std::vector<int32_t>& blocks,unsigned w,unsigned h) {
    const unsigned mw=(w+15)/16;
    if (blocks.size()!=size_t(mw)*((h+15)/16)*intraStride) throw std::runtime_error("invalid reconstructed blocks");
    std::vector<int32_t> yuv(size_t(w)*h*3/2);
    for (unsigned plane=0;plane<3;++plane) {
        const unsigned side=plane==0 ? 16 : 8,pw=plane==0 ? w : w/2,ph=plane==0 ? h : h/2;
        const unsigned to=plane==0 ? 0 : w*h+(plane-1)*w*h/4,from=392+(plane==0 ? 0 : 256+(plane-1)*64);
        for (unsigned y=0;y<ph;++y) for (unsigned x=0;x<pw;++x)
            yuv[to+y*pw+x]=blocks[((y/side)*mw+x/side)*intraStride+from+(y%side)*side+x%side];
    }
    return yuv;
}
}
