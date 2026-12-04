// 仅供隔离 Wine 验证原 DLL 的声调变换，不初始化模型或调用授权接口。
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct { int count; int unused[2]; } Word;
typedef struct { Word *words; int count; int syllables; } Words;
typedef struct { unsigned char unused[0x304]; int tone; } Syllable;
typedef int (__cdecl *ToneFn)(void *, Syllable *, Words *);

int main(int argc, char **argv)
{
    // npm 包装器在启动之前核对 DLL SHA-256，本探针只接受该已分析版本。
    if (argc != 2 || sizeof(Syllable) != 0x308 || sizeof(Word) != 12 || sizeof(Words) != 16) return 2;
    HMODULE module = LoadLibraryA(argv[1]);
    if (!module) return 3;
    ToneFn run = (ToneFn)((uintptr_t)module + 0x2256a0);
    char line[8192];
    while (fgets(line, sizeof(line), stdin)) {
        Word words[64] = {0};
        Syllable syllables[256] = {0};
        int total = 0;
        char *item = strtok(line, " \r\n");
        if (!item) return 4;
        int wordCount = atoi(item);
        if (wordCount < 1 || wordCount > 64) return 4;
        for (int i = 0; i < wordCount; i++) {
            item = strtok(NULL, " \r\n");
            if (!item) return 4;
            words[i].count = atoi(item);
            if (words[i].count < 1 || words[i].count > 256) return 4;
            total += words[i].count;
        }
        if (total > 256) return 4;
        for (int i = 0; i < total; i++) {
            item = strtok(NULL, " \r\n");
            if (!item) return 4;
            int tone = atoi(item);
            if (tone < 0 || tone > 5) return 4;
            syllables[i].tone = tone;
        }
        Words context = {words, wordCount, total};
        if (run(NULL, syllables, &context)) return 5;
        printf("[");
        for (int i = 0; i < total; i++) printf(i ? ",%d" : "%d", syllables[i].tone);
        printf("]\n");
        fflush(stdout);
    }
    FreeLibrary(module);
    return 0;
}
