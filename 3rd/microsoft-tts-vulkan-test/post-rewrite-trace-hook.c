/* 隔离参考：记录原词链改写前后；合成样本只保存在隔离进程。 */
typedef int (__cdecl *PostRewriteFn)(void *,void *);
typedef void *(__cdecl *PostRewriteHeadFn)(void *);
typedef int (__cdecl *PostRewriteNextFn)(void *,void **,void **);
typedef int (__cdecl *PostRewriteIntFn)(void *);
typedef const wchar_t *(__cdecl *PostRewriteTextFn)(void *);
static PostRewriteFn original_post_rewrite;
static wchar_t post_rewrite_synthetic[2][101];
static volatile LONG post_rewrite_synthetic_used;

static int post_rewrite_decode(char *hex,wchar_t *out)
{
    size_t length=strlen(hex); if (!length || length%4 || length>400) return 0;
    for (size_t index=0;index<length/4;index++) {
        unsigned code=0;
        for (size_t at=0;at<4;at++) {
            char value=hex[index*4+at];
            if (!((value>='0' && value<='9') || (value>='a' && value<='f'))) return 0;
            code=code*16+(unsigned)(value<='9' ? value-'0' : value-'a'+10);
        }
        if (!code) return 0;
        out[index]=(wchar_t)code;
    }
    out[length/4]=0; return 1;
}
static int prepare_post_rewrite_sample(void *list,const char *directory)
{
    char filename[2200],line[1024]; snprintf(filename,sizeof(filename),"%s\\post-rewrite-input.txt",directory);
    DWORD attributes=GetFileAttributesA(filename);
    if (attributes==INVALID_FILE_ATTRIBUTES) return GetLastError()==ERROR_FILE_NOT_FOUND;
    if (attributes&FILE_ATTRIBUTE_DIRECTORY) return 0;
    FILE *file=fopen(filename,"rb"); if (!file) return 0;
    int good=fgets(line,sizeof(line),file)!=NULL;
    if (good && fgetc(file)!=EOF) good=0;
    if (ferror(file)) good=0;
    if (fclose(file)!=0) good=0;
    if (!good) return 0;
    char *tab=strchr(line,'\t'); if (!tab) return 0; *tab++=0;
    size_t end=strcspn(tab,"\r\n"); if (tab[end]!='\n' || tab[end+1]) return 0; tab[end]=0;
    if (!post_rewrite_decode(line,post_rewrite_synthetic[0]) || !post_rewrite_decode(tab,post_rewrite_synthetic[1])) return 0;
    void **vtable=*(void ***)list,*cursor=((PostRewriteHeadFn)vtable[0x48/8])(list),*word=NULL,*first=NULL,*second=NULL,*third=NULL;
    PostRewriteNextFn next=(PostRewriteNextFn)vtable[0x58/8];
    while (cursor) {
        if (next(list,&word,&cursor)<0 || !word) return 0;
        void **wv=*(void ***)word; const wchar_t *text=((PostRewriteTextFn)wv[0x80/8])(word);
        if (text && wcscmp(text,L"你")==0) { first=word; break; }
    }
    if (!first || !cursor || next(list,&second,&cursor)<0 || !second || !cursor || next(list,&third,&cursor)<0 || !third) return 0;
    void **sv=*(void ***)second; const wchar_t *second_text=((PostRewriteTextFn)sv[0x80/8])(second);
    if (!second_text || wcscmp(second_text,L"好")!=0) return 0;
    char *a=first,*b=second,*c=third; unsigned start=*(unsigned *)(a+0x378);
    unsigned n0=(unsigned)wcslen(post_rewrite_synthetic[0]),n1=(unsigned)wcslen(post_rewrite_synthetic[1]);
    *(wchar_t **)(a+0xd0)=post_rewrite_synthetic[0]; *(wchar_t **)(b+0xd0)=post_rewrite_synthetic[1];
    *(unsigned *)(a+0x37c)=n0; *(unsigned *)(b+0x378)=start+n0; *(unsigned *)(b+0x37c)=n1; *(unsigned *)(c+0x378)=start+n0+n1;
    return 1;
}
static int write_post_rewrite_list(void *list,const char *directory,LONG number,const char *phase)
{
    void **vtable=*(void ***)list,*cursor=((PostRewriteHeadFn)vtable[0x48/8])(list),*word=NULL,*items[1024];
    PostRewriteNextFn next=(PostRewriteNextFn)vtable[0x58/8]; unsigned count=0;
    while (cursor) {
        if (count>=1024 || next(list,&word,&cursor)<0 || !word) return 0;
        items[count++]=word;
    }
    char filename[2200]; snprintf(filename,sizeof(filename),"%s\\post-rewrite-%s-%ld.txt",directory,phase,(long)number);
    FILE *file=fopen(filename,"wb"); if (!file) return 0; int failed=fprintf(file,"count=%u\n",count)<0;
    for (unsigned index=0;index<count && !failed;index++) {
        void **v=*(void ***)items[index];
        const wchar_t *text=((PostRewriteTextFn)v[0x80/8])(items[index]);
        size_t length=0; if (text) while (length<513 && text[length]) length++;
        if (length>512) { failed=1; break; }
        unsigned kind=(unsigned)((PostRewriteIntFn)v[0x68/8])(items[index]);
        unsigned tag=(unsigned)((PostRewriteIntFn)v[0x150/8])(items[index]);
        unsigned start=(unsigned)((PostRewriteIntFn)v[0x2a0/8])(items[index]);
        unsigned source_length=(unsigned)((PostRewriteIntFn)v[0x2b0/8])(items[index]);
        int attr=((PostRewriteTextFn)v[0x120/8])(items[index])!=NULL;
        if (fprintf(file,"kind=%u tag=%u start=%u length=%u attr=%d text=",kind,tag,start,source_length,attr)<0) failed=1;
        for (size_t at=0;at<length;at++) if (fprintf(file,"%04x",(unsigned)text[at])<0) failed=1;
        if (fprintf(file,"\n")<0) failed=1;
    }
    if (ferror(file)) failed=1;
    if (fclose(file)!=0) failed=1;
    return !failed;
}
static int __cdecl trace_post_rewrite(void *self,void *list)
{
    InterlockedIncrement(&post_rewrite_active); AcquireSRWLockExclusive(&post_rewrite_lock);
    int selected=self && list && *(unsigned *)((char *)self+0x20)==0,failed=0; LONG number=0; char directory[2048];
    if (selected) {
        number=InterlockedIncrement(&post_rewrite_calls);
        DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
        if (!size || size>=sizeof(directory)) failed=1;
        if (!failed && InterlockedCompareExchange(&post_rewrite_synthetic_used,1,0)==0 && !prepare_post_rewrite_sample(list,directory)) failed=1;
        if (!failed && !write_post_rewrite_list(list,directory,number,"before")) failed=1;
    }
    int status=original_post_rewrite(self,list);
    if (selected) {
        if (!failed && !write_post_rewrite_list(list,directory,number,"after")) failed=1;
        if (failed) InterlockedIncrement(&post_rewrite_failed); else InterlockedIncrement(&post_rewrite_saved);
    }
    ReleaseSRWLockExclusive(&post_rewrite_lock); InterlockedDecrement(&post_rewrite_active); return status;
}
static int install_post_rewrite_trace(void)
{
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll"); if (!module) return 0;
    unsigned char *entry=(unsigned char *)module+0x240c18;
    const unsigned char expected[12]={0x48,0x89,0x5c,0x24,0x18,0x55,0x56,0x57,0x41,0x54,0x41,0x55};
    if (memcmp(entry,expected,sizeof(expected))) return 0;
    unsigned char *trampoline=VirtualAlloc(NULL,26,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE); if (!trampoline) return 0;
    memcpy(trampoline,entry,12); trampoline[12]=0xff; trampoline[13]=0x25; memset(trampoline+14,0,4);
    uintptr_t back=(uintptr_t)entry+12; memcpy(trampoline+18,&back,8); original_post_rewrite=(PostRewriteFn)trampoline;
    unsigned char patch[12]={0x48,0xb8}; uintptr_t target=(uintptr_t)trace_post_rewrite;
    memcpy(patch+2,&target,8); patch[10]=0xff; patch[11]=0xe0; DWORD previous;
    if (!VirtualProtect(entry,sizeof(patch),PAGE_EXECUTE_READWRITE,&previous)) return 0;
    memcpy(entry,patch,sizeof(patch)); VirtualProtect(entry,sizeof(patch),previous,&previous);
    FlushInstructionCache(GetCurrentProcess(),entry,sizeof(patch)); return 1;
}
