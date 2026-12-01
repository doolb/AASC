#define NOMINMAX
#include <windows.h>
#include <d3d11.h>
#include <d3d12.h>
#include <initguid.h>
#include <d3d12video.h>
#include <dxgi1_4.h>
#include <wrl/client.h>
#include <iostream>
#include <iomanip>
#include <cstdint>
using Microsoft::WRL::ComPtr;

// 支持查询和实际创建分别记录；创建成功也不等于已完成一帧解码。
int main() {
    ComPtr<IDXGIFactory1> factory;
    HRESULT hr=CreateDXGIFactory1(IID_PPV_ARGS(&factory));
    if(FAILED(hr)) return 1;
    std::cout << "{\"schema\":1,\"adapters\":[";
    bool first=true;
    for(UINT index=0;;++index) {
        ComPtr<IDXGIAdapter1> adapter;
        if(factory->EnumAdapters1(index,&adapter)==DXGI_ERROR_NOT_FOUND) break;
        DXGI_ADAPTER_DESC1 desc{}; adapter->GetDesc1(&desc);
        if(desc.Flags&DXGI_ADAPTER_FLAG_SOFTWARE) continue;
        if(!first) std::cout << ',';
        first=false;
        std::cout << "{\"index\":" << index << ",\"luidLow\":" << desc.AdapterLuid.LowPart;
        ComPtr<ID3D12Device> device12; ComPtr<ID3D12VideoDevice> video12;
        HRESULT query12=D3D12CreateDevice(adapter.Get(),D3D_FEATURE_LEVEL_11_0,IID_PPV_ARGS(&device12));
        if(SUCCEEDED(query12)) query12=device12.As(&video12);
        D3D12_FEATURE_DATA_VIDEO_DECODE_SUPPORT support{};
        support.Configuration.DecodeProfile=D3D12_VIDEO_DECODE_PROFILE_H264;
        support.Width=1280; support.Height=720; support.DecodeFormat=DXGI_FORMAT_NV12; support.FrameRate={30,1};
        if(SUCCEEDED(query12)) query12=video12->CheckFeatureSupport(D3D12_FEATURE_VIDEO_DECODE_SUPPORT,&support,sizeof(support));
        ComPtr<ID3D12VideoDecoder> decoder12;
        HRESULT create12=E_NOINTERFACE;
        if(SUCCEEDED(query12) && (support.SupportFlags&D3D12_VIDEO_DECODE_SUPPORT_FLAG_SUPPORTED)) {
            D3D12_VIDEO_DECODER_DESC d{}; d.Configuration=support.Configuration;
            create12=video12->CreateVideoDecoder(&d,IID_PPV_ARGS(&decoder12));
        }
        std::cout << ",\"d3d12QueryHr\":" << uint32_t(query12) << ",\"d3d12Flags\":" << support.SupportFlags
                  << ",\"d3d12CreateHr\":" << uint32_t(create12);
        ComPtr<ID3D11Device> device11; ComPtr<ID3D11DeviceContext> context;
        ComPtr<ID3D11VideoDevice> video11; D3D_FEATURE_LEVEL level{};
        HRESULT query11=D3D11CreateDevice(adapter.Get(),D3D_DRIVER_TYPE_UNKNOWN,nullptr,D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
            nullptr,0,D3D11_SDK_VERSION,&device11,&level,&context);
        if(SUCCEEDED(query11)) query11=device11.As(&video11);
        std::cout << ",\"d3d11QueryHr\":" << uint32_t(query11) << ",\"d3d11Configs\":[";
        bool firstConfig=true;
        if(SUCCEEDED(query11)) {
          for(UINT profile=0;profile<video11->GetVideoDecoderProfileCount();++profile) {
            D3D11_VIDEO_DECODER_DESC d{}; d.Guid=D3D11_DECODER_PROFILE_H264_VLD_NOFGT;
            if(FAILED(video11->GetVideoDecoderProfile(profile,&d.Guid))) continue;
            d.SampleWidth=1280; d.SampleHeight=720; d.OutputFormat=DXGI_FORMAT_NV12;
            UINT count=0; video11->GetVideoDecoderConfigCount(&d,&count);
            for(UINT i=0;i<count;++i) {
                D3D11_VIDEO_DECODER_CONFIG config{};
                if(FAILED(video11->GetVideoDecoderConfig(&d,i,&config))) continue;
                ComPtr<ID3D11VideoDecoder> decoder;
                HRESULT created=video11->CreateVideoDecoder(&d,&config,&decoder);
                if(!firstConfig) std::cout << ',';
                firstConfig=false;
                std::cout << "{\"profileData1\":" << d.Guid.Data1 << ",\"h264Vld\":"
                    << (IsEqualGUID(d.Guid,D3D11_DECODER_PROFILE_H264_VLD_NOFGT) || IsEqualGUID(d.Guid,D3D11_DECODER_PROFILE_H264_VLD_WITHFMOASO_NOFGT)?"true":"false")
                    << ",\"raw\":" << config.ConfigBitstreamRaw << ",\"createHr\":" << uint32_t(created) << '}';
            }
          }
        }
        std::cout << "]}";
    }
    std::cout << "]}\n";
}
