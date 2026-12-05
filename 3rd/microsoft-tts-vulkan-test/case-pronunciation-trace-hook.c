/* 仅在隔离参考进程记录原大小写发音路径；不改变词对象或返回值。 */
typedef int (__cdecl *CasePronunciationFn)(void *, void *, void *, unsigned);
static CasePronunciationFn original_case_pronunciation[2];

static int copy_case_text(wchar_t *destination, size_t limit, const wchar_t *source) {
    if (!destination || !limit) return 0;
    if (!source) { destination[0]=0; return 1; }
    size_t i=0;
    while (i+1<limit && source[i]) { destination[i]=source[i]; i++; }
    if (source[i]) return 0;
    destination[i]=0; return 1;
}
static long long case_method_rva(void *object, unsigned slot, uintptr_t base) {
    if (!object) return -1;
    uintptr_t *table=*(uintptr_t **)object;
    if (!table || table[slot]<base || table[slot]>=base+0x5b0000) return -1;
    return (long long)(table[slot]-base);
}
static int trace_case_pronunciation(unsigned which, void *self, void *word, void *output, unsigned flags, uintptr_t caller) {
    InterlockedIncrement(&case_pronunciation_active);
    InterlockedIncrement(&case_pronunciation_calls);
    wchar_t text[1025]={0}, scope[1025]={0}; int failed=!self || !word;
    long long lex=-1, auxiliary=-1, caller_rva=-1;
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    if (!failed && module) {
        uintptr_t *vtable=*(uintptr_t **)word;
        if (!vtable || !vtable[0x80/8] || !vtable[0x120/8]) failed=1;
        else {
            const wchar_t *original_text=((const wchar_t *(__cdecl *)(void *))vtable[0x80/8])(word);
            const wchar_t *original_scope=((const wchar_t *(__cdecl *)(void *))vtable[0x120/8])(word);
            if (!copy_case_text(text,1025,original_text) || !copy_case_text(scope,1025,original_scope)) failed=1;
        }
        if (caller>=(uintptr_t)module && caller<(uintptr_t)module+0x5b0000) caller_rva=(long long)(caller-(uintptr_t)module);
        lex=case_method_rva(*(void **)((unsigned char *)self+0x100),1,(uintptr_t)module);
        auxiliary=case_method_rva(*(void **)((unsigned char *)self+0x108),5,(uintptr_t)module);
    } else failed=1;
    int status=original_case_pronunciation[which](self,word,output,flags);
    char directory[2048], filename[2200]; DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if (!size || size>=sizeof(directory)) failed=1;
    AcquireSRWLockExclusive(&case_pronunciation_lock);
    FILE *file=NULL;
    if (!failed) { snprintf(filename,sizeof(filename),"%s\\case-pronunciation-trace.txt",directory); file=fopen(filename,"ab"); if(!file)failed=1; }
    if (file) {
        if (fprintf(file,"call=%u status=%d flags=%u lex=%lld auxiliary=%lld caller=%lld text=",which,status,flags,lex,auxiliary,caller_rva)<0) failed=1;
        for (size_t i=0;text[i];i++) if (fprintf(file,"%04x",(unsigned)text[i])<0) failed=1;
        if (fprintf(file," scope=")<0) failed=1;
        for (size_t i=0;scope[i];i++) if (fprintf(file,"%04x",(unsigned)scope[i])<0) failed=1;
        if (fprintf(file,"\n")<0 || ferror(file)) failed=1;
        if (fclose(file)) failed=1;
    }
    if (failed) InterlockedIncrement(&case_pronunciation_failed); else InterlockedIncrement(&case_pronunciation_saved);
    ReleaseSRWLockExclusive(&case_pronunciation_lock);
    InterlockedDecrement(&case_pronunciation_active);
    return status;
}
static int __cdecl trace_case_pronunciation_0(void *self,void *word,void *output,unsigned flags) { return trace_case_pronunciation(0,self,word,output,flags,(uintptr_t)__builtin_return_address(0)); }
static int __cdecl trace_case_pronunciation_1(void *self,void *word,void *output,unsigned flags) { return trace_case_pronunciation(1,self,word,output,flags,(uintptr_t)__builtin_return_address(0)); }
static int install_case_pronunciation_trace(void) {
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll"); if(!module)return 0;
    const unsigned char expected[18]={0x40,0x55,0x53,0x56,0x57,0x41,0x54,0x41,0x55,0x41,0x56,0x41,0x57,0x48,0x8d,0x6c,0x24,0xe1};
    const uintptr_t offsets[2]={0x1d78a0,0x1de760};
    void *targets[2]={(void *)trace_case_pronunciation_0,(void *)trace_case_pronunciation_1};
    for(unsigned i=0;i<2;i++) {
        unsigned char *entry=(unsigned char *)module+offsets[i]; if(memcmp(entry,expected,sizeof(expected)))return 0;
        unsigned char *trampoline=VirtualAlloc(NULL,32,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE); if(!trampoline)return 0;
        memcpy(trampoline,entry,18); trampoline[18]=0xff; trampoline[19]=0x25; memset(trampoline+20,0,4);
        uintptr_t back=(uintptr_t)entry+18; memcpy(trampoline+24,&back,8); original_case_pronunciation[i]=(CasePronunciationFn)trampoline;
        unsigned char patch[18]={0x48,0xb8}; uintptr_t target=(uintptr_t)targets[i]; memcpy(patch+2,&target,8);
        patch[10]=0xff; patch[11]=0xe0; memset(patch+12,0x90,6); DWORD previous;
        if(!VirtualProtect(entry,sizeof(patch),PAGE_EXECUTE_READWRITE,&previous))return 0;
        memcpy(entry,patch,sizeof(patch)); VirtualProtect(entry,sizeof(patch),previous,&previous); FlushInstructionCache(GetCurrentProcess(),entry,sizeof(patch));
    }
    return 1;
}
