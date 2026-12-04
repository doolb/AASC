/* 隔离参考：人工词对象直接调用原161e60，覆盖来源跨度和属性边界。 */
typedef int (__cdecl *KindFn)(void *,void *);static KindFn original_kind;static volatile LONG started;
typedef struct {void **vtable;const wchar_t *attribute;unsigned start,length;} FakeBoundaryWord;
static const wchar_t *__cdecl boundary_attribute(FakeBoundaryWord *word){return word->attribute;}
static unsigned __cdecl boundary_start(FakeBoundaryWord *word){return word->start;}
static unsigned __cdecl boundary_length(FakeBoundaryWord *word){return word->length;}
static void run_boundary_probe(void){
    InterlockedIncrement(&kind_boundary_calls);int failed=0;char dir[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",dir,sizeof(dir));
    if(!size||size>=sizeof(dir))failed=1;
    FILE *f=NULL;if(!failed){snprintf(filename,sizeof(filename),"%s\\kind-boundary-probe.txt",dir);f=fopen(filename,"wb");if(!f)failed=1;}
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)failed=1;
    const unsigned starts[]={0,1,3,0xfffffffeu,0xffffffffu},lengths[]={0,1,2,0xffffffffu};
    const wchar_t *attrs[]={NULL,L"",L"sp:default",L"entity"};void *vtable[0x2b8/sizeof(void *)]={0};
    vtable[0x120/8]=(void *)boundary_attribute;vtable[0x2a0/8]=(void *)boundary_start;vtable[0x2b0/8]=(void *)boundary_length;
    FakeBoundaryWord left={vtable,NULL,0,0},right={vtable,NULL,0,0};typedef int (__cdecl *BoundaryFn)(void *,void *,void *);
    BoundaryFn call=(BoundaryFn)((char *)module+0x161e60);unsigned index=0;
    if(f&&!failed){
        if(fprintf(f,"cases=1603\n")<0)failed=1;
        for(unsigned a=0;a<5&&!failed;a++)for(unsigned b=0;b<5&&!failed;b++)for(unsigned c=0;c<4&&!failed;c++)for(unsigned d=0;d<4&&!failed;d++)for(unsigned e=0;e<4;e++){
            left.start=starts[a];right.start=starts[b];left.length=lengths[c];left.attribute=attrs[d];right.attribute=attrs[e];
            int result=call(NULL,&left,&right);if(fprintf(f,"%u %d\n",index++,result)<0)failed=1;
        }
        int none=call(NULL,NULL,NULL),missing_left=call(NULL,NULL,&right),missing_right=call(NULL,&left,NULL);
        if(fprintf(f,"%u %d\n%u %d\n%u %d\n",index,none,index+1,missing_left,index+2,missing_right)<0)failed=1;
    }
    if(f){if(ferror(f))failed=1;if(fclose(f))failed=1;}if(failed)InterlockedIncrement(&kind_boundary_failed);else InterlockedIncrement(&kind_boundary_saved);
}
static int __cdecl trace_kind(void *self,void *resource){InterlockedIncrement(&kind_boundary_active);AcquireSRWLockExclusive(&kind_boundary_lock);if(resource&&InterlockedCompareExchange(&started,1,0)==0)run_boundary_probe();ReleaseSRWLockExclusive(&kind_boundary_lock);int status=original_kind(self,resource);InterlockedDecrement(&kind_boundary_active);return status;}
static int install_kind_boundary_probe(void){
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;
    unsigned char *entry=(unsigned char *)module+0x1615a8;const unsigned char expected[14]={0x48,0x89,0x5c,0x24,0x10,0x48,0x89,0x6c,0x24,0x18,0x56,0x57,0x41,0x56};if(memcmp(entry,expected,14))return 0;
    unsigned char *tr=VirtualAlloc(NULL,28,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!tr)return 0;
    memcpy(tr,entry,14);tr[14]=0xff;tr[15]=0x25;memset(tr+16,0,4);uintptr_t back=(uintptr_t)entry+14;memcpy(tr+20,&back,8);original_kind=(KindFn)tr;
    unsigned char patch[14]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_kind;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;patch[12]=patch[13]=0x90;DWORD old;if(!VirtualProtect(entry,14,PAGE_EXECUTE_READWRITE,&old))return 0;
    memcpy(entry,patch,14);VirtualProtect(entry,14,old,&old);FlushInstructionCache(GetCurrentProcess(),entry,14);return 1;
}
