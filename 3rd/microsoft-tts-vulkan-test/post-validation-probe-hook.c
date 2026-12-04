/* 只在隔离原DLL中暂改词对象字段；每次参考完成后完整恢复。 */
typedef int (__cdecl *PostValidationFindFn)(void *, void *, void *, void *, void *, int *);
typedef int (__cdecl *PostValidationNextFn)(void *, void **, void **);
typedef void *(__cdecl *PostValidationCopyFn)(void *, void *);
typedef int (__cdecl *PostValidationCheckFn)(void *, void *, void *, void *);
static PostValidationFindFn original_post_validation_find;
static volatile LONG post_validation_started;
typedef struct { void *word; unsigned kind; unsigned short tag; unsigned start, length; void *attribute; wchar_t *text; } PostValidationWord;

static PostValidationWord save_post_validation_word(void *word)
{
    char *w = word;
    PostValidationWord saved = {word, *(unsigned *)(w + 0xb8), *(unsigned short *)(w + 0x1e0),
        *(unsigned *)(w + 0x378), *(unsigned *)(w + 0x37c), *(void **)(w + 0x248), *(wchar_t **)(w + 0xd0)};
    return saved;
}
static void restore_post_validation_word(PostValidationWord saved)
{
    char *w = saved.word;
    *(unsigned *)(w + 0xb8) = saved.kind; *(unsigned short *)(w + 0x1e0) = saved.tag;
    *(unsigned *)(w + 0x378) = saved.start; *(unsigned *)(w + 0x37c) = saved.length;
    *(void **)(w + 0x248) = saved.attribute; *(wchar_t **)(w + 0xd0) = saved.text;
}
static void run_post_validation_probe(void *self, void *list, void *node, void *pattern)
{
    HMODULE module = GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    char directory[2048], filename[2200];
    DWORD size = GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR", directory, sizeof(directory));
    int failed = !module || !size || size >= sizeof(directory);
    void **vtable = *(void ***)list, *cursor = node, *word0 = NULL, *word1 = NULL;
    PostValidationNextFn next = (PostValidationNextFn)vtable[0x58 / 8];
    if (!failed && (next(list, &word0, &cursor) < 0 || !word0 || !cursor || next(list, &word1, &cursor) < 0 || !word1)) failed = 1;
    if (!failed && *(unsigned short *)((char *)self + 8) != 85) failed = 1;
    FILE *file = NULL;
    if (!failed) {
        snprintf(filename, sizeof(filename), "%s\\post-validation-reference.txt", directory);
        file = fopen(filename, "wb"); if (!file) failed = 1;
    }
    if (!failed) {
        PostValidationWord saved0 = save_post_validation_word(word0), saved1 = save_post_validation_word(word1);
        unsigned char *base = (unsigned char *)module;
        PostValidationCopyFn copy = (PostValidationCopyFn)(base + 0x4001c);
        PostValidationCheckFn check = (PostValidationCheckFn)(base + 0x241c34);
        wchar_t chinese[] = {0x7532,0}, english[] = {0x41,0x42,0x43,0}, attribute[] = {0x78,0};
        wchar_t one[] = {0x31,0}, mixed[] = {0x41,0x31,0}, feminine[] = {0x00aa,0};
        wchar_t astral[] = {0xd83d,0xde00,0}, mixed_han[] = {0x61,0x7532,0}, punctuation[] = {0x3002,0};
        wchar_t *options[] = {chinese,one,mixed,english,feminine,astral,mixed_han,punctuation};
        for (unsigned index = 0; index < 4864 && !failed; index++) {
            char *a = word0, *b = word1;
            InterlockedIncrement(&post_validation_calls);
            if (index < 4096) {
                unsigned mask = index;
                *(unsigned *)(a+0xb8) = (mask>>0)&1; *(unsigned *)(b+0xb8) = (mask>>1)&1;
                *(unsigned short *)(a+0x1e0) = mask&(1<<2) ? 85 : 65535; *(unsigned short *)(b+0x1e0) = mask&(1<<3) ? 85 : 65535;
                *(void **)(a+0x248) = mask&(1<<4) ? attribute : NULL; *(void **)(b+0x248) = mask&(1<<5) ? attribute : NULL;
                *(wchar_t **)(a+0xd0) = mask&(1<<6) ? english : chinese; *(wchar_t **)(b+0xd0) = mask&(1<<7) ? english : chinese;
                *(unsigned *)(a+0x378) = 100; *(unsigned *)(b+0x378) = 101 + ((mask>>8)&3);
                *(unsigned *)(a+0x37c) = mask&(1<<10) ? 3 : 1; *(unsigned *)(b+0x37c) = mask&(1<<11) ? 3 : 1;
            } else if (index < 4608) {
                unsigned sample=index-4096, mode=(sample>>6)&7;
                wchar_t *first=options[sample&7], *second=options[(sample>>3)&7];
                unsigned first_length=(unsigned)wcslen(first), second_length=(unsigned)wcslen(second);
                *(unsigned *)(a+0xb8)=0; *(unsigned *)(b+0xb8)=0;
                *(unsigned short *)(a+0x1e0)=65535; *(unsigned short *)(b+0x1e0)=mode==7 ? 85 : 65535;
                *(void **)(a+0x248)=NULL; *(void **)(b+0x248)=mode==6 ? attribute : NULL;
                *(wchar_t **)(a+0xd0)=first; *(wchar_t **)(b+0xd0)=second;
                *(unsigned *)(a+0x378)=100; *(unsigned *)(b+0x378)=100+first_length+(mode==2 ? 1 : mode==3 ? -1 : 0);
                *(unsigned *)(a+0x37c)=first_length+(mode==4 ? 1 : 0); *(unsigned *)(b+0x37c)=second_length+(mode==5 ? 1 : 0);
            } else {
                unsigned sample=index-4608, base_pos=0xfffffff0u+(sample&15), delta_mode=(sample>>4)&3, mode=(sample>>6)&3;
                unsigned delta=delta_mode==1 ? 1u : delta_mode==2 ? (unsigned)-1 : 0u;
                *(unsigned *)(a+0xb8)=0; *(unsigned *)(b+0xb8)=mode==1 ? 1 : 0;
                *(unsigned short *)(a+0x1e0)=65535; *(unsigned short *)(b+0x1e0)=mode==2 ? 85 : 65535;
                *(void **)(a+0x248)=NULL; *(void **)(b+0x248)=mode==3 ? attribute : NULL;
                *(wchar_t **)(a+0xd0)=chinese; *(wchar_t **)(b+0xd0)=chinese;
                *(unsigned *)(a+0x378)=base_pos; *(unsigned *)(b+0x378)=base_pos+1+delta;
                *(unsigned *)(a+0x37c)=1; *(unsigned *)(b+0x37c)=1;
            }
            unsigned char copied[40]; copy(copied, pattern);
            int status = check(self, list, node, copied);
            if (fprintf(file, "%u %d\n", index, status) < 0) failed = 1;
            if (!failed) InterlockedIncrement(&post_validation_saved);
        }
        restore_post_validation_word(saved0); restore_post_validation_word(saved1);
    }
    if (file) { if (ferror(file)) failed = 1; if (fclose(file) != 0) failed = 1; }
    if (failed) InterlockedIncrement(&post_validation_failed);
}

