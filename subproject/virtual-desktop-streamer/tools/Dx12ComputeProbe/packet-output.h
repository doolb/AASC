// 本文件包含于main.cpp的匿名命名空间，使用已有Failure/Clock/fs工具。
// 编码返回内存packet；校验摘要和文件输出均放在编码计时之外。
class PacketSha256 {
    BCRYPT_ALG_HANDLE algorithm=nullptr;
    BCRYPT_HASH_HANDLE hash=nullptr;
    static void checked(NTSTATUS status) {
        if (status<0) throw Failure("packet SHA256",HRESULT(status));
    }
public:
    PacketSha256() {
        checked(BCryptOpenAlgorithmProvider(&algorithm,BCRYPT_SHA256_ALGORITHM,nullptr,0));
        const auto status=BCryptCreateHash(algorithm,&hash,nullptr,0,nullptr,0,0);
        if (status<0) { BCryptCloseAlgorithmProvider(algorithm,0); algorithm=nullptr; checked(status); }
    }
    ~PacketSha256() { if (hash) BCryptDestroyHash(hash); if (algorithm) BCryptCloseAlgorithmProvider(algorithm,0); }
    PacketSha256(const PacketSha256&)=delete;
    PacketSha256& operator=(const PacketSha256&)=delete;
    void append(const std::vector<uint8_t>& bytes) {
        checked(BCryptHashData(hash,const_cast<PUCHAR>(bytes.data()),ULONG(bytes.size()),0));
    }
    std::string finish() {
        unsigned char result[32]; checked(BCryptFinishHash(hash,result,32,0));
        std::ostringstream out; out<<std::hex<<std::setfill('0');
        for (auto byte:result) out<<std::setw(2)<<unsigned(byte);
        return out.str();
    }
};
class PacketOutput {
    probe::Options options;
    probe::h264::Encoder encoder,warmupEncoder;
    PacketSha256 sha;
    std::ofstream video,reference,original;
    std::array<std::vector<uint8_t>,2> sourceBytes,expectedBytes;
    uint64_t bytes=0,firstBytes=0,pcmBytes=0;
    unsigned frames=0,written=0;
    std::string firstDigest;
    static void write(std::ofstream& stream,const std::vector<uint8_t>& data) {
        stream.write(reinterpret_cast<const char*>(data.data()),std::streamsize(data.size()));
        if (!stream) throw Failure("debug file write",E_FAIL);
    }
    static std::vector<uint8_t> pack(const std::vector<int32_t>& data) {
        std::vector<uint8_t> result(data.size());
        std::transform(data.begin(),data.end(),result.begin(),[](int32_t v){return uint8_t(v);});
        return result;
    }
public:
    double openMs=0,closeMs=0;
    PacketOutput(const probe::Options& o,uint64_t baseline,
                 const std::array<std::vector<int32_t>,2>& sources,
                 const std::array<std::vector<int32_t>,2>& reconstructed)
        : options(o),encoder(o.width,o.height),warmupEncoder(o.width,o.height),pcmBytes(baseline) {
        const auto headers=encoder.headers(); bytes=headers.size(); firstBytes=headers.size(); sha.append(headers);
        if (o.encodeSink!="file") return;
        // 转换调试参考数据不纳入编码或写文件计时。
        for (unsigned i=0;i<2;++i) {
            sourceBytes[i]=pack(sources[i]); expectedBytes[i]=pack(o.videoMode=="intra" ? reconstructed[i] : sources[i]);
        }
        const auto start=Clock::now();
        video.open(fs::u8path(o.h264Output),std::ios::binary);
        reference.open(fs::u8path(o.h264Output+".expected.i420"),std::ios::binary);
        original.open(fs::u8path(o.h264Output+".original.i420"),std::ios::binary);
        if (!video || !reference || !original) throw Failure("debug file open",E_FAIL);
        write(video,headers); video.flush();
        if (!video) throw Failure("debug headers flush",E_FAIL);
        openMs=elapsed(start);
    }
    std::vector<uint8_t> encode(const std::vector<int32_t>& planes,const std::vector<int32_t>& encoded,
                                unsigned index,bool warming) {
        if (options.videoMode=="intra") return probe::h264::intraFrame(encoded,options.width,options.height,options.qp,index,true);
        return warming ? warmupEncoder.frame(planes) : encoder.frame(planes);
    }
    void account(const std::vector<uint8_t>& packet) {
        bytes+=packet.size(); ++frames;
        if (frames<=6) { sha.append(packet); firstBytes+=packet.size(); }
        if (frames==6) firstDigest=sha.finish();
    }
    double writeFrame(const std::vector<uint8_t>& packet,unsigned phase) {
        const auto start=Clock::now();
        write(video,packet); write(reference,expectedBytes[phase]); write(original,sourceBytes[phase]);
        // flush只保证流缓冲提交给OS，不宣称物理磁盘持久化；失败必须传播。
        video.flush(); reference.flush(); original.flush();
        if (!video || !reference || !original) throw Failure("debug files flush",E_FAIL);
        ++written; return elapsed(start);
    }
    void finish() {
        if (frames<6) throw Failure("packet count",E_FAIL,"fewer than six encoded frames");
        if (options.encodeSink!="file") return;
        const auto start=Clock::now(); video.close(); reference.close(); original.close();
        if (!video || !reference || !original) throw Failure("debug files close",E_FAIL);
        closeMs=elapsed(start);
    }
    unsigned frameCount() const {return frames;}
    unsigned fileFrames() const {return written;}
    uint64_t byteCount() const {return bytes;}
    uint64_t firstSixBytes() const {return firstBytes;}
    uint64_t baselineBytes() const {return options.videoMode=="intra" ? pcmBytes : bytes;}
    const std::string& digest() const {return firstDigest;}
};
