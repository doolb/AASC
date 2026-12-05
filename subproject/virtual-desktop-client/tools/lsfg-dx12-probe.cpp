#include <windows.h>
#include <d3d12.h>
#include <d3d11shader.h>
#include <d3dcompiler.h>
#include <wrl/client.h>
#include <fstream>
#include <iostream>
#include <iterator>
#include <string>
#include <vector>

using Microsoft::WRL::ComPtr;

// 检查用户本机着色器能否创建 DX12 管线。该探针不会执行着色器。
int wmain(int argc, wchar_t** argv) {
    if (argc != 2 && !(argc == 3 && std::wstring(argv[2]) == L"--include-ls1")) {
        std::wcerr << L"用法: lsfg-dx12-probe.exe <着色器目录> [--include-ls1]\n";
        return 2;
    }
    ComPtr<ID3D12Device> device;
    HRESULT hr = D3D12CreateDevice(nullptr, D3D_FEATURE_LEVEL_11_0, IID_PPV_ARGS(&device));
    if (FAILED(hr)) {
        std::cerr << "D3D12CreateDevice failed: " << std::hex << hr << '\n';
        return 1;
    }
    D3D12_DESCRIPTOR_RANGE ranges[4] = {};
    const D3D12_DESCRIPTOR_RANGE_TYPE types[] = {D3D12_DESCRIPTOR_RANGE_TYPE_CBV,
        D3D12_DESCRIPTOR_RANGE_TYPE_SRV, D3D12_DESCRIPTOR_RANGE_TYPE_UAV, D3D12_DESCRIPTOR_RANGE_TYPE_SAMPLER};
    D3D12_ROOT_PARAMETER parameters[4] = {};
    for (unsigned i = 0; i < 4; ++i) {
        ranges[i].RangeType = types[i];
        ranges[i].NumDescriptors = 16;
        parameters[i].ParameterType = D3D12_ROOT_PARAMETER_TYPE_DESCRIPTOR_TABLE;
        parameters[i].DescriptorTable.NumDescriptorRanges = 1;
        parameters[i].DescriptorTable.pDescriptorRanges = &ranges[i];
        parameters[i].ShaderVisibility = D3D12_SHADER_VISIBILITY_ALL;
    }
    D3D12_ROOT_SIGNATURE_DESC signature = {};
    signature.NumParameters = 4;
    signature.pParameters = parameters;
    ComPtr<ID3DBlob> serialized, errors;
    hr = D3D12SerializeRootSignature(&signature, D3D_ROOT_SIGNATURE_VERSION_1, &serialized, &errors);
    if (FAILED(hr)) {
        std::cerr << "D3D12SerializeRootSignature failed: " << std::hex << hr << '\n';
        return 1;
    }
    ComPtr<ID3D12RootSignature> root;
    hr = device->CreateRootSignature(0, serialized->GetBufferPointer(), serialized->GetBufferSize(), IID_PPV_ARGS(&root));
    if (FAILED(hr)) {
        std::cerr << "CreateRootSignature failed: " << std::hex << hr << '\n';
        return 1;
    }
    std::vector<int> ids;
    if (argc == 3) for (int i = 141; i <= 161; ++i) ids.push_back(i);
    for (int i = 255; i <= 302; ++i) ids.push_back(i);
    bool failed = false;
    for (int id : ids) {
        const std::wstring file = std::wstring(argv[1]) + L"\\" + std::to_wstring(id) + L".dxbc";
        std::ifstream input(file.c_str(), std::ios::binary);
        std::vector<char> bytes((std::istreambuf_iterator<char>(input)), std::istreambuf_iterator<char>());
        if (!input.is_open() || bytes.empty()) {
            std::cerr << id << " missing\n";
            failed = true;
            continue;
        }
        D3D12_COMPUTE_PIPELINE_STATE_DESC desc = {};
        desc.pRootSignature = root.Get();
        desc.CS = {bytes.data(), bytes.size()};
        ComPtr<ID3D12PipelineState> pipeline;
        hr = device->CreateComputePipelineState(&desc, IID_PPV_ARGS(&pipeline));
        std::cout << std::dec << id << (SUCCEEDED(hr) ? " ok" : " failed ") << std::hex << (SUCCEEDED(hr) ? 0 : hr) << '\n';
        failed |= FAILED(hr);
        // 使用 DXBC 反射确定真实寄存器，不能假设 Vulkan 描述符编号等同于 DX12 寄存器。
        ComPtr<ID3D11ShaderReflection> reflection;
        hr = D3DReflect(bytes.data(), bytes.size(), IID_ID3D11ShaderReflection,
                        reinterpret_cast<void**>(reflection.GetAddressOf()));
        if (FAILED(hr)) {
            std::cerr << std::dec << id << " reflection failed " << std::hex << hr << '\n';
            failed = true;
            continue;
        }
        D3D11_SHADER_DESC shader = {};
        hr = reflection->GetDesc(&shader);
        if (FAILED(hr)) {
            std::cerr << std::dec << id << " shader description failed " << std::hex << hr << '\n';
            failed = true;
            continue;
        }
        UINT x = 0, y = 0, z = 0;
        reflection->GetThreadGroupSize(&x, &y, &z);
        std::cout << std::dec << "  threads " << x << ' ' << y << ' ' << z << '\n';
        for (UINT index = 0; index < shader.BoundResources; ++index) {
            D3D11_SHADER_INPUT_BIND_DESC binding = {};
            hr = reflection->GetResourceBindingDesc(index, &binding);
            if (FAILED(hr)) {
                std::cerr << id << " resource reflection failed " << std::hex << hr << '\n';
                failed = true;
                break;
            }
            std::cout << std::dec << "  binding " << binding.Name << " type=" << binding.Type
                      << " slot=" << binding.BindPoint << " count=" << binding.BindCount << '\n';
        }
    }
    return failed ? 1 : 0;
}
