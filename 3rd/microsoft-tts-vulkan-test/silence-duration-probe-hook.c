/* 隔离参考：暂存真实词对象字段，穷举人工停顿时长组合后恢复。 */
typedef unsigned (__cdecl *SilenceDurationFn)(void *,void *);
static SilenceDurationFn original_silence_duration;
static volatile LONG silence_duration_started;
static void run_silence_duration_probe(void *word)
{
    InterlockedIncrement(&silence_duration_calls);int failed=!word;
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!module || !size || size>=sizeof(directory))failed=1;
    uintptr_t base=(uintptr_t)module;void **vtable=word?*(void ***)word:NULL;
    if(!vtable || (uintptr_t)vtable[0x2d8/8]!=base+0xf91b0 || (uintptr_t)vtable[0x120/8]!=base+0xf8cb0)failed=1;
    FILE *file=NULL;
    if(!failed){snprintf(filename,sizeof(filename),"%s\\silence-duration-reference.txt",directory);file=fopen(filename,"wb");if(!file)failed=1;}
    if(!failed){
        char *w=word;unsigned old_explicit=*(unsigned *)(w+0x2ec),old_level=*(unsigned *)(w+0x334),old_flag=*(unsigned *)(w+0x3c0);
        void *old_attribute=*(void **)(w+0x248),*old_parent=*(void **)(w+0x268);
        const unsigned explicit_values[]={0,1,0xffffffffu},levels[]={0,1,2,4,5},counts[]={0,1,3,5};
        const unsigned flags[]={0,1,2},scales[]={0,50,100,150,0xffffffffu},overrides[]={0,23,0xffffffffu};
        unsigned durations[]={0,100,250,0x7fffffffu,0xffffffffu};wchar_t attribute[]={0x78,0};
        for(unsigned index=0;index<32400 && !failed;index++){
            unsigned value=index,explicit_value=explicit_values[value%3];value/=3;
            unsigned level=levels[value%5];value/=5;unsigned count=counts[value%4];value/=4;
            unsigned has_attribute=value%2;value/=2;unsigned parent_mode=value%3;value/=3;
            unsigned flag=flags[value%3];value/=3;unsigned scale=scales[value%5];value/=5;
            unsigned override=overrides[value%3];value/=3;unsigned config_null=value%2;
            uintptr_t parent[2]={0,parent_mode==1?(uintptr_t)word:(uintptr_t)1};unsigned char config[0x38]={0};
            *(unsigned *)(w+0x2ec)=explicit_value;*(unsigned *)(w+0x334)=level;*(unsigned *)(w+0x3c0)=flag;
            *(void **)(w+0x248)=has_attribute?attribute:NULL;*(void **)(w+0x268)=parent_mode?parent:NULL;
            *(unsigned **)(config+8)=durations;*(size_t *)(config+0x10)=count;
            *(unsigned *)(config+0x28)=override;*(unsigned *)(config+0x30)=scale;
            unsigned result=original_silence_duration(word,config_null?NULL:config);
            if(fprintf(file,"%u %u\n",index,result)<0)failed=1;
        }
        *(unsigned *)(w+0x2ec)=old_explicit;*(unsigned *)(w+0x334)=old_level;*(unsigned *)(w+0x3c0)=old_flag;
        *(void **)(w+0x248)=old_attribute;*(void **)(w+0x268)=old_parent;
    }
    if(file){if(ferror(file))failed=1;if(fclose(file)!=0)failed=1;}
    if(failed)InterlockedIncrement(&silence_duration_failed);else InterlockedIncrement(&silence_duration_saved);
}
static unsigned __cdecl trace_silence_duration(void *word,void *config)
{
    InterlockedIncrement(&silence_duration_active);AcquireSRWLockExclusive(&silence_duration_lock);
    if(word && InterlockedCompareExchange(&silence_duration_started,1,0)==0)run_silence_duration_probe(word);
    ReleaseSRWLockExclusive(&silence_duration_lock);
    unsigned result=original_silence_duration(word,config);InterlockedDecrement(&silence_duration_active);return result;
}
static int install_silence_duration_probe(void)
{
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;
    unsigned char *entry=(unsigned char *)module+0xfad1c;
    const unsigned char expected[15]={0x48,0x89,0x5c,0x24,0x08,0x48,0x89,0x6c,0x24,0x10,0x48,0x89,0x74,0x24,0x18};
    if(memcmp(entry,expected,sizeof(expected)))return 0;
    unsigned char *trampoline=VirtualAlloc(NULL,29,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!trampoline)return 0;
    memcpy(trampoline,entry,15);trampoline[15]=0xff;trampoline[16]=0x25;memset(trampoline+17,0,4);
    uintptr_t back=(uintptr_t)entry+15;memcpy(trampoline+21,&back,8);original_silence_duration=(SilenceDurationFn)trampoline;
    unsigned char patch[15]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_silence_duration;
    memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;patch[12]=patch[13]=patch[14]=0x90;DWORD previous;
    if(!VirtualProtect(entry,sizeof(patch),PAGE_EXECUTE_READWRITE,&previous))return 0;
    memcpy(entry,patch,sizeof(patch));VirtualProtect(entry,sizeof(patch),previous,&previous);
    FlushInstructionCache(GetCurrentProcess(),entry,sizeof(patch));return 1;
}
