/* 隔离原函数对照：只构造人工规则和音素分类，不加载授权或模型。 */
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stddef.h>
#include <string.h>

typedef struct {
  unsigned char unused[0x10]; const wchar_t *pattern; uint64_t unused18, unused20;
  size_t length; const wchar_t **choices; size_t count; uint64_t unused40, unused48; int weight;
} Rule;
typedef struct { void **vtable; } Classifier;
typedef struct { uint64_t unused; Rule **rules; size_t count; uint64_t unused18, unused20; Classifier *classifier; double ratio; } Selector;
typedef int (__cdecl *RunFn)(Selector *, const wchar_t *, const wchar_t *);
static int __cdecl class1(void *self, unsigned short id) { (void)self; return id == 1 || id == 4; }
static int __cdecl class2(void *self, unsigned short id) { (void)self; return id == 2 || id == 5; }
static int decode(const char *input, wchar_t *output, size_t maximum) {
  size_t size = strcmp(input, "-") ? strlen(input) : 0;
  if (size % 4 || size / 4 > maximum) return 0;
  for (size_t i = 0; i < size; i += 4) { unsigned code; if (sscanf(input + i, "%4x", &code) != 1 || !code || code > 65535) return 0; output[i/4] = (wchar_t)code; }
  output[size/4] = 0; return 1;
}
int main(int argc, char **argv) {
  if (argc != 2 || offsetof(Rule, weight) != 0x50 || offsetof(Selector, ratio) != 0x30) return 2;
  HMODULE module = LoadLibraryA(argv[1]); if (!module) return 3;
  RunFn run = (RunFn)((uintptr_t)module + 0x214f70);
  void *vtable[7] = {0}; vtable[5] = (void *)class1; vtable[6] = (void *)class2; Classifier classifier = {vtable};
  const wchar_t *first[] = {L"\1\2"}, *second[] = {L"\2\1", L"\4", L"\1"}, *priority[] = {L"\2", L"\1"};
  char line[4096], word_hex[512], phone_hex[2050]; unsigned profile;
  while (fgets(line, sizeof(line), stdin)) {
    if (sscanf(line, "%u %511s %2049s", &profile, word_hex, phone_hex) != 3 || profile > 4) return 4;
    wchar_t word[128] = {0}, phones[513] = {0}; if (!decode(word_hex, word, 127) || !decode(phone_hex, phones, 512)) return 4;
    Rule a = {0}, b = {0}; Rule *rules[] = {&a, &b}; Selector selector = {0}; selector.rules = rules; selector.classifier = &classifier;
    selector.ratio = 1;
    if (profile == 1) { selector.ratio = 1.2475; selector.count = 2; a.pattern = L"x"; a.choices = first; a.count = 1; b.pattern = L"u"; b.choices = second; b.count = 3; a.weight = b.weight = 1; }
    if (profile == 2) { selector.ratio = 0; selector.count = 1; a.pattern = L"x"; a.choices = priority; a.count = 2; a.weight = 3; }
    if (profile == 3) { selector.ratio = 0.5; selector.count = 2; a.pattern = L"xx"; a.choices = first; a.count = 1; a.weight = 2; b.pattern = L"u"; b.choices = second; b.count = 3; b.weight = -1; }
    if (profile == 4) { selector.ratio = 0; selector.count = 2; a.pattern = L"x"; a.choices = first; a.count = 1; a.weight = 1; b.pattern = L"x"; b.choices = first; b.count = 1; b.weight = 2; }
    for (size_t i = 0; i < selector.count; i++) rules[i]->length = wcslen(rules[i]->pattern);
    printf("%d\n", run(&selector, word, phones));
  }
  if (ferror(stdin) || fflush(stdout)) return 5;
  FreeLibrary(module); return 0;
}
