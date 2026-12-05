// 隔离原 DLL 词性转换参考；模型仅保留在当前进程内。
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int main(int argc, char **argv) {
    if (argc != 3) return 2;
    HMODULE module = LoadLibraryA(argv[1]);
    if (!module) return 3;
    FILE *file = fopen(argv[2], "rb");
    if (!file || fseek(file, 0, SEEK_END)) return 4;
    long size = ftell(file);
    if (size < 40 || size > 128 * 1024 * 1024 || fseek(file, 0, SEEK_SET)) return 4;
    unsigned char *bytes = malloc((size_t)size);
    if (!bytes || fread(bytes, 1, (size_t)size, file) != (size_t)size) return 4;
    fclose(file);
    const unsigned char key[32] = {
        0x3c,0xaa,0x58,0x77,0x1f,0xb0,0x9e,0x45,0x83,0x79,0x38,0x84,0x18,0x9a,0xa9,0x09,
        0x01,0x07,0x8d,0xea,0xfd,0xb3,0x46,0x42,0x98,0x36,0x25,0xc1,0x5b,0x96,0x23,0x0d
    };
    unsigned char *resource = NULL; uint32_t resourceSize = 0;
    for (long offset = 0; offset + 40 <= size; offset += 8) {
        if (memcmp(bytes + offset, key, 32)) continue;
        uint64_t length; memcpy(&length, bytes + offset + 32, 8);
        if (resource || length > 1024 * 1024 || length > (uint64_t)(size - offset - 40)) return 5;
        resource = bytes + offset + 40; resourceSize = (uint32_t)length;
    }
    if (!resource) return 5;
    typedef uint32_t (*FactoryFn)(uint16_t, int, void *, uint32_t, void *, void *, void **);
    void *transducer = NULL;
    uint32_t status = ((FactoryFn)((uintptr_t)module + 0x150230))(2052, 0, resource, resourceSize, NULL, NULL, &transducer);
    if (status || !transducer) return 6;
    uintptr_t *vtable = *(uintptr_t **)transducer;
    status = ((uint32_t (*)(void *, const wchar_t *))vtable[8])(transducer, L"Native");
    if (status) return 7;
    struct { void *transducer; } wrapper = {transducer};
    typedef uint32_t (*ConvertFn)(void *, const wchar_t *, uint32_t *);
    ConvertFn convert = (ConvertFn)((uintptr_t)module + 0x22af5c);
    for (unsigned code = 0; code <= 255; code++) {
        wchar_t input[2] = {(wchar_t)code, 0}; uint32_t result = 0xdeadbeef;
        status = convert(&wrapper, input, &result);
        if (printf("%u %u %u\n", code, status, result) < 0) return 8;
    }
    if (ferror(stdout)) return 8;
    ((void *(*)(void *, unsigned))vtable[10])(transducer, 1);
    free(bytes); FreeLibrary(module); return 0;
}
