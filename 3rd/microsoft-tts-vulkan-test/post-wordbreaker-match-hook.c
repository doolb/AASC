/* 隔离参考专用：顺序记录原后分词规则查找，不影响独立运行时。 */
typedef int (__cdecl *PostJoinFn)(void *, void *, void *, void *);
typedef int (__cdecl *PostFindFn)(void *, void *, void *, void *, void *, int *);
static PostJoinFn original_post_join;
static PostFindFn original_post_find;
static wchar_t post_match_key[1025];
static int post_match_recording, post_match_key_valid;

static int __cdecl trace_post_join(void *a, void *b, void *c, void *out)
{
    int status = original_post_join(a, b, c, out);
    if (post_match_recording && out) {
        const wchar_t *text = *(const wchar_t **)((char *)out + 8);
        size_t length = 0;
        if (text) while (length < 1025 && text[length]) length++;
        if (text && length && length <= 1024) {
            memcpy(post_match_key, text, (length + 1) * sizeof(wchar_t));
            post_match_key_valid = 1;
        }
    }
    return status;
}

static int __cdecl trace_post_find(void *self, void *list, void *node, void *pattern, void *captures, int *index)
{
    InterlockedIncrement(&post_match_active);
    AcquireSRWLockExclusive(&post_match_lock);
    int selected = self && *(unsigned *)((char *)self + 0x20) == 0;
    if (selected) {
        InterlockedIncrement(&post_match_calls);
        post_match_key_valid = 0;
        post_match_recording = 1;
    }
    int status = original_post_find(self, list, node, pattern, captures, index);
    post_match_recording = 0;
    if (selected) {
        int failed = !post_match_key_valid || !pattern || !index;
        char directory[2048], filename[2200];
        DWORD size = GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR", directory, sizeof(directory));
        if (!size || size >= sizeof(directory)) failed = 1;
        const wchar_t *matched = pattern ? *(const wchar_t **)((char *)pattern + 8) : NULL;
        size_t length = 0;
        if (matched) while (length < 1025 && matched[length]) length++;
        if (length > 1024) failed = 1;
        FILE *file = NULL;
        if (!failed) {
            snprintf(filename, sizeof(filename), "%s\\post-wordbreaker-match.txt", directory);
            file = fopen(filename, "ab");
            if (!file) failed = 1;
        }
        if (file) {
            fprintf(file, "key=");
            for (size_t i = 0; post_match_key[i]; i++) fprintf(file, "%04x", (unsigned)post_match_key[i]);
            fprintf(file, " status=%d index=%d pattern=", status, *index);
            for (size_t i = 0; i < length; i++) fprintf(file, "%04x", (unsigned)matched[i]);
            fprintf(file, "\n");
            if (ferror(file)) failed = 1;
            if (fclose(file) != 0) failed = 1;
        }
        if (failed) InterlockedIncrement(&post_match_failed);
        else InterlockedIncrement(&post_match_saved);
    }
    ReleaseSRWLockExclusive(&post_match_lock);
    InterlockedDecrement(&post_match_active);
    return status;
}

static int install_post_match_trace(void)
{
    HMODULE module = GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    if (!module) return 0;
    unsigned char *base = (unsigned char *)module, *entry = base + 0x241aac;
    const unsigned char expected_join[18] = {0x40,0x53,0x55,0x56,0x57,0x41,0x56,0x48,0x83,0xec,0x40,0x48,0x8b,0x05,0x82,0x15,0x2b,0x00};
    const unsigned char expected_find[13] = {0x40,0x55,0x53,0x56,0x57,0x41,0x54,0x41,0x55,0x41,0x56,0x41,0x57};
    if (memcmp(entry, expected_join, sizeof(expected_join)) || memcmp(base + 0x240ef8, expected_find, sizeof(expected_find))) return 0;
    unsigned char *join = VirtualAlloc(NULL, 38, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
    unsigned char *find = VirtualAlloc(NULL, 27, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
    if (!join || !find) return 0;
    /* 原拼键入口的RIP相对读取改写成等价绝对读取，避免跳板地址影响结果。 */
    memcpy(join, entry, 11); join[11] = 0x48; join[12] = 0xb8;
    uintptr_t absolute = (uintptr_t)base + 0x4f3040; memcpy(join + 13, &absolute, 8);
    join[21] = 0x48; join[22] = 0x8b; join[23] = 0x00; join[24] = 0xff; join[25] = 0x25; memset(join + 26, 0, 4);
    uintptr_t back = (uintptr_t)entry + 18; memcpy(join + 30, &back, 8); original_post_join = (PostJoinFn)join;
    memcpy(find, base + 0x240ef8, 13); find[13] = 0xff; find[14] = 0x25; memset(find + 15, 0, 4);
    back = (uintptr_t)base + 0x240ef8 + 13; memcpy(find + 19, &back, 8); original_post_find = (PostFindFn)find;
    unsigned char patch_join[18] = {0x48,0xb8}; uintptr_t target = (uintptr_t)trace_post_join;
    memcpy(patch_join + 2, &target, 8); patch_join[10] = 0xff; patch_join[11] = 0xe0; memset(patch_join + 12, 0x90, 6);
    unsigned char patch_find[13] = {0x48,0xb8}; target = (uintptr_t)trace_post_find;
    memcpy(patch_find + 2, &target, 8); patch_find[10] = 0xff; patch_find[11] = 0xe0; patch_find[12] = 0x90;
    DWORD old_join, old_find;
    if (!VirtualProtect(entry, 18, PAGE_EXECUTE_READWRITE, &old_join)) return 0;
    if (!VirtualProtect(base + 0x240ef8, 13, PAGE_EXECUTE_READWRITE, &old_find)) { VirtualProtect(entry, 18, old_join, &old_join); return 0; }
    memcpy(entry, patch_join, 18); memcpy(base + 0x240ef8, patch_find, 13);
    VirtualProtect(entry, 18, old_join, &old_join); VirtualProtect(base + 0x240ef8, 13, old_find, &old_find);
    FlushInstructionCache(GetCurrentProcess(), entry, 18); FlushInstructionCache(GetCurrentProcess(), base + 0x240ef8, 13);
    return 1;
}
