#include <windows.h>
#include <d3d11.h>
#include <wrl/client.h>
#include <algorithm>
#include <iostream>
#include <string>
#include <vector>

template<class T> using Ptr = Microsoft::WRL::ComPtr<T>;
using Create = int (__cdecl*)(ID3D11Device*, ID3D11DeviceContext*, const wchar_t*, ID3D11Texture2D*, UINT, UINT, unsigned, int, void**);
using Process = int (__cdecl*)(void*, ID3D11Texture2D**);
using Destroy = void (__cdecl*)(void*);

int wmain(int argc, wchar_t** argv) {
    if (argc != 4) return 2;
    const bool performance = std::wstring(argv[2]) == L"performance";
    const bool bgra = std::wstring(argv[3]) == L"bgra";
    HMODULE library = LoadLibraryW(L"aasc-lsfg-native.dll");
    if (!library) return 1;
    const auto create = reinterpret_cast<Create>(GetProcAddress(library, "aasc_ls1_create"));
    const auto process = reinterpret_cast<Process>(GetProcAddress(library, "aasc_ls1_process"));
    const auto destroy = reinterpret_cast<Destroy>(GetProcAddress(library, "aasc_ls1_destroy"));
    if (!create || !process || !destroy) return 1;
    Ptr<ID3D11Device> device;
    Ptr<ID3D11DeviceContext> context;
    D3D_FEATURE_LEVEL level;
    if (FAILED(D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, 0, nullptr, 0,
                                 D3D11_SDK_VERSION, device.GetAddressOf(), &level, context.GetAddressOf()))) return 1;
    D3D11_TEXTURE2D_DESC desc{};
    desc.Width = 64; desc.Height = 64; desc.MipLevels = 1; desc.ArraySize = 1;
    desc.Format = bgra ? DXGI_FORMAT_B8G8R8A8_UNORM : DXGI_FORMAT_R8G8B8A8_UNORM;
    desc.SampleDesc.Count = 1; desc.Usage = D3D11_USAGE_DEFAULT; desc.BindFlags = D3D11_BIND_SHADER_RESOURCE;
    Ptr<ID3D11Texture2D> source;
    if (FAILED(device->CreateTexture2D(&desc, nullptr, source.GetAddressOf()))) return 1;
    void* scaler = nullptr;
    const int created = create(device.Get(), context.Get(), argv[1], source.Get(), 128, 128, 0, performance, &scaler);
    if (created != 0) { std::cerr << "create failed " << created << '\n'; return 1; }
    bool passed = true;
    for (int pattern = 0; pattern < 3; ++pattern) {
        std::vector<unsigned char> input(64 * 64 * 4);
        for (unsigned y = 0; y < 64; ++y) for (unsigned x = 0; x < 64; ++x) {
            const unsigned char value = pattern == 0 ? 0 : pattern == 1 ? 255 : ((x / 8 + y / 8) % 2 ? 255 : 0);
            const size_t i = (y * 64 + x) * 4;
            input[i] = input[i + 1] = input[i + 2] = value; input[i + 3] = 255;
        }
        context->UpdateSubresource(source.Get(), 0, nullptr, input.data(), 64 * 4, 0);
        ID3D11Texture2D* output = nullptr;
        if (process(scaler, &output) != 0 || !output) { passed = false; break; }
        D3D11_TEXTURE2D_DESC outDesc{}; output->GetDesc(&outDesc);
        if (outDesc.Width != 128 || outDesc.Height != 128 || outDesc.Format != desc.Format) { passed = false; break; }
        outDesc.Usage = D3D11_USAGE_STAGING; outDesc.BindFlags = 0;
        outDesc.CPUAccessFlags = D3D11_CPU_ACCESS_READ; outDesc.MiscFlags = 0;
        Ptr<ID3D11Texture2D> staging;
        if (FAILED(device->CreateTexture2D(&outDesc, nullptr, staging.GetAddressOf()))) { passed = false; break; }
        context->CopyResource(staging.Get(), output);
        D3D11_MAPPED_SUBRESOURCE mapped{};
        if (FAILED(context->Map(staging.Get(), 0, D3D11_MAP_READ, 0, &mapped))) { passed = false; break; }
        unsigned minimum = 255, maximum = 0, transitions = 0;
        for (unsigned y = 0; y < 128; ++y) for (unsigned x = 0; x < 128; ++x) {
            const auto value = static_cast<unsigned char*>(mapped.pData)[y * mapped.RowPitch + x * 4];
            minimum = std::min(minimum, unsigned(value)); maximum = std::max(maximum, unsigned(value));
            transitions += value > 10 && value < 245;
        }
        context->Unmap(staging.Get(), 0);
        std::cout << "pattern=" << pattern << " min=" << minimum << " max=" << maximum << " transition=" << transitions << '\n';
        passed &= pattern == 0 ? maximum <= 10 : pattern == 1 ? minimum >= 200 : minimum < 40 && maximum > 200 && transitions > 0;
    }
    destroy(scaler);
    FreeLibrary(library);
    return passed ? 0 : 1;
}
