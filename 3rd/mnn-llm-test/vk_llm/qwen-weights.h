#pragma once
#include <cstdint>
#include <string>
#ifdef _WIN32
#include <windows.h>
#else
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

// 映射成功后可关闭文件句柄，模型持有视图直到卸载，避免复制整份权重。
namespace qwen_weights {
inline uint8_t* map(const std::string& path, size_t& size) {
#ifdef _WIN32
    HANDLE file = CreateFileA(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (file == INVALID_HANDLE_VALUE) return nullptr;
    LARGE_INTEGER length{};
    HANDLE mapping = GetFileSizeEx(file, &length) && length.QuadPart > 0
        ? CreateFileMappingW(file, nullptr, PAGE_READONLY, 0, 0, nullptr) : nullptr;
    CloseHandle(file);
    if (!mapping) return nullptr;
    size = static_cast<size_t>(length.QuadPart);
    void* view = MapViewOfFile(mapping, FILE_MAP_READ, 0, 0, 0);
    CloseHandle(mapping);
#else
    int file = ::open(path.c_str(), O_RDONLY);
    if (file < 0) return nullptr;
    struct stat st{};
    void* view = MAP_FAILED;
    if (fstat(file, &st) == 0 && st.st_size > 0) {
        size = static_cast<size_t>(st.st_size);
        view = mmap(nullptr, size, PROT_READ, MAP_PRIVATE, file, 0);
    }
    ::close(file);
    if (view == MAP_FAILED) return nullptr;
#endif
    return static_cast<uint8_t*>(view);
}
inline void release(const uint8_t* view, size_t size) {
    if (!view) return;
#ifdef _WIN32
    UnmapViewOfFile(view);
#else
    munmap(const_cast<uint8_t*>(view), size);
#endif
}
}
