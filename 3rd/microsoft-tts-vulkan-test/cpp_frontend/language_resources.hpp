#pragma once
// 只读容器：映射由切片共同持有，最后一个使用者退出后自动解除；不复制语言包正文。
#include <algorithm>
#include <array>
#include <cerrno>
#include <cstdint>
#include <cstring>
#include <fcntl.h>
#include <limits>
#include <memory>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <string>
#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <filesystem>
#else
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>
#endif
#include <utility>
#include <vector>

namespace cpp_frontend {
struct ResourceSlice {
    const uint8_t* data = nullptr;
    size_t size = 0;
    // 拥有者只增加引用计数；用户自行提供的切片可以省略此字段。
    std::shared_ptr<const void> owner;
    explicit operator bool() const { return data != nullptr; }
    void range(size_t at, size_t count) const {
        if (at > size || count > size - at) throw std::runtime_error("资源读取越界");
    }
    ResourceSlice sub(size_t at, size_t count) const {
        range(at, count); return {data + at, count, owner};
    }
    uint8_t u8(size_t at) const { range(at, 1); return data[at]; }
    uint16_t u16(size_t at) const {
        range(at, 2); return uint16_t(data[at]) | uint16_t(data[at + 1]) << 8;
    }
    uint32_t u32(size_t at) const {
        range(at, 4); return uint32_t(data[at]) | uint32_t(data[at+1]) << 8 |
            uint32_t(data[at+2]) << 16 | uint32_t(data[at+3]) << 24;
    }
    uint64_t u64(size_t at) const { return uint64_t(u32(at)) | uint64_t(u32(at+4)) << 32; }
    uint16_t be16(size_t at) const { range(at, 2); return uint16_t(data[at]) << 8 | data[at+1]; }
    uint32_t be32(size_t at) const {
        range(at, 4); return uint32_t(data[at]) << 24 | uint32_t(data[at+1]) << 16 |
            uint32_t(data[at+2]) << 8 | data[at+3];
    }
    float f32(size_t at) const {
        const uint32_t bits = u32(at); float value; std::memcpy(&value, &bits, 4); return value;
    }
    std::u16string utf16(size_t at, size_t bytes) const {
        range(at, bytes); if (bytes % 2) throw std::runtime_error("UTF-16 长度无效");
        std::u16string out; out.reserve(bytes/2);
        for (size_t i=0; i<bytes; i+=2) out.push_back(u16(at+i));
        return out;
    }
};
inline void require(bool condition, const char* message) {
    if (!condition) throw std::runtime_error(message);
}
inline uint32_t codePointAt(const std::u16string& text, size_t at) {
    uint32_t c = text.at(at);
    if (c >= 0xd800 && c <= 0xdbff && at+1 < text.size()) {
        uint32_t low = text[at+1];
        if (low >= 0xdc00 && low <= 0xdfff) return 0x10000 + ((c-0xd800)<<10) + low-0xdc00;
    }
    return c;
}
inline std::array<uint8_t,16> resourceGuid(const std::string& text) {
    require(text.size()==32, "资源 GUID 无效");
    std::array<uint8_t,16> out{};
    const auto hex=[](char c)->uint8_t {
        if (c>='0' && c<='9') return c-'0';
        if (c>='a' && c<='f') return c-'a'+10;
        throw std::runtime_error("资源 GUID 无效");
    };
    for (size_t i=0;i<16;++i) out[i]=(hex(text[i*2])<<4)|hex(text[i*2+1]);
    return out;
}
class LanguageResources {
    struct Entry { std::array<uint8_t,16> type, instance; size_t start, size; };
    struct Mapping {
        void* address = nullptr;
        size_t size = 0;
        uint64_t device{}, inode{};
        std::vector<Entry> entries;
        ~Mapping() {
#ifdef _WIN32
            if (address) ::UnmapViewOfFile(address);
#else
            if (address && address!=MAP_FAILED) ::munmap(address,size);
#endif
        }
    };
    std::shared_ptr<Mapping> mapping_;
    static void index(Mapping& map) {
        ResourceSlice bytes{static_cast<const uint8_t*>(map.address), map.size, {}};
        struct Header { Entry entry; size_t end; };
        const auto header=[&](size_t at,size_t end)->Header {
            require(at<=end && end-at>=40,"语言资源容器头无效");
            uint64_t length=bytes.u64(at+32);
            require(length<=end-at-40,"语言资源容器区段无效");
            Entry item{};
            std::copy_n(bytes.data+at,16,item.type.begin());
            std::copy_n(bytes.data+at+16,16,item.instance.begin());
            item.start=at+40; item.size=size_t(length);
            return {item,item.start+item.size};
        };
        const auto root=header(0,map.size);
        require(root.entry.type==resourceGuid("14989f09ab92984ea8b382867d871cc5") && root.end==map.size,
                "语言资源根容器无效");
        const auto directory=resourceGuid("bc04f7e548f6d14186f2b0fe5c0fbfff");
        const auto visit=[&](auto&& self,size_t start,size_t end,int depth)->void {
            for(size_t at=start;at<end;) {
                require(map.entries.size()<1024,"语言资源节点数过多");
                auto node=header(at,end); map.entries.push_back(node.entry);
                if (!depth && node.entry.type==directory) self(self,node.entry.start,node.end,1);
                at=node.end==end ? end : (node.end+7)/8*8;
                require(at<=end,"语言资源对齐无效");
            }
        };
        visit(visit,root.entry.start,root.end,0);
    }
public:
    explicit LanguageResources(const std::string& path) {
#ifdef _WIN32
        // 仅允许读取磁盘上的普通文件。映射视图持有独立引用，文件和映射句柄均可提前释放。
        struct Handle {
            HANDLE value;
            ~Handle() { if (value && value!=INVALID_HANDLE_VALUE) ::CloseHandle(value); }
        };
        Handle file{::CreateFileW(std::filesystem::u8path(path).c_str(),GENERIC_READ,FILE_SHARE_READ,
                                nullptr,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr)};
        if(file.value==INVALID_HANDLE_VALUE) {
            const auto code=::GetLastError();
            if(code==ERROR_FILE_NOT_FOUND || code==ERROR_PATH_NOT_FOUND) return;
            throw std::runtime_error("语言资源无法读取");
        }
        BY_HANDLE_FILE_INFORMATION meta{};
        require(::GetFileType(file.value)==FILE_TYPE_DISK && ::GetFileInformationByHandle(file.value,&meta) &&
                !(meta.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) && meta.nFileSizeHigh==0 &&
                meta.nFileSizeLow>=40 && meta.nFileSizeLow<=128*1024*1024,"语言资源文件无效");
        const uint64_t device=meta.dwVolumeSerialNumber;
        const uint64_t inode=(uint64_t(meta.nFileIndexHigh)<<32)|meta.nFileIndexLow;
        const size_t size=meta.nFileSizeLow;
#else
        const int descriptor=::open(path.c_str(),O_RDONLY|O_CLOEXEC);
        if(descriptor<0) {
            if(errno==ENOENT) return;
            throw std::runtime_error("语言资源无法读取");
        }
        struct Descriptor { int value; ~Descriptor(){::close(value);} } closer{descriptor};
        struct stat info{};
        require(::fstat(descriptor,&info)==0 && S_ISREG(info.st_mode) && info.st_size>=40 &&
                info.st_size<=128*1024*1024,"语言资源文件无效");
        const uint64_t device=info.st_dev, inode=info.st_ino;
        const size_t size=size_t(info.st_size);
#endif
        // 按设备和 inode 共享，路径别名也不会建立第二份映射；弱引用不会永久占用地址空间。
        static std::mutex lock;
        static std::vector<std::weak_ptr<Mapping>> pool;
        std::lock_guard<std::mutex> guard(lock);
        for(auto it=pool.begin();it!=pool.end();) {
            if(auto current=it->lock()) {
                if(current->device==device && current->inode==inode) {
                    require(current->size==size,"映射中的资源发生变更");
                    mapping_=std::move(current); return;
                }
                ++it;
            } else it=pool.erase(it);
        }
        auto current=std::make_shared<Mapping>();
        current->size=size; current->device=device; current->inode=inode;
#ifdef _WIN32
        Handle mapping{::CreateFileMappingW(file.value,nullptr,PAGE_READONLY,0,0,nullptr)};
        require(mapping.value!=nullptr,"语言资源映射失败");
        current->address=::MapViewOfFile(mapping.value,FILE_MAP_READ,0,0,0);
        require(current->address!=nullptr,"语言资源视图创建失败");
#else
        current->address=::mmap(nullptr,current->size,PROT_READ,MAP_PRIVATE,descriptor,0);
        require(current->address!=MAP_FAILED,"语言资源 mmap 失败");
#endif
        index(*current); mapping_=std::move(current); pool.push_back(mapping_);
    }
    ResourceSlice find(const std::string& typeGuid,const std::string& instanceGuid,
                       size_t maximumBytes=1024*1024) const {
        auto type=resourceGuid(typeGuid), instance=resourceGuid(instanceGuid);
        require(maximumBytes>=1 && maximumBytes<=32*1024*1024,"资源大小上限无效");
        ResourceSlice result;
        if(!mapping_) return result;
        for(const auto& entry:mapping_->entries) {
            if(entry.type!=type || entry.instance!=instance) continue;
            require(!result && entry.size<=maximumBytes,"资源重复或超出大小上限");
            result={static_cast<const uint8_t*>(mapping_->address)+entry.start,entry.size,mapping_};
        }
        return result;
    }
};
inline ResourceSlice loadLanguageResource(const std::string& directory,const std::string& filename,
        const std::string& type,const std::string& instance,size_t maximumBytes=1024*1024) {
    const std::array<std::string,6> allowed{{"MSTTSLocZhCN.dat","MSTTSLocEnUS.dat","ZhCN.mixlingual.dat",
        "ZhCN.address.dat","ZhCN.name.dat","ZhCN.message.dat"}};
    require(std::find(allowed.begin(),allowed.end(),filename)!=allowed.end(),"语言资源文件名无效");
    return LanguageResources(directory+"/"+filename).find(type,instance,maximumBytes);
}
struct ChineseToneData {
    using Pair=std::array<std::u16string,2>;
    std::vector<Pair> repeatPairs,verbPairs;
};
inline bool isToneHan(uint32_t code) {
    // 与参考 JS 的 Script=Han 匹配，包含部首和补充平面，避免只检查常用汉字。
    static constexpr uint32_t ranges[][2]={{11904,11929},{11931,12019},{12032,12245},{12293,12293},
        {12295,12295},{12321,12329},{12344,12347},{13312,19903},{19968,40959},{63744,64109},
        {64112,64217},{94178,94179},{94192,94198},{131072,173791},{173824,178205},
        {178208,183981},{183984,191456},{191472,192093},{194560,195101},{196608,201546},{201552,210041}};
    for(const auto& r:ranges) if(code>=r[0] && code<=r[1]) return true;
    return false;
}
inline ChineseToneData parseChineseToneData(ResourceSlice bytes) {
    require(bytes.size>=20 && bytes.size<=1024*1024 && bytes.u32(0)==2,"中文声调资源格式无效");
    ChineseToneData result; size_t position=12;
    for(size_t table=0;table<2;++table) {
        const size_t count=bytes.u32(4+table*4);
        require(count<=16384 && position+4<=bytes.size,"声调表计数无效");
        const size_t size=bytes.u32(position),offsets=position+4,strings=offsets+count*4,end=offsets+size;
        require(size>=count*4 && end<=bytes.size && (end-strings)%2==0,"声调表边界无效");
        auto& pairs=table==0?result.repeatPairs:result.verbPairs;
        std::vector<std::u16string> pending;
        for(size_t i=0;i<count;++i) {
            size_t offset=bytes.u32(offsets+i*4),last=strings+offset;
            require(offset%2==0 && last+2<=end,"声调字符串偏移无效");
            while(last+2<=end && bytes.u16(last) && last-strings-offset<=768) last+=2;
            require(last+2<=end && last-strings-offset<=768,"声调字符串未终止");
            auto value=bytes.utf16(strings+offset,last-strings-offset);
            if(value.empty()) {
                require(pending.size()==2,"声调词对无效");
                pairs.push_back({pending[0],pending[1]}); pending.clear(); continue;
            }
            require(pending.size()<2,"声调词对过长");
            for(size_t j=0;j<value.size();) {
                auto cp=codePointAt(value,j); require(isToneHan(cp),"声调字符串不是汉字"); j+=cp>65535?2:1;
            }
            pending.push_back(std::move(value));
        }
        require(pending.empty(),"声调词对不完整"); position=end;
    }
    require(position==bytes.size,"声调资源有多余内容"); return result;
}
inline std::optional<ChineseToneData> loadChineseToneData(const std::string& directory) {
    auto bytes=loadLanguageResource(directory,"MSTTSLocZhCN.dat","a59d5cb854fc194fb222b038efbfc108",
        "dca8df1b6e26f14a84f51c7d9763ce6e");
    if(!bytes)return std::nullopt;
    return parseChineseToneData(bytes);
}
} // namespace cpp_frontend
