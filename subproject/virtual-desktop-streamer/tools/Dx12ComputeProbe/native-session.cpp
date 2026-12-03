#include "gpu-core.h"
#include "dxgi-input.h"
#include <mutex>
#include <map>
#include <atomic>
#include "rate-control.h"
#include "desktop-scale.h"

namespace {
struct PhysicalDpi {
    DPI_AWARENESS_CONTEXT previous;
    PhysicalDpi():previous(SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)) {}
    ~PhysicalDpi() { if(previous) SetThreadDpiAwarenessContext(previous); }
};
struct DesktopSelection { int adapter; UINT output; DXGI_OUTPUT_DESC description; };
DesktopSelection primaryDesktop() {
    PhysicalDpi dpi;
    const HMONITOR primary=MonitorFromWindow(nullptr,MONITOR_DEFAULTTOPRIMARY);
    ComPtr<IDXGIFactory1> factory; check(CreateDXGIFactory1(IID_PPV_ARGS(&factory)),"primary factory");
    for(UINT index=0;;++index) {
        ComPtr<IDXGIAdapter1> adapter; HRESULT hr=factory->EnumAdapters1(index,&adapter);
        if(hr==DXGI_ERROR_NOT_FOUND) break;
        check(hr,"primary adapter");
        for(UINT number=0;;++number) {
            ComPtr<IDXGIOutput> output; hr=adapter->EnumOutputs(number,&output);
            if(hr==DXGI_ERROR_NOT_FOUND || hr==DXGI_ERROR_NOT_CURRENTLY_AVAILABLE) break;
            check(hr,"primary output"); DXGI_OUTPUT_DESC desc{}; check(output->GetDesc(&desc),"primary description");
            if(desc.AttachedToDesktop && desc.Monitor==primary) return {int(index),number,desc};
        }
    }
    throw Failure("primary desktop unavailable",DXGI_ERROR_NOT_FOUND);
}
struct NativeSession {
    probe::Options options;
    std::unique_ptr<GpuProbe> gpu;
    std::vector<uint32_t> pixels;
    std::vector<int32_t> residuals, planes, coefficients, intra;
    std::vector<uint8_t> packet, headers, result;
    std::unique_ptr<DesktopInput> desktop;
    ComPtr<ID3D11Texture2D> external;
    ComPtr<IDXGIKeyedMutex> keyed;
    uintptr_t opened=0;
    unsigned frame=0;
    UINT captureOutput=0;
    double lastMs=0;
    Sample lastSample;
    NativeSession(unsigned w,unsigned h,unsigned qp,int adapter,const fs::path& shaders,bool capture=false,unsigned maxWidth=0,unsigned maxHeight=0,bool orient=false) {
        unsigned rotation=0; const unsigned sourceWidth=w,sourceHeight=h;
        if(capture) {
            const auto selection=primaryDesktop(); adapter=selection.adapter; captureOutput=selection.output;
            const auto& d=selection.description;
            if(unsigned(d.DesktopCoordinates.right-d.DesktopCoordinates.left)!=w || unsigned(d.DesktopCoordinates.bottom-d.DesktopCoordinates.top)!=h)
                throw Failure("capture logical dimensions",E_INVALIDARG,std::to_string(d.DesktopCoordinates.right-d.DesktopCoordinates.left)+"x"+std::to_string(d.DesktopCoordinates.bottom-d.DesktopCoordinates.top));
            rotation=d.Rotation>=DXGI_MODE_ROTATION_ROTATE90?unsigned(d.Rotation)-1:0;
        }
        const auto size=desktop_scale::fit(w,h,maxWidth,maxHeight,orient); w=size.width;h=size.height;
        options=probe::parseOptions({"--width",std::to_string(w),"--height",std::to_string(h),
            "--qp",std::to_string(qp),"--adapter",std::to_string(adapter),"--input","shared-texture",
            "--video-mode","intra","--entropy","gpu","--verification","packet","--encode-sink","memory"});
        gpu=std::make_unique<GpuProbe>(options,shaders,rotation,sourceWidth,sourceHeight);
        headers=probe::h264::Encoder(w,h).headers();
    }
    void encode(ID3D11Texture2D* texture) {
        lastSample=gpu->run(pixels,residuals,planes,coefficients,intra,packet,frame++,texture);
        result=headers; result.insert(result.end(),packet.begin(),packet.end()); lastMs=lastSample.wall;
    }
    void shared(uintptr_t handle) {
        if(!handle) throw Failure("shared handle",E_INVALIDARG);
        if(opened!=handle) {
            external.Reset(); keyed.Reset();
            check(gpu->inputDevice()->OpenSharedResource(reinterpret_cast<HANDLE>(handle),IID_PPV_ARGS(&external)),"open host shared texture");
            check(external.As(&keyed),"host texture requires keyed mutex"); opened=handle;
        }
        HRESULT hr=keyed->AcquireSync(0,5000);
        if(hr!=S_OK) throw Failure("AcquireSync host texture",hr==WAIT_TIMEOUT?HRESULT_FROM_WIN32(WAIT_TIMEOUT):hr);
        struct Release { IDXGIKeyedMutex* p; ~Release(){p->ReleaseSync(0);} } release{keyed.Get()};
        encode(external.Get());
    }
};
// ABI使用整数会话标识，避免托管调用方传入任意原生指针；所有调用与销毁串行化。
std::mutex sessionsMutex;
std::map<uint64_t,std::unique_ptr<NativeSession>> sessions;
struct DesktopSession {
    std::unique_ptr<NativeSession> encoder;
    fs::path shaders;
    RateControl rate;
    unsigned generation=0, failures=0, usedQp=26;
    unsigned maxWidth=0,maxHeight=0; bool orient=false;
    Clock::time_point started=Clock::now(), previous=started;
    Clock::time_point retryAfter{};
    int64_t timestamp=0,duration=0;
    DesktopSession(unsigned qp,unsigned fps,unsigned bitrate,const wchar_t* path):shaders(path) {
        if(qp>51 || fps<1 || fps>120) throw std::runtime_error("invalid desktop configuration");
        rate.qp=qp; rate.fps=fps; rate.configure(bitrate);
    }
    bool read() {
        PhysicalDpi dpi;
        if(Clock::now()<retryAfter) return false;
        try {
            if(!encoder) {
                const auto d=primaryDesktop().description;
                encoder=std::make_unique<NativeSession>(unsigned(d.DesktopCoordinates.right-d.DesktopCoordinates.left),
                    unsigned(d.DesktopCoordinates.bottom-d.DesktopCoordinates.top),rate.qp,0,shaders,true,maxWidth,maxHeight,orient);
                encoder->desktop=std::make_unique<DesktopInput>(encoder->gpu->inputDevice(),encoder->captureOutput);
                ++generation;
            }
            ID3D11Texture2D* texture=encoder->desktop->acquire(100);
            if(!texture) return false;
            usedQp=rate.qp; encoder->gpu->setQp(usedQp); encoder->encode(texture);
            const auto now=Clock::now();
            timestamp=std::chrono::duration_cast<std::chrono::nanoseconds>(now-started).count()/100;
            duration=std::chrono::duration_cast<std::chrono::nanoseconds>(now-previous).count()/100;
            if(previous==started) duration=10000000/rate.fps;
            previous=now; rate.observe(encoder->result.size(),duration/10000000.0); failures=0;
            return true;
        } catch(const Failure& failure) {
            const bool recoverable=failure.hr==DXGI_ERROR_ACCESS_LOST || failure.hr==DXGI_ERROR_DEVICE_REMOVED ||
                failure.hr==DXGI_ERROR_DEVICE_RESET || failure.hr==DXGI_ERROR_NOT_FOUND || failure.hr==DXGI_ERROR_NOT_CURRENTLY_AVAILABLE ||
                failure.hr==DXGI_ERROR_MODE_CHANGE_IN_PROGRESS ||
                (failure.hr==E_ACCESSDENIED && failure.stage=="DuplicateOutput");
            encoder.reset();
            if(!recoverable || ++failures>30) throw;
            // 桌面切换的短暂拒绝遵循微软示例重试；不改变权限，也不忙等占用全局会话锁。
            retryAfter=Clock::now()+std::chrono::milliseconds(100);
            return false;
        }
    }
};
std::map<uint64_t,std::unique_ptr<DesktopSession>> desktops;
uint64_t nextSession=1;
thread_local std::string lastError;
template<class F> int guarded(F action) {
    try { std::lock_guard<std::mutex> lock(sessionsMutex); action(); lastError.clear(); return 0; }
    catch(const std::exception& ex) { lastError=ex.what(); return -1; }
}
NativeSession& lookup(uint64_t id) {
    auto it=sessions.find(id); if(it==sessions.end()) throw std::runtime_error("unknown encoder session");
    return *it->second;
}
int adapterForLuid(uint64_t luid) {
    ComPtr<IDXGIFactory1> factory; check(CreateDXGIFactory1(IID_PPV_ARGS(&factory)),"adapter factory");
    for(UINT index=0;;++index) {
        ComPtr<IDXGIAdapter1> adapter; HRESULT hr=factory->EnumAdapters1(index,&adapter);
        if(hr==DXGI_ERROR_NOT_FOUND) break;
        check(hr,"adapter enumeration"); DXGI_ADAPTER_DESC1 d{}; check(adapter->GetDesc1(&d),"adapter description");
        if(!(d.Flags&DXGI_ADAPTER_FLAG_SOFTWARE) && ((uint64_t(uint32_t(d.AdapterLuid.HighPart))<<32)|d.AdapterLuid.LowPart)==luid) return int(index);
    }
    throw Failure("adapter LUID not available",DXGI_ERROR_NOT_FOUND);
}
}
extern "C" {
__declspec(dllexport) int __cdecl AascEncoderCreate(unsigned w,unsigned h,unsigned qp,uint64_t luid,const wchar_t* shaders,uint64_t* id) {
    return guarded([&]{ if(!id || !shaders) throw std::runtime_error("null create argument");
        auto session=std::make_unique<NativeSession>(w,h,qp,adapterForLuid(luid),fs::path(shaders));
        *id=nextSession++; sessions.emplace(*id,std::move(session)); });
}
__declspec(dllexport) int __cdecl AascEncoderEncode(uint64_t id,uint64_t sharedHandle,unsigned char* output,unsigned capacity,unsigned* length,double* milliseconds) {
    return guarded([&]{
        if(!output || !length || !milliseconds) throw std::runtime_error("null encode argument");
        auto& session=lookup(id); session.shared(uintptr_t(sharedHandle));
        if(session.result.size()>capacity) throw std::runtime_error("packet output capacity");
        *length=unsigned(session.result.size()); *milliseconds=session.lastMs;
        std::memcpy(output,session.result.data(),*length);
    });
}
__declspec(dllexport) int __cdecl AascDesktopCreate(unsigned qp,unsigned fps,unsigned bitrate,const wchar_t* shaders,uint64_t* id) {
    return guarded([&]{ if(!id || !shaders) throw std::runtime_error("null desktop argument");
        auto session=std::make_unique<DesktopSession>(qp,fps,bitrate,shaders); *id=nextSession++; desktops.emplace(*id,std::move(session)); });
}
// 新增入口保留原创建ABI，避免旧插件以错误参数布局调用。
__declspec(dllexport) int __cdecl AascDesktopCreateScaled(unsigned qp,unsigned fps,unsigned bitrate,unsigned mw,unsigned mh,unsigned orient,const wchar_t* shaders,uint64_t* id) {
    return guarded([&]{ if(!id || !shaders || orient>1) throw std::runtime_error("invalid scaled desktop argument");
        desktop_scale::validate(mw,mh);
        auto session=std::make_unique<DesktopSession>(qp,fps,bitrate,shaders);
        session->maxWidth=mw;session->maxHeight=mh;session->orient=orient!=0;
        *id=nextSession++;desktops.emplace(*id,std::move(session)); });
}
// 元数据为固定宽度标量，避免跨语言结构布局差异；无画面时length=0，调用方执行有界首帧等待。
__declspec(dllexport) int __cdecl AascDesktopRead(uint64_t id,unsigned char* output,unsigned capacity,unsigned* length,
    int64_t* metadata,double* stats) {
    return guarded([&]{
        if(!output || !length || !metadata || !stats) throw std::runtime_error("null desktop read argument");
        auto it=desktops.find(id); if(it==desktops.end()) throw std::runtime_error("unknown desktop session");
        auto& s=*it->second; *length=0; if(!s.read()) return;
        auto& e=*s.encoder; if(e.result.size()>capacity) throw std::runtime_error("desktop output capacity");
        *length=unsigned(e.result.size()); std::memcpy(output,e.result.data(),*length);
        metadata[0]=e.options.width; metadata[1]=e.options.height; metadata[2]=s.timestamp; metadata[3]=s.duration;
        metadata[4]=s.generation; metadata[5]=s.usedQp;
        stats[0]=e.lastMs; stats[1]=s.rate.average; stats[2]=s.rate.target && s.rate.average>s.rate.target*1.1 ? 1:0;
    });
}
__declspec(dllexport) int __cdecl AascDesktopConfigure(uint64_t id,unsigned bitrate) {
    return guarded([&]{ auto it=desktops.find(id); if(it==desktops.end()) throw std::runtime_error("unknown desktop session"); it->second->rate.configure(bitrate); });
}
__declspec(dllexport) int __cdecl AascDesktopDestroy(uint64_t id) {
    return guarded([&]{ if(!desktops.erase(id)) throw std::runtime_error("unknown desktop session"); });
}
__declspec(dllexport) int __cdecl AascEncoderDestroy(uint64_t id) {
    return guarded([&]{ if(!sessions.erase(id)) throw std::runtime_error("unknown encoder session"); });
}
__declspec(dllexport) const char* __cdecl AascEncoderError() { return lastError.c_str(); }
}

