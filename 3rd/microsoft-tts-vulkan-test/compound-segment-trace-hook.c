/* 隔离参考：原复合词分解返回后，读取受限输出链。 */
typedef int (__cdecl *CompoundSegmentFn)(void *, const wchar_t *, void *, void *);
static CompoundSegmentFn original_compound_segment;
static int __cdecl trace_compound_segment(void *self, const wchar_t *text, void *attributes, void *result) {
  InterlockedIncrement(&compound_segment_active);
  int status = original_compound_segment(self, text, attributes, result);
  AcquireSRWLockExclusive(&compound_segment_lock);
  LONG number = InterlockedIncrement(&compound_segment_calls);
  int failed = !self || !text || !*text || !result;
  const wchar_t *parts[128]; uintptr_t *seen[128], *node = NULL; unsigned count = 0;
  if (!failed && status == 0) node = *(uintptr_t **)result;
  while (node && !failed) {
    if (count >= 128 || !node[2]) { failed = 1; break; }
    for (unsigned i = 0; i < count; i++) if (seen[i] == node) failed = 1;
    if (failed) break;
    seen[count] = node; parts[count++] = (const wchar_t *)node[2]; node = (uintptr_t *)node[0];
  }
  if (status == 0 && !count) failed = 1;
  char directory[2048], filename[2200]; DWORD size = GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR", directory, sizeof(directory));
  if (!size || size >= sizeof(directory)) failed = 1;
  FILE *file = NULL;
  if (!failed) {
    int length = snprintf(filename, sizeof(filename), "%s\\compound-segment-%ld.txt", directory, (long)number);
    if (length < 0 || (size_t)length >= sizeof(filename) || !(file = fopen(filename, "wb"))) failed = 1;
  }
  if (file) {
    if (fprintf(file, "status=%d count=%u text=", status, count) < 0) failed = 1;
    unsigned length = 0; while (length < 1024 && text[length]) { if (fprintf(file, "%04x", (unsigned)text[length]) < 0) failed = 1; length++; }
    if (!length || length >= 1024 || fprintf(file, "\n") < 0) failed = 1;
    for (unsigned i = 0; i < count; i++) {
      if (fprintf(file, "part=") < 0) failed = 1;
      unsigned j = 0; while (j < 512 && parts[i][j]) { if (fprintf(file, "%04x", (unsigned)parts[i][j]) < 0) failed = 1; j++; }
      if (!j || j >= 512 || fprintf(file, "\n") < 0) failed = 1;
    }
    if (ferror(file)) failed = 1;
    if (fclose(file)) failed = 1;
  }
  if (failed) InterlockedIncrement(&compound_segment_failed); else InterlockedIncrement(&compound_segment_saved);
  ReleaseSRWLockExclusive(&compound_segment_lock); InterlockedDecrement(&compound_segment_active);
  return status;
}
static int install_compound_segment_trace(void) {
  HMODULE module = GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll"); if (!module) return 0;
  unsigned char *entry = (unsigned char *)module + 0x21c340;
  const unsigned char expected[15] = {0x48,0x89,0x5c,0x24,0x10,0x48,0x89,0x6c,0x24,0x20,0x4c,0x89,0x44,0x24,0x18};
  if (memcmp(entry, expected, sizeof(expected))) return 0;
  unsigned char *trampoline = VirtualAlloc(NULL, 29, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE); if (!trampoline) return 0;
  memcpy(trampoline, entry, 15); trampoline[15] = 0xff; trampoline[16] = 0x25; memset(trampoline + 17, 0, 4);
  uintptr_t back = (uintptr_t)entry + 15; memcpy(trampoline + 21, &back, 8); original_compound_segment = (CompoundSegmentFn)trampoline;
  unsigned char patch[15] = {0x48,0xb8}; uintptr_t target = (uintptr_t)trace_compound_segment; memcpy(patch + 2, &target, 8);
  patch[10] = 0xff; patch[11] = 0xe0; patch[12] = patch[13] = patch[14] = 0x90;
  DWORD old; if (!VirtualProtect(entry, sizeof(patch), PAGE_EXECUTE_READWRITE, &old)) return 0;
  memcpy(entry, patch, sizeof(patch)); VirtualProtect(entry, sizeof(patch), old, &old); FlushInstructionCache(GetCurrentProcess(), entry, sizeof(patch)); return 1;
}
