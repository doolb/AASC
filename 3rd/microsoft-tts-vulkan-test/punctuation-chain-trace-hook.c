/* 隔离参考：采集原标点处理阶段前后的可观察字段。 */
typedef int (__cdecl *PunctuationChainFn)(void *,void *);
static PunctuationChainFn original_punctuation_chain;
typedef struct {void *pointer;unsigned kind;int subtype,skip,special,attribute_type,guard_a,guard_b,has_pron,state,level,marker,state_locked;} PunctuationChainWord;
static int collect_punctuation_chain(uintptr_t base,void *utterance,PunctuationChainWord *words,unsigned *count)
{
    typedef void *(__cdecl *CastFn)(void *,int,void *,void *,int);
    void *derived=((CastFn)(base+0x2db02e))(utterance,0,(void *)(base+0x570d80),(void *)(base+0x570c88),0);
    void *list=derived?((void *(__cdecl *)(void *))(base+0x97064))(derived):NULL;if(!list)return 0;
    uintptr_t *node=*(uintptr_t **)list;*count=0;
    while(node){
        if(*count>=1024 || !node[2])return 0;
        unsigned char *word=(unsigned char *)node[2];uintptr_t *v=*(uintptr_t **)word;PunctuationChainWord *out=&words[(*count)++];
        out->pointer=word;out->kind=*(unsigned *)(word+0xb8);out->subtype=out->kind==1?((int (__cdecl *)(void *))v[0x168/8])(word):-1;
        out->skip=((int (__cdecl *)(void *))v[0x300/8])(word);out->special=((int (__cdecl *)(void *))v[0x308/8])(word);
        out->guard_a=((int (__cdecl *)(void *))v[0x250/8])(word);out->guard_b=((int (__cdecl *)(void *))v[0x260/8])(word);
        const wchar_t *pron=((const wchar_t *(__cdecl *)(void *))v[0xf0/8])(word);out->has_pron=pron&&*pron?1:0;
        out->attribute_type=-1;
        if(out->kind==0||out->kind==4){void *attribute=NULL;int status=((int (__cdecl *)(void *,void **))v[0x170/8])(word,&attribute);if(status<0)return 0;if(attribute)out->attribute_type=*(int *)((char *)attribute+0x34);}
        out->state_locked=*(int *)(word+0x330);out->state=*(int *)(word+0x328);out->level=*(int *)(word+0x334);out->marker=*(int *)(word+0x300);
        node=(uintptr_t *)node[0];
    }
    return *count>0;
}
#ifdef AASC_PUNCTUATION_SILENCE
static int record_punct_silence_snapshot(LONG number,void *utterance,PunctuationChainWord *words,unsigned count);
#endif
static int __cdecl trace_punctuation_chain(void *self,void *utterance)
{
    InterlockedIncrement(&punctuation_chain_active);AcquireSRWLockExclusive(&punctuation_chain_lock);
    LONG number=InterlockedIncrement(&punctuation_chain_calls);int failed=!self||!utterance;
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");uintptr_t base=(uintptr_t)module;
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!module || !size || size>=sizeof(directory))failed=1;
    PunctuationChainWord before[1024],after[1024];unsigned before_count=0,after_count=0;int sentence_type=0,end_mode=0;size_t table_count=0;
    if(!failed){
        table_count=*(size_t *)((char *)self+0x38);
        uintptr_t *uv=*(uintptr_t **)utterance;
        if(((int (__cdecl *)(void *,int *))uv[0x20/8])(utterance,&sentence_type)<0)failed=1;
        typedef void *(__cdecl *CastFn)(void *,int,void *,void *,int);
        void *derived=((CastFn)(base+0x2db02e))(utterance,0,(void *)(base+0x570d80),(void *)(base+0x570c88),0);
        void *holder=derived?*(void **)((char *)derived+0xf8):NULL;void *owner=*(void **)((char *)self+0x10),*setting=NULL;
        if(!owner)failed=1;else {uintptr_t *ov=*(uintptr_t **)owner;setting=((void *(__cdecl *)(void *))ov[0xd8/8])(owner);}
        if(setting)setting=((CastFn)(base+0x2db02e))(setting,0,(void *)(base+0x571d18),(void *)(base+0x572f68),0);
        if(holder && setting){uintptr_t *hv=*(uintptr_t **)holder;end_mode=((int (__cdecl *)(void *))hv[0xe0/8])(holder)!=0 && ((int (__cdecl *)(void *))(base+0x6d088))(setting)!=0;}
        if(!collect_punctuation_chain(base,utterance,before,&before_count))failed=1;
    }
    int status=original_punctuation_chain(self,utterance);
    if(!failed && !collect_punctuation_chain(base,utterance,after,&after_count))failed=1;
    FILE *file=NULL;if(!failed){snprintf(filename,sizeof(filename),"%s\\punctuation-chain-%ld.txt",directory,(long)number);file=fopen(filename,"wb");if(!file)failed=1;}
    if(file){
        if(fprintf(file,"table=%zu sentence=%d end=%d status=%d before=%u after=%u\n",table_count,sentence_type,end_mode,status,before_count,after_count)<0)failed=1;
        for(int phase=0;phase<2 && !failed;phase++){
            PunctuationChainWord *items=phase?after:before;unsigned count=phase?after_count:before_count;
            for(unsigned i=0;i<count;i++){PunctuationChainWord *w=&items[i];
                if(fprintf(file,"%u %d %d %d %d %d %d %d %d %d %d %d\n",w->kind,w->subtype,w->skip,w->special,w->attribute_type,w->guard_a,w->guard_b,w->has_pron,w->state,w->level,w->marker,w->state_locked)<0)failed=1;
            }
        }
        if(ferror(file))failed=1;
        if(fclose(file)!=0)failed=1;
    }
#ifdef AASC_PUNCTUATION_SILENCE
    if(!failed && !record_punct_silence_snapshot(number,utterance,after,after_count))failed=1;
#endif
    if(failed)InterlockedIncrement(&punctuation_chain_failed);else InterlockedIncrement(&punctuation_chain_saved);
    ReleaseSRWLockExclusive(&punctuation_chain_lock);InterlockedDecrement(&punctuation_chain_active);return status;
}
static int install_punctuation_chain_trace(void)
{
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;
    unsigned char *entry=(unsigned char *)module+0xdd1ec;const unsigned char expected[12]={0x48,0x89,0x5c,0x24,0x18,0x55,0x56,0x57,0x41,0x54,0x41,0x56};
    if(memcmp(entry,expected,sizeof(expected)))return 0;
    unsigned char *trampoline=VirtualAlloc(NULL,26,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!trampoline)return 0;
    memcpy(trampoline,entry,12);trampoline[12]=0xff;trampoline[13]=0x25;memset(trampoline+14,0,4);uintptr_t back=(uintptr_t)entry+12;memcpy(trampoline+18,&back,8);original_punctuation_chain=(PunctuationChainFn)trampoline;
    unsigned char patch[12]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_punctuation_chain;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;DWORD old;
    if(!VirtualProtect(entry,sizeof(patch),PAGE_EXECUTE_READWRITE,&old))return 0;
    memcpy(entry,patch,sizeof(patch));VirtualProtect(entry,sizeof(patch),old,&old);FlushInstructionCache(GetCurrentProcess(),entry,sizeof(patch));return 1;
}
