// 隔离原CPhoneme名称转换参考；不读取授权，不参与独立运行时。
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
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

static int writeback(uintptr_t base, unsigned char *phoneme) {
    unsigned source, count, trials = 0;
    while (scanf("%u %u", &source, &count) == 2) {
        if (source > 29 || !count || count > 8192 || ++trials > 10000) return 7;
        wchar_t label[8193] = {0}; float confidence;
        for (unsigned i = 0; i < count; i++) { unsigned code; if (scanf("%x", &code) != 1 || !code || code > 65535) return 7; label[i] = (wchar_t)code; }
        if (scanf("%f", &confidence) != 1 || !(confidence >= 0 && confidence <= 1)) return 7;
        unsigned char word[0x500] = {0}, manager[0x108] = {0}, result[8] = {0}; uintptr_t runtime[9] = {0}, tagger[12] = {0};
        wchar_t *labels[1] = {label}; *(uintptr_t *)(manager + 0x80) = (uintptr_t)labels;
        tagger[1] = (uintptr_t)manager; tagger[9] = (uintptr_t)phoneme;
        memcpy(result + 4, &confidence, 4); runtime[3] = (uintptr_t)result;
        ((void *(*)(void *))(base + 0x0f9478))(word);
        uint16_t initial[2] = {**(uint16_t **)(phoneme + 0x10), 0};
        if (((int (*)(void *, uint16_t *, unsigned, unsigned))(base + 0x0fa2f0))(word, initial, source, 1) < 0) return 8;
        uint32_t status = ((uint32_t (*)(void *, void *, void *, void *))(base + 0x1a3c20))(tagger, word, word, runtime);
        const uint16_t *phones = ((uint16_t *(*)(void *))(base + 0x0fa400))(word);
        printf("{\"status\":%u,\"source\":%u,\"confidence\":%.9g,\"ids\":[", status, *(unsigned *)(word + 0x380), *(float *)(word + 0x448));
        for (unsigned i = 0; phones && phones[i] && i < 385; i++) printf("%s%u", i ? "," : "", phones[i]);
        puts("]}");
    }
    return 0;
}
int main(int argc, char **argv) {
    if (argc != 3 && argc != 4) return 2;
    HMODULE module = LoadLibraryA(argv[1]); if (!module) return 3;
    FILE *file = fopen(argv[2], "rb"); if (!file || fseek(file, 0, SEEK_END)) return 4;
    long size = ftell(file); if (size < 40 || size > 128 * 1024 * 1024 || fseek(file, 0, SEEK_SET)) return 4;
    unsigned char *bytes = malloc(size); if (!bytes || fread(bytes, 1, size, file) != (size_t)size) return 4;
    fclose(file);
    const unsigned char key[32] = {0x4b,0x58,0xa5,0x29,0x6f,0x5a,0x4d,0x4d,0xbc,0x81,0x7b,0x52,0x44,0x68,0xfe,0x8c,0x64,0x1b,0x3f,0x15,0xac,0x81,0x2e,0x4c,0x8e,0xab,0x13,0x2a,0x1a,0xef,0x81,0xc3};
    uint32_t length = 0; unsigned char *phones = resource(bytes, size, key, &length);
    if (!phones || length < 8 || *(uint32_t *)phones != 52 || *(uint32_t *)(phones + 4) > 1024 || 8 + *(uint32_t *)(phones + 4) * 52 != length) return 5;
    unsigned char phoneme[0x90] = {0}; *(uintptr_t *)phoneme = (uintptr_t)module + 0x2ee848;
    *(uintptr_t *)(phoneme + 0x10) = (uintptr_t)(phones + 8); memcpy(phoneme + 0x18, phones + 4, 4);
    if (argc == 4 && strcmp(argv[3], "writeback") == 0) return writeback((uintptr_t)module, phoneme);
    unsigned capacity, count, trials = 0;
    while (scanf("%u %u", &capacity, &count) == 2) {
        if (!capacity || capacity > 4096 || count > 65536 || ++trials > 10000) return 6;
        wchar_t text[65537] = {0}; uint16_t output[4096];
        for (unsigned i = 0; i < 4096; i++) output[i] = 0x7777;
        for (unsigned i = 0; i < count; i++) { unsigned code; if (scanf("%x", &code) != 1 || !code || code > 65535) return 6; text[i] = (wchar_t)code; }
        uint32_t status = ((uint32_t (*)(void *, wchar_t *, uint16_t *, unsigned))((uintptr_t)module + 0x0dee10))(phoneme, text, output, capacity);
        printf("{\"status\":%u,\"ids\":[", status);
        unsigned at = 0;
        while (at < capacity && output[at] && output[at] != 0x7777) { printf("%s%u", at ? "," : "", output[at]); at++; }
        printf("],\"terminated\":%s}\n", at < capacity && !output[at] ? "true" : "false");
    }
    free(bytes); return 0;
}
