/* 隔离原函数：人工链表与读取器不修改真实词对象。 */
typedef void *(__cdecl *PreviousWordFn)(void *);
static PreviousWordFn original_previous_word;
static volatile LONG previous_word_started;
static const wchar_t *__cdecl previous_probe_text(void *word) { return *(const wchar_t **)((char *)word+0xd0); }
static void run_previous_word_probe(void)
{
    InterlockedIncrement(&previous_word_calls);int failed=0;
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!size || size>=sizeof(directory))failed=1;
    FILE *file=NULL;
    if(!failed){snprintf(filename,sizeof(filename),"%s\\previous-word-reference.txt",directory);file=fopen(filename,"wb");if(!file)failed=1;}
    if(!failed){
        const unsigned kinds[]={0,1,3,4,5,0xffffffffu};const wchar_t *texts[]={NULL,L"",L"x"};
        void *vtable[0xf8/sizeof(void *)]={0};vtable[0xf0/sizeof(void *)]=(void *)previous_probe_text;
        union { uintptr_t align; unsigned char bytes[0xe0]; } words[4];uintptr_t nodes[4][3];
        memset(words,0,sizeof(words));memset(nodes,0,sizeof(nodes));
        for(unsigned n=0;n<4;n++){char *word=(char *)words[n].bytes;*(void ***)word=vtable;*(void **)(word+0x28)=nodes;*(void **)(word+0x30)=nodes[n];nodes[n][1]=n?(uintptr_t)nodes[n-1]:0;nodes[n][2]=(uintptr_t)word;}
        for(unsigned index=0;index<5832&&!failed;index++){
            unsigned value=index;
            for(unsigned n=0;n<3;n++){unsigned kind=kinds[value%6];value/=6;const wchar_t *text=texts[value%3];value/=3;*(unsigned *)(words[n].bytes+0xb8)=kind;*(const wchar_t **)(words[n].bytes+0xd0)=text;}
            void *result=original_previous_word(words[3].bytes);int found=-1;
            for(int n=0;n<3;n++)if(result==words[n].bytes)found=n;
            if(result && found<0)failed=1;
            if(fprintf(file,"%u %d\n",index,found)<0)failed=1;
        }
    }
    if(file){if(ferror(file))failed=1;if(fclose(file)!=0)failed=1;}
    if(failed)InterlockedIncrement(&previous_word_failed);else InterlockedIncrement(&previous_word_saved);
}
static void *__cdecl trace_previous_word(void *word)
{
    InterlockedIncrement(&previous_word_active);AcquireSRWLockExclusive(&previous_word_lock);
    if(word && InterlockedCompareExchange(&previous_word_started,1,0)==0)run_previous_word_probe();
    ReleaseSRWLockExclusive(&previous_word_lock);
    void *result=original_previous_word(word);InterlockedDecrement(&previous_word_active);return result;
}
static int install_previous_word_probe(void)
{
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;
    unsigned char *entry=(unsigned char *)module+0xdc8dc;
    const unsigned char expected[12]={0x40,0x53,0x48,0x83,0xec,0x20,0x33,0xdb,0x48,0x39,0x59,0x28};
    if(memcmp(entry,expected,sizeof(expected)))return 0;
    unsigned char *trampoline=VirtualAlloc(NULL,26,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!trampoline)return 0;
    memcpy(trampoline,entry,12);trampoline[12]=0xff;trampoline[13]=0x25;memset(trampoline+14,0,4);
    uintptr_t back=(uintptr_t)entry+12;memcpy(trampoline+18,&back,8);original_previous_word=(PreviousWordFn)trampoline;
    unsigned char patch[12]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_previous_word;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;DWORD old;
    if(!VirtualProtect(entry,sizeof(patch),PAGE_EXECUTE_READWRITE,&old))return 0;
    memcpy(entry,patch,sizeof(patch));VirtualProtect(entry,sizeof(patch),old,&old);FlushInstructionCache(GetCurrentProcess(),entry,sizeof(patch));return 1;
}
