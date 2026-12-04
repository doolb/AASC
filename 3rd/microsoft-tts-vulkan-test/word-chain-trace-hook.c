/* 只插入隔离参考代理；记录进入原词对象构造前的列表，不参与独立运行时。 */
typedef int (__cdecl *WordChainFn)(void *, void *);
static WordChainFn original_word_chain;

static int __cdecl trace_word_chain(void *self, void *list)
{
    char directory[2048], filename[2200];
    DWORD size = GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR", directory, sizeof(directory));
    if (size && size < sizeof(directory)) {
        snprintf(filename, sizeof(filename), "%s\\word-chain.txt", directory);
        FILE *file = fopen(filename, "ab");
        if (file) {
            const wchar_t *source = *(const wchar_t **)((char *)self + 0x40);
            uintptr_t *items = *(uintptr_t **)((char *)list + 8);
            size_t count = *(size_t *)((char *)list + 16), source_len = 0;
            if (source) while (source_len < 4096 && source[source_len]) source_len++;
            if (!source || source_len == 4096 || count > 1024 || (count && !items)) fprintf(file, "error\n");
            else {
                fprintf(file, "source=");
                for (size_t index = 0; index < source_len; index++) fprintf(file, "%04x", (unsigned)source[index]);
                fprintf(file, " count=%zu\n", count);
                for (size_t index = 0; index < count; index++) {
                    const unsigned char *item = (const unsigned char *)items[index];
                    if (!item) { fprintf(file, "error\n"); continue; }
                    const wchar_t *text = *(const wchar_t **)(item + 0x10), *category = *(const wchar_t **)(item + 0x30);
                    unsigned length = *(const unsigned *)(item + 0x18);
                    if (!text || length > 4096) { fprintf(file, "error\n"); continue; }
                    fprintf(file, "type=%u text=", *(const unsigned *)(item + 0x28));
                    for (unsigned at = 0; at < length; at++) fprintf(file, "%04x", (unsigned)text[at]);
                    fprintf(file, " category=");
                    if (category) for (unsigned at = 0; at < 256 && category[at]; at++) fprintf(file, "%04x", (unsigned)category[at]);
                    fprintf(file, " tag=%u\n", *(const unsigned short *)(item + 0x40));
                }
            }
            fclose(file);
        }
    }
    return original_word_chain(self, list);
}

static int install_word_chain_trace(void)
{
    HMODULE module = GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    if (!module) return 0;
    unsigned char *entry = (unsigned char *)module + 0x1e3890;
    const unsigned char expected[12] = {0x48,0x89,0x5c,0x24,0x08,0x55,0x56,0x57,0x41,0x54,0x41,0x55};
    if (memcmp(entry, expected, sizeof(expected))) return 0;
    unsigned char *trampoline = VirtualAlloc(NULL, 26, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
    if (!trampoline) return 0;
    memcpy(trampoline, entry, 12);
    trampoline[12] = 0xff; trampoline[13] = 0x25; memset(trampoline + 14, 0, 4);
    uintptr_t back = (uintptr_t)entry + 12; memcpy(trampoline + 18, &back, 8);
    original_word_chain = (WordChainFn)trampoline;
    unsigned char patch[12] = {0x48,0xb8};
    uintptr_t target = (uintptr_t)trace_word_chain; memcpy(patch + 2, &target, 8);
    patch[10] = 0xff; patch[11] = 0xe0;
    DWORD previous;
    if (!VirtualProtect(entry, sizeof(patch), PAGE_EXECUTE_READWRITE, &previous)) return 0;
    memcpy(entry, patch, sizeof(patch)); VirtualProtect(entry, sizeof(patch), previous, &previous);
    FlushInstructionCache(GetCurrentProcess(), entry, sizeof(patch));
    return 1;
}
