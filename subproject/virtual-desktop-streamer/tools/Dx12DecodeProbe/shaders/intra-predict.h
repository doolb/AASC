// 预测参考数组索引0保存左上，1..16保存上/左；缺失参考初始化为128。
PI void edgeSamples(PR(Picture,p),int plane,int bx,int by,int side,int block,PO(t,17),PO(l,17),PR(int,available)) {
    int scale=plane==0?16:8,mx=int(p.mb%p.mw)*scale,my=int(p.mb/p.mw)*scale;
    int x=mx+bx,y=my+by;
    bool top=plane==0?sampleAvailable(p,x,y-1,block):topAvailable(p);
    bool left=plane==0?sampleAvailable(p,x-1,y,block):leftAvailable(p);
    available=(left?1:0)|(top?2:0);
    PL for(int i=0;i<17;++i) { t[i]=128;l[i]=128; }
    bool corner=plane==0?sampleAvailable(p,x-1,y-1,block):(left && top && mbAvailable(p,int(p.mb)-int(p.mw)-1));
    if(corner) { t[0]=pixelAt(p,pixelIndex(p,plane,x-1,y-1));l[0]=t[0]; }
    PL for(int i=0;i<side;++i) {
        if(top) t[i+1]=pixelAt(p,pixelIndex(p,plane,x+i,y-1));
        if(left) l[i+1]=pixelAt(p,pixelIndex(p,plane,x-1,y+i));
    }
    if(side==4) PL for(int i=4;i<8;++i) {
        if(sampleAvailable(p,x+i,y-1,block)) t[i+1]=pixelAt(p,pixelIndex(p,plane,x+i,y-1));
        else t[i+1]=t[4];
        l[i+1]=l[4];
    }
}
PI int verticalRight(PC(t,17),PC(l,17),int x,int y) {
    int z=2*x-y;
    if(z>=0) {
        int k=x-y/2;
        if((z&1)==0) return (t[k]+t[k+1]+1)/2;
        return (t[k-1]+2*t[k]+t[k+1]+2)/4;
    }
    if(z==-1) return (l[1]+2*t[0]+t[1]+2)/4;
    int k=y-2*x;
    return (l[k]+2*l[k-1]+l[k-2]+2)/4;
}
PI int predict4(PC(t,17),PC(l,17),int mode,int x,int y,int available) {
    switch(mode) {
    case 0:return t[x+1];
    case 1:return l[y+1];
    case 2: {
        int sum=0,count=0;
        PL for(int k=1;k<=4;++k) {
            if(available&1) { sum+=l[k];count+=1; }
            if(available&2) { sum+=t[k];count+=1; }
        }
        return count?(sum+count/2)/count:128;
    }
    case 3: { int k=x+y+1;return (t[k]+2*t[k+1]+t[limit(k+2,0,8)]+2)/4; }
    case 4:
        if(x>y) { int k=x-y;return (t[k-1]+2*t[k]+t[k+1]+2)/4; }
        if(y>x) { int k=y-x;return (l[k-1]+2*l[k]+l[k+1]+2)/4; }
        return (l[1]+2*t[0]+t[1]+2)/4;
    case 5:return verticalRight(t,l,x,y);
    case 6:return verticalRight(l,t,y,x);
    case 7: {
        int k=x+y/2+1;
        return y%2?(t[k]+2*t[k+1]+t[k+2]+2)/4:(t[k]+t[k+1]+1)/2;
    }
    case 8: {
        int k=y+x/2+1,a=l[limit(k,0,4)],b=l[limit(k+1,0,4)],c=l[limit(k+2,0,4)];
        return x%2?(a+2*b+c+2)/4:(a+b+1)/2;
    }
    default:return 128;
    }
}
PI int predictLarge(PC(t,17),PC(l,17),int mode,int side,int x,int y,int available,bool chroma) {
    if(mode==0) return t[x+1];
    if(mode==1) return l[y+1];
    if(mode==3) {
        int h=0,v=0,half=side/2;
        PL for(int i=1;i<=half;++i) { h+=i*(t[half+i]-t[half-i]);v+=i*(l[half+i]-l[half-i]); }
        int b=side==16?coreShift(5*h+32,6):coreShift(17*h+16,5);
        int c=side==16?coreShift(5*v+32,6):coreShift(17*v+16,5);
        return coreClip(coreShift(16*(t[side]+l[side])+b*(x-half+1)+c*(y-half+1)+16,5));
    }
    int sum=0,count=0,startX=chroma?(x/4)*4:0,startY=chroma?(y/4)*4:0,n=chroma?4:side;
    bool left=(available&1)!=0,top=(available&2)!=0;
    if(chroma && available==3) {
        if(startX>0 && startY==0) left=false;
        if(startX==0 && startY>0) top=false;
    }
    PL for(int k=1;k<=n;++k) {
        if(left) { sum+=l[startY+k];++count; }
        if(top) { sum+=t[startX+k];++count; }
    }
    return count?(sum+count/2)/count:128;
}
PI void hadamard4(PA(v,16)) {
    int temp[16];
    PL for(int axis=0;axis<2;++axis) {
        PL for(int row=0;row<4;++row) {
            int a=v[row*4]+v[row*4+2],b=v[row*4]-v[row*4+2];
            int c=v[row*4+1]-v[row*4+3],d=v[row*4+1]+v[row*4+3];
            temp[row]=a+d;temp[4+row]=b+c;temp[8+row]=b-c;temp[12+row]=a-d;
        }
        PL for(int i=0;i<16;++i) v[i]=temp[i];
    }
}
PI void reconstructMb(PR(Picture,p),PC(coefficients,384),int type,int chromaMode,int qp,int chromaOffset) {
    int t[17],l[17],available=0,large[256];
    PL for(int i=0;i<256;++i) large[i]=128;
    if(type>0) {
        edgeSamples(p,0,0,0,16,0,t,l,available);
        int mode=(type-1)%4;
        PL for(int i=0;i<256;++i) large[i]=predictLarge(t,l,mode,16,i%16,i/16,available,false);
    }
    PL for(int block=0;block<16;++block) {
        int raster=IntraScan[block],bx=raster%4*4,by=raster/4*4;
        if(type==0) edgeSamples(p,0,bx,by,4,block,t,l,available);
        int v[16];
        PL for(int i=0;i<16;++i) v[i]=coefficients[block*16+i];
        coreTransform(v,true);
        PL for(int i=0;i<16;++i) {
            int x=i%4,y=i/4,pred=type==0?predict4(t,l,workAt(p,p.mb,24+raster),x,y,available):large[(by+y)*16+bx+x];
            uint at=pixelIndex(p,0,int(p.mb%p.mw)*16+bx+x,int(p.mb/p.mw)*16+by+y);
            pixelSet(p,at,coreClip(pred+coreShift(v[i]+32,6)));
        }
    }
    int cq=ChromaQp[limit(qp+chromaOffset,0,51)];
    workSet(p,p.mb,52,cq);
    PL for(int plane=1;plane<3;++plane) {
        edgeSamples(p,plane,0,0,8,0,t,l,available);
        int mode=chromaMode==0?2:(chromaMode==1?1:(chromaMode==2?0:3));
        PL for(int block=0;block<4;++block) {
            int v[16];
            PL for(int i=0;i<16;++i) v[i]=coefficients[256+(plane-1)*64+block*16+i];
            coreTransform(v,true);
            PL for(int i=0;i<16;++i) {
                int x=(block%2)*4+i%4,y=(block/2)*4+i/4;
                int prediction=predictLarge(t,l,mode,8,x,y,available,true);
                uint at=pixelIndex(p,plane,int(p.mb%p.mw)*8+x,int(p.mb/p.mw)*8+y);
                pixelSet(p,at,coreClip(prediction+coreShift(v[i]+32,6)));
            }
        }
    }
}
