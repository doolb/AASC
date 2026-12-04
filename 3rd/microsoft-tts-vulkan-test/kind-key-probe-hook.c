/* 在隔离Wine中用原键及人工变体直接调用12e48c，不改变合成链。 */
typedef int (__cdecl *KindKeyFn)(void *,void *);typedef int (__cdecl *KindLookupFn)(void *,const wchar_t *,int *);
static KindKeyFn original_kind_key;static volatile LONG kind_key_started;
static void run_kind_key_probe(void *resource){
    InterlockedIncrement(&kind_key_calls);int failed=!resource;unsigned count=0,size=0,mode=0;unsigned char *data=NULL,*allocated=NULL;
    char dir[2048],filename[2200];DWORD length=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",dir,sizeof(dir));if(!length||length>=sizeof(dir))failed=1;
#ifdef AASC_KIND_KEY_EN
    void *view[2]={0};char source[2048];unsigned long long offset=0,bytes=0;
    FILE *metadata=NULL,*model=NULL;
    if(!failed){snprintf(filename,sizeof(filename),"%s\\kind-key-en-location.txt",dir);metadata=fopen(filename,"rb");if(!metadata)failed=1;}
    if(metadata){
        if(!fgets(source,sizeof(source),metadata)||fscanf(metadata,"%llu %llu",&offset,&bytes)!=2)failed=1;
        size_t n=strcspn(source,"\r\n");if(!n||source[n]==0)failed=1;else source[n]=0;
        if(fclose(metadata))failed=1;
    }
    if(!failed&&(bytes<20||bytes>4*1024*1024||offset>128*1024*1024))failed=1;
    if(!failed){model=fopen(source,"rb");allocated=malloc((size_t)bytes);if(!model||!allocated)failed=1;}
    if(model){if(!failed&&(_fseeki64(model,(__int64)offset,SEEK_SET)||fread(allocated,1,(size_t)bytes,model)!=(size_t)bytes))failed=1;if(fclose(model))failed=1;}
    if(!failed){unsigned index=*(unsigned *)(allocated+16);if(*(unsigned *)allocated!=bytes||index>bytes)failed=1;else {view[0]=allocated;view[1]=allocated+index;resource=view;mode=1;}}
#endif
    if(!failed){data=*(unsigned char **)resource;if(!data)failed=1;else {size=*(unsigned *)data;count=*(unsigned *)(data+8);if(size<20||size>4*1024*1024||!count||count>1024)failed=1;}}
    FILE *f=NULL;if(!failed){snprintf(filename,sizeof(filename),"%s\\kind-key-probe.txt",dir);f=fopen(filename,"wb");if(!f)failed=1;}
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)failed=1;
    if(f&&!failed){
        unsigned offset=*(unsigned *)(data+16);if(offset>size||count>(size-offset)/16)failed=1;
        if(fprintf(f,"mode=%u size=%u keys=%u cases=%u\n",mode,size,count,count*3+2)<0)failed=1;
        KindLookupFn lookup=(KindLookupFn)((char *)module+0x12e48c);
        for(unsigned sample=0;sample<count*3+2&&!failed;sample++){
            wchar_t text[515];unsigned len=0;
            if(sample<count*3){
                unsigned key=sample/3,variant=sample%3,entry=offset+key*16,keyoff=*(unsigned *)(data+entry+4);
                if(keyoff>size-2){failed=1;break;}len=*(unsigned short *)(data+keyoff);
                if(!len||len>512||len>(size-keyoff-2)/2){failed=1;break;}
                memcpy(text,data+keyoff+2,len*2);if(variant==1)text[len++]=L'x';if(variant==2)len--;
            }else if(sample==count*3+1)text[len++]=(wchar_t)0xffff;
            text[len]=0;int index=-1,status=lookup(resource,text,&index);
            if(fprintf(f,"%u %d %d\n",sample,status,index)<0)failed=1;
        }
    }
    if(f){if(ferror(f))failed=1;if(fclose(f))failed=1;}
    free(allocated);if(failed)InterlockedIncrement(&kind_key_failed);else InterlockedIncrement(&kind_key_saved);
}
static int __cdecl trace_kind_key(void *self,void *resource){
    InterlockedIncrement(&kind_key_active);AcquireSRWLockExclusive(&kind_key_lock);
    if(resource&&InterlockedCompareExchange(&kind_key_started,1,0)==0)run_kind_key_probe(resource);
    ReleaseSRWLockExclusive(&kind_key_lock);int status=original_kind_key(self,resource);InterlockedDecrement(&kind_key_active);return status;
}
static int install_kind_key_probe(void){
    HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;
    unsigned char *entry=(unsigned char *)module+0x1615a8;const unsigned char expected[14]={0x48,0x89,0x5c,0x24,0x10,0x48,0x89,0x6c,0x24,0x18,0x56,0x57,0x41,0x56};if(memcmp(entry,expected,14))return 0;
    unsigned char *tr=VirtualAlloc(NULL,28,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!tr)return 0;
    memcpy(tr,entry,14);tr[14]=0xff;tr[15]=0x25;memset(tr+16,0,4);uintptr_t back=(uintptr_t)entry+14;memcpy(tr+20,&back,8);original_kind_key=(KindKeyFn)tr;
    unsigned char patch[14]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_kind_key;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;patch[12]=patch[13]=0x90;DWORD old;if(!VirtualProtect(entry,14,PAGE_EXECUTE_READWRITE,&old))return 0;
    memcpy(entry,patch,14);VirtualProtect(entry,14,old,&old);FlushInstructionCache(GetCurrentProcess(),entry,14);return 1;
}
