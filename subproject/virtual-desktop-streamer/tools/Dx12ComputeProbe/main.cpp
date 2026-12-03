#include "gpu-core.h"
#include <io.h>
#include <fcntl.h>

namespace {
std::string metrics(const std::vector<double>& values) {
    std::ostringstream out; out << std::fixed << std::setprecision(6);
    out << "{\"p50\":" << probe::percentile(values, 0.50) << ",\"p95\":" << probe::percentile(values, 0.95) << ",\"samples\":[";
    for (size_t i = 0; i < values.size(); ++i) { if (i) out << ','; out << values[i]; }
    out << "]}"; return out.str();
}
std::string digest(const std::vector<int32_t>& data) {
    // FNV仅用于重复运行对照，不作为文件完整性或安全校验；分发文件另用SHA-256。
    uint64_t hash = 14695981039346656037ull;
    for (const auto value : data) for (int shift = 0; shift < 32; shift += 8) {
        hash ^= (uint32_t(value) >> shift) & 255; hash *= 1099511628211ull;
    }
    return hexValue(hash);
}
void verify(const char* stage, const std::vector<int32_t>& expected, const std::vector<int32_t>& actual) {
    const auto c = probe::compare(expected, actual);
    if (!c.mismatches) return;
    throw Failure(stage, E_FAIL, "mismatches=" + std::to_string(c.mismatches) + " first=" + std::to_string(c.first) +
        " expected=" + std::to_string(c.expected) + " actual=" + std::to_string(c.actual));
}
void writeDump(const std::string& prefix, const std::vector<int32_t>& planes, const std::vector<int32_t>& coefficients) {
    std::vector<uint8_t> bytes(planes.size());
    std::transform(planes.begin(), planes.end(), bytes.begin(), [](int32_t v) { return uint8_t(v); });
    std::ofstream color(fs::u8path(prefix + ".i420"), std::ios::binary);
    color.write(reinterpret_cast<const char*>(bytes.data()), std::streamsize(bytes.size())); color.close();
    std::ofstream transform(fs::u8path(prefix + ".coefficients.i32le"), std::ios::binary);
    transform.write(reinterpret_cast<const char*>(coefficients.data()), std::streamsize(coefficients.size()*4)); transform.close();
    if (!color || !transform) throw Failure("write dump", E_FAIL, "cannot write requested output files");
}
fs::path defaultShaders() {
    std::vector<wchar_t> path(32768);
    const DWORD size = GetModuleFileNameW(nullptr, path.data(), DWORD(path.size()));
    if (!size || size >= path.size()) throw Failure("GetModuleFileName", E_FAIL);
    return fs::path(path.data()).parent_path() / "shaders";
}
#include "packet-output.h"
}

