// 一个切片使用一个线程组；只把宏块内独立算术分给lane，保留重建依赖顺序。
groupshared int Source[384];
groupshared int OutputData[776];
groupshared int Edges[64];
groupshared int Work[64];
groupshared int Temp[64];
groupshared int ChromaDC[4];
int4 transformRow(int4 v,bool inverse) {
    if(inverse) {
        int e=v.x+v.z,f=v.x-v.z,g=coreShift(v.y,1)-v.w,h=v.y+coreShift(v.w,1);
        return int4(e+h,f+g,f-g,e-h);
    }
    int e=v.x+v.w,f=v.y+v.z,g=v.y-v.z,h=v.x-v.w;
    return int4(e+f,2*h+g,e-f,h-2*g);
}
// 每个4x4块由四个行lane处理；写转置结果后统一同步再进行第二遍。
void transformCooperative(uint lane,uint blocks,bool inverse) {
    if(lane<blocks*4) {
        uint row=lane%4,base=(lane/4)*16;
        int4 v=int4(Work[base+row*4],Work[base+row*4+1],Work[base+row*4+2],Work[base+row*4+3]);
        int4 t=transformRow(v,inverse);
        Temp[base+row]=t.x;Temp[base+4+row]=t.y;Temp[base+8+row]=t.z;Temp[base+12+row]=t.w;
    }
    GroupMemoryBarrierWithGroupSync();
    if(lane<blocks*4) {
        uint row=lane%4,base=(lane/4)*16;
        int4 v=int4(Temp[base+row*4],Temp[base+row*4+1],Temp[base+row*4+2],Temp[base+row*4+3]);
        int4 t=transformRow(v,inverse);
        Work[base+row]=t.x;Work[base+4+row]=t.y;Work[base+8+row]=t.z;Work[base+12+row]=t.w;
    }
    GroupMemoryBarrierWithGroupSync();
}
int lumaPrediction(uint bx,uint by,uint available) {
    int sum=0,count=0;
    [unroll] for(uint k=0;k<4;++k) {
        if(bx>0) { sum+=OutputData[392+(by+k)*16+bx-1];++count; }
        if(by>0) { sum+=OutputData[392+(by-1)*16+bx+k];++count; }
        if(bx==0 && (available&1)!=0) { sum+=Edges[by+k];++count; }
        if(by==0 && (available&2)!=0) { sum+=Edges[32+bx+k];++count; }
    }
    return count==0?128:(sum+count/2)/count;
}
int chromaPrediction(uint plane,uint block,uint available) {
    int top=0,left=0;
    [unroll] for(uint k=0;k<4;++k) {
        top+=Edges[48+plane*8+(block%2)*4+k];
        left+=Edges[16+plane*8+(block/2)*4+k];
    }
    if(available==0) return 128;
    if(available==1) return (left+2)/4;
    if(available==2) return (top+2)/4;
    if(block==1) return (top+2)/4;
    if(block==2) return (left+2)/4;
    return (left+top+4)/8;
}
int hadamardElement(int a,int b,int c,int d,uint index) {
    int signX=(index&1)!=0?-1:1,signY=(index&2)!=0?-1:1;
    return a+signX*b+signY*c+signX*signY*d;
}
void macroblockCooperative(uint lane,int qp,uint available) {
    [loop] for(uint block=0;block<16;++block) {
        uint bx=(IntraScan[block]%4)*4,by=(IntraScan[block]/4)*4;
        int prediction=0;
        if(lane<16) {
            prediction=lumaPrediction(bx,by,available);
            Work[lane]=Source[(by+lane/4)*16+bx+lane%4]-prediction;
        }
        GroupMemoryBarrierWithGroupSync();
        transformCooperative(lane,1,false);
        if(lane<16) {
            uint category=(lane%4)%2+(lane/4)%2;
            int q=coreQuant(Work[lane],QuantFactors[(qp%6)*3+category],15+qp/6);
            OutputData[block*16+lane]=q;
            Work[lane]=q*DequantFactors[(qp%6)*3+category]*(1<<(qp/6));
        }
        GroupMemoryBarrierWithGroupSync();
        transformCooperative(lane,1,true);
        if(lane<16) OutputData[392+(by+lane/4)*16+bx+lane%4]=coreClip(prediction+coreShift(Work[lane]+32,6));
        GroupMemoryBarrierWithGroupSync();
    }
    int cq=ChromaQp[qp];
    [loop] for(uint plane=0;plane<2;++plane) {
        uint block=lane/16,i=lane%16,bx=(block%2)*4,by=(block/2)*4;
        int prediction=chromaPrediction(plane,block,available);
        Work[lane]=Source[256+plane*64+(by+i/4)*8+bx+i%4]-prediction;
        GroupMemoryBarrierWithGroupSync();
        transformCooperative(lane,4,false);
        if(lane<4) {
            int dc=hadamardElement(Work[0],Work[16],Work[32],Work[48],lane);
            OutputData[384+plane*4+lane]=coreQuant(dc,QuantFactors[(cq%6)*3],16+cq/6);
        }
        GroupMemoryBarrierWithGroupSync();
        if(lane<4) {
            uint b=384+plane*4;
            int dc=hadamardElement(OutputData[b],OutputData[b+1],OutputData[b+2],OutputData[b+3],lane);
            ChromaDC[lane]=coreShift(dc*DequantFactors[(cq%6)*3]*(1<<(cq/6)),1);
        }
        GroupMemoryBarrierWithGroupSync();
        if(i==0) Work[lane]=ChromaDC[block];
        if(i!=0) {
            uint category=(i%4)%2+(i/4)%2;
            int q=coreQuant(Work[lane],QuantFactors[(cq%6)*3+category],15+cq/6);
            OutputData[256+plane*64+lane]=q;
            Work[lane]=q*DequantFactors[(cq%6)*3+category]*(1<<(cq/6));
        }
        GroupMemoryBarrierWithGroupSync();
        transformCooperative(lane,4,true);
        OutputData[392+256+plane*64+(by+i/4)*8+bx+i%4]=coreClip(prediction+coreShift(Work[lane]+32,6));
        GroupMemoryBarrierWithGroupSync();
    }
}
