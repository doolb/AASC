/* 直接调用原规范化数字检查；不加载模型或授权。 */
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
typedef int (__cdecl *DigitCheck)(uint16_t *, size_t);
int main(int argc, char **argv) {
  if (argc != 2) return 2;
  HMODULE dll = LoadLibraryA(argv[1]);
  if (!dll) return 3;
  DigitCheck check = (DigitCheck)((unsigned char *)dll + 0x6863c);
  uint16_t text[1025] = {0};
  for (unsigned code = 0; code <= 65535; code++) { text[0] = (uint16_t)code; putchar(check(text, 1) ? '1' : '0'); }
  putchar('\n');
  char line[4100];
  while (fgets(line, sizeof(line), stdin)) {
    size_t digits = strcspn(line, "\r\n"), count = digits / 4;
    if (digits % 4 || count > 1024) return 4;
    for (size_t index = 0; index < count; index++) {
      char value[5] = {0}, *end = NULL;
      memcpy(value, line + index * 4, 4);
      unsigned long code = strtoul(value, &end, 16);
      if (*end || code > 65535) return 5;
      text[index] = (uint16_t)code;
    }
    putchar(check(text, count) ? '1' : '0');
  }
  putchar('\n');
  return 0;
}
