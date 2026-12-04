// 隔离核对原属性解码和词性父链；原资源仅在当前参考进程内读取。
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
static uint32_t u32(const unsigned char *p) { uint32_t value; memcpy(&value, p, 4); return value; }
static unsigned char *resource(unsigned char *bytes, long size, const unsigned char *key, uint32_t *length) {
    unsigned char *found = NULL;
    for (long offset = 0; offset + 40 <= size; offset += 8) {
        if (memcmp(bytes + offset, key, 32)) continue;
        uint64_t count; memcpy(&count, bytes + offset + 32, 8);
        if (found || count > 32 * 1024 * 1024 || count > (uint64_t)(size - offset - 40)) return NULL;
        found = bytes + offset + 40; *length = (uint32_t)count;
    }
    return found;
}
static void printText(const wchar_t *text) {
    putchar('"');
    if (text) for (unsigned i = 0; text[i] && i < 1024; i++) printf("%04x", (unsigned)text[i]);
    putchar('"');
}
typedef struct Token {
    wchar_t *word;
    uint16_t tag, pad;
    uint32_t kind;
    uint16_t *candidates;
    uint64_t count;
    unsigned char reserved[16];
    uint16_t *variants;
    uint64_t variantCount;
    unsigned char reserved2[16];
    struct Token *next;
} Token;
static uint16_t *readIds(unsigned maximum, uint64_t *count) {
    unsigned size;
    if (scanf("%u", &size) != 1 || size > maximum) return NULL;
    uint16_t *values = calloc(size + 1, 2); if (!values) return NULL;
    for (unsigned i = 0; i < size; i++) {
        unsigned value; if (scanf("%u", &value) != 1 || value > 65535) { free(values); return NULL; }
        values[i] = value;
    }
    *count = size; return values;
}
int main(int argc, char **argv) {
    if (argc != 3 && argc != 4) return 2;
    int rnn = argc == 4 && strcmp(argv[3], "rnn-words") == 0;
    int words = rnn || (argc == 4 && strcmp(argv[3], "words") == 0);
    int tagging = words || (argc == 4 && strcmp(argv[3], "tag") == 0);
    int pronunciations = argc == 4 && strcmp(argv[3], "pronunciations") == 0;
    int candidates = pronunciations || (argc == 4 && strcmp(argv[3], "candidates") == 0);
    HMODULE module = LoadLibraryA(argv[1]); if (!module) return 3;
    HMODULE ole = LoadLibraryA("ole32.dll");
    void (*releasePhones)(void *) = ole ? (void (*)(void *))(uintptr_t)GetProcAddress(ole, "CoTaskMemFree") : NULL;
    if (!releasePhones) return 3;
    FILE *file = fopen(argv[2], "rb");
    if (!file || fseek(file, 0, SEEK_END)) return 4;
    long size = ftell(file);
    if (size < 40 || size > 128 * 1024 * 1024 || fseek(file, 0, SEEK_SET)) return 4;
    unsigned char *bytes = malloc(size);
    if (!bytes || fread(bytes, 1, size, file) != (size_t)size) return 4;
    fclose(file);
    const unsigned char lexKey[32] = {0x46,0x1f,0xd7,0x7b,0xb1,0xe7,0x64,0x45,0xad,0xee,0x81,0x35,0x48,0x18,0xa3,0x03,0x02,0x9c,0xa9,0xf9,0x90,0x65,0x86,0x45,0x9e,0xb4,0x45,0x76,0x90,0xc1,0xa3,0xc4};
    const unsigned char baseKey[32] = {0xd1,0xd1,0x1f,0xf8,0xec,0x6f,0x0d,0x4e,0x88,0x93,0xf4,0xb9,0x41,0x52,0xd5,0xb0,0xb2,0x48,0x13,0xed,0x15,0xfa,0xea,0x49,0x99,0x14,0xb2,0x63,0x33,0x24,0xee,0x48};
    uint32_t lexSize = 0, baseSize = 0;
    unsigned char *lex = resource(bytes, size, lexKey, &lexSize), *bases = resource(bytes, size, baseKey, &baseSize);
    if (!lex || lexSize < 0xa4 || !bases || baseSize < 4 || u32(bases) > 4096 || baseSize != 4 + u32(bases) * 2) return 5;
    void *object = NULL;
    if (((int (*)(void *, int, void **))((uintptr_t)module + 0x207e08))(lex, lexSize, &object) < 0 || !object) return 6;
    void *table = NULL; uint32_t tableSize = 0;
    if (((int (*)(void *, void **, uint32_t *))((uintptr_t)module + 0x2067a0))(object, &table, &tableSize) < 0 || !table || tableSize % 10 || tableSize / 10 > 4096) return 7;
    unsigned char manager[0x70] = {0};
    *(void **)(manager + 8) = object; *(void **)(manager + 0x10) = table;
    *(uint32_t *)(manager + 0x18) = tableSize / 10;
    *(uint32_t *)(manager + 0x28) = u32(bases); *(void **)(manager + 0x30) = bases + 4;
    unsigned char *definitions = calloc(tableSize / 10, 24);
    if (!definitions) return 9;
    uint64_t definitionCount = 0; uint16_t defaultTag = 65535;
    for (unsigned i = 0; i < tableSize / 10; i++) {
        wchar_t *name = NULL;
        if (((int (*)(void *, uint16_t, wchar_t **))((uintptr_t)module + 0x206770))(object, i, &name) < 0) return 8;
        unsigned char definition[24] = {0};
        uint32_t status = ((uint32_t (*)(void *, uint16_t, void *))((uintptr_t)module + 0x1a3770))(manager, i, definition);
        if (!status) {
            memcpy(definitions + definitionCount++ * 24, definition, 24);
            if (name && wcscmp(name, L"unknown") == 0) defaultTag = i;
        }
        if (!tagging && !candidates) {
            printf("{\"id\":%u,\"nameHex\":", i); printText(name);
            printf(",\"status\":%u,\"base\":%u,\"category\":%u,\"hasBase\":%s}\n", status,
                *(uint16_t *)(definition + 2), u32(definition + 16), u32(definition + 20) ? "true" : "false");
        }
    }
    if (tagging || candidates) {
        const unsigned char ruleKey[32] = {0x48,0x18,0xb7,0x0c,0x46,0xb7,0xa8,0x4f,0xb7,0xe2,0x46,0x71,0xbc,0xdd,0xb4,0x83,0xe3,0x32,0x70,0x82,0xb8,0x78,0x8e,0x45,0xb9,0x32,0x0a,0x21,0x63,0xf4,0x83,0x59};
        uint32_t ruleSize = 0;
        unsigned char *rules = resource(bytes, size, ruleKey, &ruleSize);
        if (!rules || defaultTag == 65535) return 10;
        uint32_t contextOffset = 0; const unsigned char zero[12] = {0};
        while (contextOffset + 12 <= ruleSize && memcmp(rules + contextOffset, zero, 12)) contextOffset += 12;
        contextOffset += 12; if (contextOffset + 12 > ruleSize) return 10;
        unsigned char mapping[32] = {0}, tagger[0x58] = {0}, rnnModel[0x88] = {0}, decoder[0x38] = {0};
        *(uintptr_t *)mapping = (uintptr_t)module + 0x2f39d8;
        *(uint32_t *)(mapping + 8) = 1; *(uint16_t *)(mapping + 12) = defaultTag;
        *(void **)(mapping + 16) = definitions; *(uint64_t *)(mapping + 24) = definitionCount;
        *(void **)(tagger + 8) = mapping; *(uint16_t *)(tagger + 16) = defaultTag;
        *(void **)(tagger + 0x20) = rules; *(void **)(tagger + 0x28) = rules;
        *(void **)(tagger + 0x30) = rules + contextOffset; *(uint32_t *)(tagger + 0x3c) = 1;
        if (rnn) {
            const unsigned char key[32] = {0x23,0xb9,0x35,0x32,0xb6,0xc8,0xed,0x47,0xaf,0x97,0x8f,0x76,0x39,0x24,0xdb,0x13,0x44,0x27,0x85,0xb8,0x88,0x97,0xeb,0x49,0xb8,0x08,0x2e,0x73,0x34,0xae,0x78,0x84};
            uint32_t rnnSize = 0; unsigned char *data = resource(bytes, size, key, &rnnSize); uint64_t consumed = 0;
            if (!data) return 15;
            *(uintptr_t *)rnnModel = (uintptr_t)module + 0x2f9100;
            *(uintptr_t *)(rnnModel + 0x18) = (uintptr_t)module + 0x2f9120;
            if (((int (*)(void *, void *, uint64_t, uint64_t *))((uintptr_t)module + 0x208ea0))(rnnModel + 0x18, data, rnnSize, &consumed) < 0) return 15;
            *(void **)(decoder + 0x18) = rnnModel;
            *(void **)(tagger + 0x48) = decoder; *(uint32_t *)(tagger + 0x50) = 1;
        }
        if (candidates) {
            char line[1024]; unsigned cases = 0;
            while (fgets(line, sizeof(line), stdin)) {
                if (++cases > 4096) return 12;
                line[strcspn(line, "\r\n")] = 0;
                wchar_t word[128];
                if (!line[0] || !MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, line, -1, word, 128)) return 12;
                void *result = NULL;
                uint32_t status = ((uint32_t (*)(void *, wchar_t *, uint16_t, uint32_t, int, void **))((uintptr_t)module + 0x206b40))(object, word, 0, 0, 0, &result);
                if (pronunciations) {
                    printf("{\"found\":%s,\"pronunciations\":[", result ? "true" : "false");
                    unsigned char *raw = result;
                    unsigned count = raw ? u32(raw + 0x4c) : 0;
                    if (count > 512) return 13;
                    for (unsigned i = 0; i < count; i++) {
                        unsigned char *pron = (*(unsigned char ***)(raw + 0x58))[i];
                        printf("%s{\"phonesHex\":", i ? "," : ""); printText(*(wchar_t **)(pron + 0x68));
                        printf(",\"flags\":%u,\"groups\":[", u32(pron + 0x60));
                        for (unsigned j = 0; j < u32(pron + 0x70); j++) {
                            unsigned char *group = (*(unsigned char ***)(pron + 0x78))[j];
                            printf("%s[", j ? "," : "");
                            for (unsigned k = 0; k < u32(group + 0x4c); k++) printf("%s%u", k ? "," : "", *(uint16_t *)(*(unsigned char **)(group + 0x58) + k * 4 + 2));
                            printf("]");
                        }
                        printf("]}");
                    }
                    printf("],\"selected\":["); unsigned printed = 0;
                    if (result) for (unsigned i = 0; i <= tableSize / 10; i++) {
                        unsigned tag = i == tableSize / 10 ? 65535 : i;
                        wchar_t *phones = NULL;
                        ((int (*)(void *, uint16_t, wchar_t **))((uintptr_t)module + 0x175020))(result, tag, &phones);
                        if (phones) { printf("%s{\"tag\":%u,\"phonesHex\":", printed++ ? "," : "", tag); printText(phones); printf("}"); releasePhones(phones); }
                    }
                    printf("]}\n");
                    if (result) ((uint32_t (*)(void *))(*(uintptr_t **)result)[2])(result);
                    continue;
                }
                Token token = {0}; token.word = word; token.tag = defaultTag;
                uint32_t prepared = 0;
                if (result) prepared = ((uint32_t (*)(void *, void *, void *, uint16_t, void *))((uintptr_t)module + 0x1ef984))(&token, result, mapping, defaultTag, NULL);
                printf("{\"status\":%u,\"prepared\":%u,\"found\":%s,\"variants\":[", status, prepared, result ? "true" : "false");
                for (unsigned i = 0; i < token.variantCount; i++) printf("%s%u", i ? "," : "", token.variants[i]);
                printf("],\"candidates\":[");
                for (unsigned i = 0; i < token.count; i++) printf("%s%u", i ? "," : "", token.candidates[i]);
                printf("]}\n");
                if (result) ((uint32_t (*)(void *))(*(uintptr_t **)result)[2])(result);
            }
            return 0;
        }
        unsigned count, context, preserve;
        while (scanf("%u %u %u", &count, &context, &preserve) == 3) {
            if (count > 4096 || context > 1 || preserve > 1) return 11;
            Token *tokens = calloc(count + 1, sizeof(Token)); if (!tokens) return 11;
            void **results = calloc(count + 1, sizeof(void *)); if (!results) return 11;
            for (unsigned i = 0; i < count; i++) {
                unsigned tag, kind;
                if (scanf("%u %u", &tag, &kind) != 2 || tag > 65535 || kind > 3) return 11;
                tokens[i].tag = tag; tokens[i].kind = kind;
                tokens[i].candidates = readIds(256, &tokens[i].count);
                tokens[i].variants = readIds(256, &tokens[i].variantCount);
                uint64_t length = 0;
                tokens[i].word = (wchar_t *)readIds(1024, &length);
                if (!tokens[i].candidates || !tokens[i].variants || !tokens[i].word) return 11;
                if (words) {
                    uint32_t found = ((uint32_t (*)(void *, wchar_t *, uint16_t, uint32_t, int, void **))((uintptr_t)module + 0x206b40))(object, tokens[i].word, 0, 0, 0, &results[i]);
                    if (found && found != 0x80045019) return 14;
                    if (results[i] && ((int (*)(void *, void *, void *, uint16_t, void *))((uintptr_t)module + 0x1ef984))(&tokens[i], results[i], mapping, defaultTag, NULL) < 0) return 14;
                }
                tokens[i].next = i + 1 < count ? tokens + i + 1 : NULL;
            }
            *(uint32_t *)(tagger + 0x40) = context; *(uint32_t *)(tagger + 0x44) = preserve;
            uint32_t status = ((uint32_t (*)(void *, Token *))((uintptr_t)module + (rnn ? 0x22b0a0 : 0x229940)))(tagger, count ? tokens : NULL);
            printf("{\"status\":%u,\"tokens\":[", status);
            for (unsigned i = 0; i < count; i++) {
                printf("%s[%u,%u", i ? "," : "", tokens[i].tag, tokens[i].kind);
                if (words) {
                    wchar_t *phones = NULL;
                    if (results[i]) ((int (*)(void *, uint16_t, wchar_t **))((uintptr_t)module + 0x175020))(results[i], tokens[i].tag, &phones);
                    printf(","); if (phones) { printText(phones); releasePhones(phones); } else printf("null");
                }
                printf("]");
            }
            printf("]}\n");
            for (unsigned i = 0; i < count; i++) {
                free(tokens[i].word);
                if (!words) { free(tokens[i].candidates); free(tokens[i].variants); }
                if (results[i]) ((uint32_t (*)(void *))(*(uintptr_t **)results[i])[2])(results[i]);
            }
            free(results);
            free(tokens);
        }
    }
    // 原函数分配内存由短寿命进程回收，避免跨CRT释放。
    return 0;
}
