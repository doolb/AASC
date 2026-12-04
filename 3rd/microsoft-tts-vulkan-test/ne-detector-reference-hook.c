/* 只插入隔离参考代理，借用已初始化的原CNEDetector采样人工输入。 */
typedef int (__cdecl *NeDetectorFn)(void *, const wchar_t *, unsigned, void *, unsigned *, unsigned *, void *, unsigned short *, unsigned *);
static NeDetectorFn original_ne_detector;
static volatile LONG ne_batch_started;

static void capture_ne_batch(void *self, void *category)
{
    if (!category || InterlockedCompareExchange(&ne_batch_started, 1, 0) != 0) return;
    char directory[2048], input_name[2200], temporary[2200], result_name[2200], line[8192];
    DWORD size = GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR", directory, sizeof(directory));
    if (!size || size >= sizeof(directory)) return;
    snprintf(input_name, sizeof(input_name), "%s\\ne-inputs.txt", directory);
    snprintf(temporary, sizeof(temporary), "%s\\ne-reference.tmp", directory);
    snprintf(result_name, sizeof(result_name), "%s\\ne-reference.txt", directory);
    FILE *input = fopen(input_name, "rb"), *output = fopen(temporary, "wb");
    if (!input || !output) { if (input) fclose(input); if (output) fclose(output); return; }
    int failed = 0;
    while (fgets(line, sizeof(line), input)) {
        size_t length = strcspn(line, "\r\n"); line[length] = 0;
        wchar_t text[1025];
        if (!length || !MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, line, -1, text, 1025)) { failed = 1; break; }
        unsigned start = 0, span = 0, flags = 0;
        unsigned short tag = 0xffff;
        // 与原调用相同的空CTTSString；缓冲区由原DLL分配，隔离进程退出时统一释放。
        uintptr_t result[5] = { *(uintptr_t *)category, 0, 0, 0, 0 };
        int status = original_ne_detector(self, text, (unsigned)wcslen(text), NULL, &start, &span, result, &tag, &flags);
        fprintf(output, "status=%d start=%u length=%u tag=%u flags=%u text=", status, start, span, tag, flags);
        for (size_t index = 0; text[index]; index++) fprintf(output, "%04x", (unsigned)text[index]);
        fprintf(output, " category=");
        const wchar_t *name = (const wchar_t *)result[1];
        if (name) for (unsigned index = 0; index < 256 && name[index]; index++) fprintf(output, "%04x", (unsigned)name[index]);
        fprintf(output, "\n");
    }
    if (ferror(input) || ferror(output)) failed = 1;
    if (fclose(input) != 0) failed = 1;
    if (fclose(output) != 0) failed = 1;
    if (!failed) MoveFileExA(temporary, result_name, MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH);
}

static int __cdecl trace_ne_detector(void *self, const wchar_t *text, unsigned length, void *scope,
                                     unsigned *start, unsigned *span, void *category, unsigned short *tag, unsigned *flags)
{
    int status = original_ne_detector(self, text, length, scope, start, span, category, tag, flags);
    capture_ne_batch(self, category);
    return status;
}

static int install_ne_detector_trace(void)
{
    HMODULE module = GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    if (!module) return 0;
    unsigned char *entry = (unsigned char *)module + 0x1f1f90;
    const unsigned char expected[13] = {0x40,0x55,0x53,0x56,0x57,0x41,0x54,0x41,0x55,0x41,0x56,0x41,0x57};
    if (memcmp(entry, expected, sizeof(expected))) return 0;
    unsigned char *trampoline = VirtualAlloc(NULL, 27, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
    if (!trampoline) return 0;
    memcpy(trampoline, entry, 13); trampoline[13] = 0xff; trampoline[14] = 0x25; memset(trampoline + 15, 0, 4);
    uintptr_t back = (uintptr_t)entry + 13; memcpy(trampoline + 19, &back, 8);
    original_ne_detector = (NeDetectorFn)trampoline;
    unsigned char patch[13] = {0x48, 0xb8};
    uintptr_t target = (uintptr_t)trace_ne_detector; memcpy(patch + 2, &target, 8);
    patch[10] = 0xff; patch[11] = 0xe0; patch[12] = 0x90;
    DWORD previous;
    if (!VirtualProtect(entry, sizeof(patch), PAGE_EXECUTE_READWRITE, &previous)) return 0;
    memcpy(entry, patch, sizeof(patch)); VirtualProtect(entry, sizeof(patch), previous, &previous);
    FlushInstructionCache(GetCurrentProcess(), entry, sizeof(patch));
    return 1;
}
