/* 只插入隔离代理：逐次追踪原规范化调用，并向结束握手报告完整性。 */
typedef int (__cdecl *NormalizerTraceFn)(void *, const wchar_t *, const wchar_t *, void *, void *);
static NormalizerTraceFn original_normalizer_trace;

static int __cdecl trace_normalizer_call(void *self, const wchar_t *text, const wchar_t *scope, void *attributes, void *list)
{
#ifdef AASC_TRACE_NORMALIZER_CALLSITE
    uintptr_t caller=(uintptr_t)__builtin_return_address(0);
#endif
    InterlockedIncrement(&normalizer_trace_active);
    InterlockedIncrement(&normalizer_trace_calls);
    int status = original_normalizer_trace(self, text, scope, attributes, list);
    int failed = 0;
    char directory[2048], filename[2200];
    DWORD size = GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR", directory, sizeof(directory));
    if (!size || size >= sizeof(directory) || !text || !scope || !list) failed = 1;
    AcquireSRWLockExclusive(&normalizer_trace_lock);
    FILE *file = NULL;
    if (!failed) {
        snprintf(filename, sizeof(filename), "%s\\normalizer-trace.txt", directory);
        file = fopen(filename, "ab");
        if (!file) failed = 1;
    }
    if (file) {
        size_t text_length = 0, scope_length = 0;
        while (text_length < 1025 && text[text_length]) text_length++;
        while (scope_length < 8193 && scope[scope_length]) scope_length++;
        size_t count = *((size_t *)list + 2); uintptr_t *node = *(uintptr_t **)list;
        if (text_length > 1024 || scope_length > 8192 || count > 1024 || (count && !node)) failed = 1;
        if (!failed) {
            fprintf(file, "status=%d attrs=%u scope=", status, (unsigned)(attributes != NULL));
            for (size_t index = 0; index < scope_length; index++) fprintf(file, "%04x", (unsigned)scope[index]);
            fprintf(file, " text=");
            for (size_t index = 0; index < text_length; index++) fprintf(file, "%04x", (unsigned)text[index]);
            fprintf(file, " count=%zu", count);
            for (size_t index = 0; index < count; index++) {
                if (!node || !node[2]) { failed = 1; break; }
                const wchar_t *word = (const wchar_t *)node[2];
                unsigned length = 0;
                while (length < 1025 && word[length]) length++;
                if (length > 1024) { failed = 1; break; }
                fprintf(file, " word=");
                for (unsigned at = 0; at < length; at++) fprintf(file, "%04x", (unsigned)word[at]);
                node = (uintptr_t *)node[0];
            }
            fprintf(file, "\n");
        }
        if (ferror(file)) failed = 1;
        if (fclose(file) != 0) failed = 1;
    }
#ifdef AASC_TRACE_NORMALIZER_CALLSITE
    if(!failed){
        uintptr_t base=(uintptr_t)GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
        if(!base||caller<base+0x1000||caller>=base+0x2e0000)failed=1;
        else{
            snprintf(filename,sizeof(filename),"%s\\normalizer-callsites.txt",directory);
            FILE *site=fopen(filename,"ab");
            if(!site)failed=1;
            else{if(fprintf(site,"rva=%lx\n",(unsigned long)(caller-base))<0||ferror(site))failed=1;if(fclose(site)!=0)failed=1;}
        }
    }
#endif
    if (failed) InterlockedIncrement(&normalizer_trace_failed);
    else InterlockedIncrement(&normalizer_trace_saved);
    ReleaseSRWLockExclusive(&normalizer_trace_lock);
    InterlockedDecrement(&normalizer_trace_active);
    return status;
}

static int install_normalizer_trace(void)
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
    original_normalizer_trace = (NormalizerTraceFn)trampoline;
    unsigned char patch[15] = {0x48, 0xb8};
    uintptr_t target = (uintptr_t)trace_normalizer_call; memcpy(patch + 2, &target, 8);
    patch[10] = 0xff; patch[11] = 0xe0; patch[12] = patch[13] = patch[14] = 0x90;
    DWORD previous;
    if (!VirtualProtect(entry, sizeof(patch), PAGE_EXECUTE_READWRITE, &previous)) return 0;
    memcpy(entry, patch, sizeof(patch)); VirtualProtect(entry, sizeof(patch), previous, &previous);
    FlushInstructionCache(GetCurrentProcess(), entry, sizeof(patch));
    return 1;
}
