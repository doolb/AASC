// 隔离CRF资源参考，不加载声学模型、不读取授权；原数据不作为运行时产物。
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
static void text(const wchar_t *word) {
    putchar('"'); for (unsigned i = 0; word && word[i] && i < 1024; i++) printf("%04x", word[i]); putchar('"');
}
// 局部解码也使用原格分配、评分及1a0dbc，不以手写最大值作为参考。
static int decode_indices(uintptr_t base, void *manager, int *indices, unsigned count, unsigned *label, float *confidence) {
    uintptr_t tagger[2] = {0, (uintptr_t)manager}, record[9] = {0}, runtime[9] = {0};
    uintptr_t records[1] = {(uintptr_t)record};
    record[1] = (uintptr_t)indices; record[2] = count;
    runtime[0] = base + 0x2f3118; runtime[4] = (uintptr_t)records; runtime[5] = 1; runtime[6] = 1; runtime[8] = 1;
    int status = ((int (*)(void *))(base + 0x19fbc4))(runtime);
    if (!status) status = ((int (*)(void *, unsigned))(base + 0x19fc60))(runtime, *(unsigned *)((unsigned char *)manager + 0x68));
    if (!status) status = ((int (*)(void *, void *))(base + 0x128784))(tagger, runtime);
    if (!status) status = ((int (*)(void *))(base + 0x1a0dbc))(runtime);
    if (!status) { *label = *(unsigned *)runtime[3]; *confidence = *(float *)(runtime[3] + 4); }
    runtime[4] = 0; runtime[5] = 0; runtime[6] = 0;
    ((void (*)(void *))(base + 0x19fac4))(runtime);
    return status;
}
// 原词对象和特征提取器只在隔离参考进程存活；不注入运行时。
static int contexts(uintptr_t base, unsigned char *manager, unsigned char *phoneme) {
    uintptr_t tagger[16] = {0}; tagger[0] = base + 0x2f3200; tagger[1] = (uintptr_t)manager;
    if (((int (*)(void *, void *))(base + 0x128050))(tagger, manager) < 0) return 10;
    unsigned count;
    while (scanf("%u", &count) == 1) {
        if (!count || count > 64) return 11;
        unsigned char words[64][0x500]; uintptr_t nodes[64][3];
        memset(words, 0, sizeof(words)); memset(nodes, 0, sizeof(nodes));
        for (unsigned i = 0; i < count; i++) {
            unsigned length; wchar_t value[513] = {0};
            if (scanf("%u", &length) != 1 || length > 512) return 11;
            for (unsigned j = 0; j < length; j++) { unsigned code; if (scanf("%x", &code) != 1 || !code || code > 65535) return 11; value[j] = (wchar_t)code; }
            ((void *(*)(void *))(base + 0x0f9478))(words[i]);
            if (((int (*)(void *, const wchar_t *, size_t))(base + 0x0f89c0))(words[i], value, length) < 0) return 12;
            *(uintptr_t *)(words[i] + 0x28) = 1; *(uintptr_t *)(words[i] + 0x30) = (uintptr_t)nodes[i];
            nodes[i][0] = i + 1 < count ? (uintptr_t)nodes[i + 1] : 0;
            nodes[i][1] = i ? (uintptr_t)nodes[i - 1] : 0; nodes[i][2] = (uintptr_t)words[i];
        }
        putchar('[');
        for (unsigned i = 0; i < count; i++) {
            wchar_t previous[4] = {0}, next[4] = {0};
            if (((int (*)(uintptr_t, wchar_t *, wchar_t *, void *))(base + 0x12b7a8))(0, previous, next, words[i]) < 0) return 13;
            ((int (*)(void *, wchar_t *, size_t))(base + 0x03fe48))(words[i] + 0x190, previous, 3);
            ((int (*)(void *, wchar_t *, size_t))(base + 0x03fe48))(words[i] + 0x1b8, next, 3);
            uintptr_t record[12] = {0}; record[0] = (uintptr_t)(words[i] + 0x38);
            int status = ((int (*)(void *, void *, void *, void *))(base + 0x1a1ba0))((void *)tagger[2], record, words[0] + 0x38, words[count - 1] + 0x38);
            if (i) putchar(',');
            printf("{\"previous\":"); text(previous); printf(",\"next\":"); text(next);
            printf(",\"folded\":"); text(*(wchar_t **)(words[i] + 0x170));
            printf(",\"status\":%d,\"indices\":[", status);
            if (record[2] > 4096) return 14;
            for (size_t j = 0; j < record[2]; j++) printf("%s%d", j ? "," : "", ((int *)record[1])[j]);
            uintptr_t runtime[9] = {0}; runtime[0] = base + 0x2f3118; runtime[8] = 1;
            int decoded = ((int (*)(void *, void *, void *, void *, uint64_t))(base + 0x12823c))(tagger, words[i], words[i], runtime, 1);
            unsigned label = 65535; float confidence = 0;
            if (!decoded && runtime[3]) { label = *(unsigned *)runtime[3]; confidence = *(float *)(runtime[3] + 4); }
            uint16_t initial[2] = {**(uint16_t **)(phoneme + 0x10), 0};
            if (((int (*)(void *, uint16_t *, unsigned, unsigned))(base + 0x0fa2f0))(words[i], initial, 0, 1) < 0) return 19;
            tagger[9] = (uintptr_t)phoneme;
            uint32_t written = decoded ? (uint32_t)decoded : ((uint32_t (*)(void *, void *, void *, void *))(base + 0x1a3c20))(tagger, words[i], words[i], runtime);
            const uint16_t *phones = ((uint16_t *(*)(void *))(base + 0x0fa400))(words[i]);
            printf("],\"decoded\":%d,\"label\":%u,\"confidence\":%.9g,\"written\":%u,\"source\":%u,\"phones\":[", decoded, label, confidence, written, *(unsigned *)(words[i] + 0x380));
            for (unsigned j = 0; phones && phones[j] && j < 385; j++) printf("%s%u", j ? "," : "", phones[j]);
            printf("]}");
            ((void (*)(void *))(base + 0x19fac4))(runtime);
        }
        puts("]");
    }
    return 0;
}
// 使用真实词对象验证原RNN上游的语言分支和词类型过滤。
static int rnn_inputs(uintptr_t base) {
    unsigned count, trials = 0;
    while (scanf("%u", &count) == 1) {
        if (!count || count > 64 || ++trials > 1024) return 16;
        unsigned char words[64][0x500] = {{0}}; uintptr_t nodes[64][3] = {{0}}, list[3] = {(uintptr_t)nodes, (uintptr_t)nodes[count - 1], count};
        for (unsigned i = 0; i < count; i++) {
            unsigned length, language, kind; wchar_t value[513] = {0};
            if (scanf("%u %u %u", &length, &language, &kind) != 3 || !length || length > 512 || language > 65535 || kind > 65535) return 16;
            for (unsigned j = 0; j < length; j++) { unsigned code; if (scanf("%x", &code) != 1 || !code || code > 65535) return 16; value[j] = (wchar_t)code; }
            ((void *(*)(void *))(base + 0x0f9478))(words[i]);
            if (((int (*)(void *, const wchar_t *, size_t))(base + 0x0f89c0))(words[i], value, length) < 0) return 16;
            *(unsigned short *)(words[i] + 0x80) = (unsigned short)language; *(unsigned *)(words[i] + 0xb8) = kind;
            *(uintptr_t *)(words[i] + 0x28) = (uintptr_t)list; *(uintptr_t *)(words[i] + 0x30) = (uintptr_t)nodes[i];
            nodes[i][0] = i + 1 < count ? (uintptr_t)nodes[i + 1] : 0; nodes[i][1] = i ? (uintptr_t)nodes[i - 1] : 0; nodes[i][2] = (uintptr_t)words[i];
        }
        uintptr_t strings[4] = {0};
        int status = ((int (*)(uintptr_t, void *, void *))(base + 0x12c80c))(0, list, strings);
        if (status < 0 || strings[1] > 32768) return 17;
        putchar('[');
        for (size_t i = 0; i < strings[1]; i++) { if (i) putchar(','); text(*(wchar_t **)(strings[0] + i * 40 + 8)); }
        puts("]");
    }
    return 0;
}
// 只观察原候选门槛传出的名称；故意令最终转换失败，不虚构已完成音素回填。
struct observation { uintptr_t *table; unsigned called; wchar_t value[1025]; };
static int observe_candidate(struct observation *self, const wchar_t *value, void *output, unsigned capacity) {
    (void)output; (void)capacity; self->called++;
    size_t length = wcslen(value); if (length > 1024) return (int)0x80070057u;
    memcpy(self->value, value, (length + 1) * sizeof(wchar_t)); return (int)0x80004005u;
}
static int selections(uintptr_t base, unsigned char *manager) {
    unsigned length, trials = 0;
    while (scanf("%u", &length) == 1) {
        if (!length || length > 1024 || ++trials > 4096) return 15;
        wchar_t value[1025] = {0}; float confidence;
        for (unsigned i = 0; i < length; i++) { unsigned code; if (scanf("%x", &code) != 1 || !code || code > 65535) return 15; value[i] = (wchar_t)code; }
        if (scanf("%f", &confidence) != 1 || !(confidence >= 0 && confidence <= 1)) return 15;
        unsigned char word[0x500] = {0}, result[8] = {0}; uintptr_t runtime[9] = {0}, tagger[12] = {0};
        uintptr_t table[31] = {0}; table[30] = (uintptr_t)observe_candidate;
        struct observation observation = {table, 0, {0}};
        wchar_t *labels[1] = {value}; *(uintptr_t *)(manager + 0x80) = (uintptr_t)labels;
        tagger[1] = (uintptr_t)manager; tagger[9] = (uintptr_t)&observation;
        memcpy(result + 4, &confidence, 4); runtime[3] = (uintptr_t)result;
        ((void *(*)(void *))(base + 0x0f9478))(word);
        ((int (*)(void *, void *, void *, void *))(base + 0x1a3c20))(tagger, word, word, runtime);
        printf("{\"called\":%u,\"value\":", observation.called); text(observation.value); puts("}");
    }
    return 0;
}
// 原12d608作用域判定；专属词映射设空，仅验证通用判断分支。
static int scopes(uintptr_t base) {
    unsigned a, b, trials = 0;
    while (scanf("%u %u", &a, &b) == 2) {
        if (a > 512 || b > 512 || ++trials > 10000) return 18;
        wchar_t tag[513] = {0}, scope[513] = {0};
        for (unsigned i = 0; i < a; i++) { unsigned c; if (scanf("%x", &c) != 1 || !c || c > 65535) return 18; tag[i] = (wchar_t)c; }
        for (unsigned i = 0; i < b; i++) { unsigned c; if (scanf("%x", &c) != 1 || !c || c > 65535) return 18; scope[i] = (wchar_t)c; }
        unsigned char word[0x500] = {0}, tagger[0x80] = {0};
        ((void *(*)(void *))(base + 0x0f9478))(word);
        *(uintptr_t *)(word + 0x278) = b ? (uintptr_t)scope : 0;
        *(uintptr_t *)(tagger + 0x40) = a ? (uintptr_t)tag : 0;
        printf("%d\n", ((int (*)(void *, void *))(base + 0x12d608))(tagger, word));
    }
    return 0;
}
int main(int argc, char **argv) {
    if ((argc != 4 && argc != 5)) return 2;
    HMODULE module = LoadLibraryA(argv[1]); if (!module) return 3;
    if (argc == 5 && strcmp(argv[4], "scopes") == 0) return scopes((uintptr_t)module);
    if (argc == 5 && strcmp(argv[4], "rnn-input") == 0) return rnn_inputs((uintptr_t)module);
    if (argc == 5 && strcmp(argv[4], "fold") == 0) {
        for (uintptr_t code = 0; code < 65536; code++) printf("%04x", ((unsigned short (*)(uintptr_t))((uintptr_t)module + 0x053e84))(code));
        putchar('\n'); return 0;
    }
    if (argc == 5 && strcmp(argv[4], "fold-astral") == 0) {
        for (unsigned code = 0x10000; code <= 0x10ffff; code++) {
            wchar_t value[3] = {(wchar_t)(0xd800 + ((code - 0x10000) >> 10)), (wchar_t)(0xdc00 + ((code - 0x10000) & 1023)), 0};
            ((void *(*)(wchar_t *))((uintptr_t)module + 0x053e84))(value);
            printf("%04x%04x", value[0], value[1]);
        }
        putchar('\n'); return 0;
    }
    FILE *file = fopen(argv[2], "rb"); if (!file || fseek(file, 0, SEEK_END)) return 4;
    long size = ftell(file); if (size < 40 || size > 128 * 1024 * 1024 || fseek(file, 0, SEEK_SET)) return 4;
    unsigned char *bytes = malloc(size); if (!bytes || fread(bytes, 1, size, file) != (size_t)size) return 4;
    fclose(file);
    const unsigned char key[32] = {0xb9,0x77,0x9f,0xd4,0x82,0x89,0x60,0x48,0x9d,0x5d,0x55,0x91,0x9c,0xf4,0xf5,0x4e,0x7f,0x5d,0x13,0x3e,0x10,0x8b,0x14,0x43,0x86,0x90,0xdd,0xd7,0xdf,0x4e,0xb5,0xbc};
    unsigned char *resource = NULL; uint64_t resourceSize = 0;
    for (long offset = 0; offset + 40 <= size; offset += 8) {
        if (memcmp(bytes + offset, key, 32)) continue;
        if (resource) return 5;
        memcpy(&resourceSize, bytes + offset + 32, 8);
        if (resourceSize > 32 * 1024 * 1024 || resourceSize > (uint64_t)(size - offset - 40)) return 5;
        resource = bytes + offset + 40;
    }
    if (!resource || resourceSize < 12) return 5;
    unsigned count = *(unsigned *)(resource + 8), index = (unsigned)strtoul(argv[3], NULL, 10);
    if (count > 256 || index >= count || 12 + count * 8 >= resourceSize) return 5;
    unsigned modelOffset = *(unsigned *)(resource + 4) + *(unsigned *)(resource + 12 + index * 4);
    if (modelOffset >= resourceSize || resourceSize - modelOffset < 68) return 5;
    unsigned char manager[0x108] = {0};
    *(uintptr_t *)manager = (uintptr_t)module + 0x2f3168; *(uintptr_t *)(manager + 24) = (uintptr_t)module + 0x2f3128;
    uint64_t used = 0;
    uint32_t status = ((uint32_t (*)(void *, void *, uint64_t, uint64_t *))((uintptr_t)module + 0x1a06e0))(
        manager + 24, resource + modelOffset, resourceSize - modelOffset, &used);
    if (status) { printf("{\"status\":%u}\n", status); return 6; }
    unsigned char *trie = *(unsigned char **)(manager + 0xe0);
    unsigned features = *(unsigned *)(*(unsigned char **)(trie + 8) + 20);
    if (features > 1000000) return 7;
    if (argc == 5 && strcmp(argv[4], "select") == 0) return selections((uintptr_t)module, manager);
    if (argc == 5 && strcmp(argv[4], "contexts") == 0) {
        const unsigned char phoneKey[32] = {0x4b,0x58,0xa5,0x29,0x6f,0x5a,0x4d,0x4d,0xbc,0x81,0x7b,0x52,0x44,0x68,0xfe,0x8c,0x64,0x1b,0x3f,0x15,0xac,0x81,0x2e,0x4c,0x8e,0xab,0x13,0x2a,0x1a,0xef,0x81,0xc3};
        unsigned char *phoneData = NULL;
        for (long offset = 0; offset + 48 <= size; offset += 8) {
            if (memcmp(bytes + offset, phoneKey, 32)) continue;
            uint64_t count; memcpy(&count, bytes + offset + 32, 8);
            if (phoneData || count > 65536 || count > (uint64_t)(size - offset - 40)) return 20;
            phoneData = bytes + offset + 40;
        }
        if (!phoneData || *(unsigned *)phoneData != 52 || *(unsigned *)(phoneData + 4) > 1024) return 20;
        unsigned char phoneme[0x90] = {0}; *(uintptr_t *)phoneme = (uintptr_t)module + 0x2ee848;
        *(uintptr_t *)(phoneme + 0x10) = (uintptr_t)(phoneData + 8); memcpy(phoneme + 0x18, phoneData + 4, 4);
        return contexts((uintptr_t)module, manager, phoneme);
    }
    printf("{\"used\":%llu,\"labels\":[", (unsigned long long)used);
    for (unsigned at = 0; at < *(unsigned *)(manager + 0x68); at++) { if (at) putchar(','); text((*(wchar_t ***)(manager + 0x80))[at]); }
    printf("],\"features\":[");
    uint32_t seed = 0x20261204u;
    unsigned samples = argc == 5 && features > 128 ? 128 : features;
    for (unsigned sample = 0; sample < samples; sample++) {
        seed = seed * 1664525u + 1013904223u;
        unsigned at = samples == features || sample < 16 ? sample : (sample < 32 ? features - (sample - 15) : seed % features);
        wchar_t word[514] = {0}; uint64_t matched = 0;
        if (!((void *(*)(void *, unsigned, wchar_t *))((uintptr_t)module + 0x119d80))(trie, at, word)) return 8;
        int id = ((int (*)(void *, wchar_t *, uint64_t, uint64_t *))((uintptr_t)module + 0x119cac))(trie, word, 0x7fffffff, &matched);
        if (sample) { putchar(','); }
        printf("{\"rank\":%u,\"word\":", at); text(word); printf(",\"id\":%d,\"matched\":%llu}", id, (unsigned long long)matched);
    }
    printf("],\"scores\":[");
    uintptr_t tagger[2] = {0, (uintptr_t)manager};
    unsigned labels = *(unsigned *)(manager + 0x68);
    for (unsigned trial = 0; trial < 128; trial++) {
        int indices[16], prior = trial % labels, label = (trial / labels) % labels;
        unsigned length = trial % 16 + 1;
        for (unsigned at = 0; at < length; at++) {
            seed = seed * 1664525u + 1013904223u;
            indices[at] = trial == 0 ? -1 : at == 0 ? (int)(features - 1 - trial % labels) : (seed % 7 ? (int)(seed % features) : -1);
        }
        uintptr_t context[2] = {(uintptr_t)indices, length};
        float unary = ((float (*)(void *, void *, int *))((uintptr_t)module + 0x128c88))(tagger, context, &label);
        if (trial) { putchar(','); }
        printf("{\"indices\":[");
        for (unsigned at = 0; at < length; at++) printf("%s%d", at ? "," : "", indices[at]);
        unsigned decoded = 65535; float confidence = 0;
        if (decode_indices((uintptr_t)module, manager, indices, length, &decoded, &confidence)) return 9;
        printf("],\"prediction\":%u,\"confidence\":%.9g,\"label\":%d,\"prior\":%d,\"unary\":%.9g,", decoded, confidence, label, prior, unary);
        for (unsigned at = 0; at < length; at++) indices[at] = at % 3 == 0 ? -1 : 0;
        float binary = ((float (*)(void *, void *, int *, int *))((uintptr_t)module + 0x128cd8))(tagger, context, &prior, &label);
        printf("\"binaryIndices\":[");
        for (unsigned at = 0; at < length; at++) printf("%s%d", at ? "," : "", indices[at]);
        printf("],\"binary\":%.9g}", binary);
    }
    puts("]}"); return 0;
}
