// 验证 LSFG 第一个阶段的真实 GPU 计算与回读，不依赖播放器窗口。
#include <windows.h>
#include <d3d12.h>
#include <wrl/client.h>
#include <algorithm>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <iostream>
#include <iterator>
#include <stdexcept>
#include <vector>

using Microsoft::WRL::ComPtr;

static void check(HRESULT result, const char* step) {
    if (FAILED(result)) throw std::runtime_error(std::string(step) + " HRESULT=" + std::to_string(static_cast<uint32_t>(result)));
}

static ComPtr<ID3D12Resource> buffer(ID3D12Device* device, UINT64 size, D3D12_HEAP_TYPE heap,
                                     D3D12_RESOURCE_STATES state) {
    D3D12_HEAP_PROPERTIES properties{};
    properties.Type = heap;
    properties.CreationNodeMask = properties.VisibleNodeMask = 1;
    D3D12_RESOURCE_DESC desc{};
    desc.Dimension = D3D12_RESOURCE_DIMENSION_BUFFER;
    desc.Width = size; desc.Height = 1; desc.DepthOrArraySize = 1; desc.MipLevels = 1;
    desc.SampleDesc.Count = 1; desc.Layout = D3D12_TEXTURE_LAYOUT_ROW_MAJOR;
    ComPtr<ID3D12Resource> resource;
    check(device->CreateCommittedResource(&properties, D3D12_HEAP_FLAG_NONE, &desc, state, nullptr,
                                           IID_PPV_ARGS(&resource)), "buffer");
    return resource;
}

static ComPtr<ID3D12Resource> texture(ID3D12Device* device, UINT width, UINT height, DXGI_FORMAT format,
                                      D3D12_RESOURCE_STATES state, D3D12_RESOURCE_FLAGS flags) {
    D3D12_HEAP_PROPERTIES properties{};
    properties.Type = D3D12_HEAP_TYPE_DEFAULT;
    properties.CreationNodeMask = properties.VisibleNodeMask = 1;
    D3D12_RESOURCE_DESC desc{};
    desc.Dimension = D3D12_RESOURCE_DIMENSION_TEXTURE2D;
    desc.Width = width; desc.Height = height; desc.DepthOrArraySize = 1; desc.MipLevels = 1;
    desc.Format = format; desc.SampleDesc.Count = 1; desc.Flags = flags;
    ComPtr<ID3D12Resource> resource;
    check(device->CreateCommittedResource(&properties, D3D12_HEAP_FLAG_NONE, &desc, state, nullptr,
                                           IID_PPV_ARGS(&resource)), "texture");
    return resource;
}

static void transition(ID3D12GraphicsCommandList* list, ID3D12Resource* resource,
                       D3D12_RESOURCE_STATES before, D3D12_RESOURCE_STATES after) {
    D3D12_RESOURCE_BARRIER barrier{};
    barrier.Type = D3D12_RESOURCE_BARRIER_TYPE_TRANSITION;
    barrier.Transition.pResource = resource;
    barrier.Transition.StateBefore = before; barrier.Transition.StateAfter = after;
    barrier.Transition.Subresource = D3D12_RESOURCE_BARRIER_ALL_SUBRESOURCES;
    list->ResourceBarrier(1, &barrier);
}