static int __cdecl trace_post_validation_find(void *self, void *list, void *node, void *pattern, void *captures, int *index)
{
    InterlockedIncrement(&post_validation_active);
    AcquireSRWLockExclusive(&post_validation_lock);
    int result = original_post_validation_find(self,list,node,pattern,captures,index);
    const wchar_t *text = pattern ? *(const wchar_t **)((char *)pattern + 8) : NULL;
    if (result == 0 && self && list && node && text && wcscmp(text,L"你,好") == 0 &&
        InterlockedCompareExchange(&post_validation_started,1,0) == 0) run_post_validation_probe(self,list,node,pattern);
    ReleaseSRWLockExclusive(&post_validation_lock);
    InterlockedDecrement(&post_validation_active);
    return result;
}

static int install_post_validation_probe(void)
{
    HMODULE module = GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    if (!module) return 0;
    unsigned char *entry = (unsigned char *)module + 0x240ef8;
    const unsigned char expected[13] = {0x40,0x55,0x53,0x56,0x57,0x41,0x54,0x41,0x55,0x41,0x56,0x41,0x57};
    if (memcmp(entry, expected, sizeof(expected))) return 0;
    unsigned char *trampoline = VirtualAlloc(NULL, 27, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
    if (!trampoline) return 0;
    memcpy(trampoline, entry, 13); trampoline[13]=0xff; trampoline[14]=0x25; memset(trampoline+15,0,4);
    uintptr_t back=(uintptr_t)entry+13; memcpy(trampoline+19,&back,8); original_post_validation_find=(PostValidationFindFn)trampoline;
    unsigned char patch[13]={0x48,0xb8}; uintptr_t target=(uintptr_t)trace_post_validation_find;
    memcpy(patch+2,&target,8); patch[10]=0xff; patch[11]=0xe0; patch[12]=0x90;
    DWORD previous;
    if (!VirtualProtect(entry, sizeof(patch), PAGE_EXECUTE_READWRITE, &previous)) return 0;
    memcpy(entry,patch,sizeof(patch)); VirtualProtect(entry,sizeof(patch),previous,&previous);
    FlushInstructionCache(GetCurrentProcess(),entry,sizeof(patch)); return 1;
}
