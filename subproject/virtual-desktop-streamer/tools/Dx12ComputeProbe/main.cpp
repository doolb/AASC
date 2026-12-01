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
struct Sample { double wall=0,color=0,transform=0,intra=0,gpuReadback=0,prepare=0,wait=0,mapCopy=0,entropy=0,compact=0,packetCopy=0,packetWait=0; size_t packetBytes=0; };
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
    DXGI_ADAPTER_DESC1 adapterDesc{};
    UINT adapterIndex = 0;
    HRESULT driverHr = E_FAIL, timestampHr = E_FAIL;
    std::string driverVersion;
    bool hasTimestamps() const { return frequency != 0; }
    uint64_t sharedFrames() const { return shared ? shared->frames() : 0; }
    explicit GpuProbe(const probe::Options& config, const fs::path& shaderDirectory) : options(config) {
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
            shared = std::make_unique<SharedTexture>(device.Get(), adapter.Get(), options.width, options.height, cpuHandle(0));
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
        D3D12_QUERY_HEAP_DESC queryDesc{}; queryDesc.Type = D3D12_QUERY_HEAP_TYPE_TIMESTAMP; queryDesc.Count = 13;
        check(device->CreateQueryHeap(&queryDesc, IID_PPV_ARGS(&queries)), "CreateQueryHeap");
        queryReadback = buffer(104, D3D12_HEAP_TYPE_READBACK, D3D12_RESOURCE_STATE_COPY_DEST);
    }
    Sample run(const std::vector<uint32_t>& pixels, const std::vector<int32_t>& residuals,
               std::vector<int32_t>& planes, std::vector<int32_t>& coefficients, std::vector<int32_t>& encoded, std::vector<uint8_t>& packet, unsigned frameIndex) {
        if (pixels.size()*4 != color.inputBytes || residuals.size()*4 != transform.inputBytes ||
            planes.size()*4 != color.outputBytes || coefficients.size()*4 != transform.outputBytes)
            throw Failure("buffer sizes", E_INVALIDARG);
        const bool full=options.verification=="full";
        const auto started = Clock::now();
        if (shared) shared->produce(pixels, queue.Get());
        if (color.upload) { Mapping upload(color.upload.Get(), color.inputBytes, true); std::memcpy(upload.data, pixels.data(), color.inputBytes); }
        if(full) { Mapping upload(transform.upload.Get(), transform.inputBytes, true); std::memcpy(upload.data, residuals.data(), transform.inputBytes); }
        check(allocator->Reset(), "Reset allocator");
        check(commands->Reset(allocator.Get(), nullptr), "Reset command list");
        ID3D12DescriptorHeap* heaps[] = {heap.Get()}; commands->SetDescriptorHeaps(1, heaps);
        commands->SetComputeRootSignature(signature.Get());
        const UINT constants[] = {options.width, options.height, options.width*options.height, probe::blockCount(options)};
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
        commands->SetComputeRootDescriptorTable(1, gpuHandle(2));
        if (frequency) commands->EndQuery(queries.Get(), D3D12_QUERY_TYPE_TIMESTAMP, 2);
        if(full) commands->Dispatch((probe::blockCount(options) + 63)/64, 1, 1);
        if (frequency) commands->EndQuery(queries.Get(), D3D12_QUERY_TYPE_TIMESTAMP, 3);
        if (intraPipeline) {
            transition(color.output.Get(),D3D12_RESOURCE_STATE_UNORDERED_ACCESS,D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE);
            commands->SetPipelineState(intraPipeline.Get()); commands->SetComputeRootDescriptorTable(1,gpuHandle(4));
            commands->SetComputeRoot32BitConstant(0,options.qp,3);
            if (frequency) commands->EndQuery(queries.Get(),D3D12_QUERY_TYPE_TIMESTAMP,4);
            const UINT blocks=((options.width+15)/16)*((options.height+15)/16);
            commands->Dispatch((blocks+31)/32,1,1);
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
        if (frequency) commands->ResolveQueryData(queries.Get(), D3D12_QUERY_TYPE_TIMESTAMP, 0, 11, queryReadback.Get(), 0);
        check(commands->Close(), "Close command list");
        Sample sample; sample.prepare=elapsed(started);
        const auto submitted=Clock::now();
        ID3D12CommandList* lists[] = {commands.Get()}; queue->ExecuteCommandLists(1, lists);
        if (shared) shared->consumed(queue.Get());
        check(queue->Signal(fence.Get(), ++fenceValue), "Signal fence");
        if (fence->GetCompletedValue() < fenceValue) {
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
            Mapping read(queryReadback.Get(), 104, false);
            const auto* ticks = static_cast<const uint64_t*>(read.data);
            if (ticks[1] < ticks[0] || ticks[3] < ticks[2]) throw Failure("timestamps", E_FAIL, "nonmonotonic timestamps");
            if (intraPipeline) {
                if (ticks[5]<ticks[4]) throw Failure("intra timestamps",E_FAIL);
                sample.intra=double(ticks[5]-ticks[4])*1000.0/double(frequency);
            }
            if (ticks[10]<ticks[9]) throw Failure("readback timestamps",E_FAIL);
            if(encodePipeline) {
                if(ticks[7]<ticks[6] || ticks[8]<ticks[7] || ticks[12]<ticks[11]) throw Failure("packet timestamps",E_FAIL);
                sample.entropy=double(ticks[7]-ticks[6])*1000.0/double(frequency);
                sample.compact=double(ticks[8]-ticks[7])*1000.0/double(frequency);
                sample.packetCopy=double(ticks[12]-ticks[11])*1000.0/double(frequency);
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
            for(const auto* entry:{"encode","offsets","groupOffsets","compact"}) shaderCode(directory/"packet.hlsl",entry,false,true);
            std::cout << "{\"success\":true,\"compiledShaders\":8}\n";return 0;
        }
        if (argc == 2 && std::string(argv[1]) == "--help") {
            std::cout << "Dx12ComputeProbe --width N --height N --iterations 100..1000 --pattern black|white|red|green|blue|gradient|checker|noise|mixed [--adapter N] [--shader-dir PATH] [--dump-prefix PATH] [--input buffer|shared-texture] [--sequence static|alternating] [--h264-output FILE] [--video-mode ipcm|intra] [--qp 0..51] [--encode-sink none|memory|file] [--cpu-benchmark on|off] [--entropy cpu|gpu] [--verification full|packet]\n";
            return 0;
        }
        const auto o = probe::parseOptions(std::vector<std::string>(argv + 1, argv + argc));
        std::array<std::vector<uint32_t>,2> pixels;
        std::array<std::vector<int32_t>,2> residuals, expectedColor, expectedTransform, expectedIntra, reconstructed;
        pixels[0] = probe::makePixels(o); residuals[0] = probe::makeResiduals(probe::blockCount(o));
        expectedColor[0] = probe::colorReference(pixels[0], o);
        expectedTransform[0] = probe::transformReference(residuals[0]);
        if (o.sequence == "alternating") {
            pixels[1] = pixels[0]; residuals[1] = residuals[0];
            for (auto& pixel : pixels[1]) pixel ^= 0x00ffffffu;
            for (auto& residual : residuals[1]) residual = -residual;
            expectedColor[1] = probe::colorReference(pixels[1], o);
            expectedTransform[1] = probe::transformReference(residuals[1]);
        }
        if (o.videoMode=="intra") for (unsigned i=0;i<(o.sequence=="alternating" ? 2u : 1u);++i) {
            expectedIntra[i]=probe::h264::intraReference(expectedColor[i],o.width,o.height,o.qp);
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
        GpuProbe gpu(o, o.shaderDirectory.empty() ? defaultShaders() : fs::u8path(o.shaderDirectory));
        adapterReport = gpu.adapterJson();
        std::vector<int32_t> planes(expectedColor[0].size(), -999999), coefficients(expectedTransform[0].size(), -999999);
        std::vector<int32_t> encoded;
        std::vector<uint8_t> gpuPacket;
        std::array<std::array<std::vector<uint8_t>,2>,2> expectedPackets;
        if(o.entropy=="gpu") for(unsigned phase=0;phase<(o.sequence=="alternating" ? 2u : 1u);++phase)
            for(unsigned frame=0;frame<2;++frame) expectedPackets[phase][frame]=probe::h264::intraFrame(expectedIntra[phase],o.width,o.height,o.qp,frame);
        std::vector<double> gpuEntropy,gpuCompact,packetCopy,packetWait,packetBytes;
        std::vector<double> wall,color,transform,intra,gpuReadback,prepare,wait,mapCopy,cavlc,fileWrite,pathToPacket;
        std::vector<double> cpuColor,cpuCompute,cpuCavlc,cpuTotal;
        for (uint32_t i = 0; i < o.iterations + 5; ++i) {
            const uint32_t phase = o.sequence == "alternating" ? i%2 : 0;
            const unsigned frameIndex=i<5 ? i : i-5;
            const auto sample = gpu.run(pixels[phase], residuals[phase], planes, coefficients, encoded,gpuPacket,frameIndex);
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
                    const auto cpuBlocks=probe::h264::intraReference(cpuPlanes,o.width,o.height,o.qp);
                    const double computeMs=elapsed(computeStart);
                    const auto packStart=Clock::now();
                    const auto cpuPacket=probe::h264::intraFrame(cpuBlocks,o.width,o.height,o.qp,frameIndex);
                    const double cavlcMs=elapsed(packStart),totalMs=elapsed(cpuStart);
                    if (cpuPacket!=packet) throw Failure("CPU/GPU packet comparison",E_FAIL);
                    if (i>=5) { cpuColor.push_back(colorMs); cpuCompute.push_back(computeMs); cpuCavlc.push_back(cavlcMs); cpuTotal.push_back(totalMs); }
                }
                if (i>=5) {
                    if(o.entropy=="cpu") cavlc.push_back(packedMs);
                    pathToPacket.push_back(sample.wall+packedMs);
                    video->account(packet);
                    if (o.encodeSink=="file") fileWrite.push_back(video->writeFrame(packet,phase));
                }
            }
            if (i<5) continue;
            if(o.entropy=="gpu") { gpuEntropy.push_back(sample.entropy);gpuCompact.push_back(sample.compact);packetCopy.push_back(sample.packetCopy);packetWait.push_back(sample.packetWait);packetBytes.push_back(double(sample.packetBytes)); }
            wall.push_back(sample.wall); color.push_back(sample.color); transform.push_back(sample.transform); intra.push_back(sample.intra);
            gpuReadback.push_back(sample.gpuReadback); prepare.push_back(sample.prepare); wait.push_back(sample.wait); mapCopy.push_back(sample.mapCopy);
        }
        if (video) video->finish();
        if (!o.dumpPrefix.empty()) writeDump(o.dumpPrefix, planes, coefficients);
        std::cout << "{\"schemaVersion\":5,\"success\":true,\"scope\":"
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