#ifdef AASC_NATIVE_PROBE
int main(int argc,char** argv) {
    try {
        if(argc<4) throw std::runtime_error("NativeEncoderProbe shader-dir width height [output.h264] [frames]");
        std::unique_ptr<NativeSession> session;
        unsigned rebuilds=0,fresh=0,reused=0,pointerEvents=0;
        const unsigned maxWidth=argc>6?unsigned(std::stoul(argv[6])):0,maxHeight=argc>7?unsigned(std::stoul(argv[7])):0;
        uint64_t encodedBytes=0;
        uint64_t submissions=0,cpuWaits=0,copyBytes=0,supplementalCopies=0;
        const auto create=[&](unsigned width,unsigned height) {
            session=std::make_unique<NativeSession>(width,height,26,0,fs::path(argv[1]),true,maxWidth,maxHeight,true);
            session->desktop=std::make_unique<DesktopInput>(session->gpu->inputDevice(),session->captureOutput);
        };
        create(unsigned(std::stoul(argv[2])),unsigned(std::stoul(argv[3])));
        const unsigned frames=argc>5?unsigned(std::stoul(argv[5])):100;
        if(frames<1 || frames>1000) throw std::runtime_error("frames outside 1..1000");
        std::vector<double> times;
        std::ofstream output;
        if(argc>4 && std::string(argv[4])!="-") output.open(argv[4],std::ios::binary|std::ios::trunc);
        for(unsigned i=0;i<frames+5;) {
            try {
                ID3D11Texture2D* texture=nullptr; const auto started=Clock::now();
                while(!texture && elapsed(started)<5000) texture=session->desktop->acquire(100);
                if(!texture) throw std::runtime_error("initial desktop unavailable after 5 seconds");
                session->encode(texture);
                if(i>=5) {
                    times.push_back(session->lastMs);encodedBytes+=session->result.size();
                    const auto& sample=session->lastSample;
                    submissions+=sample.submissions;cpuWaits+=sample.cpuWaits;copyBytes+=sample.copiedBytes;supplementalCopies+=sample.supplementalCopies;
                }
                if(output && i>=5 && i<11) output.write(reinterpret_cast<const char*>(session->result.data()),std::streamsize(session->result.size()));
                ++i;
            }
            catch(const Failure& failure) {
                const bool recoverable=failure.hr==DXGI_ERROR_ACCESS_LOST || failure.hr==DXGI_ERROR_DEVICE_REMOVED || failure.hr==DXGI_ERROR_DEVICE_RESET;
                if(!recoverable || rebuilds>=3) throw;
                fresh+=session->desktop->fresh; reused+=session->desktop->reused; pointerEvents+=session->desktop->pointerEvents;
                session.reset(); ++rebuilds;
                // 重建整个采集与编码会话，旧尺寸缓存及共享纹理绝不跨显示模式复用。
                const auto d=primaryDesktop().description;
                create(unsigned(d.DesktopCoordinates.right-d.DesktopCoordinates.left),unsigned(d.DesktopCoordinates.bottom-d.DesktopCoordinates.top));
            }
        }
        std::sort(times.begin(),times.end());
        // 仅扩展探针JSON；生产ABI保持原有输出布局，不向旧调用方写入额外字段。
        std::cout << "{\"ok\":true,\"source\":\"dxgi\",\"pixelCpuReadback\":false,\"cursorComposited\":false,\"frames\":" << frames
            << ",\"encodedBytes\":" << encodedBytes << ",\"qp\":26,\"estimated30fpsBitrate\":" << (encodedBytes*8*30/frames)
            << ",\"p50Ms\":" << times[(times.size()-1)/2] << ",\"p95Ms\":" << times[(times.size()*95-1)/100]
            << ",\"rebuilds\":" << rebuilds << ",\"width\":" << session->options.width << ",\"height\":" << session->options.height
            << ",\"fresh\":" << fresh+session->desktop->fresh << ",\"cached\":" << reused+session->desktop->reused
            << ",\"commandSubmissions\":" << submissions << ",\"cpuFenceWaits\":" << cpuWaits
            << ",\"packetCopiedBytes\":" << copyBytes << ",\"supplementalCopies\":" << supplementalCopies
            << ",\"pointerEvents\":" << pointerEvents+session->desktop->pointerEvents << ",\"adapter\":" << session->gpu->adapterJson() << "}\n";
        return 0;
    } catch(const std::exception& ex) { std::cout << "{\"ok\":false,\"error\":" << quote(ex.what()) << "}\n"; return 1; }
}
#endif
