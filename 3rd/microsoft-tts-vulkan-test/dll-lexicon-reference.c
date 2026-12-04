// 隔离 Wine 验证原 CCompAttribLex 的哈希、Huffman 及记录顺序，不读取授权。
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef int (*LoadFn)(void *, int, void **);
typedef int (*StringFn)(void *, uint32_t *, uint32_t, wchar_t *);
typedef int (*SymbolFn)(void *, uint32_t *, uint16_t *);
typedef void (*LookupFn)(void *, wchar_t *, uint32_t *, int);

static HMODULE module;
static unsigned char *object, *resource;
static StringFn readString;
static SymbolFn readSymbol;
static uint32_t u32(const unsigned char *bytes) { uint32_t value; memcpy(&value, bytes, 4); return value; }
static void codes(const wchar_t *text) {
    printf("[");
    for (size_t index = 0; text[index]; index++) printf(index ? ",%u" : "%u", (unsigned int)text[index]);
    printf("]");
}
static int query(wchar_t *word) {
    wchar_t folded[128];
    wcscpy(folded, word);
    ((void (*)(wchar_t *))((uintptr_t)module + 0x053f30))(folded);
    uint32_t position = 0;
    ((LookupFn)((uintptr_t)module + 0x206d88))(object, folded, &position, 0);
    printf("{\"word\":"); codes(word); printf(",\"records\":");
    if (!position) { printf("null}\n"); return 0; }
    printf("[");
    for (int record = 0; record < 512; record++) {
        uint32_t tag = 0;
        for (int bit = 0; bit < 4; bit++, position++) {
            uint32_t value = u32(resource + u32(resource + 0x90) + (position >> 5) * 4);
            tag |= ((value >> (position & 31)) & 1) << bit;
        }
        uint32_t kind = tag & 7;
        printf(record ? ",{\"kind\":%u,\"value\":" : "{\"kind\":%u,\"value\":", kind);
        void *table = NULL;
        memcpy(&table, object + (kind == 1 ? 0xb0 : kind == 2 ? 0xb8 : 0xc0), sizeof(table));
        if (kind == 2) {
            uint16_t value;
            if (readSymbol(table, &position, &value) < 0) return 10;
            printf("%u", value);
        } else {
            wchar_t value[385] = {0};
            if ((kind != 1 && kind != 3) || readString(table, &position, 385, value) < 0) return 10;
            codes(value);
        }
        printf("}");
        if (tag & 8) { printf("]}\n"); return 0; }
    }
    return 11;
}
int main(int argc, char **argv) {
    if (argc != 3) return 2;
    module = LoadLibraryA(argv[1]);
    if (!module) return 3;
    FILE *file = fopen(argv[2], "rb");
    if (!file || fseek(file, 0, SEEK_END)) return 4;
    long size = ftell(file);
    if (size < 40 || size > 128 * 1024 * 1024 || fseek(file, 0, SEEK_SET)) return 4;
    unsigned char *bytes = malloc((size_t)size);
    if (!bytes || fread(bytes, 1, (size_t)size, file) != (size_t)size) return 5;
    fclose(file);
    const unsigned char guid[32] = {
        0x46,0x1f,0xd7,0x7b,0xb1,0xe7,0x64,0x45,0xad,0xee,0x81,0x35,0x48,0x18,0xa3,0x03,
        0x02,0x9c,0xa9,0xf9,0x90,0x65,0x86,0x45,0x9e,0xb4,0x45,0x76,0x90,0xc1,0xa3,0xc4
    };
    for (long offset = 0; offset + 40 <= size; offset += 8) {
        if (memcmp(bytes + offset, guid, 32)) continue;
        uint64_t length; memcpy(&length, bytes + offset + 32, 8);
        if (resource || length > 32 * 1024 * 1024 || length > (uint64_t)(size - offset - 40)) return 6;
        resource = bytes + offset + 40;
        if (((LoadFn)((uintptr_t)module + 0x207e08))(resource, (int)length, (void **)&object) < 0) return 6;
    }
    if (!object) return 6;
    readString = (StringFn)((uintptr_t)module + 0x23509c);
    readSymbol = (SymbolFn)((uintptr_t)module + 0x234fbc);
    char line[512];
    while (fgets(line, sizeof(line), stdin)) {
        line[strcspn(line, "\r\n")] = 0;
        wchar_t word[128];
        if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, line, -1, word, 128)) return 7;
        int status = query(word); if (status) return status;
    }
    // 从原哈希槽抽取词条，单词解码由原函数完成，再核对独立查询的全部候选与属性。
    uint32_t seed = 0x20261204, slots = u32(resource + 0x40), width = u32(resource + 0x44);
    void *wordTable = NULL; memcpy(&wordTable, object + 0xa8, sizeof(wordTable));
    for (int trial = 0; trial < 4096; trial++) {
        seed ^= seed << 13; seed ^= seed >> 17; seed ^= seed << 5;
        uint32_t slot = seed % slots, position = 0;
        for (uint32_t index = 0; index < width; index++) {
            uint32_t at = slot * width + index;
            position = (position << 1) | ((resource[u32(resource + 0x3c) + (at >> 3)] >> (7 - (at & 7))) & 1);
        }
        if (position == ((1u << width) - 1)) continue;
        wchar_t word[128] = {0};
        if (readString(wordTable, &position, 128, word) < 0 || !word[0]) return 8;
        int status = query(word); if (status) return status;
    }
    // 由进程退出回收原 DLL 分配，不跨运行库堆释放内部对象。
    FreeLibrary(module); free(bytes);
    return 0;
}
