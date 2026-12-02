// C++ 与 HLSL 共用有界状态布局；每宏块64个整数存储上下文与模式，像素采用补齐尺寸。
#ifdef __cplusplus
#define PI inline
#define PR(T,N) T& N
#define PA(N,S) int (&N)[S]
#define PO(N,S) int (&N)[S]
#define PC(N,S) const int (&N)[S]
#define PL
struct Picture { uint mw,mh,first,mb; int* work; int* pixels; };
inline int workAt(Picture& p,uint mb,uint slot) { return p.work[mb*64+slot]; }
inline void workSet(Picture& p,uint mb,uint slot,int value) { p.work[mb*64+slot]=value; }
inline int pixelAt(Picture& p,uint at) { return p.pixels[at]; }
inline void pixelSet(Picture& p,uint at,int value) { p.pixels[at]=value; }
#else
#define PI
#define PR(T,N) inout T N
#define PA(N,S) inout int N[S]
#define PO(N,S) out int N[S]
#define PC(N,S) in int N[S]
#define PL [loop]
struct Picture { uint mw,mh,first,mb; };
int workAt(inout Picture p,uint mb,uint slot) { return Work[mb*64+slot]; }
void workSet(inout Picture p,uint mb,uint slot,int value) { Work[mb*64+slot]=value; }
int pixelAt(inout Picture p,uint at) { return Pixels[at]; }
void pixelSet(inout Picture p,uint at,int value) { Pixels[at]=value; }
#endif
PI int limit(int value,int low,int high) { return value<low?low:(value>high?high:value); }
PI uint pixelIndex(PR(Picture,p),int plane,int x,int y) {
    uint w=p.mw*(plane==0?16:8),base=plane==0?0:p.mw*p.mh*(256+(plane-1)*64);
    // 即使着色器编译器推测执行未选中的读取，地址也始终在所属平面内。
    uint h=p.mh*(plane==0?16:8);
    return base+uint(limit(y,0,int(h)-1))*w+uint(limit(x,0,int(w)-1));
}
PI bool mbAvailable(PR(Picture,p),int mb) { return mb>=int(p.first) && mb<int(p.mb); }
PI bool leftAvailable(PR(Picture,p)) { return p.mb%p.mw>0 && mbAvailable(p,int(p.mb)-1); }
PI bool topAvailable(PR(Picture,p)) { return p.mb>=p.mw && mbAvailable(p,int(p.mb)-int(p.mw)); }
PI int neighborValue(PR(Picture,p),bool top,uint slot,int missing) {
    bool valid=top?topAvailable(p):leftAvailable(p);
    if(!valid) return missing;
    uint step=top?p.mw:1;
    return workAt(p,p.mb-(p.mb<step?p.mb:step),slot);
}
// 当前宏块内部只有已重建扫描位置可用；这尤其影响 I4x4 的右上参考。
PI bool sampleAvailable(PR(Picture,p),int x,int y,int currentBlock) {
    if(x<0 || y<0 || x>=int(p.mw*16) || y>=int(p.mh*16)) return false;
    uint mb=uint(y/16)*p.mw+uint(x/16);
    if(mb!=p.mb) return mbAvailable(p,int(mb));
    int raster=(y%16)/4*4+(x%16)/4,index=0;
    PL for(int k=0;k<16;++k) if(IntraScan[k]==raster) index=k;
    return index<currentBlock;
}
PI int neighborCount(PR(Picture,p),int plane,int block,bool top,int missing) {
    int side=plane==0?4:2,x=block%side,y=block/side,slot=plane==0?0:16+(plane-1)*4;
    if(top && y>0) return workAt(p,p.mb,uint(slot+block-side));
    if(!top && x>0) return workAt(p,p.mb,uint(slot+block-1));
    return neighborValue(p,top,uint(slot+(top?(side-1)*side+x:y*side+side-1)),missing);
}
