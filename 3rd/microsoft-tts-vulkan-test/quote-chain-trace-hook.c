/* 隔离参考：原范围阶段的词、音节数、范围索引及前后状态。 */
typedef int (__cdecl *QuoteChainFn)(void *,void *);
static QuoteChainFn original_quote_chain;
typedef struct {void *pointer;unsigned kind,pron,syllables,state,level,marker,state_locked;int guard_b;wchar_t *codes;} QuoteChainWord;
typedef struct {unsigned start,end;} QuoteChainGroup;
static int quote_chain_syllables(char *word,unsigned *count)
{
    char *current=*(char **)(word+0x18),*last=*(char **)(word+0x20),*stop=NULL;*count=0;
    if(last && *(void **)(last+0x20)){uintptr_t *node=*(uintptr_t **)(last+0x28),*next=node?(uintptr_t *)node[0]:NULL;if(next)stop=(char *)next[2];}
    while(current && current!=stop){
        if((*count)++>=4096)return 0;
        uintptr_t *node=*(void **)(current+0x20)?*(uintptr_t **)(current+0x28):NULL,*next=node?(uintptr_t *)node[0]:NULL;
        current=next?(char *)next[2]:NULL;
    }
    return 1;
}
static int collect_quote_chain(uintptr_t base,void *utterance,QuoteChainWord *words,unsigned *count,void **derived_out)
{
    typedef void *(__cdecl *CastFn)(void *,int,void *,void *,int);
    void *derived=((CastFn)(base+0x2db02e))(utterance,0,(void *)(base+0x570d80),(void *)(base+0x570c88),0);
    void *list=derived?((void *(__cdecl *)(void *))(base+0x97064))(derived):NULL;if(!list)return 0;*derived_out=derived;
    uintptr_t *node=*(uintptr_t **)list;*count=0;
    while(node){
        if(*count>=1024 || !node[2])return 0;
        char *word=(char *)node[2];uintptr_t *v=*(uintptr_t **)word;QuoteChainWord *out=&words[(*count)++];
        const wchar_t *pron=((const wchar_t *(__cdecl *)(void *))v[0xf0/8])(word);
        memset(out,0,sizeof(*out));
        if(pron){
            unsigned length=0;while(length<4097&&pron[length])length++;
            if(length>4096)return 0;
            out->codes=malloc((length+1)*sizeof(wchar_t));if(!out->codes)return 0;
            memcpy(out->codes,pron,(length+1)*sizeof(wchar_t));
        }
        out->pointer=word;out->kind=*(unsigned *)(word+0xb8);out->pron=pron&&*pron?1:0;
        out->state=*(unsigned *)(word+0x328);out->level=*(unsigned *)(word+0x334);out->marker=*(unsigned *)(word+0x300);
        out->state_locked=*(unsigned *)(word+0x330);out->guard_b=((int (__cdecl *)(void *))v[0x260/8])(word);
        if(!quote_chain_syllables(word,&out->syllables))return 0;
        node=(uintptr_t *)node[0];
    }
    return *count>0;
}
#ifdef AASC_PUNCTUATION_SILENCE
static int record_quote_punct_silence(LONG number,void *utterance,QuoteChainWord *words,unsigned count);
#endif
static int __cdecl trace_quote_chain(void *self,void *utterance)
{
    InterlockedIncrement(&quote_chain_active);AcquireSRWLockExclusive(&quote_chain_lock);
    LONG number=InterlockedIncrement(&quote_chain_calls);int failed=!self||!utterance,config=0,config_status=-1;
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");uintptr_t base=(uintptr_t)module;
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!module||!size||size>=sizeof(directory))failed=1;
    QuoteChainWord before[1024]={0},after[1024]={0};QuoteChainGroup groups[1024];unsigned before_count=0,after_count=0,group_count=0;void *derived=NULL,*after_derived=NULL;
    if(!failed){
        void *owner=*(void **)((char *)self+0x10),*setting=NULL;if(!owner)failed=1;else {uintptr_t *v=*(uintptr_t **)owner;setting=((void *(__cdecl *)(void *))v[0xd8/8])(owner);}
        if(!setting)failed=1;else {uintptr_t *v=*(uintptr_t **)setting;config_status=((int (__cdecl *)(void *,const wchar_t *,int *))v[0x10/8])(setting,(const wchar_t *)(base+0x3795c0),&config);if(config_status<0||config<0)failed=1;}
        if(!collect_quote_chain(base,utterance,before,&before_count,&derived))failed=1;
        void *list=derived?((void *(__cdecl *)(void *))(base+0x971e0))(derived):NULL;uintptr_t *node=list?*(uintptr_t **)list:NULL;
        if(!list)failed=1;
        while(node&&!failed){
            if(group_count>=1024||!node[2]){failed=1;break;}
            uintptr_t *group=(uintptr_t *)node[2];int start=-1,end=-1;
            for(unsigned i=0;i<before_count;i++){if(before[i].pointer==(void *)group[0])start=(int)i;if(before[i].pointer==(void *)group[2])end=(int)i;}
            if(start<0||end<=start){failed=1;break;}
            groups[group_count++]=(QuoteChainGroup){(unsigned)start,(unsigned)end};node=(uintptr_t *)node[0];
        }
    }
    int status=original_quote_chain(self,utterance);
    if(!failed && !collect_quote_chain(base,utterance,after,&after_count,&after_derived))failed=1;
    if(!failed && (before_count!=after_count||derived!=after_derived))failed=1;
    for(unsigned i=0;i<before_count&&!failed;i++)if(before[i].pointer!=after[i].pointer)failed=1;
