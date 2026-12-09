#pragma once
#include "language_resources.hpp"

namespace cpp_frontend {
struct FstInteger {int32_t value;size_t next;};
inline int32_t fstSigned(uint32_t value) {int32_t out;std::memcpy(&out,&value,4);return out;}
inline FstInteger readNativeFstInteger(ResourceSlice bytes,size_t offset=0) {
    require(offset<bytes.size,"FST 整数偏移无效");
    uint8_t first=bytes.u8(offset),current=first;uint32_t value=first&0x3f;size_t next=offset+1,count=1;
    while(current&0x80) {
        require(count<5 && next<bytes.size,"FST 整数截断或过长");
        current=bytes.u8(next++);++count;value=(value<<7)|(current&0x7f);
    }
    return {fstSigned(first&0x40?uint32_t(0)-value:value),next};
}
struct FstHeader {
    uint32_t signature,compression,version,extensionEnd,metadata,headerEnd,networkCount,flag,mode,reserved,resourceType;
    std::vector<uint32_t> offsets;
};
inline FstHeader parseNativeFstHeader(ResourceSlice bytes) {
    require(bytes.size>=20 && bytes.size<=32*1024*1024,"FST 头大小无效");
    FstHeader out{};out.signature=bytes.be32(0);out.compression=bytes.u8(4);out.version=bytes.u8(5);
    out.extensionEnd=bytes.u8(6);out.metadata=bytes.be32(7);out.headerEnd=bytes.be16(11);
    out.networkCount=(uint32_t(bytes.u8(13))<<16)|bytes.be16(14);out.flag=bytes.u8(16);out.mode=bytes.u8(17);out.reserved=bytes.be16(18);
    int marker=out.metadata&0xff,type=out.flag==0?0:marker<0x81?int(out.flag)-marker:marker-int(out.flag);
    require(out.signature==0x00118788 && (out.compression==0x13||out.compression==0x15) && out.extensionEnd>=20 &&
        out.headerEnd>=out.extensionEnd && out.headerEnd<=bytes.size && type>=0 && type<=1 &&
        out.networkCount>=1 && out.networkCount<=65535 && out.headerEnd+out.networkCount*4<=bytes.size,"FST 头布局无效");
    out.resourceType=type;
    for(size_t i=0;i<out.networkCount;++i) {
        uint32_t at=bytes.be32(out.headerEnd+i*4);
        require(at>=out.headerEnd+out.networkCount*4 && at<bytes.size && (!i||at>out.offsets.back()),"FST 网络索引无效");
        out.offsets.push_back(at);
    }
    return out;
}
struct FstObject {
    uint32_t type=0,value=0;
    std::vector<uint32_t> codes;
    std::vector<FstObject> items;
    ResourceSlice bytes;
};
struct FstReadOptions {
    uint32_t position=0,compression=0x15;
    bool positionDependent=true;
    size_t maximumDepth=16,maximumNodes=65536,maximumLength=8192;
};
struct FstSymbols {std::vector<uint32_t> codes;size_t next;uint32_t position;};
struct FstObjectResult {FstObject value;size_t next;uint32_t position;};
namespace fst_detail {
struct Reader {
    ResourceSlice bytes;size_t next;uint32_t logical,compression;bool positionDependent;
    int32_t integer() {
        auto result=readNativeFstInteger(bytes,next);logical+=uint32_t(result.next-next);next=result.next;return result.value;
    }
    uint8_t byte() {uint8_t out=bytes.u8(next++);++logical;return out;}
    uint32_t adjusted() {
        uint32_t previous=logical;int32_t value=integer();uint32_t delta=previous&0x7f;
        if(!positionDependent)return uint32_t(value);
        return delta<64?uint32_t(value)-delta:uint32_t(value)+delta;
    }
    std::vector<uint32_t> symbols(size_t maximumLength) {
        uint32_t length=adjusted();require(length<=maximumLength,"FST 符号串过长");
        std::vector<uint32_t> out;out.reserve(length);
        for(size_t i=0;i<length;++i) {
            if(compression==0x15)out.push_back(adjusted());
            else {out.push_back(bytes.be16(next));next+=2;logical+=2;}
        }
        return out;
    }
    FstObject object(const FstReadOptions& options,size_t& nodes,size_t depth=0,int forcedType=-1) {
        require(depth<=options.maximumDepth && ++nodes<=options.maximumNodes,"FST 属性树过深或过大");
        int32_t type=forcedType==-1?integer():forcedType;FstObject out;
        switch(type) {
        case 0: out.type=0;out.value=uint32_t(integer());return out;
        case 1: out.type=1;out.value=bytes.be16(next);next+=2;logical+=2;return out;
        case 2: case 3: out.type=2;out.codes=symbols(options.maximumLength);return out;
        case 4: case 5: {
            out.type=3;uint32_t length=uint32_t(integer());int32_t childType=integer();
            require(length<=options.maximumLength && childType>=-1 && childType<=6,"FST 列表格式无效");
            // 先限制总节点再保留空间，避免损坏的嵌套列表分配巨大内存。
            require(length<=options.maximumNodes-nodes,"FST 列表节点过多");out.items.reserve(length);
            for(size_t i=0;i<length;++i)out.items.push_back(object(options,nodes,depth+1,childType));
            return out;
        }
        case 6: {
            out.type=5;uint32_t length=uint32_t(integer());require(length<=options.maximumLength,"FST 字节串过长");
            out.bytes=bytes.sub(next,length);next+=length;return out; // 原字节串正文不推进逻辑位置。
        }
        default: throw std::runtime_error("FST 属性类型无效");
        }
    }
};
inline void checkOptions(const FstReadOptions& options) {
    require((options.compression==0x13||options.compression==0x15) && options.maximumDepth<=32 &&
        options.maximumNodes>=1 && options.maximumNodes<=65536 && options.maximumLength<=65536,"FST 解析选项无效");
}
} // namespace fst_detail
inline FstSymbols readNativeFstSymbols(ResourceSlice bytes,size_t offset,const FstReadOptions& options) {
    fst_detail::checkOptions(options);require(offset<bytes.size,"FST 符号偏移无效");
    fst_detail::Reader reader{bytes,offset,options.position,options.compression,options.positionDependent};
    auto codes=reader.symbols(options.maximumLength);return {std::move(codes),reader.next,reader.logical};
}
inline FstSymbols readNativeFstSymbols(ResourceSlice bytes,size_t offset=0) {
    FstReadOptions options;require(offset<=0xffffffff,"FST 逻辑位置无效");options.position=uint32_t(offset);
    return readNativeFstSymbols(bytes,offset,options);
}
inline FstObjectResult readNativeFstObject(ResourceSlice bytes,size_t offset,const FstReadOptions& options,int initialType=-1) {
    fst_detail::checkOptions(options);require(offset<bytes.size && initialType>=-1 && initialType<=6,"FST 属性偏移或类型无效");
    fst_detail::Reader reader{bytes,offset,options.position,options.compression,options.positionDependent};size_t nodes=0;
    auto value=reader.object(options,nodes,0,initialType);return {std::move(value),reader.next,reader.logical};
}
inline FstObjectResult readNativeFstObject(ResourceSlice bytes,size_t offset=0) {
    FstReadOptions options;require(offset<=0xffffffff,"FST 逻辑位置无效");options.position=uint32_t(offset);
    return readNativeFstObject(bytes,offset,options);
}
struct FstProperty {FstObject key,value;size_t consumed;uint32_t position;};
struct FstProperties {
    std::array<int32_t,3> prefix{};std::vector<FstProperty> properties;size_t next=0;uint32_t position=0;
};
struct FstAlphabet {
    FstObject node;uint32_t arity=0;std::vector<uint32_t> pairs;size_t consumed=0,next=0;uint32_t position=0;
    size_t pairCount() const {return arity?pairs.size()/arity:0;}
};
struct FstGraph {
    // 每个状态、每条边均为紧凑数值；没有状态对象、边对象或单节点堆分配。
    std::vector<uint32_t> labels,targets,flags,firstArc,degrees;
    size_t next=0;uint32_t position=0;
};
namespace fst_detail {
inline FstReadOptions networkOptions(const Reader& reader) {
    FstReadOptions out;out.position=reader.logical;out.compression=reader.compression;
    out.positionDependent=reader.positionDependent;out.maximumLength=65536;return out;
}
inline FstProperties properties(Reader& reader,size_t start) {
    FstProperties out;for(auto& value:out.prefix)value=reader.integer();
    int32_t count=reader.integer();require(count>=0 && count<=64,"FST 属性计数无效");size_t totalNodes=0;
    for(int32_t i=0;i<count;++i) {
        FstProperty property;property.key.type=2;property.key.codes=reader.symbols(65536);
        size_t nodes=0;property.value=reader.object(networkOptions(reader),nodes);totalNodes+=nodes;
        require(totalNodes<=100000,"FST 属性总节点过多");
        property.consumed=reader.next-start;property.position=reader.logical;out.properties.push_back(std::move(property));
    }
    out.next=reader.next;out.position=reader.logical;return out;
}
inline FstAlphabet alphabet(Reader& reader,size_t start) {
    FstAlphabet out;size_t nodes=0;out.node=reader.object(networkOptions(reader),nodes,0,4);
    int32_t count=reader.integer(),arity=reader.integer();
    require(count>=0 && count<=65536 && (arity==1||arity==2),"FST 字母表大小无效");out.arity=uint32_t(arity);
    for(int32_t i=0;i<count;++i) {
        int32_t pair[2]{};
        for(int32_t j=0;j<arity;++j) {
            pair[j]=reader.integer();require(pair[j]>=-1 && int64_t(pair[j])<int64_t(out.node.items.size())+2,"FST 符号对越界");
        }
        require(arity==1?pair[0]>=0:pair[0]>=0||pair[1]==-1,"FST 符号对无效");
        for(int32_t j=0;j<arity;++j)out.pairs.push_back(uint32_t(pair[j]));
    }
    out.consumed=reader.next-start;out.next=reader.next;out.position=reader.logical;return out;
}
inline FstGraph graph(Reader& reader,const FstProperties& properties,const FstAlphabet& alphabet) {
    int32_t stateCount=properties.prefix[0],arcCount=properties.prefix[1],networkFlags=properties.prefix[2];
    require(stateCount>=1 && stateCount<=1000000 && arcCount>=1 && arcCount<=2000000 && !(networkFlags&0x100),"FST 图规模或标志无效");
    constexpr uint32_t absent=0xffffffff;
    FstGraph out;out.firstArc.assign(stateCount,absent);out.degrees.resize(stateCount);
    out.labels.resize(arcCount);out.targets.resize(arcCount);out.flags.resize(arcCount);
    std::vector<uint32_t> heads(stateCount,absent),tails(stateCount,absent),links(arcCount,absent);
    std::vector<uint32_t> rawLabels(arcCount),rawTargets(arcCount),rawFlags(arcCount),stack{0};
    uint32_t nextState=1,seen=0,written=0,last=0,flag=0;bool haveHeader=false;
    while(!stack.empty()) {
        require(seen<uint32_t(arcCount),"FST 边计数溢出");uint32_t state=stack.back();
        uint32_t marker=reader.byte(),label=0,width=1;
        if(marker&0x40) {
            haveHeader=true;label=marker&0x0f;last=(marker>>5)&1;flag=(marker>>4)&1;
            while(marker&0x80) {
                require(++width<=5,"FST 标签过长");marker=reader.byte();
                require(label<=(uint64_t(0xffffffff)-(marker&0x7f))/128,"FST 标签溢出");label=label*128+(marker&0x7f);
            }
        } else require(haveHeader,"FST 图缺少边头");
        require(label<alphabet.pairCount() && reader.next<reader.bytes.size,"FST 标签或目标无效");
        int64_t target;
        if(!(reader.bytes.u8(reader.next)&0x40)) {
            target=reader.integer();if(last)stack.pop_back();if(target==nextState)++nextState;
        } else {
            target=nextState++;if(last)stack.pop_back();stack.push_back(uint32_t(target));
        }
        require(target>=0 && target<stateCount && nextState<=uint32_t(stateCount),"FST 目标状态越界");
        rawLabels[seen]=label;rawTargets[seen]=uint32_t(target);rawFlags[seen]=last|(flag<<1);
        if(heads[state]==absent)heads[state]=seen;else links[tails[state]]=seen;
        tails[state]=seen++;
        if(last) {
            require(out.firstArc[state]==absent,"FST 状态重复完成");out.firstArc[state]=written;
            for(uint32_t arc=heads[state];arc!=absent;arc=links[arc]) {
                require(written<uint32_t(arcCount),"FST 图写入溢出");out.labels[written]=rawLabels[arc];
                out.targets[written]=rawTargets[arc];out.flags[written]=rawFlags[arc];++out.degrees[state];++written;
            }
        }
    }
    require(seen==uint32_t(arcCount) && written==uint32_t(arcCount) && nextState==uint32_t(stateCount) &&
        out.firstArc[0]!=absent,"FST 图不完整");
    int32_t checksum=reader.integer();require(int64_t(checksum)==reader.logical,"FST 图校验位置不符");
    out.next=reader.next;out.position=reader.logical;return out;
}
inline Reader networkReader(ResourceSlice bytes,const FstHeader& header,bool positionDependent,size_t networkIndex) {
    require(networkIndex<header.offsets.size(),"FST 网络索引越界");
    size_t end=networkIndex+1<header.offsets.size()?header.offsets[networkIndex+1]:bytes.size;
    return {bytes.sub(0,end),header.offsets[networkIndex],0,header.compression,positionDependent};
}
} // namespace fst_detail
struct FstNetwork {FstHeader header;FstProperties properties;FstAlphabet alphabet;FstGraph graph;};
inline FstNetwork parseNativeFstNetwork(ResourceSlice bytes,bool positionDependent,size_t networkIndex=0) {
    FstNetwork out;out.header=parseNativeFstHeader(bytes);
    auto reader=fst_detail::networkReader(bytes,out.header,positionDependent,networkIndex);size_t start=reader.next;
    out.properties=fst_detail::properties(reader,start);out.alphabet=fst_detail::alphabet(reader,start);
    out.graph=fst_detail::graph(reader,out.properties,out.alphabet);return out;
}
inline FstProperties readNativeFstProperties(ResourceSlice bytes,bool positionDependent,size_t networkIndex=0) {
    auto header=parseNativeFstHeader(bytes);auto reader=fst_detail::networkReader(bytes,header,positionDependent,networkIndex);
    return fst_detail::properties(reader,reader.next);
}
inline FstAlphabet readNativeFstAlphabet(ResourceSlice bytes,bool positionDependent,size_t networkIndex=0) {
    auto header=parseNativeFstHeader(bytes);auto reader=fst_detail::networkReader(bytes,header,positionDependent,networkIndex);
    size_t start=reader.next;fst_detail::properties(reader,start);return fst_detail::alphabet(reader,start);
}
inline FstGraph readNativeFstGraph(ResourceSlice bytes,bool positionDependent,size_t networkIndex=0) {
    return parseNativeFstNetwork(bytes,positionDependent,networkIndex).graph;
}
class FstWhitelist {
    FstGraph graph_;
    std::vector<uint32_t> charCodes_,charLabels_,rootOffsets_,rootTargets_;
    bool rootHasAlt_=false;
    uint32_t pairCount_=0;
public:
    uint32_t alt=0,end=0;
    explicit FstWhitelist(FstGraph graph,const FstAlphabet& alphabet):graph_(std::move(graph)) {
        require(alphabet.arity==2 && alphabet.node.type==3 && !graph_.firstArc.empty() &&
            graph_.labels.size()==graph_.targets.size() && graph_.labels.size()==graph_.flags.size() &&
            graph_.firstArc.size()==graph_.degrees.size(),"白名单 FST 结构无效");
        pairCount_=uint32_t(alphabet.pairCount());bool haveAlt=false,haveEnd=false;
        std::vector<std::pair<uint32_t,uint32_t>> chars;
        const auto equalText=[](const std::vector<uint32_t>& codes,const char* text) {
            size_t n=std::strlen(text);if(codes.size()!=n)return false;
            for(size_t i=0;i<n;++i)if(codes[i]!=uint8_t(text[i]))return false;
            return true;
        };
        for(uint32_t i=0;i<pairCount_;++i) {
            uint32_t left=alphabet.pairs[i*2],right=alphabet.pairs[i*2+1];
            require(left>=2 && left-2<alphabet.node.items.size(),"白名单符号节点无效");
            const auto& node=alphabet.node.items[left-2];require(node.type==2,"白名单符号类型无效");
            if(right==0) {
                require(!haveEnd && equalText(node.codes,"</noun%COST=0%POS=0%NOFST=0>"),"白名单终止符无效");
                end=i;haveEnd=true;continue;
            }
            require(left==right,"白名单非恒等字符标签");
            if(node.codes.size()==1) {
                auto code=node.codes[0];require(code>0 && code<=0x10ffff && !(code>=0xd800&&code<=0xdfff),"白名单字符无效");
                chars.emplace_back(code,i);
            } else {
                require(!haveAlt && equalText(node.codes,"*ALTCHAIN*"),"白名单空转移标记无效");alt=i;haveAlt=true;
            }
        }
        require(haveAlt && haveEnd,"白名单缺少特殊标签");std::sort(chars.begin(),chars.end());
        for(const auto& item:chars) {
            require(charCodes_.empty()||charCodes_.back()!=item.first,"白名单字符重复");
            charCodes_.push_back(item.first);charLabels_.push_back(item.second);
        }
        for(size_t state=0;state<graph_.firstArc.size();++state) {
            size_t first=graph_.firstArc[state],count=graph_.degrees[state];
            require(count?first<=graph_.labels.size() && count<=graph_.labels.size()-first:first==0xffffffff,"白名单状态区段无效");
            for(size_t i=first;count && i<first+count;++i) {
                uint32_t label=graph_.labels[i],target=graph_.targets[i],flags=graph_.flags[i];
                require(label<pairCount_ && target<graph_.firstArc.size() && flags<=3 && bool(flags&2)==(label==end) &&
                    (label!=end||graph_.degrees[target]==0),"白名单边结构无效");
            }
        }
        // CSR 根索引保留重复标签目标及原顺序，避免每个字符扫描整个根状态。
        rootOffsets_.assign(pairCount_+1,0);size_t first=graph_.firstArc[0],count=graph_.degrees[0];
        for(size_t i=first;count && i<first+count;++i) {auto label=graph_.labels[i];++rootOffsets_[label+1];rootHasAlt_|=label==alt;}
        for(size_t i=1;i<rootOffsets_.size();++i)rootOffsets_[i]+=rootOffsets_[i-1];
        rootTargets_.resize(count);auto offsets=rootOffsets_;
        for(size_t i=first;count && i<first+count;++i)rootTargets_[offsets[graph_.labels[i]]++]=graph_.targets[i];
    }
    uint32_t classification(uint32_t label) const {return label==alt?8:label==end?9:5;}
    const FstGraph& graph() const {return graph_;}
    std::vector<std::array<uint32_t,2>> findMatches(const std::u16string& text,uint64_t maximumSteps=20000000) const {
        require(text.find(char16_t(0))==std::u16string::npos && maximumSteps>=1 && maximumSteps<=9007199254740991ULL &&
            text.size()<=0xffffffff,"白名单输入或搜索预算无效");
        uint64_t steps=0;std::vector<uint32_t> visited(graph_.firstArc.size());uint32_t epoch=0;
        std::vector<uint32_t> found,pending,states;
        const auto inspect=[&](const std::vector<uint32_t>& current,uint32_t label) {
            found.clear();
            if(!rootHasAlt_ && current.size()==1 && current[0]==0) {
                require(++steps<=maximumSteps,"白名单搜索预算耗尽");
                found.insert(found.end(),rootTargets_.begin()+rootOffsets_[label],rootTargets_.begin()+rootOffsets_[label+1]);return;
            }
            if(++epoch==0) {std::fill(visited.begin(),visited.end(),0);++epoch;}
            pending=current;
            while(!pending.empty()) {
                uint32_t state=pending.back();pending.pop_back();if(visited[state]==epoch)continue;visited[state]=epoch;
                size_t first=graph_.firstArc[state],count=graph_.degrees[state];
                for(size_t i=first;count && i<first+count;++i) {
                    require(++steps<=maximumSteps,"白名单搜索预算耗尽");auto currentLabel=graph_.labels[i];
                    if(currentLabel==alt)pending.push_back(graph_.targets[i]);
                    else if(currentLabel==label)found.push_back(graph_.targets[i]);
                }
            }
        };
        std::vector<std::array<uint32_t,2>> result;size_t start=0;
        while(start<text.size()) {
            size_t position=start,best=start;states.assign(1,0);
            while(position<text.size()) {
                uint32_t code=codePointAt(text,position);auto it=std::lower_bound(charCodes_.begin(),charCodes_.end(),code);
                if(it==charCodes_.end()||*it!=code)break;
                uint32_t label=charLabels_[size_t(it-charCodes_.begin())];inspect(states,label);states=found;
                if(states.empty())break;
                position+=code>65535?2:1;inspect(states,end);if(!found.empty())best=position;
            }
            if(best>start) {result.push_back({uint32_t(start),uint32_t(best-start)});start=best;}
            else start+=codePointAt(text,start)>65535?2:1;
        }
        return result;
    }
};
inline FstWhitelist createNativeFstWhitelist(FstGraph graph,const FstAlphabet& alphabet) {return FstWhitelist(std::move(graph),alphabet);}
inline ResourceSlice loadNativeFstResource(const std::string& directory) {
    return loadLanguageResource(directory,"MSTTSLocZhCN.dat","32c53426ab703b49bb8429f8dd226a00",
        "32c53426ab703b49bb8429f8dd226a00",32*1024*1024);
}
// 保留参考实现的独立读取入口；完整白名单装载走下方的单遍网络解析。
inline std::optional<FstHeader> loadNativeFstNerHeader(const std::string& directory) {
    auto bytes=loadNativeFstResource(directory);
    if(!bytes)return std::nullopt;
    return parseNativeFstHeader(bytes);
}
inline std::optional<FstProperties> loadNativeFstNerProperties(const std::string& directory,bool positionDependent,size_t networkIndex=0) {
    auto bytes=loadNativeFstResource(directory);
    if(!bytes)return std::nullopt;
    return readNativeFstProperties(bytes,positionDependent,networkIndex);
}
inline std::optional<FstAlphabet> loadNativeFstNerAlphabet(const std::string& directory,bool positionDependent,size_t networkIndex=0) {
    auto bytes=loadNativeFstResource(directory);
    if(!bytes)return std::nullopt;
    return readNativeFstAlphabet(bytes,positionDependent,networkIndex);
}
inline std::optional<FstGraph> loadNativeFstNerGraph(const std::string& directory,bool positionDependent,size_t networkIndex=0) {
    auto bytes=loadNativeFstResource(directory);
    if(!bytes)return std::nullopt;
    return readNativeFstGraph(bytes,positionDependent,networkIndex);
}
inline FstWhitelist loadNativeFstWhitelist(const std::string& directory,bool positionDependent) {
    auto bytes=loadNativeFstResource(directory);require(bool(bytes),"缺少中文白名单资源");
    auto network=parseNativeFstNetwork(bytes,positionDependent);return FstWhitelist(std::move(network.graph),network.alphabet);
}
} // namespace cpp_frontend
