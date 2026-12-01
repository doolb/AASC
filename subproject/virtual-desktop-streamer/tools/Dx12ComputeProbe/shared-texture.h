#pragma once
#include <d3d11_4.h>

// 本文件在main.cpp的工具命名空间内包含，复用check/Failure及ComPtr。
// 两枚fence各只有一个生产者，避免双API交替Signal同一fence造成值回退。
class SharedTexture {
    struct Handle {
        HANDLE value = nullptr;
        ~Handle() { if (value) CloseHandle(value); }
        Handle() = default;
        Handle(const Handle&) = delete;
        Handle& operator=(const Handle&) = delete;
    };
    ComPtr<ID3D11Device> device11;
    ComPtr<ID3D11DeviceContext> context11;
    ComPtr<ID3D11Device5> device5;
    ComPtr<ID3D11DeviceContext4> context4;
    ComPtr<ID3D11Texture2D> source11, shared11;
    ComPtr<ID3D11Fence> ready11, consumed11;
    ComPtr<ID3D12Fence> ready12, consumed12;
    ComPtr<ID3D12Resource> texture12;
    uint64_t serial = 0;
    uint32_t width, height;

    void shareFence(ID3D12Device* device, ComPtr<ID3D12Fence>& fence12, ComPtr<ID3D11Fence>& fence11) {
        check(device->CreateFence(0, D3D12_FENCE_FLAG_SHARED, IID_PPV_ARGS(&fence12)), "Create shared fence");
        Handle handle;
        check(device->CreateSharedHandle(fence12.Get(), nullptr, GENERIC_ALL, nullptr, &handle.value), "Share fence handle");
        check(device5->OpenSharedFence(handle.value, IID_PPV_ARGS(&fence11)), "OpenSharedFence D3D11");
    }
public:
    ID3D11Device* producerDevice() const { return device11.Get(); }
    ID3D11DeviceContext* producerContext() const { return context11.Get(); }
    SharedTexture(ID3D12Device* device, IDXGIAdapter1* adapter, uint32_t w, uint32_t h,
                  D3D12_CPU_DESCRIPTOR_HANDLE destination) : width(w), height(h) {
        D3D_FEATURE_LEVEL level{};
        check(D3D11CreateDevice(adapter, D3D_DRIVER_TYPE_UNKNOWN, nullptr, 0,
            nullptr, 0, D3D11_SDK_VERSION, &device11, &level, &context11), "Create D3D11 device");
        check(device11.As(&device5), "Query D3D11 Device5");
        check(context11.As(&context4), "Query D3D11 Context4");
        ComPtr<IDXGIDevice> dxgi; ComPtr<IDXGIAdapter> actualAdapter;
        check(device11.As(&dxgi), "Query D3D11 DXGI device");
        check(dxgi->GetAdapter(&actualAdapter), "D3D11 GetAdapter");
        DXGI_ADAPTER_DESC actual{}; check(actualAdapter->GetDesc(&actual), "D3D11 adapter description");
        const LUID expected = device->GetAdapterLuid();
        if (actual.AdapterLuid.LowPart != expected.LowPart || actual.AdapterLuid.HighPart != expected.HighPart)
            throw Failure("shared texture adapter", E_INVALIDARG, "D3D11 and D3D12 LUID differ");

        D3D12_HEAP_PROPERTIES heap{}; heap.Type = D3D12_HEAP_TYPE_DEFAULT;
        heap.CreationNodeMask = 1; heap.VisibleNodeMask = 1;
        D3D12_RESOURCE_DESC desc{}; desc.Dimension = D3D12_RESOURCE_DIMENSION_TEXTURE2D;
        desc.Width = width; desc.Height = height; desc.DepthOrArraySize = 1; desc.MipLevels = 1;
        desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM; desc.SampleDesc.Count = 1;
        desc.Flags = D3D12_RESOURCE_FLAG_ALLOW_RENDER_TARGET | D3D12_RESOURCE_FLAG_ALLOW_SIMULTANEOUS_ACCESS;
        check(device->CreateCommittedResource(&heap, D3D12_HEAP_FLAG_SHARED, &desc, D3D12_RESOURCE_STATE_COMMON,
            nullptr, IID_PPV_ARGS(&texture12)), "Create shared BGRA texture");
        Handle textureHandle;
        check(device->CreateSharedHandle(texture12.Get(), nullptr, GENERIC_ALL, nullptr, &textureHandle.value), "Share texture handle");
        check(device5->OpenSharedResource1(textureHandle.value, IID_PPV_ARGS(&shared11)), "OpenSharedResource1 D3D11");
        D3D11_TEXTURE2D_DESC sourceDesc{}; sourceDesc.Width = width; sourceDesc.Height = height;
        sourceDesc.MipLevels = 1; sourceDesc.ArraySize = 1; sourceDesc.Format = desc.Format;
        sourceDesc.SampleDesc.Count = 1; sourceDesc.Usage = D3D11_USAGE_DEFAULT;
        check(device11->CreateTexture2D(&sourceDesc, nullptr, &source11), "Create D3D11 producer texture");
        shareFence(device, ready12, ready11); shareFence(device, consumed12, consumed11);
        D3D12_SHADER_RESOURCE_VIEW_DESC view{};
        view.Format = desc.Format; view.ViewDimension = D3D12_SRV_DIMENSION_TEXTURE2D;
        view.Shader4ComponentMapping = D3D12_DEFAULT_SHADER_4_COMPONENT_MAPPING; view.Texture2D.MipLevels = 1;
        device->CreateShaderResourceView(texture12.Get(), &view, destination);
    }
    ID3D12Resource* resource() const { return texture12.Get(); }
    uint64_t frames() const { return serial; }
    // 直接接收同设备DXGI纹理或在本设备打开的共享纹理；只在GPU上复制像素。
    void produceTexture(ID3D11Texture2D* source, ID3D12CommandQueue* consumer) {
        D3D11_TEXTURE2D_DESC desc{}; source->GetDesc(&desc);
        if(desc.Width!=width || desc.Height!=height || desc.Format!=DXGI_FORMAT_B8G8R8A8_UNORM || desc.SampleDesc.Count!=1)
            throw Failure("external texture dimensions/format",E_INVALIDARG);
        ComPtr<ID3D11Device> owner; source->GetDevice(&owner);
        if(owner.Get()!=device11.Get()) throw Failure("external texture device",E_INVALIDARG);
        check(context4->Wait(consumed11.Get(),serial),"D3D11 Wait consumed");
        context11->CopyResource(shared11.Get(),source);
        check(context4->Signal(ready11.Get(),++serial),"D3D11 Signal ready");
        context11->Flush();
        check(device11->GetDeviceRemovedReason(),"D3D11 device status");
        check(consumer->Wait(ready12.Get(),serial),"D3D12 Wait ready");
    }
    void produce(const std::vector<uint32_t>& pixels, ID3D12CommandQueue* consumer) {
        if (pixels.size() != size_t(width)*height) throw Failure("shared producer dimensions", E_INVALIDARG);
        check(context4->Wait(consumed11.Get(), serial), "D3D11 Wait consumed");
        // 合成图像上传仅用于验证。真实DXGI资源以后替换source11，保留GPU CopyResource及同步。
        context11->UpdateSubresource(source11.Get(), 0, nullptr, pixels.data(), width*4, 0);
        context11->CopyResource(shared11.Get(), source11.Get());
        check(context4->Signal(ready11.Get(), ++serial), "D3D11 Signal ready");
        context11->Flush();
        check(device11->GetDeviceRemovedReason(), "D3D11 device status");
        check(consumer->Wait(ready12.Get(), serial), "D3D12 Wait ready");
    }
    void consumed(ID3D12CommandQueue* queue) { check(queue->Signal(consumed12.Get(), serial), "D3D12 Signal consumed"); }
};
