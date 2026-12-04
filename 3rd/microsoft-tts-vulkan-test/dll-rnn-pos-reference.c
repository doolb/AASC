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
// 只观察原选择器提交给音素转换器的名称；不伪造原RNN数值或阈值判断。
static int copyPhones(void *self, const wchar_t *input, wchar_t *output, unsigned capacity) {
    (void)self; if (!input || wcslen(input) >= capacity) return (int)0x80070057;
    wcscpy(output, input); return 0;
}
static int readWord(wchar_t *output) {
    unsigned length; if (scanf("%u", &length) != 1 || !length || length > 512) return 0;
    for (unsigned index = 0; index < length; index++) {
        unsigned code; if (scanf("%u", &code) != 1 || !code || code > 65535) return 0;
        output[index] = (wchar_t)code;
    }
    output[length] = 0; return 1;
}
int main(int argc, char **argv) {
    if (argc != 4) return 2;
    HMODULE module = LoadLibraryA(argv[1]); if (!module) return 3;
    FILE *file = fopen(argv[2], "rb"); if (!file || fseek(file, 0, SEEK_END)) return 4;
    long size = ftell(file); if (size < 40 || size > 128 * 1024 * 1024 || fseek(file, 0, SEEK_SET)) return 4;
    unsigned char *bytes = malloc(size); if (!bytes || fread(bytes, 1, size, file) != (size_t)size) return 4;
    fclose(file);
    const int chinese = strncmp(argv[3], "zh-", 3) == 0;
    const char *mode = chinese ? argv[3] + 3 : argv[3];
    unsigned char key[32] = {0x23,0xb9,0x35,0x32,0xb6,0xc8,0xed,0x47,0xaf,0x97,0x8f,0x76,0x39,0x24,0xdb,0x13,0x44,0x27,0x85,0xb8,0x88,0x97,0xeb,0x49,0xb8,0x08,0x2e,0x73,0x34,0xae,0x78,0x84};
    if (chinese) {
        const unsigned char zhKey[32] = {0x86,0x1f,0xe0,0x6d,0xa8,0x0d,0x23,0x4a,0x83,0x0b,0x37,0x30,0xf0,0x32,0x51,0x98,0x2b,0x82,0x89,0xed,0x98,0x2d,0xe9,0x4c,0xb1,0xe7,0x86,0x80,0x9e,0x76,0xe2,0x76};
        memcpy(key, zhKey, sizeof(key));
    }
    unsigned char *resource = NULL; uint64_t resourceSize = 0;
    for (long offset = 0; offset + 40 <= size; offset += 8) {
        if (memcmp(bytes + offset, key, 32)) continue;
        if (resource) return 5;
        memcpy(&resourceSize, bytes + offset + 32, 8);
        if (resourceSize > 16 * 1024 * 1024 || resourceSize > (uint64_t)(size - offset - 40)) return 5;
        resource = bytes + offset + 40;
    }
    if (!resource) return 5;
    if (chinese && strcmp(mode, "select") == 0) {
        unsigned char tagger[0x80] = {0}; *(uintptr_t *)(tagger + 8) = (uintptr_t)module + 0x2efc20;
        unsigned count = *(unsigned *)(resource + 4); if (count > 256) return 14;
        unsigned strings = 8 + count * 8;
        for (unsigned index = 0; index < count; index++) {
            unsigned offset = *(unsigned *)(resource + 8 + count * 4 + index * 4);
            if (strings + offset >= resourceSize) return 14;
            int status = ((int (*)(void *, const wchar_t *, float))((uintptr_t)module + 0x12d9b4))(
                tagger + 8, (const wchar_t *)(resource + strings + offset), *(float *)(resource + 8 + index * 4));
            if (status < 0) return 14;
        }
        uintptr_t converterVt[31] = {0}; converterVt[30] = (uintptr_t)copyPhones;
        uintptr_t converter = (uintptr_t)converterVt; *(uintptr_t *)(tagger + 0x30) = (uintptr_t)&converter;
        wchar_t word[513], label[513], output[384];
        while (readWord(word)) {
            float probability; if (!readWord(label) || scanf("%f", &probability) != 1) return 15;
            uintptr_t prediction[5] = {0, (uintptr_t)label, 0, 0, wcslen(label)};
            int changed = 0; output[0] = 0;
            int status = ((int (*)(void *, const wchar_t *, wchar_t *, unsigned, int *, void *, float))((uintptr_t)module + 0x12d2e0))(
                tagger, word, output, 0, &changed, prediction, probability);
            printf("{\"status\":%u,\"changed\":%d,\"phonesHex\":", (unsigned)status, changed); text(output); puts("}");
        }
        return 0;
    }
    if (chinese) {
        unsigned offset = *(unsigned *)resource;
        if (offset >= resourceSize || resourceSize - offset < 128) return 5;
        resource += offset; resourceSize -= offset;
    }
    unsigned char model[0x88] = {0};
    *(uintptr_t *)model = (uintptr_t)module + 0x2f9100;
    *(uintptr_t *)(model + 0x18) = (uintptr_t)module + 0x2f9120;
    uint64_t used = 0;
    uint32_t status = ((uint32_t (*)(void *, void *, uint64_t, uint64_t *))((uintptr_t)module + 0x208ea0))(model + 0x18, resource, resourceSize, &used);
    if (status) return 6;
    unsigned char *vocab = *(unsigned char **)(model + 0x48), *labels = *(unsigned char **)(model + 0x40);
    unsigned count = *(unsigned *)(vocab + 8), labelCount = *(unsigned *)(labels + 8);
    if (count > 1000000 || labelCount > 256) return 7;
    if (strcmp(mode, "vocabulary") == 0) {
        for (unsigned index = 0; index < count; index++) {
            wchar_t word[514] = {0};
            if (!((void *(*)(void *, unsigned, wchar_t *))((uintptr_t)module + 0x119d80))(*(void **)(vocab + 0x20), index, word)) return 8;
            printf("{\"wordHex\":"); text(word);
            uint64_t id = ((uint64_t (*)(void *, wchar_t *))((uintptr_t)module + 0x238140))(vocab, word);
            printf(",\"id\":%llu}\n", (unsigned long long)id);
        }
        return 0;
    }
    if (strcmp(mode, "lower") == 0) {
        HMODULE crt = LoadLibraryA("ucrtbase.dll");
        unsigned short (*lower)(unsigned short) = crt ? (void *)GetProcAddress(crt, "towlower") : NULL;
        if (!lower) return 12;
        for (unsigned code = 0; code < 65536; code++) printf("%04x", lower(code));
        putchar('\n'); return 0;
    }
    if (strcmp(mode, "predict") != 0) return 2;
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
        if (chinese) {
            unsigned char *element = **(unsigned char ***)(model + 0x58);
            unsigned char *dataVector = *(unsigned char **)(element + 0x18);
            unsigned *values = *(unsigned **)(dataVector + 0x10);
            for (unsigned frame = 0; frame < frames; frame++) {
                uint64_t matched = 0;
                int rank = ((int (*)(void *, const wchar_t *, uint64_t, uint64_t *))((uintptr_t)module + 0x119cac))(
                    *(void **)(element + 0x10), words[frame], 0x7fffffff, &matched);
                if (rank < 0 || matched != wcslen(words[frame])) rank = *(int *)(element + 0x30);
                if (rank < 0 || (unsigned)rank >= *(unsigned *)(dataVector + 8)) return 13;
                unsigned char *entry = calloc(1, 16); if (!entry) return 10;
                *(uint64_t *)entry = values[rank]; *(float *)(entry + 8) = 1;
                ((Vector *)aux)[frame] = vector(entry, 16);
            }
        }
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
        printf("],\"confidence\":[");
        for (unsigned frame = 0; frame < frames; frame++) printf("%s%.9g", frame ? "," : "", probabilities[frame]);
        printf("],\"scores\":[");
        for (unsigned frame = 0; frame < frames; frame++) {
            printf("%s[", frame ? "," : "");
            for (unsigned label = 0; label < labelCount; label++) printf("%s%.9g", label ? "," : "", ((float *)scores)[frame * ((labelCount + 3) & ~3) + label]);
            printf("]");
        }
        printf("]}\n");
        for (unsigned index = 1; index < frames - 1; index++) free(words[index]);
        if (chinese) for (unsigned frame = 0; frame < frames; frame++) free(((Vector *)aux)[frame].begin);
        free(words); free(predicted); free(probabilities); free(aux); free(scores);
    }
    return 0;
}
