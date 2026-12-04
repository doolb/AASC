// 显式隔离参考：人工上下文规则和词链调用原函数，不加载模型或授权。
#include <windows.h>
#include <stdint.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
typedef struct Token {
    wchar_t *word;
    uint16_t tag, pad;
    uint32_t kind;
    uint16_t *candidates;
    uint64_t count;
    unsigned char reserved[48];
    struct Token *next;
} Token;
_Static_assert(offsetof(Token, next) == 0x50 && sizeof(Token) == 0x58, "token layout");
static wchar_t *readText(void) {
    unsigned count, code;
    if (scanf("%u", &count) != 1 || count > 1024) return NULL;
    wchar_t *text = calloc(count + 1, sizeof(wchar_t));
    if (!text) return NULL;
    for (unsigned i = 0; i < count; i++) {
        if (scanf("%u", &code) != 1 || !code || code > 65535) { free(text); return NULL; }
        text[i] = (wchar_t)code;
    }
    return text;
}
int main(int argc, char **argv) {
    if (argc < 2) return 2;
    HMODULE module = LoadLibraryA(argv[1]);
    if (!module) return 3;
    int lexical = argc == 4 && strcmp(argv[3], "lexical") == 0;
    unsigned count, rules;
    while (scanf("%u %u", &count, &rules) == 2) {
        if (!count || count > 4096 || rules > 10000 || count * rules > 2000000) return 4;
        Token *tokens = calloc(count, sizeof(Token));
        unsigned char *data = calloc((rules + 1) * 12 + rules * 2050, 1);
        if (!tokens || !data) return 5;
        size_t offset = (rules + 1) * 12;
        for (unsigned i = 0; i < rules; i++) {
            unsigned op, from, to, arg;
            if (scanf("%u %u %u %u", &op, &from, &to, &arg) != 4 || op < (lexical ? 0x101u : 0x201u) || op > (lexical ? 0x116u : 0x21eu) || from > 65535 || to > 65535 || arg > 65535) return 6;
            wchar_t *text = readText(); if (!text) return 6;
            size_t bytes = (wcslen(text) + 1) * 2;
            uint16_t fields[] = {op, from, to, arg};
            memcpy(data + i * 12, fields, 8);
            uint32_t start = (uint32_t)offset;
            memcpy(data + i * 12 + 8, &start, 4);
            memcpy(data + offset, text, bytes); offset += bytes; free(text);
        }
        for (unsigned i = 0; i < count; i++) {
            unsigned tag, kind, candidates;
            if (scanf("%u %u %u", &tag, &kind, &candidates) != 3 || tag > 65535 || kind < 1 || kind > 3 || candidates > 256) return 7;
            tokens[i].tag = tag; tokens[i].kind = kind; tokens[i].count = candidates;
            tokens[i].candidates = calloc(candidates + 1, 2);
            if (!tokens[i].candidates) return 5;
            for (unsigned j = 0; j < candidates; j++) {
                unsigned value; if (scanf("%u", &value) != 1 || value > 65535) return 7;
                tokens[i].candidates[j] = value;
            }
            tokens[i].word = readText(); if (!tokens[i].word) return 7;
            tokens[i].next = i + 1 < count ? tokens + i + 1 : NULL;
        }
        unsigned char tagger[0x48] = {0};
        *(void **)(tagger + 0x20) = data;
        *(void **)(tagger + 0x30) = data;
        if (lexical) {
            *(void **)(tagger + 0x28) = data;
            for (unsigned i = 0; i < count; i++) if (tokens[i].kind == 2)
                ((void (*)(void *, Token *, Token *))((uintptr_t)module + 0x229b18))(tagger, tokens + i, i ? tokens + i - 1 : NULL);
        } else ((void (*)(void *, Token *))((uintptr_t)module + 0x22a0a0))(tagger, tokens);
        printf("[");
        for (unsigned i = 0; i < count; i++) printf("%s%u", i ? "," : "", tokens[i].tag);
        printf("]\n");
        for (unsigned i = 0; i < count; i++) { free(tokens[i].word); free(tokens[i].candidates); }
        free(tokens); free(data);
    }
    FreeLibrary(module); return 0;
}
