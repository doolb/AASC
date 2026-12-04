/* 隔离参考：独立对象直接调用原句子切分函数，记录内部扫描值与外层结果。 */
typedef int (__cdecl *SentenceBreakFn)(void *,const wchar_t *,unsigned);
static SentenceBreakFn original_sentence_break;static volatile LONG sentence_break_started;
static void run_sentence_break_probe(void *self){
  InterlockedIncrement(&sentence_break_calls);int failed=!self;char dir[2048],input[2200],output[2200];
  DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",dir,sizeof(dir));if(!size||size>=sizeof(dir))failed=1;
  HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)failed=1;
  FILE *in=NULL,*out=NULL;if(!failed){snprintf(input,sizeof(input),"%s\\sentence-break-input.txt",dir);snprintf(output,sizeof(output),"%s\\sentence-break-reference.txt",dir);in=fopen(input,"rb");out=fopen(output,"wb");if(!in||!out)failed=1;}
  union {uintptr_t align;unsigned char bytes[0x30];} fake;memset(&fake,0,sizeof(fake));
  if(!failed){memcpy(fake.bytes,self,sizeof(fake.bytes));*(void **)(fake.bytes+0x28)=NULL;typedef int (__cdecl *InitFn)(void *,void *);
    if(((InitFn)((char *)module+0x148520))(fake.bytes,*(void **)((char *)self+8))!=0||!*(void **)(fake.bytes+0x28))failed=1;}
  unsigned count=0;if(!failed&&(fscanf(in,"%u\n",&count)!=1||!count||count>20000))failed=1;
  if(!failed&&fprintf(out,"cases=%u\n",count)<0)failed=1;
  for(unsigned index=0;index<count&&!failed;index++){
    char line[2100];wchar_t text[500];if(!fgets(line,sizeof(line),in)){failed=1;break;}size_t n=strcspn(line,"\r\n");
    if(line[n]!='\n'&&line[n]!='\r'){failed=1;break;}line[n]=0;unsigned length=0;
    if(strcmp(line,"-")){if(!n||n%4||n/4>499){failed=1;break;}length=(unsigned)(n/4);for(unsigned i=0;i<length;i++){
      unsigned code=0;for(unsigned j=0;j<4;j++){char c=line[i*4+j];if(!((c>='0'&&c<='9')||(c>='a'&&c<='f'))){failed=1;break;}code=(code<<4)|(unsigned)(c<='9'?c-'0':c-'a'+10);}if(failed||!code){failed=1;break;}text[i]=(wchar_t)code;
    }}
    if(failed)break;
    text[length]=0;int status=original_sentence_break(fake.bytes,text,length);char *state=*(char **)(fake.bytes+0x28);
    if(fprintf(out,"%u %d %u %u %u %u %u\n",index,status,*(unsigned *)(fake.bytes+0x20),*(unsigned *)(fake.bytes+0x24),*(unsigned *)(state+0x2ec),*(unsigned *)(state+0x310),*(unsigned *)(state+0x314))<0)failed=1;
  }
  if(in){if(!failed&&fgetc(in)!=EOF)failed=1;if(ferror(in))failed=1;if(fclose(in))failed=1;}
  if(out){if(ferror(out))failed=1;if(fclose(out))failed=1;}
  if(failed)InterlockedIncrement(&sentence_break_failed);else InterlockedIncrement(&sentence_break_saved);
}
static int __cdecl trace_sentence_break(void *self,const wchar_t *text,unsigned length){
  InterlockedIncrement(&sentence_break_active);AcquireSRWLockExclusive(&sentence_break_lock);
  if(InterlockedCompareExchange(&sentence_break_started,1,0)==0)run_sentence_break_probe(self);
  ReleaseSRWLockExclusive(&sentence_break_lock);int status=original_sentence_break(self,text,length);InterlockedDecrement(&sentence_break_active);return status;
}
static int install_sentence_break_probe(void){
  HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;unsigned char *entry=(unsigned char *)module+0x148680;
  const unsigned char expected[15]={0x48,0x89,0x5c,0x24,0x08,0x48,0x89,0x6c,0x24,0x10,0x48,0x89,0x74,0x24,0x18};if(memcmp(entry,expected,15))return 0;
  unsigned char *tr=VirtualAlloc(NULL,29,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!tr)return 0;memcpy(tr,entry,15);tr[15]=0xff;tr[16]=0x25;memset(tr+17,0,4);uintptr_t back=(uintptr_t)entry+15;memcpy(tr+21,&back,8);original_sentence_break=(SentenceBreakFn)tr;
  unsigned char patch[15]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_sentence_break;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;patch[12]=patch[13]=patch[14]=0x90;DWORD old;if(!VirtualProtect(entry,15,PAGE_EXECUTE_READWRITE,&old))return 0;
  memcpy(entry,patch,15);VirtualProtect(entry,15,old,&old);FlushInstructionCache(GetCurrentProcess(),entry,15);return 1;
}
