/* 隔离参考：人工虚方法及配置验证原标点状态转换，不修改真实词。 */
typedef int (__cdecl *PunctuationBreakFn)(void *,void *,void *);
static PunctuationBreakFn original_punctuation_break;
static volatile LONG punctuation_break_started;
typedef struct {void **vtable; int flag,state,guard_a,guard_b,level,set_status; void *attribute;} PunctuationFakeWord;
static int __cdecl punctuation_fake_set_flag(PunctuationFakeWord *word,int value){if(word->set_status>=0)word->flag=value;return word->set_status;}
static int __cdecl punctuation_fake_attribute(PunctuationFakeWord *word,void **out){*out=word->attribute;return 0;}
static int __cdecl punctuation_fake_state(PunctuationFakeWord *word){return word->state;}
static int __cdecl punctuation_fake_guard_a(PunctuationFakeWord *word){return word->guard_a;}
static int __cdecl punctuation_fake_guard_b(PunctuationFakeWord *word){return word->guard_b;}
static int __cdecl punctuation_fake_set_state(PunctuationFakeWord *word,int value){if(word->set_status>=0)word->state=value;return word->set_status;}
static int __cdecl punctuation_fake_set_level(PunctuationFakeWord *word,int value){word->level=value;return 0;}
static void run_punctuation_break_probe(void)
{
    InterlockedIncrement(&punctuation_break_calls);int failed=0;
    char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
    if(!size || size>=sizeof(directory))failed=1;
    FILE *file=NULL;if(!failed){snprintf(filename,sizeof(filename),"%s\\punctuation-break-reference.txt",directory);file=fopen(filename,"wb");if(!file)failed=1;}
    if(!failed){
        const int states[]={-1,0,3,4,2147483647};const wchar_t *attributes[]={NULL,L"CoMmA",L"other"},*tables[]={NULL,L"comma",L"other",L"COMMA"};
        void *vt[0x280/sizeof(void *)]={0};
        vt[0x188/8]=(void *)punctuation_fake_set_flag;vt[0x170/8]=(void *)punctuation_fake_attribute;
        vt[0x240/8]=(void *)punctuation_fake_state;vt[0x250/8]=(void *)punctuation_fake_guard_a;vt[0x260/8]=(void *)punctuation_fake_guard_b;
        vt[0x238/8]=(void *)punctuation_fake_set_state;vt[0x278/8]=(void *)punctuation_fake_set_level;
        for(unsigned index=0;index<1920&&!failed;index++){
            unsigned value=index;int state=states[value%5];value/=5;int ga=value%2;value/=2;int gb=value%2;value/=2;
            int ps=value%2?-1:0;value/=2;int ws=value%2?-1:0;value/=2;const wchar_t *attribute=attributes[value%3];value/=3;
            const wchar_t *table=tables[value%4];value/=4;int absent=value%2;
            union {uintptr_t align;unsigned char bytes[0x58];} attr={0};const wchar_t *attribute_pointer=attribute;
            *(const wchar_t ***)(attr.bytes+0x50)=&attribute_pointer;
            PunctuationFakeWord punct={vt,0,0,0,0,0,ps,attribute?attr.bytes:NULL};
            PunctuationFakeWord prev={vt,0,state,ga,gb,2,ws,NULL};
            union {uintptr_t align;unsigned char bytes[0x40];} self={0};union {uintptr_t align;unsigned char bytes[40];} entry={0};
            *(const wchar_t **)(entry.bytes+8)=table;*(void **)(self.bytes+0x30)=entry.bytes;*(size_t *)(self.bytes+0x38)=table?1:0;
            int result=original_punctuation_break(self.bytes,&punct,absent?NULL:&prev);
            if(fprintf(file,"%u %d %d %d %d\n",index,result,punct.flag,absent?0:prev.state,absent?0:prev.level)<0)failed=1;
        }
    }
    if(file){if(ferror(file))failed=1;if(fclose(file)!=0)failed=1;}
    if(failed)InterlockedIncrement(&punctuation_break_failed);else InterlockedIncrement(&punctuation_break_saved);
}
static int __cdecl trace_punctuation_break(void *self,void *punct,void *prev)
{
    InterlockedIncrement(&punctuation_break_active);AcquireSRWLockExclusive(&punctuation_break_lock);
    if(punct && InterlockedCompareExchange(&punctuation_break_started,1,0)==0)run_punctuation_break_probe();
    ReleaseSRWLockExclusive(&punctuation_break_lock);
    int result=original_punctuation_break(self,punct,prev);InterlockedDecrement(&punctuation_break_active);return result;
}
static int install_punctuation_break_probe(void)
{
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;
    unsigned char *entry=(unsigned char *)module+0xdd578;const unsigned char expected[15]={0x48,0x89,0x5c,0x24,0x08,0x48,0x89,0x6c,0x24,0x18,0x48,0x89,0x74,0x24,0x20};
    if(memcmp(entry,expected,sizeof(expected)))return 0;
    unsigned char *trampoline=VirtualAlloc(NULL,29,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!trampoline)return 0;
    memcpy(trampoline,entry,15);trampoline[15]=0xff;trampoline[16]=0x25;memset(trampoline+17,0,4);uintptr_t back=(uintptr_t)entry+15;memcpy(trampoline+21,&back,8);original_punctuation_break=(PunctuationBreakFn)trampoline;
    unsigned char patch[15]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_punctuation_break;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;patch[12]=patch[13]=patch[14]=0x90;DWORD old;
    if(!VirtualProtect(entry,sizeof(patch),PAGE_EXECUTE_READWRITE,&old))return 0;
    memcpy(entry,patch,sizeof(patch));VirtualProtect(entry,sizeof(patch),old,&old);FlushInstructionCache(GetCurrentProcess(),entry,sizeof(patch));return 1;
}
