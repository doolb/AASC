#include "gpu-core.h"
#include "desktop-scale.h"
namespace {
std::vector<uint32_t> resize(const std::vector<uint32_t>& input,unsigned sw,unsigned sh,unsigned w,unsigned h) {
    std::vector<uint32_t> output(size_t(w)*h);
    for(unsigned y=0;y<h;++y)for(unsigned x=0;x<w;++x) {
        const int64_t px=std::clamp<int64_t>(int64_t(2*x+1)*sw*128/w-128,0,int64_t(sw-1)*256);
        const int64_t py=std::clamp<int64_t>(int64_t(2*y+1)*sh*128/h-128,0,int64_t(sh-1)*256);
        unsigned ax=unsigned(px/256),ay=unsigned(py/256),bx=std::min(ax+1,sw-1),by=std::min(ay+1,sh-1);
        unsigned wx=unsigned(px%256),wy=unsigned(py%256);uint32_t pixel=0xff000000;
        for(unsigned shift:{0u,8u,16u}) {
            const auto channel=[&](unsigned xx,unsigned yy){return (input[size_t(yy)*sw+xx]>>shift)&255;};
            uint32_t sum=channel(ax,ay)*(256-wx)*(256-wy)+channel(bx,ay)*wx*(256-wy)+channel(ax,by)*(256-wx)*wy+channel(bx,by)*wx*wy;
            pixel|=((sum+32768)>>16)<<shift;
        }
        output[size_t(y)*w+x]=pixel;
    }
    return output;
}
std::vector<uint32_t> rotate(const std::vector<uint32_t>& input,unsigned w,unsigned h,unsigned r) {
    std::vector<uint32_t> result(input.size());unsigned tw=r%2?h:w;
    for(unsigned y=0;y<h;++y)for(unsigned x=0;x<w;++x) {
        unsigned xx=x,yy=y;
        switch(r) {case 1:xx=y;yy=w-1-x;break;case 2:xx=w-1-x;yy=h-1-y;break;case 3:xx=h-1-y;yy=x;break;}
        result[size_t(yy)*tw+xx]=input[size_t(y)*w+x];
    }
    return result;
}
}
int main(int argc,char** argv) {
    try {
        if(argc!=2)throw std::runtime_error("ScaleCheck shader-directory");
        unsigned checks=0;
        for(const auto* pattern:{"gradient","checker","noise","mixed"})for(unsigned rotation=0;rotation<4;++rotation)for(unsigned divisor:{1u,2u,3u}) {
            probe::Options source;source.width=192;source.height=108;source.pattern=pattern;
            auto pixels=probe::makePixels(source);auto physical=rotate(pixels,source.width,source.height,rotation);
            probe::Options output=source;output.width=divisor==3?128:source.width/divisor;output.height=divisor==3?72:source.height/divisor;
            output.videoMode="intra";output.entropy="gpu";output.encodeSink="memory";output.input="shared-texture";
            auto scaled=resize(pixels,source.width,source.height,output.width,output.height);
            const auto expected=probe::colorReference(scaled,output);
            auto residuals=probe::makeResiduals(probe::blockCount(output));
            std::vector<int32_t> planes(expected.size()),coefficients(residuals.size()),intra;
            std::vector<uint8_t> packet;
            GpuProbe gpu(output,fs::path(argv[1]),rotation,source.width,source.height);
            gpu.run(physical,residuals,planes,coefficients,intra,packet,0);
            if(probe::compare(expected,planes).mismatches)throw std::runtime_error("scaled color mismatch");
            output.input="buffer";GpuProbe reference(output,fs::path(argv[1]));std::vector<uint8_t> expectedPacket;
            reference.run(scaled,residuals,planes,coefficients,intra,expectedPacket,0);
            if(expectedPacket!=packet)throw std::runtime_error("scaled packet mismatch");
            ++checks;
        }
        std::cout<<"{\"passed\":true,\"cases\":"<<checks<<",\"checks\":\"YUV pixels and H264 packet bytes\"}\n";return 0;
    }catch(const std::exception& e){std::cout<<"{\"passed\":false,\"error\":"<<quote(e.what())<<"}\n";return 1;}
}
