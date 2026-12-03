#include "reference.h"
#include "intra-reference.h"
#include <iostream>
#include "rate-control.h"
#include "desktop-scale.h"

namespace {
int checks = 0;
void require(bool condition, const char* message) {
    ++checks;
    if (!condition) throw std::runtime_error(message);
}
template<class Action> void rejects(Action action, const char* message) {
    bool rejected = false;
    try { action(); } catch (const std::exception&) { rejected = true; }
    require(rejected, message);
}
}
int main() {
    try {
        auto fit=desktop_scale::fit(1920,1080,1280,720,true);require(fit.width==1280 && fit.height==720,"720p fit");
        fit=desktop_scale::fit(1280,800,1280,720,true);require(fit.width==1152 && fit.height==720,"16:10 preserves aspect");
        fit=desktop_scale::fit(1080,1920,1280,720,true);require(fit.width==720 && fit.height==1280,"portrait preset");
        fit=desktop_scale::fit(1920,1080,1024,768,false);require(fit.width==1024 && fit.height==576,"custom bounding rectangle");
        fit=desktop_scale::fit(640,480,1280,720,true);require(fit.width==640 && fit.height==480,"no upscaling");
        fit=desktop_scale::fit(3840,2160,1920,1080,true);require(fit.width==1920 && fit.height==1080,"large capture small encode");
        for(unsigned height:{1080u,900u,720u,540u,360u}) {
            fit=desktop_scale::fit(1920,1080,height*16/9,height,true);require(fit.height==height,"preset output height");
        }
        rejects([]{desktop_scale::fit(1920,1080,1281,720,false);},"odd bounds rejected");
        rejects([]{desktop_scale::fit(1920,1080,0,720,false);},"partial bounds rejected");
        rejects([]{desktop_scale::fit(1920,1080,4096,4096,false);},"oversized bounds rejected");
        RateControl rate; rate.configure(1500000);
        for(int i=0;i<100;i++) rate.observe(200000,1.0/30);
        require(rate.qp==51 && rate.average>1500000 && rate.debt<=750000,"rate saturation reports unreachable budget");
        for(int i=0;i<300;i++) rate.observe(100,1.0/30);
        require(rate.qp<51 && rate.qp>=10,"rate recovery bounded QP");
        rate.qp=26; rate.configure(0);rate.observe(500000,1.0/30);
        require(rate.qp==26,"fixed QP compatibility");
        rejects([&]{rate.configure(1);},"invalid target rejected");
        probe::Options o; o.width = 2; o.height = 2;
        const std::array<std::array<int, 3>, 5> known = {{{16,128,128},{235,128,128},{63,102,240},{173,42,26},{32,240,118}}};
        for (size_t i = 0; i < known.size(); ++i) {
            o.pattern = probe::patterns[i];
            const auto result = probe::colorReference(probe::makePixels(o), o);
            require(result.size() == 6, "I420 plane length");
            for (int y = 0; y < 4; ++y) require(result[y] == known[i][0], "known luma");
            require(result[4] == known[i][1] && result[5] == known[i][2], "known chroma");
        }
        o.pattern = "mixed";
        require(probe::colorReference(probe::makePixels(o), o) == std::vector<int32_t>({63,173,32,235,128,128}), "mixed chroma average");
        require(probe::floorDivide(-1, 65536) == -1 && probe::floorDivide(-65536, 65536) == -1, "negative rounding");

        // 与浮点BT.709矩阵作独立容差核验，固定Q16近似与标准矩阵最多相差1个码值。
        for (int r = 0; r <= 255; r += 17) for (int g = 0; g <= 255; g += 17) for (int b = 0; b <= 255; b += 17) {
            const uint32_t pixel = (uint32_t(r) << 16) | (uint32_t(g) << 8) | uint32_t(b);
            const auto converted = probe::colorReference(std::vector<uint32_t>(4, pixel), o);
            const double luma = 0.2126*r + 0.7152*g + 0.0722*b;
            const int y = int(std::floor(16 + 219*luma/255 + 0.5));
            const int u = int(std::floor(128 + 224*(b-luma)/(2*(1-0.0722)*255) + 0.5));
            const int v = int(std::floor(128 + 224*(r-luma)/(2*(1-0.2126)*255) + 0.5));
            require(std::abs(converted[0]-y) <= 1 && std::abs(converted[4]-u) <= 1 && std::abs(converted[5]-v) <= 1, "BT709 independent oracle");
        }
        for (const int dc : {-255, 0, 255}) {
            const auto result = probe::transformReference(std::vector<int32_t>(16, dc));
            require(result[0] == dc*16, "DC transform");
            for (size_t i = 1; i < result.size(); ++i) require(result[i] == 0, "DC AC coefficients zero");
        }
        std::vector<int32_t> impulse(16); impulse[0] = 1;
        require(probe::transformReference(impulse) == std::vector<int32_t>({1,2,1,1,2,4,2,2,1,2,1,1,1,2,1,1}), "impulse transform");
        std::vector<int32_t> ramp(16);
        for (int i = 0; i < 16; ++i) ramp[i] = i+1;
        require(probe::transformReference(ramp) == std::vector<int32_t>({136,-28,0,-4,-112,0,0,0,0,0,0,0,-16,0,0,0}), "signed ramp transform");
        for (const auto& dimensions : std::array<std::array<uint32_t,2>,5>{{{2,2},{6,10},{18,34},{1280,720},{1280,800}}}) {
            o.width = dimensions[0]; o.height = dimensions[1]; o.pattern = "noise";
            probe::validate(o);
            const auto pixels = probe::makePixels(o);
            require(pixels == probe::makePixels(o), "deterministic noise");
            const auto planes = probe::colorReference(pixels, o);
            require(planes.size() == size_t(o.width)*o.height*3/2, "plane bounds");
            require(probe::makeResiduals(probe::blockCount(o)).size() == size_t((o.width+3)/4)*((o.height+3)/4)*16, "partial block padding");
        }
        for (const auto& args : std::vector<std::vector<std::string>>{
                {"--encode-sink","bad"},{"--encode-sink","file"},{"--encode-sink","memory","--h264-output","x"},
                {"--encode-sink","memory","--dump-prefix","x"},{"--cpu-benchmark","invalid"},{"--cpu-benchmark","on"},
                {"--video-mode","intra","--encode-sink","none","--cpu-benchmark","on"},{"--qp","52"},{"--qp","-1"},{"--video-mode","bad"},{"--width","0"},{"--width","3"},{"--height","5000"},{"--width","4096","--height","4096"},
                {"--iterations","99"},{"--iterations","1001"},{"--adapter","-1"},{"--adapter","129"},
                {"--pattern","invalid"},{"--width","-2"},{"--width","4294967296"},{"--width","2x"},
                {"--width"},{"--unknown","2"},{"--input","invalid"},{"--sequence","invalid"},{"--h264-output",""}})
            rejects([&] { probe::parseOptions(args); }, "invalid arguments rejected");
        require(probe::parseOptions({"--video-mode","intra"}).encodeSink=="memory","intra defaults to memory");
        require(probe::parseOptions({"--h264-output","x"}).encodeSink=="file","legacy output selects file");
        require(probe::parseOptions({"--video-mode","intra","--cpu-benchmark","on"}).cpuBenchmark,"CPU comparison enabled");
        rejects([&] { probe::transformReference({1,2}); }, "partial residual rejected");
        rejects([&] { probe::colorReference({1}, o); }, "partial BGRA rejected");
        const auto diff = probe::compare({1,2,3,4},{1,8,3,9});
        require(diff.mismatches == 2 && diff.first == 1 && diff.expected == 2 && diff.actual == 8, "mismatch reporting");
        require(probe::percentile({4,1,3,2}, 0.5) == 2 && probe::percentile({4,1,3,2}, 0.95) == 4, "nearest-rank timing");
        probe::h264::Bits zero; zero.ue(0);
        require(zero.finish() == std::vector<uint8_t>({0xc0}), "ue zero and trailing bit");
        probe::h264::Bits one; one.ue(1);
        require(one.finish() == std::vector<uint8_t>({0x50}), "ue one and trailing bit");
        probe::h264::Bits negative; negative.se(-1);
        require(negative.finish() == std::vector<uint8_t>({0x70}), "signed Exp-Golomb");
        require(probe::h264::nal(0x65,{0,0,0,0,1,0,0,2,0,0,3,0,0,4}) ==
            std::vector<uint8_t>({0,0,0,1,0x65,0,0,3,0,0,3,1,0,0,3,2,0,0,3,3,0,0,4}), "NAL emulation prevention");
        rejects([] { probe::h264::Bits bits; bits.ue(UINT32_MAX); }, "ue overflow");
        rejects([] { probe::h264::Bits bits; bits.se(INT32_MIN); }, "se overflow");
        rejects([] { probe::h264::Bits bits; bits.put(0,33); }, "bit width overflow");
        rejects([] { probe::h264::Bits bits; bits.put(1,1); bits.byte(0); }, "unaligned PCM");
        rejects([] { probe::h264::Encoder encoder(3,2); }, "odd H264 dimensions");
        rejects([] { probe::h264::Encoder encoder(2,2); encoder.frame({1}); }, "PCM buffer size");
        rejects([] { probe::h264::Encoder encoder(2,2); encoder.frame(std::vector<int32_t>(6,256)); }, "PCM sample range");
        // 标准已知答案：预测128的平坦宏块全部量化系数为0，所有QP重建均精确。
        for (int qp=0;qp<=51;++qp) {
            const auto blocks=probe::h264::intraReference(std::vector<int32_t>(384,128),16,16,qp);
            require(std::all_of(blocks.begin(),blocks.begin()+392,[](int v){return v==0;}),"flat zero coefficients");
            require(probe::h264::reconstructed(blocks,16,16)==std::vector<int32_t>(384,128),"flat exact reconstruction");
        }
        for (int context:{0,2,4,8,-1}) {
            probe::h264::Bits bits;
            const int empty[16]={};
            probe::h264::cavlc(bits,empty,context<0 ? 4 : 16,context);
            const std::vector<uint8_t> knownToken = context==0 ? std::vector<uint8_t>{0xc0} :
                (context==2 ? std::vector<uint8_t>{0xe0} : (context==4 ? std::vector<uint8_t>{0xf8} :
                (context==8 ? std::vector<uint8_t>{0x0e} : std::vector<uint8_t>{0x60})));
            require(bits.finish()==knownToken,"CAVLC empty block known token");
        }
        require(probe::parseOptions({"--video-mode","intra","--entropy","gpu","--verification","packet"}).entropy=="gpu","GPU packet options");
        for(const auto& args:std::vector<std::vector<std::string>>{
            {"--entropy","bad"},{"--verification","bad"},{"--entropy","gpu"},{"--verification","packet"},
            {"--video-mode","intra","--entropy","gpu","--encode-sink","none"},
            {"--video-mode","intra","--entropy","gpu","--verification","packet","--encode-sink","file","--h264-output","a.h264","--dump-prefix","a"}})
            rejects([&]{probe::parseOptions(args);},"invalid GPU packet options");
        require(probe::packetBudget(4096,0,0)==4096,"small packet capacity");
        require(probe::packetBudget(1048576,0,0)==65536,"initial packet floor");
        require(probe::packetBudget(1048576,0,100000)==151552,"burst packet budget");
        require(probe::packetBudget(1048576,151552,10)==151552,"budget never oscillates down");
        require(probe::packetBudget(1048576,65536,1048576)==1048576,"packet budget bounded");
        rejects([]{probe::packetBudget(0,0,0);},"zero packet capacity");
        rejects([]{probe::packetBudget(4096,4097,0);},"previous budget overflow");
        rejects([]{probe::packetBudget(4096,0,4097);},"packet length overflow");
        require(probe::parseOptions({}).packetReadback=="combined","combined readback default");
        require(probe::parseOptions({"--packet-readback","staged"}).packetReadback=="staged","staged probe control");
        require(probe::parseOptions({"--packet-prefetch-bytes","4"}).packetPrefetchBytes==4,"forced fallback probe");
        require(probe::parseOptions({"--sequence","burst"}).sequence=="burst","mid-session noise burst");
        require(probe::parseOptions({"--video-mode","intra","--entropy","gpu","--packet-stdout","on"}).packetStdout,"binary pipe mode");
        rejects([]{probe::parseOptions({"--packet-stdout","on"});},"pipe needs GPU memory encoder");
        rejects([]{probe::parseOptions({"--packet-stdout","bad"});},"invalid pipe flag");
        for(const auto& args:std::vector<std::vector<std::string>>{{"--packet-readback","bad"},{"--packet-prefetch-bytes","3"},{"--packet-prefetch-bytes","67108868"},{"--packet-readback","staged","--packet-prefetch-bytes","4"}})
            rejects([&]{probe::parseOptions(args);},"invalid readback options");
        std::cout << "CPU reference: " << checks << " checks passed\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "CPU reference failed: " << error.what() << '\n'; return 1;
    }
}
