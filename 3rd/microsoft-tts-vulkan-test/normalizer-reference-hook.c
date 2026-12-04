/* 仅插入隔离参考代理，复用已初始化原规范化器采样人工无属性输入。 */
typedef int (__cdecl *NormalizerReferenceFn)(void *, const wchar_t *, const wchar_t *, void *, void *);
static NormalizerReferenceFn original_normalizer_reference;
static volatile LONG normalizer_batch_started;

static void capture_normalizer_batch(void *self)
{
    if (InterlockedCompareExchange(&normalizer_batch_started, 1, 0) != 0) return;
    char directory[2048], input_name[2200], temporary[2200], result_name[2200], line[8192];
    DWORD size = GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR", directory, sizeof(directory));
    if (!size || size >= sizeof(directory)) return;
    snprintf(input_name, sizeof(input_name), "%s\\normalizer-inputs.txt", directory);
    snprintf(temporary, sizeof(temporary), "%s\\normalizer-reference.tmp", directory);
    snprintf(result_name, sizeof(result_name), "%s\\normalizer-reference.txt", directory);
    FILE *input = fopen(input_name, "rb"), *output = fopen(temporary, "wb");
    if (!input || !output) { if (input) fclose(input); if (output) fclose(output); return; }
    int failed = 0;
    while (fgets(line, sizeof(line), input)) {
        line[strcspn(line, "\r\n")] = 0;
        char *separator = strchr(line, '\t');
        if (!separator) { failed = 1; break; }
        *separator++ = 0;
        wchar_t text[1025], scope[256];
        if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, line, -1, scope, 256) ||
            !MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, separator, -1, text, 1025)) { failed = 1; break; }
        // 节点和字符串由原DLL分配，只在隔离进程退出时释放，避免跨运行库释放。
        uintptr_t list[6] = {0}; list[5] = 10;
        int status = original_normalizer_reference(self, text, scope, NULL, list);
        size_t count = list[2]; uintptr_t *node = (uintptr_t *)list[0];
        if (count > 1024 || (count && !node)) { failed = 1; break; }
        fprintf(output, "status=%d scope=", status);
        for (size_t index = 0; scope[index]; index++) fprintf(output, "%04x", (unsigned)scope[index]);
        fprintf(output, " text=");
        for (size_t index = 0; text[index]; index++) fprintf(output, "%04x", (unsigned)text[index]);
        fprintf(output, " count=%zu", count);
        for (size_t index = 0; index < count; index++) {
            if (!node || !node[2]) { failed = 1; break; }
            const wchar_t *word = (const wchar_t *)node[2];
            fprintf(output, " word=");
            for (unsigned at = 0; at < 1024 && word[at]; at++) fprintf(output, "%04x", (unsigned)word[at]);
            node = (uintptr_t *)node[0];
        }
        fprintf(output, "\n");
        if (failed) break;
    }
    if (ferror(input) || ferror(output)) failed = 1;
    if (fclose(input) != 0) failed = 1;
    if (fclose(output) != 0) failed = 1;
    if (!failed) MoveFileExA(temporary, result_name, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH);
}

static int __cdecl trace_normalizer_reference(void *self, const wchar_t *text, const wchar_t *scope, void *attributes, void *list)
{
    int status = original_normalizer_reference(self, text, scope, attributes, list);
    capture_normalizer_batch(self);
    return status;
}

static int install_normalizer_reference(void)
{
    HMODULE module = GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    if (!module) return 0;
    unsigned char *entry = (unsigned char *)module + 0x1eff30;
    const unsigned char expected[15] = {0x48,0x8b,0xc4,0x48,0x89,0x58,0x08,0x48,0x89,0x68,0x10,0x48,0x89,0x70,0x18};
    if (memcmp(entry, expected, sizeof(expected))) return 0;
    unsigned char *trampoline = VirtualAlloc(NULL, 29, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
    if (!trampoline) return 0;
    memcpy(trampoline, entry, 15); trampoline[15] = 0xff; trampoline[16] = 0x25; memset(trampoline + 17, 0, 4);
    uintptr_t back = (uintptr_t)entry + 15; memcpy(trampoline + 21, &back, 8);
    original_normalizer_reference = (NormalizerReferenceFn)trampoline;
    unsigned char patch[15] = {0x48, 0xb8};
    uintptr_t target = (uintptr_t)trace_normalizer_reference; memcpy(patch + 2, &target, 8);
    patch[10] = 0xff; patch[11] = 0xe0; patch[12] = patch[13] = patch[14] = 0x90;
    DWORD previous;
    if (!VirtualProtect(entry, sizeof(patch), PAGE_EXECUTE_READWRITE, &previous)) return 0;
    memcpy(entry, patch, sizeof(patch)); VirtualProtect(entry, sizeof(patch), previous, &previous);
    FlushInstructionCache(GetCurrentProcess(), entry, sizeof(patch));
    return 1;
}
