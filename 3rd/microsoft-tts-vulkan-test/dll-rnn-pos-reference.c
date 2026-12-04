// 显式隔离RNN参考；原语言资源仅在本机进程内装载，输出不进入运行时。
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
typedef struct { void *begin, *end, *capacity; } Vector;
static Vector vector(void *data, size_t bytes) { Vector value = {data, (char *)data + bytes, (char *)data + bytes}; return value; }
static void text(const wchar_t *word) {
    putchar('"'); for (unsigned i = 0; word && word[i] && i < 1024; i++) printf("%04x", word[i]); putchar('"');
}
int main(int argc, char **argv) {
    if (argc != 4) return 2;
    HMODULE module = LoadLibraryA(argv[1]); if (!module) return 3;
    FILE *file = fopen(argv[2], "rb"); if (!file || fseek(file, 0, SEEK_END)) return 4;
    long size = ftell(file); if (size < 40 || size > 128 * 1024 * 1024 || fseek(file, 0, SEEK_SET)) return 4;
    unsigned char *bytes = malloc(size); if (!bytes || fread(bytes, 1, size, file) != (size_t)size) return 4;
    fclose(file);
    const unsigned char key[32] = {0x23,0xb9,0x35,0x32,0xb6,0xc8,0xed,0x47,0xaf,0x97,0x8f,0x76,0x39,0x24,0xdb,0x13,0x44,0x27,0x85,0xb8,0x88,0x97,0xeb,0x49,0xb8,0x08,0x2e,0x73,0x34,0xae,0x78,0x84};
    unsigned char *resource = NULL; uint64_t resourceSize = 0;
    for (long offset = 0; offset + 40 <= size; offset += 8) {
        if (memcmp(bytes + offset, key, 32)) continue;
        if (resource) return 5;
        memcpy(&resourceSize, bytes + offset + 32, 8);
        if (resourceSize > 16 * 1024 * 1024 || resourceSize > (uint64_t)(size - offset - 40)) return 5;
        resource = bytes + offset + 40;
    }
    if (!resource) return 5;
    unsigned char model[0x88] = {0};
    *(uintptr_t *)model = (uintptr_t)module + 0x2f9100;
    *(uintptr_t *)(model + 0x18) = (uintptr_t)module + 0x2f9120;
    uint64_t used = 0;
    uint32_t status = ((uint32_t (*)(void *, void *, uint64_t, uint64_t *))((uintptr_t)module + 0x208ea0))(model + 0x18, resource, resourceSize, &used);
    if (status) return 6;
    unsigned char *vocab = *(unsigned char **)(model + 0x48), *labels = *(unsigned char **)(model + 0x40);
    unsigned count = *(unsigned *)(vocab + 8), labelCount = *(unsigned *)(labels + 8);
    if (count > 1000000 || labelCount > 256) return 7;
    if (strcmp(argv[3], "vocabulary") == 0) {
        for (unsigned index = 0; index < count; index++) {
            wchar_t word[514] = {0};
            if (!((void *(*)(void *, unsigned, wchar_t *))((uintptr_t)module + 0x119d80))(*(void **)(vocab + 0x20), index, word)) return 8;
            printf("{\"wordHex\":"); text(word);
            uint64_t id = ((uint64_t (*)(void *, wchar_t *))((uintptr_t)module + 0x238140))(vocab, word);
            printf(",\"id\":%llu}\n", (unsigned long long)id);
        }
        return 0;
    }
    if (strcmp(argv[3], "lower") == 0) {
        HMODULE crt = LoadLibraryA("ucrtbase.dll");
        unsigned short (*lower)(unsigned short) = crt ? (void *)GetProcAddress(crt, "towlower") : NULL;
        if (!lower) return 12;
        for (unsigned code = 0; code < 65536; code++) printf("%04x", lower(code));
        putchar('\n'); return 0;
    }
    if (strcmp(argv[3], "predict") != 0) return 2;
    uintptr_t decoder[4] = {(uintptr_t)module + 0x2fa9a8, *(uintptr_t *)(model + 0x38), *(uintptr_t *)(model + 0x50), (uintptr_t)vocab};
    unsigned wordCount, cases = 0;
    while (scanf("%u", &wordCount) == 1) {
        if (!wordCount || wordCount > 4096 || ++cases > 2048) return 9;
        unsigned frames = wordCount + 2;
        wchar_t **words = calloc(frames, sizeof(void *)); if (!words) return 10;
        words[0] = L"<s>"; words[frames - 1] = L"</s>";
        for (unsigned index = 0; index < wordCount; index++) {
            unsigned length; if (scanf("%u", &length) != 1 || !length || length > 512) return 9;
            words[index + 1] = calloc(length + 1, 2); if (!words[index + 1]) return 10;
            for (unsigned at = 0; at < length; at++) {
                unsigned code; if (scanf("%u", &code) != 1 || !code || code > 65535) return 9;
                words[index + 1][at] = code;
            }
        }
        uint64_t *predicted = calloc(frames, 8); float *probabilities = calloc(frames, 4);
        void *aux = calloc(frames, 24), *scores = calloc(frames * ((labelCount + 3) & ~3), 4);
        if (!predicted || !probabilities || !aux || !scores) return 10;
        Vector input = vector(words, frames * sizeof(void *)), auxiliary = vector(aux, frames * 24), empty = {0};
        Vector output = vector(predicted, frames * 8), confidence = vector(probabilities, frames * 4);
        uintptr_t matrix[5] = {1, frames, labelCount, (labelCount + 3) & ~3, (uintptr_t)scores};
        ((void (*)(void *, void *, void *, void *, void *, void *, void *))((uintptr_t)module + 0x239c5c))(decoder, &input, &auxiliary, &empty, &output, &confidence, matrix);
        printf("{\"labels\":[");
        for (unsigned index = 1; index < frames - 1; index++) {
            if (predicted[index] >= labelCount) return 11;
            unsigned offset = *(unsigned *)(*(unsigned char **)labels + predicted[index] * 8);
            if (index > 1) putchar(',');
            text((wchar_t *)(*(unsigned char **)(labels + 16) + offset));
        }
        printf("],\"scores\":[");
        for (unsigned frame = 0; frame < frames; frame++) {
            printf("%s[", frame ? "," : "");
            for (unsigned label = 0; label < labelCount; label++) printf("%s%.9g", label ? "," : "", ((float *)scores)[frame * ((labelCount + 3) & ~3) + label]);
            printf("]");
        }
        printf("]}\n");
        for (unsigned index = 1; index < frames - 1; index++) free(words[index]);
        free(words); free(predicted); free(probabilities); free(aux); free(scores);
    }
    return 0;
}
