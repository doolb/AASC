/* 仅在隔离Wine内调用原词文本变换；人工对象不访问合成链。 */
typedef int (__cdecl *QuoteRangesFn)(void *,void *);
static QuoteRangesFn original_quote_ranges;
static volatile LONG quote_ranges_started;
typedef struct {void **vtable;wchar_t text[32];} FakeTextWord;
static const wchar_t *__cdecl fake_text_get(FakeTextWord *word){return word->text[0]?word->text:NULL;}
static int __cdecl fake_text_set(FakeTextWord *word,const wchar_t *input){
    unsigned n=0;if(input)while(input[n]&&n<31){word->text[n]=input[n];n++;}
    word->text[n]=0;return input&&input[n]?-1:0;
}
static void run_word_text_probe(void){
    InterlockedIncrement(&quote_ranges_calls);int failed=0;
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!size||size>=sizeof(directory))failed=1;
    FILE *file=NULL;if(!failed){snprintf(filename,sizeof(filename),"%s\\word-text-probe.txt",directory);file=fopen(filename,"wb");if(!file)failed=1;}
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)failed=1;
    void *vtable[0x88/sizeof(void *)]={0};vtable[0x78/8]=(void *)fake_text_set;vtable[0x80/8]=(void *)fake_text_get;
    FakeTextWord word={0};word.vtable=vtable;typedef int (__cdecl *WordTransform)(void *,void *);
    WordTransform transform=(WordTransform)((char *)module+0x1e4e74);
    const unsigned marks[]={0x300,0x301,0x302,0x303,0x308,0x30a,0x327,0x304,0x315};
    for(unsigned index=0;index<65535+52*9&&!failed;index++){
        unsigned a,b=0;if(index<65535)a=index+1;else {unsigned n=index-65535;a=n/9<26?'A'+n/9:'a'+n/9-26;b=marks[n%9];}
        word.text[0]=(wchar_t)a;word.text[1]=(wchar_t)b;word.text[2]=0;
        int status=transform(NULL,&word);if(status<0){failed=1;break;}
        if(fprintf(file,"%u %d",index,status)<0)failed=1;
        for(unsigned i=0;i<31&&word.text[i];i++)if(fprintf(file," %04x",(unsigned)word.text[i])<0)failed=1;
        if(fprintf(file,"\n")<0)failed=1;
    }
    if(file){if(ferror(file))failed=1;if(fclose(file)!=0)failed=1;}
    if(failed)InterlockedIncrement(&quote_ranges_failed);else InterlockedIncrement(&quote_ranges_saved);
}
static int __cdecl trace_quote_ranges(void *self,void *utterance){
    InterlockedIncrement(&quote_ranges_active);AcquireSRWLockExclusive(&quote_ranges_lock);
    if(self&&utterance&&InterlockedCompareExchange(&quote_ranges_started,1,0)==0)run_word_text_probe();
    ReleaseSRWLockExclusive(&quote_ranges_lock);int result=original_quote_ranges(self,utterance);InterlockedDecrement(&quote_ranges_active);return result;
}
static int install_word_text_probe(void){
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;
    unsigned char *entry=(unsigned char *)module+0x160418;const unsigned char expected[15]={0x48,0x89,0x5c,0x24,0x08,0x48,0x89,0x74,0x24,0x18,0x48,0x89,0x7c,0x24,0x20};
    if(memcmp(entry,expected,15))return 0;
    unsigned char *tr=VirtualAlloc(NULL,29,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!tr)return 0;
    memcpy(tr,entry,15);tr[15]=0xff;tr[16]=0x25;memset(tr+17,0,4);uintptr_t back=(uintptr_t)entry+15;memcpy(tr+21,&back,8);original_quote_ranges=(QuoteRangesFn)tr;
    unsigned char patch[15]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_quote_ranges;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;patch[12]=patch[13]=patch[14]=0x90;DWORD old;
    if(!VirtualProtect(entry,15,PAGE_EXECUTE_READWRITE,&old))return 0;
    memcpy(entry,patch,15);VirtualProtect(entry,15,old,&old);FlushInstructionCache(GetCurrentProcess(),entry,15);return 1;
}
