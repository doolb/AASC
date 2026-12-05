/* 仅在隔离参考中记录实际复合词提供器的模块内方法和原调用状态。 */
static void trace_compound_context(void *self, const wchar_t *text, int status) {
  InterlockedIncrement(&compound_context_active);
  AcquireSRWLockExclusive(&compound_context_lock);
  LONG number = InterlockedIncrement(&compound_context_calls);
  HMODULE module = GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
  void *provider = self ? *(void **)((char *)self + 0x108) : NULL;
  uintptr_t *methods = provider ? *(uintptr_t **)provider : NULL;
  char directory[2048], filename[2200]; DWORD size = GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR", directory, sizeof(directory));
  int failed = !module || !self || !text || !*text || !methods || !size || size >= sizeof(directory);
  FILE *file = NULL;
  if (!failed) {
    int length = snprintf(filename, sizeof(filename), "%s\\compound-context-%ld.txt", directory, (long)number);
    if (length < 0 || (size_t)length >= sizeof(filename) || !(file = fopen(filename, "wb"))) failed = 1;
  }
  if (file) {
    if (fprintf(file, "status=%d text=", status) < 0) failed = 1;
    unsigned length = 0; while (length < 1024 && text[length]) { if (fprintf(file, "%04x", (unsigned)text[length]) < 0) failed = 1; length++; }
    if (!length || length >= 1024 || fprintf(file, "\nmethods") < 0) failed = 1;
    for (unsigned i = 0; i < 13; i++) {
      uintptr_t value = methods[i], base = (uintptr_t)module;
      long long offset = value >= base && value < base + 0x5b0000 ? (long long)(value - base) : -1;
      if (fprintf(file, " %lld", offset) < 0) failed = 1;
    }
    if (fprintf(file, "\n") < 0 || ferror(file)) failed = 1;
    if (fclose(file)) failed = 1;
  }
  if (failed) InterlockedIncrement(&compound_context_failed); else InterlockedIncrement(&compound_context_saved);
  ReleaseSRWLockExclusive(&compound_context_lock);
  InterlockedDecrement(&compound_context_active);
}
