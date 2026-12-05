/* 隔离参考：记录原复合词候选检查和缓存字段，不改变原返回。 */
typedef int (__cdecl *CompoundCandidateFn)(void *, void *, void *, unsigned);
static CompoundCandidateFn original_compound_candidate;
/* 链只记录 DLL 内方法偏移；不写出对象地址或词典数据。 */
static int compound_provider_chain(void *manager, size_t offset, uintptr_t base, char *output, size_t capacity) {
  void *node = *(void **)((char *)manager + offset); size_t used = 0; unsigned count = 0; output[0] = 0;
  while (node) {
    if (++count > 32) return 0;
    void *item = *(void **)((char *)node + 0x10);
    if (item) {
      void **vtable = *(void ***)item; if (!vtable) return 0;
      uintptr_t a = (uintptr_t)vtable[0], b = (uintptr_t)vtable[1];
      if (a < base || b < base || a >= base + 0x5b0000 || b >= base + 0x5b0000) return 0;
      int n = snprintf(output + used, capacity - used, "%s%u-%u", used ? "," : "", (unsigned)(a-base), (unsigned)(b-base));
      if (n < 0 || (size_t)n >= capacity - used) return 0;
      used += (size_t)n;
    }
    node = *(void **)node;
  }
  if (!used) { if (capacity < 2) return 0; output[0] = '-'; output[1] = 0; }
  return 1;
}
static int __cdecl trace_compound_candidate(void *self, void *record, void *attributes, unsigned mode) {
  InterlockedIncrement(&compound_candidate_active);
  LONG number = InterlockedIncrement(&compound_candidate_calls);
  int failed = !self || !record || mode > 2 || number > 8192;
  wchar_t text[501] = {0}; unsigned length = 0, before[3] = {0}, after[3] = {0}; uint64_t threshold = 0, score = 0;
  unsigned language = 0, maximum = 0, provider0 = 0, provider1 = 0; char scopes[800] = {0}, providers[800] = {0};
  if (!failed) {
    /* 仅保存 DLL 内的方法偏移，不保存进程地址、模型或授权。 */
    HMODULE module = GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    uintptr_t base = (uintptr_t)module; void *provider = *(void **)((char *)self + 0x10);
    if (!module || !provider || !*(void ***)provider) failed = 1;
    else {
      void **vtable = *(void ***)provider; uintptr_t a = (uintptr_t)vtable[0], b = (uintptr_t)vtable[1];
      if (a < base || b < base || a >= base + 0x5b0000 || b >= base + 0x5b0000) failed = 1;
      else { provider0 = (unsigned)(a - base); provider1 = (unsigned)(b - base); }
      if (!compound_provider_chain(provider, 0x48, base, scopes, sizeof(scopes)) || !compound_provider_chain(provider, 0x10, base, providers, sizeof(providers))) failed = 1;
    }
    language = *(unsigned short *)((char *)self + 8); maximum = *(unsigned *)((char *)self + 0x3c);
    const wchar_t *source = *(const wchar_t **)record; length = *(unsigned *)((char *)record + 8);
    if (length > 500 || (length && !source)) failed = 1;
    else for (unsigned i = 0; i < length; i++) { text[i] = source[i]; if (!text[i]) failed = 1; }
    before[0] = *(unsigned *)((char *)record + 0x0c); before[1] = *(unsigned *)((char *)record + 0x10); before[2] = *(unsigned *)((char *)record + 0x14);
    memcpy(&threshold, (char *)self + 0x58, sizeof(threshold));
  }
  int status = original_compound_candidate(self, record, attributes, mode);
  if (record) { after[0] = *(unsigned *)((char *)record + 0x0c); after[1] = *(unsigned *)((char *)record + 0x10); after[2] = *(unsigned *)((char *)record + 0x14); memcpy(&score, (char *)record + 0x18, sizeof(score)); }
  char directory[2048], filename[2200]; DWORD size = GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR", directory, sizeof(directory));
  if (!size || size >= sizeof(directory)) failed = 1;
  AcquireSRWLockExclusive(&compound_candidate_lock); FILE *file = NULL;
  if (!failed) {
    int name_length = snprintf(filename, sizeof(filename), "%s\\compound-candidate-%ld.txt", directory, (long)number);
    if (name_length < 0 || (size_t)name_length >= sizeof(filename) || !(file = fopen(filename, "wb"))) failed = 1;
  }
  if (file) {
    if (fprintf(file, "status=%d mode=%u before=%u,%u,%u after=%u,%u,%u threshold=%016llx score=%016llx language=%u maximum=%u provider=%u,%u scopes=%s providers=%s text=", status, mode, before[0], before[1], before[2], after[0], after[1], after[2], (unsigned long long)threshold, (unsigned long long)score, language, maximum, provider0, provider1, scopes, providers) < 0) failed = 1;
    if (!length && fprintf(file, "-") < 0) failed = 1;
    for (unsigned i = 0; i < length; i++) if (fprintf(file, "%04x", (unsigned)text[i]) < 0) failed = 1;
    if (fprintf(file, "\n") < 0 || ferror(file)) failed = 1;
    if (fclose(file)) failed = 1;
  }
  if (failed) InterlockedIncrement(&compound_candidate_failed); else InterlockedIncrement(&compound_candidate_saved);
  ReleaseSRWLockExclusive(&compound_candidate_lock); InterlockedDecrement(&compound_candidate_active); return status;
}
static int install_compound_candidate_trace(void) {
  HMODULE module = GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll"); if (!module) return 0;
  unsigned char *entry = (unsigned char *)module + 0x21d31c;
  const unsigned char expected[16] = {0x48,0x89,0x5c,0x24,0x20,0x55,0x56,0x57,0x41,0x54,0x41,0x55,0x41,0x56,0x41,0x57};
  if (memcmp(entry, expected, sizeof(expected))) return 0;
  unsigned char *trampoline = VirtualAlloc(NULL, 30, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE); if (!trampoline) return 0;
  memcpy(trampoline, entry, 16); trampoline[16] = 0xff; trampoline[17] = 0x25; memset(trampoline + 18, 0, 4);
  uintptr_t back = (uintptr_t)entry + 16; memcpy(trampoline + 22, &back, 8); original_compound_candidate = (CompoundCandidateFn)trampoline;
  unsigned char patch[16] = {0x48,0xb8}; uintptr_t target = (uintptr_t)trace_compound_candidate; memcpy(patch + 2, &target, 8);
  patch[10] = 0xff; patch[11] = 0xe0; patch[12] = patch[13] = patch[14] = patch[15] = 0x90;
  DWORD old; if (!VirtualProtect(entry, sizeof(patch), PAGE_EXECUTE_READWRITE, &old)) return 0;
  memcpy(entry, patch, sizeof(patch)); VirtualProtect(entry, sizeof(patch), old, &old); FlushInstructionCache(GetCurrentProcess(), entry, sizeof(patch)); return 1;
}