#ifdef AASC_PUNCTUATION_SILENCE
    if(!failed && !record_quote_punct_silence(number,utterance,after,after_count))failed=1;
#endif
    FILE *file=NULL;if(!failed){snprintf(filename,sizeof(filename),"%s\\quote-chain-%ld.txt",directory,(long)number);file=fopen(filename,"wb");if(!file)failed=1;}
    if(file){
        if(fprintf(file,"config=%d status=%d count=%u groups=%u\n",config,status,before_count,group_count)<0)failed=1;
        for(int phase=0;phase<2&&!failed;phase++)for(unsigned i=0;i<before_count;i++){
            QuoteChainWord *w=phase?&after[i]:&before[i];
            if(fprintf(file,"%u %u %u %u %u %u %u %d ",w->kind,w->pron,w->syllables,w->state,w->level,w->marker,w->state_locked,w->guard_b)<0)failed=1;
            if(!w->codes || !*w->codes){if(fprintf(file,"-")<0)failed=1;}
            else for(unsigned k=0;w->codes[k];k++)if(fprintf(file,"%04x",(unsigned)w->codes[k])<0)failed=1;
            if(fprintf(file,"\n")<0)failed=1;
        }
        for(unsigned i=0;i<group_count;i++)if(fprintf(file,"%u %u\n",groups[i].start,groups[i].end)<0)failed=1;
        if(ferror(file))failed=1;
        if(fclose(file)!=0)failed=1;
    }
    for(unsigned i=0;i<before_count;i++)free(before[i].codes);
    for(unsigned i=0;i<after_count;i++)free(after[i].codes);
    if(failed)InterlockedIncrement(&quote_chain_failed);else InterlockedIncrement(&quote_chain_saved);
    ReleaseSRWLockExclusive(&quote_chain_lock);InterlockedDecrement(&quote_chain_active);return status;
}
static int install_quote_chain_trace(void)
{
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;
    unsigned char *entry=(unsigned char *)module+0xdd92c;const unsigned char expected[12]={0x48,0x89,0x5c,0x24,0x18,0x55,0x56,0x57,0x41,0x54,0x41,0x55};
    if(memcmp(entry,expected,12))return 0;
    unsigned char *tr=VirtualAlloc(NULL,26,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!tr)return 0;
    memcpy(tr,entry,12);tr[12]=0xff;tr[13]=0x25;memset(tr+14,0,4);uintptr_t back=(uintptr_t)entry+12;memcpy(tr+18,&back,8);original_quote_chain=(QuoteChainFn)tr;
    unsigned char patch[12]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_quote_chain;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;DWORD old;
    if(!VirtualProtect(entry,12,PAGE_EXECUTE_READWRITE,&old))return 0;
    memcpy(entry,patch,12);VirtualProtect(entry,12,old,&old);FlushInstructionCache(GetCurrentProcess(),entry,12);return 1;
}
