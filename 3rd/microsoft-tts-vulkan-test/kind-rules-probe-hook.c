typedef int (__cdecl *KindFn)(void *,void *);static KindFn original_kind;static volatile LONG started;
typedef int (__cdecl *RuleFn)(void *,void *,void *,int);
typedef int (__cdecl *RuleValueFn)(void *,int,void *,int,void *);
typedef struct {unsigned type,pad;uintptr_t value;uintptr_t extra;} RuleSlot;
typedef struct {void **vtable;RuleSlot properties[20];wchar_t strings[20][514];} RuleProvider;
static int __cdecl rule_property(RuleProvider *self,int index,RuleSlot *out){if(!self||index<0||index>=20||!out)return -1;*out=self->properties[index];return 0;}
static void run_rules(void *resource){
 InterlockedIncrement(&kind_rules_calls);int failed=!resource;unsigned mode=0;unsigned char *allocated=NULL;char dir[2048],name[2200];DWORD n=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",dir,sizeof(dir));if(!n||n>=sizeof(dir))failed=1;
#ifdef AASC_KIND_RULES_EN
 void *view[3]={0};char source[2048];unsigned long long offset=0,bytes=0;FILE *metadata=NULL,*model=NULL;
 if(!failed){snprintf(name,sizeof(name),"%s\\kind-key-en-location.txt",dir);metadata=fopen(name,"rb");if(!metadata)failed=1;}
 if(metadata){
   if(!fgets(source,sizeof(source),metadata)||fscanf(metadata,"%llu %llu",&offset,&bytes)!=2)failed=1;
   size_t z=strcspn(source,"\r\n");if(!z||source[z]==0)failed=1;else source[z]=0;if(fclose(metadata))failed=1;
 }
 if(!failed&&(bytes<20||bytes>4194304||offset>128*1024*1024))failed=1;
 if(!failed){model=fopen(source,"rb");allocated=malloc((size_t)bytes);if(!model||!allocated)failed=1;}
 if(model){if(!failed&&(_fseeki64(model,(__int64)offset,SEEK_SET)||fread(allocated,1,(size_t)bytes,model)!=(size_t)bytes))failed=1;if(fclose(model))failed=1;}
 if(!failed){unsigned idx=*(unsigned *)(allocated+16);if(*(unsigned *)allocated!=bytes||idx>bytes)failed=1;else {view[0]=allocated;view[1]=allocated+idx;resource=view;mode=1;}}
#endif
 HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");unsigned char *data=resource?*(unsigned char **)resource:NULL;
 unsigned size=data?*(unsigned *)data:0,attrs=data?*(unsigned *)(data+4):0,keys=data?*(unsigned *)(data+8):0,attr_off=data?*(unsigned *)(data+12):0,index_off=data?*(unsigned *)(data+16):0;
 if(!module||!data||size<20||size>4194304||attrs!=20||!keys||keys>1024||attr_off>size||attrs>(size-attr_off)/4||index_off>size||keys>(size-index_off)/16)failed=1;
 FILE *f=NULL;if(!failed){snprintf(name,sizeof(name),"%s\\kind-rules-probe.txt",dir);f=fopen(name,"wb");if(!f)failed=1;}
 RuleProvider *provider=calloc(1,sizeof(*provider));if(!provider)failed=1;void *vtable[2]={0};vtable[1]=(void *)rule_property;if(provider)provider->vtable=vtable;
 RuleFn match=(RuleFn)((char *)module+0x12e6b4);unsigned total=0;
 if(f&&!failed){
  for(unsigned key=0;key<keys;key++)total+=*(unsigned *)(data+index_off+key*16+8)+2;
  if(fprintf(f,"mode=%u size=%u keys=%u cases=%u\n",mode,size,keys,total)<0)failed=1;
  for(unsigned key=0;key<keys&&!failed;key++){
   unsigned entry=index_off+key*16,count=*(unsigned *)(data+entry+8),ruleoff=*(unsigned *)(data+entry+12);
   if(count>1024||ruleoff>size||count>(size-ruleoff)/16){failed=1;break;}
   for(unsigned variant=0;variant<count+2&&!failed;variant++){
    for(unsigned i=0;i<20;i++){unsigned type=*(unsigned *)(data+attr_off+i*4);if(type>1){failed=1;break;}provider->properties[i]=(RuleSlot){type,0,0,0};provider->strings[i][0]=variant==1?L'x':0;provider->strings[i][1]=0;if(type==1)provider->properties[i].value=(uintptr_t)provider->strings[i];else provider->properties[i].value=variant==1?1:0;}
    if(variant>=2&&!failed){
      unsigned row=ruleoff+(variant-2)*16,pc=*(unsigned *)(data+row+8),po=*(unsigned *)(data+row+12);
      if(pc>256||po>size||pc>(size-po)/16){failed=1;break;}
      for(unsigned k=0;k<pc;k++){
        unsigned at=po+k*16,id=*(unsigned *)(data+at),op=*(unsigned *)(data+at+4),type=*(unsigned *)(data+at+8),raw=*(unsigned *)(data+at+12);
        if(id>=20||type!=provider->properties[id].type){failed=1;break;}if(id==19)continue;
        if(type==0)provider->properties[id].value=raw;
        else {if(raw>size-2){failed=1;break;}unsigned len=*(unsigned short *)(data+raw);if(len>512||len>(size-raw-2)/2){failed=1;break;}
          memcpy(provider->strings[id],data+raw+2,len*2);if(op==15)provider->strings[id][len++]=L'x';if(op==20)for(unsigned z=0;z<len;z++)if(provider->strings[id][z]==L'*')provider->strings[id][z]=L'a';provider->strings[id][len]=0;}
      }
    }
    RuleSlot slots[20];for(unsigned i=0;i<19;i++)slots[i]=(RuleSlot){3,0,(uintptr_t)provider,0};slots[19]=(RuleSlot){1,0,(uintptr_t)L"W",0};
    int result=match(resource,slots,data+ruleoff,count);unsigned output[4]={0};
    int status=((RuleValueFn)((char *)module+0x12e4e0))(resource,(int)key,slots,(int)attrs,output);
    if((result<0&&status!=1)||(result>=0&&(status!=0||output[0]!=0))){failed=1;break;}
    if(fprintf(f,"%u %u %d %d %u\n",key,variant,result,status,output[2])<0)failed=1;
   }
  }
 }
 free(provider);
 free(allocated);if(f){if(ferror(f))failed=1;if(fclose(f))failed=1;}if(failed)InterlockedIncrement(&kind_rules_failed);else InterlockedIncrement(&kind_rules_saved);
}
static int __cdecl trace_kind(void *self,void *resource){InterlockedIncrement(&kind_rules_active);AcquireSRWLockExclusive(&kind_rules_lock);if(resource&&InterlockedCompareExchange(&started,1,0)==0)run_rules(resource);ReleaseSRWLockExclusive(&kind_rules_lock);int status=original_kind(self,resource);InterlockedDecrement(&kind_rules_active);return status;}
static int install_kind_rules_probe(void){HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;unsigned char *entry=(unsigned char *)module+0x1615a8;const unsigned char expected[14]={0x48,0x89,0x5c,0x24,0x10,0x48,0x89,0x6c,0x24,0x18,0x56,0x57,0x41,0x56};if(memcmp(entry,expected,14))return 0;unsigned char *tr=VirtualAlloc(NULL,28,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!tr)return 0;memcpy(tr,entry,14);tr[14]=0xff;tr[15]=0x25;memset(tr+16,0,4);uintptr_t back=(uintptr_t)entry+14;memcpy(tr+20,&back,8);original_kind=(KindFn)tr;unsigned char patch[14]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_kind;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;patch[12]=patch[13]=0x90;DWORD old;if(!VirtualProtect(entry,14,PAGE_EXECUTE_READWRITE,&old))return 0;memcpy(entry,patch,14);VirtualProtect(entry,14,old,&old);FlushInstructionCache(GetCurrentProcess(),entry,14);return 1;}
