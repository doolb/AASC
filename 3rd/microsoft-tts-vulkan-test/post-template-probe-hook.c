/* 隔离参考专用：调用原模板Trie并保存人工生成的测试结果。 */
typedef int (__cdecl *PostTemplateFn)(void *, const wchar_t *, size_t *, void *);
typedef int (__cdecl *PostTemplateOuterFn)(void *, void *);
typedef struct { unsigned flags, count; long long *spans; size_t reserved; void *storage; } PostTemplateSpans;
static PostTemplateOuterFn original_post_template_outer;
static volatile LONG post_template_started;

static int __cdecl probe_post_template(void *self, void *utterance)
{
    InterlockedIncrement(&post_template_active);
    if (self && *(unsigned *)((char *)self + 0x20) == 0 &&
        InterlockedCompareExchange(&post_template_started, 1, 0) == 0) {
        int failed = 0;
        char directory[2048], input[2200], output[2200];
        DWORD size = GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR", directory, sizeof(directory));
        if (!size || size >= sizeof(directory)) failed = 1;
        FILE *source = NULL, *dest = NULL;
        if (!failed) {
            snprintf(input, sizeof(input), "%s\\post-template-input.txt", directory);
            snprintf(output, sizeof(output), "%s\\post-template-reference.txt", directory);
            source = fopen(input, "rb"); dest = fopen(output, "wb");
            if (!source || !dest) failed = 1;
        }
        void *trie = *(void **)((char *)self + 0x18);
        HMODULE module = GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
        PostTemplateFn query = module ? (PostTemplateFn)((unsigned char *)module + 0x24057c) : NULL;
        if (!trie || !query) failed = 1;
        char line[4098];
        while (!failed && fgets(line, sizeof(line), source)) {
            InterlockedIncrement(&post_template_calls);
            size_t length = strcspn(line, "\r\n");
            if (!length || length % 4 || length > 2048 || line[length] != '\n') { failed = 1; break; }
            wchar_t text[513];
            for (size_t index = 0; index < length / 4; index++) {
                unsigned code = 0;
                for (size_t at = 0; at < 4; at++) {
                    char value = line[index * 4 + at];
                    if (!((value >= '0' && value <= '9') || (value >= 'a' && value <= 'f'))) { failed = 1; break; }
                    code = code * 16 + (unsigned)(value <= '9' ? value - '0' : value - 'a' + 10);
                }
                if (!code) failed = 1;
                text[index] = (wchar_t)code;
            }
            text[length / 4] = 0;
            size_t consumed = 0; PostTemplateSpans spans = {0};
            int index = failed ? -1 : query(trie, text, &consumed, &spans);
            if (spans.count > 10 || (spans.count && !spans.spans)) failed = 1;
            if (!failed) {
                fprintf(dest, "key=%.*s index=%d consumed=%zu count=%u", (int)length, line, index, consumed, spans.count);
                for (unsigned at = 0; at < spans.count; at++) fprintf(dest, " span=%lld:%lld", spans.spans[at * 2], spans.spans[at * 2 + 1]);
                fprintf(dest, "\n");
                if (ferror(dest)) failed = 1;
            }
            if (!spans.flags && spans.storage) free(spans.storage);
            if (!failed) InterlockedIncrement(&post_template_saved);
        }
        if (source) { if (ferror(source)) failed = 1; if (fclose(source) != 0) failed = 1; }
        if (dest) { if (ferror(dest)) failed = 1; if (fclose(dest) != 0) failed = 1; }
        if (failed) InterlockedIncrement(&post_template_failed);
    }
    int result = original_post_template_outer(self, utterance);
    InterlockedDecrement(&post_template_active);
    return result;
}

static int install_post_template_probe(void)
{
    HMODULE module = GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    if (!module) return 0;
    unsigned char *entry = (unsigned char *)module + 0x240c18;
    const unsigned char expected[12] = {0x48,0x89,0x5c,0x24,0x18,0x55,0x56,0x57,0x41,0x54,0x41,0x55};
    if (memcmp(entry, expected, sizeof(expected))) return 0;
    unsigned char *trampoline = VirtualAlloc(NULL, 26, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
    if (!trampoline) return 0;
    memcpy(trampoline, entry, 12); trampoline[12] = 0xff; trampoline[13] = 0x25; memset(trampoline + 14, 0, 4);
    uintptr_t back = (uintptr_t)entry + 12; memcpy(trampoline + 18, &back, 8); original_post_template_outer = (PostTemplateOuterFn)trampoline;
    unsigned char patch[12] = {0x48,0xb8}; uintptr_t target = (uintptr_t)probe_post_template;
    memcpy(patch + 2, &target, 8); patch[10] = 0xff; patch[11] = 0xe0;
    DWORD previous;
    if (!VirtualProtect(entry, sizeof(patch), PAGE_EXECUTE_READWRITE, &previous)) return 0;
    memcpy(entry, patch, sizeof(patch)); VirtualProtect(entry, sizeof(patch), previous, &previous);
    FlushInstructionCache(GetCurrentProcess(), entry, sizeof(patch));
    return 1;
}
