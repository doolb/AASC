/* 隔离参考：原标点边界赋值前后字段与对象身份。 */
typedef int (__cdecl *BoundaryChainFn)(void *,void *);
static BoundaryChainFn original_boundary_chain;
typedef struct {void *pointer;unsigned kind,pron_nonempty,marker,boundary,boundary_locked,strength;} BoundaryChainWord;
static int collect_boundary_chain(uintptr_t base,void *utterance,BoundaryChainWord *words,unsigned *count)
{
    typedef void *(__cdecl *CastFn)(void *,int,void *,void *,int);
    void *derived=((CastFn)(base+0x2db02e))(utterance,0,(void *)(base+0x570d80),(void *)(base+0x570c88),0);
    void *list=derived?((void *(__cdecl *)(void *))(base+0x97064))(derived):NULL;if(!list)return 0;
    uintptr_t *node=*(uintptr_t **)list;*count=0;
    while(node){
        if(*count>=1024 || !node[2])return 0;
        char *word=(char *)node[2];uintptr_t *v=*(uintptr_t **)word;BoundaryChainWord *out=&words[(*count)++];
        const wchar_t *pron=((const wchar_t *(__cdecl *)(void *))v[0xf0/8])(word);
        out->pointer=word;out->kind=*(unsigned *)(word+0xb8);out->pron_nonempty=pron&&*pron?1:0;
        out->marker=*(unsigned *)(word+0x300);out->boundary=*(unsigned *)(word+0x31c);out->boundary_locked=*(unsigned *)(word+0x320);out->strength=*(unsigned *)(word+0x324);
        node=(uintptr_t *)node[0];
    }
    return *count>0;
}
#ifdef AASC_PUNCTUATION_SILENCE
static int record_boundary_punct_silence(LONG number,void *utterance,BoundaryChainWord *words,unsigned count);
#endif
static int __cdecl trace_boundary_chain(void *self,void *utterance)
{
    InterlockedIncrement(&boundary_chain_active);AcquireSRWLockExclusive(&boundary_chain_lock);
    LONG number=InterlockedIncrement(&boundary_chain_calls);int failed=!self||!utterance;
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");uintptr_t base=(uintptr_t)module;
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!module||!size||size>=sizeof(directory))failed=1;
    BoundaryChainWord before[1024],after[1024];unsigned before_count=0,after_count=0,language=0;
    if(!failed){
        void *owner=*(void **)((char *)self+0x10);if(!owner)failed=1;else {uintptr_t *v=*(uintptr_t **)owner;language=((unsigned (__cdecl *)(void *))v[0x48/8])(owner)&0xffffu;}
        if(!collect_boundary_chain(base,utterance,before,&before_count))failed=1;
    }
    int status=original_boundary_chain(self,utterance);
    if(!failed && !collect_boundary_chain(base,utterance,after,&after_count))failed=1;
    if(!failed && before_count!=after_count)failed=1;
    for(unsigned i=0;i<before_count&&!failed;i++)if(before[i].pointer!=after[i].pointer)failed=1;
#ifdef AASC_PUNCTUATION_SILENCE
    if(!failed && !record_boundary_punct_silence(number,utterance,after,after_count))failed=1;
#endif
    FILE *file=NULL;if(!failed){snprintf(filename,sizeof(filename),"%s\\boundary-chain-%ld.txt",directory,(long)number);file=fopen(filename,"wb");if(!file)failed=1;}
    if(file){
        if(fprintf(file,"language=%u status=%d count=%u\n",language,status,before_count)<0)failed=1;
        for(int phase=0;phase<2&&!failed;phase++)for(unsigned i=0;i<before_count;i++){
            BoundaryChainWord *w=phase?&after[i]:&before[i];
            if(fprintf(file,"%u %u %u %u %u %u\n",w->kind,w->pron_nonempty,w->marker,w->boundary,w->boundary_locked,w->strength)<0)failed=1;
        }
        if(ferror(file))failed=1;
        if(fclose(file)!=0)failed=1;
    }
    if(failed)InterlockedIncrement(&boundary_chain_failed);else InterlockedIncrement(&boundary_chain_saved);
    ReleaseSRWLockExclusive(&boundary_chain_lock);InterlockedDecrement(&boundary_chain_active);return status;
}
static int install_boundary_chain_trace(void)
{
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;
    unsigned char *entry=(unsigned char *)module+0x19323c;const unsigned char expected[12]={0x48,0x89,0x5c,0x24,0x18,0x55,0x56,0x57,0x41,0x54,0x41,0x55};
    if(memcmp(entry,expected,12))return 0;
    unsigned char *tr=VirtualAlloc(NULL,26,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!tr)return 0;
    memcpy(tr,entry,12);tr[12]=0xff;tr[13]=0x25;memset(tr+14,0,4);uintptr_t back=(uintptr_t)entry+12;memcpy(tr+18,&back,8);original_boundary_chain=(BoundaryChainFn)tr;
    unsigned char patch[12]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_boundary_chain;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;DWORD old;
    if(!VirtualProtect(entry,12,PAGE_EXECUTE_READWRITE,&old))return 0;
    memcpy(entry,patch,12);VirtualProtect(entry,12,old,&old);FlushInstructionCache(GetCurrentProcess(),entry,12);return 1;
}
