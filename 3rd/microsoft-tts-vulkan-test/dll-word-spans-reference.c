/* 使用人工词边界调用原 DLL 裁剪函数；不载入语言模型、授权或音频。 */
#include <windows.h>
#include <stdint.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>

typedef struct { uintptr_t vtable, owner; uint16_t *text; uint32_t length; unsigned char other[84]; } Word;
typedef int (__cdecl *Clip)(void *, uint16_t *, uint32_t, void *);

int main(int argc, char **argv) {
  if (argc != 2) return 2;
  HMODULE dll = LoadLibraryA(argv[1]);
  if (!dll) return 3;
  Clip clip = (Clip)((unsigned char *)dll + 0x1e59bc);
  uint16_t text[128] = {0};
  unsigned start, length, count;
  while (scanf("%u %u %u", &start, &length, &count) == 3) {
    if (!length || start + length > 128 || count > 32) return 4;
    Word words[32] = {{0}};
    Word *items[32] = {0};
    for (unsigned index = 0; index < count; index++) {
      unsigned offset, size;
      if (scanf("%u %u", &offset, &size) != 2 || !size || offset + size > 128) return 5;
      words[index].text = text + offset;
      words[index].length = size;
      items[index] = &words[index];
    }
    uintptr_t list[3] = {0, (uintptr_t)items, count};
    uintptr_t context[9] = {0};
    uintptr_t sink[9] = {0};
    context[2] = (uintptr_t)list;
    context[8] = (uintptr_t)text;
    int status = clip(context, text + start, length, sink);
    printf("{\"status\":%d,\"spans\":[", status);
    Word **result = (Word **)sink[1];
    for (size_t index = 0; index < sink[2]; index++) {
      printf("%s[%lld,%u]", index ? "," : "", (long long)(result[index]->text - text), result[index]->length);
    }
    puts("]}");
    /* 输出由 DLL 分配，参考进程退出时统一释放，避免跨运行库释放。 */
  }
  return 0;
}
