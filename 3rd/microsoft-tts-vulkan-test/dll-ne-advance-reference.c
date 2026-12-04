/* 人工UTF16输入带调用原14aa20；只在隔离Wine进程运行。 */
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
typedef uint16_t (__cdecl *Advance)(void *, uint16_t);
int main(int argc, char **argv) {
  if (argc != 2) return 2;
  HMODULE dll = LoadLibraryA(argv[1]);
  if (!dll) return 3;
  unsigned char *base = (unsigned char *)dll;
  Advance advance = (Advance)(base + 0x14aa20);
  uintptr_t boundary = (uintptr_t)base + 0x2f06b8;
  char *hex = malloc(262141);
  uint16_t *text = calloc(65536, sizeof(uint16_t));
  if (!hex || !text) return 4;
  unsigned position;
  while (scanf("%u %262140s", &position, hex) == 2) {
    size_t digits = strlen(hex), length = digits / 4;
    if (digits % 4 || !length || length > 65535 || position >= length) return 5;
    for (size_t index = 0; index < length; index++) {
      char chunk[5] = {0}, *end = NULL;
      memcpy(chunk, hex + index * 4, 4);
      unsigned long code = strtoul(chunk, &end, 16);
      if (*end || code > 65535) return 6;
      text[index] = (uint16_t)code;
    }
    uintptr_t tape[10] = {0};
    tape[2] = (uintptr_t)text;
    *(uint16_t *)((unsigned char *)tape + 0x18) = (uint16_t)length;
    tape[9] = (uintptr_t)&boundary;
    printf("%u\n", advance(tape, (uint16_t)position));
  }
  free(text); free(hex);
  return 0;
}
