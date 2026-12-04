/* 隔离参考：记录韵律处理入口的线性词文本。 */
typedef int (__cdecl *PostProsodyFn)(void *,void *);
static PostProsodyFn original_post_prosody;
static int __cdecl trace_post_prosody(void *tagger,void *utterance)
{
    InterlockedIncrement(&post_prosody_active);AcquireSRWLockExclusive(&post_prosody_lock);
    LONG number=InterlockedIncrement(&post_prosody_calls);int failed=!utterance;
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!module || !size || size>=sizeof(directory))failed=1;
    typedef void *(__cdecl *CastFn)(void *,int,void *,void *,int);
    typedef void *(__cdecl *ListFn)(void *);
    uintptr_t base=(uintptr_t)module;void *derived=NULL,*list=NULL;
    if(!failed){
        derived=((CastFn)(base+0x2db02e))(utterance,0,(void *)(base+0x570d80),(void *)(base+0x570c88),0);
        if(derived)list=((ListFn)(base+0x97064))(derived);
        if(!list)failed=1;
    }
    uintptr_t *node=list ? *(uintptr_t **)list : NULL;void *words[1024];unsigned count=0;
    while(!failed && node){
        if(count>=1024 || !node[2]){failed=1;break;}
        words[count++]=(void *)node[2];node=(uintptr_t *)node[0];
    }
    if(!count)failed=1;
    FILE *file=NULL;
    if(!failed){snprintf(filename,sizeof(filename),"%s\\post-prosody-%ld.txt",directory,(long)number);file=fopen(filename,"wb");if(!file)failed=1;}
    if(file){
        if(fprintf(file,"count=%u\n",count)<0)failed=1;
        for(unsigned index=0;index<count && !failed;index++){
            unsigned char *word=words[index];const wchar_t *text=*(const wchar_t **)(word+0xd0);size_t length=0;
            if(text)while(length<513 && text[length])length++;
            if(!text || !length || length>512){failed=1;break;}
            if(fprintf(file,"kind=%u text=",*(unsigned *)(word+0xb8))<0)failed=1;
            for(size_t at=0;at<length;at++)if(fprintf(file,"%04x",(unsigned)text[at])<0)failed=1;
            if(fprintf(file,"\n")<0)failed=1;
        }
        if(ferror(file))failed=1;
        if(fclose(file)!=0)failed=1;
    }
    if(failed)InterlockedIncrement(&post_prosody_failed);else InterlockedIncrement(&post_prosody_saved);
    ReleaseSRWLockExclusive(&post_prosody_lock);
    int status=original_post_prosody(tagger,utterance);InterlockedDecrement(&post_prosody_active);return status;
}
static int install_post_prosody_trace(void)
{
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;
    unsigned char *entry=(unsigned char *)module+0x110ce0;
    const unsigned char expected[12]={0x48,0x89,0x5c,0x24,0x18,0x55,0x56,0x57,0x41,0x54,0x41,0x55};
    if(memcmp(entry,expected,sizeof(expected)))return 0;
    unsigned char *trampoline=VirtualAlloc(NULL,26,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!trampoline)return 0;
    memcpy(trampoline,entry,12);trampoline[12]=0xff;trampoline[13]=0x25;memset(trampoline+14,0,4);
    uintptr_t back=(uintptr_t)entry+12;memcpy(trampoline+18,&back,8);original_post_prosody=(PostProsodyFn)trampoline;
    unsigned char patch[12]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_post_prosody;
    memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;DWORD previous;
    if(!VirtualProtect(entry,sizeof(patch),PAGE_EXECUTE_READWRITE,&previous))return 0;
    memcpy(entry,patch,sizeof(patch));VirtualProtect(entry,sizeof(patch),previous,&previous);
    FlushInstructionCache(GetCurrentProcess(),entry,sizeof(patch));return 1;
}
