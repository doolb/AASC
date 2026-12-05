/* 只在隔离参考中，用真实拼读资源探测原 199840 大写词决策。 */
static volatile LONG spell_decision_started;
static void probe_original_spell_decision(void *self, const wchar_t *token) {
  if (!self || !token || wcscmp(token, L"A/SPELL") != 0 || InterlockedCompareExchange(&spell_decision_started, 1, 0) != 0) return;
  HMODULE module = GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
  void *provider = *(void **)((char *)self + 0x10), *spell = provider ? *(void **)((char *)provider + 0x20) : NULL;
  char directory[2048], filename[2200]; DWORD size = GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR", directory, sizeof(directory));
  if (!module || !spell || !size || size >= sizeof(directory)) return;
  int path_length = snprintf(filename, sizeof(filename), "%s\\spellout-decision-probe.txt", directory);
  if (path_length < 0 || (size_t)path_length >= sizeof(filename)) return;
  FILE *file = fopen(filename, "wb"); if (!file) return;
  typedef int (__cdecl *DecisionFn)(void *, const wchar_t *);
  DecisionFn decide = (DecisionFn)((uintptr_t)module + 0x199840);
  unsigned index = 0; int failed = fprintf(file, "cases=8582\n") < 0;
  wchar_t word[128];
  for (unsigned length = 5; length <= 12 && !failed; length++) {
    for (unsigned mask = 0; mask < (1u << length); mask++) {
      for (unsigned i = 0; i < length; i++) word[i] = (mask & (1u << i)) ? L'A' : L'B';
      word[length] = 0; int value = decide(spell, word);
      if ((value != 0 && value != 1) || fprintf(file, "case %u %d\n", index++, value) < 0) { failed = 1; break; }
    }
  }
  /* 覆盖 26 个字母在两种背景及每个位置上的资源类别。 */
  for (unsigned letter = 0; letter < 26 && !failed; letter++) for (unsigned position = 0; position < 8 && !failed; position++) for (unsigned background = 0; background < 2; background++) {
    for (unsigned i = 0; i < 8; i++) word[i] = background ? L'A' : L'B';
    word[position] = (wchar_t)(L'A' + letter); word[8] = 0; int value = decide(spell, word);
    if ((value != 0 && value != 1) || fprintf(file, "case %u %d\n", index++, value) < 0) { failed = 1; break; }
  }
  const unsigned lengths[6] = {13, 13, 32, 32, 127, 127};
  for (unsigned sample = 0; sample < 6 && !failed; sample++) {
    for (unsigned i = 0; i < lengths[sample]; i++) word[i] = sample % 2 ? (i % 2 ? L'A' : L'B') : L'B';
    word[lengths[sample]] = 0; int value = decide(spell, word);
    if ((value != 0 && value != 1) || fprintf(file, "case %u %d\n", index++, value) < 0) failed = 1;
  }
  if (!failed && index == 8582) fprintf(file, "end=8582\n");
  fclose(file);
}
