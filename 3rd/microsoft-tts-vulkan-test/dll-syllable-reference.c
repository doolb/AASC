// 仅在显式 npm 探针中使用；原 DLL 音节化参考不进入独立 CPU 服务。
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef uint32_t (*InitFn)(void *, uint16_t, void *, void *, uint32_t);
typedef uint32_t (*RunFn)(void *, uint16_t *, uint32_t, uint16_t *, uint32_t, uint32_t *);
typedef uint32_t (*ValidateFn)(void *, uint16_t *, uint32_t);

static unsigned char *resource(unsigned char *bytes, long size, const unsigned char *guid, uint32_t *length)
{
    unsigned char *found = NULL;
    for (long offset = 0; offset + 40 <= size; offset += 8) {
        if (memcmp(bytes + offset, guid, 32)) continue;
        uint64_t count;
        memcpy(&count, bytes + offset + 32, 8);
        if (found || count > 65536 || count > (uint64_t)(size - offset - 40)) return NULL;
        found = bytes + offset + 40;
        *length = (uint32_t)count;
    }
    return found;
}

int main(int argc, char **argv)
{
    if (argc != 3) return 2;
    HMODULE module = LoadLibraryA(argv[1]);
    if (!module) return 3;
    FILE *file = fopen(argv[2], "rb");
    if (!file || fseek(file, 0, SEEK_END)) return 4;
    long size = ftell(file);
    if (size < 40 || size > 128 * 1024 * 1024 || fseek(file, 0, SEEK_SET)) return 4;
    unsigned char *bytes = malloc((size_t)size);
    if (!bytes || fread(bytes, 1, (size_t)size, file) != (size_t)size) return 5;
    fclose(file);
    const unsigned char phoneGuid[32] = {
        0x4b,0x58,0xa5,0x29,0x6f,0x5a,0x4d,0x4d,0xbc,0x81,0x7b,0x52,0x44,0x68,0xfe,0x8c,
        0x64,0x1b,0x3f,0x15,0xac,0x81,0x2e,0x4c,0x8e,0xab,0x13,0x2a,0x1a,0xef,0x81,0xc3
    };
    const unsigned char syllableGuid[32] = {
        0x0d,0x77,0xf6,0x78,0x48,0x62,0x38,0x4b,0x9d,0x11,0xc0,0x99,0xef,0xd0,0x46,0xb1,
        0x39,0x0d,0xb4,0x7a,0x26,0x8f,0x05,0x44,0x96,0x8c,0x2a,0x84,0xea,0x60,0x87,0x9a
    };
    uint32_t phoneBytes = 0, syllableBytes = 0;
    unsigned char *phones = resource(bytes, size, phoneGuid, &phoneBytes);
    unsigned char *syllables = resource(bytes, size, syllableGuid, &syllableBytes);
    if (!phones || !syllables || phoneBytes < 8 || *(uint32_t *)phones != 52 ||
        *(uint32_t *)(phones + 4) > 1024 || 8 + *(uint32_t *)(phones + 4) * 52 != phoneBytes) return 6;
    // CPhoneme 原方法以二分查找访问原 52 字节记录；保留原 vtable 和属性判断。
    unsigned char phoneme[0x90] = {0}, segmenter[0x28] = {0};
    *(uintptr_t *)phoneme = (uintptr_t)module + 0x2ee848;
    *(uintptr_t *)(phoneme + 0x10) = (uintptr_t)(phones + 8);
    memcpy(phoneme + 0x18, phones + 4, 4);
    *(uint16_t *)(phoneme + 0x20) = 2;
    *(uintptr_t *)segmenter = (uintptr_t)module + 0x2f2f78;
    uint32_t status = ((InitFn)((uintptr_t)module + 0x19cbf0))(segmenter, 0x409, phoneme, syllables, syllableBytes);
    if (status) return 7;
    char line[16384];
    while (fgets(line, sizeof(line), stdin)) {
        uint16_t input[1537], output[3074] = {0};
        uint32_t count = 0, required = 0;
        char *token = strtok(line, ", \r\n");
        while (token && count < 1536) {
            char *end;
            unsigned long value = strtoul(token, &end, 10);
            if (*end || !value || value > 65535) return 8;
            input[count++] = (uint16_t)value;
            token = strtok(NULL, ", \r\n");
        }
        if (token || !count) return 8;
        input[count] = 0;
        uint32_t valid = ((ValidateFn)((uintptr_t)module + 0x19cd54))(segmenter, input, count);
        status = ((RunFn)((uintptr_t)module + 0x19c70c))(segmenter, input, count, output, 3074, &required);
        printf("%x %u", status, valid);
        for (uint32_t index = 0; output[index] && index < 3073; index++) printf(" %u", output[index]);
        putchar('\n'); fflush(stdout);
    }
    free(bytes);
    FreeLibrary(module);
    return 0;
}
