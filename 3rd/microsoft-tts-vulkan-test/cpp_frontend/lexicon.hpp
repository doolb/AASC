#pragma once
#include "language_resources.hpp"
#include <functional>
#include <optional>
#include <unordered_map>

namespace cpp_frontend {
// 从参考 JS 的 DLL 固定折叠区间逐字转录；不能调用随系统 Unicode 版本变化的 tolower。
inline char16_t foldLexiconCodeUnit(char16_t code) {
    static constexpr int ranges[][4]={
  {0x41, 0x5a, 1, 32},
  {0xc0, 0xd6, 1, 32},
  {0xd8, 0xde, 1, 32},
  {0x100, 0x12e, 2, 1},
  {0x130, 0x130, 1, -199},
  {0x132, 0x136, 2, 1},
  {0x139, 0x147, 2, 1},
  {0x14a, 0x176, 2, 1},
  {0x178, 0x178, 1, -121},
  {0x179, 0x17d, 2, 1},
  {0x181, 0x181, 1, 210},
  {0x182, 0x184, 2, 1},
  {0x186, 0x186, 1, 206},
  {0x187, 0x187, 1, 1},
  {0x189, 0x18a, 1, 205},
  {0x18b, 0x18b, 1, 1},
  {0x18e, 0x18e, 1, 79},
  {0x18f, 0x18f, 1, 202},
  {0x190, 0x190, 1, 203},
  {0x191, 0x191, 1, 1},
  {0x193, 0x193, 1, 205},
  {0x194, 0x194, 1, 207},
  {0x196, 0x196, 1, 211},
  {0x197, 0x197, 1, 209},
  {0x198, 0x198, 1, 1},
  {0x19c, 0x19c, 1, 211},
  {0x19d, 0x19d, 1, 213},
  {0x19f, 0x19f, 1, 214},
  {0x1a0, 0x1a4, 2, 1},
  {0x1a6, 0x1a6, 1, 218},
  {0x1a7, 0x1a7, 1, 1},
  {0x1a9, 0x1a9, 1, 218},
  {0x1ac, 0x1ac, 1, 1},
  {0x1ae, 0x1ae, 1, 218},
  {0x1af, 0x1af, 1, 1},
  {0x1b1, 0x1b2, 1, 217},
  {0x1b3, 0x1b5, 2, 1},
  {0x1b7, 0x1b7, 1, 219},
  {0x1b8, 0x1b8, 1, 1},
  {0x1bc, 0x1bc, 1, 1},
  {0x1c4, 0x1c4, 1, 2},
  {0x1c5, 0x1c5, 1, 1},
  {0x1c7, 0x1c7, 1, 2},
  {0x1c8, 0x1c8, 1, 1},
  {0x1ca, 0x1ca, 1, 2},
  {0x1cb, 0x1db, 2, 1},
  {0x1de, 0x1ee, 2, 1},
  {0x1f1, 0x1f1, 1, 2},
  {0x1f2, 0x1f4, 2, 1},
  {0x1f6, 0x1f6, 1, -97},
  {0x1f7, 0x1f7, 1, -56},
  {0x1f8, 0x21e, 2, 1},
  {0x220, 0x220, 1, -130},
  {0x222, 0x232, 2, 1},
  {0x23a, 0x23a, 1, 10795},
  {0x23b, 0x23b, 1, 1},
  {0x23d, 0x23d, 1, -163},
  {0x23e, 0x23e, 1, 10792},
  {0x241, 0x241, 1, 1},
  {0x243, 0x243, 1, -195},
  {0x244, 0x244, 1, 69},
  {0x245, 0x245, 1, 71},
  {0x246, 0x24e, 2, 1},
  {0x370, 0x372, 2, 1},
  {0x376, 0x376, 1, 1},
  {0x37f, 0x37f, 1, 116},
  {0x386, 0x386, 1, 38},
  {0x388, 0x38a, 1, 37},
  {0x38c, 0x38c, 1, 64},
  {0x38e, 0x38f, 1, 63},
  {0x391, 0x3a1, 1, 32},
  {0x3a3, 0x3ab, 1, 32},
  {0x3cf, 0x3cf, 1, 8},
  {0x3d8, 0x3ee, 2, 1},
  {0x3f4, 0x3f4, 1, -60},
  {0x3f7, 0x3f7, 1, 1},
  {0x3f9, 0x3f9, 1, -7},
  {0x3fa, 0x3fa, 1, 1},
  {0x3fd, 0x3ff, 1, -130},
  {0x400, 0x40f, 1, 80},
  {0x410, 0x42f, 1, 32},
  {0x460, 0x480, 2, 1},
  {0x48a, 0x4be, 2, 1},
  {0x4c0, 0x4c0, 1, 15},
  {0x4c1, 0x4cd, 2, 1},
  {0x4d0, 0x52e, 2, 1},
  {0x531, 0x556, 1, 48},
  {0x10a0, 0x10c5, 1, 7264},
  {0x10c7, 0x10c7, 1, 7264},
  {0x10cd, 0x10cd, 1, 7264},
  {0x13a0, 0x13ef, 1, 38864},
  {0x13f0, 0x13f5, 1, 8},
  {0x1e00, 0x1e94, 2, 1},
  {0x1e9e, 0x1e9e, 1, -7615},
  {0x1ea0, 0x1efe, 2, 1},
  {0x1f08, 0x1f0f, 1, -8},
  {0x1f18, 0x1f1d, 1, -8},
  {0x1f28, 0x1f2f, 1, -8},
  {0x1f38, 0x1f3f, 1, -8},
  {0x1f48, 0x1f4d, 1, -8},
  {0x1f59, 0x1f5f, 2, -8},
  {0x1f68, 0x1f6f, 1, -8},
  {0x1f88, 0x1f8f, 1, -8},
  {0x1f98, 0x1f9f, 1, -8},
  {0x1fa8, 0x1faf, 1, -8},
  {0x1fb8, 0x1fb9, 1, -8},
  {0x1fba, 0x1fbb, 1, -74},
  {0x1fbc, 0x1fbc, 1, -9},
  {0x1fc8, 0x1fcb, 1, -86},
  {0x1fcc, 0x1fcc, 1, -9},
  {0x1fd8, 0x1fd9, 1, -8},
  {0x1fda, 0x1fdb, 1, -100},
  {0x1fe8, 0x1fe9, 1, -8},
  {0x1fea, 0x1feb, 1, -112},
  {0x1fec, 0x1fec, 1, -7},
  {0x1ff8, 0x1ff9, 1, -128},
  {0x1ffa, 0x1ffb, 1, -126},
  {0x1ffc, 0x1ffc, 1, -9},
  {0x2126, 0x2126, 1, -7517},
  {0x212a, 0x212a, 1, -8383},
  {0x212b, 0x212b, 1, -8262},
  {0x2132, 0x2132, 1, 28},
  {0x2160, 0x216f, 1, 16},
  {0x2183, 0x2183, 1, 1},
  {0x24b6, 0x24cf, 1, 26},
  {0x2c00, 0x2c2e, 1, 48},
  {0x2c60, 0x2c60, 1, 1},
  {0x2c62, 0x2c62, 1, -10743},
  {0x2c63, 0x2c63, 1, -3814},
  {0x2c64, 0x2c64, 1, -10727},
  {0x2c67, 0x2c6b, 2, 1},
  {0x2c6d, 0x2c6d, 1, -10780},
  {0x2c6e, 0x2c6e, 1, -10749},
  {0x2c6f, 0x2c6f, 1, -10783},
  {0x2c70, 0x2c70, 1, -10782},
  {0x2c72, 0x2c72, 1, 1},
  {0x2c75, 0x2c75, 1, 1},
  {0x2c7e, 0x2c7f, 1, -10815},
  {0x2c80, 0x2ce2, 2, 1},
  {0x2ceb, 0x2ced, 2, 1},
  {0x2cf2, 0x2cf2, 1, 1},
  {0xa640, 0xa66c, 2, 1},
  {0xa680, 0xa69a, 2, 1},
  {0xa722, 0xa72e, 2, 1},
  {0xa732, 0xa76e, 2, 1},
  {0xa779, 0xa77b, 2, 1},
  {0xa77d, 0xa77d, 1, -35332},
  {0xa77e, 0xa786, 2, 1},
  {0xa78b, 0xa78b, 1, 1},
  {0xa78d, 0xa78d, 1, -42280},
  {0xa790, 0xa792, 2, 1},
  {0xa796, 0xa7a8, 2, 1},
  {0xa7aa, 0xa7aa, 1, -42308},
  {0xa7ab, 0xa7ab, 1, -42319},
  {0xa7ac, 0xa7ac, 1, -42315},
  {0xa7ad, 0xa7ad, 1, -42305},
  {0xa7ae, 0xa7ae, 1, -42308},
  {0xa7b0, 0xa7b0, 1, -42258},
  {0xa7b1, 0xa7b1, 1, -42282},
  {0xa7b2, 0xa7b2, 1, -42261},
  {0xa7b3, 0xa7b3, 1, 928},
  {0xa7b4, 0xa7b6, 2, 1},
  {0xff21, 0xff3a, 1, 32},

    };
    int low=0,high=int(sizeof(ranges)/sizeof(ranges[0]))-1;
    while(low<=high) {
        int mid=(low+high)/2; const auto& r=ranges[mid];
        if(code<r[0]) {high=mid-1;continue;}
        if(code>r[1]) {low=mid+1;continue;}
        return char16_t(code+((code-r[0])%r[2]==0?r[3]:0));
    }
    return code;
}
inline std::u16string foldLexiconWord(const std::u16string& word) {
    auto out=word; for(auto& c:out) c=foldLexiconCodeUnit(c); return out;
}
inline std::u16string foldNativeLexiconWord(const std::u16string& word) { return foldLexiconWord(word); }
struct LexiconRecord {
    uint32_t kind=0;
    std::u16string text;
    uint32_t number=0;
    bool operator==(const LexiconRecord& rhs) const {return kind==rhs.kind && text==rhs.text && number==rhs.number;}
};
using LexiconRecords=std::optional<std::vector<LexiconRecord>>;
struct Pronunciation {
    std::u16string phones;
    uint32_t flags=0xffffffff;
    std::vector<std::vector<uint32_t>> groups;
    bool operator==(const Pronunciation& rhs) const {return phones==rhs.phones && flags==rhs.flags && groups==rhs.groups;}
};
inline std::vector<Pronunciation> expandNativePronunciations(const LexiconRecords& records,
        const std::function<std::vector<uint32_t>(uint32_t)>& attributeGroup) {
    std::vector<Pronunciation> result;
    if(!records) return result;
    require(records->size()<=512,"发音记录过多");
    std::optional<Pronunciation> current; bool hasFlags=false;
    const auto append=[&] {if(current) result.push_back(*current);};
    for(const auto& record:*records) {
        if(record.kind==1) {
            require(record.text.size()<=384,"发音字符串过长");
            append(); current=Pronunciation{record.text,0xffffffff,{}}; hasFlags=false; continue;
        }
        require(bool(current),"发音记录缺少音素");
        if(record.kind==2) {
            require(record.number<=65535,"发音标志无效");
            if(hasFlags) {append();current=Pronunciation{current->phones,record.number,{}};}
            current->flags=record.number;hasFlags=true;continue;
        }
        require(record.kind==3 && record.text.size()<=384,"发音属性无效");
        for(auto group:record.text) {
            require(current->groups.size()<512,"发音属性过多");current->groups.push_back(attributeGroup(group));
        }
    }
    append();return result;
}
inline std::optional<std::u16string> selectNativePronunciation(const std::vector<Pronunciation>& items,uint32_t tag) {
    require(tag<=65535,"发音词性无效");
    for(const auto& item:items) for(const auto& group:item.groups)
        if(std::find(group.begin(),group.end(),tag)!=group.end()) return item.phones;
    return std::nullopt;
}
inline std::unordered_map<uint16_t,std::u16string> parseNativePhoneDefinitions(ResourceSlice bytes) {
    require(bytes.size>=8,"音素定义头无效");
    size_t stride=bytes.u32(0),count=bytes.u32(4);
    require(stride==52 && count>=1 && count<=1024 && bytes.size==8+stride*count,"音素定义大小无效");
    std::unordered_map<uint16_t,std::u16string> names;
    for(size_t i=0;i<count;++i) {
        size_t start=8+i*stride,end=start+2;auto id=bytes.u16(start);
        while(end<start+44 && bytes.u16(end)) end+=2;
        require(id && !names.count(id) && end!=start+2 && end<start+44,"音素定义无效");
        names.emplace(id,bytes.utf16(start+2,end-start-2));
    }
    return names;
}
class Lexicon {
    struct Huffman { ResourceSlice symbols,tree; uint32_t root; };
    ResourceSlice bytes_;
    std::array<Huffman,4> tables_;
    std::unordered_map<uint16_t,std::u16string> names_;
    uint32_t streamStart_,streamBytes_,hashStart_,slots_,width_;
    struct Cursor {uint32_t position; int budget=200000;};
    uint32_t bit(Cursor& cursor) const {
        require(--cursor.budget>=0 && cursor.position<uint64_t(streamBytes_)*8,"词典位流越界或预算耗尽");
        uint32_t value=(bytes_.u32(streamStart_+(cursor.position>>5)*4)>>(cursor.position&31))&1;
        ++cursor.position; return value;
    }
    uint16_t symbol(const Huffman& table,Cursor& cursor) const {
        uint32_t node=table.root;
        while(table.tree.u16(node*4)!=65535) node=table.tree.u16(node*4+bit(cursor)*2);
        return table.symbols.u16(node*2);
    }
    std::u16string string(const Huffman& table,Cursor& cursor,size_t maximum) const {
        std::u16string out;
        while(out.size()<=maximum) {auto value=symbol(table,cursor);if(!value)return out;out.push_back(value);}
        throw std::runtime_error("词典字符串过长");
    }
public:
    uint16_t language;
    explicit Lexicon(ResourceSlice bytes,std::unordered_map<uint16_t,std::u16string> names={})
        :bytes_(std::move(bytes)),names_(std::move(names)) {
        require(bytes_.size>=0xa4 && bytes_.size<=32*1024*1024,"词典大小无效");
        auto signature=resourceGuid("b3884aeedc2938408c6c6aab8ba3724c");
        require(std::equal(signature.begin(),signature.end(),bytes_.data) && bytes_.u32(0x24)==bytes_.size,"词典头无效");
        streamStart_=bytes_.u32(0x90);streamBytes_=bytes_.u32(0x94);
        hashStart_=bytes_.u32(0x3c);slots_=bytes_.u32(0x40);width_=bytes_.u32(0x44);language=bytes_.u16(0x20);
        require((language==0x409||language==0x804) && slots_ && slots_<=4000000 && width_>=1 && width_<=31 &&
            hashStart_>=0xa4 && uint64_t(hashStart_)+(uint64_t(slots_)*width_+7)/8<=bytes_.size &&
            streamStart_>=0xa4 && streamBytes_ && streamBytes_%4==0 && uint64_t(streamStart_)+streamBytes_<=bytes_.size,
            "词典位哈希布局无效");
        for(size_t field=0x48;field<=0x90;field+=8) {
            auto start=bytes_.u32(field),size=bytes_.u32(field+4);
            require(start%4==0 && uint64_t(start)+size<=bytes_.size,"词典区段越界");
        }
        for(size_t i=0;i<4;++i) {
            size_t start=bytes_.u32(0x48+i*8),size=bytes_.u32(0x4c+i*8);
            require(size>=12,"词典 Huffman 头无效");
            auto leaves=bytes_.u32(start),count=bytes_.u32(start+4),root=bytes_.u32(start+8);
            require(leaves && leaves<=count && count>=2 && count<=65535 && root<count &&
                12+uint64_t(leaves)*2+uint64_t(count)*4==size,"词典 Huffman 布局无效");
            auto& table=tables_[i];
            table={bytes_.sub(start+12,leaves*2),bytes_.sub(start+12+leaves*2,count*4),root};
            for(size_t node=0;node<count;++node) {
                auto left=table.tree.u16(node*4),right=table.tree.u16(node*4+2);
                require(left==65535?node<leaves:left<count&&right<count,"词典 Huffman 节点无效");
            }
            std::vector<uint8_t> states(count);
            const auto visit=[&](auto&& self,uint32_t node,unsigned depth)->void {
                require(states[node]!=1 && depth<=128,"词典 Huffman 环或深度过大");
                if(states[node]==2)return;
                states[node]=1;auto left=table.tree.u16(node*4);
                if(left!=65535) {self(self,left,depth+1);self(self,table.tree.u16(node*4+2),depth+1);}
                states[node]=2;
            };
            visit(visit,root,0);
        }
    }
    // 只读视图用于确认 mmap 共享及内存占用，不暴露可写正文。
    ResourceSlice resource() const {return bytes_;}
    size_t attributeGroupCount() const {return bytes_.u32(0x74)/4;}
    std::vector<uint32_t> attributeGroup(uint32_t group) const {
        size_t offsets=bytes_.u32(0x70),offsetBytes=bytes_.u32(0x74),values=bytes_.u32(0x80),valueBytes=bytes_.u32(0x84);
        size_t attributes=bytes_.u32(0x78),attributeBytes=bytes_.u32(0x7c);
        require(offsetBytes%4==0 && valueBytes%2==0 && attributeBytes%10==0 && group>=1 && group<=offsetBytes/4,
            "词典属性组无效");
        std::vector<uint32_t> result;
        for(size_t i=bytes_.u32(offsets+(group-1)*4);i<valueBytes/2;++i) {
            require(result.size()<512,"词典属性组过长");auto id=bytes_.u16(values+i*2);
            if(!id)return result;
            require(id<attributeBytes/10 && bytes_.u16(attributes+id*10+4)!=65535,"词典属性索引无效");
            result.push_back(id);
        }
        throw std::runtime_error("词典属性组未终止");
    }
    LexiconRecords lookup(const std::u16string& word) const {
        require(!word.empty() && word.size()<=127 && std::none_of(word.begin(),word.end(),[](char16_t c){return c<32;}),
            "词典查询输入无效");
        const auto folded=foldLexiconWord(word);
        // 所有位移和乘法只保留低 32 位，等价于 JS 的 >>>0 与 Math.imul。
        uint32_t hash=folded[0],previous=hash;
        for(size_t i=1;i<folded.size();++i) {
            uint32_t code=folded[i];hash+= (code<<(previous&31))+(previous<<(code&31));previous=code;
        }
        uint32_t slot=(hash*uint32_t(65535))%slots_;
        // 哈希索引按高位优先读取，Huffman 正文按 32 位小端字中的低位优先读取。
        Cursor cursor{0};
        for(uint32_t probe=0;probe<std::min(slots_,uint32_t(4096));++probe) {
            uint32_t position=0;
            for(uint32_t i=0;i<width_;++i) {
                size_t at=size_t(slot)*width_+i;
                position=position*2+((bytes_.data[hashStart_+at/8]>>(7-at%8))&1);
            }
            if(position==(uint32_t(1)<<width_)-1)return std::nullopt;
            cursor.position=position;
            if(foldLexiconWord(string(tables_[0],cursor,127))!=folded) {slot=(slot+1)%slots_;continue;}
            std::vector<LexiconRecord> records;
            for(size_t i=0;i<512;++i) {
                uint32_t tag=0;for(unsigned digit=0;digit<4;++digit)tag|=bit(cursor)<<digit;
                uint32_t kind=tag&7;require(kind>=1&&kind<=3,"词典记录类型无效");
                LexiconRecord record;record.kind=kind;
                if(kind==2)record.number=symbol(tables_[2],cursor);
                else record.text=string(tables_[kind==1?1:3],cursor,384);
                records.push_back(std::move(record));if(tag&8)return records;
            }
            throw std::runtime_error("词典记录过多");
        }
        throw std::runtime_error("词典探测预算耗尽");
    }
    std::vector<Pronunciation> pronunciations(const std::u16string& word) const {
        return expandNativePronunciations(lookup(word),[&](uint32_t group){return attributeGroup(group);});
    }
    std::optional<std::vector<std::u16string>> firstPronunciation(const std::u16string& word) const {
        auto records=lookup(word);if(!records)return std::nullopt;
        for(const auto& record:*records) if(record.kind==1) {
            if(record.text.empty())return std::nullopt;
            std::vector<std::u16string> result;
            // 参考 JS 用字符串迭代器遍历音素；代理对的低代理不得独立解读。
            for(size_t i=0;i<record.text.size();) {
                auto found=names_.find(record.text[i]);require(found!=names_.end(),"缺少音素名称");
                result.push_back(found->second);i+=codePointAt(record.text,i)>65535?2:1;
            }
            return result;
        }
        return std::nullopt;
    }
};
inline Lexicon parseNativeLexicon(ResourceSlice bytes,std::unordered_map<uint16_t,std::u16string> names={}) {
    return Lexicon(std::move(bytes),std::move(names));
}
inline std::optional<Lexicon> loadNativeLexicon(const std::string& directory,const std::string& language="EnUS") {
    require(language=="EnUS"||language=="ZhCN","词典语言无效");
    std::string filename="MSTTSLoc"+language+".dat";
    auto bytes=loadLanguageResource(directory,filename,"461fd77bb1e76445adee81354818a303","029ca9f9906586459eb4457690c1a3c4",32*1024*1024);
    if(!bytes)return std::nullopt;
    auto definitions=loadLanguageResource(directory,filename,"4b58a5296f5a4d4dbc817b524468fe8c","641b3f15ac812e4c8eab132a1aef81c3",65536);
    require(bool(definitions),"缺少音素定义");return Lexicon(bytes,parseNativePhoneDefinitions(definitions));
}
} // namespace cpp_frontend
