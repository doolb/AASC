#pragma once
#include <dxgi1_2.h>

// 持续维护Desktop Duplication及最近有效GPU纹理。鼠标事件不覆盖尚未有效的桌面缓存。
class DesktopInput {
    ComPtr<ID3D11Device> device;
    ComPtr<ID3D11DeviceContext> context;
    ComPtr<IDXGIOutput1> output;
    ComPtr<IDXGIOutputDuplication> duplication;
    ComPtr<ID3D11Texture2D> cached;
    DXGI_OUTPUT_DESC original{};
    bool valid=false;
    unsigned attempts=0;
public:
    unsigned fresh=0, reused=0, pointerEvents=0;
    DesktopInput(ID3D11Device* input, UINT outputIndex=0) : device(input) {
        device->GetImmediateContext(&context);
        ComPtr<IDXGIDevice> dxgi; ComPtr<IDXGIAdapter> adapter; ComPtr<IDXGIOutput> base;
        check(device.As(&dxgi),"capture DXGI device"); check(dxgi->GetAdapter(&adapter),"capture adapter");
        check(adapter->EnumOutputs(outputIndex,&base),"capture output"); check(base.As(&output),"capture Output1");
        check(output->GetDesc(&original),"capture output description");
        std::cerr << "capture-output " << utf8(original.DeviceName) << " rotation=" << original.Rotation << '\n';
        check(output->DuplicateOutput(device.Get(),&duplication),"DuplicateOutput");
    }
    DXGI_OUTDUPL_DESC description() const { DXGI_OUTDUPL_DESC d{}; duplication->GetDesc(&d); return d; }
    // 模式变化一律清除旧缓存并交由会话层重新建立编码尺寸，不能返回旧分辨率画面。
    ID3D11Texture2D* acquire(UINT timeout=100) {
        DXGI_OUTPUT_DESC now{}; check(output->GetDesc(&now),"capture output recheck");
        if(now.Rotation!=original.Rotation || !EqualRect(&now.DesktopCoordinates,&original.DesktopCoordinates) || !now.AttachedToDesktop) {
            valid=false; cached.Reset(); throw Failure("capture mode changed",DXGI_ERROR_ACCESS_LOST);
        }
        DXGI_OUTDUPL_FRAME_INFO info{}; ComPtr<IDXGIResource> resource;
        HRESULT hr=duplication->AcquireNextFrame(valid?0:timeout,&info,&resource);
        if(attempts++<3) std::cerr << "capture-acquire hr=" << hexValue(uint32_t(hr)) << " present=" << info.LastPresentTime.QuadPart
            << " frames=" << info.AccumulatedFrames << " metadata=" << info.TotalMetadataBufferSize << " mouse=" << info.LastMouseUpdateTime.QuadPart << '\n';
        if(hr==DXGI_ERROR_WAIT_TIMEOUT) {
            if(valid) { ++reused; return cached.Get(); }
            return nullptr;
        }
        if(FAILED(hr)) { valid=false; cached.Reset(); throw Failure("AcquireNextFrame",hr); }
        struct Release { IDXGIOutputDuplication* p; ~Release(){p->ReleaseFrame();} } release{duplication.Get()};
        if(info.LastMouseUpdateTime.QuadPart || info.PointerShapeBufferSize) ++pointerEvents;
        if(info.LastPresentTime.QuadPart==0 && info.AccumulatedFrames==0 && info.TotalMetadataBufferSize==0 && valid) {
            ++reused; return cached.Get();
        }
        // 首次取得的资源即使只有鼠标事件也不能直接丢弃；缓存前验证实际纹理。
        if(!resource) return nullptr;
        ComPtr<ID3D11Texture2D> texture; check(resource.As(&texture),"capture texture");
        D3D11_TEXTURE2D_DESC d{}; texture->GetDesc(&d);
        if(!cached) {
            d.Usage=D3D11_USAGE_DEFAULT; d.BindFlags=0; d.CPUAccessFlags=0; d.MiscFlags=0;
            check(device->CreateTexture2D(&d,nullptr,&cached),"capture GPU cache");
        }
        context->CopyResource(cached.Get(),texture.Get());
        // CopyResource在ReleaseFrame之前入队，后续同一context的共享复制维持资源依赖。
        valid=true; ++fresh; return cached.Get();
    }
};