int wmain(int argc, wchar_t** argv) {
    try {
        if (argc != 3 || (std::wstring(argv[2]) != L"white" && std::wstring(argv[2]) != L"black"))
            throw std::runtime_error("usage: lsfg-mipmap-probe.exe <255.dxbc> <white|black>");
        const bool white = std::wstring(argv[2]) == L"white";
        std::ifstream file(argv[1], std::ios::binary);
        std::vector<char> shader((std::istreambuf_iterator<char>(file)), std::istreambuf_iterator<char>());
        if (shader.empty()) throw std::runtime_error("shader file missing");
        ComPtr<ID3D12Device> device;
        check(D3D12CreateDevice(nullptr, D3D_FEATURE_LEVEL_11_0, IID_PPV_ARGS(&device)), "device");
        D3D12_DESCRIPTOR_RANGE ranges[2]{};
        ranges[0] = {D3D12_DESCRIPTOR_RANGE_TYPE_SRV, 1, 0, 0, 0};
        ranges[1] = {D3D12_DESCRIPTOR_RANGE_TYPE_UAV, 7, 0, 0, 1};
        D3D12_ROOT_PARAMETER roots[2]{};
        roots[0].ParameterType = D3D12_ROOT_PARAMETER_TYPE_32BIT_CONSTANTS;
        roots[0].Constants = {0, 0, 12};
        roots[1].ParameterType = D3D12_ROOT_PARAMETER_TYPE_DESCRIPTOR_TABLE;
        roots[1].DescriptorTable = {2, ranges};
        D3D12_STATIC_SAMPLER_DESC sampler{};
        sampler.Filter = D3D12_FILTER_MIN_MAG_MIP_LINEAR;
        sampler.AddressU = sampler.AddressV = sampler.AddressW = D3D12_TEXTURE_ADDRESS_MODE_CLAMP;
        sampler.ShaderVisibility = D3D12_SHADER_VISIBILITY_ALL;
        sampler.MaxLOD = D3D12_FLOAT32_MAX;
        D3D12_ROOT_SIGNATURE_DESC rootDesc{};
        rootDesc.NumParameters = 2; rootDesc.pParameters = roots;
        rootDesc.NumStaticSamplers = 1; rootDesc.pStaticSamplers = &sampler;
        ComPtr<ID3DBlob> rootBytes, errors;
        check(D3D12SerializeRootSignature(&rootDesc, D3D_ROOT_SIGNATURE_VERSION_1, &rootBytes, &errors), "serialize root");
        ComPtr<ID3D12RootSignature> root;
        check(device->CreateRootSignature(0, rootBytes->GetBufferPointer(), rootBytes->GetBufferSize(), IID_PPV_ARGS(&root)), "root");
        D3D12_COMPUTE_PIPELINE_STATE_DESC pipelineDesc{};
        pipelineDesc.pRootSignature = root.Get(); pipelineDesc.CS = {shader.data(), shader.size()};
        ComPtr<ID3D12PipelineState> pipeline;
        check(device->CreateComputePipelineState(&pipelineDesc, IID_PPV_ARGS(&pipeline)), "pipeline");
        D3D12_COMMAND_QUEUE_DESC queueDesc{}; queueDesc.Type = D3D12_COMMAND_LIST_TYPE_COMPUTE;
        ComPtr<ID3D12CommandQueue> queue;
        check(device->CreateCommandQueue(&queueDesc, IID_PPV_ARGS(&queue)), "queue");
        ComPtr<ID3D12CommandAllocator> allocator;
        check(device->CreateCommandAllocator(queueDesc.Type, IID_PPV_ARGS(&allocator)), "allocator");
        ComPtr<ID3D12GraphicsCommandList> list;
        check(device->CreateCommandList(0, queueDesc.Type, allocator.Get(), pipeline.Get(), IID_PPV_ARGS(&list)), "list");
        ComPtr<ID3D12Fence> fence;
        check(device->CreateFence(0, D3D12_FENCE_FLAG_NONE, IID_PPV_ARGS(&fence)), "fence");
        D3D12_DESCRIPTOR_HEAP_DESC heapDesc{};
        heapDesc.Type = D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV; heapDesc.NumDescriptors = 8;
        heapDesc.Flags = D3D12_DESCRIPTOR_HEAP_FLAG_SHADER_VISIBLE;
        ComPtr<ID3D12DescriptorHeap> heap;
        check(device->CreateDescriptorHeap(&heapDesc, IID_PPV_ARGS(&heap)), "descriptor heap");
        const UINT increment = device->GetDescriptorHandleIncrementSize(heapDesc.Type);
        auto handle = heap->GetCPUDescriptorHandleForHeapStart();
        auto input = texture(device.Get(), 64, 64, DXGI_FORMAT_R8G8B8A8_UNORM,
                             D3D12_RESOURCE_STATE_COPY_DEST, D3D12_RESOURCE_FLAG_NONE);
        D3D12_SHADER_RESOURCE_VIEW_DESC srv{};
        srv.Format = DXGI_FORMAT_R8G8B8A8_UNORM; srv.ViewDimension = D3D12_SRV_DIMENSION_TEXTURE2D;
        srv.Shader4ComponentMapping = D3D12_DEFAULT_SHADER_4_COMPONENT_MAPPING; srv.Texture2D.MipLevels = 1;
        device->CreateShaderResourceView(input.Get(), &srv, handle);
        std::vector<ComPtr<ID3D12Resource>> outputs;
        for (UINT i = 0; i < 7; ++i) {
            outputs.push_back(texture(device.Get(), 64 >> i, 64 >> i, DXGI_FORMAT_R8_UNORM,
                                      D3D12_RESOURCE_STATE_UNORDERED_ACCESS, D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS));
            handle.ptr += increment;
            D3D12_UNORDERED_ACCESS_VIEW_DESC uav{};
            uav.Format = DXGI_FORMAT_R8_UNORM; uav.ViewDimension = D3D12_UAV_DIMENSION_TEXTURE2D;
            device->CreateUnorderedAccessView(outputs.back().Get(), nullptr, &uav, handle);
        }
        auto upload = buffer(device.Get(), 64 * 256, D3D12_HEAP_TYPE_UPLOAD, D3D12_RESOURCE_STATE_GENERIC_READ);
        constexpr UINT64 readbackStride = 64 * 256;
        auto readback = buffer(device.Get(), 7 * readbackStride, D3D12_HEAP_TYPE_READBACK, D3D12_RESOURCE_STATE_COPY_DEST);
        void* mapped = nullptr;
        check(upload->Map(0, nullptr, &mapped), "map upload");
        std::memset(mapped, white ? 255 : 0, 64 * 256);
        upload->Unmap(0, nullptr);
        D3D12_TEXTURE_COPY_LOCATION source{};
        source.pResource = upload.Get(); source.Type = D3D12_TEXTURE_COPY_TYPE_PLACED_FOOTPRINT;
        source.PlacedFootprint.Footprint = {DXGI_FORMAT_R8G8B8A8_UNORM, 64, 64, 1, 256};
        D3D12_TEXTURE_COPY_LOCATION destination{};
        destination.pResource = input.Get(); destination.Type = D3D12_TEXTURE_COPY_TYPE_SUBRESOURCE_INDEX;
        list->CopyTextureRegion(&destination, 0, 0, 0, &source, nullptr);
        transition(list.Get(), input.Get(), D3D12_RESOURCE_STATE_COPY_DEST, D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE);
        ID3D12DescriptorHeap* heaps[] = {heap.Get()}; list->SetDescriptorHeaps(1, heaps);
        list->SetComputeRootSignature(root.Get()); list->SetPipelineState(pipeline.Get());
        struct Constants { uint32_t offset[2], first, firstSecondary, color, hdr; float scale, time, threshold; uint32_t pad[3]; };
        Constants constants{}; constants.scale = 1.0f; constants.threshold = 0.5f;
        list->SetComputeRoot32BitConstants(0, 12, &constants, 0);
        list->SetComputeRootDescriptorTable(1, heap->GetGPUDescriptorHandleForHeapStart());
        list->Dispatch(1, 1, 1);
        for (UINT i = 0; i < outputs.size(); ++i) {
            transition(list.Get(), outputs[i].Get(), D3D12_RESOURCE_STATE_UNORDERED_ACCESS, D3D12_RESOURCE_STATE_COPY_SOURCE);
            source = {}; source.pResource = outputs[i].Get(); source.Type = D3D12_TEXTURE_COPY_TYPE_SUBRESOURCE_INDEX;
            destination = {}; destination.pResource = readback.Get(); destination.Type = D3D12_TEXTURE_COPY_TYPE_PLACED_FOOTPRINT;
            destination.PlacedFootprint.Offset = i * readbackStride;
            destination.PlacedFootprint.Footprint = {DXGI_FORMAT_R8_UNORM, 64U >> i, 64U >> i, 1, 256};
            list->CopyTextureRegion(&destination, 0, 0, 0, &source, nullptr);
        }
        check(list->Close(), "close list");
        ID3D12CommandList* lists[] = {list.Get()}; queue->ExecuteCommandLists(1, lists);
        check(queue->Signal(fence.Get(), 1), "signal");
        HANDLE event = CreateEventW(nullptr, FALSE, FALSE, nullptr);
        if (!event) throw std::runtime_error("create event failed");
        check(fence->SetEventOnCompletion(1, event), "fence event");
        DWORD wait = WaitForSingleObject(event, 10000); CloseHandle(event);
        if (wait != WAIT_OBJECT_0) throw std::runtime_error("GPU timeout");
        check(device->GetDeviceRemovedReason(), "device removed");
        D3D12_RANGE range{0, 7 * readbackStride};
        check(readback->Map(0, &range, &mapped), "map readback");
        auto* bytes = static_cast<uint8_t*>(mapped);
        bool valid = true;
        for (unsigned i = 0; i < 7; ++i) {
            unsigned minimum = 255, maximum = 0;
            for (unsigned y = 0; y < (64U >> i); ++y) for (unsigned x = 0; x < (64U >> i); ++x) {
                const auto value = unsigned(bytes[i * readbackStride + y * 256 + x]);
                minimum = std::min(minimum, value); maximum = std::max(maximum, value);
            }
            std::cout << (white ? "white" : "black") << " level=" << i << " min=" << minimum << " max=" << maximum << '\n';
            valid = valid && (white ? minimum >= 200 : maximum <= 10);
        }
        D3D12_RANGE empty{0, 0}; readback->Unmap(0, &empty);
        return valid ? 0 : 1;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
