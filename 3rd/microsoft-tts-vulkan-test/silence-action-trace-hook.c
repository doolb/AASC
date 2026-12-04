/* 原流阶段内仅观察时长函数及随后标记变化；不改写原词对象。 */
typedef int (__cdecl *SilenceActionStageFn)(void *,void *,void *,void *,void *);
typedef unsigned (__cdecl *SilenceActionDurationFn)(void *,void *);
static SilenceActionStageFn original_silence_action_stage;
static int silence_action_bad;
#ifdef AASC_SILENCE_ACTION_SPECIAL
typedef int (__cdecl *SpecialGetterFn)(void *);static SpecialGetterFn original_special_getter;
static void *special_target,*special_saved_owner;static unsigned special_saved_kind,special_fake_owner=1;
static int __cdecl trace_special_getter(void *word){
    int result=original_special_getter(word);uintptr_t caller=(uintptr_t)__builtin_return_address(0);
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    if(word==special_target && module && caller==(uintptr_t)module+0xfba76){
        if(!result)silence_action_bad=1;
        *(unsigned *)((char *)word+0xb8)=special_saved_kind;*(void **)((char *)word+0xc0)=special_saved_owner;special_target=NULL;
    }
    return result;
}
#endif
static SilenceActionDurationFn original_silence_action_duration;
typedef struct {
    void *word,*old_marker;unsigned explicit_value,level,flag,has_attribute,parent,config_null,count,scale,override_value;
    unsigned values[64],result,found,next_kind,next_pron,next_special,before_duration,after_present,after_same,after_duration;
} SilenceActionEvent;
#ifdef AASC_SILENCE_FULL
static void begin_silence_full_action(void *config);
static void record_silence_full_action(LONG number,SilenceActionEvent *events,unsigned count);
#endif
static SilenceActionEvent silence_action_events[1024];static unsigned silence_action_count;static int silence_action_capturing,silence_action_pending;
static void finish_silence_action_event(void)
{
    if(!silence_action_count || !silence_action_pending)return;
    silence_action_pending=0;
    SilenceActionEvent *e=&silence_action_events[silence_action_count-1];void *marker=*(void **)((char *)e->word+0x3b8);
    e->after_present=marker!=NULL;e->after_same=marker==e->old_marker;
    e->after_duration=marker?*(unsigned *)((char *)marker+0x2e8):0;
}
static unsigned __cdecl trace_silence_action_duration(void *word,void *config)
{
    uintptr_t caller=(uintptr_t)__builtin_return_address(0);HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    if(!silence_action_capturing || !module || caller!=(uintptr_t)module+0xfb9cb)return original_silence_action_duration(word,config);
    finish_silence_action_event();
    if(!word || silence_action_count>=1024){silence_action_bad=1;return original_silence_action_duration(word,config);}
    SilenceActionEvent *e=&silence_action_events[silence_action_count++];silence_action_pending=1;memset(e,0,sizeof(*e));e->word=word;char *w=word;uintptr_t *v=*(uintptr_t **)word;
    e->old_marker=*(void **)(w+0x3b8);e->before_duration=e->old_marker?*(unsigned *)((char *)e->old_marker+0x2e8):0;e->explicit_value=*(unsigned *)(w+0x2ec);e->level=*(unsigned *)(w+0x334);e->flag=*(unsigned *)(w+0x3c0);
    e->has_attribute=((void *(__cdecl *)(void *))v[0x120/8])(word)!=NULL;void *parent=*(void **)(w+0x268);
    e->parent=parent?(word==*(void **)((char *)parent+8)?1:2):0;e->config_null=config==NULL;
    if(config){char *c=config;size_t count=*(size_t *)(c+0x10);unsigned *values=*(unsigned **)(c+8);if(count>64 || (count&&!values))silence_action_bad=1;else {e->count=(unsigned)count;for(unsigned i=0;i<e->count;i++)e->values[i]=values[i];}
        e->scale=*(unsigned *)(c+0x30);e->override_value=*(unsigned *)(c+0x28);}
    uintptr_t *position=*(uintptr_t **)(w+0x30);
    uintptr_t *node=*(void **)(w+0x28)&&position?(uintptr_t *)position[0]:NULL;
    char *next_target=NULL;unsigned steps=0;
    while(node && steps++<1024){char *next=(char *)node[2];if(!next){silence_action_bad=1;break;}uintptr_t *nv=*(uintptr_t **)next;unsigned kind=*(unsigned *)(next+0xb8);
        const wchar_t *pron=(kind & 0xfffffffbu)==0?((const wchar_t *(__cdecl *)(void *))nv[0xf0/8])(next):NULL;unsigned has_pron=pron&&*pron?1:0;
        if((kind & 0xfffffffbu)!=0 || has_pron){next_target=next;e->found=1;e->next_kind=kind;e->next_pron=has_pron;e->next_special=((int (__cdecl *)(void *))nv[0x308/8])(next)!=0;break;}
        node=*(void **)(next+0x28)?(uintptr_t *)node[0]:NULL;
    }
    if(steps>1024)silence_action_bad=1;
    e->result=original_silence_action_duration(word,config);
#ifdef AASC_SILENCE_ACTION_SPECIAL
    /* 人工参考：仅在原判断的短暂窗口构造特殊后续节点。 */
    if(e->result && !e->old_marker && e->found && !e->next_special && next_target && !special_target){
        uintptr_t *nv=*(uintptr_t **)next_target;
        if(nv[0x308/8]!=(uintptr_t)module+0xf9260 || nv[0x300/8]!=(uintptr_t)module+0xf9250)silence_action_bad=1;
        else {
            special_target=next_target;special_saved_kind=*(unsigned *)(next_target+0xb8);special_saved_owner=*(void **)(next_target+0xc0);
            *(unsigned *)(next_target+0xb8)=3;*(void **)(next_target+0xc0)=&special_fake_owner;
            e->next_kind=3;e->next_pron=0;e->next_special=1;
        }
    }
#else
    (void)next_target;
#endif
    return e->result;
}
static int __cdecl trace_silence_action_stage(void *a,void *b,void *c,void *d,void *e)
{
    InterlockedIncrement(&silence_action_active);AcquireSRWLockExclusive(&silence_action_lock);
    LONG number=InterlockedIncrement(&silence_action_calls);silence_action_count=0;silence_action_bad=0;silence_action_pending=0;silence_action_capturing=1;
#ifdef AASC_SILENCE_FULL
    begin_silence_full_action(e);
#endif
    int status=original_silence_action_stage(a,b,c,d,e);
#ifdef AASC_SILENCE_ACTION_SPECIAL
    if(special_target){*(unsigned *)((char *)special_target+0xb8)=special_saved_kind;*(void **)((char *)special_target+0xc0)=special_saved_owner;special_target=NULL;silence_action_bad=1;}
#endif
#ifdef AASC_SILENCE_ACTION_REPEAT
    /* 隔离参考：在已有标记上再次执行原阶段，并恢复重新处理标志。 */
    finish_silence_action_event();
    if(status>=0 && a && silence_action_count){
        unsigned *dirty=(unsigned *)((char *)a+0x68);unsigned saved=*dirty;
        unsigned *markers[1024],old_values[1024],marker_count=0,steps=0;uintptr_t *node=*(uintptr_t **)a;
        while(node){
            char *word=(char *)node[2];if(!word || steps++>=1024){silence_action_bad=1;break;}
            void *marker=*(void **)(word+0x3b8);
            if(marker){
                unsigned *duration=(unsigned *)((char *)marker+0x2e8);
                for(unsigned i=0;i<marker_count;i++)if(markers[i]==duration)silence_action_bad=1;
                if(silence_action_bad)break;
                markers[marker_count]=duration;old_values[marker_count]=*duration;*duration^=1;marker_count++;
            }
            node=(uintptr_t *)node[0];
        }
        int repeated=0;
        if(!silence_action_bad){*dirty=1;repeated=original_silence_action_stage(a,b,c,d,e);}
        finish_silence_action_event();*dirty=saved;
        for(unsigned i=0;i<marker_count;i++)*markers[i]=old_values[i];
        if(repeated<0)silence_action_bad=1;
    }
    silence_action_capturing=0;
#else
    silence_action_capturing=0;finish_silence_action_event();
#endif
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    int failed=silence_action_bad || !size || size>=sizeof(directory);FILE *file=NULL;
    if(!failed){snprintf(filename,sizeof(filename),"%s\\silence-action-%ld.txt",directory,(long)number);file=fopen(filename,"wb");if(!file)failed=1;}
    if(file){
#if defined(AASC_SILENCE_ACTION_REPEAT)
        const char *mode="repeat";
#elif defined(AASC_SILENCE_ACTION_SPECIAL)
        const char *mode="special";
#else
        const char *mode="natural";
#endif
        if(fprintf(file,"mode=%s status=%d count=%u\n",mode,status,silence_action_count)<0)failed=1;
        for(unsigned i=0;i<silence_action_count&&!failed;i++){SilenceActionEvent *x=&silence_action_events[i];
            if(fprintf(file,"%u %u %u %u %u %u %u %u %u %u %u %u %u %u %u %u %u %u %u %u",i,x->explicit_value,x->level,x->flag,x->has_attribute,x->parent,x->config_null,x->count,x->scale,x->override_value,x->result,x->old_marker!=NULL,x->found,x->next_kind,x->next_pron,x->next_special,x->before_duration,x->after_present,x->after_same,x->after_duration)<0)failed=1;
            for(unsigned j=0;j<x->count;j++)if(fprintf(file," %u",x->values[j])<0)failed=1;
            if(fprintf(file,"\n")<0)failed=1;
        }
        if(ferror(file))failed=1;
        if(fclose(file)!=0)failed=1;
    }
#ifdef AASC_SILENCE_FULL
    record_silence_full_action(number,silence_action_events,silence_action_count);
#endif
    if(failed)InterlockedIncrement(&silence_action_failed);else InterlockedIncrement(&silence_action_saved);
    ReleaseSRWLockExclusive(&silence_action_lock);InterlockedDecrement(&silence_action_active);return status;
}
static int silence_action_patch(uintptr_t address,const unsigned char *expected,void *target,void **original)
{
    unsigned char *entry=(unsigned char *)address;if(memcmp(entry,expected,15))return 0;
    unsigned char *trampoline=VirtualAlloc(NULL,29,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!trampoline)return 0;
    memcpy(trampoline,entry,15);trampoline[15]=0xff;trampoline[16]=0x25;memset(trampoline+17,0,4);uintptr_t back=address+15;memcpy(trampoline+21,&back,8);*original=trampoline;
    unsigned char patch[15]={0x48,0xb8};uintptr_t dest=(uintptr_t)target;memcpy(patch+2,&dest,8);patch[10]=0xff;patch[11]=0xe0;patch[12]=patch[13]=patch[14]=0x90;DWORD old;
    if(!VirtualProtect(entry,15,PAGE_EXECUTE_READWRITE,&old))return 0;
    memcpy(entry,patch,15);VirtualProtect(entry,15,old,&old);FlushInstructionCache(GetCurrentProcess(),entry,15);return 1;
}
static int install_silence_action_trace(void)
{
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;uintptr_t base=(uintptr_t)module;
    const unsigned char duration[15]={0x48,0x89,0x5c,0x24,0x08,0x48,0x89,0x6c,0x24,0x10,0x48,0x89,0x74,0x24,0x18};
    const unsigned char stage[15]={0x48,0x89,0x5c,0x24,0x08,0x4c,0x89,0x44,0x24,0x18,0x48,0x89,0x54,0x24,0x10};
#ifdef AASC_SILENCE_ACTION_SPECIAL
    unsigned char *entry=(unsigned char *)(base+0xf9260);const unsigned char expected[12]={0x40,0x53,0x48,0x83,0xec,0x20,0x48,0x8b,0x01,0x48,0x8b,0xd9};
    if(memcmp(entry,expected,12))return 0;
    unsigned char *tr=VirtualAlloc(NULL,26,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!tr)return 0;
    memcpy(tr,entry,12);tr[12]=0xff;tr[13]=0x25;memset(tr+14,0,4);uintptr_t back=(uintptr_t)entry+12;memcpy(tr+18,&back,8);original_special_getter=(SpecialGetterFn)tr;
    unsigned char patch[12]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_special_getter;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;DWORD old;
    if(!VirtualProtect(entry,12,PAGE_EXECUTE_READWRITE,&old))return 0;
    memcpy(entry,patch,12);VirtualProtect(entry,12,old,&old);FlushInstructionCache(GetCurrentProcess(),entry,12);
#endif
    return silence_action_patch(base+0xfad1c,duration,(void *)trace_silence_action_duration,(void **)&original_silence_action_duration) &&
        silence_action_patch(base+0xfb704,stage,(void *)trace_silence_action_stage,(void **)&original_silence_action_stage);
}
