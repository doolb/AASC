#pragma once
// 平均码率反馈只调节下一帧QP；每帧量化与slice头使用同一冻结值。
struct RateControl {
    unsigned qp=26, target=0, fps=30;
    double average=0, debt=0;
    void configure(unsigned bitrate) {
        if(bitrate!=0 && (bitrate<100000 || bitrate>100000000)) throw std::runtime_error("invalid bitrate");
        target=bitrate; debt=0;
    }
    void observe(size_t bytes,double seconds) {
        seconds=std::max(1.0/240.0,std::min(1.0,seconds));
        double rate=double(bytes)*8/seconds;
        average=average==0?rate:average*0.9+rate*0.1;
        if(!target) return;
        // VBV债务有界，不能通过无限欠账伪称满足预算；QP饱和会向上层报告。
        debt=std::max(-double(target)*0.5,std::min(double(target)*0.5,debt+bytes*8-target*seconds));
        if((average>target*1.1 || debt>target*0.1) && qp<51) { qp=std::min(51u,qp+2); return; }
        if(average<target*0.8 && debt<=0 && qp>10) --qp;
    }
};
