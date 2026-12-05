/* 隔离参考：只记录复合词搜索内的原评分查询。 */
typedef int (__cdecl *CompoundScoreFn)(void *, const wchar_t *, double *);
static CompoundScoreFn original_compound_score;
static int __cdecl trace_compound_score(void *model, const wchar_t *text, double *output) {
  HMODULE module = GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
  uintptr_t address = (uintptr_t)__builtin_return_address(0), base = (uintptr_t)module;
  uintptr_t caller = module && address >= base && address < base + 0x5b0000 ? address - base : 0;
  if (caller != 0x21d635 && caller != 0x21a950) return original_compound_score(model, text, output);
  InterlockedIncrement(&compound_score_active); LONG number = InterlockedIncrement(&compound_score_calls);
  wchar_t word[501] = {0}; unsigned length = 0; int failed = !model || !text || !output || number > 8192;
  if (!failed) { while (length < 500 && text[length]) { word[length] = text[length]; length++; } if (!length || text[length]) failed = 1; }
  unsigned count = model ? *(unsigned *)((char *)model + 8) : 0, maximum = model ? *(unsigned *)((char *)model + 0x28) : 0;
  int status = original_compound_score(model, text, output); uint64_t score = 0;
  if (status == 0 && output) { memcpy(&score, output, sizeof(score)); if (((score >> 52) & 0x7ff) == 0x7ff) failed = 1; }
  char directory[2048], filename[2200]; DWORD size = GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR", directory, sizeof(directory));
  if (!size || size >= sizeof(directory)) failed = 1;
  AcquireSRWLockExclusive(&compound_score_lock); FILE *file = NULL;
  if (!failed) {
    int name_length = snprintf(filename, sizeof(filename), "%s\\compound-score-%ld.txt", directory, (long)number);
    if (name_length < 0 || (size_t)name_length >= sizeof(filename) || !(file = fopen(filename, "wb"))) failed = 1;
  }
  if (file) {
    if (fprintf(file, "status=%d caller=%u count=%u maximum=%u score=%016llx text=", status, (unsigned)caller, count, maximum, (unsigned long long)score) < 0) failed = 1;
    for (unsigned i = 0; i < length; i++) if (fprintf(file, "%04x", (unsigned)word[i]) < 0) failed = 1;
    if (fprintf(file, "\n") < 0 || ferror(file)) failed = 1;
    if (fclose(file)) failed = 1;
  }
  if (failed) InterlockedIncrement(&compound_score_failed); else InterlockedIncrement(&compound_score_saved);
  ReleaseSRWLockExclusive(&compound_score_lock); InterlockedDecrement(&compound_score_active); return status;
}
static int install_compound_score_trace(void) {
  HMODULE module = GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll"); if (!module) return 0;
  unsigned char *entry = (unsigned char *)module + 0x19b2d0;
  const unsigned char expected[14] = {0x48,0x89,0x5c,0x24,0x08,0x48,0x89,0x6c,0x24,0x18,0x56,0x57,0x41,0x56};
  if (memcmp(entry, expected, sizeof(expected))) return 0;
  unsigned char *trampoline = VirtualAlloc(NULL, 28, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE); if (!trampoline) return 0;
  memcpy(trampoline, entry, 14); trampoline[14] = 0xff; trampoline[15] = 0x25; memset(trampoline + 16, 0, 4);
  uintptr_t back = (uintptr_t)entry + 14; memcpy(trampoline + 20, &back, 8); original_compound_score = (CompoundScoreFn)trampoline;
  unsigned char patch[14] = {0x48,0xb8}; uintptr_t target = (uintptr_t)trace_compound_score; memcpy(patch + 2, &target, 8);
  patch[10] = 0xff; patch[11] = 0xe0; patch[12] = patch[13] = 0x90;
  DWORD old; if (!VirtualProtect(entry, sizeof(patch), PAGE_EXECUTE_READWRITE, &old)) return 0;
  memcpy(entry, patch, sizeof(patch)); VirtualProtect(entry, sizeof(patch), old, &old); FlushInstructionCache(GetCurrentProcess(), entry, sizeof(patch)); return 1;
}
