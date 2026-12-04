/* 仅在隔离 Wine 进程中调用固定 DLL 的跨度合并函数，不加载模型或授权。 */
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

typedef struct { uint32_t start, length; void *category, *extra; uint32_t marker, padding; } Span;
typedef struct { Span *data; uint64_t count, capacity; int growth, padding; } Vector;
typedef int (__cdecl *Allocate)(size_t, void **);
typedef int (__cdecl *Merge)(uintptr_t, Vector *, Vector *);

int main(int argc, char **argv) {
  if (argc != 2) return 2;
  HMODULE dll = LoadLibraryA(argv[1]);
  if (!dll) return 3;
  unsigned char *base = (unsigned char *)dll;
  Allocate allocate = (Allocate)(base + 0x1104b4);
  Merge merge = (Merge)(base + 0x15d718);
  unsigned count, additions;
  while (scanf("%u %u", &count, &additions) == 2) {
    if (count > 32 || additions > 32) return 4;
    Vector original = {0}, incoming = {0};
    original.count = original.capacity = count;
    incoming.count = incoming.capacity = additions;
    if (count && allocate(count, (void **)&original.data) < 0) return 5;
    if (additions) {
      incoming.data = calloc(additions, sizeof(Span));
      if (!incoming.data) return 6;
    }
    for (unsigned index = 0; index < count + additions; index++) {
      Span *item = index < count ? &original.data[index] : &incoming.data[index - count];
      if (scanf("%u %u %u", &item->start, &item->length, &item->marker) != 3) return 7;
    }
    int status = merge(0, &original, &incoming);
    printf("{\"status\":%d,\"spans\":[", status);
    for (size_t index = 0; index < original.count; index++) {
      Span *item = &original.data[index];
      printf("%s[%u,%u,%u]", index ? "," : "", item->start, item->length, item->marker);
    }
    puts("]}");
    free(incoming.data);
    /* 原函数使用 DLL 的分配器；输出在隔离进程退出时统一释放，避免跨运行库释放。 */
  }
  return 0;
}
