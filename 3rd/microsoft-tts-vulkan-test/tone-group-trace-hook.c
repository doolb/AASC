/* 仅在隔离 Wine 参考进程中记录真实第三声组；独立服务不加载此文件。 */
typedef int (__cdecl *ToneGroupFn)(void *, void *, void *);
static ToneGroupFn original_tone_group;

static int __cdecl trace_tone_group(void *self, void *syllables, void *context) {
  InterlockedIncrement(&tone_group_active);
  AcquireSRWLockExclusive(&tone_group_lock);
  LONG number = InterlockedIncrement(&tone_group_calls);
  int failed = !syllables || !context;
  char dir[2048], name[2200];
  DWORD size = GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR", dir, sizeof(dir));
  if (!size || size >= sizeof(dir)) failed = 1;
  unsigned count = context ? *(unsigned *)((char *)context + 8) : 0;
  unsigned total = context ? *(unsigned *)((char *)context + 12) : 0;
  char *groups = context ? *(char **)context : NULL;
  if (!groups || !count || count > 1024 || !total || total > 4096) failed = 1;
  unsigned sum = 0;
  if (!failed) for (unsigned i = 0; i < count; i++) {
    unsigned length = *(unsigned *)(groups + i * 12);
    if (!length || length > total || sum > total - length) { failed = 1; break; }
    sum += length;
  }
  if (sum != total) failed = 1;
  FILE *file = NULL;
  if (!failed) {
    int length = snprintf(name, sizeof(name), "%s\\tone-group-%ld.txt", dir, (long)number);
    if (length < 0 || (size_t)length >= sizeof(name) || !(file = fopen(name, "wb"))) failed = 1;
  }
  if (file) {
    fprintf(file, "groups %u %u", count, total);
    for (unsigned i = 0; i < count; i++) fprintf(file, " %u", *(unsigned *)(groups + i * 12));
    fprintf(file, "\nbefore");
    for (unsigned i = 0; i < total; i++) fprintf(file, " %d", *(int *)((char *)syllables + (size_t)i * 0x308 + 0x304));
    fprintf(file, "\n");
  }
  /* 即使采集校验失败也执行原函数，避免改变被观测的合成行为。 */
  int result = original_tone_group(self, syllables, context);
  if (file) {
    fprintf(file, "after %d", result);
    for (unsigned i = 0; i < total; i++) fprintf(file, " %d", *(int *)((char *)syllables + (size_t)i * 0x308 + 0x304));
    fprintf(file, "\n");
    if (ferror(file)) failed = 1;
    if (fclose(file)) failed = 1;
  }
  if (failed) InterlockedIncrement(&tone_group_failed); else InterlockedIncrement(&tone_group_saved);
  ReleaseSRWLockExclusive(&tone_group_lock);
  InterlockedDecrement(&tone_group_active);
  return result;
}

static int install_tone_group_trace(void) {
  HMODULE module = GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
  if (!module) return 0;
  unsigned char *entry = (unsigned char *)module + 0x2256a0;
  const unsigned char expected[15] = {0x48,0x8b,0xc4,0x48,0x89,0x58,0x08,0x48,0x89,0x68,0x10,0x48,0x89,0x70,0x18};
  if (memcmp(entry, expected, sizeof(expected))) return 0;
  unsigned char *trampoline = VirtualAlloc(NULL, 29, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
  if (!trampoline) return 0;
  memcpy(trampoline, entry, 15);
  trampoline[15] = 0xff; trampoline[16] = 0x25; memset(trampoline + 17, 0, 4);
  uintptr_t back = (uintptr_t)entry + 15; memcpy(trampoline + 21, &back, 8);
  original_tone_group = (ToneGroupFn)trampoline;
  unsigned char patch[15] = {0x48,0xb8}; uintptr_t target = (uintptr_t)trace_tone_group;
  memcpy(patch + 2, &target, 8); patch[10] = 0xff; patch[11] = 0xe0;
  patch[12] = patch[13] = patch[14] = 0x90;
  DWORD old;
  if (!VirtualProtect(entry, sizeof(patch), PAGE_EXECUTE_READWRITE, &old)) return 0;
  memcpy(entry, patch, sizeof(patch));
  VirtualProtect(entry, sizeof(patch), old, &old);
  FlushInstructionCache(GetCurrentProcess(), entry, sizeof(patch));
  return 1;
}
