// 隔离参考：只调用原一/不声调函数，最小词对象虚表不进入独立运行时。
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>
typedef struct { unsigned char unused[0x300]; uint16_t ch; uint16_t pad; int tone; } Syllable;
typedef struct { uintptr_t *vt; wchar_t text[257]; int type, language, scope; } Word;
typedef struct { uintptr_t *vt; Word *words; size_t count; } List;
static int next(List *list, Word **word, uintptr_t *position) {
    size_t index = *position - 1;
    if (index >= list->count) return (int)0x8000ffff;
    *word = list->words + index; *position = index + 1 < list->count ? index + 2 : 0; return 0;
}
static const wchar_t *text(Word *word) { return word->text; }
static int type(Word *word) { return word->type; }
static int language(Word *word) { return word->language; }
static void *scope(Word *word, uintptr_t *result) {
    // 原CTTSString由被调用方析构，使用其CRT分配器以匹配释放函数。
    static const wchar_t *names[] = {L"", L"name", L"address"};
    result[0] = 0; result[1] = 0; result[2] = 0; result[3] = 0;
    // 空scope无需分配；其他scope在main设置共享CRT分配器。
    if (word->scope) {
        HMODULE crt = GetModuleHandleA("ucrtbase.dll");
        void *(*allocate)(size_t) = (void *(*)(size_t))(uintptr_t)GetProcAddress(crt, "malloc");
        size_t bytes = (wcslen(names[word->scope]) + 1) * 2;
        void *copy = allocate(bytes); if (!copy) exit(7);
        memcpy(copy, names[word->scope], bytes); result[1] = (uintptr_t)copy;
    }
    return result;
}
int main(int argc, char **argv) {
    if ((argc != 2 && argc != 3) || sizeof(Syllable) != 0x308) return 2;
    HMODULE module = LoadLibraryA(argv[1]); if (!module) return 3;
    if (argc == 3) {
        int (*classify)(uint16_t) = (void *)((uintptr_t)module + 0x665c4);
        for (unsigned ch = 0; ch < 65536; ch++) putchar(classify((uint16_t)ch) ? '1' : '0');
        putchar('\n'); FreeLibrary(module); return 0;
    }
    int (*run)(void *, List *, uintptr_t, uintptr_t, Syllable *, unsigned, int) =
        (void *)((uintptr_t)module + 0x224a40);
    uintptr_t wordVt[68] = {0}, listVt[13] = {0};
    wordVt[0xf0/8] = (uintptr_t)text; wordVt[0x80/8] = (uintptr_t)text;
    wordVt[0x218/8] = (uintptr_t)type; wordVt[0x38/8] = (uintptr_t)language;
    wordVt[0x140/8] = (uintptr_t)scope; listVt[12] = (uintptr_t)next;
    char line[32768];
    while (fgets(line, sizeof(line), stdin)) {
        Word words[64] = {0}; Syllable syllables[256] = {0};
        char *token = strtok(line, " \r\n"); if (!token) return 4;
        int count = atoi(token); token = strtok(NULL, " \r\n"); if (!token) return 4;
        int following = atoi(token), total = 0;
        if (count < 1 || count > 64 || following < 0 || following > 5) return 4;
        for (int w = 0; w < count; w++) {
            words[w].vt = wordVt;
            int *fields[] = {&words[w].type, &words[w].language, &words[w].scope};
            for (int f = 0; f < 3; f++) { token = strtok(NULL, " \r\n"); if (!token) return 4; *fields[f] = atoi(token); }
            if (words[w].scope < 0 || words[w].scope > 2) return 4;
            token = strtok(NULL, " \r\n"); if (!token) return 4;
            size_t length = strlen(token); if (!length || length % 4 || length > 1024) return 4;
            for (size_t c = 0; c < length/4; c++) { char h[5] = {0}; memcpy(h, token + c*4, 4); words[w].text[c] = (wchar_t)strtoul(h, NULL, 16); }
            for (size_t c = 0; c < length/4; c++) {
                token = strtok(NULL, " \r\n"); if (!token || total >= 256) return 4;
                syllables[total].ch = words[w].text[c]; syllables[total].tone = atoi(token);
                if (syllables[total].tone < 0 || syllables[total].tone > 5) return 4;
                total++;
            }
        }
        List list = {listVt, words, (size_t)count};
        int status = run(NULL, &list, 1, 0, syllables, (unsigned)total, following);
        printf("{\"status\":%u,\"tones\":[", (unsigned)status);
        for (int i = 0; i < total; i++) printf(i ? ",%d" : "%d", syllables[i].tone);
        puts("]}"); fflush(stdout);
    }
    FreeLibrary(module); return 0;
}
