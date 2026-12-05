/* 隔离参考：记录原复合词候选检查和缓存字段，不改变原返回。 */
typedef int (__cdecl *CompoundCandidateFn)(void *, void *, void *, unsigned);
static CompoundCandidateFn original_compound_candidate;
typedef int (__cdecl *CompoundProviderFn)(void *, const wchar_t *, unsigned short, unsigned, void *);
static CompoundProviderFn original_compound_provider0, original_compound_provider1;
typedef int (__cdecl *CompoundStemFn)(void *, const wchar_t *, unsigned, unsigned, void *);
static CompoundStemFn original_compound_stem;
typedef int (__cdecl *CompoundMorphFn)(void *, const wchar_t *, unsigned, void *);
static CompoundMorphFn original_compound_morph;
typedef int (__cdecl *CompoundApplyFn)(void *, void *, void *);
static CompoundApplyFn original_compound_apply;
typedef int (__cdecl *CompoundStemLexFn)(void *, const wchar_t *, unsigned short, unsigned, unsigned, void *);
static CompoundStemLexFn original_compound_stem_lex;
typedef int (__cdecl *CompoundSelectFn)(void *, const wchar_t *, const wchar_t *);
static CompoundSelectFn original_compound_select;
static DWORD compound_provider_tls = TLS_OUT_OF_INDEXES;
typedef struct { unsigned method, length, inner, filter, language, select; uint64_t ratio; int status; wchar_t text[129]; } CompoundProviderEvent;
typedef struct { unsigned count, characters; int failed; CompoundProviderEvent events[64]; } CompoundProviderContext;
static int compound_selector_rules_saved;
static int compound_morphology_rules_saved;
static int compound_write_wide(FILE *file, const wchar_t *text, unsigned maximum) {
  if (!text || !*text) return fprintf(file, "-") >= 0;
  unsigned length = 0;
  while (length < maximum && text[length]) { if (fprintf(file, "%04x", (unsigned)text[length]) < 0) return 0; length++; }
  return !text[length];
}
/* 规则快照仅用于隔离参考；独立引擎不得读取或分发该文件。 */
static int compound_save_selector_rules(void *self) {
  int ok = 1; AcquireSRWLockExclusive(&compound_candidate_lock);
  if (!compound_selector_rules_saved) {
    char directory[2048], filename[2200]; DWORD size = GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR", directory, sizeof(directory));
    size_t count = *(size_t *)((char *)self + 0x10); void **rules = *(void ***)((char *)self + 8); FILE *file = NULL;
    if (!size || size >= sizeof(directory) || count > 64 || (count && !rules)) ok = 0;
    if (ok) {
      int n = snprintf(filename, sizeof(filename), "%s\\compound-selector-rules.txt", directory);
      if (n < 0 || (size_t)n >= sizeof(filename) || !(file = fopen(filename, "wb"))) ok = 0;
    }
    if (file) {
      if (fprintf(file, "rules=%u\n", (unsigned)count) < 0) ok = 0;
      for (unsigned i = 0; i < count && ok; i++) {
        char *rule = rules[i]; if (!rule) { ok = 0; break; }
        const wchar_t *pattern = *(const wchar_t **)(rule + 0x10); size_t length = *(size_t *)(rule + 0x28);
        const wchar_t **choices = *(const wchar_t ***)(rule + 0x30); size_t choices_count = *(size_t *)(rule + 0x38);
        if (length > 128 || choices_count > 64 || (choices_count && !choices) || (length && !pattern)) { ok = 0; break; }
        if (fprintf(file, "rule=%u weight=%d length=%u choices=%u pattern=", i, *(int *)(rule + 0x50), (unsigned)length, (unsigned)choices_count) < 0 ||
            !compound_write_wide(file, pattern, 128) || fprintf(file, "\n") < 0) { ok = 0; break; }
        if (pattern && wcslen(pattern) != length) { ok = 0; break; }
        for (unsigned j = 0; j < choices_count && ok; j++) {
          if (fprintf(file, "choice=%u,%u text=", i, j) < 0 || !compound_write_wide(file, choices[j], 128) || fprintf(file, "\n") < 0) ok = 0;
        }
      }
      if (ok && fprintf(file, "end=%u\n", (unsigned)count) < 0) ok = 0;
      if (ferror(file)) ok = 0;
      if (fclose(file)) ok = 0;
    }
    if (ok) compound_selector_rules_saved = 1;
  }
  ReleaseSRWLockExclusive(&compound_candidate_lock); return ok;
}
/* 只采集已初始化的 EnUS 静态规则，文件不供独立运行时读取。 */
static int compound_save_morphology_rules(void *self) {
  int ok = 1; AcquireSRWLockExclusive(&compound_candidate_lock);
  if (!compound_morphology_rules_saved) {
    HMODULE module = GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    unsigned char *rules = self ? *(unsigned char **)((char *)self + 0x40) : NULL;
    char directory[2048], filename[2200]; DWORD size = GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR", directory, sizeof(directory)); FILE *file = NULL;
    if (!module || rules != (unsigned char *)module + 0x56dbb0 || !size || size >= sizeof(directory)) ok = 0;
    if (ok) {
      int n = snprintf(filename, sizeof(filename), "%s\\compound-morphology-rules.txt", directory);
      if (n < 0 || (size_t)n >= sizeof(filename) || !(file = fopen(filename, "wb"))) ok = 0;
    }
    if (file) {
      if (fprintf(file, "rules=32\n") < 0) ok = 0;
      for (unsigned i = 0; i < 32 && ok; i++) {
        unsigned char *row = rules + i * 0x90; unsigned count = *(unsigned short *)(row + 0x88), flags = *(unsigned *)(row + 0x8c);
        if (count > 4 || flags > 31) { ok = 0; break; }
        if (fprintf(file, "rule=%u flags=%u transitions=%u phones=", i, flags, count) < 0 || !compound_write_wide(file, (const wchar_t *)row, 20) || fprintf(file, "\n") < 0) { ok = 0; break; }
        for (unsigned j = 0; j < count; j++) {
          unsigned from = *(unsigned short *)(row + 0x38 + j * 0x18), to = *(unsigned short *)(row + 0x3a + j * 0x18);
          if (fprintf(file, "transition=%u,%u from=%u to=%u\n", i, j, from, to) < 0) ok = 0;
        }
      }
      if (ok && fprintf(file, "end=32\n") < 0) ok = 0;
      if (ferror(file)) ok = 0;
      if (fclose(file)) ok = 0;
    }
    if (ok) compound_morphology_rules_saved = 1;
  }
  ReleaseSRWLockExclusive(&compound_candidate_lock); return ok;
}
/* 同一线程上允许嵌套候选；包装器不得额外调用原提供器或触碰其输出。 */
static int trace_compound_provider(CompoundProviderFn original, unsigned method, void *self, const wchar_t *text, unsigned short language, unsigned flags, void *output) {
  CompoundProviderContext *context = compound_provider_tls == TLS_OUT_OF_INDEXES ? NULL : TlsGetValue(compound_provider_tls);
  if (!context) return original(self, text, language, flags, output);
  CompoundProviderEvent *event = NULL;
  if (!text || context->count >= 64) context->failed = 1;
  else {
    event = &context->events[context->count++]; event->method = method;
    while (event->length < 128 && text[event->length]) { event->text[event->length] = text[event->length]; event->length++; }
    if (!event->length || text[event->length]) context->failed = 1;
    context->characters += event->length; if (context->characters > 2400) context->failed = 1;
  }
  int status = original(self, text, language, flags, output);
  if (event) event->status = status;
  return status;
}
static int __cdecl trace_compound_provider0(void *self, const wchar_t *text, unsigned short language, unsigned flags, void *output) {
  return trace_compound_provider(original_compound_provider0, 0, self, text, language, flags, output);
}
static int __cdecl trace_compound_provider1(void *self, const wchar_t *text, unsigned short language, unsigned flags, void *output) {
  CompoundProviderContext *context = compound_provider_tls == TLS_OUT_OF_INDEXES ? NULL : TlsGetValue(compound_provider_tls);
  if (context && (language != 1033 || !compound_save_morphology_rules(self))) context->failed = 1;
  return trace_compound_provider(original_compound_provider1, 1, self, text, language, flags, output);
}
static void compound_record_output_chain(CompoundProviderContext *context, void *output, unsigned method) {
  void *node = output ? *(void **)((char *)output + 0x10) : NULL; unsigned count = 0;
  if (!output || !node) context->failed = 1;
  while (node) {
    if (++count > 16 || context->count >= 64) { context->failed = 1; break; }
    CompoundProviderEvent *kept = &context->events[context->count++]; kept->method = method;
    unsigned attribute = *(unsigned *)((char *)node + 0x10); if (attribute > 65535) context->failed = 1; kept->status = (int)attribute;
    const wchar_t *source = (const wchar_t *)((char *)node + 0x14);
    while (kept->length < 128 && source[kept->length]) { kept->text[kept->length] = source[kept->length]; kept->length++; }
    if (!kept->length || source[kept->length]) context->failed = 1;
    context->characters += kept->length; if (context->characters > 2400) context->failed = 1;
    node = *(void **)node;
  }
}
static int __cdecl trace_compound_morph(void *self, const wchar_t *text, unsigned flags, void *output) {
  CompoundProviderContext *context = compound_provider_tls == TLS_OUT_OF_INDEXES ? NULL : TlsGetValue(compound_provider_tls);
  if (!context) return original_compound_morph(self, text, flags, output);
  CompoundProviderEvent *event = NULL;
  if (!text || context->count >= 64) context->failed = 1;
  else {
    event = &context->events[context->count++]; event->method = 7;
    while (event->length < 128 && text[event->length]) { event->text[event->length] = text[event->length]; event->length++; }
    if (!event->length || text[event->length]) context->failed = 1;
    context->characters += event->length; if (context->characters > 2400) context->failed = 1;
  }
  int status = original_compound_morph(self, text, flags, output);
  if (event) event->status = status;
  if (status >= 0) compound_record_output_chain(context, output, 8);
  return status;
}
static int __cdecl trace_compound_apply(void *self, void *rules, void *output) {
  CompoundProviderContext *context = compound_provider_tls == TLS_OUT_OF_INDEXES ? NULL : TlsGetValue(compound_provider_tls);
  if (!context) return original_compound_apply(self, rules, output);
  CompoundProviderEvent *event = NULL;
  if (!self || !rules || context->count >= 64) context->failed = 1;
  else {
    event = &context->events[context->count++]; event->method = 11;
    uintptr_t table = (uintptr_t)*(void **)((char *)self + 0x40); void *node = *(void **)rules;
    while (node) {
      uintptr_t row = (uintptr_t)*(void **)((char *)node + 0x10);
      if (event->length >= 16 || row < table || row >= table + 32 * 0x90 || (row - table) % 0x90) { context->failed = 1; break; }
      event->text[event->length++] = (wchar_t)(1 + (row - table) / 0x90); node = *(void **)node;
    }
    if (!event->length) context->failed = 1;
    context->characters += event->length; if (context->characters > 2400) context->failed = 1;
  }
  compound_record_output_chain(context, output, 9);
  int status = original_compound_apply(self, rules, output);
  if (event) event->status = status;
  if (status >= 0) compound_record_output_chain(context, output, 10);
  return status;
}
static int __cdecl trace_compound_stem(void *self, const wchar_t *text, unsigned length, unsigned flags, void *output) {
  CompoundProviderContext *context = compound_provider_tls == TLS_OUT_OF_INDEXES ? NULL : TlsGetValue(compound_provider_tls);
  if (!context) return original_compound_stem(self, text, length, flags, output);
  CompoundProviderEvent *event = NULL;
  if (!self || !text || !length || length > 128 || context->count >= 64) context->failed = 1;
  else {
    event = &context->events[context->count++]; event->method = 2; event->length = length;
    for (unsigned i = 0; i < length; i++) { event->text[i] = text[i]; if (!text[i]) context->failed = 1; }
    context->characters += length; if (context->characters > 2400) context->failed = 1;
    /* 只记录内部虚方法相对偏移及数值参数，禁止写出对象地址。 */
    HMODULE module = GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    uintptr_t base = (uintptr_t)module; void *inner = *(void **)((char *)self + 0x28);
    if (!module || !inner || !*(void ***)inner) context->failed = 1;
    else {
      uintptr_t method = (uintptr_t)(*(void ***)inner)[5];
      if (method < base || method >= base + 0x5b0000) context->failed = 1;
      else event->inner = (unsigned)(method - base);
    }
    event->filter = *(unsigned *)((char *)self + 0x30); event->language = *(unsigned short *)((char *)self + 0x34);
    void *selector = *(void **)((char *)self + 0x48);
    if (selector) {
      void **vtable = *(void ***)selector;
      if (!vtable) context->failed = 1;
      else {
        uintptr_t method = (uintptr_t)vtable[14];
        if (method < base || method >= base + 0x5b0000) context->failed = 1;
        else event->select = (unsigned)(method - base);
      }
    }
  }
  int status = original_compound_stem(self, text, length, flags, output);
  if (event) event->status = status;
  if (status >= 0) compound_record_output_chain(context, output, 6);
  return status;
}
static int __cdecl trace_compound_stem_lex(void *self, const wchar_t *text, unsigned short language, unsigned flags, unsigned filter, void *output) {
  HMODULE module = GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
  uintptr_t caller = (uintptr_t)__builtin_return_address(0), base = (uintptr_t)module;
  CompoundProviderContext *context = compound_provider_tls == TLS_OUT_OF_INDEXES ? NULL : TlsGetValue(compound_provider_tls);
  if (!context || !module || (caller != base + 0x1f3c32 && caller != base + 0x1f3d2a)) return original_compound_stem_lex(self, text, language, flags, filter, output);
  CompoundProviderEvent *event = NULL;
  if (!text || context->count >= 64) context->failed = 1;
  else {
    event = &context->events[context->count++]; event->method = 3;
    while (event->length < 128 && text[event->length]) { event->text[event->length] = text[event->length]; event->length++; }
    if (!event->length || text[event->length]) context->failed = 1;
    context->characters += event->length; if (context->characters > 2400) context->failed = 1;
    event->inner = flags; event->filter = filter; event->language = language;
  }
  int status = original_compound_stem_lex(self, text, language, flags, filter, output);
  if (event) event->status = status;
  return status;
}
static int __cdecl trace_compound_select(void *self, const wchar_t *word, const wchar_t *phones) {
  HMODULE module = GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
  uintptr_t caller = (uintptr_t)__builtin_return_address(0), base = (uintptr_t)module;
  CompoundProviderContext *context = compound_provider_tls == TLS_OUT_OF_INDEXES ? NULL : TlsGetValue(compound_provider_tls);
  if (!context || !module || caller != base + 0x1f3e40) return original_compound_select(self, word, phones);
  CompoundProviderEvent *word_event = NULL, *phone_event = NULL;
  if (!self || !word || !phones || context->count > 62) context->failed = 1;
  else {
    word_event = &context->events[context->count++]; word_event->method = 4;
    phone_event = &context->events[context->count++]; phone_event->method = 5;
    if (!compound_save_selector_rules(self)) context->failed = 1;
    size_t rules = *(size_t *)((char *)self + 0x10); void *classifier = *(void **)((char *)self + 0x28);
    if (rules > 4096 || !classifier || !*(void ***)classifier) context->failed = 1;
    else {
      void **vtable = *(void ***)classifier; uintptr_t a = (uintptr_t)vtable[5], b = (uintptr_t)vtable[6];
      if (a < base || b < base || a >= base + 0x5b0000 || b >= base + 0x5b0000) context->failed = 1;
      else { word_event->inner = (unsigned)rules; word_event->filter = (unsigned)(a-base); word_event->language = (unsigned)(b-base); }
    }
    memcpy(&word_event->ratio, (char *)self + 0x30, sizeof(word_event->ratio));
    if (((word_event->ratio >> 52) & 0x7ff) == 0x7ff) context->failed = 1;
    while (word_event->length < 128 && word[word_event->length]) { word_event->text[word_event->length] = word[word_event->length]; word_event->length++; }
    while (phone_event->length < 128 && phones[phone_event->length]) { phone_event->text[phone_event->length] = phones[phone_event->length]; phone_event->length++; }
    if (!word_event->length || word[word_event->length] || phones[phone_event->length]) context->failed = 1;
    context->characters += word_event->length + phone_event->length; if (context->characters > 2400) context->failed = 1;
  }
  int status = original_compound_select(self, word, phones);
  if (word_event) { word_event->status = status; phone_event->status = status; }
  return status;
}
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
  CompoundProviderContext context = {0}; void *previous = TlsGetValue(compound_provider_tls);
  if (!TlsSetValue(compound_provider_tls, &context)) failed = 1;
  int status = original_compound_candidate(self, record, attributes, mode);
  if (!TlsSetValue(compound_provider_tls, previous) || context.failed) failed = 1;
  if (record) { after[0] = *(unsigned *)((char *)record + 0x0c); after[1] = *(unsigned *)((char *)record + 0x10); after[2] = *(unsigned *)((char *)record + 0x14); memcpy(&score, (char *)record + 0x18, sizeof(score)); }
  char directory[2048], filename[2200]; DWORD size = GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR", directory, sizeof(directory));
  if (!size || size >= sizeof(directory)) failed = 1;
  AcquireSRWLockExclusive(&compound_candidate_lock); FILE *file = NULL;
  if (!failed) {
    int name_length = snprintf(filename, sizeof(filename), "%s\\compound-candidate-%ld.txt", directory, (long)number);
    if (name_length < 0 || (size_t)name_length >= sizeof(filename) || !(file = fopen(filename, "wb"))) failed = 1;
  }
  if (file) {
    if (fprintf(file, "status=%d mode=%u before=%u,%u,%u after=%u,%u,%u threshold=%016llx score=%016llx language=%u maximum=%u provider=%u,%u scopes=%s providers=%s lookups=", status, mode, before[0], before[1], before[2], after[0], after[1], after[2], (unsigned long long)threshold, (unsigned long long)score, language, maximum, provider0, provider1, scopes, providers) < 0) failed = 1;
    if (!context.count && fprintf(file, "-") < 0) failed = 1;
    for (unsigned i = 0; i < context.count; i++) {
      CompoundProviderEvent *event = &context.events[i];
      if (fprintf(file, "%s%u:%d:", i ? "," : "", event->method, event->status) < 0) failed = 1;
      if (!event->length && fprintf(file, "-") < 0) failed = 1;
      for (unsigned j = 0; j < event->length; j++) if (fprintf(file, "%04x", (unsigned)event->text[j]) < 0) failed = 1;
      if ((event->method == 2 || event->method == 3) && fprintf(file, "@%u-%u-%u", event->inner, event->filter, event->language) < 0) failed = 1;
      if (event->method == 2 && fprintf(file, "-%u", event->select) < 0) failed = 1;
      if (event->method == 4 && fprintf(file, "@%u-%u-%u-%016llx", event->inner, event->filter, event->language, (unsigned long long)event->ratio) < 0) failed = 1;
    }
    if (fprintf(file, " text=") < 0) failed = 1;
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
  compound_provider_tls = TlsAlloc(); if (compound_provider_tls == TLS_OUT_OF_INDEXES) return 0;
  unsigned char *provider_entries[5] = {(unsigned char *)module + 0x1a3190, (unsigned char *)module + 0x1f5590, (unsigned char *)module + 0x1f3b10, (unsigned char *)module + 0x1f32d4, (unsigned char *)module + 0x1f4254};
  const unsigned char expected0[16] = {0x48,0x89,0x5c,0x24,0x20,0x55,0x56,0x57,0x41,0x54,0x41,0x55,0x41,0x56,0x41,0x57};
  const unsigned char expected1[16] = {0x4c,0x8b,0xdc,0x49,0x89,0x5b,0x18,0x49,0x89,0x73,0x20,0x57,0x48,0x83,0xec,0x50};
  const unsigned char expected_morph[16] = {0x48,0x89,0x5c,0x24,0x18,0x55,0x56,0x57,0x41,0x54,0x41,0x55,0x41,0x56,0x41,0x57};
  const unsigned char *expectations[5] = {expected0, expected1, expected0, expected_morph, expected0};
  uintptr_t targets[5] = {(uintptr_t)trace_compound_provider0, (uintptr_t)trace_compound_provider1, (uintptr_t)trace_compound_stem, (uintptr_t)trace_compound_morph, (uintptr_t)trace_compound_apply};
  for (unsigned i = 0; i < 5; i++) {
    unsigned char *entry = provider_entries[i]; if (memcmp(entry, expectations[i], 16)) return 0;
    unsigned char *trampoline = VirtualAlloc(NULL, 30, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE); if (!trampoline) return 0;
    memcpy(trampoline, entry, 16); trampoline[16] = 0xff; trampoline[17] = 0x25; memset(trampoline + 18, 0, 4);
    uintptr_t back = (uintptr_t)entry + 16; memcpy(trampoline + 22, &back, 8);
    switch (i) {
      case 0: original_compound_provider0 = (CompoundProviderFn)trampoline; break;
      case 1: original_compound_provider1 = (CompoundProviderFn)trampoline; break;
      case 2: original_compound_stem = (CompoundStemFn)trampoline; break;
      case 3: original_compound_morph = (CompoundMorphFn)trampoline; break;
      default: original_compound_apply = (CompoundApplyFn)trampoline; break;
    }
    unsigned char patch[16] = {0x48,0xb8}; memcpy(patch + 2, &targets[i], 8);
    patch[10] = 0xff; patch[11] = 0xe0; patch[12] = patch[13] = patch[14] = patch[15] = 0x90;
    DWORD old; if (!VirtualProtect(entry, sizeof(patch), PAGE_EXECUTE_READWRITE, &old)) return 0;
    memcpy(entry, patch, sizeof(patch)); VirtualProtect(entry, sizeof(patch), old, &old); FlushInstructionCache(GetCurrentProcess(), entry, sizeof(patch));
  }
  unsigned char *lex_entry = (unsigned char *)module + 0x206b40;
  const unsigned char lex_expected[20] = {0x48,0x89,0x5c,0x24,0x18,0x55,0x57,0x41,0x54,0x41,0x56,0x41,0x57,0x48,0x81,0xec,0x60,0x01,0x00,0x00};
  if (memcmp(lex_entry, lex_expected, sizeof(lex_expected))) return 0;
  unsigned char *lex_trampoline = VirtualAlloc(NULL, 34, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE); if (!lex_trampoline) return 0;
  memcpy(lex_trampoline, lex_entry, 20); lex_trampoline[20] = 0xff; lex_trampoline[21] = 0x25; memset(lex_trampoline + 22, 0, 4);
  uintptr_t lex_back = (uintptr_t)lex_entry + 20; memcpy(lex_trampoline + 26, &lex_back, 8); original_compound_stem_lex = (CompoundStemLexFn)lex_trampoline;
  unsigned char lex_patch[20] = {0x48,0xb8}; uintptr_t lex_target = (uintptr_t)trace_compound_stem_lex; memcpy(lex_patch + 2, &lex_target, 8);
  lex_patch[10] = 0xff; lex_patch[11] = 0xe0; memset(lex_patch + 12, 0x90, 8);
  DWORD lex_old; if (!VirtualProtect(lex_entry, sizeof(lex_patch), PAGE_EXECUTE_READWRITE, &lex_old)) return 0;
  memcpy(lex_entry, lex_patch, sizeof(lex_patch)); VirtualProtect(lex_entry, sizeof(lex_patch), lex_old, &lex_old); FlushInstructionCache(GetCurrentProcess(), lex_entry, sizeof(lex_patch));
  unsigned char *select_entry = (unsigned char *)module + 0x214f70;
  const unsigned char select_expected[16] = {0x48,0x89,0x5c,0x24,0x08,0x55,0x56,0x57,0x41,0x54,0x41,0x55,0x41,0x56,0x41,0x57};
  if (memcmp(select_entry, select_expected, sizeof(select_expected))) return 0;
  unsigned char *select_trampoline = VirtualAlloc(NULL, 30, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE); if (!select_trampoline) return 0;
  memcpy(select_trampoline, select_entry, 16); select_trampoline[16] = 0xff; select_trampoline[17] = 0x25; memset(select_trampoline + 18, 0, 4);
  uintptr_t select_back = (uintptr_t)select_entry + 16; memcpy(select_trampoline + 22, &select_back, 8); original_compound_select = (CompoundSelectFn)select_trampoline;
  unsigned char select_patch[16] = {0x48,0xb8}; uintptr_t select_target = (uintptr_t)trace_compound_select; memcpy(select_patch + 2, &select_target, 8);
  select_patch[10] = 0xff; select_patch[11] = 0xe0; memset(select_patch + 12, 0x90, 4);
  DWORD select_old; if (!VirtualProtect(select_entry, sizeof(select_patch), PAGE_EXECUTE_READWRITE, &select_old)) return 0;
  memcpy(select_entry, select_patch, sizeof(select_patch)); VirtualProtect(select_entry, sizeof(select_patch), select_old, &select_old); FlushInstructionCache(GetCurrentProcess(), select_entry, sizeof(select_patch));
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
