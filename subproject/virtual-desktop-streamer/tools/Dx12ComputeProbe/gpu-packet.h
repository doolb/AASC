// 嵌入GpuProbe：复用同一设备/队列，独立根签名只绑定GPU地址，不经CPU中转系数。
ComPtr<ID3D12RootSignature> packetSignature;
ComPtr<ID3D12PipelineState> encodePipeline,assemblePipeline,offsetPipeline,groupOffsetPipeline,compactPipeline;
ComPtr<ID3D12Resource> packetScratch,packetMeta,packetOutput,packetMetaReadback,packetReadback,packetFragments,packetFragmentBits;
UINT packetBlocks=0,packetSliceCapacity=0;
size_t packetCapacity=0;
size_t packetPrefetch=0,packetPrefetched=0;
void packetInit(const fs::path& directory) {
    if(options.entropy!="gpu") return;
    const UINT mw=(options.width+15)/16,mh=(options.height+15)/16,rows=(mh+15)/16;
    packetBlocks=(mh+rows-1)/rows;
    packetSliceCapacity=mw*rows*4096;
    packetCapacity=size_t(packetBlocks)*packetSliceCapacity;
    packetPrefetch=probe::packetBudget(packetCapacity,0,size_t(options.width)*options.height/4);
    packetScratch=buffer(packetCapacity,D3D12_HEAP_TYPE_DEFAULT,D3D12_RESOURCE_STATE_UNORDERED_ACCESS,D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS);
    packetOutput=buffer(packetCapacity,D3D12_HEAP_TYPE_DEFAULT,D3D12_RESOURCE_STATE_UNORDERED_ACCESS,D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS);
    packetMeta=buffer(size_t(2+2*packetBlocks+3*((packetBlocks+255)/256))*4,D3D12_HEAP_TYPE_DEFAULT,D3D12_RESOURCE_STATE_UNORDERED_ACCESS,D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS);
    packetMetaReadback=buffer(8,D3D12_HEAP_TYPE_READBACK,D3D12_RESOURCE_STATE_COPY_DEST);
    packetReadback=buffer(packetCapacity,D3D12_HEAP_TYPE_READBACK,D3D12_RESOURCE_STATE_COPY_DEST);
    packetFragments=buffer(size_t(mw)*mh*4096,D3D12_HEAP_TYPE_DEFAULT,D3D12_RESOURCE_STATE_UNORDERED_ACCESS,D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS);
    packetFragmentBits=buffer(size_t(mw)*mh*4,D3D12_HEAP_TYPE_DEFAULT,D3D12_RESOURCE_STATE_UNORDERED_ACCESS,D3D12_RESOURCE_FLAG_ALLOW_UNORDERED_ACCESS);
    D3D12_ROOT_PARAMETER p[7]{};
    p[0].ParameterType=D3D12_ROOT_PARAMETER_TYPE_32BIT_CONSTANTS;p[0].Constants={0,0,6};
    p[1].ParameterType=D3D12_ROOT_PARAMETER_TYPE_SRV;p[1].Descriptor={0,0};
    for(UINT i=2;i<7;++i) { p[i].ParameterType=D3D12_ROOT_PARAMETER_TYPE_UAV;p[i].Descriptor={i-2,0}; }
    D3D12_ROOT_SIGNATURE_DESC desc{};desc.NumParameters=7;desc.pParameters=p;
    ComPtr<ID3DBlob> serialized,errors;
    check(D3D12SerializeRootSignature(&desc,D3D_ROOT_SIGNATURE_VERSION_1,&serialized,&errors),"serialize packet signature");
    check(device->CreateRootSignature(0,serialized->GetBufferPointer(),serialized->GetBufferSize(),IID_PPV_ARGS(&packetSignature)),"packet signature");
    encodePipeline=pipeline(directory/"packet.hlsl",false,"encode",packetSignature.Get());
    assemblePipeline=pipeline(directory/"packet.hlsl",false,"assemble",packetSignature.Get());
    offsetPipeline=pipeline(directory/"packet.hlsl",false,"offsets",packetSignature.Get());
    groupOffsetPipeline=pipeline(directory/"packet.hlsl",false,"groupOffsets",packetSignature.Get());
    compactPipeline=pipeline(directory/"packet.hlsl",false,"compact",packetSignature.Get());
}
void packetBarrier() {
    D3D12_RESOURCE_BARRIER b{};b.Type=D3D12_RESOURCE_BARRIER_TYPE_UAV;
    commands->ResourceBarrier(1,&b);
}
void packetRecord(unsigned frameIndex) {
    if(!encodePipeline) return;
    transition(intra.output.Get(),D3D12_RESOURCE_STATE_UNORDERED_ACCESS,D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE);
    commands->SetComputeRootSignature(packetSignature.Get());
    const UINT args[]={packetBlocks,options.qp,frameIndex,packetSliceCapacity,(options.width+15)/16,(options.height+15)/16};
    commands->SetComputeRoot32BitConstants(0,6,args,0);
    commands->SetComputeRootShaderResourceView(1,intra.output->GetGPUVirtualAddress());
    commands->SetComputeRootUnorderedAccessView(2,packetScratch->GetGPUVirtualAddress());
    commands->SetComputeRootUnorderedAccessView(3,packetMeta->GetGPUVirtualAddress());
    commands->SetComputeRootUnorderedAccessView(4,packetOutput->GetGPUVirtualAddress());
    commands->SetComputeRootUnorderedAccessView(5,packetFragments->GetGPUVirtualAddress());
    commands->SetComputeRootUnorderedAccessView(6,packetFragmentBits->GetGPUVirtualAddress());
    if(frequency) commands->EndQuery(queries.Get(),D3D12_QUERY_TYPE_TIMESTAMP,6);
    commands->SetPipelineState(encodePipeline.Get());commands->Dispatch((args[4]*args[5]+31)/32,1,1);
    packetBarrier();
    commands->SetPipelineState(assemblePipeline.Get());commands->Dispatch(packetBlocks,1,1);
    packetBarrier();
    if(frequency) commands->EndQuery(queries.Get(),D3D12_QUERY_TYPE_TIMESTAMP,7);
    commands->SetPipelineState(offsetPipeline.Get());commands->Dispatch((packetBlocks+255)/256,1,1);
    packetBarrier();
    commands->SetPipelineState(groupOffsetPipeline.Get());commands->Dispatch(1,1,1);
    packetBarrier();
    commands->SetPipelineState(compactPipeline.Get());commands->Dispatch(packetBlocks,1,1);
    packetBarrier();
    if(frequency) commands->EndQuery(queries.Get(),D3D12_QUERY_TYPE_TIMESTAMP,8);
    transition(intra.output.Get(),D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE,D3D12_RESOURCE_STATE_UNORDERED_ACCESS);
    transition(packetMeta.Get(),D3D12_RESOURCE_STATE_UNORDERED_ACCESS,D3D12_RESOURCE_STATE_COPY_SOURCE);
    commands->CopyBufferRegion(packetMetaReadback.Get(),0,packetMeta.Get(),0,8);
    transition(packetMeta.Get(),D3D12_RESOURCE_STATE_COPY_SOURCE,D3D12_RESOURCE_STATE_UNORDERED_ACCESS);
    // 元数据和有界码流预读在同一次提交完成，CPU不必先取长度再提交常规复制。
    // 预读可能含无效尾部，但只有校验后的有效长度可以进入CPU输出包。
    packetPrefetched=options.packetReadback=="combined" ?
        std::min(packetPrefetch,options.packetPrefetchBytes ? size_t(options.packetPrefetchBytes) : packetCapacity) : 0;
    if(frequency) commands->EndQuery(queries.Get(),D3D12_QUERY_TYPE_TIMESTAMP,11);
    if(packetPrefetched) {
        transition(packetOutput.Get(),D3D12_RESOURCE_STATE_UNORDERED_ACCESS,D3D12_RESOURCE_STATE_COPY_SOURCE);
        commands->CopyBufferRegion(packetReadback.Get(),0,packetOutput.Get(),0,packetPrefetched);
        transition(packetOutput.Get(),D3D12_RESOURCE_STATE_COPY_SOURCE,D3D12_RESOURCE_STATE_UNORDERED_ACCESS);
    }
    if(frequency) {
        commands->EndQuery(queries.Get(),D3D12_QUERY_TYPE_TIMESTAMP,12);
        // 没有补拷贝时不读取未写入的查询槽；差值明确为零。
        commands->EndQuery(queries.Get(),D3D12_QUERY_TYPE_TIMESTAMP,13);
        commands->EndQuery(queries.Get(),D3D12_QUERY_TYPE_TIMESTAMP,14);
    }
}
void submitAndWait(Sample& sample) {
    check(commands->Close(),"Close command list");
    ID3D12CommandList* lists[]={commands.Get()};queue->ExecuteCommandLists(1,lists);
    ++sample.submissions;
    check(queue->Signal(fence.Get(),++fenceValue),"Signal fence");
    if(fence->GetCompletedValue()<fenceValue) {
        ++sample.cpuWaits;
        check(fence->SetEventOnCompletion(fenceValue,completed.handle),"SetEventOnCompletion");
        const DWORD result=WaitForSingleObject(completed.handle,5000);
        if(result!=WAIT_OBJECT_0) throw Failure("packet fence wait",HRESULT_FROM_WIN32(result==WAIT_TIMEOUT ? WAIT_TIMEOUT : GetLastError()));
    }
    check(device->GetDeviceRemovedReason(),"packet device status");
}
void packetRead(std::vector<uint8_t>& packet,Sample& sample) {
    if(!encodePipeline) return;
    UINT size=0,status=0;
    { Mapping m(packetMetaReadback.Get(),8,false);const auto* v=static_cast<const UINT*>(m.data);size=v[0];status=v[1]; }
    if(status || !size || size>packetCapacity) throw Failure("GPU packet bounds",E_FAIL,"invalid slice length or coefficient overflow");
    sample.prefetchedBytes=packetPrefetched;
    sample.copiedBytes=packetPrefetched;
    // 码流突增时只补齐未读部分；GPU输出和allocator在第二次完成前都不能复用。
    if(size>packetPrefetched) {
        const auto start=Clock::now();
        check(allocator->Reset(),"packet allocator reset");check(commands->Reset(allocator.Get(),nullptr),"packet command reset");
        transition(packetOutput.Get(),D3D12_RESOURCE_STATE_UNORDERED_ACCESS,D3D12_RESOURCE_STATE_COPY_SOURCE);
        if(frequency) commands->EndQuery(queries.Get(),D3D12_QUERY_TYPE_TIMESTAMP,13);
        commands->CopyBufferRegion(packetReadback.Get(),packetPrefetched,packetOutput.Get(),packetPrefetched,size-packetPrefetched);
        if(frequency) commands->EndQuery(queries.Get(),D3D12_QUERY_TYPE_TIMESTAMP,14);
        transition(packetOutput.Get(),D3D12_RESOURCE_STATE_COPY_SOURCE,D3D12_RESOURCE_STATE_UNORDERED_ACCESS);
        if(frequency) commands->ResolveQueryData(queries.Get(),D3D12_QUERY_TYPE_TIMESTAMP,13,2,queryReadback.Get(),104);
        submitAndWait(sample);sample.packetWait=elapsed(start);
        sample.copiedBytes=size;
        sample.supplementalCopies=options.packetReadback=="combined" ? 1 : 0;
    }
    packetPrefetch=probe::packetBudget(packetCapacity,packetPrefetch,size);
    const auto copyStart=Clock::now();
    packet.resize(size);
    { Mapping m(packetReadback.Get(),size,false);std::memcpy(packet.data(),m.data,size); }
    sample.mapCopy+=elapsed(copyStart);
    sample.packetBytes=size;
}
