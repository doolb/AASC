/* 隔离参考：读取原DLL文本映射之前的XML文本，不修改真实输入。 */
typedef int (__cdecl *InputRawOuterFn)(void *,void *,int,void *);
typedef int (__cdecl *InputRawGetTextFn)(void *,const wchar_t **,size_t *);
static InputRawOuterFn original_input_raw_outer;
static int __cdecl trace_input_raw_outer(void *self,void *source,int mode,void *config)
{
    InterlockedIncrement(&input_raw_active);AcquireSRWLockExclusive(&input_raw_lock);
    LONG number=InterlockedIncrement(&input_raw_calls);int failed=!self || !source || mode!=0;
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!module || !size || size>=sizeof(directory))failed=1;
    void *processor=self?*(void **)((char *)self+0x220):NULL;
    void **source_vtable=source?*(void ***)source:NULL,**processor_vtable=processor?*(void ***)processor:NULL;
    uintptr_t base=(uintptr_t)module;
    if(!processor || !source_vtable || !processor_vtable || *(size_t *)((char *)processor+0xc0)!=0 ||
       (uintptr_t)source_vtable[0xf0/8]!=base+0xd74f0 || (uintptr_t)processor_vtable[3]!=base+0x1df470 ||
       (uintptr_t)processor_vtable[0xb8/8]!=base+0x1e1aa0)failed=1;
    const wchar_t *text=NULL;size_t length=0;
    if(!failed && (((InputRawGetTextFn)source_vtable[0xf0/8])(source,&text,&length)<0 || !text || !length || length>500))failed=1;
    FILE *file=NULL;
    if(!failed){snprintf(filename,sizeof(filename),"%s\\input-raw-%ld.txt",directory,(long)number);file=fopen(filename,"wb");if(!file)failed=1;}
    if(file){
        if(fprintf(file,"length=%zu text=",length)<0)failed=1;
        for(size_t at=0;at<length;at++){if(!text[at] || fprintf(file,"%04x",(unsigned)text[at])<0)failed=1;}
        if(fprintf(file,"\n")<0 || ferror(file))failed=1;
        if(fclose(file)!=0)failed=1;
    }
    if(failed)InterlockedIncrement(&input_raw_failed);else InterlockedIncrement(&input_raw_saved);
    ReleaseSRWLockExclusive(&input_raw_lock);
    int status=original_input_raw_outer(self,source,mode,config);InterlockedDecrement(&input_raw_active);return status;
}
static int install_input_raw_trace(void)
{
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;
    unsigned char *entry=(unsigned char *)module+0x15e180;
    const unsigned char expected[15]={0x48,0x89,0x5c,0x24,0x08,0x4c,0x89,0x4c,0x24,0x20,0x48,0x89,0x54,0x24,0x10};
    if(memcmp(entry,expected,sizeof(expected)))return 0;
    unsigned char *trampoline=VirtualAlloc(NULL,29,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!trampoline)return 0;
    memcpy(trampoline,entry,15);trampoline[15]=0xff;trampoline[16]=0x25;memset(trampoline+17,0,4);
    uintptr_t back=(uintptr_t)entry+15;memcpy(trampoline+21,&back,8);original_input_raw_outer=(InputRawOuterFn)trampoline;
    unsigned char patch[15]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_input_raw_outer;
    memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;patch[12]=patch[13]=patch[14]=0x90;DWORD previous;
    if(!VirtualProtect(entry,sizeof(patch),PAGE_EXECUTE_READWRITE,&previous))return 0;
    memcpy(entry,patch,sizeof(patch));VirtualProtect(entry,sizeof(patch),previous,&previous);
    FlushInstructionCache(GetCurrentProcess(),entry,sizeof(patch));return 1;
}
