#include <windows.h>
#include <d3d11.h>
#include <wrl/client.h>
#include <algorithm>
#include <iostream>
#include <string>
#include <vector>
template<class T> using Ptr = Microsoft::WRL::ComPtr<T>;
using Create = int (__cdecl*)(ID3D11Device*, ID3D11DeviceContext*, const wchar_t*, UINT, UINT, int, int, void**);
using Process = int (__cdecl*)(void*, ID3D11Texture2D*, ID3D11Texture2D**);
using Advance = int (__cdecl*)(void*, ID3D11Texture2D*);
using Interpolate = int (__cdecl*)(void*, float, ID3D11Texture2D**);
using Reset = void (__cdecl*)(void*);
using Destroy = void (__cdecl*)(void*);
int wmain(int argc, wchar_t** argv) {
    if (argc != 4 || (std::wstring(argv[3]) != L"rgba" && std::wstring(argv[3]) != L"bgra")) return 2;
    HMODULE library = LoadLibraryW(L"aasc-lsfg-native.dll");
    if (!library) { std::cerr << "native library not found\n"; return 1; }
    const auto create = reinterpret_cast<Create>(GetProcAddress(library, "aasc_fg_create"));
    const auto process = reinterpret_cast<Process>(GetProcAddress(library, "aasc_fg_process"));
    const auto advance = reinterpret_cast<Advance>(GetProcAddress(library, "aasc_fg_advance"));
    const auto interpolate = reinterpret_cast<Interpolate>(GetProcAddress(library, "aasc_fg_interpolate"));
    const auto reset = reinterpret_cast<Reset>(GetProcAddress(library, "aasc_fg_reset"));
    const auto destroy = reinterpret_cast<Destroy>(GetProcAddress(library, "aasc_fg_destroy"));
    if (!create || !process || !advance || !interpolate || !reset || !destroy) return 1;
    Ptr<ID3D11Device> device;
    Ptr<ID3D11DeviceContext> context;
    D3D_FEATURE_LEVEL level;
    HRESULT hr = D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, 0, nullptr, 0,
                                   D3D11_SDK_VERSION, device.GetAddressOf(), &level, context.GetAddressOf());
    if (FAILED(hr)) { std::cerr << "device failed " << std::hex << hr << '\n'; return 1; }
    constexpr UINT width = 256, height = 256;
    const bool perf = std::wstring(argv[2]) == L"performance";
    const DXGI_FORMAT format = std::wstring(argv[3]) == L"bgra" ? DXGI_FORMAT_B8G8R8A8_UNORM : DXGI_FORMAT_R8G8B8A8_UNORM;
    void* engine = nullptr;
    const int createResult = create(device.Get(), context.Get(), argv[1], width, height, format, perf, &engine);
    if (createResult != 0) { std::cerr << "init failed " << createResult << '\n'; return 1; }
    D3D11_TEXTURE2D_DESC desc{};
    desc.Width = width; desc.Height = height; desc.MipLevels = 1; desc.ArraySize = 1;
    desc.Format = format; desc.SampleDesc.Count = 1;
    desc.Usage = D3D11_USAGE_DEFAULT; desc.BindFlags = D3D11_BIND_SHADER_RESOURCE;
    Ptr<ID3D11Texture2D> input;
    if (FAILED(device->CreateTexture2D(&desc, nullptr, input.GetAddressOf()))) return 1;
    std::vector<unsigned char> data(width * height * 4), previous(width * height * 4);
    ID3D11Texture2D* generated = nullptr;
    for (int frame = 0; frame < 5; ++frame) {
        for (UINT y = 0; y < height; ++y) for (UINT x = 0; x < width; ++x) {
            const size_t i = (y * width + x) * 4;
            const bool box = x >= 40 + frame * 12 && x < 104 + frame * 12 && y >= 70 && y < 150;
            data[i] = data[i + 1] = data[i + 2] = box ? 255 : 0; data[i + 3] = 255;
        }
        context->UpdateSubresource(input.Get(), 0, nullptr, data.data(), width * 4, 0);
        const int count = process(engine, input.Get(), &generated);
        if (count < 0 || (frame < 2 && count != 0) || (frame >= 2 && count != 1)) return 1;
        std::cout << "frame=" << frame << " generated=" << count << '\n';
        if (count) {
            D3D11_TEXTURE2D_DESC stagingDesc{};
            generated->GetDesc(&stagingDesc);
            stagingDesc.Usage = D3D11_USAGE_STAGING; stagingDesc.BindFlags = 0;
            stagingDesc.CPUAccessFlags = D3D11_CPU_ACCESS_READ; stagingDesc.MiscFlags = 0;
            Ptr<ID3D11Texture2D> staging;
            if (FAILED(device->CreateTexture2D(&stagingDesc, nullptr, staging.GetAddressOf()))) return 1;
            context->CopyResource(staging.Get(), generated);
            D3D11_MAPPED_SUBRESOURCE mapped{};
            if (FAILED(context->Map(staging.Get(), 0, D3D11_MAP_READ, 0, &mapped))) return 1;
            unsigned active = 0, minX = width, maxX = 0, diffPrevious = 0, diffCurrent = 0;
            unsigned long long sum = 0;
            for (UINT y = 0; y < height; ++y) for (UINT x = 0; x < width; ++x) {
                const auto* pixel = static_cast<unsigned char*>(mapped.pData) + y * mapped.RowPitch + x * 4;
                const size_t i = (y * width + x) * 4;
                sum += pixel[0]; diffPrevious += pixel[0] != previous[i]; diffCurrent += pixel[0] != data[i];
                if (pixel[0] > 127) { ++active; minX = std::min(minX, x); maxX = std::max(maxX, x); }
            }
            context->Unmap(staging.Get(), 0);
            std::cout << "fg sum=" << sum << " pixels=" << active << " x=" << minX << ".." << maxX
                      << " diffPrev=" << diffPrevious << " diffCurrent=" << diffCurrent << '\n';
            const unsigned expectedLeft = 40 + (frame - 1) * 12 + 6;
            if (!diffPrevious || !diffCurrent || !active || minX + 4 < expectedLeft || minX > expectedLeft + 4) return 1;
        }
        previous = data;
    }
    // 在同一对源帧上回读多个时刻，验证位置确实按时间前进。
    unsigned bounds[3]{};
    const float moments[3]={0.25f,0.5f,0.75f};
    for(unsigned index=0;index<3;++index) {
        ID3D11Texture2D* result=nullptr;
        if(interpolate(engine,moments[index],&result)!=1||!result)return 1;
        D3D11_TEXTURE2D_DESC stagingDesc{};result->GetDesc(&stagingDesc);
        stagingDesc.Usage=D3D11_USAGE_STAGING;stagingDesc.BindFlags=0;stagingDesc.CPUAccessFlags=D3D11_CPU_ACCESS_READ;stagingDesc.MiscFlags=0;
        Ptr<ID3D11Texture2D> staging;
        if(FAILED(device->CreateTexture2D(&stagingDesc,nullptr,staging.GetAddressOf())))return 1;
        context->CopyResource(staging.Get(),result);D3D11_MAPPED_SUBRESOURCE mapped{};
        if(FAILED(context->Map(staging.Get(),0,D3D11_MAP_READ,0,&mapped)))return 1;
        unsigned minX=width;
        for(UINT y=0;y<height;++y)for(UINT x=0;x<width;++x)
            if((static_cast<unsigned char*>(mapped.pData)+y*mapped.RowPitch+x*4)[0]>127)minX=std::min(minX,x);
        context->Unmap(staging.Get(),0);bounds[index]=minX;
        std::cout<<"fraction="<<moments[index]<<" x="<<minX<<'\n';
    }
    if(!(bounds[0]<bounds[1]&&bounds[1]<bounds[2]) || bounds[0]<76 || bounds[2]>88)return 1;
    ID3D11Texture2D* invalid=nullptr;
    if(interpolate(engine,0.0f,&invalid)!=-1 || interpolate(engine,1.0f,&invalid)!=-1)return 1;
    reset(engine);
    generated = nullptr;
    const int afterReset = process(engine, input.Get(), &generated);
    std::cout << "after-reset=" << afterReset << '\n';
    if(afterReset!=0||generated!=nullptr)return 1;
    reset(engine);
    if(advance(engine,input.Get())!=0||advance(engine,input.Get())!=0||advance(engine,input.Get())!=1)return 1;
    if(interpolate(engine,0.5f,&generated)!=1||!generated)return 1;
    destroy(engine);
    FreeLibrary(library);
    return 0;
}
