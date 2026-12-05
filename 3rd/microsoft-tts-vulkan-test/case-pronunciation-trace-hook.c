/* 仅在隔离参考进程记录原大小写发音路径；不改变词对象或返回值。 */
typedef int (__cdecl *CasePronunciationFn)(void *, void *, void *, unsigned);
static CasePronunciationFn original_case_pronunciation[3];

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
        if (which==2) {
            lex=case_method_rva(*(void **)((unsigned char *)self+0x90),4,(uintptr_t)module);
            auxiliary=case_method_rva(*(void **)((unsigned char *)self+0x60),4,(uintptr_t)module);
        } else {
            lex=case_method_rva(*(void **)((unsigned char *)self+0x100),1,(uintptr_t)module);
            auxiliary=case_method_rva(*(void **)((unsigned char *)self+0x108),5,(uintptr_t)module);
        }
    } else failed=1;
    int status=original_case_pronunciation[which](self,word,output,flags);
    char directory[2048], filename[2200]; DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if (!size || size>=sizeof(directory)) failed=1;
    AcquireSRWLockExclusive(&case_pronunciation_lock);
    FILE *file=NULL;
    if (!failed) { snprintf(filename,sizeof(filename),"%s\\case-pronunciation-trace.txt",directory); file=fopen(filename,"ab"); if(!file)failed=1; }
    if (file) {
        if (fprintf(file,"call=%u status=%d flags=%u lex=%lld auxiliary=%lld caller=%lld rules=-1 text=",which,status,flags,lex,auxiliary,caller_rva)<0) failed=1;
        for (size_t i=0;text[i];i++) if (fprintf(file,"%04x",(unsigned)text[i])<0) failed=1;
        if (fprintf(file," scope=")<0) failed=1;
        for (size_t i=0;scope[i];i++) if (fprintf(file,"%04x",(unsigned)scope[i])<0) failed=1;
        if (fprintf(file," phones= sample=\n")<0 || ferror(file)) failed=1;
        if (fclose(file)) failed=1;
    }
    if (failed) InterlockedIncrement(&case_pronunciation_failed); else InterlockedIncrement(&case_pronunciation_saved);
    ReleaseSRWLockExclusive(&case_pronunciation_lock);
    InterlockedDecrement(&case_pronunciation_active);
    return status;
}
static int __cdecl trace_case_pronunciation_0(void *self,void *word,void *output,unsigned flags) { return trace_case_pronunciation(0,self,word,output,flags,(uintptr_t)__builtin_return_address(0)); }
static int __cdecl trace_case_pronunciation_1(void *self,void *word,void *output,unsigned flags) { return trace_case_pronunciation(1,self,word,output,flags,(uintptr_t)__builtin_return_address(0)); }
static int __cdecl trace_case_pronunciation_2(void *self,void *word,void *output,unsigned flags) {
    (void)flags; return trace_case_pronunciation(2,self,word,output,0,(uintptr_t)__builtin_return_address(0));
}
typedef int (__cdecl *CaseProviderFn)(void *,void *,void *,wchar_t *,unsigned,void *);
static CaseProviderFn original_case_provider[2];
static int trace_case_provider_impl(unsigned which,void *self,void *word,void *attributes,wchar_t *output,unsigned capacity,void *kind,uintptr_t caller) {
    InterlockedIncrement(&case_pronunciation_active); InterlockedIncrement(&case_pronunciation_calls);
    wchar_t text[1025]={0},scope[1025]={0}; int failed=!self || !word;
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    long long caller_rva=-1, lex=-1, auxiliary=-1, rules=-1;
    if(!failed && module) {
        uintptr_t *vtable=*(uintptr_t **)word;
        if(!vtable || !vtable[0x80/8] || !vtable[0x120/8])failed=1;
        else {
            const wchar_t *a=((const wchar_t *(__cdecl *)(void *))vtable[0x80/8])(word);
            const wchar_t *b=((const wchar_t *(__cdecl *)(void *))vtable[0x120/8])(word);
            if(!copy_case_text(text,1025,a)||!copy_case_text(scope,1025,b))failed=1;
        }
        if(caller>=(uintptr_t)module && caller<(uintptr_t)module+0x5b0000)caller_rva=(long long)(caller-(uintptr_t)module);
        if(which==4) {
            lex=case_method_rva(kind,2,(uintptr_t)module); auxiliary=case_method_rva(kind,9,(uintptr_t)module);
            if(kind && lex==0x14e2e0) { void *network=*(void **)((unsigned char *)kind+0x18); if(network)rules=*(uint16_t *)((unsigned char *)network+0x38); }
        }
    } else failed=1;
    int status=original_case_provider[which-3](self,word,attributes,output,capacity,kind);
    size_t length=0;
    if(status==0) {
        if(!output || !capacity || capacity>4096)failed=1;
        else { while(length<capacity && output[length])length++; if(length>=capacity || length>384)failed=1; }
    }
    char directory[2048],filename[2200]; DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!size || size>=sizeof(directory))failed=1;
    AcquireSRWLockExclusive(&case_pronunciation_lock); FILE *file=NULL;
    if(!failed) {snprintf(filename,sizeof(filename),"%s\\case-pronunciation-trace.txt",directory);file=fopen(filename,"ab");if(!file)failed=1;}
    if(file) {
        if(fprintf(file,"call=%u status=%d flags=%u lex=%lld auxiliary=%lld caller=%lld rules=%lld text=",which,status,capacity,lex,auxiliary,caller_rva,rules)<0)failed=1;
        for(size_t i=0;text[i];i++)if(fprintf(file,"%04x",(unsigned)text[i])<0)failed=1;
        if(fprintf(file," scope=")<0)failed=1;
        for(size_t i=0;scope[i];i++)if(fprintf(file,"%04x",(unsigned)scope[i])<0)failed=1;
        if(fprintf(file," phones=")<0)failed=1;
        for(size_t i=0;i<length;i++)if(fprintf(file,"%04x",(unsigned)output[i])<0)failed=1;
        if(fprintf(file," sample=\n")<0||ferror(file))failed=1;
        if(fclose(file))failed=1;
    }
    if(failed)InterlockedIncrement(&case_pronunciation_failed);else InterlockedIncrement(&case_pronunciation_saved);
    ReleaseSRWLockExclusive(&case_pronunciation_lock); InterlockedDecrement(&case_pronunciation_active); return status;
}
static int __cdecl trace_case_provider_0(void *self,void *word,void *attributes,wchar_t *output,unsigned capacity,void *kind) {
    return trace_case_provider_impl(3,self,word,attributes,output,capacity,kind,(uintptr_t)__builtin_return_address(0));
}
static int __cdecl trace_case_provider_1(void *self,void *word,void *attributes,wchar_t *output,unsigned capacity,void *kind) {
    return trace_case_provider_impl(4,self,word,attributes,output,capacity,kind,(uintptr_t)__builtin_return_address(0));
}
typedef int (__cdecl *CaseTokenFn)(void *,wchar_t *,void *,unsigned,wchar_t *);
static CaseTokenFn original_case_token;
static int __cdecl trace_case_token(void *self,wchar_t *word,void *attributes,unsigned flags,wchar_t *output) {
    InterlockedIncrement(&case_pronunciation_active); InterlockedIncrement(&case_pronunciation_calls);
    wchar_t text[1025]={0}; unsigned char sample[40]={0}; size_t sample_length=0; long long count=-1;
    int failed=!self || !word || !copy_case_text(text,1025,word);
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    uintptr_t caller=(uintptr_t)__builtin_return_address(0); long long caller_rva=-1, provider=-1;
    if(module && self) {
        void *provider_object=*(void **)((unsigned char *)self+0x10);
        provider=case_method_rva(provider_object,1,(uintptr_t)module);
        if(provider_object && provider==0x126710) {
            void *spell=*(void **)((unsigned char *)provider_object+0x20);
            void *table=spell?*(void **)spell:NULL;
            if(table) {
                unsigned entries=*(uint32_t *)((unsigned char *)table+8); void *records=*(void **)((unsigned char *)table+0x10);
                if(entries<=65535 && records) { count=entries; if(entries>=2){memcpy(sample,records,sizeof(sample));sample_length=sizeof(sample);} }
            }
        }
    }
    if(module && caller>=(uintptr_t)module && caller<(uintptr_t)module+0x5b0000)caller_rva=(long long)(caller-(uintptr_t)module);
#ifdef AASC_SPELLOUT_PROBE
    probe_original_spellout(self,word);
#endif
    int status=original_case_token(self,word,attributes,flags,output); size_t length=0;
    if(status==0) { if(!output)failed=1; else {while(length<384 && output[length])length++; if(length>=384)failed=1;} }
    char directory[2048],filename[2200]; DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!size || size>=sizeof(directory))failed=1;
    AcquireSRWLockExclusive(&case_pronunciation_lock);FILE *file=NULL;
    if(!failed) {snprintf(filename,sizeof(filename),"%s\\case-pronunciation-trace.txt",directory);file=fopen(filename,"ab");if(!file)failed=1;}
    if(file) {
        if(fprintf(file,"call=5 status=%d flags=%u lex=%lld auxiliary=-1 caller=%lld rules=%lld text=",status,flags,provider,caller_rva,count)<0)failed=1;
        for(size_t i=0;text[i];i++)if(fprintf(file,"%04x",(unsigned)text[i])<0)failed=1;
        if(fprintf(file," scope= phones=")<0)failed=1;
        for(size_t i=0;i<length;i++)if(fprintf(file,"%04x",(unsigned)output[i])<0)failed=1;
        if(fprintf(file," sample=")<0)failed=1;
        for(size_t i=0;i<sample_length;i++)if(fprintf(file,"%02x",(unsigned)sample[i])<0)failed=1;
        if(fprintf(file,"\n")<0||ferror(file))failed=1;
        if(fclose(file))failed=1;
    }
    if(failed)InterlockedIncrement(&case_pronunciation_failed);else InterlockedIncrement(&case_pronunciation_saved);
    ReleaseSRWLockExclusive(&case_pronunciation_lock);InterlockedDecrement(&case_pronunciation_active);return status;
}
static int install_case_pronunciation_trace(void) {
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll"); if(!module)return 0;
    const unsigned char expected[18]={0x40,0x55,0x53,0x56,0x57,0x41,0x54,0x41,0x55,0x41,0x56,0x41,0x57,0x48,0x8d,0x6c,0x24,0xe1};
    const unsigned char parent_expected[16]={0x48,0x89,0x5c,0x24,0x18,0x55,0x56,0x57,0x41,0x54,0x41,0x55,0x41,0x56,0x41,0x57};
    const unsigned char provider_expected[17]={0x48,0x89,0x5c,0x24,0x10,0x4c,0x89,0x44,0x24,0x18,0x55,0x56,0x57,0x48,0x83,0xec,0x60};
    const unsigned char internal_expected[21]={0x40,0x55,0x53,0x56,0x57,0x41,0x54,0x41,0x55,0x41,0x56,0x41,0x57,0x48,0x8d,0xac,0x24,0xd8,0xfb,0xff,0xff};
    const unsigned char token_expected[19]={0x48,0x8b,0xc4,0x48,0x89,0x58,0x08,0x48,0x89,0x70,0x10,0x48,0x89,0x78,0x20,0x4c,0x89,0x40,0x18};
    const uintptr_t offsets[6]={0x1d78a0,0x1de760,0x120d4c,0x126ac0,0x19e448,0x19eeac};
    void *targets[6]={(void *)trace_case_pronunciation_0,(void *)trace_case_pronunciation_1,(void *)trace_case_pronunciation_2,(void *)trace_case_provider_0,(void *)trace_case_provider_1,(void *)trace_case_token};
    for(unsigned i=0;i<6;i++) {
        size_t length=i==5?sizeof(token_expected):i==4?sizeof(internal_expected):i==3?sizeof(provider_expected):i==2?sizeof(parent_expected):sizeof(expected);
        const unsigned char *prefix=i==5?token_expected:i==4?internal_expected:i==3?provider_expected:i==2?parent_expected:expected;
        unsigned char *entry=(unsigned char *)module+offsets[i]; if(memcmp(entry,prefix,length))return 0;
        unsigned char *trampoline=VirtualAlloc(NULL,length+14,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE); if(!trampoline)return 0;
        memcpy(trampoline,entry,length); trampoline[length]=0xff; trampoline[length+1]=0x25; memset(trampoline+length+2,0,4);
        uintptr_t back=(uintptr_t)entry+length; memcpy(trampoline+length+6,&back,8); if(i==5)original_case_token=(CaseTokenFn)trampoline;else if(i>=3)original_case_provider[i-3]=(CaseProviderFn)trampoline;else original_case_pronunciation[i]=(CasePronunciationFn)trampoline;
        unsigned char patch[21]={0x48,0xb8}; uintptr_t target=(uintptr_t)targets[i]; memcpy(patch+2,&target,8);
        patch[10]=0xff; patch[11]=0xe0; memset(patch+12,0x90,length-12); DWORD previous;
        if(!VirtualProtect(entry,length,PAGE_EXECUTE_READWRITE,&previous))return 0;
        memcpy(entry,patch,length); VirtualProtect(entry,length,previous,&previous); FlushInstructionCache(GetCurrentProcess(),entry,length);
    }
    return 1;
}
