/* 隔离参考专用：记录原后分词器的替换表，授权资源不得离开忽略缓存。 */
typedef int (__cdecl *PostWordbreakerFn)(void *, void *);
static PostWordbreakerFn original_post_wordbreaker;

static int __cdecl trace_post_wordbreaker(void *self, void *utterance)
{
    InterlockedIncrement(&post_trace_active);
    if (self && *(unsigned *)((char *)self + 0x20) == 0) {
        LONG number = InterlockedIncrement(&post_trace_calls);
        int failed = 0;
        char directory[2048], filename[2200];
        DWORD size = GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR", directory, sizeof(directory));
        void *resource = *(void **)self;
        if (!size || size >= sizeof(directory) || !resource) failed = 1;
        AcquireSRWLockExclusive(&post_trace_lock);
        FILE *file = NULL;
        if (!failed) {
            unsigned count = *(unsigned *)((char *)resource + 0x4c);
            unsigned char *strings = *(unsigned char **)((char *)resource + 0x50);
            unsigned *offsets = *(unsigned **)((char *)resource + 0x58);
            if (!count || count > 1000000 || !strings || !offsets) failed = 1;
            if (!failed) {
                snprintf(filename, sizeof(filename), "%s\\post-wordbreaker-%ld.bin", directory, (long)number);
                file = fopen(filename, "wb");
                if (!file || fwrite(&count, sizeof(count), 1, file) != 1) failed = 1;
            }
            for (unsigned index = 0; !failed && index < count; index++) {
                const wchar_t *word = (const wchar_t *)(strings + offsets[index]);
                unsigned length = 0;
                while (length <= 512 && word[length]) length++;
                if (length > 512 || fwrite(&length, sizeof(length), 1, file) != 1 ||
                    fwrite(word, sizeof(wchar_t), length, file) != length) failed = 1;
            }
        }
        if (file) {
            if (ferror(file)) failed = 1;
            if (fclose(file) != 0) failed = 1;
        }
        if (failed) InterlockedIncrement(&post_trace_failed);
        else InterlockedIncrement(&post_trace_saved);
        ReleaseSRWLockExclusive(&post_trace_lock);
    }
    int result = original_post_wordbreaker(self, utterance);
    InterlockedDecrement(&post_trace_active);
    return result;
}

static int install_post_wordbreaker_trace(void)
{
    HMODULE module = GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    if (!module) return 0;
    unsigned char *entry = (unsigned char *)module + 0x240c18;
    const unsigned char expected[12] = {0x48,0x89,0x5c,0x24,0x18,0x55,0x56,0x57,0x41,0x54,0x41,0x55};
    if (memcmp(entry, expected, sizeof(expected))) return 0;
    unsigned char *trampoline = VirtualAlloc(NULL, 26, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
    if (!trampoline) return 0;
    memcpy(trampoline, entry, 12); trampoline[12] = 0xff; trampoline[13] = 0x25; memset(trampoline + 14, 0, 4);
    uintptr_t back = (uintptr_t)entry + 12; memcpy(trampoline + 18, &back, 8);
    original_post_wordbreaker = (PostWordbreakerFn)trampoline;
    unsigned char patch[12] = {0x48, 0xb8}; uintptr_t target = (uintptr_t)trace_post_wordbreaker;
    memcpy(patch + 2, &target, 8); patch[10] = 0xff; patch[11] = 0xe0;
    DWORD previous;
    if (!VirtualProtect(entry, sizeof(patch), PAGE_EXECUTE_READWRITE, &previous)) return 0;
    memcpy(entry, patch, sizeof(patch)); VirtualProtect(entry, sizeof(patch), previous, &previous);
    FlushInstructionCache(GetCurrentProcess(), entry, sizeof(patch));
    return 1;
}
