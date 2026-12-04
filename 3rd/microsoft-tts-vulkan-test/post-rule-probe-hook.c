/* 隔离参考专用：暂改词对象并调用原候选查找，结束时恢复所有字段。 */
typedef int (__cdecl *PostRuleFindFn)(void *, void *, void *, void *, void *, int *);
typedef int (__cdecl *PostRuleNextFn)(void *, void **, void **);
typedef void *(__cdecl *PostRuleInitFn)(void *);
typedef void (__cdecl *PostRuleDestroyFn)(void *);
static PostRuleFindFn original_post_rule_find;
static volatile LONG post_rule_started;
typedef struct { void *word; unsigned kind; unsigned short tag; unsigned start, length; void *attribute; wchar_t *text; } PostRuleWord;
static PostRuleWord save_post_rule_word(void *word)
{
    char *w=word;
    PostRuleWord value={word,*(unsigned *)(w+0xb8),*(unsigned short *)(w+0x1e0),*(unsigned *)(w+0x378),
        *(unsigned *)(w+0x37c),*(void **)(w+0x248),*(wchar_t **)(w+0xd0)};
    return value;
}
static void restore_post_rule_word(PostRuleWord value)
{
    char *w=value.word; *(unsigned *)(w+0xb8)=value.kind; *(unsigned short *)(w+0x1e0)=value.tag;
    *(unsigned *)(w+0x378)=value.start; *(unsigned *)(w+0x37c)=value.length;
    *(void **)(w+0x248)=value.attribute; *(wchar_t **)(w+0xd0)=value.text;
}
static int decode_post_rule_word(char *hex, wchar_t *word, size_t capacity)
{
    size_t length=strlen(hex);
    if (!length || length%4 || length/4>=capacity) return 0;
    for (size_t index=0; index<length/4; index++) {
        unsigned code=0;
        for (size_t at=0; at<4; at++) {
            char value=hex[index*4+at];
            if (!((value>='0' && value<='9') || (value>='a' && value<='f'))) return 0;
            code=code*16+(unsigned)(value<='9' ? value-'0' : value-'a'+10);
        }
        if (!code) return 0;
        word[index]=(wchar_t)code;
    }
    word[length/4]=0; return 1;
}
static int write_post_rule_string(FILE *file,const wchar_t *text)
{
    if (!text) return 1;
    size_t length=0; while (length<513 && text[length]) length++;
    if (length>512) return 0;
    for (size_t at=0; at<length; at++) if (fprintf(file,"%04x",(unsigned)text[at])<0) return 0;
    return 1;
}
static void run_post_rule_probe(void *self,void *list,void *node)
{
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
    char directory[2048],input[2200],output[2200]; DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    int failed=!module || !size || size>=sizeof(directory) || *(unsigned short *)((char *)self+8)!=85;
    void **vtable=*(void ***)list,*cursor=node,*a=NULL,*b=NULL,*c=NULL; PostRuleNextFn next=(PostRuleNextFn)vtable[0x58/8];
    if (!failed && (next(list,&a,&cursor)<0 || !a || !cursor || next(list,&b,&cursor)<0 || !b || !cursor || next(list,&c,&cursor)<0 || !c)) failed=1;
    FILE *source=NULL,*dest=NULL;
    if (!failed) {
        snprintf(input,sizeof(input),"%s\\post-rule-input.txt",directory); snprintf(output,sizeof(output),"%s\\post-rule-reference.txt",directory);
        source=fopen(input,"rb"); dest=fopen(output,"wb"); if (!source || !dest) failed=1;
    }
    if (!failed) {
        PostRuleWord olda=save_post_rule_word(a), oldb=save_post_rule_word(b), oldc=save_post_rule_word(c);
        unsigned char *base=(unsigned char *)module; PostRuleInitFn init=(PostRuleInitFn)(base+0x3ff80); PostRuleDestroyFn destroy=(PostRuleDestroyFn)(base+0x400c0);
        wchar_t attribute[]={0x78,0}, latin[]={0x41,0x42,0x43,0}, punctuation[]={0x3002,0}; char line[2048]; unsigned row=0;
        while (!failed && fgets(line,sizeof(line),source)) {
            InterlockedIncrement(&post_rule_calls);
            char *tab=strchr(line,'\t'),*tab2=tab ? strchr(tab+1,'\t') : NULL;
            if (!tab || !tab2) { failed=1; break; }
            *tab++=0; *tab2++=0; size_t mode_length=strcspn(tab2,"\r\n");
            if (mode_length!=1 || tab2[1]!='\n' || tab2[0]<'0' || tab2[0]>'6') { failed=1; break; }
            int mode=tab2[0]-'0'; wchar_t text0[101],text1[101];
            if (!decode_post_rule_word(line,text0,101) || !decode_post_rule_word(tab,text1,101)) { failed=1; break; }
            char *w0=a,*w1=b,*w2=c; wchar_t *first=mode==5 ? latin : text0; unsigned n0=(unsigned)wcslen(first),n1=(unsigned)wcslen(text1);
            *(wchar_t **)(w0+0xd0)=first; *(wchar_t **)(w1+0xd0)=text1; *(wchar_t **)(w2+0xd0)=punctuation;
            *(unsigned *)(w0+0x378)=100; *(unsigned *)(w0+0x37c)=n0;
            *(unsigned *)(w1+0x378)=100+n0+(mode==1 ? 1 : 0); *(unsigned *)(w1+0x37c)=n1;
            *(unsigned *)(w2+0x378)=100+n0+n1; *(unsigned *)(w2+0x37c)=1;
            *(unsigned *)(w0+0xb8)=0; *(unsigned *)(w1+0xb8)=mode==4 ? 1 : 0; *(unsigned *)(w2+0xb8)=0;
            *(unsigned short *)(w0+0x1e0)=65535; *(unsigned short *)(w1+0x1e0)=mode==3 ? 85 : 65535; *(unsigned short *)(w2+0x1e0)=65535;
            *(void **)(w0+0x248)=mode==6 ? attribute : NULL; *(void **)(w1+0x248)=mode==2 ? attribute : NULL; *(void **)(w2+0x248)=NULL;
            unsigned char pattern[40],captures[200]; init(pattern); for (int i=0;i<5;i++) init(captures+i*40); int index=-1;
            int status=original_post_rule_find(self,list,node,pattern,captures,&index);
            if (fprintf(dest,"case=%u status=%d index=%d pattern=",row++,status,index)<0 || !write_post_rule_string(dest,*(wchar_t **)(pattern+8))) failed=1;
            for (int i=0;i<5;i++) {
                if (fprintf(dest," cap=")<0 || !write_post_rule_string(dest,*(wchar_t **)(captures+i*40+8))) failed=1;
            }
            if (fprintf(dest,"\n")<0 || ferror(dest)) failed=1;
            destroy(pattern); for (int i=0;i<5;i++) destroy(captures+i*40);
            if (!failed) InterlockedIncrement(&post_rule_saved);
        }
        restore_post_rule_word(olda); restore_post_rule_word(oldb); restore_post_rule_word(oldc);
    }
    if (source) { if (ferror(source)) failed=1; if (fclose(source)!=0) failed=1; }
    if (dest) { if (ferror(dest)) failed=1; if (fclose(dest)!=0) failed=1; }
    if (failed) InterlockedIncrement(&post_rule_failed);
}
static int __cdecl trace_post_rule_find(void *self,void *list,void *node,void *pattern,void *captures,int *index)
{
    InterlockedIncrement(&post_rule_active); AcquireSRWLockExclusive(&post_rule_lock);
    int status=original_post_rule_find(self,list,node,pattern,captures,index);
    const wchar_t *text=pattern ? *(const wchar_t **)((char *)pattern+8) : NULL;
    if (status==0 && self && list && node && text && wcscmp(text,L"你,好")==0 &&
        InterlockedCompareExchange(&post_rule_started,1,0)==0) run_post_rule_probe(self,list,node);
    ReleaseSRWLockExclusive(&post_rule_lock); InterlockedDecrement(&post_rule_active); return status;
}
static int install_post_rule_probe(void)
{
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll"); if (!module) return 0;
    unsigned char *entry=(unsigned char *)module+0x240ef8;
    const unsigned char expected[13]={0x40,0x55,0x53,0x56,0x57,0x41,0x54,0x41,0x55,0x41,0x56,0x41,0x57};
    if (memcmp(entry,expected,sizeof(expected))) return 0;
    unsigned char *trampoline=VirtualAlloc(NULL,27,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE); if (!trampoline) return 0;
    memcpy(trampoline,entry,13); trampoline[13]=0xff; trampoline[14]=0x25; memset(trampoline+15,0,4);
    uintptr_t back=(uintptr_t)entry+13; memcpy(trampoline+19,&back,8); original_post_rule_find=(PostRuleFindFn)trampoline;
    unsigned char patch[13]={0x48,0xb8}; uintptr_t target=(uintptr_t)trace_post_rule_find;
    memcpy(patch+2,&target,8); patch[10]=0xff; patch[11]=0xe0; patch[12]=0x90; DWORD previous;
    if (!VirtualProtect(entry,sizeof(patch),PAGE_EXECUTE_READWRITE,&previous)) return 0;
    memcpy(entry,patch,sizeof(patch)); VirtualProtect(entry,sizeof(patch),previous,&previous);
    FlushInstructionCache(GetCurrentProcess(),entry,sizeof(patch)); return 1;
}
