// 显式构建缓存；普通编码仅读取缓存或在内存编译，绝不隐式写盘。
ComPtr<ID3DBlob> shaderCode(const fs::path& path,const char* entry,bool textureInput,bool writeCache) {
    const UINT flags=D3DCOMPILE_ENABLE_STRICTNESS|D3DCOMPILE_OPTIMIZATION_LEVEL3;
    uint64_t hash=14695981039346656037ull;
    const auto append=[&](const std::string& text) { for(unsigned char b:text) { hash^=b;hash*=1099511628211ull; } hash^=255;hash*=1099511628211ull; };
    append(path.filename().u8string());append(entry);append(textureInput ? "texture" : "buffer");append(std::to_string(flags));
    // 所有依赖纳入指纹，修改共享算术或码表后不会误加载旧字节码；不是安全认证散列。
    for(const auto* name:{"color-convert.hlsl","transform.hlsl","intra.hlsl","intra-core.h","intra-parallel.h","packet.hlsl","cavlc-tables.hlsl"}) {
        const auto source=path.parent_path()/name;
        if(!fs::exists(source)) { append("missing:"+std::string(name));continue; }
        std::ifstream input(source,std::ios::binary);
        if(!input) throw Failure("read shader source",E_FAIL,source.u8string());
        append(std::string(std::istreambuf_iterator<char>(input),{}));
    }
    const auto cache=path.parent_path()/(path.filename().u8string()+"."+entry+"."+hexValue(hash)+".cso");
    ComPtr<ID3DBlob> shader,errors;
    if(!writeCache && fs::exists(cache)) {
        check(D3DReadFileToBlob(cache.c_str(),&shader),"read shader bytecode");return shader;
    }
    const D3D_SHADER_MACRO macros[]={{"SHARED_TEXTURE","1"},{nullptr,nullptr}};
    const HRESULT hr=D3DCompileFromFile(path.c_str(),textureInput ? macros : nullptr,D3D_COMPILE_STANDARD_FILE_INCLUDE,entry,"cs_5_0",flags,0,&shader,&errors);
    if(FAILED(hr)) throw Failure("D3DCompileFromFile",hr,errors ? std::string(static_cast<const char*>(errors->GetBufferPointer()),errors->GetBufferSize()) : path.u8string());
    if(writeCache) check(D3DWriteBlobToFile(shader.Get(),cache.c_str(),TRUE),"write explicit shader bytecode");
    return shader;
}
