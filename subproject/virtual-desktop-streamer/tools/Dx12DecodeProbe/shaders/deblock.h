#include "deblock-tables.h"
// 全 I 码流：宏块外边界 bS=4，内部 4x4 边界 bS=3。先垂直后水平，保持标准顺序。
PI void filterSample(PR(Picture,p),uint at,int stride,int alpha,int beta,int tc0,bool strong,bool chroma) {
    int a[4],b[4];
    PL for(int i=0;i<4;++i) { a[i]=pixelAt(p,uint(int(at)-(i+1)*stride));b[i]=pixelAt(p,uint(int(at)+i*stride)); }
    if(coreAbs(a[0]-b[0])>=alpha || coreAbs(a[1]-a[0])>=beta || coreAbs(b[1]-b[0])>=beta) return;
    if(strong) {
        bool fine=!chroma && coreAbs(a[0]-b[0])<alpha/4+2;
        int na=(2*a[1]+a[0]+b[1]+2)/4,nb=(2*b[1]+b[0]+a[1]+2)/4;
        if(fine && coreAbs(a[2]-a[0])<beta) {
            na=(a[2]+2*a[1]+2*a[0]+2*b[0]+b[1]+4)/8;
            pixelSet(p,uint(int(at)-2*stride),(a[2]+a[1]+a[0]+b[0]+2)/4);
            pixelSet(p,uint(int(at)-3*stride),(2*a[3]+3*a[2]+a[1]+a[0]+b[0]+4)/8);
        }
        if(fine && coreAbs(b[2]-b[0])<beta) {
            nb=(b[2]+2*b[1]+2*b[0]+2*a[0]+a[1]+4)/8;
            pixelSet(p,uint(int(at)+stride),(b[2]+b[1]+b[0]+a[0]+2)/4);
            pixelSet(p,uint(int(at)+2*stride),(2*b[3]+3*b[2]+b[1]+b[0]+a[0]+4)/8);
        }
        pixelSet(p,uint(int(at)-stride),na);pixelSet(p,at,nb);return;
    }
    bool ap=!chroma && coreAbs(a[2]-a[0])<beta,aq=!chroma && coreAbs(b[2]-b[0])<beta;
    int tc=tc0+(chroma?1:0)+(ap?1:0)+(aq?1:0);
    int delta=limit(coreShift((b[0]-a[0])*4+a[1]-b[1]+4,3),-tc,tc);
    pixelSet(p,uint(int(at)-stride),coreClip(a[0]+delta));pixelSet(p,at,coreClip(b[0]-delta));
    if(ap) pixelSet(p,uint(int(at)-2*stride),a[1]+limit(coreShift(a[2]+(a[0]+b[0]+1)/2-2*a[1],1),-tc0,tc0));
    if(aq) pixelSet(p,uint(int(at)+stride),b[1]+limit(coreShift(b[2]+(a[0]+b[0]+1)/2-2*b[1],1),-tc0,tc0));
}
PI void deblockMb(PR(Picture,p)) {
    int mode=workAt(p,p.mb,48);if(mode==1) return;
    int alphaOffset=workAt(p,p.mb,49),betaOffset=workAt(p,p.mb,50);
    PL for(int axis=0;axis<2;++axis) PL for(int plane=0;plane<3;++plane) {
        int side=plane==0?16:8,qp=workAt(p,p.mb,plane==0?42:52);
        PL for(int edge=0;edge<side;edge+=4) {
            int avgQp=qp;
            if(edge==0) {
                if(axis==0 && p.mb%p.mw==0) continue;
                if(axis==1 && p.mb<p.mw) continue;
                uint neighbor=p.mb-(axis==0?1:p.mw);
                if(mode==2 && workAt(p,neighbor,47)!=workAt(p,p.mb,47)) continue;
                avgQp=(qp+workAt(p,neighbor,plane==0?42:52)+1)/2;
            }
            int ia=limit(avgQp+alphaOffset,0,51)+12,ib=limit(avgQp+betaOffset,0,51)+12;
            int alpha=FilterAlpha[ia],beta=FilterBeta[ib];
            if(alpha==0 || beta==0) continue;
            PL for(int k=0;k<side;++k) {
                int x=int(p.mb%p.mw)*side+(axis==0?edge:k),y=int(p.mb/p.mw)*side+(axis==0?k:edge);
                filterSample(p,pixelIndex(p,plane,x,y),axis==0?1:int(p.mw)*side,alpha,beta,FilterTc[ia][3],edge==0,plane!=0);
            }
        }
    }
}
