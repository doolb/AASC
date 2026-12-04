/* 隔离参考：读取原范围构造输入、符号表及输出索引。 */
typedef int (__cdecl *QuoteRangesTraceFn)(void *,void *);
static QuoteRangesTraceFn original_quote_ranges_trace;
typedef struct {void *pointer;unsigned kind;wchar_t text[513];} QuoteRangesTraceWord;
typedef struct {unsigned left,right,flag;} QuoteRangesTracePattern;
typedef struct {unsigned start,end;} QuoteRangesTraceGroup;
#ifdef AASC_INITIAL_QUOTE
static int associate_initial_quote(LONG number,QuoteRangesTraceWord *words,unsigned count);
#endif
#ifdef AASC_PUNCTUATION_SILENCE
static void record_quote_origin_snapshot(LONG number,QuoteRangesTraceWord *words,unsigned count);
#endif
static int __cdecl trace_quote_ranges_trace(void *self,void *utterance)
{
    InterlockedIncrement(&quote_ranges_trace_active);AcquireSRWLockExclusive(&quote_ranges_trace_lock);
    LONG number=InterlockedIncrement(&quote_ranges_trace_calls);int failed=!self||!utterance;
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");uintptr_t base=(uintptr_t)module;
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!module||!size||size>=sizeof(directory))failed=1;
    QuoteRangesTraceWord *words=NULL;QuoteRangesTracePattern patterns[128];QuoteRangesTraceGroup groups[1024];unsigned count=0,pattern_count=0,group_count=0,enabled=0;
    if(!failed){
        enabled=*(unsigned *)self;pattern_count=*(unsigned *)((char *)self+0x10);unsigned char *table=*(unsigned char **)((char *)self+8);
        if(!enabled||pattern_count>128||(pattern_count&&!table))failed=1;
        for(unsigned i=0;i<pattern_count&&!failed;i++){patterns[i].left=*(unsigned short *)(table+i*8);patterns[i].right=*(unsigned short *)(table+i*8+2);patterns[i].flag=*(unsigned *)(table+i*8+4);}
        words=calloc(1024,sizeof(*words));if(!words)failed=1;
        void *list=((void *(__cdecl *)(void *))(base+0x97064))(utterance);uintptr_t *node=list?*(uintptr_t **)list:NULL;if(!list)failed=1;
        while(node&&!failed){
            if(count>=1024||!node[2]){failed=1;break;}
            void *word=(void *)node[2];uintptr_t *v=*(uintptr_t **)word;QuoteRangesTraceWord *out=&words[count++];
            out->pointer=word;out->kind=((unsigned (__cdecl *)(void *))v[0x68/8])(word);const wchar_t *text=((const wchar_t *(__cdecl *)(void *))v[0x80/8])(word);
            unsigned length=0;if(text)while(length<513&&text[length]){if(length<512)out->text[length]=text[length];length++;}
            if(length>512){failed=1;break;}node=(uintptr_t *)node[0];
        }
    }
    int status=original_quote_ranges_trace(self,utterance);
    if(!failed){
        void *list=((void *(__cdecl *)(void *))(base+0x971e0))(utterance);uintptr_t *node=list?*(uintptr_t **)list:NULL;if(!list)failed=1;
        while(node&&!failed){
            if(group_count>=1024||!node[2]){failed=1;break;}uintptr_t *span=(uintptr_t *)node[2];int start=-1,end=-1;
            for(unsigned i=0;i<count;i++){if(words[i].pointer==(void *)span[0])start=(int)i;if(words[i].pointer==(void *)span[2])end=(int)i;}
            if(start<0||end<=start){failed=1;break;}groups[group_count++]=(QuoteRangesTraceGroup){(unsigned)start,(unsigned)end};node=(uintptr_t *)node[0];
        }
    }
    FILE *file=NULL;if(!failed){snprintf(filename,sizeof(filename),"%s\\quote-ranges-trace-%ld.txt",directory,(long)number);file=fopen(filename,"wb");if(!file)failed=1;}
    if(file){
        if(fprintf(file,"enabled=%u status=%d words=%u patterns=%u groups=%u\n",enabled,status,count,pattern_count,group_count)<0)failed=1;
        for(unsigned i=0;i<pattern_count;i++)if(fprintf(file,"%u %u %u\n",patterns[i].left,patterns[i].right,patterns[i].flag)<0)failed=1;
        for(unsigned i=0;i<count;i++){
            if(fprintf(file,"%u ",words[i].kind)<0)failed=1;
            if(!words[i].text[0]){if(fprintf(file,"-")<0)failed=1;}
            else for(unsigned k=0;words[i].text[k];k++)if(fprintf(file,"%04x",(unsigned)words[i].text[k])<0)failed=1;
            if(fprintf(file,"\n")<0)failed=1;
        }
        for(unsigned i=0;i<group_count;i++)if(fprintf(file,"%u %u\n",groups[i].start,groups[i].end)<0)failed=1;
        if(ferror(file))failed=1;
        if(fclose(file)!=0)failed=1;
    }
#ifdef AASC_PUNCTUATION_SILENCE
    if(!failed)record_quote_origin_snapshot(number,words,count);
#endif
#ifdef AASC_INITIAL_QUOTE
    if(!failed&&!associate_initial_quote(number,words,count))failed=1;
#endif
    free(words);if(failed)InterlockedIncrement(&quote_ranges_trace_failed);else InterlockedIncrement(&quote_ranges_trace_saved);
    ReleaseSRWLockExclusive(&quote_ranges_trace_lock);InterlockedDecrement(&quote_ranges_trace_active);return status;
}
static int install_quote_ranges_trace(void)
{
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;
    unsigned char *entry=(unsigned char *)module+0x160418;const unsigned char expected[15]={0x48,0x89,0x5c,0x24,0x08,0x48,0x89,0x74,0x24,0x18,0x48,0x89,0x7c,0x24,0x20};
    if(memcmp(entry,expected,15))return 0;
    unsigned char *tr=VirtualAlloc(NULL,29,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!tr)return 0;
    memcpy(tr,entry,15);tr[15]=0xff;tr[16]=0x25;memset(tr+17,0,4);uintptr_t back=(uintptr_t)entry+15;memcpy(tr+21,&back,8);original_quote_ranges_trace=(QuoteRangesTraceFn)tr;
    unsigned char patch[15]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_quote_ranges_trace;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;patch[12]=patch[13]=patch[14]=0x90;DWORD old;
    if(!VirtualProtect(entry,15,PAGE_EXECUTE_READWRITE,&old))return 0;
    memcpy(entry,patch,15);VirtualProtect(entry,15,old,&old);FlushInstructionCache(GetCurrentProcess(),entry,15);return 1;
}
