/* 隔离参考：独立对象直接调用原句子切分函数，记录内部扫描值与外层结果。 */
typedef int (__cdecl *SentenceBreakFn)(void *,const wchar_t *,unsigned);
static SentenceBreakFn original_sentence_break;static volatile LONG sentence_break_started;
/* 词元追踪只在人工样本调用期间、当前线程内生效。 */
typedef unsigned (__cdecl *SentenceTokenFn)(void *,void *,unsigned,void *);
static SentenceTokenFn original_sentence_token;static FILE *sentence_token_file;
static const wchar_t *sentence_token_text;static unsigned sentence_token_length,sentence_token_sample,sentence_token_events;static DWORD sentence_token_thread;static int sentence_token_failed;
static int sentence_special_done,sentence_special_failed;
typedef uintptr_t (__cdecl *SentenceSpecialFn)(const wchar_t *,unsigned,unsigned,void *,void *);
static uint64_t sentence_list_hash(const wchar_t **words,unsigned count){
  uint64_t hash=UINT64_C(14695981039346656037);for(unsigned i=0;i<count;i++){
    const wchar_t *word=words[i];if(!word){sentence_special_failed=1;break;}unsigned j=0;
    do {unsigned code=(unsigned)word[j++];hash=(hash^(code&255u))*UINT64_C(1099511628211);hash=(hash^((code>>8)&255u))*UINT64_C(1099511628211);if(!code)break;}while(j<=256);
    if(j>256)sentence_special_failed=1;
  }return hash;
}
/* 原1ee684只读配置查询的全BMP参考，数据只留隔离缓存，不参与独立运行。 */
static void run_sentence_unicode_probe(HMODULE module,void *config,const char *directory){
  if(!config)return;
  unsigned count=*(unsigned *)((char *)config+8);unsigned char *records=*(unsigned char **)((char *)config+0x10);
  if(count>65536||(count&&!records)){sentence_special_failed=1;return;}
  uint64_t hash=UINT64_C(14695981039346656037);
  for(unsigned index=0;index<count*20;index++)hash=(hash^records[index])*UINT64_C(1099511628211);
  char file[2200];snprintf(file,sizeof(file),"%s\\sentence-unicode-reference.txt",directory);FILE *output=fopen(file,"wb");
  if(!output){sentence_special_failed=1;return;}
  if(fprintf(output,"records=%u hash=%016llx guid=",count,(unsigned long long)hash)<0)sentence_special_failed=1;
  for(unsigned index=0;index<16;index++)if(fprintf(output,"%02x",((unsigned char *)config)[0x20+index])<0)sentence_special_failed=1;
  if(fprintf(output," cases=65536\n")<0)sentence_special_failed=1;
  typedef unsigned(__cdecl *QueryFn)(void *,unsigned,void *);QueryFn query=(QueryFn)((char *)module+0x1ee684);
  for(unsigned code=0;code<65536&&!sentence_special_failed;code++){
    unsigned result[8]={0};unsigned found=query(config,code,result);
    if(found>1){sentence_special_failed=1;break;}
    unsigned value=found?(1u|((result[1]&1u)?2u:0u)):0u;
    if(fputc((int)('0'+value),output)==EOF)sentence_special_failed=1;
  }
  if(fputc('\n',output)==EOF||ferror(output))sentence_special_failed=1;
  if(fclose(output))sentence_special_failed=1;
}
/* 使用真实语言及Unicode配置；仅处理共享生成的人工有界输入。 */
static void run_sentence_abbreviation_probe(HMODULE module,void *input,void *config,const char *directory){
  char filename[2200];snprintf(filename,sizeof(filename),"%s\\sentence-abbreviation-input.txt",directory);FILE *in=fopen(filename,"rb");
  snprintf(filename,sizeof(filename),"%s\\sentence-abbreviation-live-reference.txt",directory);FILE *out=fopen(filename,"wb");
  if(!in||!out){if(in)fclose(in);if(out)fclose(out);sentence_special_failed=1;return;}
  unsigned count=0;if(fscanf(in,"%u\n",&count)!=1||!count||count>200000)sentence_special_failed=1;
  if(!sentence_special_failed&&fprintf(out,"cases=%u\n",count)<0)sentence_special_failed=1;
  typedef unsigned(__cdecl *AbbrFn)(void *,const wchar_t *,unsigned,void *,unsigned char *);
  AbbrFn match=(AbbrFn)((char *)module+0x1b6650);
  for(unsigned index=0;index<count&&!sentence_special_failed;index++){
    char line[2100];wchar_t text[501]={0};if(!fgets(line,sizeof(line),in)){sentence_special_failed=1;break;}
    size_t n=strcspn(line,"\r\n");if(line[n]!='\n'&&line[n]!='\r'){sentence_special_failed=1;break;}line[n]=0;
    unsigned length=0;if(strcmp(line,"-")){
      if(!n||n%4||n/4>500){sentence_special_failed=1;break;}length=(unsigned)(n/4);
      for(unsigned at=0;at<length;at++){
        unsigned code=0;for(unsigned digit=0;digit<4;digit++){
          char c=line[at*4+digit];if(!((c>='0'&&c<='9')||(c>='a'&&c<='f'))){sentence_special_failed=1;break;}
          code=(code<<4)|(unsigned)(c<='9'?c-'0':c-'a'+10);
        }
        if(sentence_special_failed||!code){sentence_special_failed=1;break;}text[at]=(wchar_t)code;
      }
    }
    if(sentence_special_failed)break;
    union {uintptr_t align;unsigned char bytes[0x100];} state;memcpy(state.bytes,input,sizeof(state.bytes));
    unsigned char caps=0;unsigned result=match(state.bytes,text,length,config,&caps);
    if(result>1||caps>1||fprintf(out,"%u %u %u\n",index,result,caps)<0)sentence_special_failed=1;
  }
  if(!sentence_special_failed&&fgetc(in)!=EOF)sentence_special_failed=1;
  if(ferror(in)||ferror(out))sentence_special_failed=1;
  if(fclose(in))sentence_special_failed=1;
  if(fclose(out))sentence_special_failed=1;
}
/* 词内人工批次从相同空状态开始；真实语言和配置保持，不保存模型记录。 */
static void run_sentence_word_probe(void *input,void *config,const char *directory){
  char filename[2200];snprintf(filename,sizeof(filename),"%s\\sentence-word-input.txt",directory);FILE *in=fopen(filename,"rb");
  snprintf(filename,sizeof(filename),"%s\\sentence-word-live-reference.txt",directory);FILE *out=fopen(filename,"wb");
  if(!in||!out){if(in)fclose(in);if(out)fclose(out);sentence_special_failed=1;return;}
  unsigned count=0;if(fscanf(in,"%u\n",&count)!=1||!count||count>200000)sentence_special_failed=1;
  if(!sentence_special_failed&&fprintf(out,"cases=%u\n",count)<0)sentence_special_failed=1;
  for(unsigned index=0;index<count&&!sentence_special_failed;index++){
    char line[2100];wchar_t text[501]={0};if(!fgets(line,sizeof(line),in)){sentence_special_failed=1;break;}
    size_t n=strcspn(line,"\r\n");if(line[n]!='\n'&&line[n]!='\r'){sentence_special_failed=1;break;}line[n]=0;
    unsigned length=0;if(strcmp(line,"-")){
      if(!n||n%4||n/4>500){sentence_special_failed=1;break;}length=(unsigned)(n/4);
      for(unsigned at=0;at<length;at++){
        unsigned code=0;for(unsigned digit=0;digit<4;digit++){
          char c=line[at*4+digit];if(!((c>='0'&&c<='9')||(c>='a'&&c<='f'))){sentence_special_failed=1;break;}
          code=(code<<4)|(unsigned)(c<='9'?c-'0':c-'a'+10);
        }
        if(sentence_special_failed||!code){sentence_special_failed=1;break;}text[at]=(wchar_t)code;
      }
    }
    if(sentence_special_failed)break;
    union {uintptr_t align;unsigned char bytes[0x100];} state,token;memcpy(state.bytes,input,sizeof(state.bytes));memset(&token,0,sizeof(token));
    *(const wchar_t **)state.bytes=text;*(unsigned *)(state.bytes+8)=length;*(unsigned *)(state.bytes+12)=0;*(unsigned *)(state.bytes+16)=0;
    *(unsigned *)(state.bytes+0x74)=0;*(unsigned *)(state.bytes+0x78)=0;
    unsigned status=original_sentence_token(state.bytes,token.bytes,0,config);
    if(fprintf(out,"%u %u %u %u %u %u %u %u %u %u\n",index,status,*(unsigned *)(token.bytes+8),*(unsigned *)(token.bytes+12),*(unsigned *)(token.bytes+16),*(unsigned *)(token.bytes+20),*(unsigned *)(token.bytes+24),*(unsigned *)(state.bytes+16),*(unsigned *)(state.bytes+0x74),*(unsigned *)(state.bytes+0x78))<0)sentence_special_failed=1;
  }
  if(!sentence_special_failed&&fgetc(in)!=EOF)sentence_special_failed=1;
  if(ferror(in)||ferror(out))sentence_special_failed=1;
  if(fclose(in))sentence_special_failed=1;
  if(fclose(out))sentence_special_failed=1;
}
static void run_sentence_special_model_probe(void *input,unsigned token_mode,void *token_config){
  sentence_special_done=1;HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
  void *language=input?*(void **)((char *)input+0x80):NULL;uintptr_t *v=language?*(uintptr_t **)language:NULL;char dir[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",dir,sizeof(dir));
  if(!module||!v||!size||size>=sizeof(dir)){sentence_special_failed=1;return;}
  /* 只记录已存在虚表的模块内方法偏移，不额外调用未知getter，不输出地址。 */
  snprintf(filename,sizeof(filename),"%s\\sentence-language-reference.txt",dir);
  FILE *language_file=fopen(filename,"wb");if(!language_file){sentence_special_failed=1;return;}
  uintptr_t module_start=(uintptr_t)module;
  if(fprintf(language_file,"methods=13 lists=12 brackets=%u phoneConfig=%u\n",*(unsigned *)((char *)input+0x88),token_config?1u:0u)<0)sentence_special_failed=1;
  for(unsigned index=0;index<13;index++){
    if(v[index]<module_start||v[index]-module_start>=0x5b0000){sentence_special_failed=1;break;}
    if(fprintf(language_file,"%u %llx\n",index*8,(unsigned long long)(v[index]-module_start))<0)sentence_special_failed=1;
  }
  /* 前十二项已逐一反汇编确认是返回只读词表结构的leaf getter。 */
  typedef void *(__cdecl *ListGetterFn)(void *);
  for(unsigned index=0;index<12&&!sentence_special_failed;index++){
    void *list=((ListGetterFn)v[index])(language);
    if(!list){sentence_special_failed=1;break;}
    uintptr_t count=*(uintptr_t *)((char *)list+8);const wchar_t **words=*(const wchar_t ***)list;
    if(count>1024||(count&&!words)){sentence_special_failed=1;break;}
    uint64_t hash=sentence_list_hash(words,(unsigned)count);
    if(fprintf(language_file,"list %u %u %016llx\n",index*8,(unsigned)count,(unsigned long long)hash)<0)sentence_special_failed=1;
  }
  if(ferror(language_file))sentence_special_failed=1;
  if(fclose(language_file))sentence_special_failed=1;
  if(sentence_special_failed)return;
  run_sentence_unicode_probe(module,token_config,dir);if(sentence_special_failed)return;
  run_sentence_abbreviation_probe(module,input,token_config,dir);if(sentence_special_failed)return;
  run_sentence_word_probe(input,token_config,dir);if(sentence_special_failed)return;
  typedef void *(__cdecl *GetFn)(void *);void *primary=((GetFn)v[0x58/8])(language),*alternative=((GetFn)v[0x50/8])(language);
  if(!primary||!alternative){sentence_special_failed=1;return;}
  const wchar_t **words=*(const wchar_t ***)primary,**extras=*(const wchar_t ***)alternative;uintptr_t count=*(uintptr_t *)((char *)primary+8),extra_count=*(uintptr_t *)((char *)alternative+8);
  if(!words||!extras||!count||count>1024||!extra_count||extra_count>1024){sentence_special_failed=1;return;}
  uint64_t hash1=sentence_list_hash(words,(unsigned)count),hash2=sentence_list_hash(extras,(unsigned)extra_count);if(sentence_special_failed)return;
  snprintf(filename,sizeof(filename),"%s\\sentence-special-model-reference.txt",dir);FILE *f=fopen(filename,"wb");if(!f){sentence_special_failed=1;return;}
  if(fprintf(f,"entries=%u alternatives=%u hash1=%016llx hash2=%016llx cases=%u\n",(unsigned)count,(unsigned)extra_count,(unsigned long long)hash1,(unsigned long long)hash2,(unsigned)count*5)<0)sentence_special_failed=1;
  snprintf(filename,sizeof(filename),"%s\\sentence-special-token-reference.txt",dir);FILE *tokens=fopen(filename,"wb");if(!tokens){fclose(f);sentence_special_failed=1;return;}
  if(fprintf(tokens,"cases=%u\n",(unsigned)count*5)<0)sentence_special_failed=1;
  SentenceSpecialFn original=(SentenceSpecialFn)((char *)module+0x1b61e4);
  for(unsigned i=0;i<count&&!sentence_special_failed;i++)for(unsigned variant=0;variant<5;variant++){
    wchar_t text[512];unsigned length=0;int supported=1;
    for(const wchar_t *p=words[i];*p;p++){if(*p>127)supported=0;if(length>=250){sentence_special_failed=1;break;}text[length++]=*p;}
    if(variant==1)text[length++]=L'.';
    if(variant==2)text[length++]=L'A';
    if(variant==3)text[length++]=L'_';
    if(variant==4){text[length++]=L'(';for(const wchar_t *p=extras[0];*p;p++){if(*p>127)supported=0;if(length>=500){sentence_special_failed=1;break;}text[length++]=*p;}text[length++]=L')';}
    if(sentence_special_failed)break;
    text[length]=0;long long result=supported?(long long)original(text,length,1,primary,alternative):-1;
    if(result>(long long)length||fprintf(f,"%u %u %lld\n",i,variant,result)<0)sentence_special_failed=1;
    if(!supported){if(fprintf(tokens,"%u %u -1\n",i,variant)<0)sentence_special_failed=1;continue;}
    /* 仅复制隔离探针的已初始化上下文并调用原词元入口；不写入词表或输入文本。 */
    union {uintptr_t align;unsigned char bytes[0x100];} state,token;
    memcpy(state.bytes,input,sizeof(state.bytes));memset(&token,0,sizeof(token));
    *(const wchar_t **)state.bytes=text;*(unsigned *)(state.bytes+8)=length;*(unsigned *)(state.bytes+12)=0;*(unsigned *)(state.bytes+16)=0;
    unsigned status=original_sentence_token(state.bytes,token.bytes,token_mode,token_config);
    if(fprintf(tokens,"%u %u %u %u %u %u %u %u %u\n",i,variant,status,*(unsigned *)(token.bytes+8),*(unsigned *)(token.bytes+12),*(unsigned *)(token.bytes+16),*(unsigned *)(token.bytes+20),*(unsigned *)(token.bytes+24),*(unsigned *)(state.bytes+16))<0)sentence_special_failed=1;
  }
  if(ferror(f)||ferror(tokens))sentence_special_failed=1;
  if(fclose(f))sentence_special_failed=1;
  if(fclose(tokens))sentence_special_failed=1;
}
static unsigned __cdecl trace_sentence_token(void *input,void *output,unsigned mode,void *config){
  unsigned before=*(unsigned *)((char *)input+0x0c),available=*(unsigned *)((char *)input+8);const wchar_t *view=*(const wchar_t **)input;
  if(sentence_token_file&&GetCurrentThreadId()==sentence_token_thread&&!sentence_special_done)run_sentence_special_model_probe(input,mode,config);
  unsigned status=original_sentence_token(input,output,mode,config);
  if(sentence_token_file&&GetCurrentThreadId()==sentence_token_thread){
    uintptr_t base=(uintptr_t)sentence_token_text,pos=(uintptr_t)view;unsigned offset=0;
    if(pos<base||(pos-base)%sizeof(wchar_t)||(pos-base)/sizeof(wchar_t)>sentence_token_length)sentence_token_failed=1;
    else {offset=(unsigned)((pos-base)/sizeof(wchar_t));if(available>sentence_token_length-offset)sentence_token_failed=1;}
    if(fprintf(sentence_token_file,"token %u %u %u %u %u %u %u %u %u %u %u %u %u\n",sentence_token_sample,sentence_token_events++,offset,available,before,mode,status,
      *(unsigned *)((char *)output+8),*(unsigned *)((char *)output+12),*(unsigned *)((char *)output+16),*(unsigned *)((char *)output+20),*(unsigned *)((char *)output+24),*(unsigned *)((char *)input+16))<0)sentence_token_failed=1;
  }
  return status;
}
static int install_sentence_token_trace(HMODULE module){
  unsigned char *entry=(unsigned char *)module+0x1b7018;const unsigned char expected[14]={0x48,0x89,0x5c,0x24,0x18,0x55,0x56,0x57,0x41,0x54,0x41,0x55,0x41,0x56};
  if(memcmp(entry,expected,14))return 0;
  unsigned char *tr=VirtualAlloc(NULL,28,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!tr)return 0;
  memcpy(tr,entry,14);tr[14]=0xff;tr[15]=0x25;memset(tr+16,0,4);uintptr_t back=(uintptr_t)entry+14;memcpy(tr+20,&back,8);original_sentence_token=(SentenceTokenFn)tr;
  unsigned char patch[14]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_sentence_token;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;patch[12]=patch[13]=0x90;DWORD old;
  if(!VirtualProtect(entry,14,PAGE_EXECUTE_READWRITE,&old))return 0;
  memcpy(entry,patch,14);VirtualProtect(entry,14,old,&old);FlushInstructionCache(GetCurrentProcess(),entry,14);return 1;
}
static void run_sentence_break_probe(void *self){
  InterlockedIncrement(&sentence_break_calls);int failed=!self;char dir[2048],input[2200],output[2200];
  DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",dir,sizeof(dir));if(!size||size>=sizeof(dir))failed=1;
  HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)failed=1;
  FILE *in=NULL,*out=NULL;if(!failed){snprintf(input,sizeof(input),"%s\\sentence-break-input.txt",dir);snprintf(output,sizeof(output),"%s\\sentence-break-reference.txt",dir);in=fopen(input,"rb");out=fopen(output,"wb");
    snprintf(output,sizeof(output),"%s\\sentence-token-reference.txt",dir);sentence_token_file=fopen(output,"wb");if(!in||!out||!sentence_token_file)failed=1;}
  union {uintptr_t align;unsigned char bytes[0x30];} fake;memset(&fake,0,sizeof(fake));
  if(!failed){memcpy(fake.bytes,self,sizeof(fake.bytes));*(void **)(fake.bytes+0x28)=NULL;typedef int (__cdecl *InitFn)(void *,void *);
    if(((InitFn)((char *)module+0x148520))(fake.bytes,*(void **)((char *)self+8))!=0||!*(void **)(fake.bytes+0x28))failed=1;}
  unsigned count=0;if(!failed&&(fscanf(in,"%u\n",&count)!=1||!count||count>180000))failed=1;
  if(!failed&&(fprintf(out,"cases=%u\n",count)<0||fprintf(sentence_token_file,"cases=%u\n",count)<0))failed=1;
  for(unsigned index=0;index<count&&!failed;index++){
    char line[2100];wchar_t text[500];if(!fgets(line,sizeof(line),in)){failed=1;break;}size_t n=strcspn(line,"\r\n");
    if(line[n]!='\n'&&line[n]!='\r'){failed=1;break;}line[n]=0;unsigned length=0;
    if(strcmp(line,"-")){if(!n||n%4||n/4>499){failed=1;break;}length=(unsigned)(n/4);for(unsigned i=0;i<length;i++){
      unsigned code=0;for(unsigned j=0;j<4;j++){char c=line[i*4+j];if(!((c>='0'&&c<='9')||(c>='a'&&c<='f'))){failed=1;break;}code=(code<<4)|(unsigned)(c<='9'?c-'0':c-'a'+10);}if(failed||!code){failed=1;break;}text[i]=(wchar_t)code;
    }}
    if(failed)break;
    text[length]=0;sentence_token_text=text;sentence_token_length=length;sentence_token_sample=index;sentence_token_events=0;sentence_token_thread=GetCurrentThreadId();
    if(fprintf(sentence_token_file,"sample %u\n",index)<0)failed=1;
    int status=original_sentence_break(fake.bytes,text,length);sentence_token_thread=0;
    if(fprintf(sentence_token_file,"end %u %u\n",index,sentence_token_events)<0||sentence_token_failed)failed=1;
    char *state=*(char **)(fake.bytes+0x28);
    if(fprintf(out,"%u %d %u %u %u %u %u\n",index,status,*(unsigned *)(fake.bytes+0x20),*(unsigned *)(fake.bytes+0x24),*(unsigned *)(state+0x2ec),*(unsigned *)(state+0x310),*(unsigned *)(state+0x314))<0)failed=1;
  }
  if(in){if(!failed&&fgetc(in)!=EOF)failed=1;if(ferror(in))failed=1;if(fclose(in))failed=1;}
  if(out){if(ferror(out))failed=1;if(fclose(out))failed=1;}
  if(sentence_token_file){if(ferror(sentence_token_file))failed=1;if(fclose(sentence_token_file))failed=1;sentence_token_file=NULL;}
  if(!sentence_special_done||sentence_special_failed)failed=1;
  if(failed)InterlockedIncrement(&sentence_break_failed);else InterlockedIncrement(&sentence_break_saved);
}
static int __cdecl trace_sentence_break(void *self,const wchar_t *text,unsigned length){
  InterlockedIncrement(&sentence_break_active);AcquireSRWLockExclusive(&sentence_break_lock);
  if(InterlockedCompareExchange(&sentence_break_started,1,0)==0)run_sentence_break_probe(self);
  ReleaseSRWLockExclusive(&sentence_break_lock);int status=original_sentence_break(self,text,length);InterlockedDecrement(&sentence_break_active);return status;
}
static int install_sentence_break_probe(void){
  HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module||!install_sentence_token_trace(module))return 0;unsigned char *entry=(unsigned char *)module+0x148680;
  const unsigned char expected[15]={0x48,0x89,0x5c,0x24,0x08,0x48,0x89,0x6c,0x24,0x10,0x48,0x89,0x74,0x24,0x18};if(memcmp(entry,expected,15))return 0;
  unsigned char *tr=VirtualAlloc(NULL,29,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!tr)return 0;memcpy(tr,entry,15);tr[15]=0xff;tr[16]=0x25;memset(tr+17,0,4);uintptr_t back=(uintptr_t)entry+15;memcpy(tr+21,&back,8);original_sentence_break=(SentenceBreakFn)tr;
  unsigned char patch[15]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_sentence_break;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;patch[12]=patch[13]=patch[14]=0x90;DWORD old;if(!VirtualProtect(entry,15,PAGE_EXECUTE_READWRITE,&old))return 0;
  memcpy(entry,patch,15);VirtualProtect(entry,15,old,&old);FlushInstructionCache(GetCurrentProcess(),entry,15);return 1;
}
