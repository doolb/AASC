/* 仅隔离真实调用：记录生产器实际路径和DOM文本游标，不输出地址或文本。 */
typedef int(__cdecl *SentenceProducerFn)(void *,void *);
static SentenceProducerFn original_sentence_producer;
static int record_sentence_producer_interface(void *self,const char *directory,LONG number){
 char *object=(char *)self;void *old=object?*(void **)(object+0x68):NULL;uintptr_t *methods=old?*(uintptr_t **)old:NULL;
 HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module||(old&&!methods))return 0;
 char filename[2200];snprintf(filename,sizeof(filename),"%s\\sentence-producer-interface-%ld.txt",directory,(long)number);FILE *file=fopen(filename,"wb");if(!file)return 0;
 int valid=fprintf(file,"methods=%u\n",old?7u:0u)>=0;uintptr_t base=(uintptr_t)module;
 for(unsigned index=0;old&&index<7&&valid;index++){
  if(methods[index]<base||methods[index]-base>=0x5b0000){valid=0;break;}
  if(fprintf(file,"%u %llx\n",index*8,(unsigned long long)(methods[index]-base))<0)valid=0;
 }
 if(ferror(file))valid=0;
 if(fclose(file))valid=0;
 return valid;
}
typedef struct {unsigned old_interface,alternate,kind,length,offset,break_flag;void *node;} SentenceProducerState;
typedef struct {FILE *file;void *positions[1024];unsigned count;} SentenceProducerNodes;
static int start_sentence_producer_nodes(void *self,const char *directory,LONG number,SentenceProducerNodes *out){
 char filename[2200];snprintf(filename,sizeof(filename),"%s\\sentence-producer-nodes-%ld.txt",directory,(long)number);
 out->file=fopen(filename,"wb");out->count=0;if(!out->file)return 0;
 if(fprintf(out->file,"version=1\n")<0)return 0;
 char *node=self?*(char **)((char *)self+0x38):NULL;
 while(node){
  if(out->count>=1024)return 0;
  for(unsigned at=0;at<out->count;at++)if(out->positions[at]==node)return 0;
  unsigned index=out->count++;out->positions[index]=node;
  unsigned kind=*(unsigned *)node,length=*(unsigned *)(node+0xc4),attribute=0;int textual=kind==0||kind==4||kind==9;
  if(kind>64||length>65536)return 0;
  if(textual){
   void *attributes=*(void **)(node+0x50);const wchar_t *name=attributes?*(const wchar_t **)attributes:NULL;
   if(name){if(!wcscmp(name,L"address"))attribute=1;else if(!wcscmp(name,L"name"))attribute=2;else if(!wcscmp(name,L"media"))attribute=3;}
  }
  if(fprintf(out->file,"node %u %u %u %u ",index,kind,length,attribute)<0)return 0;
  if(textual&&length){
   const wchar_t *text=*(const wchar_t **)(node+0xb8);if(!text)return 0;
   for(unsigned at=0;at<length;at++)if(!text[at]||fprintf(out->file,"%04x",(unsigned)text[at])<0)return 0;
  }else if(fputc('-',out->file)==EOF)return 0;
  if(fputc('\n',out->file)==EOF)return 0;
  node=*(char **)(node+0xd8);
 }
 return 1;
}
static int finish_sentence_producer_nodes(SentenceProducerNodes *state,void *after){
 int index=after?-2:-1;
 for(unsigned at=0;at<state->count;at++)if(state->positions[at]==after){index=(int)at;break;}
 int valid=index>=-1&&state->file;
 if(state->file){
  if(fprintf(state->file,"after=%d complete=%u\n",index,state->count)<0||ferror(state->file))valid=0;
  if(fclose(state->file))valid=0;
 }
 return valid;
}
static int read_sentence_producer_state(void *self,SentenceProducerState *out){
 if(!self)return 0;
 char *object=(char *)self,*node=*(char **)(object+0x38);const wchar_t *cursor=*(const wchar_t **)(object+0x58);
 out->old_interface=*(void **)(object+0x68)?1u:0u;out->alternate=*(void **)(object+0x88)?1u:0u;
 out->kind=node?*(unsigned *)node:UINT32_MAX;out->length=0;out->offset=0;out->break_flag=*(unsigned *)(object+0x60);out->node=node;
 if(out->break_flag>1)return 0;
 if(!node)return cursor==NULL;
 if(out->kind>64)return 0;
 const wchar_t *text=*(const wchar_t **)(node+0xb8);unsigned length=*(unsigned *)(node+0xc4);out->length=length;
 if(length>65536)return 0;
 if(!text)return !cursor&&!length;
 uintptr_t base=(uintptr_t)text,position=(uintptr_t)cursor;
 if(!cursor||position<base||(position-base)%2||(position-base)/2>length)return 0;
 out->offset=(unsigned)((position-base)/2);return 1;
}
static int __cdecl trace_sentence_producer(void *self,void *output){
 InterlockedIncrement(&sentence_producer_active);LONG number=InterlockedIncrement(&sentence_producer_calls);
 SentenceProducerState before={0},after={0};int failed=!read_sentence_producer_state(self,&before);
 char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
 SentenceProducerNodes nodes={0};if(!size||size>=sizeof(directory)||!start_sentence_producer_nodes(self,directory,number,&nodes))failed=1;
 if(!failed&&!record_sentence_producer_interface(self,directory,number))failed=1;
 int status=original_sentence_producer(self,output);
 if(!read_sentence_producer_state(self,&after))failed=1;
 if(!finish_sentence_producer_nodes(&nodes,after.node))failed=1;
 FILE *file=NULL;if(!failed&&size&&size<sizeof(directory)){
  snprintf(filename,sizeof(filename),"%s\\sentence-producer-%ld.txt",directory,(long)number);file=fopen(filename,"wb");
 }if(!file)failed=1;
 if(file){
  if(fprintf(file,"call=%ld status=%d output=%u afterSame=%u\n",(long)number,status,output?1u:0u,before.node==after.node?1u:0u)<0)failed=1;
  SentenceProducerState *states[2]={&before,&after};
  for(unsigned phase=0;phase<2;phase++){
   SentenceProducerState *state=states[phase];
   if(fprintf(file,"%u %u %u %u %u %u %u\n",phase,state->old_interface,state->alternate,state->kind,state->length,state->offset,state->break_flag)<0)failed=1;
  }
  if(fprintf(file,"complete=1\n")<0||ferror(file))failed=1;
  if(fclose(file))failed=1;
 }
 if(failed)InterlockedIncrement(&sentence_producer_failed);else InterlockedIncrement(&sentence_producer_saved);
 InterlockedDecrement(&sentence_producer_active);return status;
}
static int install_sentence_producer_trace(void){
 HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;
 unsigned char *entry=(unsigned char *)module+0xd7d40;const unsigned char expected[14]={0x48,0x89,0x5c,0x24,0x18,0x55,0x56,0x57,0x41,0x54,0x41,0x55,0x41,0x56};
 if(memcmp(entry,expected,14))return 0;
 unsigned char *tr=VirtualAlloc(NULL,28,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!tr)return 0;
 memcpy(tr,entry,14);tr[14]=0xff;tr[15]=0x25;memset(tr+16,0,4);uintptr_t back=(uintptr_t)entry+14;memcpy(tr+20,&back,8);original_sentence_producer=(SentenceProducerFn)tr;
 unsigned char patch[14]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_sentence_producer;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;patch[12]=patch[13]=0x90;DWORD old;
 if(!VirtualProtect(entry,14,PAGE_EXECUTE_READWRITE,&old))return 0;
 memcpy(entry,patch,14);VirtualProtect(entry,14,old,&old);FlushInstructionCache(GetCurrentProcess(),entry,14);return 1;
}
