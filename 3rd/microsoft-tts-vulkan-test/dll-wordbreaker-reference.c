// 显式隔离的原分词参考：只装载分词网络，不调用声学模型、授权或生产 HTTP。
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef uint32_t (*LoadFn)(void *, void *, void *, uint32_t, uint16_t);
typedef uint32_t (*RunFn)(void *, wchar_t *, uint32_t, void *);
typedef uint32_t (*ClassFn)(void *, uint16_t, uint16_t);
typedef void (*FreeFn)(void *);
static int firstWord;

static uint32_t appendWord(void *unused, wchar_t *value, uint32_t count, uint32_t a, uint32_t b)
{
    (void)unused; (void)a; (void)b;
    if (!firstWord) putchar(',');
    firstWord = 0;
    putchar('[');
    for (uint32_t index = 0; index < count; index++) printf("%s%u", index ? "," : "", (unsigned)value[index]);
    putchar(']');
    return 0;
}

int main(int argc, char **argv)
{
    if (argc != 3 && argc != 4) return 2;
    HMODULE module = LoadLibraryA(argv[1]);
    if (!module) return 3;
    if (argc == 4) {
        if (strcmp(argv[3], "classes")) return 2;
        for (uint32_t code = 0; code < 65536; code++) putchar('0' + ((ClassFn)((uintptr_t)module + 0x254894))(NULL, (uint16_t)code, 0x804));
        return 0;
    }
    FILE *file = fopen(argv[2], "rb");
    if (!file || fseek(file, 0, SEEK_END)) return 4;
    long size = ftell(file);
    if (size < 40 || size > 128 * 1024 * 1024 || fseek(file, 0, SEEK_SET)) return 4;
    unsigned char *bytes = malloc((size_t)size);
    if (!bytes || fread(bytes, 1, (size_t)size, file) != (size_t)size) return 5;
    fclose(file);
    const unsigned char guid[16] = {0xd9,0x10,0x90,0x00,0xcf,0x9a,0x88,0x4a,0x82,0x30,0x7d,0xc3,0x50,0xc7,0x79,0x4d};
    unsigned char *resource = NULL;
    uint64_t resourceBytes = 0;
    for (long offset = 0; offset + 40 <= size; offset += 8) {
        if (memcmp(bytes + offset, guid, 16) || memcmp(bytes + offset + 16, guid, 16)) continue;
        memcpy(&resourceBytes, bytes + offset + 32, 8);
        if (resource || resourceBytes < 24 || resourceBytes > 8 * 1024 * 1024 || resourceBytes > (uint64_t)(size - offset - 40)) return 6;
        resource = bytes + offset + 40;
    }
    if (!resource || *(uint32_t *)resource != 24 || *(uint32_t *)(resource + 8) >= resourceBytes) return 6;
    // 按原装载器构造 CMLP 和 CBlstmWordBreaker；所有计算与词界后处理仍由原函数完成。
    uint64_t network[8] = {0};
    unsigned char state[40] = {0}, object[0x38] = {0};
    network[0] = (uintptr_t)module + 0x2f3260;
    uint32_t status = ((LoadFn)((uintptr_t)module + 0x2085c0))(network, state, resource + 24, 0, 20);
    if (status) return 7;
    *(uintptr_t *)object = (uintptr_t)module + 0x2fa310;
    *(uint32_t *)(object + 8) = 1;
    *(uint16_t *)(object + 12) = 0x804;
    *(uintptr_t *)(object + 16) = (uintptr_t)network;
    *(uint32_t *)(object + 24) = 4;
    *(uint32_t *)(object + 28) = 20;
    *(uint32_t *)(object + 32) = 20;
    *(uintptr_t *)(object + 40) = (uintptr_t)(resource + *(uint32_t *)(resource + 8));
    memcpy(object + 48, resource + 12, 8);
    char line[8192];
    while (fgets(line, sizeof(line), stdin)) {
        line[strcspn(line, "\r\n")] = 0;
        wchar_t input[1025];
        if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, line, -1, input, 1025) || !input[0]) return 8;
        uint64_t output[4] = {0};
        status = ((RunFn)((uintptr_t)module + 0x22f1c0))(object, input, (uint32_t)wcslen(input), output);
        if (output[1] > 1024) return 9;
        printf("{\"status\":%u,\"labels\":[", status);
        uint32_t *labels = (void *)output[0];
        for (size_t index = 0; index < output[1]; index++) printf("%s%u", index ? "," : "", labels[index]);
        printf("],\"words\":[");
        uintptr_t vtable[] = {(uintptr_t)appendWord}, collector[] = {(uintptr_t)vtable};
        firstWord = 1;
        ((RunFn)((uintptr_t)module + 0x2543e0))(object, input, (uint32_t)wcslen(input), collector);
        puts("]}"); fflush(stdout);
        if (output[0]) ((FreeFn)((uintptr_t)module + 0x2d9ffc))((void *)output[0]);
    }
    // 原模型及线程池对象只在这个进程内存在，退出时回收，避免跨 CRT 释放。
    return 0;
}
