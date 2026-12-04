/* 隔离调用原特殊识别器字符边界谓词；不载入模型或授权。 */
#include <windows.h>
#include <stdint.h>
#include <stdio.h>

typedef int (__cdecl *Single)(uintptr_t, uint16_t);
typedef int (__cdecl *Pair)(uintptr_t, uint16_t, uint16_t);
int main(int argc, char **argv) {
  if (argc != 2) return 2;
  HMODULE dll = LoadLibraryA(argv[1]);
  if (!dll) return 3;
  unsigned char *base = (unsigned char *)dll;
  Single east_asian = (Single)(base + 0x1bea20), punctuation = (Single)(base + 0x1be984);
  Pair boundary = (Pair)(base + 0x1be8f0);
  for (unsigned code = 0; code <= 65535; code++) {
    unsigned bits = (east_asian(0, (uint16_t)code) != 0) | ((punctuation(0, (uint16_t)code) != 0) << 1) |
      ((boundary(0, 65, (uint16_t)code) != 0) << 2) | ((boundary(0, (uint16_t)code, 65) != 0) << 3);
    putchar((int)('A' + bits));
  }
  putchar('\n');
  return 0;
}
