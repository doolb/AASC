// 验证 LS1 性能模式的两个阶段和输出回读，不依赖播放器窗口。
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
        if (argc != 4 || (std::wstring(argv[2]) != L"white" && std::wstring(argv[2]) != L"black" && std::wstring(argv[2]) != L"checker") ||
            (std::wstring(argv[3]) != L"quality" && std::wstring(argv[3]) != L"performance"))
            throw std::runtime_error("usage: ls1-dx12-probe.exe <shader directory> <white|black|checker> <quality|performance>");
        const bool white = std::wstring(argv[2]) == L"white";
        const bool checker = std::wstring(argv[2]) == L"checker";
        const bool quality = std::wstring(argv[3]) == L"quality";
        auto loadShader = [&](int id) {
            const std::wstring name = std::wstring(argv[1]) + L"\\" + std::to_wstring(id) + L".dxbc";
            std::ifstream file(name.c_str(), std::ios::binary);
            std::vector<char> bytes((std::istreambuf_iterator<char>(file)), std::istreambuf_iterator<char>());
            if (bytes.empty()) throw std::runtime_error("shader file missing");
            return bytes;
        };
        const auto stage = loadShader(quality ? 147 : 141);
        const auto stage2 = quality ? loadShader(148) : std::vector<char>{};
        const auto stage3 = quality ? loadShader(149) : std::vector<char>{};
        const auto reconstruction = loadShader(146);
        ComPtr<ID3D12Device> device;
        check(D3D12CreateDevice(nullptr, D3D_FEATURE_LEVEL_11_0, IID_PPV_ARGS(&device)), "device");
        D3D12_DESCRIPTOR_RANGE ranges[2]{};
        ranges[0] = {D3D12_DESCRIPTOR_RANGE_TYPE_SRV, 2, 0, 0, 0};
        ranges[1] = {D3D12_DESCRIPTOR_RANGE_TYPE_UAV, 1, 0, 0, 2};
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
        pipelineDesc.pRootSignature = root.Get(); pipelineDesc.CS = {stage.data(), stage.size()};
        ComPtr<ID3D12PipelineState> pipeline, secondPipeline, thirdPipeline, reconstructPipeline;
        check(device->CreateComputePipelineState(&pipelineDesc, IID_PPV_ARGS(&pipeline)), "stage pipeline");
        if (quality) {
            pipelineDesc.CS = {stage2.data(), stage2.size()};
            check(device->CreateComputePipelineState(&pipelineDesc, IID_PPV_ARGS(&secondPipeline)), "second pipeline");
            pipelineDesc.CS = {stage3.data(), stage3.size()};
            check(device->CreateComputePipelineState(&pipelineDesc, IID_PPV_ARGS(&thirdPipeline)), "third pipeline");
        }
        pipelineDesc.CS = {reconstruction.data(), reconstruction.size()};
        check(device->CreateComputePipelineState(&pipelineDesc, IID_PPV_ARGS(&reconstructPipeline)), "reconstruction pipeline");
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
        heapDesc.Type = D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV; heapDesc.NumDescriptors = 12;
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
        auto feature = texture(device.Get(), 128, 128, DXGI_FORMAT_R8_SNORM,
                               D3D12_RESOURCE_STATE_UNORDERED_ACCESS, D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS);
        auto output = texture(device.Get(), 128, 128, DXGI_FORMAT_R8G8B8A8_UNORM,
                              D3D12_RESOURCE_STATE_UNORDERED_ACCESS, D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS);
        ComPtr<ID3D12Resource> middleA, middleB;
        if (quality) {
            middleA = texture(device.Get(), 64, 64, DXGI_FORMAT_R8G8B8A8_UNORM,
                              D3D12_RESOURCE_STATE_UNORDERED_ACCESS, D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS);
            middleB = texture(device.Get(), 64, 64, DXGI_FORMAT_R8G8B8A8_UNORM,
                              D3D12_RESOURCE_STATE_UNORDERED_ACCESS, D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS);
        }
        // 每个阶段使用独立描述符，避免 GPU 提交后描述符被覆盖。
        auto descriptors = [&](ID3D12Resource* first, DXGI_FORMAT firstFormat, ID3D12Resource* second,
                               ID3D12Resource* target, DXGI_FORMAT targetFormat) {
            srv.Format = firstFormat; device->CreateShaderResourceView(first, &srv, handle); handle.ptr += increment;
            srv.Format = DXGI_FORMAT_R8G8B8A8_UNORM; device->CreateShaderResourceView(second, &srv, handle); handle.ptr += increment;
            D3D12_UNORDERED_ACCESS_VIEW_DESC uav{}; uav.Format = targetFormat; uav.ViewDimension = D3D12_UAV_DIMENSION_TEXTURE2D;
            device->CreateUnorderedAccessView(target, nullptr, &uav, handle); handle.ptr += increment;
        };
        descriptors(input.Get(), DXGI_FORMAT_R8G8B8A8_UNORM, nullptr,
                    quality ? middleA.Get() : feature.Get(), quality ? DXGI_FORMAT_R8G8B8A8_UNORM : DXGI_FORMAT_R8_SNORM);
        if (quality) {
            descriptors(middleA.Get(), DXGI_FORMAT_R8G8B8A8_UNORM, nullptr, middleB.Get(), DXGI_FORMAT_R8G8B8A8_UNORM);
            descriptors(middleB.Get(), DXGI_FORMAT_R8G8B8A8_UNORM, nullptr, feature.Get(), DXGI_FORMAT_R8_SNORM);
        }
        descriptors(feature.Get(), DXGI_FORMAT_R8_SNORM, input.Get(), output.Get(), DXGI_FORMAT_R8G8B8A8_UNORM);
        auto upload = buffer(device.Get(), 64 * 256, D3D12_HEAP_TYPE_UPLOAD, D3D12_RESOURCE_STATE_GENERIC_READ);
        auto readback = buffer(device.Get(), 128 * 512, D3D12_HEAP_TYPE_READBACK, D3D12_RESOURCE_STATE_COPY_DEST);
        void* mapped = nullptr;
        check(upload->Map(0, nullptr, &mapped), "map upload");
        std::memset(mapped, white ? 255 : 0, 64 * 256);
        if (checker) {
            auto* pixels = static_cast<uint8_t*>(mapped);
            for (unsigned y = 0; y < 64; ++y) for (unsigned x = 0; x < 64; ++x) {
                const uint8_t value = ((x / 8 + y / 8) % 2) ? 255 : 0;
                for (unsigned channel = 0; channel < 3; ++channel) pixels[y * 256 + x * 4 + channel] = value;
                pixels[y * 256 + x * 4 + 3] = 255;
            }
        }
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
        struct Constants { uint32_t sourceWidth, sourceHeight, capturedWidth, capturedHeight;
            uint32_t offsetX, offsetY, gamma, reserved, outputWidth, outputHeight, outX, outY; };
        Constants constants{64, 64, 64, 64, 0, 0, 0, 0, 128, 128, 0, 0};
        list->SetComputeRoot32BitConstants(0, 12, &constants, 0);
        list->SetComputeRootDescriptorTable(1, heap->GetGPUDescriptorHandleForHeapStart());
        list->Dispatch(4, 4, 1);
        if (quality) {
            transition(list.Get(), middleA.Get(), D3D12_RESOURCE_STATE_UNORDERED_ACCESS, D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE);
            auto table = heap->GetGPUDescriptorHandleForHeapStart(); table.ptr += 3ULL * increment;
            list->SetComputeRootDescriptorTable(1, table); list->SetPipelineState(secondPipeline.Get()); list->Dispatch(4, 4, 1);
            transition(list.Get(), middleB.Get(), D3D12_RESOURCE_STATE_UNORDERED_ACCESS, D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE);
            table.ptr += 3ULL * increment;
            list->SetComputeRootDescriptorTable(1, table); list->SetPipelineState(thirdPipeline.Get()); list->Dispatch(4, 4, 1);
        }
        transition(list.Get(), feature.Get(), D3D12_RESOURCE_STATE_UNORDERED_ACCESS, D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE);
        auto second = heap->GetGPUDescriptorHandleForHeapStart(); second.ptr += (quality ? 9ULL : 3ULL) * increment;
        list->SetComputeRootDescriptorTable(1, second);
        list->SetPipelineState(reconstructPipeline.Get());
        list->Dispatch(8, 8, 1);
        transition(list.Get(), output.Get(), D3D12_RESOURCE_STATE_UNORDERED_ACCESS, D3D12_RESOURCE_STATE_COPY_SOURCE);
        source = {}; source.pResource = output.Get(); source.Type = D3D12_TEXTURE_COPY_TYPE_SUBRESOURCE_INDEX;
        destination = {}; destination.pResource = readback.Get(); destination.Type = D3D12_TEXTURE_COPY_TYPE_PLACED_FOOTPRINT;
        destination.PlacedFootprint.Footprint = {DXGI_FORMAT_R8G8B8A8_UNORM, 128, 128, 1, 512};
        list->CopyTextureRegion(&destination, 0, 0, 0, &source, nullptr);
        check(list->Close(), "close list");
        ID3D12CommandList* lists[] = {list.Get()}; queue->ExecuteCommandLists(1, lists);
        check(queue->Signal(fence.Get(), 1), "signal");
        HANDLE event = CreateEventW(nullptr, FALSE, FALSE, nullptr);
        if (!event) throw std::runtime_error("create event failed");
        check(fence->SetEventOnCompletion(1, event), "fence event");
        DWORD wait = WaitForSingleObject(event, 10000); CloseHandle(event);
        if (wait != WAIT_OBJECT_0) throw std::runtime_error("GPU timeout");
        check(device->GetDeviceRemovedReason(), "device removed");
        D3D12_RANGE range{0, 128 * 512};
        check(readback->Map(0, &range, &mapped), "map readback");
        auto* bytes = static_cast<uint8_t*>(mapped);
        unsigned minimum = 255, maximum = 0, transitionPixels = 0;
        for (unsigned y = 0; y < 128; ++y) for (unsigned x = 0; x < 128; ++x) {
            minimum = std::min(minimum, unsigned(bytes[y * 512 + x * 4]));
            maximum = std::max(maximum, unsigned(bytes[y * 512 + x * 4]));
            const unsigned value = bytes[y * 512 + x * 4];
            if (value > 10 && value < 245) ++transitionPixels;
        }
        D3D12_RANGE empty{0, 0}; readback->Unmap(0, &empty);
        std::cout << (quality ? "quality " : "performance ") << (checker ? "checker" : white ? "white" : "black")
                  << " output min=" << minimum << " max=" << maximum << " transition=" << transitionPixels << '\n';
        return (checker ? minimum < 40 && maximum > 200 && transitionPixels > 0 : white ? minimum >= 200 : maximum <= 10) ? 0 : 1;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
