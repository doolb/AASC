/* 隔离参考：句尾回退前后字段及对象身份。 */
typedef int (__cdecl *SentenceEndFn)(void *,void *);
static SentenceEndFn original_sentence_end;
typedef struct {void *pointer;unsigned kind,skip,pron_pointer,state,level,boundary,boundary_locked,state_locked;} SentenceEndWord;
static int collect_sentence_end(uintptr_t base,void *utterance,SentenceEndWord *words,unsigned *count)
{
    typedef void *(__cdecl *CastFn)(void *,int,void *,void *,int);
    void *derived=((CastFn)(base+0x2db02e))(utterance,0,(void *)(base+0x570d80),(void *)(base+0x570c88),0);
    void *list=derived?((void *(__cdecl *)(void *))(base+0x97064))(derived):NULL;if(!list)return 0;
    uintptr_t *node=*(uintptr_t **)list;*count=0;
    while(node){
        if(*count>=1024 || !node[2])return 0;
        char *word=(char *)node[2];uintptr_t *v=*(uintptr_t **)word;SentenceEndWord *out=&words[(*count)++];
        out->pointer=word;out->kind=*(unsigned *)(word+0xb8);out->skip=((int (__cdecl *)(void *))v[0x300/8])(word)!=0;
        out->pron_pointer=((void *(__cdecl *)(void *))v[0xf0/8])(word)!=NULL;
        out->state=*(unsigned *)(word+0x328);out->level=*(unsigned *)(word+0x334);out->boundary=*(unsigned *)(word+0x31c);out->boundary_locked=*(unsigned *)(word+0x320);out->state_locked=*(unsigned *)(word+0x330);
        node=(uintptr_t *)node[0];
    }
    return *count>0;
}
#ifdef AASC_PUNCTUATION_SILENCE
static int record_sentence_punct_silence(LONG number,void *utterance,SentenceEndWord *words,unsigned count);
#endif
static int __cdecl trace_sentence_end(void *self,void *utterance)
{
    InterlockedIncrement(&sentence_end_active);AcquireSRWLockExclusive(&sentence_end_lock);
    LONG number=InterlockedIncrement(&sentence_end_calls);int failed=!self||!utterance,end_mode=0;
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");uintptr_t base=(uintptr_t)module;
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!module||!size||size>=sizeof(directory))failed=1;
    SentenceEndWord before[1024],after[1024];unsigned before_count=0,after_count=0;
    if(!failed){
        typedef void *(__cdecl *CastFn)(void *,int,void *,void *,int);
        void *derived=((CastFn)(base+0x2db02e))(utterance,0,(void *)(base+0x570d80),(void *)(base+0x570c88),0);
        void *holder=derived?*(void **)((char *)derived+0xf8):NULL,*owner=*(void **)((char *)self+0x10),*setting=NULL;
        if(!owner)failed=1;else {uintptr_t *v=*(uintptr_t **)owner;setting=((void *(__cdecl *)(void *))v[0xd8/8])(owner);}
        if(setting)setting=((CastFn)(base+0x2db02e))(setting,0,(void *)(base+0x571d18),(void *)(base+0x572f68),0);
        if(holder && setting){uintptr_t *v=*(uintptr_t **)holder;end_mode=((int (__cdecl *)(void *))v[0xe0/8])(holder)!=0 && ((int (__cdecl *)(void *))(base+0x6d088))(setting)!=0;}
        if(!collect_sentence_end(base,utterance,before,&before_count))failed=1;
    }
    int status=original_sentence_end(self,utterance);
    if(!failed && !collect_sentence_end(base,utterance,after,&after_count))failed=1;
    if(!failed && before_count!=after_count)failed=1;
    for(unsigned i=0;i<before_count&&!failed;i++)if(before[i].pointer!=after[i].pointer)failed=1;
#ifdef AASC_PUNCTUATION_SILENCE
    if(!failed && !record_sentence_punct_silence(number,utterance,after,after_count))failed=1;
#endif
    FILE *file=NULL;if(!failed){snprintf(filename,sizeof(filename),"%s\\sentence-end-%ld.txt",directory,(long)number);file=fopen(filename,"wb");if(!file)failed=1;}
    if(file){
        if(fprintf(file,"mode=%d status=%d count=%u\n",end_mode,status,before_count)<0)failed=1;
        for(int phase=0;phase<2&&!failed;phase++)for(unsigned i=0;i<before_count;i++){
            SentenceEndWord *w=phase?&after[i]:&before[i];
            if(fprintf(file,"%u %u %u %u %u %u %u %u\n",w->kind,w->skip,w->pron_pointer,w->state,w->level,w->boundary,w->boundary_locked,w->state_locked)<0)failed=1;
        }
        if(ferror(file))failed=1;
        if(fclose(file)!=0)failed=1;
    }
    if(failed)InterlockedIncrement(&sentence_end_failed);else InterlockedIncrement(&sentence_end_saved);
    ReleaseSRWLockExclusive(&sentence_end_lock);InterlockedDecrement(&sentence_end_active);return status;
}
static int install_sentence_end_trace(void)
{
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;
    unsigned char *entry=(unsigned char *)module+0xdd7b0;const unsigned char expected[15]={0x48,0x89,0x5c,0x24,0x18,0x55,0x56,0x57,0x48,0x8b,0xec,0x48,0x83,0xec,0x50};
    if(memcmp(entry,expected,15))return 0;
    unsigned char *tr=VirtualAlloc(NULL,29,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!tr)return 0;
    memcpy(tr,entry,15);tr[15]=0xff;tr[16]=0x25;memset(tr+17,0,4);uintptr_t back=(uintptr_t)entry+15;memcpy(tr+21,&back,8);original_sentence_end=(SentenceEndFn)tr;
    unsigned char patch[15]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_sentence_end;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;patch[12]=patch[13]=patch[14]=0x90;DWORD old;
    if(!VirtualProtect(entry,15,PAGE_EXECUTE_READWRITE,&old))return 0;
    memcpy(entry,patch,15);VirtualProtect(entry,15,old,&old);FlushInstructionCache(GetCurrentProcess(),entry,15);return 1;
}
