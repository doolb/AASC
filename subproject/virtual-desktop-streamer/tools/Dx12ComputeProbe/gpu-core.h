#pragma once
#define NOMINMAX
#include <windows.h>
#include <bcrypt.h>
#include <d3d12.h>
#include <dxgi1_4.h>
#include <d3dcompiler.h>
#include <d3d11_4.h>
#include <wrl/client.h>
#include <chrono>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <memory>
#include <sstream>
#include "reference.h"
#include "intra-reference.h"

using Microsoft::WRL::ComPtr;
using Clock = std::chrono::steady_clock;
namespace fs = std::filesystem;

namespace {
std::string hexValue(uint64_t value) {
    std::ostringstream out; out << "0x" << std::hex << value; return out.str();
}
std::string quote(const std::string& value) {
    std::ostringstream out; out << '"';
    for (const unsigned char ch : value) {
        switch (ch) {
        case '"': out << "\\\""; break;
        case '\\': out << "\\\\"; break;
        case '\n': out << "\\n"; break;
        case '\r': out << "\\r"; break;
        case '\t': out << "\\t"; break;
        default:
            if (ch < 32) out << "\\u" << std::hex << std::setw(4) << std::setfill('0') << int(ch) << std::dec;
            else out << char(ch);
        }
    }
    out << '"'; return out.str();
}
struct Failure : std::runtime_error {
    std::string stage;
    HRESULT hr;
    Failure(const std::string& step, HRESULT code, const std::string& detail = "")
        : std::runtime_error(step + " " + hexValue(uint32_t(code)) + " " + detail), stage(step), hr(code) {}
};
void check(HRESULT hr, const char* stage) { if (FAILED(hr)) throw Failure(stage, hr); }
std::string utf8(const wchar_t* source) {
    const int count = WideCharToMultiByte(CP_UTF8, 0, source, -1, nullptr, 0, nullptr, nullptr);
    if (!count) throw Failure("utf8", HRESULT_FROM_WIN32(GetLastError()));
    std::string result(size_t(count), '\0');
    WideCharToMultiByte(CP_UTF8, 0, source, -1, result.data(), count, nullptr, nullptr);
    result.pop_back(); return result;
}
struct Event {
    HANDLE handle = CreateEventW(nullptr, FALSE, FALSE, nullptr);
    Event() { if (!handle) throw Failure("CreateEvent", HRESULT_FROM_WIN32(GetLastError())); }
    ~Event() { if (handle) CloseHandle(handle); }
    Event(const Event&) = delete;
    Event& operator=(const Event&) = delete;
};
struct Mapping {
    ID3D12Resource* resource;
    void* data = nullptr;
    bool writing;
    Mapping(ID3D12Resource* r, size_t size, bool write) : resource(r), writing(write) {
        D3D12_RANGE range{0, write ? 0 : size};
        check(resource->Map(0, &range, &data), "Map");
    }
    ~Mapping() { D3D12_RANGE none{0,0}; resource->Unmap(0, writing ? nullptr : &none); }
    Mapping(const Mapping&) = delete;
    Mapping& operator=(const Mapping&) = delete;
};
struct Buffers {
    ComPtr<ID3D12Resource> upload, input, output, readback;
    size_t inputBytes = 0, outputBytes = 0;
};
struct Sample {
    double wall=0,color=0,transform=0,intra=0,gpuReadback=0,prepare=0,wait=0,mapCopy=0,entropy=0,compact=0,packetCopy=0,packetWait=0;
    size_t packetBytes=0,prefetchedBytes=0,copiedBytes=0;
    unsigned submissions=0,cpuWaits=0,supplementalCopies=0;
};
double elapsed(Clock::time_point start) { return std::chrono::duration<double,std::milli>(Clock::now()-start).count(); }

#include "shared-texture.h"
#include "shader-bytecode.h"

class GpuProbe {
    ComPtr<IDXGIFactory1> factory;
    ComPtr<IDXGIAdapter1> adapter;
    ComPtr<ID3D12Device> device;
    ComPtr<ID3D12CommandQueue> queue;
    ComPtr<ID3D12CommandAllocator> allocator;
    ComPtr<ID3D12GraphicsCommandList> commands;
    ComPtr<ID3D12Fence> fence;
    ComPtr<ID3D12RootSignature> signature;
    ComPtr<ID3D12PipelineState> colorPipeline, transformPipeline, intraPipeline;
    ComPtr<ID3D12DescriptorHeap> heap;
    ComPtr<ID3D12QueryHeap> queries;
    ComPtr<ID3D12Resource> queryReadback;
    Event completed;
    Buffers color, transform, intra;
    std::unique_ptr<SharedTexture> shared;
    UINT descriptorSize = 0;
    uint64_t fenceValue = 0, frequency = 0;
    probe::Options options;
    unsigned rotation=0;
    size_t sourcePixels=0;

