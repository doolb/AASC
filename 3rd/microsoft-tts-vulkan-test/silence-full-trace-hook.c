/* 同次隔离参考：将原最终词链与时长事件按对象身份转换成有界索引。 */
typedef int (__cdecl *SilenceFullFn)(void *,void *,void *);
static SilenceFullFn original_silence_full;
typedef struct {void *pointer;int id,owner;unsigned kind,state,level,duration,linked,skip,pron_pointer,language,marker,explicit_value,flag,attribute,parent,pron_nonempty,special,boundary,boundary_locked,strength;wchar_t text[513];} SilenceFullWord;
static SilenceFullWord silence_full_before[1024];static unsigned silence_full_before_count;
static LONG silence_full_number;static int silence_full_enabled,silence_full_bad;
static struct {unsigned is_null,count,scale,override_value,values[64];} silence_full_config;
static int collect_silence_full(uintptr_t base,void *utterance,SilenceFullWord *words,unsigned *count,int after)
{
    typedef void *(__cdecl *CastFn)(void *,int,void *,void *,int);
    void *derived=((CastFn)(base+0x2db02e))(utterance,0,(void *)(base+0x570d80),(void *)(base+0x570c88),0);
    void *list=derived?((void *(__cdecl *)(void *))(base+0x97064))(derived):NULL;if(!list)return 0;
    uintptr_t *node=*(uintptr_t **)list;*count=0;
    while(node){
        if(*count>=1024 || !node[2])return 0;
        char *word=(char *)node[2];SilenceFullWord *out=&words[*count];memset(out,0,sizeof(*out));out->pointer=word;out->id=after?-1:(int)*count;out->owner=-1;
        if(after)for(unsigned i=0;i<silence_full_before_count;i++)if(silence_full_before[i].pointer==word)out->id=(int)i;
        out->kind=*(unsigned *)(word+0xb8);out->state=*(unsigned *)(word+0x328);out->level=*(unsigned *)(word+0x334);
        out->duration=*(unsigned *)(word+0x2e8);out->marker=*(unsigned *)(word+0x300);out->linked=*(void **)(word+0x3b8)!=NULL;
        uintptr_t *v=*(uintptr_t **)word;out->skip=((int (__cdecl *)(void *))v[0x300/8])(word)!=0;
        const wchar_t *pron=((const wchar_t *(__cdecl *)(void *))v[0xf0/8])(word);out->pron_pointer=pron!=NULL;
        out->language=((unsigned (__cdecl *)(void *))v[0x38/8])(word)&0xffffu;
        out->boundary=*(unsigned *)(word+0x31c);out->boundary_locked=*(unsigned *)(word+0x320);out->strength=*(unsigned *)(word+0x324);out->explicit_value=*(unsigned *)(word+0x2ec);out->flag=*(unsigned *)(word+0x3c0);
        out->attribute=((void *(__cdecl *)(void *))v[0x120/8])(word)!=NULL;
        void *parent=*(void **)(word+0x268);out->parent=parent?(word==*(void **)((char *)parent+8)?1:2):0;
        out->pron_nonempty=pron&&*pron?1:0;out->special=((int (__cdecl *)(void *))v[0x308/8])(word)!=0;
        const wchar_t *text=*(const wchar_t **)(word+0xd0);if(!text)return 0;unsigned length=0;
        while(length<513 && text[length]){if(length<512)out->text[length]=text[length];length++;}
        if(!length || length>512)return 0;
        out->text[length]=0;(*count)++;node=(uintptr_t *)node[0];
    }
    /* 仅访问阶段后仍存在的原词，避免读取已被原阶段移除的对象。 */
    if(after)for(unsigned i=0;i<*count;i++)if(words[i].id>=0){
        void *marker=*(void **)((char *)words[i].pointer+0x3b8);if(!marker)continue;
        for(unsigned j=0;j<*count;j++)if(words[j].pointer==marker){
            if(words[j].owner!=-1)return 0;
            words[j].owner=words[i].id;
        }
    }
    return *count>0;
}
static void begin_silence_full_action(void *config)
{
    if(!silence_full_enabled)return;
    memset(&silence_full_config,0,sizeof(silence_full_config));silence_full_config.is_null=config==NULL;
    if(config){
        char *c=config;size_t count=*(size_t *)(c+0x10);unsigned *values=*(unsigned **)(c+8);
        if(count>64 || (count&&!values)){silence_full_bad=1;return;}
        silence_full_config.count=(unsigned)count;silence_full_config.scale=*(unsigned *)(c+0x30);silence_full_config.override_value=*(unsigned *)(c+0x28);
        for(unsigned i=0;i<count;i++)silence_full_config.values[i]=values[i];
    }
}
static void record_silence_full_action(LONG number,SilenceActionEvent *events,unsigned count)
{
    if(!silence_full_enabled)return;
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!size || size>=sizeof(directory)){silence_full_bad=1;return;}
    snprintf(filename,sizeof(filename),"%s\\silence-full-map-%ld.txt",directory,(long)number);FILE *file=fopen(filename,"wb");if(!file){silence_full_bad=1;return;}
    if(fprintf(file,"final=%ld count=%u\n",(long)silence_full_number,count)<0)silence_full_bad=1;
    if(fprintf(file,"config %u %u %u %u",silence_full_config.is_null,silence_full_config.count,silence_full_config.scale,silence_full_config.override_value)<0)silence_full_bad=1;
    for(unsigned i=0;i<silence_full_config.count;i++)if(fprintf(file," %u",silence_full_config.values[i])<0)silence_full_bad=1;
    if(fprintf(file,"\n")<0)silence_full_bad=1;
    for(unsigned i=0;i<count;i++){
        int id=-1;for(unsigned j=0;j<silence_full_before_count;j++)if(events[i].word==silence_full_before[j].pointer)id=(int)j;
        if(fprintf(file,"%d\n",id)<0)silence_full_bad=1;
    }
    if(ferror(file))silence_full_bad=1;
    if(fclose(file)!=0)silence_full_bad=1;
}
#ifdef AASC_PUNCTUATION_SILENCE
static int associate_punct_silence(LONG number,void *utterance,SilenceFullWord *words,unsigned count);
#endif
static int __cdecl trace_silence_full(void *self,void *utterance,void *state)
{
    InterlockedIncrement(&silence_full_active);AcquireSRWLockExclusive(&silence_full_lock);
    silence_full_number=InterlockedIncrement(&silence_full_calls);silence_full_bad=0;silence_full_enabled=0;
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");uintptr_t base=(uintptr_t)module;
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!module || !utterance || !size || size>=sizeof(directory))silence_full_bad=1;
    if(!silence_full_bad && !collect_silence_full(base,utterance,silence_full_before,&silence_full_before_count,0))silence_full_bad=1;
