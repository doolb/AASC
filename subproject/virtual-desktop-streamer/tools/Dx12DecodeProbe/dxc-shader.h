// DXC 通过官方COM接口在内存编译；头文件与DLL由固定版本构建步骤准备。
#define CROSS_PLATFORM_UUIDOF(interface, spec) struct interface;
#include <dxcapi.h>
#undef CROSS_PLATFORM_UUIDOF
ComPtr<ID3DBlob> compileDxil(const fs::path& path,const char* entry) {
    const auto modulePath=fs::absolute(path.parent_path().parent_path()/"dxc"/"dxcompiler.dll");
    struct Library {
        HMODULE handle;
        ~Library() { if(handle) FreeLibrary(handle); }
    } library{LoadLibraryExW(modulePath.c_str(),nullptr,LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR|LOAD_LIBRARY_SEARCH_DEFAULT_DIRS)};
    if(!library.handle) throw Failure("load DXC",HRESULT_FROM_WIN32(GetLastError()),modulePath.u8string());
    DxcCreateInstanceProc create=nullptr;
    const auto address=GetProcAddress(library.handle,"DxcCreateInstance");
    static_assert(sizeof(create)==sizeof(address));std::memcpy(&create,&address,sizeof(create));
    if(!create) throw Failure("DXC entry",E_FAIL);
    static const GUID libraryId={0xe5204dc7,0xd18c,0x4c3c,{0xbd,0xfb,0x85,0x16,0x73,0x98,0x0f,0xe7}};
    static const GUID compilerId={0x8c210bf3,0x011f,0x4422,{0x8d,0x70,0x6f,0x9a,0xcb,0x8d,0xb6,0x17}};
    ComPtr<IDxcLibrary> utils;ComPtr<IDxcCompiler> compiler;
    check(create(CLSID_DxcLibrary,libraryId,reinterpret_cast<void**>(utils.GetAddressOf())),"create DXC library");
    check(create(CLSID_DxcCompiler,compilerId,reinterpret_cast<void**>(compiler.GetAddressOf())),"create DXC compiler");
    ComPtr<IDxcBlobEncoding> source,errors;ComPtr<IDxcIncludeHandler> includes;ComPtr<IDxcOperationResult> result;
    UINT32 encoding=CP_UTF8;
    check(utils->CreateBlobFromFile(path.c_str(),&encoding,&source),"read DXC source");
    check(utils->CreateIncludeHandler(&includes),"DXC include handler");
    const wchar_t* args[]={L"-HV",L"2018",L"-O3"};
    const std::string entryName(entry);const std::wstring wideEntry(entryName.begin(),entryName.end());
    check(compiler->Compile(source.Get(),path.c_str(),wideEntry.c_str(),L"cs_6_0",args,3,nullptr,0,includes.Get(),&result),"DXC compile call");
    HRESULT status=E_FAIL;check(result->GetStatus(&status),"DXC status");
    if(FAILED(status)) {
        result->GetErrorBuffer(&errors);
        throw Failure("DXC compile",status,errors?std::string(static_cast<const char*>(errors->GetBufferPointer()),errors->GetBufferSize()):"");
    }
    ComPtr<IDxcBlob> dxil;check(result->GetResult(&dxil),"DXC bytecode");
    ComPtr<ID3DBlob> output;check(D3DCreateBlob(dxil->GetBufferSize(),&output),"DXIL output buffer");
    std::memcpy(output->GetBufferPointer(),dxil->GetBufferPointer(),dxil->GetBufferSize());return output;
}
