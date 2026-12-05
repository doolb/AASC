/* 仅供隔离 Wine 原函数对照，不加载模型或授权，也不进入独立运行时。 */
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

typedef int (__cdecl *SuffixFn)(void *, const wchar_t *, unsigned *);
int main(int argc, char **argv) {
  if (argc != 2) return 2;
  HMODULE module = LoadLibraryA(argv[1]); if (!module) return 3;
  SuffixFn run = (SuffixFn)((uintptr_t)module + 0x1f3a64);
  char line[512], encoded[256];
  while (fgets(line, sizeof(line), stdin)) {
    unsigned length; if (sscanf(line, "%255s %u", encoded, &length) != 2) return 4;
    size_t count = strcmp(encoded, "-") ? strlen(encoded) : 0;
    if ((count & 1) || count > 254 || length > count / 2) return 4;
    wchar_t text[128] = {0};
    for (size_t i = 0; i < count; i += 2) {
      unsigned value; if (sscanf(encoded + i, "%2x", &value) != 1 || value < 0x20 || value > 0x7e) return 4;
      text[i / 2] = (wchar_t)value;
    }
    int kind = run(NULL, text, &length);
    printf("%d %u\n", kind, length);
  }
  if (ferror(stdin) || fflush(stdout)) return 5;
  FreeLibrary(module); return 0;
}
