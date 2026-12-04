/* 隔离参考：在不修改真实句子的情况下调用原前置处理函数。 */
typedef int (__cdecl *InputPrepareOuterFn)(void *,void *,int,void *);
typedef int (__cdecl *InputPrepareMapFn)(void *,wchar_t *,unsigned);
typedef int (__cdecl *InputPrepareSpaceFn)(void *,wchar_t *);
static InputPrepareOuterFn original_input_prepare_outer;
static volatile LONG input_prepare_started;
static int decode_input_prepare(char *hex,wchar_t *out,size_t *length)
{
    size_t n=strlen(hex);if(!n || n%4 || n>2004)return 0;
    for(size_t i=0;i<n/4;i++){
        unsigned code=0;
        for(size_t j=0;j<4;j++){
            char value=hex[i*4+j];if(!((value>='0' && value<='9')||(value>='a' && value<='f')))return 0;
            code=code*16+(unsigned)(value<='9'?value-'0':value-'a'+10);
        }
        if(!code)return 0;
        out[i]=(wchar_t)code;
    }
    *length=n/4;out[*length]=0;return 1;
}
static void run_input_prepare_probe(void *self)
{
    InterlockedIncrement(&input_prepare_calls);int failed=0;
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    char directory[2048],input[2200],binary[2200],output[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    void *processor=self?*(void **)((char *)self+0x220):NULL;
    if(!module || !size || size>=sizeof(directory) || !processor || *(size_t *)((char *)processor+0xc0)!=0)failed=1;
    uintptr_t base=(uintptr_t)module;void **vtable=processor?*(void ***)processor:NULL;
    if(!failed && ((uintptr_t)vtable[3]!=base+0x1df470 || (uintptr_t)vtable[0xb8/8]!=base+0x1e1aa0))failed=1;
    InputPrepareMapFn map=(InputPrepareMapFn)(base+0x1df470);InputPrepareSpaceFn spaces=(InputPrepareSpaceFn)(base+0x1e1aa0);
    FILE *in=NULL,*data=NULL,*out=NULL;
    if(!failed){
        snprintf(input,sizeof(input),"%s\\input-prepare-input.txt",directory);snprintf(binary,sizeof(binary),"%s\\input-prepare-map.bin",directory);
        snprintf(output,sizeof(output),"%s\\input-prepare-reference.txt",directory);
        in=fopen(input,"rb");data=fopen(binary,"wb");out=fopen(output,"wb");if(!in || !data || !out)failed=1;
    }
    if(!failed){
        unsigned count=65535;if(fwrite(&count,4,1,data)!=1)failed=1;
        for(unsigned code=1;code<=65535 && !failed;code++){
            wchar_t single[2]={(wchar_t)code,0},context[4]={0x4e00,(wchar_t)code,0x4e01,0};
            int a=map(processor,single,1),b=spaces(processor,context);
            if(a!=0 || b!=1 || fwrite(&single[0],2,1,data)!=1 || fwrite(&context[1],2,1,data)!=1)failed=1;
        }
    }
    if(!failed){
        char line[4098];unsigned row=0;
        while(!failed && fgets(line,sizeof(line),in)){
            size_t n=strcspn(line,"\r\n");if(line[n]!='\n'){failed=1;break;}line[n]=0;
            wchar_t text[502];size_t length=0;if(!decode_input_prepare(line,text,&length)){failed=1;break;}
            int a=map(processor,text,(unsigned)length),b=spaces(processor,text);
            if(a!=0 || fprintf(out,"case=%u status=%d text=",row++,b)<0){failed=1;break;}
            for(size_t at=0;at<length;at++)if(fprintf(out,"%04x",(unsigned)text[at])<0)failed=1;
            if(fprintf(out,"\n")<0 || ferror(out))failed=1;
        }
        if(row==0)failed=1;
    }
    if(in){if(ferror(in))failed=1;if(fclose(in)!=0)failed=1;}
    if(data){if(ferror(data))failed=1;if(fclose(data)!=0)failed=1;}
    if(out){if(ferror(out))failed=1;if(fclose(out)!=0)failed=1;}
    if(failed)InterlockedIncrement(&input_prepare_failed);else InterlockedIncrement(&input_prepare_saved);
}
static int __cdecl trace_input_prepare_outer(void *self,void *source,int mode,void *config)
{
    InterlockedIncrement(&input_prepare_active);AcquireSRWLockExclusive(&input_prepare_lock);
    if(self && InterlockedCompareExchange(&input_prepare_started,1,0)==0)run_input_prepare_probe(self);
    ReleaseSRWLockExclusive(&input_prepare_lock);
    int status=original_input_prepare_outer(self,source,mode,config);InterlockedDecrement(&input_prepare_active);return status;
}
static int install_input_prepare_probe(void)
{
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;
    unsigned char *entry=(unsigned char *)module+0x15e180;
    const unsigned char expected[15]={0x48,0x89,0x5c,0x24,0x08,0x4c,0x89,0x4c,0x24,0x20,0x48,0x89,0x54,0x24,0x10};
    if(memcmp(entry,expected,sizeof(expected)))return 0;
    unsigned char *trampoline=VirtualAlloc(NULL,29,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!trampoline)return 0;
    memcpy(trampoline,entry,15);trampoline[15]=0xff;trampoline[16]=0x25;memset(trampoline+17,0,4);
    uintptr_t back=(uintptr_t)entry+15;memcpy(trampoline+21,&back,8);original_input_prepare_outer=(InputPrepareOuterFn)trampoline;
    unsigned char patch[15]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_input_prepare_outer;
    memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;patch[12]=patch[13]=patch[14]=0x90;DWORD previous;
    if(!VirtualProtect(entry,sizeof(patch),PAGE_EXECUTE_READWRITE,&previous))return 0;
    memcpy(entry,patch,sizeof(patch));VirtualProtect(entry,sizeof(patch),previous,&previous);
    FlushInstructionCache(GetCurrentProcess(),entry,sizeof(patch));return 1;
}
