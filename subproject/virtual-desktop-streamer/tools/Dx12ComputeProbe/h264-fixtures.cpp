#include "reference.h"
#include "h264-ipcm.h"
#include <filesystem>
#include <fstream>
#include <iostream>

int main(int argc, char** argv) {
    try {
        if (argc != 2) throw std::runtime_error("expected fixture output directory");
        const std::filesystem::path directory(argv[1]); std::filesystem::create_directories(directory);
        for (const auto& dimensions : std::array<std::array<uint32_t,2>,6>{{{2,2},{6,10},{16,16},{18,34},{1280,720},{1280,800}}}) {
            probe::Options options; options.width=dimensions[0]; options.height=dimensions[1]; options.pattern="noise";
            const auto stem = std::to_string(options.width)+"x"+std::to_string(options.height);
            std::ofstream output(directory/(stem+".h264"), std::ios::binary);
            std::ofstream expected(directory/(stem+".h264.expected.i420"), std::ios::binary);
            std::ofstream metadata(directory/(stem+".json"));
            probe::h264::Encoder encoder(options.width, options.height);
            const auto headers = encoder.headers();
            output.write(reinterpret_cast<const char*>(headers.data()), std::streamsize(headers.size()));
            auto pixels = probe::makePixels(options);
            for (int frame = 0; frame < 6; ++frame) {
                for (auto& pixel : pixels) pixel ^= 0x00ffffff;
                // 16×16额外使用全0/全255 PCM，覆盖载荷中大量00 00 00的防竞争字节插入。
                const auto planes = options.width == 16 ? std::vector<int32_t>(384, frame%2 ? 255 : 0) :
                    probe::colorReference(pixels, options);
                const auto bytes = encoder.frame(planes);
                output.write(reinterpret_cast<const char*>(bytes.data()), std::streamsize(bytes.size()));
                for (auto sample : planes) expected.put(char(sample));
            }
            metadata << "{\"width\":" << options.width << ",\"height\":" << options.height << ",\"videoFrames\":6}";
            output.close(); expected.close(); metadata.close();
            if (!output || !expected || !metadata) throw std::runtime_error("cannot write fixture");
        }
        std::cout << "Wrote six H264 I_PCM fixtures, six alternating frames each\n";
        return 0;
    } catch (const std::exception& error) { std::cerr << error.what() << '\n'; return 1; }
}
