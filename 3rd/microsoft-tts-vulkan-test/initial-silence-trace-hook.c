/* 只在隔离参考中追踪0fb704词链和受限配置，运行时不加载原DLL。 */
typedef int (__cdecl *InitialSilenceFn)(void *,void *,void *,void *,void *);
static InitialSilenceFn original_initial_silence;
#ifdef AASC_INITIAL_QUOTE
static void *initial_quote_pointers[1024];static unsigned initial_quote_count;
#endif
typedef struct {void *pointer;unsigned kind,skip,pron,language,special;wchar_t text[513];} InitialSilenceWord;
static int initial_silence_collect(void *list,InitialSilenceWord *words,unsigned *count){
    uintptr_t *node=list?*(uintptr_t **)list:NULL;*count=0;
    while(node){
        if(*count>=1024||!node[2])return 0;
        char *word=(char *)node[2];uintptr_t *v=*(uintptr_t **)word;InitialSilenceWord *out=&words[(*count)++];
        memset(out,0,sizeof(*out));out->pointer=word;out->kind=*(unsigned *)(word+0xb8);
        out->skip=((int (__cdecl *)(void *))v[0x300/8])(word)!=0;
        out->pron=((void *(__cdecl *)(void *))v[0xf0/8])(word)!=NULL;
        out->language=((unsigned (__cdecl *)(void *))v[0x38/8])(word)&0xffffu;out->special=*(unsigned *)(word+0x3c4);
        const wchar_t *text=((const wchar_t *(__cdecl *)(void *))v[0x80/8])(word);unsigned i=0;
        if(!text)return 0;
        while(i<513&&text[i]){if(i<512)out->text[i]=text[i];i++;}
        if(!i||i>512)return 0;
        node=(uintptr_t *)node[0];
    }
    return *count>0;
}
static int __cdecl trace_initial_silence(void *list,void *models,void *a,void *b,void *config){
    InterlockedIncrement(&initial_silence_active);AcquireSRWLockExclusive(&initial_silence_lock);
    LONG number=InterlockedIncrement(&initial_silence_calls);int failed=!list||!b||!config;unsigned before_count=0,after_count=0;
    InitialSilenceWord *before=calloc(1024,sizeof(*before)),*after=calloc(1024,sizeof(*after));if(!before||!after)failed=1;
    char dir[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",dir,sizeof(dir));if(!size||size>=sizeof(dir))failed=1;
    unsigned ready=list?*(unsigned *)((char *)list+0x6c):0,pending=list?*(unsigned *)((char *)list+0x68):0;
    size_t aux=b?*(size_t *)((char *)b+0x10):0,count=config?*(size_t *)((char *)config+0x10):0;
    unsigned *values=config?*(unsigned **)((char *)config+8):NULL,copy[64];
    unsigned mode=0,original7=count>7&&values?values[7]:0;
    unsigned original_start=config?*(unsigned *)((char *)config+0x2c):0,start=original_start;
    if(count>64||(count&&!values)||aux>1024)failed=1;
    if(!failed){if(count)memcpy(copy,values,count*sizeof(*copy));if(!initial_silence_collect(list,before,&before_count))failed=1;}
#ifdef AASC_INITIAL_PERTURB
    if(number==1){
        if(failed||count<8||!original7)failed=1;
#ifdef AASC_INITIAL_ZERO_START
        else if(!original_start)failed=1;
        else {mode=2;start=0;*(unsigned *)((char *)config+0x2c)=0;}
#else
        else {mode=1;values[7]=0;copy[7]=0;}
#endif
    }
#endif
    int status=original_initial_silence(list,models,a,b,config);
    if(mode==1)values[7]=original7;
    if(mode==2)*(unsigned *)((char *)config+0x2c)=original_start;
    if(!failed&&!initial_silence_collect(list,after,&after_count))failed=1;
#ifdef AASC_INITIAL_QUOTE
    if(!failed&&number==1){initial_quote_count=after_count;for(unsigned i=0;i<after_count;i++)initial_quote_pointers[i]=after[i].pointer;}
#endif
    FILE *f=NULL;if(!failed){snprintf(filename,sizeof(filename),"%s\\initial-silence-%ld.txt",dir,(long)number);f=fopen(filename,"wb");if(!f)failed=1;}
    if(f){
        if(fprintf(f,"status=%d mode=%u original7=%u original_start=%u aux=%zu ready=%u pending=%u configs=%zu start=%u before=%u after=%u\n",status,mode,original7,original_start,aux,ready,pending,count,start,before_count,after_count)<0)failed=1;
        if(fprintf(f,"config")<0)failed=1;
        for(unsigned i=0;i<count;i++)if(fprintf(f," %u",copy[i])<0)failed=1;
        if(fprintf(f,"\n")<0)failed=1;
        for(unsigned phase=0;phase<2;phase++){InitialSilenceWord *words=phase?after:before;unsigned n=phase?after_count:before_count;
            for(unsigned i=0;i<n;i++){int id=phase?-1:(int)i;if(phase)for(unsigned j=0;j<before_count;j++)if(words[i].pointer==before[j].pointer)id=(int)j;
                if(fprintf(f,"%d %u %u %u %u %u ",id,words[i].kind,words[i].skip,words[i].pron,words[i].language,words[i].special)<0)failed=1;
                for(unsigned j=0;words[i].text[j];j++)if(fprintf(f,"%04x",(unsigned)words[i].text[j])<0)failed=1;
                if(fprintf(f,"\n")<0)failed=1;
            }
        }
        if(ferror(f))failed=1;
        if(fclose(f))failed=1;
    }
    free(before);free(after);if(failed)InterlockedIncrement(&initial_silence_failed);else InterlockedIncrement(&initial_silence_saved);
    ReleaseSRWLockExclusive(&initial_silence_lock);InterlockedDecrement(&initial_silence_active);return status;
}
static int install_initial_silence_trace(void){
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;
    unsigned char *entry=(unsigned char *)module+0xfb704;const unsigned char expected[15]={0x48,0x89,0x5c,0x24,0x08,0x4c,0x89,0x44,0x24,0x18,0x48,0x89,0x54,0x24,0x10};if(memcmp(entry,expected,15))return 0;
    unsigned char *tr=VirtualAlloc(NULL,29,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!tr)return 0;
    memcpy(tr,entry,15);tr[15]=0xff;tr[16]=0x25;memset(tr+17,0,4);uintptr_t back=(uintptr_t)entry+15;memcpy(tr+21,&back,8);original_initial_silence=(InitialSilenceFn)tr;
    unsigned char patch[15]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_initial_silence;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;patch[12]=patch[13]=patch[14]=0x90;DWORD old;if(!VirtualProtect(entry,15,PAGE_EXECUTE_READWRITE,&old))return 0;
    memcpy(entry,patch,15);VirtualProtect(entry,15,old,&old);FlushInstructionCache(GetCurrentProcess(),entry,15);return 1;
}

#ifdef AASC_INITIAL_QUOTE
static int associate_initial_quote(LONG number,QuoteRangesTraceWord *words,unsigned count){
    if(number!=1||count!=initial_quote_count||!count)return 0;
    for(unsigned i=0;i<count;i++)if(words[i].pointer!=initial_quote_pointers[i])return 0;
    char dir[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",dir,sizeof(dir));
    if(!size||size>=sizeof(dir))return 0;
    snprintf(filename,sizeof(filename),"%s\\initial-quote-link.txt",dir);FILE *f=fopen(filename,"wb");if(!f)return 0;
    int failed=fprintf(f,"initial=1 quote=1 count=%u\n",count)<0;if(ferror(f))failed=1;if(fclose(f))failed=1;return !failed;
}
#endif
