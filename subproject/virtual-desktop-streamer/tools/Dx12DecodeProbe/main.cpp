#include "../Dx12ComputeProbe/gpu-core.h"
#include "stream.h"
#include "shaders/decode-settings.h"

#include "dxc-shader.h"

namespace {
double processCpuMilliseconds() {
    FILETIME created{},ended{},kernel{},user{};
    if(!GetProcessTimes(GetCurrentProcess(),&created,&ended,&kernel,&user)) throw Failure("process CPU time",HRESULT_FROM_WIN32(GetLastError()));
    const auto ticks=[](FILETIME value) { return (uint64_t(value.dwHighDateTime)<<32)|value.dwLowDateTime; };
    return double(ticks(kernel)+ticks(user))/10000.0;
}
// 缓存只由显式预编译命令产生；普通解码不写盘，源码和全部依赖共同决定缓存键。
ComPtr<ID3DBlob> decodeShader(const fs::path& path,const char* entry,bool writeCache=false) {
    uint64_t hash=14695981039346656037ull;
    const auto append=[&](const std::string& value) { for(unsigned char ch:value) { hash^=ch; hash*=1099511628211ull; } hash^=255; hash*=1099511628211ull; };
    append(entry); append("dxc-v1.9.2609-cs_6_0-HV2018-O3-v1");
    for(const char* name:{"decode.hlsl","decode-core.h","intra-core.h","cavlc-tables.hlsl","picture-core.h","picture-storage.h","intra-predict.h","entropy-cabac.h","cabac-tables.h","deblock.h","deblock-tables.h","decode-settings.h"}) {
        const auto bytes=decode::readFile((path.parent_path()/name).string());
        append(std::string(bytes.begin(),bytes.end()));
    }
    const auto cache=path.parent_path()/(std::string("decode.")+entry+"."+hexValue(hash)+".cso");
    ComPtr<ID3DBlob> code,errors;
    if(!writeCache && fs::exists(cache)) { check(D3DReadFileToBlob(cache.c_str(),&code),"decoder bytecode"); return code; }
    code=compileDxil(path,entry);
    if(writeCache) check(D3DWriteBlobToFile(code.Get(),cache.c_str(),TRUE),"write explicit decoder bytecode");
    return code;
}
class GpuDecoder {
    ComPtr<ID3D12Device> device;
    ComPtr<ID3D12CommandQueue> queue;
    ComPtr<ID3D12CommandAllocator> allocator;
    ComPtr<ID3D12GraphicsCommandList> list;
    ComPtr<ID3D12Fence> fence;
    ComPtr<ID3D12RootSignature> root;
    ComPtr<ID3D12PipelineState> decodePipeline,packPipeline,filterPipeline;
    ComPtr<ID3D12Resource> bitsUpload,indexUpload,pixels,status,packed,statusRead,pixelsRead,work,states;
    Event completed;
    uint64_t serial=0;
    unsigned width,height,count;
    size_t pixelBytes,bitCapacity;
    std::string description;
    ComPtr<ID3D12Resource> buffer(size_t size,D3D12_HEAP_TYPE heap,D3D12_RESOURCE_STATES state,D3D12_RESOURCE_FLAGS flags=D3D12_RESOURCE_FLAG_NONE) {
        D3D12_HEAP_PROPERTIES p{}; p.Type=heap; p.CreationNodeMask=p.VisibleNodeMask=1;
        D3D12_RESOURCE_DESC d{}; d.Dimension=D3D12_RESOURCE_DIMENSION_BUFFER; d.Width=size; d.Height=1;
        d.DepthOrArraySize=d.MipLevels=1; d.SampleDesc.Count=1; d.Layout=D3D12_TEXTURE_LAYOUT_ROW_MAJOR; d.Flags=flags;
        ComPtr<ID3D12Resource> r; check(device->CreateCommittedResource(&p,D3D12_HEAP_FLAG_NONE,&d,state,nullptr,IID_PPV_ARGS(&r)),"decoder buffer"); return r;
    }
    void transition(ID3D12Resource* resource,D3D12_RESOURCE_STATES a,D3D12_RESOURCE_STATES b) {
        D3D12_RESOURCE_BARRIER barrier{}; barrier.Type=D3D12_RESOURCE_BARRIER_TYPE_TRANSITION;
        barrier.Transition={resource,D3D12_RESOURCE_BARRIER_ALL_SUBRESOURCES,a,b}; list->ResourceBarrier(1,&barrier);
    }
    void submit() {
        check(list->Close(),"decoder close"); ID3D12CommandList* lists[]={list.Get()}; queue->ExecuteCommandLists(1,lists);
        check(queue->Signal(fence.Get(),++serial),"decoder signal");
        check(fence->SetEventOnCompletion(serial,completed.handle),"decoder completion");
        DWORD result=WaitForSingleObject(completed.handle,5000);
        if(result!=WAIT_OBJECT_0) throw Failure("decoder fence timeout",HRESULT_FROM_WIN32(result==WAIT_TIMEOUT?WAIT_TIMEOUT:GetLastError()));
        check(device->GetDeviceRemovedReason(),"decoder device status");
    }
    void reset() { check(allocator->Reset(),"decoder allocator"); check(list->Reset(allocator.Get(),nullptr),"decoder list"); }
    ComPtr<ID3D12PipelineState> compile(const fs::path& path,const char* entry) {
        auto code=decodeShader(path,entry);
        D3D12_COMPUTE_PIPELINE_STATE_DESC d{}; d.pRootSignature=root.Get(); d.CS={code->GetBufferPointer(),code->GetBufferSize()};
        ComPtr<ID3D12PipelineState> p; check(device->CreateComputePipelineState(&d,IID_PPV_ARGS(&p)),"decoder pipeline"); return p;
    }
public:
    GpuDecoder(unsigned w,unsigned h,const fs::path& shader):width(w),height(h),count(((w+15)/16)*((h+15)/16)),pixelBytes(size_t(w)*h*3/2),bitCapacity(size_t(count)*4096) {
        ComPtr<IDXGIFactory1> factory; ComPtr<IDXGIAdapter1> adapter;
        check(CreateDXGIFactory1(IID_PPV_ARGS(&factory)),"decoder factory"); check(factory->EnumAdapters1(0,&adapter),"decoder adapter");
        DXGI_ADAPTER_DESC1 desc{}; check(adapter->GetDesc1(&desc),"decoder description");
        description="{\"index\":0,\"name\":"+quote(utf8(desc.Description))+",\"luid\":"+quote(hexValue((uint64_t(uint32_t(desc.AdapterLuid.HighPart))<<32)|desc.AdapterLuid.LowPart))+"}";
        if(desc.Flags&DXGI_ADAPTER_FLAG_SOFTWARE) throw Failure("software adapter rejected",E_INVALIDARG);
        check(D3D12CreateDevice(adapter.Get(),D3D_FEATURE_LEVEL_11_0,IID_PPV_ARGS(&device)),"decoder D3D12 device");
        D3D12_COMMAND_QUEUE_DESC q{}; q.Type=D3D12_COMMAND_LIST_TYPE_COMPUTE;
        check(device->CreateCommandQueue(&q,IID_PPV_ARGS(&queue)),"decoder queue");
        check(device->CreateCommandAllocator(q.Type,IID_PPV_ARGS(&allocator)),"decoder allocator");
        check(device->CreateCommandList(0,q.Type,allocator.Get(),nullptr,IID_PPV_ARGS(&list)),"decoder list"); check(list->Close(),"decoder initial close");
        check(device->CreateFence(0,D3D12_FENCE_FLAG_NONE,IID_PPV_ARGS(&fence)),"decoder fence");
        D3D12_ROOT_PARAMETER params[8]{};
        params[0].ParameterType=D3D12_ROOT_PARAMETER_TYPE_32BIT_CONSTANTS; params[0].Constants={0,0,4};
        for(unsigned i=1;i<8;++i) { params[i].ParameterType=i<=2?D3D12_ROOT_PARAMETER_TYPE_SRV:D3D12_ROOT_PARAMETER_TYPE_UAV; params[i].Descriptor={i<=2?i-1:i-3,0}; }
        D3D12_ROOT_SIGNATURE_DESC sd{}; sd.NumParameters=8; sd.pParameters=params;
        ComPtr<ID3DBlob> signature,error; check(D3D12SerializeRootSignature(&sd,D3D_ROOT_SIGNATURE_VERSION_1,&signature,&error),"decoder root serialization");
        check(device->CreateRootSignature(0,signature->GetBufferPointer(),signature->GetBufferSize(),IID_PPV_ARGS(&root)),"decoder root");
        decodePipeline=compile(shader,"main"); packPipeline=compile(shader,"pack");filterPipeline=compile(shader,"filter");
        bitsUpload=buffer(bitCapacity,D3D12_HEAP_TYPE_UPLOAD,D3D12_RESOURCE_STATE_GENERIC_READ);
        indexUpload=buffer(count*64,D3D12_HEAP_TYPE_UPLOAD,D3D12_RESOURCE_STATE_GENERIC_READ);
        pixels=buffer(size_t(count)*384*4,D3D12_HEAP_TYPE_DEFAULT,D3D12_RESOURCE_STATE_UNORDERED_ACCESS,D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS);
        status=buffer(count*4,D3D12_HEAP_TYPE_DEFAULT,D3D12_RESOURCE_STATE_UNORDERED_ACCESS,D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS);
        packed=buffer((pixelBytes+3)&~size_t(3),D3D12_HEAP_TYPE_DEFAULT,D3D12_RESOURCE_STATE_UNORDERED_ACCESS,D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS);
        work=buffer(size_t(count)*64*4,D3D12_HEAP_TYPE_DEFAULT,D3D12_RESOURCE_STATE_UNORDERED_ACCESS,D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS);
        states=buffer(size_t(count)*480*4,D3D12_HEAP_TYPE_DEFAULT,D3D12_RESOURCE_STATE_UNORDERED_ACCESS,D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS);
        statusRead=buffer(count*4,D3D12_HEAP_TYPE_READBACK,D3D12_RESOURCE_STATE_COPY_DEST);
        pixelsRead=buffer((pixelBytes+3)&~size_t(3),D3D12_HEAP_TYPE_READBACK,D3D12_RESOURCE_STATE_COPY_DEST);
    }
    const std::string& adapterJson() const { return description; }
    void run(const decode::Frame& frame,bool readback) {
        if(frame.rbsp.size()>bitCapacity || frame.slices.empty() || frame.slices.size()>count) throw Failure("decoder input limits",E_INVALIDARG);
        { Mapping map(bitsUpload.Get(),frame.rbsp.size(),true); std::memcpy(map.data,frame.rbsp.data(),frame.rbsp.size()); }
        { Mapping map(indexUpload.Get(),frame.slices.size()*64,true); std::memcpy(map.data,frame.slices.data(),frame.slices.size()*64); }
        const auto bind=[&]() {
            reset(); list->SetComputeRootSignature(root.Get()); UINT constants[]={width,height,UINT(frame.slices.size()),0}; list->SetComputeRoot32BitConstants(0,4,constants,0);
        list->SetComputeRootShaderResourceView(1,bitsUpload->GetGPUVirtualAddress()); list->SetComputeRootShaderResourceView(2,indexUpload->GetGPUVirtualAddress());
        list->SetComputeRootUnorderedAccessView(3,pixels->GetGPUVirtualAddress()); list->SetComputeRootUnorderedAccessView(4,status->GetGPUVirtualAddress());
        list->SetComputeRootUnorderedAccessView(5,packed->GetGPUVirtualAddress());
        list->SetComputeRootUnorderedAccessView(6,work->GetGPUVirtualAddress());list->SetComputeRootUnorderedAccessView(7,states->GetGPUVirtualAddress());
        };
        bind();
        unsigned longest=0;bool deblock=false;
        for(const auto& slice:frame.slices) { longest=std::max(longest,slice[3]-slice[2]);deblock|=slice[7]!=1; }
        D3D12_RESOURCE_BARRIER barrier{};barrier.Type=D3D12_RESOURCE_BARRIER_TYPE_UAV;
        list->SetPipelineState(decodePipeline.Get());
        for(unsigned step=0;step<(longest+DECODE_MB_CHUNK-1)/DECODE_MB_CHUNK;++step) {
            list->SetComputeRoot32BitConstant(0,step,3);list->Dispatch(UINT(frame.slices.size()),1,1);list->ResourceBarrier(1,&barrier);
            // 不回读像素/熵状态，只分批提交并等待；有界工作避免长命令列表占满GPU。
            if((step+1)%8==0) { submit();bind();list->SetPipelineState(decodePipeline.Get()); }
        }
        if(deblock) {
            list->SetPipelineState(filterPipeline.Get());
            for(unsigned step=0;step<(count+127)/128;++step) {
                list->SetComputeRoot32BitConstant(0,step,3);list->Dispatch(1,1,1);list->ResourceBarrier(1,&barrier);
                if((step+1)%8==0) { submit();bind();list->SetPipelineState(filterPipeline.Get()); }
            }
        }
        list->SetPipelineState(packPipeline.Get()); list->Dispatch(UINT((pixelBytes+255)/256),1,1);
        transition(status.Get(),D3D12_RESOURCE_STATE_UNORDERED_ACCESS,D3D12_RESOURCE_STATE_COPY_SOURCE);
        list->CopyResource(statusRead.Get(),status.Get()); transition(status.Get(),D3D12_RESOURCE_STATE_COPY_SOURCE,D3D12_RESOURCE_STATE_UNORDERED_ACCESS);
        if(readback) copyPixels();
        submit();
        Mapping map(statusRead.Get(),count*4,false); auto* errors=static_cast<unsigned*>(map.data);
        for(unsigned i=0;i<frame.slices.size();++i) if(errors[i]) throw Failure("GPU decode invalid slice",E_INVALIDARG,std::to_string(i));
    }
    void copyPixels() {
        transition(packed.Get(),D3D12_RESOURCE_STATE_UNORDERED_ACCESS,D3D12_RESOURCE_STATE_COPY_SOURCE);
        list->CopyResource(pixelsRead.Get(),packed.Get()); transition(packed.Get(),D3D12_RESOURCE_STATE_COPY_SOURCE,D3D12_RESOURCE_STATE_UNORDERED_ACCESS);
    }
    std::vector<uint8_t> read(bool copy) {
        if(copy) { reset(); copyPixels(); submit(); }
        Mapping map(pixelsRead.Get(),pixelBytes,false); auto* bytes=static_cast<uint8_t*>(map.data); return {bytes,bytes+pixelBytes};
    }
};
}
int main(int argc,char** argv) {
    try {
        if(argc==3 && std::string(argv[1])=="--compile-shaders") {
            decodeShader(fs::path(argv[2]),"main",true); decodeShader(fs::path(argv[2]),"pack",true);decodeShader(fs::path(argv[2]),"filter",true);
            std::cout << "{\"ok\":true,\"compiledShaders\":3}\n"; return 0;
        }
        if(argc!=6 && argc!=7) throw std::runtime_error("Dx12DecodeProbe input.h264 expected.i420 width height shader.hlsl [samples]");
        unsigned measured=argc==7?std::stoul(argv[6]):100;
        if(measured<1 || measured>1000) throw std::runtime_error("samples must be 1..1000");
        unsigned w=std::stoul(argv[3]),h=std::stoul(argv[4]);
        auto input=decode::readFile(argv[1]),reference=decode::readFile(argv[2]);
        auto frames=decode::parse(input,w,h); const size_t bytes=size_t(w)*h*3/2;
        if(reference.size()!=bytes*frames.size()) throw std::runtime_error("reference frame count");
        std::vector<std::vector<uint8_t>> streams,expected;
        for(size_t i=0;i<frames.size();++i) {
            auto data=frames[i].headers; data.insert(data.end(),frames[i].annexB.begin(),frames[i].annexB.end()); streams.push_back(data);
            std::vector<uint8_t> nv12(reference.begin()+i*bytes,reference.begin()+(i+1)*bytes);
            for(size_t k=0;k<size_t(w)*h/4;++k) { nv12[w*h+k*2]=reference[i*bytes+w*h+k]; nv12[w*h+k*2+1]=reference[i*bytes+w*h+w*h/4+k]; }
            expected.push_back(nv12);
        }
        GpuDecoder gpu(w,h,fs::path(argv[5]));
        // 全部校验通过后再输出成功报告，异常不留下半份ok:true结果。
        std::ostringstream report;
        report << "{\"ok\":true,\"backend\":\"d3d12-compute\",\"format\":\"nv12-buffer\",\"samples\":" << measured << ",\"adapter\":" << gpu.adapterJson() << ",\"groups\":[";
        for(int mode=0;mode<2;++mode) {
            std::vector<double> samples;
            double cpuTotal=0;
            for(unsigned iteration=0;iteration<measured+5;++iteration) {
                size_t index=iteration%frames.size(); double cpuStart=processCpuMilliseconds(); auto start=Clock::now();
                auto parsed=decode::parse(streams[index],w,h); gpu.run(parsed[0],mode==1);
                std::vector<uint8_t> actual;
                if(mode==1) actual=gpu.read(false);
                double ms=elapsed(start);
                double cpuMs=processCpuMilliseconds()-cpuStart;
                if(mode==0) actual=gpu.read(true);
                if(actual!=expected[index]) {
                    size_t first=0,differences=0;
                    for(size_t k=0;k<actual.size();++k) if(actual[k]!=expected[index][k]) { if(differences++==0) first=k; }
                    throw std::runtime_error("GPU decoded pixels mismatch frame="+std::to_string(index)+" count="+std::to_string(differences)+" first="+std::to_string(first)+" actual="+std::to_string(actual[first])+" expected="+std::to_string(expected[index][first]));
                }
                if(iteration>=5) { samples.push_back(ms); cpuTotal+=cpuMs; }
            }
            std::sort(samples.begin(),samples.end());
            if(mode) report << ',';
            report << "{\"pixelReadback\":" << (mode?"true":"false") << ",\"p50Ms\":" << probe::percentile(samples,0.50) << ",\"p95Ms\":" << probe::percentile(samples,0.95) << ",\"meanCpuMs\":" << cpuTotal/measured << '}';
        }
        // 主机索引合法但载荷损坏时，GPU本身必须报告失败，不能只依赖CPU解析拒绝。
        auto damaged=frames.front(); damaged.slices.back()[1]=1;
        bool rejected=false;
        try { gpu.run(damaged,false); }
        catch(const Failure& failure) { if(failure.stage!="GPU decode invalid slice") throw; rejected=true; }
        if(!rejected) throw std::runtime_error("GPU accepted truncated slice");
        report << "],\"gpuTruncationRejected\":true}\n"; std::cout << report.str(); return 0;
    } catch(const std::exception& ex) { std::cout << "{\"ok\":false,\"error\":" << quote(ex.what()) << "}\n"; return 1; }
}
