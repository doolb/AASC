/* 隔离参考：逐次记录原初始词列表，并向结束握手报告完整性。 */
typedef int (__cdecl *PostOriginFn)(void *,void *);
static PostOriginFn original_post_origin;
static int __cdecl trace_post_origin(void *self,void *list)
{
    InterlockedIncrement(&post_origin_active); AcquireSRWLockExclusive(&post_origin_lock);
    LONG number=InterlockedIncrement(&post_origin_calls); int failed=!self || !list;
    char directory[2048],filename[2200]; DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!size || size>=sizeof(directory))failed=1;
    const wchar_t *source=self ? *(const wchar_t **)((char *)self+0x40) : NULL;
    uintptr_t *items=list ? *(uintptr_t **)((char *)list+8) : NULL;
    size_t count=list ? *(size_t *)((char *)list+16) : 0,source_length=0;
    if(source)while(source_length<4097 && source[source_length])source_length++;
    if(!source || !source_length || source_length>4096 || !count || count>1024 || !items)failed=1;
    FILE *file=NULL;
    if(!failed){snprintf(filename,sizeof(filename),"%s\\post-origin-%ld.txt",directory,(long)number);file=fopen(filename,"wb");if(!file)failed=1;}
    if(file){
        if(fprintf(file,"source=")<0)failed=1;
        for(size_t at=0;at<source_length;at++)if(fprintf(file,"%04x",(unsigned)source[at])<0)failed=1;
        if(fprintf(file," count=%zu\n",count)<0)failed=1;
        for(size_t index=0;index<count && !failed;index++){
            const unsigned char *item=(const unsigned char *)items[index];if(!item){failed=1;break;}
            const wchar_t *text=*(const wchar_t **)(item+0x10),*category=*(const wchar_t **)(item+0x30);
            unsigned length=*(const unsigned *)(item+0x18),category_length=0;
            if(category)while(category_length<257 && category[category_length])category_length++;
            if(!text || !length || length>512 || category_length>256){failed=1;break;}
            if(fprintf(file,"type=%u text=",*(const unsigned *)(item+0x28))<0)failed=1;
            for(unsigned at=0;at<length;at++)if(fprintf(file,"%04x",(unsigned)text[at])<0)failed=1;
            if(fprintf(file," category=")<0)failed=1;
            for(unsigned at=0;at<category_length;at++)if(fprintf(file,"%04x",(unsigned)category[at])<0)failed=1;
            if(fprintf(file," tag=%u\n",*(const unsigned short *)(item+0x40))<0)failed=1;
        }
        if(ferror(file))failed=1;
        if(fclose(file)!=0)failed=1;
    }
    if(failed)InterlockedIncrement(&post_origin_failed);else InterlockedIncrement(&post_origin_saved);
    ReleaseSRWLockExclusive(&post_origin_lock);
    int status=original_post_origin(self,list); InterlockedDecrement(&post_origin_active); return status;
}
static int install_post_origin_trace(void)
{
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;
    unsigned char *entry=(unsigned char *)module+0x1e3890;
    const unsigned char expected[12]={0x48,0x89,0x5c,0x24,0x08,0x55,0x56,0x57,0x41,0x54,0x41,0x55};
    if(memcmp(entry,expected,sizeof(expected)))return 0;
    unsigned char *trampoline=VirtualAlloc(NULL,26,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!trampoline)return 0;
    memcpy(trampoline,entry,12);trampoline[12]=0xff;trampoline[13]=0x25;memset(trampoline+14,0,4);
    uintptr_t back=(uintptr_t)entry+12;memcpy(trampoline+18,&back,8);original_post_origin=(PostOriginFn)trampoline;
    unsigned char patch[12]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_post_origin;
    memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;DWORD previous;
    if(!VirtualProtect(entry,sizeof(patch),PAGE_EXECUTE_READWRITE,&previous))return 0;
    memcpy(entry,patch,sizeof(patch));VirtualProtect(entry,sizeof(patch),previous,&previous);
    FlushInstructionCache(GetCurrentProcess(),entry,sizeof(patch));return 1;
}
