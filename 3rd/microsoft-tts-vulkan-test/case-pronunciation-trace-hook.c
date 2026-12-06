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
#ifdef AASC_COMPOUND_CONTEXT
    if(which==1) trace_compound_context(self,text,status);
#endif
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
#ifdef AASC_SPELLOUT_DECISION
    probe_original_spell_decision(self,word);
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
typedef int (__cdecl *CaseSpellFn)(void *,const wchar_t *,wchar_t *,unsigned);
static CaseSpellFn original_case_spell;
static int __cdecl trace_case_spell(void *self,const wchar_t *word,wchar_t *output,unsigned capacity) {
    InterlockedIncrement(&case_pronunciation_active); InterlockedIncrement(&case_pronunciation_calls);
    wchar_t text[1025]={0}; int failed=!self || !word || !copy_case_text(text,1025,word); long long rules=-1,caller_rva=-1;
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    uintptr_t caller=(uintptr_t)__builtin_return_address(0);
    if(module && caller>=(uintptr_t)module && caller<(uintptr_t)module+0x5b0000)caller_rva=(long long)(caller-(uintptr_t)module);
    if(self) {void *table=*(void **)self;if(table){unsigned count=*(uint32_t *)((unsigned char *)table+8);if(count<=65535)rules=count;}}
    int status=original_case_spell(self,word,output,capacity);size_t length=0;
    if(status==0 && capacity) {if(!output || capacity>4096)failed=1;else {while(length<capacity && output[length])length++;if(length>=capacity || length>384)failed=1;}}
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!size || size>=sizeof(directory))failed=1;
    AcquireSRWLockExclusive(&case_pronunciation_lock);FILE *file=NULL;
    if(!failed){snprintf(filename,sizeof(filename),"%s\\case-pronunciation-trace.txt",directory);file=fopen(filename,"ab");if(!file)failed=1;}
    if(file){
        if(fprintf(file,"call=6 status=%d flags=%u lex=-1 auxiliary=-1 caller=%lld rules=%lld text=",status,capacity,caller_rva,rules)<0)failed=1;
        for(size_t i=0;text[i];i++)if(fprintf(file,"%04x",(unsigned)text[i])<0)failed=1;
        if(fprintf(file," scope= phones=")<0)failed=1;
        for(size_t i=0;i<length;i++)if(fprintf(file,"%04x",(unsigned)output[i])<0)failed=1;
        if(fprintf(file," sample=\n")<0||ferror(file))failed=1;
        if(fclose(file))failed=1;
    }
    if(failed)InterlockedIncrement(&case_pronunciation_failed);else InterlockedIncrement(&case_pronunciation_saved);
    ReleaseSRWLockExclusive(&case_pronunciation_lock);InterlockedDecrement(&case_pronunciation_active);return status;
}
typedef int (__cdecl *CaseDispatchFn)(void *,const wchar_t *,unsigned,void *,wchar_t *,unsigned,void *);
static CaseDispatchFn original_case_dispatch;
static int __cdecl trace_case_dispatch(void *self,const wchar_t *word,unsigned mode,void *attributes,wchar_t *output,unsigned capacity,void *kind) {
    InterlockedIncrement(&case_pronunciation_active);InterlockedIncrement(&case_pronunciation_calls);
    wchar_t text[1025]={0};int failed=!self||!word||!copy_case_text(text,1025,word);long long caller_rva=-1;
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    uintptr_t caller=(uintptr_t)__builtin_return_address(0);
    if(module && caller>=(uintptr_t)module && caller<(uintptr_t)module+0x5b0000)caller_rva=(long long)(caller-(uintptr_t)module);
    int status=original_case_dispatch(self,word,mode,attributes,output,capacity,kind);size_t length=0;
    if(status==0 && capacity){if(!output||capacity>4096)failed=1;else{while(length<capacity&&output[length])length++;if(length>=capacity||length>384)failed=1;}}
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!size||size>=sizeof(directory))failed=1;
    AcquireSRWLockExclusive(&case_pronunciation_lock);FILE *file=NULL;
    if(!failed){snprintf(filename,sizeof(filename),"%s\\case-pronunciation-trace.txt",directory);file=fopen(filename,"ab");if(!file)failed=1;}
    if(file){
        if(fprintf(file,"call=7 status=%d flags=%u lex=-1 auxiliary=-1 caller=%lld rules=-1 text=",status,mode,caller_rva)<0)failed=1;
        for(size_t i=0;text[i];i++)if(fprintf(file,"%04x",(unsigned)text[i])<0)failed=1;
        if(fprintf(file," scope= phones=")<0)failed=1;
        for(size_t i=0;i<length;i++)if(fprintf(file,"%04x",(unsigned)output[i])<0)failed=1;
        if(fprintf(file," sample=\n")<0||ferror(file))failed=1;
        if(fclose(file))failed=1;
    }
    if(failed)InterlockedIncrement(&case_pronunciation_failed);else InterlockedIncrement(&case_pronunciation_saved);
    ReleaseSRWLockExclusive(&case_pronunciation_lock);InterlockedDecrement(&case_pronunciation_active);return status;
}
typedef unsigned (__cdecl *CaseWordMapFn)(void *,void *);
static CaseWordMapFn original_case_word_map;
static unsigned __cdecl trace_case_word_map(void *self,void *word) {
    InterlockedIncrement(&case_pronunciation_active);InterlockedIncrement(&case_pronunciation_calls);
    wchar_t text[1025]={0},before[385]={0},after[385]={0};int failed=!self||!word;unsigned language=0,target=0,kind=0;
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    uintptr_t caller=(uintptr_t)__builtin_return_address(0);long long caller_rva=-1;
    if(module&&caller>=(uintptr_t)module&&caller<(uintptr_t)module+0x5b0000)caller_rva=(long long)(caller-(uintptr_t)module);
    uintptr_t *v=word?*(uintptr_t **)word:NULL;
    if(!module||!v||!v[0x38/8]||!v[0x80/8]||!v[0xf0/8])failed=1;
    if(!failed){
        language=((unsigned (__cdecl *)(void *))v[0x38/8])(word)&0xffffu;target=*(unsigned short *)((char *)self+8);kind=*(unsigned *)((char *)word+0xb8);
        if(kind>=0x5b0000||!copy_case_text(text,1025,((const wchar_t *(__cdecl *)(void *))v[0x80/8])(word))||
            !copy_case_text(before,385,((const wchar_t *(__cdecl *)(void *))v[0xf0/8])(word)))failed=1;
    }
    unsigned status=original_case_word_map(self,word);
    if(!failed&&!copy_case_text(after,385,((const wchar_t *(__cdecl *)(void *))v[0xf0/8])(word)))failed=1;
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!size||size>=sizeof(directory))failed=1;
    AcquireSRWLockExclusive(&case_pronunciation_lock);FILE *file=NULL;
    if(!failed){snprintf(filename,sizeof(filename),"%s\\case-pronunciation-trace.txt",directory);file=fopen(filename,"ab");if(!file)failed=1;}
    if(file){
        if(fprintf(file,"call=8 status=%d flags=%u lex=%u auxiliary=%u caller=%lld rules=-1 text=",(int)status,language,target,kind,caller_rva)<0)failed=1;
        for(size_t i=0;text[i];i++)if(fprintf(file,"%04x",(unsigned)text[i])<0)failed=1;
        if(fprintf(file," scope=")<0)failed=1;
        for(size_t i=0;before[i];i++)if(fprintf(file,"%04x",(unsigned)before[i])<0)failed=1;
        if(fprintf(file," phones=")<0)failed=1;
        for(size_t i=0;after[i];i++)if(fprintf(file,"%04x",(unsigned)after[i])<0)failed=1;
        if(fprintf(file," sample=\n")<0||ferror(file))failed=1;
        if(fclose(file))failed=1;
    }
    if(failed)InterlockedIncrement(&case_pronunciation_failed);else InterlockedIncrement(&case_pronunciation_saved);
    ReleaseSRWLockExclusive(&case_pronunciation_lock);InterlockedDecrement(&case_pronunciation_active);return status;
}
typedef int (__cdecl *CaseMapScanFn)(void *,void *,unsigned short);
static CaseMapScanFn original_case_map_scan;
static int __cdecl trace_case_map_scan(void *self,void *mapping,unsigned short target_language) {
    InterlockedIncrement(&case_pronunciation_active);
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    uintptr_t caller=(uintptr_t)__builtin_return_address(0);long long caller_rva=-1;
    if(module&&caller>=(uintptr_t)module&&caller<(uintptr_t)module+0x5b0000)caller_rva=(long long)(caller-(uintptr_t)module);
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    int invalid=!self||!mapping||!module||!size||size>=sizeof(directory);unsigned count=0;
    void **node=invalid?NULL:*(void ***)((char *)self+0x50);
    while(node&&!invalid){
        if(++count>1024){invalid=1;break;}
        void *word=node[2];uintptr_t *v=word?*(uintptr_t **)word:NULL;
        if(!v||!v[0x38/8]||!v[0x58/8]||!v[0x80/8]||!v[0xf0/8]){invalid=1;break;}
        unsigned language=((unsigned (__cdecl *)(void *))v[0x38/8])(word)&0xffffu;
        const wchar_t *pron=((const wchar_t *(__cdecl *)(void *))v[0xf0/8])(word);
        long long skip=pron&&(!target_language||language==target_language)?(long long)((unsigned (__cdecl *)(void *))v[0x58/8])(word):-1;
        long long method=case_method_rva(word,0x58/8,(uintptr_t)module);
        wchar_t text[1025]={0},before[385]={0};
        if(skip>=0x5b0000||!copy_case_text(text,1025,((const wchar_t *(__cdecl *)(void *))v[0x80/8])(word))||!copy_case_text(before,385,pron)){invalid=1;break;}
        InterlockedIncrement(&case_pronunciation_calls);AcquireSRWLockExclusive(&case_pronunciation_lock);
        snprintf(filename,sizeof(filename),"%s\\case-pronunciation-trace.txt",directory);FILE *file=fopen(filename,"ab");int failed=!file;
        if(file){
            if(fprintf(file,"call=9 status=0 flags=%u lex=%u auxiliary=%lld caller=%lld rules=%u text=",(unsigned)target_language,language,skip,caller_rva,pron?1u:0u)<0)failed=1;
            for(size_t i=0;text[i];i++)if(fprintf(file,"%04x",(unsigned)text[i])<0)failed=1;
            if(fprintf(file," scope=")<0)failed=1;
            for(size_t i=0;before[i];i++)if(fprintf(file,"%04x",(unsigned)before[i])<0)failed=1;
            if(fprintf(file," phones= sample=%08x\n",method<0?0xffffffffu:(unsigned)method)<0||ferror(file))failed=1;
            if(fclose(file))failed=1;
        }
        if(failed)InterlockedIncrement(&case_pronunciation_failed);else InterlockedIncrement(&case_pronunciation_saved);
        ReleaseSRWLockExclusive(&case_pronunciation_lock);node=(void **)node[0];
    }
    if(invalid){InterlockedIncrement(&case_pronunciation_calls);InterlockedIncrement(&case_pronunciation_failed);}
    int status=original_case_map_scan(self,mapping,target_language);InterlockedDecrement(&case_pronunciation_active);return status;
}
typedef int (__cdecl *CaseSkipSetterFn)(void *,unsigned);
static CaseSkipSetterFn original_case_skip_setter;
static int __cdecl trace_case_skip_setter(void *word,unsigned value) {
    InterlockedIncrement(&case_pronunciation_active);InterlockedIncrement(&case_pronunciation_calls);
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    uintptr_t caller=(uintptr_t)__builtin_return_address(0);long long caller_rva=-1,old=-1;unsigned language=0;
    int failed=!word||!module;wchar_t text[1025]={0};
    if(module&&caller>=(uintptr_t)module&&caller<(uintptr_t)module+0x5b0000)caller_rva=(long long)(caller-(uintptr_t)module);
    if(!failed){
        unsigned previous=*(unsigned *)((char *)word+0x4fc);if(previous<0x5b0000)old=previous;
        uintptr_t *v=*(uintptr_t **)word;
        if(v&&case_method_rva(word,0x38/8,(uintptr_t)module)>=0)language=((unsigned (__cdecl *)(void *))v[0x38/8])(word)&0xffffu;
        if(v&&case_method_rva(word,0x80/8,(uintptr_t)module)>=0&&!copy_case_text(text,1025,((const wchar_t *(__cdecl *)(void *))v[0x80/8])(word)))failed=1;
    }
    int status=original_case_skip_setter(word,value);
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!size||size>=sizeof(directory))failed=1;
    AcquireSRWLockExclusive(&case_pronunciation_lock);FILE *file=NULL;
    if(!failed){snprintf(filename,sizeof(filename),"%s\\case-pronunciation-trace.txt",directory);file=fopen(filename,"ab");if(!file)failed=1;}
    if(file){
        if(fprintf(file,"call=10 status=%d flags=%u lex=%lld auxiliary=%u caller=%lld rules=-1 text=",status,value,old,language,caller_rva)<0)failed=1;
        for(size_t i=0;text[i];i++)if(fprintf(file,"%04x",(unsigned)text[i])<0)failed=1;
        if(fprintf(file," scope= phones= sample=\n")<0||ferror(file))failed=1;
        if(fclose(file))failed=1;
    }
    if(failed)InterlockedIncrement(&case_pronunciation_failed);else InterlockedIncrement(&case_pronunciation_saved);
    ReleaseSRWLockExclusive(&case_pronunciation_lock);InterlockedDecrement(&case_pronunciation_active);return status;
}
typedef int (__cdecl *CaseMixLookupFn)(void *,const wchar_t *,void *,unsigned short,unsigned,wchar_t *,unsigned,unsigned);
static CaseMixLookupFn original_case_mix_lookup;
#ifdef AASC_MIXLINGUAL_PROBE
static volatile LONG mixlingual_probe_started,mixlingual_probe_running;
static wchar_t mixlingual_probe_letter(unsigned index){return (wchar_t)((index<26?L'A':L'a')+(index%26));}
static void probe_case_mix_lookup(void *self,void *scope,unsigned short kind,unsigned mode,unsigned extra) {
    if(!self||!scope||kind!=80||InterlockedCompareExchange(&mixlingual_probe_started,1,0)!=0)return;
    InterlockedExchange(&mixlingual_probe_running,1);
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));FILE *file=NULL;int failed=!size||size>=sizeof(directory);
    if(!failed){snprintf(filename,sizeof(filename),"%s\\mixlingual-probe.txt",directory);file=fopen(filename,"wb");if(!file)failed=1;}
    if(file&&fprintf(file,"cases=2756\n")<0)failed=1;
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    typedef void *(__cdecl *CopyScopeFn)(void *,void *);CopyScopeFn copy=(CopyScopeFn)((uintptr_t)module+0x4001c);
    for(unsigned index=0;index<2756&&!failed;index++){
        wchar_t word[3]={0},output[385]={0};unsigned char copy_scope[40] __attribute__((aligned(8)))={0};
        if(index<52)word[0]=mixlingual_probe_letter(index);
        else {unsigned pair=index-52;word[0]=mixlingual_probe_letter(pair/52);word[1]=mixlingual_probe_letter(pair%52);}
        if(!copy(copy_scope,scope)){failed=1;break;}
        int status=original_case_mix_lookup(self,word,copy_scope,kind,mode,output,385,extra);unsigned length=0;
        if(status==0){while(length<385&&output[length])length++;if(!length||length>=385){failed=1;break;}}
        else if(status!=1){failed=1;break;}
        if(fprintf(file,"case %u %d %u ",index,status,length)<0){failed=1;break;}
        if(!length){if(fprintf(file,"-")<0)failed=1;}
        for(unsigned i=0;i<length;i++)if(fprintf(file,"%04x",(unsigned)output[i])<0)failed=1;
        if(fprintf(file,"\n")<0)failed=1;
    }
    if(file){if(!failed&&fprintf(file,"end=2756\n")<0)failed=1;if(ferror(file))failed=1;if(fclose(file))failed=1;}
    if(failed)InterlockedIncrement(&case_pronunciation_failed);
    InterlockedExchange(&mixlingual_probe_running,0);
}
#endif
typedef void *(__cdecl *CaseScopeFindFn)(void *,void *);
static CaseScopeFindFn original_case_scope_find;
static void *__cdecl trace_case_scope_find(void *self,void *scope) {
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");uintptr_t caller=(uintptr_t)__builtin_return_address(0);
    if(!module||caller!=(uintptr_t)module+0x1ee14d
#ifdef AASC_MIXLINGUAL_PROBE
        ||InterlockedCompareExchange(&mixlingual_probe_running,0,0)
#endif
    )return original_case_scope_find(self,scope);
    InterlockedIncrement(&case_pronunciation_active);InterlockedIncrement(&case_pronunciation_calls);
    wchar_t text[1025]={0};int failed=!self||!scope||!copy_case_text(text,1025,*(const wchar_t **)((char *)scope+8));
    void *found=original_case_scope_find(self,scope);long long method=case_method_rva(found,3,(uintptr_t)module),inner_method=-1,delegate=-1;unsigned fingerprints[4]={0xffffffffu,0xffffffffu,0xffffffffu,0xffffffffu};
    if(found&&method==0x0b94e0){void *holder=*(void **)((char *)found+0x18);void *inner=holder?*(void **)((char *)holder+0x38):NULL;inner_method=case_method_rva(inner,1,(uintptr_t)module);
        if(inner&&inner_method==0x1a3380){void *provider=*(void **)((char *)inner+8);delegate=case_method_rva(provider,5,(uintptr_t)module);
            if(provider&&delegate==0x206b40){unsigned char *resource=*(unsigned char **)((char *)provider+0xa0);MEMORY_BASIC_INFORMATION memory;
                if(resource&&VirtualQuery(resource,&memory,sizeof(memory))&&memory.State==MEM_COMMIT&&!(memory.Protect&(PAGE_GUARD|PAGE_NOACCESS))&&
                    (uintptr_t)resource>=(uintptr_t)memory.BaseAddress&&((uintptr_t)resource-(uintptr_t)memory.BaseAddress)<=memory.RegionSize&&
                    memory.RegionSize-((uintptr_t)resource-(uintptr_t)memory.BaseAddress)>=256){
                    for(unsigned part=0;part<4;part++){fingerprints[part]=2166136261u;for(unsigned i=0;i<64;i++){fingerprints[part]^=resource[part*64+i];fingerprints[part]*=16777619u;}}
                }
            }
        }}
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!size||size>=sizeof(directory))failed=1;
    AcquireSRWLockExclusive(&case_pronunciation_lock);FILE *file=NULL;
    if(!failed){snprintf(filename,sizeof(filename),"%s\\case-pronunciation-trace.txt",directory);file=fopen(filename,"ab");if(!file)failed=1;}
    if(file){
        if(fprintf(file,"call=13 status=0 flags=%u lex=%lld auxiliary=%lld caller=%lld rules=-1 text=",found?1u:0u,method,inner_method,(long long)(caller-(uintptr_t)module))<0)failed=1;
        for(size_t i=0;text[i];i++)if(fprintf(file,"%04x",(unsigned)text[i])<0)failed=1;
        if(fprintf(file," scope= phones= sample=%08x%08x%08x%08x%08x\n",delegate<0?0xffffffffu:(unsigned)delegate,fingerprints[0],fingerprints[1],fingerprints[2],fingerprints[3])<0||ferror(file))failed=1;
        if(fclose(file))failed=1;
    }
    if(failed)InterlockedIncrement(&case_pronunciation_failed);else InterlockedIncrement(&case_pronunciation_saved);
    ReleaseSRWLockExclusive(&case_pronunciation_lock);InterlockedDecrement(&case_pronunciation_active);return found;
}
static void trace_case_mix_lexicons(void *manager,const wchar_t *text,unsigned language,uintptr_t module,uintptr_t caller) {
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    int failed=!manager||!size||size>=sizeof(directory);unsigned index=0;
    void **node=failed?NULL:*(void ***)((char *)manager+0x48);
    while(node&&!failed){
        if(index>=1024||!node[2]){failed=1;break;}
        long long method=case_method_rva(node[2],1,module);InterlockedIncrement(&case_pronunciation_calls);
        AcquireSRWLockExclusive(&case_pronunciation_lock);snprintf(filename,sizeof(filename),"%s\\case-pronunciation-trace.txt",directory);FILE *file=fopen(filename,"ab");int error=!file;
        if(file){
            if(fprintf(file,"call=12 status=0 flags=%u lex=%lld auxiliary=%u caller=%lld rules=-1 text=",index,method,language,(long long)(caller-module))<0)error=1;
            for(size_t i=0;text[i];i++)if(fprintf(file,"%04x",(unsigned)text[i])<0)error=1;
            if(fprintf(file," scope= phones= sample=\n")<0||ferror(file))error=1;
            if(fclose(file))error=1;
        }
        if(error)InterlockedIncrement(&case_pronunciation_failed);else InterlockedIncrement(&case_pronunciation_saved);
        ReleaseSRWLockExclusive(&case_pronunciation_lock);index++;node=(void **)node[0];
    }
    if(failed){InterlockedIncrement(&case_pronunciation_calls);InterlockedIncrement(&case_pronunciation_failed);}
}
static int __cdecl trace_case_mix_lookup(void *self,const wchar_t *word,void *scope,unsigned short kind,unsigned mode,wchar_t *output,unsigned capacity,unsigned extra) {
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");uintptr_t caller=(uintptr_t)__builtin_return_address(0);
    unsigned fallback=module&&caller==(uintptr_t)module+0x21354e;
    if(!module||(!fallback&&caller!=(uintptr_t)module+0x1df7be))return original_case_mix_lookup(self,word,scope,kind,mode,output,capacity,extra);
    InterlockedIncrement(&case_pronunciation_active);InterlockedIncrement(&case_pronunciation_calls);
    wchar_t text[1025]={0};int failed=!self||!word||!copy_case_text(text,1025,word);long long method=-1;unsigned language=0;
    if(self){void *manager=*(void **)((char *)self+8);language=*(unsigned short *)((char *)self+0x10);method=case_method_rva(manager,0,(uintptr_t)module);
        if(!failed&&!fallback)trace_case_mix_lexicons(manager,text,language,(uintptr_t)module,caller);}
#ifdef AASC_MIXLINGUAL_PROBE
    if(!failed&&!fallback)probe_case_mix_lookup(self,scope,kind,mode,extra);
#endif
    int status=original_case_mix_lookup(self,word,scope,kind,mode,output,capacity,extra);size_t length=0;
    if(status==0){if(!output||!capacity||capacity>4096)failed=1;else{while(length<capacity&&output[length])length++;if(length>=capacity||length>384)failed=1;}}
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!size||size>=sizeof(directory))failed=1;
    AcquireSRWLockExclusive(&case_pronunciation_lock);FILE *file=NULL;
    if(!failed){snprintf(filename,sizeof(filename),"%s\\case-pronunciation-trace.txt",directory);file=fopen(filename,"ab");if(!file)failed=1;}
    if(file){
        if(fprintf(file,"call=%u status=%d flags=%u lex=%lld auxiliary=%u caller=%lld rules=-1 text=",fallback?22u:11u,status,(unsigned)kind,method,language,(long long)(caller-(uintptr_t)module))<0)failed=1;
        for(size_t i=0;text[i];i++)if(fprintf(file,"%04x",(unsigned)text[i])<0)failed=1;
        if(fprintf(file," scope= phones=")<0)failed=1;
        for(size_t i=0;i<length;i++)if(fprintf(file,"%04x",(unsigned)output[i])<0)failed=1;
        if(fprintf(file," sample=\n")<0||ferror(file))failed=1;
        if(fclose(file))failed=1;
    }
    if(failed)InterlockedIncrement(&case_pronunciation_failed);else InterlockedIncrement(&case_pronunciation_saved);
    ReleaseSRWLockExclusive(&case_pronunciation_lock);InterlockedDecrement(&case_pronunciation_active);return status;
}
typedef void *(__cdecl *CasePhoneCopyFn)(void *,void *);
static CasePhoneCopyFn original_case_phone_copy;
static void *__cdecl trace_case_phone_copy(void *destination,void *source) {
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");uintptr_t caller=(uintptr_t)__builtin_return_address(0);
    if(!module||caller!=(uintptr_t)module+0x0f30a3)return original_case_phone_copy(destination,source);
    InterlockedIncrement(&case_pronunciation_active);InterlockedIncrement(&case_pronunciation_calls);
    wchar_t text[1025]={0};int failed=!source||!copy_case_text(text,1025,*(const wchar_t **)((char *)source+8));
    void *result=original_case_phone_copy(destination,source);
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!size||size>=sizeof(directory))failed=1;
    AcquireSRWLockExclusive(&case_pronunciation_lock);FILE *file=NULL;
    if(!failed){snprintf(filename,sizeof(filename),"%s\\case-pronunciation-trace.txt",directory);file=fopen(filename,"ab");if(!file)failed=1;}
    if(file){
        if(fprintf(file,"call=14 status=0 flags=0 lex=-1 auxiliary=-1 caller=%lld rules=-1 text=",(long long)(caller-(uintptr_t)module))<0)failed=1;
        for(size_t i=0;text[i];i++)if(fprintf(file,"%04x",(unsigned)text[i])<0)failed=1;
        if(fprintf(file," scope= phones= sample=\n")<0||ferror(file))failed=1;
        if(fclose(file))failed=1;
    }
    if(failed)InterlockedIncrement(&case_pronunciation_failed);else InterlockedIncrement(&case_pronunciation_saved);
    ReleaseSRWLockExclusive(&case_pronunciation_lock);InterlockedDecrement(&case_pronunciation_active);return result;
}
typedef int (__cdecl *CaseCompoundComposeFn)(void *,void *,void *,wchar_t *,unsigned);
static CaseCompoundComposeFn original_case_compound_compose;
/* 片段组合仅作原输出和方法定位，不把原音素写回独立运行时。 */
static int __cdecl trace_case_compound_compose(void *self,void *parts,void *attributes,wchar_t *output,unsigned capacity) {
    InterlockedIncrement(&case_pronunciation_active);InterlockedIncrement(&case_pronunciation_calls);
    wchar_t text[1025]={0},scope[1025]={0},phones[385]={0};void *seen[128];unsigned count=0,length=0,scope_length=0;
    int failed=!self||!parts;long long selector=-1,append=-1,caller=-1;
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");uintptr_t return_address=(uintptr_t)__builtin_return_address(0);
    if(!module)failed=1;
    if(!failed) {
        void *filter=*(void **)((char *)self+0x60),*phoneme=*(void **)((char *)self+0x28);
        selector=case_method_rva(filter,14,(uintptr_t)module);append=case_method_rva(phoneme,39,(uintptr_t)module);
        if((filter&&selector<0)||append<0||return_address<(uintptr_t)module||return_address>=(uintptr_t)module+0x5b0000)failed=1;
        else caller=(long long)(return_address-(uintptr_t)module);
        void **node=*(void ***)parts;
        while(node&&!failed) {
            if(count>=128||!node[2]){failed=1;break;}
            for(unsigned i=0;i<count;i++)if(seen[i]==node)failed=1;
            if(failed)break;
            seen[count]=node;
            const wchar_t *word=node[2];if(count){if(scope_length>=1024){failed=1;break;}scope[scope_length++]=L' ';}
            unsigned position=0;
            while(word[position]&&!failed){if(length>=1024||scope_length>=1024){failed=1;break;}text[length++]=word[position];scope[scope_length++]=word[position++];}
            if(!position)failed=1;
            count++;node=node[0];
        }
        if(!count)failed=1;
    }
    int status=original_case_compound_compose(self,parts,attributes,output,capacity);
    if(status==0&&(!output||!copy_case_text(phones,385,output)||!phones[0]))failed=1;
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));if(!size||size>=sizeof(directory))failed=1;
    AcquireSRWLockExclusive(&case_pronunciation_lock);FILE *file=NULL;
    if(!failed){snprintf(filename,sizeof(filename),"%s\\case-pronunciation-trace.txt",directory);file=fopen(filename,"ab");if(!file)failed=1;}
    if(file) {
        if(fprintf(file,"call=15 status=%d flags=%u lex=%lld auxiliary=%lld caller=%lld rules=-1 text=",status,capacity,selector,append,caller)<0)failed=1;
        for(unsigned i=0;text[i];i++)if(fprintf(file,"%04x",(unsigned)text[i])<0)failed=1;
        if(fprintf(file," scope=")<0)failed=1;
        for(unsigned i=0;scope[i];i++)if(fprintf(file,"%04x",(unsigned)scope[i])<0)failed=1;
        if(fprintf(file," phones=")<0)failed=1;
        for(unsigned i=0;phones[i];i++)if(fprintf(file,"%04x",(unsigned)phones[i])<0)failed=1;
        if(fprintf(file," sample=\n")<0||ferror(file))failed=1;
        if(fclose(file))failed=1;
    }
    if(failed)InterlockedIncrement(&case_pronunciation_failed);else InterlockedIncrement(&case_pronunciation_saved);
    ReleaseSRWLockExclusive(&case_pronunciation_lock);InterlockedDecrement(&case_pronunciation_active);return status;
}
/* 选音与词发音写回共用有界记录；原对象/授权不落盘，状态和原调用次数不变。 */
typedef int (__cdecl *CaseExactFn)(void *,unsigned short,wchar_t **);
typedef int (__cdecl *CaseFirstFn)(void *,wchar_t **);
typedef int (__cdecl *CaseWriteFn)(void *,const wchar_t *,unsigned,unsigned);
static CaseExactFn original_case_exact;
static CaseFirstFn original_case_first;
static CaseWriteFn original_case_write;
typedef int (__cdecl *CaseAttributeFn)(void *,unsigned,void *);
static CaseAttributeFn original_case_attribute;
typedef int (__cdecl *CasePhoneCompareFn)(const wchar_t *,const wchar_t *,unsigned,void *);
typedef int (__cdecl *CaseRnnWriteFn)(void *,void *,const wchar_t *);
static CasePhoneCompareFn original_case_phone_compare;
static CaseRnnWriteFn original_case_rnn_write;
static void save_case_selection(unsigned call,int status,unsigned flags,long long before,long long after,uintptr_t caller,
                                const wchar_t *text,const wchar_t *scope,const wchar_t *phones,int failed) {
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");long long relative=-1;
    if(module&&caller>=(uintptr_t)module&&caller<(uintptr_t)module+0x5b0000)relative=(long long)(caller-(uintptr_t)module);
    if(!size||size>=sizeof(directory))failed=1;
    AcquireSRWLockExclusive(&case_pronunciation_lock);FILE *file=NULL;
    if(!failed){snprintf(filename,sizeof(filename),"%s\\case-pronunciation-trace.txt",directory);file=fopen(filename,"ab");if(!file)failed=1;}
    if(file){
        if(fprintf(file,"call=%u status=%d flags=%u lex=%lld auxiliary=%lld caller=%lld rules=-1 text=",call,status,flags,before,after,relative)<0)failed=1;
        for(unsigned i=0;text[i];i++)if(fprintf(file,"%04x",(unsigned)text[i])<0)failed=1;
        if(fprintf(file," scope=")<0)failed=1;
        for(unsigned i=0;scope[i];i++)if(fprintf(file,"%04x",(unsigned)scope[i])<0)failed=1;
        if(fprintf(file," phones=")<0)failed=1;
        if(status==0)for(unsigned i=0;phones[i];i++)if(fprintf(file,"%04x",(unsigned)phones[i])<0)failed=1;
        if(fprintf(file," sample=\n")<0||ferror(file))failed=1;
        if(fclose(file))failed=1;
    }
    if(failed)InterlockedIncrement(&case_pronunciation_failed);else InterlockedIncrement(&case_pronunciation_saved);
    ReleaseSRWLockExclusive(&case_pronunciation_lock);
}
static int __cdecl trace_case_exact(void *self,unsigned short tag,wchar_t **output) {
    InterlockedIncrement(&case_pronunciation_active);InterlockedIncrement(&case_pronunciation_calls);
    int status=original_case_exact(self,tag,output);wchar_t phones[385]={0};
    int failed=status==0&&(!output||!copy_case_text(phones,385,*output));
    save_case_selection(16,status,tag,-1,-1,(uintptr_t)__builtin_return_address(0),L"",L"",phones,failed);
    InterlockedDecrement(&case_pronunciation_active);return status;
}
static int __cdecl trace_case_first(void *self,wchar_t **output) {
    InterlockedIncrement(&case_pronunciation_active);InterlockedIncrement(&case_pronunciation_calls);
    int status=original_case_first(self,output);wchar_t phones[385]={0};
    int failed=status==0&&(!output||!copy_case_text(phones,385,*output));
    save_case_selection(17,status,0,-1,-1,(uintptr_t)__builtin_return_address(0),L"",L"",phones,failed);
    InterlockedDecrement(&case_pronunciation_active);return status;
}
static int __cdecl trace_case_write(void *self,const wchar_t *input,unsigned source,unsigned force) {
    InterlockedIncrement(&case_pronunciation_active);InterlockedIncrement(&case_pronunciation_calls);
    wchar_t text[1025]={0},scope[1025]={0},phones[385]={0};int failed=!self||!copy_case_text(phones,385,input);long long before=-1,after=-1;
    if(self){
        uintptr_t *table=*(uintptr_t **)self;before=*(unsigned *)((char *)self+0x380);
        if(!table||!table[0x80/8]||!table[0x120/8])failed=1;
        else if(!copy_case_text(text,1025,((const wchar_t *(__cdecl *)(void *))table[0x80/8])(self))||
                !copy_case_text(scope,1025,((const wchar_t *(__cdecl *)(void *))table[0x120/8])(self)))failed=1;
    }
    int status=original_case_write(self,input,source,force);if(self)after=*(unsigned *)((char *)self+0x380);
    save_case_selection(18,status,source,before,after,(uintptr_t)__builtin_return_address(0),text,scope,phones,failed);
    InterlockedDecrement(&case_pronunciation_active);return status;
}
/* 只观察实际发生的FCS属性请求，不为了采样额外执行任何getter。 */
static int __cdecl trace_case_attribute(void *self,unsigned attribute,void *output) {
    InterlockedIncrement(&case_pronunciation_active);InterlockedIncrement(&case_pronunciation_calls);
    wchar_t text[1025]={0},value[1025]={0};int failed=!self||!output;long long kind=-1,present=-1;
    void *word=self?*(void **)((char *)self+0x18):NULL;
    if(word){uintptr_t *table=*(uintptr_t **)word;
        if(!table||!table[0x80/8]||!copy_case_text(text,1025,((const wchar_t *(__cdecl *)(void *))table[0x80/8])(word)))failed=1;
    }else failed=1;
    int status=original_case_attribute(self,attribute,output);
    if(status==0&&output){kind=*(unsigned *)output;
        if(kind==0){present=1;swprintf(value,1025,L"%u",*(unsigned *)((char *)output+8));}
        else if(kind==1){const wchar_t *string=*(const wchar_t **)((char *)output+8);present=string?1:0;if(!copy_case_text(value,1025,string))failed=1;}
        else failed=1;
    }
    save_case_selection(19,status,attribute,kind,present,(uintptr_t)__builtin_return_address(0),text,value,L"",failed);
    InterlockedDecrement(&case_pronunciation_active);return status;
}
/* 只观察原RNN回填调用者的音素比较，不扩大到其他内部比较路径。 */
static int __cdecl trace_case_phone_compare(const wchar_t *left,const wchar_t *right,unsigned mode,void *phoneme){
    uintptr_t caller=(uintptr_t)__builtin_return_address(0);
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    if(!module||caller!=(uintptr_t)module+0x12ceb5)return original_case_phone_compare(left,right,mode,phoneme);
    InterlockedIncrement(&case_pronunciation_active);InterlockedIncrement(&case_pronunciation_calls);
    wchar_t a[385]={0},b[385]={0};int failed=!copy_case_text(a,385,left)||!copy_case_text(b,385,right);
    int result=original_case_phone_compare(left,right,mode,phoneme);if(result!=0&&result!=1)failed=1;
    save_case_selection(20,0,(unsigned)result,mode,-1,caller,L"",b,a,failed);
    InterlockedDecrement(&case_pronunciation_active);return result;
}
static int __cdecl trace_case_rnn_write(void *self,void *word,const wchar_t *model){
    InterlockedIncrement(&case_pronunciation_active);InterlockedIncrement(&case_pronunciation_calls);
    wchar_t text[1025]={0},input[385]={0},output[385]={0};int failed=!word||!copy_case_text(input,385,model);unsigned before=0,after=0;
    uintptr_t *table=word?*(uintptr_t **)word:NULL;
    if(!table||!table[0x80/8]||!table[0xf0/8])failed=1;
    else if(!copy_case_text(text,1025,((const wchar_t *(__cdecl *)(void *))table[0x80/8])(word)))failed=1;
    if(word)before=*(unsigned *)((char *)word+0x380);
    int status=original_case_rnn_write(self,word,model);
    if(word)after=*(unsigned *)((char *)word+0x380);
    if(status==0&&table&&!copy_case_text(output,385,((const wchar_t *(__cdecl *)(void *))table[0xf0/8])(word)))failed=1;
    save_case_selection(21,status,after,before,-1,(uintptr_t)__builtin_return_address(0),text,input,output,failed);
    InterlockedDecrement(&case_pronunciation_active);return status;
}
#ifdef AASC_TRACE_FULL_POS
/* 仅完整原链采集：观察真实POS链入口/出口，不改候选、类型或词序。 */
typedef int (__cdecl *CasePosFn)(void *,void *);
static CasePosFn original_case_pos;
static void save_case_pos_chain(void *first,unsigned event,int status,uintptr_t caller){
    unsigned count=0;unsigned char *token=first;
    while(token){
        InterlockedIncrement(&case_pronunciation_calls);
        wchar_t word[1025]={0},variants[257]={0},candidates[257]={0};
        uint64_t size=*(uint64_t *)(token+0x18),variant_size=*(uint64_t *)(token+0x38);
        unsigned kind=*(unsigned *)(token+0x0c),tag=*(unsigned short *)(token+8);
        unsigned short *values=*(unsigned short **)(token+0x10),*choices=*(unsigned short **)(token+0x30);
        int failed=status!=0||count++>=1024||kind>3||size>256||variant_size>256||(!values&&size)||(!choices&&variant_size)||!copy_case_text(word,1025,*(const wchar_t **)token);
        if(!failed){
            for(unsigned i=0;i<size;i++){if(values[i]==65535){failed=1;break;}candidates[i]=(wchar_t)(values[i]+1);}
            for(unsigned i=0;i<variant_size;i++){if(choices[i]==65535){failed=1;break;}variants[i]=(wchar_t)(choices[i]+1);}
        }
        save_case_selection(event,0,tag,kind,(long long)size,caller,word,variants,candidates,failed);
        if(failed)break;
        token=*(unsigned char **)(token+0x50);
    }
}
static int __cdecl trace_case_pos(void *self,void *first){
    InterlockedIncrement(&case_pronunciation_active);uintptr_t caller=(uintptr_t)__builtin_return_address(0);
    save_case_pos_chain(first,23,0,caller);int status=original_case_pos(self,first);
    save_case_pos_chain(first,24,status,caller);InterlockedDecrement(&case_pronunciation_active);return status;
}
#endif
static int install_case_pronunciation_trace(void) {
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll"); if(!module)return 0;
#ifdef AASC_TRACE_FULL_POS
    const unsigned char pos_expected[15]={0x48,0x89,0x5c,0x24,0x08,0x48,0x89,0x74,0x24,0x10,0x57,0x48,0x83,0xec,0x20};
#endif
    const unsigned char expected[18]={0x40,0x55,0x53,0x56,0x57,0x41,0x54,0x41,0x55,0x41,0x56,0x41,0x57,0x48,0x8d,0x6c,0x24,0xe1};
    const unsigned char parent_expected[16]={0x48,0x89,0x5c,0x24,0x18,0x55,0x56,0x57,0x41,0x54,0x41,0x55,0x41,0x56,0x41,0x57};
    const unsigned char provider_expected[17]={0x48,0x89,0x5c,0x24,0x10,0x4c,0x89,0x44,0x24,0x18,0x55,0x56,0x57,0x48,0x83,0xec,0x60};
    const unsigned char internal_expected[21]={0x40,0x55,0x53,0x56,0x57,0x41,0x54,0x41,0x55,0x41,0x56,0x41,0x57,0x48,0x8d,0xac,0x24,0xd8,0xfb,0xff,0xff};
    const unsigned char token_expected[19]={0x48,0x8b,0xc4,0x48,0x89,0x58,0x08,0x48,0x89,0x70,0x10,0x48,0x89,0x78,0x20,0x4c,0x89,0x40,0x18};
    const unsigned char spell_expected[15]={0x48,0x89,0x5c,0x24,0x08,0x48,0x89,0x6c,0x24,0x10,0x48,0x89,0x74,0x24,0x18};
    const unsigned char dispatch_expected[15]={0x48,0x89,0x5c,0x24,0x08,0x48,0x89,0x74,0x24,0x10,0x4c,0x89,0x4c,0x24,0x20};
    const unsigned char word_map_expected[12]={0x48,0x89,0x5c,0x24,0x18,0x55,0x56,0x57,0x41,0x56,0x41,0x57};
    const unsigned char map_scan_expected[15]={0x48,0x89,0x5c,0x24,0x08,0x48,0x89,0x6c,0x24,0x10,0x48,0x89,0x74,0x24,0x18};
    const unsigned char skip_setter_expected[12]={0x89,0x91,0xfc,0x04,0x00,0x00,0x33,0xc0,0xc3,0xcc,0xcc,0xcc};
    const unsigned char mix_lookup_expected[16]={0x40,0x55,0x53,0x56,0x57,0x41,0x54,0x41,0x56,0x41,0x57,0x48,0x8d,0x6c,0x24,0xf9};
    const unsigned char scope_find_expected[15]={0x48,0x89,0x5c,0x24,0x08,0x48,0x89,0x54,0x24,0x10,0x57,0x48,0x83,0xec,0x50};
    const unsigned char phone_copy_expected[13]={0x48,0x89,0x5c,0x24,0x08,0x57,0x48,0x83,0xec,0x20,0x48,0x8b,0xd9};
    const unsigned char compose_expected[13]={0x40,0x53,0x55,0x56,0x57,0x41,0x54,0x41,0x55,0x41,0x56,0x41,0x57};
    const unsigned char exact_expected[15]={0x48,0x89,0x5c,0x24,0x10,0x55,0x56,0x57,0x41,0x56,0x41,0x57,0x48,0x8b,0xec};
    const unsigned char first_expected[15]={0x48,0x89,0x5c,0x24,0x18,0x48,0x89,0x74,0x24,0x20,0x57,0x48,0x83,0xec,0x40};
    const unsigned char write_expected[15]={0x48,0x89,0x5c,0x24,0x10,0x48,0x89,0x6c,0x24,0x18,0x48,0x89,0x74,0x24,0x20};
    const unsigned char attribute_expected[16]={0x48,0x89,0x5c,0x24,0x10,0x55,0x56,0x57,0x41,0x54,0x41,0x55,0x41,0x56,0x41,0x57};
    const unsigned char phone_compare_expected[16]={0x48,0x89,0x5c,0x24,0x18,0x55,0x56,0x57,0x41,0x54,0x41,0x55,0x41,0x56,0x41,0x57};
    const unsigned char rnn_write_expected[17]={0x48,0x89,0x5c,0x24,0x20,0x55,0x56,0x57,0x41,0x56,0x41,0x57,0x48,0x8d,0x6c,0x24,0xc9};
    /* x64固定版本的函数指针槽通过描述表写入跳板，避免按索引增长条件链。 */
    _Static_assert(sizeof(void *)==8 && sizeof(CaseAttributeFn)==8,"需要x64指针表示");
    struct CaseTraceEntry { uintptr_t offset;const unsigned char *prefix;size_t length;void *target;void *original; };
#define CASE_TRACE_ENTRY(offset,prefix,target,slot) {offset,prefix,sizeof(prefix),(void *)target,(void *)&slot}
    const struct CaseTraceEntry entries[]={
#ifdef AASC_TRACE_FULL_POS
        CASE_TRACE_ENTRY(0x229940,pos_expected,trace_case_pos,original_case_pos),
#endif
        CASE_TRACE_ENTRY(0x1d78a0,expected,trace_case_pronunciation_0,original_case_pronunciation[0]),
        CASE_TRACE_ENTRY(0x1de760,expected,trace_case_pronunciation_1,original_case_pronunciation[1]),
        CASE_TRACE_ENTRY(0x120d4c,parent_expected,trace_case_pronunciation_2,original_case_pronunciation[2]),
        CASE_TRACE_ENTRY(0x126ac0,provider_expected,trace_case_provider_0,original_case_provider[0]),
        CASE_TRACE_ENTRY(0x19e448,internal_expected,trace_case_provider_1,original_case_provider[1]),
        CASE_TRACE_ENTRY(0x19eeac,token_expected,trace_case_token,original_case_token),
        CASE_TRACE_ENTRY(0x199ae0,spell_expected,trace_case_spell,original_case_spell),
        CASE_TRACE_ENTRY(0x126710,dispatch_expected,trace_case_dispatch,original_case_dispatch),
        CASE_TRACE_ENTRY(0x0d90a0,word_map_expected,trace_case_word_map,original_case_word_map),
        CASE_TRACE_ENTRY(0x15e7d8,map_scan_expected,trace_case_map_scan,original_case_map_scan),
        CASE_TRACE_ENTRY(0x0f9460,skip_setter_expected,trace_case_skip_setter,original_case_skip_setter),
        CASE_TRACE_ENTRY(0x21367c,mix_lookup_expected,trace_case_mix_lookup,original_case_mix_lookup),
        CASE_TRACE_ENTRY(0x07d4bc,scope_find_expected,trace_case_scope_find,original_case_scope_find),
        CASE_TRACE_ENTRY(0x04001c,phone_copy_expected,trace_case_phone_copy,original_case_phone_copy),
        CASE_TRACE_ENTRY(0x21a9a0,compose_expected,trace_case_compound_compose,original_case_compound_compose),
        CASE_TRACE_ENTRY(0x175020,exact_expected,trace_case_exact,original_case_exact),
        CASE_TRACE_ENTRY(0x175a50,first_expected,trace_case_first,original_case_first),
        CASE_TRACE_ENTRY(0x0fa2f0,write_expected,trace_case_write,original_case_write),
        CASE_TRACE_ENTRY(0x19b720,attribute_expected,trace_case_attribute,original_case_attribute),
        CASE_TRACE_ENTRY(0x1737a0,phone_compare_expected,trace_case_phone_compare,original_case_phone_compare),
        CASE_TRACE_ENTRY(0x12cce0,rnn_write_expected,trace_case_rnn_write,original_case_rnn_write)
    };
#undef CASE_TRACE_ENTRY
    for(unsigned i=0;i<sizeof(entries)/sizeof(entries[0]);i++) {
        const struct CaseTraceEntry *item=&entries[i];
#ifdef AASC_SPELLOUT_PROBE
        if(item->offset==0x199ae0)continue;
#endif
        const size_t length=item->length;
        unsigned char *entry=(unsigned char *)module+item->offset;if(memcmp(entry,item->prefix,length))return 0;
        unsigned char *trampoline=VirtualAlloc(NULL,length+14,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!trampoline)return 0;
        memcpy(trampoline,entry,length);trampoline[length]=0xff;trampoline[length+1]=0x25;memset(trampoline+length+2,0,4);
        uintptr_t back=(uintptr_t)entry+length;memcpy(trampoline+length+6,&back,8);memcpy(item->original,&trampoline,sizeof(trampoline));
        unsigned char patch[21]={0x48,0xb8}; uintptr_t target=(uintptr_t)item->target; memcpy(patch+2,&target,8);
        patch[10]=0xff; patch[11]=0xe0; memset(patch+12,0x90,length-12); DWORD previous;
        if(!VirtualProtect(entry,length,PAGE_EXECUTE_READWRITE,&previous))return 0;
        memcpy(entry,patch,length); VirtualProtect(entry,length,previous,&previous); FlushInstructionCache(GetCurrentProcess(),entry,length);
    }
    return 1;
}
