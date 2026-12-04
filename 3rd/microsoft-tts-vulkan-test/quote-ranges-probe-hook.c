/* 人工词对象与词链在隔离进程调用原范围构造函数，不触碰真实词链。 */
typedef int (__cdecl *QuoteRangesFn)(void *,void *);
static QuoteRangesFn original_quote_ranges;
static volatile LONG quote_ranges_started;
typedef struct {void **vtable;void *words;void *groups;} QuoteRangesHolder;
static int __cdecl quote_ranges_get_words(QuoteRangesHolder *holder,void **out){*out=holder->words;return 0;}
static int __cdecl quote_ranges_get_groups(QuoteRangesHolder *holder,void **out){*out=holder->groups;return 0;}
static int __cdecl quote_ranges_get_kind(void *word){return *(int *)((char *)word+0xb8);}
static const wchar_t *__cdecl quote_ranges_get_text(void *word){return *(const wchar_t **)((char *)word+0xd0);}
static void run_quote_ranges_probe(void)
{
    InterlockedIncrement(&quote_ranges_calls);int failed=0;
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!size||size>=sizeof(directory))failed=1;
    FILE *file=NULL;if(!failed){snprintf(filename,sizeof(filename),"%s\\quote-ranges-reference.txt",directory);file=fopen(filename,"wb");if(!file)failed=1;}
    if(!failed){
        const wchar_t symbols[]={L'x',L'"',L'\'',L'(',L')',L'[',L']'};
        struct Pattern {unsigned short left,right;unsigned flag;};
        struct Pattern tables[2][4]={{{34,34,0},{39,39,0},{40,41,1},{91,93,1}},{{34,34,0},{40,41,1},{41,93,1},{91,93,1}}};
        void *word_vtable[0x88/sizeof(void *)]={0},*holder_vtable[0x58/sizeof(void *)]={0};
        word_vtable[0x68/8]=(void *)quote_ranges_get_kind;word_vtable[0x80/8]=(void *)quote_ranges_get_text;
        holder_vtable[0x28/8]=(void *)quote_ranges_get_words;holder_vtable[0x50/8]=(void *)quote_ranges_get_groups;
        uintptr_t word_list[6]={0},group_list[6]={0},nodes[5][3];
        *(unsigned *)((char *)group_list+0x28)=10;
        union {uintptr_t align;unsigned char bytes[0xe0];} words[5];wchar_t texts[5][2];
        QuoteRangesHolder holder={holder_vtable,word_list,group_list};union {uintptr_t align;unsigned char bytes[0x100];} utterance={0};
        union {uintptr_t align;unsigned char bytes[0x18];} self={0};*(void **)(utterance.bytes+0xf8)=&holder;
        *(unsigned *)(self.bytes)=1;*(unsigned *)(self.bytes+0x10)=4;
        const unsigned sequence_count=16807;
        for(unsigned index=0;index<67228&&!failed;index++){
            unsigned sequence=index%sequence_count,table_index=(index/sequence_count)%2,mode=index/(sequence_count*2),value=sequence;
            *(void **)(self.bytes+8)=tables[table_index];memset(words,0,sizeof(words));memset(nodes,0,sizeof(nodes));
            for(unsigned i=0;i<5;i++){
                texts[i][0]=symbols[value%7];texts[i][1]=0;value/=7;
                unsigned kind=mode==0?1:(unsigned[]){3,0,1}[(sequence+i)%3];
                *(void ***)words[i].bytes=word_vtable;*(unsigned *)(words[i].bytes+0xb8)=kind;*(wchar_t **)(words[i].bytes+0xd0)=texts[i];
                *(void **)(words[i].bytes+0x28)=word_list;*(void **)(words[i].bytes+0x30)=nodes[i];
                nodes[i][0]=i<4?(uintptr_t)nodes[i+1]:0;nodes[i][1]=i?(uintptr_t)nodes[i-1]:0;nodes[i][2]=(uintptr_t)words[i].bytes;
            }
            word_list[0]=(uintptr_t)nodes[0];word_list[1]=(uintptr_t)nodes[4];word_list[2]=5;
            if(original_quote_ranges(self.bytes,utterance.bytes)<0){failed=1;break;}
            unsigned groups=0;uintptr_t *node=(uintptr_t *)group_list[0];int starts[8],ends[8];
            while(node){
                if(groups>=8||!node[2]){failed=1;break;}uintptr_t *span=(uintptr_t *)node[2];int start=-1,end=-1;
                for(int i=0;i<5;i++){if((void *)span[0]==words[i].bytes)start=i;if((void *)span[2]==words[i].bytes)end=i;}
                if(start<0||end<=start){failed=1;break;}starts[groups]=start;ends[groups]=end;groups++;node=(uintptr_t *)node[0];
            }
            if(groups!=group_list[2])failed=1;
            if(fprintf(file,"%u %u",index,groups)<0)failed=1;
            for(unsigned i=0;i<groups;i++)if(fprintf(file," %d %d",starts[i],ends[i])<0)failed=1;
            if(fprintf(file,"\n")<0)failed=1;
        }
        memset(word_list,0,sizeof(word_list));
        if(original_quote_ranges(self.bytes,utterance.bytes)<0 || group_list[0] || group_list[2])failed=1;
    }
    if(file){if(ferror(file))failed=1;if(fclose(file)!=0)failed=1;}
    if(failed)InterlockedIncrement(&quote_ranges_failed);else InterlockedIncrement(&quote_ranges_saved);
}
static int __cdecl trace_quote_ranges(void *self,void *utterance)
{
    InterlockedIncrement(&quote_ranges_active);AcquireSRWLockExclusive(&quote_ranges_lock);
    if(self && utterance && InterlockedCompareExchange(&quote_ranges_started,1,0)==0)run_quote_ranges_probe();
    ReleaseSRWLockExclusive(&quote_ranges_lock);
    int result=original_quote_ranges(self,utterance);InterlockedDecrement(&quote_ranges_active);return result;
}
static int install_quote_ranges_probe(void)
{
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;
    unsigned char *entry=(unsigned char *)module+0x160418;const unsigned char expected[15]={0x48,0x89,0x5c,0x24,0x08,0x48,0x89,0x74,0x24,0x18,0x48,0x89,0x7c,0x24,0x20};
    if(memcmp(entry,expected,15))return 0;
    unsigned char *tr=VirtualAlloc(NULL,29,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!tr)return 0;
    memcpy(tr,entry,15);tr[15]=0xff;tr[16]=0x25;memset(tr+17,0,4);uintptr_t back=(uintptr_t)entry+15;memcpy(tr+21,&back,8);original_quote_ranges=(QuoteRangesFn)tr;
    unsigned char patch[15]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_quote_ranges;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;patch[12]=patch[13]=patch[14]=0x90;DWORD old;
    if(!VirtualProtect(entry,15,PAGE_EXECUTE_READWRITE,&old))return 0;
    memcpy(entry,patch,15);VirtualProtect(entry,15,old,&old);FlushInstructionCache(GetCurrentProcess(),entry,15);return 1;
}
