#include "picture-storage.h"
#include "entropy-cabac.h"
#include "intra-predict.h"
static const int IntraCbp[48]={47,31,15,0,23,27,29,30,7,11,13,14,39,43,45,46,16,3,5,10,12,19,21,26,28,35,37,42,44,1,2,4,8,17,18,20,24,6,9,22,25,32,33,34,36,40,38,41};
PI int residual(PR(Entropy,e),PR(Picture,p),int plane,int block,int category,int count,PO(scan,16)) {
    int missing=e.cabac?1:-1;
    int a=neighborCount(p,plane,block,false,missing),b=neighborCount(p,plane,block,true,missing);
    if(e.cabac) {
        if(category==0 || category==3) {
            a=neighborValue(p,false,uint(44+plane),1);b=neighborValue(p,true,uint(44+plane),1);
        }
        return cabacResidual(e,category,count,a,b,scan);
    }
    int nc=a<0?(b<0?0:b):(b<0?a:(a+b+1)/2);
    // 固定残差长度分别实例化，避免 FXC 对动态长度的 VLC 双循环强制展开失败。
    if(count==4) return readCoefficients(e.r,4,-1,scan);
    if(count==15) return readCoefficients(e.r,15,nc,scan);
    return readCoefficients(e.r,16,nc,scan);
}
PI int dequant(PR(Entropy,e),int value,int qp,int position) {
    int category=(position%4)%2+(position/4)%2;
    int scale=DequantFactors[qp%6*3+category]*(1<<(qp/6));
    if(coreAbs(value)>(1<<20)/scale) { e.r.failed=1;return 0; }
    return value*scale;
}
PI void decodePcm(PR(Entropy,e),PR(Picture,p)) {
    // CABAC PCM 需要重启算术引擎，目前输入契约明确拒绝，不能误读为普通残差。
    if(e.cabac) { e.r.failed=1;return; }
    PL while(e.r.bit%8) if(bits(e.r,1)) e.r.failed=1;
    PL for(int plane=0;plane<3;++plane) {
        int side=plane==0?16:8;
        PL for(int y=0;y<side;++y) PL for(int x=0;x<side;++x) {
            uint at=pixelIndex(p,plane,int(p.mb%p.mw)*side+x,int(p.mb/p.mw)*side+y);
            pixelSet(p,at,int(bits(e.r,8)));
        }
    }
    PL for(uint i=0;i<24;++i) workSet(p,p.mb,i,16);
    workSet(p,p.mb,41,47);workSet(p,p.mb,42,0);workSet(p,p.mb,52,0);
    PL for(uint i=44;i<=46;++i) workSet(p,p.mb,i,1);
}
PI void decodePictureMb(PR(Entropy,e),PR(Picture,p),int chromaOffset) {
    PL for(uint i=0;i<64;++i) workSet(p,p.mb,i,0);
    PL for(uint i=24;i<40;++i) workSet(p,p.mb,i,2);
    workSet(p,p.mb,47,int(p.first));
    int type;
    if(e.cabac) type=cabacType(e,p); else type=int(ue(e.r));
    if(type>25 || type<0 || e.r.failed) { e.r.failed=1;return; }
    workSet(p,p.mb,40,type);
    if(type==25) { decodePcm(e,p);return; }
    if(type==0) {
        PL for(int block=0;block<16 && !e.r.failed;++block) {
            int raster=IntraScan[block],x=raster%4,y=raster/4;
            int a=x?workAt(p,p.mb,24+raster-1):neighborValue(p,false,uint(24+y*4+3),-1);
            int b=y?workAt(p,p.mb,24+raster-4):neighborValue(p,true,uint(24+12+x),-1);
            int mode=(a<0 || b<0)?2:(a<b?a:b),flag=0;
            if(e.cabac) flag=bin(e,68);else flag=int(bits(e.r,1));
            if(!flag) {
                int value=0;
                if(e.cabac) { PL for(int k=0;k<3;++k) value|=bin(e,69)<<k; }
                else value=int(bits(e.r,3));
                mode=value+(value>=mode?1:0);
            }
            workSet(p,p.mb,24+raster,mode);
        }
    }
    int chromaMode=0;
    if(e.cabac) chromaMode=cabacChroma(e,p);else chromaMode=int(ue(e.r));
    if(chromaMode>3) { e.r.failed=1;return; }
    workSet(p,p.mb,43,chromaMode);
    int cbp=0;
    if(type>0) cbp=((type-1)/12)*15+(((type-1)/4)%3)*16;
    else {
        if(e.cabac) cbp=cabacCbp(e,p);
        else { uint code=ue(e.r);if(code>=48) { e.r.failed=1;return; }cbp=IntraCbp[code]; }
    }
    workSet(p,p.mb,41,cbp);
    if(cbp || type>0) {
        int delta=0;
        if(e.cabac) delta=cabacDelta(e);else delta=se(e.r);
        if(delta< -26 || delta>25) { e.r.failed=1;return; }
        e.delta=delta;e.qp=(e.qp+delta+52)%52;
    } else e.delta=0;
    workSet(p,p.mb,42,e.qp);
    int coefficients[384],dcY[16],scan[16];
    PL for(int i=0;i<384;++i) coefficients[i]=0;
    PL for(int i=0;i<16;++i) dcY[i]=0;
    if(type>0) {
        int nz=residual(e,p,0,0,0,16,scan);workSet(p,p.mb,44,nz>0?1:0);
        PL for(int i=0;i<16;++i) dcY[CoefficientScan[i]]=scan[i];
        hadamard4(dcY);
        PL for(int i=0;i<16;++i) dcY[i]=coreShift(dequant(e,dcY[i],e.qp,0)+2,2);
    }
    PL for(int block=0;block<16 && !e.r.failed;++block) {
        int raster=IntraScan[block],start=type>0?1:0;
        if((cbp&(1<<(block/4)))!=0) {
            int nz=residual(e,p,0,raster,type>0?1:2,16-start,scan);
            workSet(p,p.mb,uint(raster),nz);
            PL for(int i=start;i<16;++i) coefficients[block*16+CoefficientScan[i]]=dequant(e,scan[i-start],e.qp,CoefficientScan[i]);
        }
        if(type>0) coefficients[block*16]=dcY[raster];
    }
    int cq=ChromaQp[limit(e.qp+chromaOffset,0,51)];
    if(cbp>>4) {
        PL for(int plane=1;plane<3;++plane) {
            int nz=residual(e,p,plane,0,3,4,scan);workSet(p,p.mb,uint(44+plane),nz>0?1:0);
            int dc[4];PL for(int i=0;i<4;++i) dc[i]=scan[i];coreHadamard(dc);
            PL for(int i=0;i<4;++i) coefficients[256+(plane-1)*64+i*16]=coreShift(dequant(e,dc[i],cq,0),1);
        }
    }
    if((cbp>>4)==2) {
        PL for(int plane=1;plane<3;++plane) PL for(int block=0;block<4;++block) {
            int nz=residual(e,p,plane,block,4,15,scan);workSet(p,p.mb,uint(16+(plane-1)*4+block),nz);
            PL for(int i=1;i<16;++i) coefficients[256+(plane-1)*64+block*16+CoefficientScan[i]]=dequant(e,scan[i-1],cq,CoefficientScan[i]);
        }
    }
    if(!e.r.failed) reconstructMb(p,coefficients,type,chromaMode,e.qp,chromaOffset);
}
PI void endSlice(PR(Entropy,e)) {
    if(e.cabac) return;
    if(bits(e.r,1)!=1) e.r.failed=1;
    if(e.r.end-e.r.bit>7) e.r.failed=1;
    PL while(e.r.bit<e.r.end && !e.r.failed) if(bits(e.r,1)!=0) e.r.failed=1;
}
