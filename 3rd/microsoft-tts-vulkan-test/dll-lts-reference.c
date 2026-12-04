// 仅供隔离 Wine 对照英语 LTS，不初始化声学模型，也不读取或调用授权接口。
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef void *(*LoadFn)(void *, uint32_t);
typedef uint64_t (*RunFn)(void *, wchar_t *, wchar_t *, uint32_t);

int main(int argc, char **argv)
{
    // npm 包装器先检查已分析的 DLL 哈希；资源 GUID 来自该 DLL 的装载调用。
    if (argc != 3) return 2;
    HMODULE module = LoadLibraryA(argv[1]);
    if (!module) return 3;
    FILE *file = fopen(argv[2], "rb");
    if (!file) return 4;
    if (fseek(file, 0, SEEK_END)) return 4;
    long size = ftell(file);
    if (size < 40 || size > 128 * 1024 * 1024 || fseek(file, 0, SEEK_SET)) return 4;
    unsigned char *bytes = malloc((size_t)size);
    if (!bytes || fread(bytes, 1, (size_t)size, file) != (size_t)size) return 5;
    fclose(file);
    const unsigned char guid[32] = {
        0xcf,0xef,0x4a,0xac,0x8c,0x6d,0xb1,0x48,0xaf,0x0e,0xbe,0xb0,0xe6,0x40,0xba,0xe7,
        0xec,0x25,0x83,0xd1,0xa8,0xf0,0x06,0x48,0x8c,0x66,0x2e,0xc2,0x2a,0x47,0x52,0xda
    };
    void *model = NULL;
    for (long offset = 0; offset + 40 <= size; offset += 8) {
        if (memcmp(bytes + offset, guid, sizeof(guid))) continue;
        uint64_t length;
        memcpy(&length, bytes + offset + 32, sizeof(length));
        if (model || length > 4 * 1024 * 1024 || length > (uint64_t)(size - offset - 40)) return 6;
        model = ((LoadFn)((uintptr_t)module + 0x203e68))(bytes + offset + 40, (uint32_t)length);
        if (!model) return 6;
    }
    if (!model) return 6;
    // CLTSLexiconCART 的已确认字段：+0x20 为模型，+0x28 为预测选项（默认零）。
    unsigned char object[0x30] = {0};
    memcpy(object + 0x20, &model, sizeof(model));
    char line[512];
    while (fgets(line, sizeof(line), stdin)) {
        line[strcspn(line, "\r\n")] = 0;
        wchar_t input[128], output[4096] = {0};
        if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, line, -1, input, 128)) return 7;
        uint64_t result = ((RunFn)((uintptr_t)module + 0x19f3c0))(object, input, output, 4096);
        char text[16384];
        if (!WideCharToMultiByte(CP_UTF8, 0, output, -1, text, sizeof(text), NULL, NULL)) return 8;
        printf("%llx\t%s\n", (unsigned long long)result, text);
        fflush(stdout);
    }
    // 系统在退出时回收原函数的全部分配，避免跨 DLL 使用另一套堆释放资源。
    FreeLibrary(module);
    free(bytes);
    return 0;
}