#ifdef AASC_PUNCTUATION_SILENCE
    if(!silence_full_bad && !associate_punct_silence(silence_full_number,utterance,silence_full_before,silence_full_before_count))silence_full_bad=1;
#endif
    LONG first=InterlockedCompareExchange(&silence_action_calls,0,0)+1;silence_full_enabled=!silence_full_bad;
    int status=original_silence_full(self,utterance,state);silence_full_enabled=0;
    LONG last=InterlockedCompareExchange(&silence_action_calls,0,0);SilenceFullWord *after=NULL;unsigned after_count=0;
    if(!silence_full_bad){after=calloc(1024,sizeof(*after));if(!after || !collect_silence_full(base,utterance,after,&after_count,1))silence_full_bad=1;}
    FILE *file=NULL;if(!silence_full_bad){snprintf(filename,sizeof(filename),"%s\\silence-full-%ld.txt",directory,(long)silence_full_number);file=fopen(filename,"wb");if(!file)silence_full_bad=1;}
    if(file){
        if(fprintf(file,"status=%d before=%u after=%u first=%ld last=%ld\n",status,silence_full_before_count,after_count,(long)first,(long)last)<0)silence_full_bad=1;
        for(int phase=0;phase<2 && !silence_full_bad;phase++){
            SilenceFullWord *items=phase?after:silence_full_before;unsigned count=phase?after_count:silence_full_before_count;
            for(unsigned i=0;i<count;i++){
                SilenceFullWord *w=&items[i];if(fprintf(file,"%d %d %u %u %u %u %u %u %u %u %u ",w->id,w->owner,w->kind,w->state,w->level,w->duration,w->linked,w->skip,w->pron_pointer,w->language,w->marker)<0)silence_full_bad=1;
                if(!phase && fprintf(file,"%u %u %u %u %u %u %u %u %u ",w->explicit_value,w->flag,w->attribute,w->parent,w->pron_nonempty,w->special,w->boundary,w->boundary_locked,w->strength)<0)silence_full_bad=1;
                for(unsigned k=0;w->text[k];k++)if(fprintf(file,"%04x",(unsigned)w->text[k])<0)silence_full_bad=1;
                if(fprintf(file,"\n")<0)silence_full_bad=1;
            }
        }
        if(ferror(file))silence_full_bad=1;
        if(fclose(file)!=0)silence_full_bad=1;
    }
    free(after);if(silence_full_bad)InterlockedIncrement(&silence_full_failed);else InterlockedIncrement(&silence_full_saved);
    ReleaseSRWLockExclusive(&silence_full_lock);InterlockedDecrement(&silence_full_active);return status;
}
static int install_silence_full_trace(void)
{
    if(!install_silence_action_trace())return 0;
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;
    unsigned char *entry=(unsigned char *)module+0x1e08a0;const unsigned char expected[12]={0x48,0x89,0x5c,0x24,0x20,0x55,0x56,0x57,0x41,0x54,0x41,0x55};
    if(memcmp(entry,expected,12))return 0;
    unsigned char *tr=VirtualAlloc(NULL,26,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!tr)return 0;
    memcpy(tr,entry,12);tr[12]=0xff;tr[13]=0x25;memset(tr+14,0,4);uintptr_t back=(uintptr_t)entry+12;memcpy(tr+18,&back,8);original_silence_full=(SilenceFullFn)tr;
    unsigned char patch[12]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_silence_full;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;DWORD old;
    if(!VirtualProtect(entry,12,PAGE_EXECUTE_READWRITE,&old))return 0;
    memcpy(entry,patch,12);VirtualProtect(entry,12,old,&old);FlushInstructionCache(GetCurrentProcess(),entry,12);return 1;
}