    ComPtr<ID3D12Resource> buffer(size_t bytes, D3D12_HEAP_TYPE type, D3D12_RESOURCE_STATES state,
                                 D3D12_RESOURCE_FLAGS flags = D3D12_RESOURCE_FLAG_NONE) {
        D3D12_HEAP_PROPERTIES properties{}; properties.Type = type;
        properties.CreationNodeMask = 1; properties.VisibleNodeMask = 1;
        D3D12_RESOURCE_DESC desc{};
        desc.Dimension = D3D12_RESOURCE_DIMENSION_BUFFER; desc.Width = bytes; desc.Height = 1;
        desc.DepthOrArraySize = 1; desc.MipLevels = 1; desc.SampleDesc.Count = 1;
        desc.Layout = D3D12_TEXTURE_LAYOUT_ROW_MAJOR; desc.Flags = flags;
        ComPtr<ID3D12Resource> result;
        check(device->CreateCommittedResource(&properties, D3D12_HEAP_FLAG_NONE, &desc, state,
            nullptr, IID_PPV_ARGS(&result)), "CreateCommittedResource");
        return result;
    }
    D3D12_CPU_DESCRIPTOR_HANDLE cpuHandle(UINT offset) {
        auto handle = heap->GetCPUDescriptorHandleForHeapStart();
        handle.ptr += size_t(offset) * descriptorSize; return handle;
    }
    D3D12_GPU_DESCRIPTOR_HANDLE gpuHandle(UINT offset) {
        auto handle = heap->GetGPUDescriptorHandleForHeapStart();
        handle.ptr += uint64_t(offset) * descriptorSize; return handle;
    }
    Buffers createBuffers(size_t inputBytes, size_t outputBytes, UINT offset, bool bufferInput = true) {
        Buffers b; b.inputBytes = inputBytes; b.outputBytes = outputBytes;
        if (bufferInput) {
            b.upload = buffer(inputBytes, D3D12_HEAP_TYPE_UPLOAD, D3D12_RESOURCE_STATE_GENERIC_READ);
            b.input = buffer(inputBytes, D3D12_HEAP_TYPE_DEFAULT, D3D12_RESOURCE_STATE_COPY_DEST);
        }
        b.output = buffer(outputBytes, D3D12_HEAP_TYPE_DEFAULT, D3D12_RESOURCE_STATE_UNORDERED_ACCESS,
                          D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS);
        b.readback = buffer(outputBytes, D3D12_HEAP_TYPE_READBACK, D3D12_RESOURCE_STATE_COPY_DEST);
        D3D12_SHADER_RESOURCE_VIEW_DESC srv{};
        srv.ViewDimension = D3D12_SRV_DIMENSION_BUFFER; srv.Shader4ComponentMapping = D3D12_DEFAULT_SHADER_4_COMPONENT_MAPPING;
        srv.Buffer.NumElements = UINT(inputBytes / 4); srv.Buffer.StructureByteStride = 4;
        if (bufferInput) device->CreateShaderResourceView(b.input.Get(), &srv, cpuHandle(offset));
        D3D12_UNORDERED_ACCESS_VIEW_DESC uav{};
        uav.ViewDimension = D3D12_UAV_DIMENSION_BUFFER;
        uav.Buffer.NumElements = UINT(outputBytes / 4); uav.Buffer.StructureByteStride = 4;
        device->CreateUnorderedAccessView(b.output.Get(), nullptr, &uav, cpuHandle(offset + 1));
        return b;
    }
    void transition(ID3D12Resource* resource, D3D12_RESOURCE_STATES before, D3D12_RESOURCE_STATES after) {
        D3D12_RESOURCE_BARRIER barrier{}; barrier.Type = D3D12_RESOURCE_BARRIER_TYPE_TRANSITION;
        barrier.Transition.pResource = resource; barrier.Transition.StateBefore = before;
        barrier.Transition.StateAfter = after; barrier.Transition.Subresource = D3D12_RESOURCE_BARRIER_ALL_SUBRESOURCES;
        commands->ResourceBarrier(1, &barrier);
    }
    ComPtr<ID3D12PipelineState> pipeline(const fs::path& path, bool textureInput = false, const char* entry = "main", ID3D12RootSignature* root = nullptr) {
        auto shader=shaderCode(path,entry,textureInput,false);
        D3D12_COMPUTE_PIPELINE_STATE_DESC desc{};
        desc.pRootSignature = root ? root : signature.Get();
        desc.CS = {shader->GetBufferPointer(), shader->GetBufferSize()};
        ComPtr<ID3D12PipelineState> result;
        check(device->CreateComputePipelineState(&desc, IID_PPV_ARGS(&result)), "CreateComputePipelineState");
        return result;
    }
    #include "gpu-packet.h"
    void chooseAdapter() {
        check(CreateDXGIFactory1(IID_PPV_ARGS(&factory)), "CreateDXGIFactory1");
        for (UINT index = 0; ; ++index) {
            ComPtr<IDXGIAdapter1> candidate;
            const HRESULT enumerated = factory->EnumAdapters1(index, &candidate);
            if (enumerated == DXGI_ERROR_NOT_FOUND) break;
            check(enumerated, "EnumAdapters1");
            if (options.adapter >= 0 && index != UINT(options.adapter)) continue;
            DXGI_ADAPTER_DESC1 desc{}; check(candidate->GetDesc1(&desc), "GetDesc1");
            if (desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) {
                if (options.adapter >= 0) throw Failure("adapter", E_INVALIDARG, "software adapter rejected");
                continue;
            }
            const HRESULT created = D3D12CreateDevice(candidate.Get(), D3D_FEATURE_LEVEL_11_0, IID_PPV_ARGS(&device));
            if (FAILED(created)) {
                if (options.adapter >= 0) throw Failure("D3D12CreateDevice", created);
                continue;
            }
            adapter = candidate; adapterIndex = index; adapterDesc = desc;
            LARGE_INTEGER version{};
            driverHr = candidate->CheckInterfaceSupport(__uuidof(IDXGIDevice), &version);
            if (SUCCEEDED(driverHr)) driverVersion = std::to_string(HIWORD(version.HighPart)) + "." +
                std::to_string(LOWORD(version.HighPart)) + "." + std::to_string(HIWORD(version.LowPart)) + "." +
                std::to_string(LOWORD(version.LowPart));
            return;
        }
        throw Failure("adapter", DXGI_ERROR_NOT_FOUND, "no requested hardware D3D12 adapter available");
    }
public:
    void setQp(unsigned qp) { if(qp>51) throw std::runtime_error("invalid QP"); options.qp=qp; }
    ID3D11Device* inputDevice() const { return shared ? shared->producerDevice() : nullptr; }
    ID3D11DeviceContext* inputContext() const { return shared ? shared->producerContext() : nullptr; }
    DXGI_ADAPTER_DESC1 adapterDesc{};
    UINT adapterIndex = 0;
    HRESULT driverHr = E_FAIL, timestampHr = E_FAIL;
    std::string driverVersion;
    bool hasTimestamps() const { return frequency != 0; }
    uint64_t sharedFrames() const { return shared ? shared->frames() : 0; }
    explicit GpuProbe(const probe::Options& config, const fs::path& shaderDirectory,unsigned inputRotation=0,unsigned sourceWidth=0,unsigned sourceHeight=0) : options(config),rotation(inputRotation) {
        if(!sourceWidth)sourceWidth=options.width;
        if(!sourceHeight)sourceHeight=options.height;
        sourcePixels=size_t(sourceWidth)*sourceHeight;
        chooseAdapter();
        D3D12_COMMAND_QUEUE_DESC queueDesc{}; queueDesc.Type = D3D12_COMMAND_LIST_TYPE_COMPUTE;
        check(device->CreateCommandQueue(&queueDesc, IID_PPV_ARGS(&queue)), "CreateCommandQueue COMPUTE");
        check(device->CreateCommandAllocator(queueDesc.Type, IID_PPV_ARGS(&allocator)), "CreateCommandAllocator");
        check(device->CreateCommandList(0, queueDesc.Type, allocator.Get(), nullptr, IID_PPV_ARGS(&commands)), "CreateCommandList");
        check(commands->Close(), "Close initial command list");
        check(device->CreateFence(0, D3D12_FENCE_FLAG_NONE, IID_PPV_ARGS(&fence)), "CreateFence");

        D3D12_DESCRIPTOR_RANGE ranges[2]{};
        ranges[0] = {D3D12_DESCRIPTOR_RANGE_TYPE_SRV, 1, 0, 0, D3D12_DESCRIPTOR_RANGE_OFFSET_APPEND};
        ranges[1] = {D3D12_DESCRIPTOR_RANGE_TYPE_UAV, 1, 0, 0, D3D12_DESCRIPTOR_RANGE_OFFSET_APPEND};
        D3D12_ROOT_PARAMETER parameters[2]{};
        parameters[0].ParameterType = D3D12_ROOT_PARAMETER_TYPE_32BIT_CONSTANTS;
        parameters[0].Constants = {0, 0, 4};
        parameters[1].ParameterType = D3D12_ROOT_PARAMETER_TYPE_DESCRIPTOR_TABLE;
        parameters[1].DescriptorTable = {2, ranges};
        D3D12_ROOT_SIGNATURE_DESC signatureDesc{};
        signatureDesc.NumParameters = 2; signatureDesc.pParameters = parameters;
        ComPtr<ID3DBlob> serialized, errors;
        check(D3D12SerializeRootSignature(&signatureDesc, D3D_ROOT_SIGNATURE_VERSION_1, &serialized, &errors), "SerializeRootSignature");
        check(device->CreateRootSignature(0, serialized->GetBufferPointer(), serialized->GetBufferSize(), IID_PPV_ARGS(&signature)), "CreateRootSignature");
        colorPipeline = pipeline(shaderDirectory / "color-convert.hlsl", options.input == "shared-texture");
        transformPipeline = pipeline(shaderDirectory / "transform.hlsl");
        if (options.videoMode == "intra") intraPipeline = pipeline(shaderDirectory / "intra.hlsl");
        D3D12_DESCRIPTOR_HEAP_DESC heapDesc{};
        heapDesc.Type = D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV; heapDesc.NumDescriptors = 6;
        heapDesc.Flags = D3D12_DESCRIPTOR_HEAP_FLAG_SHADER_VISIBLE;
        check(device->CreateDescriptorHeap(&heapDesc, IID_PPV_ARGS(&heap)), "CreateDescriptorHeap");
        descriptorSize = device->GetDescriptorHandleIncrementSize(heapDesc.Type);
        const size_t count = size_t(options.width) * options.height;
        color = createBuffers(count * 4, (count + count / 2) * 4, 0, options.input != "shared-texture");
        if (options.input == "shared-texture")
            shared = std::make_unique<SharedTexture>(device.Get(), adapter.Get(), rotation%2?sourceHeight:sourceWidth, rotation%2?sourceWidth:sourceHeight, cpuHandle(0));
        transform = createBuffers(size_t(probe::blockCount(options)) * 64, size_t(probe::blockCount(options)) * 64, 2);

        if (intraPipeline) {
            const size_t blocks=size_t((options.width+15)/16)*((options.height+15)/16);
            intra=createBuffers(color.outputBytes,blocks*probe::h264::intraStride*4,4,false);
            D3D12_SHADER_RESOURCE_VIEW_DESC srv{};
            srv.ViewDimension=D3D12_SRV_DIMENSION_BUFFER; srv.Shader4ComponentMapping=D3D12_DEFAULT_SHADER_4_COMPONENT_MAPPING;
            srv.Buffer.NumElements=UINT(color.outputBytes/4); srv.Buffer.StructureByteStride=4;
            device->CreateShaderResourceView(color.output.Get(),&srv,cpuHandle(4));
        }

        packetInit(shaderDirectory);
        timestampHr = queue->GetTimestampFrequency(&frequency);
        if (FAILED(timestampHr) || frequency == 0) { frequency = 0; return; }
        D3D12_QUERY_HEAP_DESC queryDesc{}; queryDesc.Type = D3D12_QUERY_HEAP_TYPE_TIMESTAMP; queryDesc.Count = 15;
        check(device->CreateQueryHeap(&queryDesc, IID_PPV_ARGS(&queries)), "CreateQueryHeap");
        queryReadback = buffer(120, D3D12_HEAP_TYPE_READBACK, D3D12_RESOURCE_STATE_COPY_DEST);
    }
    Sample run(const std::vector<uint32_t>& pixels, const std::vector<int32_t>& residuals,
               std::vector<int32_t>& planes, std::vector<int32_t>& coefficients, std::vector<int32_t>& encoded, std::vector<uint8_t>& packet, unsigned frameIndex,
               ID3D11Texture2D* external = nullptr) {
        const bool full=options.verification=="full";
        if ((!external && pixels.size()*4 != (shared?sourcePixels*4:color.inputBytes)) ||
            (full && (residuals.size()*4 != transform.inputBytes || planes.size()*4 != color.outputBytes || coefficients.size()*4 != transform.outputBytes)))
            throw Failure("buffer sizes", E_INVALIDARG);
        if(external && !shared) throw Failure("external input requires shared texture",E_INVALIDARG);
        const auto started = Clock::now();
        if (shared) {
            if(external) shared->produceTexture(external,queue.Get());
            else shared->produce(pixels, queue.Get());
        }
        if (color.upload) { Mapping upload(color.upload.Get(), color.inputBytes, true); std::memcpy(upload.data, pixels.data(), color.inputBytes); }
        if(full) { Mapping upload(transform.upload.Get(), transform.inputBytes, true); std::memcpy(upload.data, residuals.data(), transform.inputBytes); }
        check(allocator->Reset(), "Reset allocator");
        check(commands->Reset(allocator.Get(), nullptr), "Reset command list");
        ID3D12DescriptorHeap* heaps[] = {heap.Get()}; commands->SetDescriptorHeaps(1, heaps);
        commands->SetComputeRootSignature(signature.Get());
        const UINT constants[] = {options.width, options.height, options.width*options.height, rotation};
        commands->SetComputeRoot32BitConstants(0, 4, constants, 0);
        for (Buffers* b : {&color, &transform}) {
            if (!b->input || (b==&transform && !full)) continue;
            commands->CopyResource(b->input.Get(), b->upload.Get());
            transition(b->input.Get(), D3D12_RESOURCE_STATE_COPY_DEST, D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE);
        }
        commands->SetPipelineState(colorPipeline.Get());
        commands->SetComputeRootDescriptorTable(1, gpuHandle(0));
        if (shared) transition(shared->resource(), D3D12_RESOURCE_STATE_COMMON, D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE);
        if (frequency) commands->EndQuery(queries.Get(), D3D12_QUERY_TYPE_TIMESTAMP, 0);
        commands->Dispatch((options.width + 15)/16, (options.height + 15)/16, 1);
        if (frequency) commands->EndQuery(queries.Get(), D3D12_QUERY_TYPE_TIMESTAMP, 1);
        if (shared) transition(shared->resource(), D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE, D3D12_RESOURCE_STATE_COMMON);
        commands->SetPipelineState(transformPipeline.Get());
        commands->SetComputeRoot32BitConstant(0,probe::blockCount(options),3);
        commands->SetComputeRootDescriptorTable(1, gpuHandle(2));
        if (frequency) commands->EndQuery(queries.Get(), D3D12_QUERY_TYPE_TIMESTAMP, 2);
        if(full) commands->Dispatch((probe::blockCount(options) + 63)/64, 1, 1);
        if (frequency) commands->EndQuery(queries.Get(), D3D12_QUERY_TYPE_TIMESTAMP, 3);
        if (intraPipeline) {
            transition(color.output.Get(),D3D12_RESOURCE_STATE_UNORDERED_ACCESS,D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE);
            commands->SetPipelineState(intraPipeline.Get()); commands->SetComputeRootDescriptorTable(1,gpuHandle(4));
            commands->SetComputeRoot32BitConstant(0,options.qp,3);
            if (frequency) commands->EndQuery(queries.Get(),D3D12_QUERY_TYPE_TIMESTAMP,4);
            const UINT rows=(options.height+15)/16,bandRows=(rows+15)/16;
            commands->Dispatch((rows+bandRows-1)/bandRows,1,1);
            if (frequency) commands->EndQuery(queries.Get(),D3D12_QUERY_TYPE_TIMESTAMP,5);
            transition(color.output.Get(),D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE,D3D12_RESOURCE_STATE_UNORDERED_ACCESS);
        }
        if (!intraPipeline && frequency) {
            commands->EndQuery(queries.Get(),D3D12_QUERY_TYPE_TIMESTAMP,4);
            commands->EndQuery(queries.Get(),D3D12_QUERY_TYPE_TIMESTAMP,5);
        }
        packetRecord(frameIndex);
        if(!encodePipeline && frequency) for(UINT index=6;index<=8;++index) commands->EndQuery(queries.Get(),D3D12_QUERY_TYPE_TIMESTAMP,index);
        if (frequency) commands->EndQuery(queries.Get(),D3D12_QUERY_TYPE_TIMESTAMP,9);
        for (Buffers* b : {&color, &transform, &intra}) {
            if (!b->output || !full) continue;
            // 状态转换同时建立UAV写入到回读复制的依赖，下一轮复用前恢复初始状态。
            transition(b->output.Get(), D3D12_RESOURCE_STATE_UNORDERED_ACCESS, D3D12_RESOURCE_STATE_COPY_SOURCE);
            commands->CopyResource(b->readback.Get(), b->output.Get());
            transition(b->output.Get(), D3D12_RESOURCE_STATE_COPY_SOURCE, D3D12_RESOURCE_STATE_UNORDERED_ACCESS);
            if (b->input) transition(b->input.Get(), D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE, D3D12_RESOURCE_STATE_COPY_DEST);
        }
        if(!full && color.input) transition(color.input.Get(),D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE,D3D12_RESOURCE_STATE_COPY_DEST);
        if (frequency) commands->EndQuery(queries.Get(),D3D12_QUERY_TYPE_TIMESTAMP,10);
        if (frequency) commands->ResolveQueryData(queries.Get(), D3D12_QUERY_TYPE_TIMESTAMP, 0, encodePipeline ? 15 : 11, queryReadback.Get(), 0);
        check(commands->Close(), "Close command list");
        Sample sample; sample.prepare=elapsed(started);
        const auto submitted=Clock::now();
        ID3D12CommandList* lists[] = {commands.Get()}; queue->ExecuteCommandLists(1, lists);
        ++sample.submissions;
        if (shared) shared->consumed(queue.Get());
        check(queue->Signal(fence.Get(), ++fenceValue), "Signal fence");
        if (fence->GetCompletedValue() < fenceValue) {
            ++sample.cpuWaits;
            check(fence->SetEventOnCompletion(fenceValue, completed.handle), "SetEventOnCompletion");
            const DWORD wait = WaitForSingleObject(completed.handle, 5000);
            if (wait != WAIT_OBJECT_0) throw Failure("WaitForSingleObject", wait == WAIT_TIMEOUT ?
                HRESULT_FROM_WIN32(WAIT_TIMEOUT) : HRESULT_FROM_WIN32(GetLastError()),
                "deviceRemovedReason=" + hexValue(uint32_t(device->GetDeviceRemovedReason())));
        }
        check(device->GetDeviceRemovedReason(), "GetDeviceRemovedReason");
        sample.wait=elapsed(submitted);
        const auto copying=Clock::now();
        if(full) { Mapping read(color.readback.Get(), color.outputBytes, false); std::memcpy(planes.data(), read.data, color.outputBytes); }
        if(full) { Mapping read(transform.readback.Get(), transform.outputBytes, false); std::memcpy(coefficients.data(), read.data, transform.outputBytes); }
        if (intraPipeline && full) {
            encoded.resize(intra.outputBytes/4);
            Mapping read(intra.readback.Get(),intra.outputBytes,false); std::memcpy(encoded.data(),read.data,intra.outputBytes);
        }
        sample.mapCopy=elapsed(copying);
        packetRead(packet,sample);
        sample.wall = std::chrono::duration<double, std::milli>(Clock::now() - started).count();
        if (frequency) {
            Mapping read(queryReadback.Get(), encodePipeline ? 120 : 88, false);
            const auto* ticks = static_cast<const uint64_t*>(read.data);
            if (ticks[1] < ticks[0] || ticks[3] < ticks[2]) throw Failure("timestamps", E_FAIL, "nonmonotonic timestamps");
            if (intraPipeline) {
                if (ticks[5]<ticks[4]) throw Failure("intra timestamps",E_FAIL);
                sample.intra=double(ticks[5]-ticks[4])*1000.0/double(frequency);
            }
            if (ticks[10]<ticks[9]) throw Failure("readback timestamps",E_FAIL);
            if(encodePipeline) {
                if(ticks[7]<ticks[6] || ticks[8]<ticks[7] || ticks[12]<ticks[11] || ticks[14]<ticks[13]) throw Failure("packet timestamps",E_FAIL);
                sample.entropy=double(ticks[7]-ticks[6])*1000.0/double(frequency);
                sample.compact=double(ticks[8]-ticks[7])*1000.0/double(frequency);
                sample.packetCopy=double((sample.prefetchedBytes ? ticks[12]-ticks[11] : 0)+
                    (sample.submissions>1 ? ticks[14]-ticks[13] : 0))*1000.0/double(frequency);
            }
            sample.gpuReadback=double(ticks[10]-ticks[9])*1000.0/double(frequency);
            sample.color = double(ticks[1] - ticks[0])*1000.0/double(frequency);
            sample.transform = double(ticks[3] - ticks[2])*1000.0/double(frequency);
        }
        return sample;
    }
    std::string adapterJson() const {
        std::ostringstream out;
        out << "{\"index\":" << adapterIndex << ",\"name\":" << quote(utf8(adapterDesc.Description))
            << ",\"software\":false,\"vendorId\":" << adapterDesc.VendorId << ",\"deviceId\":" << adapterDesc.DeviceId
            << ",\"luid\":" << quote(hexValue((uint64_t(uint32_t(adapterDesc.AdapterLuid.HighPart)) << 32) | adapterDesc.AdapterLuid.LowPart))
            << ",\"driverVersion\":" << (SUCCEEDED(driverHr) ? quote(driverVersion) : "null")
            << ",\"driverQueryHresult\":" << quote(hexValue(uint32_t(driverHr))) << "}";
        return out.str();
    }
};

}
