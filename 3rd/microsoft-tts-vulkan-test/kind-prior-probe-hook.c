/* 隔离参考：人工词链直接调用原160864和160918。 */
typedef int (__cdecl *KindFn)(void *,void *);static KindFn original_kind;static volatile LONG started;
static unsigned __cdecl prior_kind(void *word){return *(unsigned *)((char *)word+0xb8);}
static int __cdecl prior_skip(void *self){return *(unsigned *)((char *)self-8+0xc0)!=0;}
/* 人工词与来源链仅存在于参考进程，直接调用原辅助判定。 */
static int __cdecl visibility_normal(void *word){return *(unsigned *)((char *)word+0xc0);}
static const wchar_t *__cdecl visibility_pron(void *word){unsigned mode=*(unsigned *)((char *)word+0xc4);return mode==0?NULL:mode==1?L"":L"a";}
static int run_visibility_probe(const char *dir,HMODULE module){
    char filename[2200];snprintf(filename,sizeof(filename),"%s\\kind-visibility-probe.txt",dir);FILE *f=fopen(filename,"wb");if(!f)return 0;
    void *vtable[0x308/sizeof(void *)]={0};vtable[0x300/8]=(void *)visibility_normal;vtable[0xf0/8]=(void *)visibility_pron;
    union {uintptr_t align;unsigned char bytes[0xd0];} word,source[4];uintptr_t nodes[4][3],owner=1;
    typedef int (__cdecl *VisibilityFn)(void *);VisibilityFn original=(VisibilityFn)((char *)module+0x0f92a0);unsigned sample=0;int failed=fprintf(f,"cases=90\n")<0;
    for(unsigned normal=0;normal<2;normal++)for(unsigned k=0;k<3;k++)for(unsigned pron=0;pron<3;pron++)for(unsigned n=0;n<5;n++){
        memset(&word,0,sizeof(word));memset(source,0,sizeof(source));memset(nodes,0,sizeof(nodes));
        *(void ***)word.bytes=vtable;*(unsigned *)(word.bytes+0xb8)=k==0?0:k==1?1:4;*(unsigned *)(word.bytes+0xc0)=normal;*(unsigned *)(word.bytes+0xc4)=pron;
        for(unsigned i=0;i<n;i++){*(void **)(source[i].bytes+0x20)=&owner;*(void **)(source[i].bytes+0x28)=nodes[i];nodes[i][0]=i+1<n?(uintptr_t)nodes[i+1]:0;nodes[i][2]=(uintptr_t)source[i].bytes;}
        if(n){*(void **)(word.bytes+0x18)=source[0].bytes;*(void **)(word.bytes+0x20)=source[n-1].bytes;}
        int result=original(word.bytes+8);if((result!=0&&result!=1)||fprintf(f,"%u %d\n",sample++,result)<0)failed=1;
    }
    if(ferror(f))failed=1;
    if(fclose(f))failed=1;
    return !failed;
}
/* 组合人工词组、类别与辅助标志，对照原句段后续可读词选择。 */
static unsigned __cdecl following_subtype(void *word){return *(unsigned *)((char *)word+0x238);}
static void *__cdecl following_group(void *word){return *(void **)((char *)word+0x200);}
static int run_following_probe(const char *dir,HMODULE module){
    char filename[2200];snprintf(filename,sizeof(filename),"%s\\kind-following-probe.txt",dir);FILE *f=fopen(filename,"wb");if(!f)return 0;
    void *vtable[0x170/sizeof(void *)]={0},*secondary[2]={0};vtable[0x68/8]=(void *)prior_kind;vtable[0x130/8]=(void *)following_group;vtable[0x168/8]=(void *)following_subtype;secondary[1]=(void *)prior_skip;
    union {uintptr_t align;unsigned char bytes[0x240];} words[5];uintptr_t nodes[5][3],list[3],groups[2];
    typedef void *(__cdecl *FollowingFn)(void *);FollowingFn original=(FollowingFn)((char *)module+0x160afc);unsigned sample=0;int failed=fprintf(f,"cases=116640\n")<0;
    for(unsigned mode=0;mode<3&&!failed;mode++)for(unsigned seq=0;seq<7776&&!failed;seq++){
        memset(words,0,sizeof(words));memset(nodes,0,sizeof(nodes));unsigned value=seq;
        for(unsigned i=0;i<5;i++){
            unsigned state=value%6;value/=6;*(void ***)words[i].bytes=vtable;*(void ***)(words[i].bytes+8)=secondary;
            *(unsigned *)(words[i].bytes+0xb8)=state/2==0?0:state/2==1?1:4;*(unsigned *)(words[i].bytes+0xc0)=state%2;
            *(unsigned *)(words[i].bytes+0x238)=state/2==1?(state%2?4:1):8;
            *(void **)(words[i].bytes+0x28)=list;*(void **)(words[i].bytes+0x30)=nodes[i];
            nodes[i][0]=i<4?(uintptr_t)nodes[i+1]:0;nodes[i][1]=i?(uintptr_t)nodes[i-1]:0;nodes[i][2]=(uintptr_t)words[i].bytes;
        }
        list[0]=(uintptr_t)nodes[0];list[1]=(uintptr_t)nodes[4];list[2]=5;
        if(mode==1){groups[0]=(uintptr_t)words[1].bytes;for(unsigned i=1;i<=2;i++)*(void **)(words[i].bytes+0x200)=&groups[0];}
        if(mode==2){groups[0]=(uintptr_t)words[0].bytes;groups[1]=(uintptr_t)words[3].bytes;for(unsigned i=0;i<5;i++)*(void **)(words[i].bytes+0x200)=&groups[i<=2?0:1];}
        for(unsigned current=0;current<5;current++){
            void *result=original(words[current].bytes);int found=-1;for(int i=0;i<5;i++)if(result==words[i].bytes)found=i;
            if((result&&found<0)||fprintf(f,"%u %d\n",sample++,found)<0){failed=1;break;}
        }
    }
    if(ferror(f))failed=1;
    if(fclose(f))failed=1;
    return !failed;
}
static void run_prior_probe(void){
    InterlockedIncrement(&kind_prior_calls);int failed=0;char dir[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",dir,sizeof(dir));
    if(!size||size>=sizeof(dir))failed=1;
    FILE *f=NULL;if(!failed){snprintf(filename,sizeof(filename),"%s\\kind-prior-probe.txt",dir);f=fopen(filename,"wb");if(!f)failed=1;}
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)failed=1;if(!failed&&!run_visibility_probe(dir,module))failed=1;if(!failed&&!run_following_probe(dir,module))failed=1;
    void *vtable[0x70/sizeof(void *)]={0},*secondary[2]={0};vtable[0x68/8]=(void *)prior_kind;secondary[1]=(void *)prior_skip;
    union {uintptr_t align;unsigned char bytes[0xd0];} words[5];uintptr_t nodes[5][3],list[3];
    typedef void *(__cdecl *PriorFn)(void *);PriorFn first=(PriorFn)((char *)module+0x160864),second=(PriorFn)((char *)module+0x160918);unsigned sample=0;
    if(f&&!failed){
        if(fprintf(f,"cases=38880\n")<0)failed=1;
        for(unsigned seq=0;seq<7776&&!failed;seq++){
            memset(words,0,sizeof(words));memset(nodes,0,sizeof(nodes));unsigned value=seq;
            for(unsigned i=0;i<5;i++){
                unsigned state=value%6;value/=6;*(void ***)words[i].bytes=vtable;*(void ***)(words[i].bytes+8)=secondary;
                *(unsigned *)(words[i].bytes+0xb8)=state/2==0?0:state/2==1?1:4;*(unsigned *)(words[i].bytes+0xc0)=state%2;
                *(void **)(words[i].bytes+0x28)=list;*(void **)(words[i].bytes+0x30)=nodes[i];
                nodes[i][0]=i<4?(uintptr_t)nodes[i+1]:0;nodes[i][1]=i?(uintptr_t)nodes[i-1]:0;nodes[i][2]=(uintptr_t)words[i].bytes;
            }
            list[0]=(uintptr_t)nodes[0];list[1]=(uintptr_t)nodes[4];list[2]=5;
            for(unsigned current=0;current<5;current++){
                void *a=first(words[current].bytes),*b=second(words[current].bytes);int x=-1,y=-1;
                for(int i=0;i<5;i++){if(a==words[i].bytes)x=i;if(b==words[i].bytes)y=i;}
                if((a&&x<0)||(b&&y<0)){failed=1;break;}if(fprintf(f,"%u %d %d\n",sample++,x,y)<0)failed=1;
            }
        }
    }
    if(f){if(ferror(f))failed=1;if(fclose(f))failed=1;}if(failed)InterlockedIncrement(&kind_prior_failed);else InterlockedIncrement(&kind_prior_saved);
}
static int __cdecl trace_kind(void *self,void *resource){InterlockedIncrement(&kind_prior_active);AcquireSRWLockExclusive(&kind_prior_lock);if(resource&&InterlockedCompareExchange(&started,1,0)==0)run_prior_probe();ReleaseSRWLockExclusive(&kind_prior_lock);int status=original_kind(self,resource);InterlockedDecrement(&kind_prior_active);return status;}
static int install_kind_prior_probe(void){
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;
    unsigned char *entry=(unsigned char *)module+0x1615a8;const unsigned char expected[14]={0x48,0x89,0x5c,0x24,0x10,0x48,0x89,0x6c,0x24,0x18,0x56,0x57,0x41,0x56};if(memcmp(entry,expected,14))return 0;
    unsigned char *tr=VirtualAlloc(NULL,28,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!tr)return 0;
    memcpy(tr,entry,14);tr[14]=0xff;tr[15]=0x25;memset(tr+16,0,4);uintptr_t back=(uintptr_t)entry+14;memcpy(tr+20,&back,8);original_kind=(KindFn)tr;
    unsigned char patch[14]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_kind;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;patch[12]=patch[13]=0x90;DWORD old;if(!VirtualProtect(entry,14,PAGE_EXECUTE_READWRITE,&old))return 0;
    memcpy(entry,patch,14);VirtualProtect(entry,14,old,&old);FlushInstructionCache(GetCurrentProcess(),entry,14);return 1;
}
