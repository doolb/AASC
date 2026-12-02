// H.264帧内算术核：C++标量执行用于核对GPU执行；标准解码器作为独立重建判据。
// 宏块内部及同切片外部边缘均使用已重建像素；跨切片边缘不可用。
#ifdef __cplusplus
#define CORE_INLINE inline
#define CORE_ARRAY(name, size) int (&name)[size]
#define CORE_OUTPUT(name, size) int (&name)[size]
#define CORE_LOOP
#else
#define CORE_INLINE
#define CORE_ARRAY(name, size) inout int name[size]
#define CORE_OUTPUT(name, size) out int name[size]
#define CORE_LOOP [loop]
#endif
static const int IntraScan[16]={0,1,4,5,2,3,6,7,8,9,12,13,10,11,14,15};
static const int QuantFactors[18]={13107,8066,5243,11916,7490,4660,10082,6554,4194,
    9362,5825,3647,8192,5243,3355,7282,4559,2893};
static const int DequantFactors[18]={10,13,16,11,14,18,13,16,20,14,18,23,16,20,25,18,23,29};
static const int ChromaQp[52]={0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,
    26,27,28,29,29,30,31,32,32,33,34,34,35,35,36,36,37,37,37,38,38,38,39,39,39,39};
CORE_INLINE int coreClip(int x) { return x<0 ? 0 : (x>255 ? 255 : x); }
// 显式向负无穷取整，避免C++和shader的负数除法/移位差异。
CORE_INLINE int coreShift(int x,int bits) { int d=1<<bits; return x>=0 ? x/d : -((-x+d-1)/d); }
CORE_INLINE int coreAbs(int x) { return x<0 ? -x : x; }
CORE_INLINE int coreQuant(int x,int factor,int shift) {
    int level=(coreAbs(x)*factor+(1<<shift)/3)/(1<<shift);
    return x<0 ? -level : level;
}
CORE_INLINE void coreTransform(CORE_ARRAY(v,16),bool inverse) {
    int t[16];
    CORE_LOOP for (int axis=0;axis<2;++axis) {
        CORE_LOOP for (int row=0;row<4;++row) {
            int a=v[row*4],b=v[row*4+1],c=v[row*4+2],d=v[row*4+3];
            if (inverse) {
                int e=a+c,f=a-c,g=coreShift(b,1)-d,h=b+coreShift(d,1);
                t[row]=e+h; t[4+row]=f+g; t[8+row]=f-g; t[12+row]=e-h;
            } else {
                int e=a+d,f=b+c,g=b-c,h=a-d;
                t[row]=e+f; t[4+row]=2*h+g; t[8+row]=e-f; t[12+row]=h-2*g;
            }
        }
        CORE_LOOP for (int i=0;i<16;++i) v[i]=t[i];
    }
}
CORE_INLINE void coreHadamard(CORE_ARRAY(v,4)) {
    int a=v[0]+v[1],b=v[0]-v[1],c=v[2]+v[3],d=v[2]-v[3];
    v[0]=a+c; v[1]=b+d; v[2]=a-c; v[3]=b-d;
}
// 边缘按 Y16/U8/V8 排列；掩码1为左边，2为上边。色度 DC 的右上/左下块
// 在两侧均可用时只使用各自的上/左参考，其余两个块取两侧平均。
CORE_INLINE int chromaDc(CORE_ARRAY(edges,64),int plane,int block,int available) {
    int top=0,left=0;
    CORE_LOOP for(int k=0;k<4;++k) {
        top+=edges[32+16+plane*8+(block%2)*4+k];
        left+=edges[16+plane*8+(block/2)*4+k];
    }
    if(available==0) return 128;
    if(available==1) return (left+2)/4;
    if(available==2) return (top+2)/4;
    if(block==1) return (top+2)/4;
    if(block==2) return (left+2)/4;
    return (left+top+4)/8;
}
CORE_INLINE void intraMacroblockEdges(CORE_ARRAY(source,384),int qp,CORE_ARRAY(edges,64),int available,CORE_OUTPUT(outputData,776)) {
    CORE_LOOP for (int i=0;i<776;++i) outputData[i]=0;
    // 亮度4×4 DC预测；输出重建按平面行序保存，供后续块读取。
    CORE_LOOP for (int block=0;block<16;++block) {
        int bx=(IntraScan[block]%4)*4,by=(IntraScan[block]/4)*4;
        int sum=0,count=0;
        CORE_LOOP for (int k=0;k<4;++k) {
            if (bx>0) { sum+=outputData[392+(by+k)*16+bx-1]; ++count; }
            if (by>0) { sum+=outputData[392+(by-1)*16+bx+k]; ++count; }
            if (bx==0 && (available&1)!=0) { sum+=edges[by+k]; ++count; }
            if (by==0 && (available&2)!=0) { sum+=edges[32+bx+k]; ++count; }
        }
        int prediction=count==0 ? 128 : (sum+count/2)/count;
        int v[16];
        CORE_LOOP for (int i=0;i<16;++i) v[i]=source[(by+i/4)*16+bx+i%4]-prediction;
        coreTransform(v,false);
        CORE_LOOP for (int i=0;i<16;++i) {
            int category=(i%4)%2+(i/4)%2;
            int q=coreQuant(v[i],QuantFactors[(qp%6)*3+category],15+qp/6);
            outputData[block*16+i]=q;
            v[i]=q*DequantFactors[(qp%6)*3+category]*(1<<(qp/6));
        }
        coreTransform(v,true);
        CORE_LOOP for (int i=0;i<16;++i)
            outputData[392+(by+i/4)*16+bx+i%4]=coreClip(prediction+coreShift(v[i]+32,6));
    }
    // 色度 DC 预测只使用宏块外边缘，四个子块独立推导。
    int cq=ChromaQp[qp];
    CORE_LOOP for (int plane=0;plane<2;++plane) {
        int transformed[64],dc[4];
        CORE_LOOP for (int block=0;block<4;++block) {
            int bx=(block%2)*4,by=(block/2)*4,v[16];
            int prediction=chromaDc(edges,plane,block,available);
            CORE_LOOP for (int i=0;i<16;++i) v[i]=source[256+plane*64+(by+i/4)*8+bx+i%4]-prediction;
            coreTransform(v,false); dc[block]=v[0];
            CORE_LOOP for (int i=0;i<16;++i) transformed[block*16+i]=v[i];
        }
        coreHadamard(dc);
        CORE_LOOP for (int i=0;i<4;++i) {
            dc[i]=coreQuant(dc[i],QuantFactors[(cq%6)*3],16+cq/6);
            outputData[384+plane*4+i]=dc[i];
        }
        coreHadamard(dc);
        CORE_LOOP for (int i=0;i<4;++i) dc[i]=coreShift(dc[i]*DequantFactors[(cq%6)*3]*(1<<(cq/6)),1);
        CORE_LOOP for (int block=0;block<4;++block) {
            int v[16]; v[0]=dc[block];
            CORE_LOOP for (int i=1;i<16;++i) {
                int category=(i%4)%2+(i/4)%2;
                int q=coreQuant(transformed[block*16+i],QuantFactors[(cq%6)*3+category],15+cq/6);
                outputData[256+plane*64+block*16+i]=q;
                v[i]=q*DequantFactors[(cq%6)*3+category]*(1<<(cq/6));
            }
            coreTransform(v,true);
            int bx=(block%2)*4,by=(block/2)*4;
            CORE_LOOP for (int i=0;i<16;++i)
                outputData[392+256+plane*64+(by+i/4)*8+bx+i%4]=coreClip(chromaDc(edges,plane,block,available)+coreShift(v[i]+32,6));
        }
    }
}
// 保留独立宏块参考入口，用于历史码流回归。
CORE_INLINE void intraMacroblock(CORE_ARRAY(source,384),int qp,CORE_OUTPUT(outputData,776)) {
    int edges[64];
    CORE_LOOP for(int i=0;i<64;++i) edges[i]=128;
    intraMacroblockEdges(source,qp,edges,0,outputData);
}
#undef CORE_INLINE
#undef CORE_ARRAY
#undef CORE_OUTPUT
#undef CORE_LOOP
