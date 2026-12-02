#include "cabac-tables.h"
struct Entropy { Reader r; int cabac,range,offset,qp,delta;
#ifdef __cplusplus
    int context[460];
#endif
};
#ifdef __cplusplus
inline int contextAt(Entropy& e,int index) { return e.context[index]; }
inline void contextSet(Entropy& e,int index,int value) { e.context[index]=value; }
#else
// 每组只有一个切片解码线程；组共享数组允许动态索引，避免 FXC 将结构体数组展开成巨型选择树。
groupshared int Contexts[460];
int contextAt(inout Entropy e,int index) { return Contexts[index]; }
void contextSet(inout Entropy e,int index,int value) { Contexts[index]=value; }
#endif
PI void renormalize(PR(Entropy,e)) {
    PL for(int i=0;i<8 && e.range<256 && !e.r.failed;++i) { e.range*=2;e.offset=e.offset*2+int(bits(e.r,1)); }
    if(e.range<256 || e.offset>=e.range) e.r.failed=1;
}
PI int bin(PR(Entropy,e),int context) {
    if(context<0 || context>=460 || e.r.failed) { e.r.failed=1;return 0; }
    int packed=contextAt(e,context),state=packed/2,mps=packed%2;
    int lps=CabacRange[state][(e.range>>6)&3],value=mps;
    e.range-=lps;
    if(e.offset>=e.range) {
        e.offset-=e.range;e.range=lps;value=1-mps;
        if(state==0) mps=1-mps;
        state=CabacTransition[state][0];
    } else state=CabacTransition[state][1];
    contextSet(e,context,state*2+mps);renormalize(e);return value;
}
PI int bypass(PR(Entropy,e)) {
    e.offset=e.offset*2+int(bits(e.r,1));
    if(e.offset>=e.range) { e.offset-=e.range;return 1; }
    return 0;
}
PI int terminate(PR(Entropy,e)) {
    e.range-=2;
    if(e.offset>=e.range) return 1;
    renormalize(e);return 0;
}
PI void entropyStart(PR(Entropy,e)) {
    if(e.cabac==0) return;
    PL for(int i=0;i<460;++i) {
        int init=limit(coreShift(CabacInit[i][0]*e.qp,4)+CabacInit[i][1],1,126);
        contextSet(e,i,init<=63?(63-init)*2:(init-64)*2+1);
    }
    e.range=510;e.offset=int(bits(e.r,9));
    if(e.offset>=510) e.r.failed=1;
}
PI int cabacType(PR(Entropy,e),PR(Picture,p)) {
    int context=3+(neighborValue(p,false,40,0)>0?1:0)+(neighborValue(p,true,40,0)>0?1:0);
    if(bin(e,context)==0) return 0;
    if(terminate(e)) return 25;
    int type=1+12*bin(e,6);
    if(bin(e,7)) type+=4+4*bin(e,8);
    int high=bin(e,9),low=bin(e,10);return type+2*high+low;
}
PI int cabacChroma(PR(Entropy,e),PR(Picture,p)) {
    int context=64+(neighborValue(p,false,43,0)>0?1:0)+(neighborValue(p,true,43,0)>0?1:0);
    if(!bin(e,context)) return 0;
    if(!bin(e,67)) return 1;
    return 2+bin(e,67);
}
PI int cabacCbp(PR(Entropy,e),PR(Picture,p)) {
    int result=0,left=neighborValue(p,false,41,47),top=neighborValue(p,true,41,47);
    PL for(int k=0;k<4;++k) {
        int a=k%2?((result>>(k-1))&1):((left>>(k+1))&1);
        int b=k/2?((result>>(k-2))&1):((top>>(k+2))&1);
        result|=bin(e,73+(1-a)+2*(1-b))<<k;
    }
    left=neighborValue(p,false,41,0)>>4;top=neighborValue(p,true,41,0)>>4;
    if(bin(e,77+(left>0?1:0)+(top>0?2:0))) result|=(1+bin(e,81+(left==2?1:0)+(top==2?2:0)))<<4;
    return result;
}
PI int cabacDelta(PR(Entropy,e)) {
    if(!bin(e,60+(e.delta!=0?1:0))) return 0;
    int value=1;
    PL while(value<103 && !e.r.failed) { if(!bin(e,value==1?62:63)) break; ++value; }
    if(value>=103) e.r.failed=1;
    return value%2?(value+1)/2:-value/2;
}
PI int cabacResidual(PR(Entropy,e),int category,int count,int a,int b,PO(scan,16)) {
    static const int cbf[5]={85,89,93,97,101};
    static const int significant[5]={105,120,134,149,152};
    static const int last[5]={166,181,195,210,213};
    static const int level[5]={227,237,247,257,266};
    for(int i=0;i<16;++i) scan[i]=0;
    if(!bin(e,cbf[category]+(a!=0?1:0)+(b!=0?2:0))) return 0;
    int positions[16],total=0;
    PL for(int i=0;i<count;++i) {
        if(i==count-1) { positions[total++]=i;break; }
        if(bin(e,significant[category]+i)) {
            positions[total++]=i;
            if(bin(e,last[category]+i)) break;
        }
    }
    int ones=1,large=0;
    PL for(int n=total-1;n>=0 && !e.r.failed;--n) {
        int magnitude=1;
        if(bin(e,level[category]+ones)) {
            magnitude=2;int context=level[category]+5+large;
            PL while(magnitude<15 && !e.r.failed) { if(!bin(e,context)) break;++magnitude; }
            if(magnitude==15) {
                int suffix=0;
                PL while(suffix<15 && !e.r.failed) { if(!bypass(e)) break;++suffix; }
                if(suffix>=15) { e.r.failed=1;return 0; }
                int extra=0;
                PL for(int bit=0;bit<suffix;++bit) extra=extra*2+bypass(e);
                magnitude+=(1<<suffix)-1+extra;
            }
            ones=0;large=limit(large+1,0,category==3?3:4);
        } else if(ones) ones=limit(ones+1,0,4);
        if(magnitude>32767) { e.r.failed=1;return 0; }
        int sign=bypass(e);scan[positions[n]]=sign?-magnitude:magnitude;
    }
    return total;
}