int main(int argc, char** argv) {
    std::string adapterReport = "null";
    try {
        if(argc==3 && std::string(argv[1])=="--compile-shaders") {
            const auto directory=fs::u8path(argv[2]);
            shaderCode(directory/"color-convert.hlsl","main",false,true);
            shaderCode(directory/"color-convert.hlsl","main",true,true);
            shaderCode(directory/"transform.hlsl","main",false,true);
            shaderCode(directory/"intra.hlsl","main",false,true);
            for(const auto* entry:{"encode","assemble","offsets","groupOffsets","compact"}) shaderCode(directory/"packet.hlsl",entry,false,true);
            std::cout << "{\"success\":true,\"compiledShaders\":9}\n";return 0;
        }
        if (argc == 2 && std::string(argv[1]) == "--help") {
            std::cout << "Readback: --packet-readback combined|staged --packet-prefetch-bytes 0|aligned-bytes --packet-stdout on|off; --sequence burst tests a mid-session noise increase. Binary stdout requires GPU memory encoding and moves JSON to stderr.\n";
            std::cout << "Dx12ComputeProbe --width N --height N --iterations 100..1000 --pattern black|white|red|green|blue|gradient|checker|noise|mixed [--adapter N] [--shader-dir PATH] [--dump-prefix PATH] [--input buffer|shared-texture] [--sequence static|alternating] [--h264-output FILE] [--video-mode ipcm|intra] [--qp 0..51] [--encode-sink none|memory|file] [--cpu-benchmark on|off] [--entropy cpu|gpu] [--verification full|packet]\n";
            return 0;
        }
        const auto o = probe::parseOptions(std::vector<std::string>(argv + 1, argv + argc));
        if(o.packetStdout) {
            if(_setmode(_fileno(stdout),_O_BINARY)==-1) throw std::runtime_error("binary stdout unavailable");
            // 原始码流走C标准输出；诊断JSON改走stderr，避免混入H264，也无需写媒体文件。
            std::cout.rdbuf(std::cerr.rdbuf());
        }
        const auto pipePacket=[&](const std::vector<uint8_t>& bytes) {
            if(o.packetStdout && std::fwrite(bytes.data(),1,bytes.size(),stdout)!=bytes.size()) throw std::runtime_error("packet pipe write failed");
        };
        std::array<std::vector<uint32_t>,2> pixels;
        std::array<std::vector<int32_t>,2> residuals, expectedColor, expectedTransform, expectedIntra, reconstructed;
        pixels[0] = probe::makePixels(o); residuals[0] = probe::makeResiduals(probe::blockCount(o));
        expectedColor[0] = probe::colorReference(pixels[0], o);
        expectedTransform[0] = probe::transformReference(residuals[0]);
        if (o.sequence != "static") {
            pixels[1] = pixels[0]; residuals[1] = residuals[0];
            for (auto& pixel : pixels[1]) pixel ^= 0x00ffffffu;
            // 突变序列先低复杂度后噪声，在同一会话验证预算增长及补拷贝，不改变生产输入。
            if(o.sequence=="burst") { auto noise=o;noise.pattern="noise";pixels[1]=probe::makePixels(noise); }
            for (auto& residual : residuals[1]) residual = -residual;
            expectedColor[1] = probe::colorReference(pixels[1], o);
            expectedTransform[1] = probe::transformReference(residuals[1]);
        }
        if (o.videoMode=="intra") for (unsigned i=0;i<(o.sequence!="static" ? 2u : 1u);++i) {
            expectedIntra[i]=probe::h264::intraReference(expectedColor[i],o.width,o.height,o.qp,true);
            reconstructed[i]=probe::h264::reconstructed(expectedIntra[i],o.width,o.height);
        }
        // I_PCM大小对照在计时前独立计算，避免污染CAVLC/文件写入时间。
        uint64_t baseline=0;
        if (!o.h264Output.empty() && o.videoMode=="intra") {
            probe::h264::Encoder pcm(o.width,o.height); baseline=pcm.headers().size();
            for (unsigned frame=0;frame<6;++frame)
                baseline+=pcm.frame(expectedColor[o.sequence=="alternating" ? (frame+5)%2 : 0]).size();
        }
        std::unique_ptr<PacketOutput> video;
        if (o.encodeSink!="none") video=std::make_unique<PacketOutput>(o,baseline,expectedColor,reconstructed);
        PacketSha256 decodedSha;
        std::array<std::vector<uint8_t>,2> decodedBytes;
        if(o.packetStdout) {
            for(unsigned phase=0;phase<(o.sequence!="static" ? 2u : 1u);++phase)
                decodedBytes[phase].assign(reconstructed[phase].begin(),reconstructed[phase].end());
            pipePacket(probe::h264::Encoder(o.width,o.height).headers());
        }
        GpuProbe gpu(o, o.shaderDirectory.empty() ? defaultShaders() : fs::u8path(o.shaderDirectory));
        adapterReport = gpu.adapterJson();
        std::vector<int32_t> planes(expectedColor[0].size(), -999999), coefficients(expectedTransform[0].size(), -999999);
        std::vector<int32_t> encoded;
        std::vector<uint8_t> gpuPacket;
        std::array<std::array<std::vector<uint8_t>,2>,2> expectedPackets;
        if(o.entropy=="gpu") for(unsigned phase=0;phase<(o.sequence!="static" ? 2u : 1u);++phase)
            for(unsigned frame=0;frame<2;++frame) expectedPackets[phase][frame]=probe::h264::intraFrame(expectedIntra[phase],o.width,o.height,o.qp,frame,true);
        std::vector<double> gpuEntropy,gpuCompact,packetCopy,packetWait,packetBytes;
        std::vector<double> submissions,cpuWaits,copyBytes,prefetchBytes;
        unsigned supplementalCopies=0,supplementalCopiesWithWarmup=0;
        std::vector<double> wall,color,transform,intra,gpuReadback,prepare,wait,mapCopy,cavlc,fileWrite,pathToPacket;
        std::vector<double> cpuColor,cpuCompute,cpuCavlc,cpuTotal;
        for (uint32_t i = 0; i < o.iterations + 5; ++i) {
            const uint32_t phase = o.sequence == "burst" ? unsigned(i>=5+o.iterations/2) : (o.sequence == "alternating" ? i%2 : 0);
            const unsigned frameIndex=i<5 ? i : i-5;
            const auto sample = gpu.run(pixels[phase], residuals[phase], planes, coefficients, encoded,gpuPacket,frameIndex);
            supplementalCopiesWithWarmup+=sample.supplementalCopies;
            if(o.entropy=="gpu" && gpuPacket!=expectedPackets[phase][frameIndex%2]) {
                size_t first=0; const auto& expected=expectedPackets[phase][frameIndex%2];
                while(first<std::min(expected.size(),gpuPacket.size()) && expected[first]==gpuPacket[first]) ++first;
                throw Failure("GPU packet comparison",E_FAIL,"first="+std::to_string(first)+" expectedSize="+std::to_string(expected.size())+" actualSize="+std::to_string(gpuPacket.size()));
            }
            if(o.verification=="full") {
                verify("color comparison", expectedColor[phase], planes);
                verify("transform comparison", expectedTransform[phase], coefficients);
                if (o.videoMode=="intra") verify("intra coefficients and reconstruction",expectedIntra[phase],encoded);
            }
            // 校验完成后再开始CPU封装计时；每个内存采样都真正执行CAVLC。
            double packedMs=0;
            const bool shouldEncode=video && (o.encodeSink=="memory" || i<11);
            if (shouldEncode) {
                const auto packing=Clock::now();
                std::vector<uint8_t> cpuPacked;
                if(o.entropy=="cpu") { cpuPacked=video->encode(planes,encoded,frameIndex,i<5); packedMs=elapsed(packing); }
                const auto& packet=o.entropy=="gpu" ? gpuPacket : cpuPacked;
                if (o.cpuBenchmark) {
                    const auto cpuStart=Clock::now();
                    const auto cpuPlanes=probe::colorReference(pixels[phase],o);
                    const double colorMs=elapsed(cpuStart);
                    const auto computeStart=Clock::now();
                    const auto cpuBlocks=probe::h264::intraReference(cpuPlanes,o.width,o.height,o.qp,true);
                    const double computeMs=elapsed(computeStart);
                    const auto packStart=Clock::now();
                    const auto cpuPacket=probe::h264::intraFrame(cpuBlocks,o.width,o.height,o.qp,frameIndex,true);
                    const double cavlcMs=elapsed(packStart),totalMs=elapsed(cpuStart);
                    if (cpuPacket!=packet) throw Failure("CPU/GPU packet comparison",E_FAIL);
                    if (i>=5) { cpuColor.push_back(colorMs); cpuCompute.push_back(computeMs); cpuCavlc.push_back(cavlcMs); cpuTotal.push_back(totalMs); }
                }
                if (i>=5) {
                    if(o.entropy=="cpu") cavlc.push_back(packedMs);
                    pathToPacket.push_back(sample.wall+packedMs);
                    video->account(packet);
                    if(o.packetStdout) {pipePacket(packet);decodedSha.append(decodedBytes[phase]);}
                    if (o.encodeSink=="file") fileWrite.push_back(video->writeFrame(packet,phase));
                }
            }
            if (i<5) continue;
            submissions.push_back(sample.submissions);cpuWaits.push_back(sample.cpuWaits);
            copyBytes.push_back(double(sample.copiedBytes));prefetchBytes.push_back(double(sample.prefetchedBytes));
            supplementalCopies+=sample.supplementalCopies;
            if(o.entropy=="gpu") { gpuEntropy.push_back(sample.entropy);gpuCompact.push_back(sample.compact);packetCopy.push_back(sample.packetCopy);packetWait.push_back(sample.packetWait);packetBytes.push_back(double(sample.packetBytes)); }
            wall.push_back(sample.wall); color.push_back(sample.color); transform.push_back(sample.transform); intra.push_back(sample.intra);
            gpuReadback.push_back(sample.gpuReadback); prepare.push_back(sample.prepare); wait.push_back(sample.wait); mapCopy.push_back(sample.mapCopy);
        }
        if (video) video->finish();
        if(o.packetStdout && std::fflush(stdout)!=0) throw std::runtime_error("packet pipe flush failed");
        if (!o.dumpPrefix.empty()) writeDump(o.dumpPrefix, planes, coefficients);
        std::cout << "{\"schemaVersion\":6,\"success\":true,\"scope\":"
            << quote(video ? (o.videoMode=="intra" ? "h264-intra-compression" : "h264-ipcm-bitstream-baseline") : "compute-kernels-only-no-video-bitstream") << ",\"adapter\":" << adapterReport
            << ",\"shaderModel\":\"cs_5_0\",\"queue\":\"COMPUTE\",\"colorContract\":\"bt709-limited-q16-box2x2-v1\""
            << ",\"input\":" << quote(o.input) << ",\"sequence\":" << quote(o.sequence) << ",\"sharedFrames\":" << gpu.sharedFrames()
            << ",\"interopCpuReadback\":false,\"syntheticCpuUpload\":true"
            << ",\"width\":" << o.width << ",\"height\":" << o.height << ",\"pattern\":" << quote(o.pattern)
            << ",\"iterations\":" << o.iterations << ",\"warmupIterations\":5,\"verifiedIterations\":" << o.iterations + 5
            << ",\"colorMismatches\":" << (o.verification=="full" ? "0" : "null") << ",\"transformMismatches\":" << (o.verification=="full" ? "0" : "null") << ",\"colorSamples\":" << (o.verification=="full" ? planes.size() : 0)
            << ",\"transformSamples\":" << (o.verification=="full" ? coefficients.size() : 0) << ",\"colorFnv1a64\":" << (o.verification=="full" ? quote(digest(planes)) : "null")
            << ",\"transformFnv1a64\":" << (o.verification=="full" ? quote(digest(coefficients)) : "null") << ",\"timestampHresult\":" << quote(hexValue(uint32_t(gpu.timestampHr)))
            << ",\"gpuColorMs\":" << (gpu.hasTimestamps() ? metrics(color) : "null")
            << ",\"gpuTransformMs\":" << (gpu.hasTimestamps() && o.verification=="full" ? metrics(transform) : "null")
            << ",\"uploadSubmitReadbackMs\":" << metrics(wall) << ",\"dumpPrefix\":" << quote(o.dumpPrefix)
            << ",\"videoMode\":" << quote(video ? (o.videoMode=="intra" ? "h264-intra-cavlc" : "h264-ipcm-baseline") : "none")
            << ",\"videoFrames\":" << (video ? video->frameCount() : 0) << ",\"videoBytes\":" << (video ? video->byteCount() : 0)
            << ",\"qp\":" << o.qp << ",\"intraMismatches\":" << (o.verification=="full" ? "0" : "null") << ",\"intraSamples\":" << encoded.size()
            << ",\"gpuIntraMs\":" << (gpu.hasTimestamps() && o.videoMode=="intra" ? metrics(intra) : "null")
            << ",\"ipcmBytes\":" << (video ? video->baselineBytes() : 0)
            << ",\"encodeSink\":" << quote(o.encodeSink) << ",\"fileFrames\":" << (video ? video->fileFrames() : 0)
            << ",\"firstSixBytes\":" << (video ? video->firstSixBytes() : 0)
            << ",\"firstSixSha256\":" << (video ? quote(video->digest()) : "null")
            << ",\"cpuCavlcNalMs\":" << (cavlc.empty() ? "null" : metrics(cavlc))
            << ",\"fileWriteFlushMs\":" << (fileWrite.empty() ? "null" : metrics(fileWrite))
            << ",\"fileOpenHeadersMs\":" << (o.encodeSink=="file" ? std::to_string(video->openMs) : "null")
            << ",\"fileCloseMs\":" << (o.encodeSink=="file" ? std::to_string(video->closeMs) : "null")
            << ",\"gpuReadbackMs\":" << (gpu.hasTimestamps() && o.verification=="full" ? metrics(gpuReadback) : "null")
            << ",\"uploadRecordMs\":" << metrics(prepare) << ",\"submitFenceWaitMs\":" << metrics(wait)
            << ",\"readbackMapCopyMs\":" << metrics(mapCopy)
            << ",\"gpuPathToPacketMs\":" << (pathToPacket.empty() ? "null" : metrics(pathToPacket))
            << ",\"cpuBenchmark\":" << (o.cpuBenchmark ? "true" : "false")
            << ",\"cpuFullColorMs\":" << (cpuColor.empty() ? "null" : metrics(cpuColor))
            << ",\"cpuFullIntraMs\":" << (cpuCompute.empty() ? "null" : metrics(cpuCompute))
            << ",\"cpuFullCavlcMs\":" << (cpuCavlc.empty() ? "null" : metrics(cpuCavlc))
            << ",\"cpuFullEncodeMs\":" << (cpuTotal.empty() ? "null" : metrics(cpuTotal))
            << ",\"cpuComparedFrames\":" << cpuTotal.size()
            << ",\"packetComparedFrames\":" << (o.entropy=="gpu" ? o.iterations+5 : 0)
            << ",\"entropy\":" << quote(o.entropy) << ",\"verification\":" << quote(o.verification)
            << ",\"gpuTimestampStatus\":\"raw-diagnostic\""
            << ",\"gpuEntropyMs\":" << (gpuEntropy.empty() || !gpu.hasTimestamps() ? "null" : metrics(gpuEntropy))
            << ",\"gpuCompactMs\":" << (gpuCompact.empty() || !gpu.hasTimestamps() ? "null" : metrics(gpuCompact))
            << ",\"gpuPacketCopyMs\":" << (packetCopy.empty() || !gpu.hasTimestamps() ? "null" : metrics(packetCopy))
            << ",\"packetSubmitWaitMs\":" << (packetWait.empty() ? "null" : metrics(packetWait))
            << ",\"packetReadbackBytes\":" << (packetBytes.empty() ? "null" : metrics(packetBytes))
            << ",\"packetReadbackMode\":" << quote(o.packetReadback)
            << ",\"decodedReferenceSha256\":" << (o.packetStdout ? quote(decodedSha.finish()) : "null")
            << ",\"commandSubmissions\":" << metrics(submissions) << ",\"cpuFenceWaits\":" << metrics(cpuWaits)
            << ",\"packetCopiedBytes\":" << metrics(copyBytes) << ",\"packetPrefetchedBytes\":" << metrics(prefetchBytes)
            << ",\"supplementalCopies\":" << supplementalCopies << ",\"supplementalCopiesWithWarmup\":" << supplementalCopiesWithWarmup
            << ",\"networkQueueMs\":null,\"networkStatus\":\"not-connected\"}\n";
        return 0;
    } catch (const Failure& error) {
        std::cout << "{\"schemaVersion\":1,\"success\":false,\"adapter\":" << adapterReport << ",\"stage\":" << quote(error.stage)
            << ",\"hresult\":" << quote(hexValue(uint32_t(error.hr))) << ",\"error\":" << quote(error.what()) << "}\n";
    } catch (const std::exception& error) {
        std::cout << "{\"schemaVersion\":1,\"success\":false,\"stage\":\"input-or-runtime\",\"error\":" << quote(error.what()) << "}\n";
    }
    return 1;
}
