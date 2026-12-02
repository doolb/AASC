#include "reference.h"
#include "intra-reference.h"
#include <filesystem>
#include <fstream>
#include <iostream>
int main(int argc,char** argv) {
    try {
        if (argc!=2 && argc!=3) throw std::runtime_error("expected directory");
        const std::filesystem::path dir(argv[1]); std::filesystem::create_directories(dir);
        const bool bands=argc==3 && std::string(argv[2])=="bands";
        unsigned cases=0;
        for (int qp:{0,12,26,40,51}) for (const auto& pattern:probe::patterns) {
            probe::Options o; o.width=18; o.height=34; o.pattern=pattern;
            if (pattern=="black") { o.width=2; o.height=2; }
            if (pattern=="mixed") { o.width=6; o.height=10; }
            if(bands) { o.width=98; o.height=578; }
            const auto stem=dir/(pattern+"-q"+std::to_string(qp));
            std::ofstream video(stem.string()+".h264",std::ios::binary),expected(stem.string()+".h264.expected.i420",std::ios::binary);
            std::ofstream original(stem.string()+".h264.original.i420",std::ios::binary),metadata(stem.string()+".json");
            probe::h264::Encoder pcm(o.width,o.height); const auto headers=pcm.headers();
            video.write(reinterpret_cast<const char*>(headers.data()),headers.size());
            auto pixels=probe::makePixels(o); size_t pcmBytes=headers.size();
            for (unsigned frame=0;frame<6;++frame) {
                for (auto& p:pixels) p^=0xffffff;
                const auto yuv=probe::colorReference(pixels,o);
                const auto blocks=probe::h264::intraReference(yuv,o.width,o.height,qp,bands);
                const auto bytes=probe::h264::intraFrame(blocks,o.width,o.height,qp,frame,bands);
                const auto recon=probe::h264::reconstructed(blocks,o.width,o.height);
                video.write(reinterpret_cast<const char*>(bytes.data()),bytes.size());
                for (int sample:recon) expected.put(char(sample));
                for (int sample:yuv) original.put(char(sample));
                pcmBytes+=pcm.frame(yuv).size();
            }
            metadata<<"{\"width\":"<<o.width<<",\"height\":"<<o.height<<",\"videoFrames\":6,\"qp\":"<<qp<<",\"ipcmBytes\":"<<pcmBytes<<"}";
            video.close(); expected.close(); original.close(); metadata.close();
            if (!video || !expected || !original || !metadata) throw std::runtime_error("fixture write failed");
            ++cases;
        }
        std::cout<<"Wrote "<<cases<<" intra compression fixtures\n"; return 0;
    } catch (const std::exception& e) { std::cerr<<e.what()<<'\n'; return 1; }
}
