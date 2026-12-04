/* 隔离参考：人工词链直接调用原160a08，所有对象仅存在隔离进程。 */
typedef int (__cdecl *KindFn)(void *,void *);static KindFn original_kind;static volatile LONG started;
static unsigned __cdecl segment_kind(void *word){return *(unsigned *)((char *)word+0xb8);}
static unsigned __cdecl segment_subtype(void *word){return *(unsigned *)((char *)word+0x238);}
static void *__cdecl segment_group(void *word){return *(void **)((char *)word+0x200);}
static void run_segment_probe(void){
    InterlockedIncrement(&kind_segment_calls);int failed=0;char dir[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",dir,sizeof(dir));
    if(!size||size>=sizeof(dir))failed=1;
    FILE *f=NULL;
    if(!failed){snprintf(filename,sizeof(filename),"%s\\kind-segment-probe.txt",dir);f=fopen(filename,"wb");if(!f)failed=1;}
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)failed=1;
    void *vtable[0x170/sizeof(void *)]={0};vtable[0x68/8]=(void *)segment_kind;vtable[0x130/8]=(void *)segment_group;vtable[0x168/8]=(void *)segment_subtype;
    union {uintptr_t align;unsigned char bytes[0x240];} words[5];uintptr_t nodes[5][3],list[3],groups[2];
    typedef void *(__cdecl *StartFn)(void *);StartFn start=(StartFn)((char *)module+0x160a08);unsigned sample=0;
    if(f&&!failed){
        if(fprintf(f,"cases=252105\n")<0)failed=1;
        for(unsigned mode=0;mode<3&&!failed;mode++)for(unsigned seq=0;seq<16807&&!failed;seq++){
            memset(words,0,sizeof(words));memset(nodes,0,sizeof(nodes));unsigned value=seq;
            for(unsigned i=0;i<5;i++){
                unsigned state=value%7;value/=7;*(void ***)words[i].bytes=vtable;
                *(unsigned *)(words[i].bytes+0xb8)=state==0?0:state==6?4:1;
                *(unsigned *)(words[i].bytes+0x238)=state==0||state==6?8:state-1;
                *(void **)(words[i].bytes+0x28)=list;*(void **)(words[i].bytes+0x30)=nodes[i];
                nodes[i][0]=i<4?(uintptr_t)nodes[i+1]:0;nodes[i][1]=i?(uintptr_t)nodes[i-1]:0;nodes[i][2]=(uintptr_t)words[i].bytes;
            }
            list[0]=(uintptr_t)nodes[0];list[1]=(uintptr_t)nodes[4];list[2]=5;
            if(mode==1){groups[0]=(uintptr_t)words[1].bytes;for(unsigned i=1;i<=2;i++)*(void **)(words[i].bytes+0x200)=&groups[0];}
            if(mode==2){groups[0]=(uintptr_t)words[0].bytes;groups[1]=(uintptr_t)words[3].bytes;for(unsigned i=0;i<5;i++)*(void **)(words[i].bytes+0x200)=&groups[i<=2?0:1];}
            for(unsigned current=0;current<5;current++){
                void *result=start(words[current].bytes);int index=-1;for(int i=0;i<5;i++)if(result==words[i].bytes)index=i;
                if(result&&index<0){failed=1;break;}if(fprintf(f,"%u %d\n",sample++,index)<0)failed=1;
            }
        }
    }
    if(f){if(ferror(f))failed=1;if(fclose(f))failed=1;}if(failed)InterlockedIncrement(&kind_segment_failed);else InterlockedIncrement(&kind_segment_saved);
}
static int __cdecl trace_kind(void *self,void *resource){InterlockedIncrement(&kind_segment_active);AcquireSRWLockExclusive(&kind_segment_lock);if(resource&&InterlockedCompareExchange(&started,1,0)==0)run_segment_probe();ReleaseSRWLockExclusive(&kind_segment_lock);int status=original_kind(self,resource);InterlockedDecrement(&kind_segment_active);return status;}
static int install_kind_segment_probe(void){
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;
    unsigned char *entry=(unsigned char *)module+0x1615a8;const unsigned char expected[14]={0x48,0x89,0x5c,0x24,0x10,0x48,0x89,0x6c,0x24,0x18,0x56,0x57,0x41,0x56};if(memcmp(entry,expected,14))return 0;
    unsigned char *tr=VirtualAlloc(NULL,28,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!tr)return 0;
    memcpy(tr,entry,14);tr[14]=0xff;tr[15]=0x25;memset(tr+16,0,4);uintptr_t back=(uintptr_t)entry+14;memcpy(tr+20,&back,8);original_kind=(KindFn)tr;
    unsigned char patch[14]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_kind;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;patch[12]=patch[13]=0x90;DWORD old;if(!VirtualProtect(entry,14,PAGE_EXECUTE_READWRITE,&old))return 0;
    memcpy(entry,patch,14);VirtualProtect(entry,14,old,&old);FlushInstructionCache(GetCurrentProcess(),entry,14);return 1;
}
