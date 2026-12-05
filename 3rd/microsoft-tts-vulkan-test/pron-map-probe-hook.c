/* 隔离参考：在原已初始化的中文转换对象上直接测试字节映射，不保存资源副本。 */
typedef unsigned (__cdecl *PronMapConvertFn)(void *,void *);
#ifdef AASC_CROSS_PRON_MAP
#define PRON_MAP_SOURCE_LANGUAGE 1033
#define PRON_MAP_CASE_COUNT 3336
typedef unsigned (__cdecl *PronMapDirectFn)(void *,const wchar_t *,unsigned short,wchar_t *,unsigned,unsigned short);
#else
#define PRON_MAP_SOURCE_LANGUAGE 2052
#define PRON_MAP_CASE_COUNT 1025
typedef unsigned (__cdecl *PronMapDirectFn)(void *,const wchar_t *,wchar_t *,unsigned);
#endif
static PronMapConvertFn original_pron_map_convert;
static int write_pron_codes(FILE *file,const wchar_t *codes){
  unsigned length=0;if(codes)while(length<4096&&codes[length])length++;
  if(length>=4096||fprintf(file,"%u ",length)<0)return 0;
  if(!length)return fprintf(file,"-\n")>=0;
  for(unsigned i=0;i<length;i++)if(fprintf(file,"%04x",(unsigned)codes[i])<0)return 0;
  return fprintf(file,"\n")>=0;
}
static unsigned __cdecl trace_pron_map_convert(void *self,void *word){
  InterlockedIncrement(&pron_map_active);
  uintptr_t *candidate_v=word?*(uintptr_t **)word:NULL;
  if(!self||!word||!candidate_v||*(unsigned *)((char *)word+0xb8)!=0||*(unsigned short *)((char *)self+8)!=2052||
    ((unsigned short (__cdecl *)(void *))candidate_v[0x38/8])(word)!=PRON_MAP_SOURCE_LANGUAGE||InterlockedCompareExchange(&pron_map_started,1,0)!=0){
    unsigned result=original_pron_map_convert(self,word);InterlockedDecrement(&pron_map_active);return result;
  }
  InterlockedIncrement(&pron_map_calls);
  char dir[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",dir,sizeof(dir));FILE *file=NULL;
  uintptr_t *word_v=*(uintptr_t **)word,*map_v=*(uintptr_t **)self;HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");
  const wchar_t *source=((const wchar_t *(__cdecl *)(void *))word_v[0xf0/8])(word);unsigned length=0;
  if(source)while(length<385&&source[length])length++;
#ifdef AASC_CROSS_PRON_MAP
  uintptr_t direct_address=map_v[0x40/8],expected_address=(uintptr_t)module+0xd9220;
#else
  uintptr_t direct_address=map_v[0x38/8],expected_address=(uintptr_t)module+0xd8d10;
#endif
  if(size&&size<sizeof(dir)&&module&&direct_address==expected_address&&length&&length<=384&&source[0]&&source[0]<=255){
    snprintf(filename,sizeof(filename),"%s\\pron-map-reference.txt",dir);file=fopen(filename,"wb");
  }
  if(file){
    int failed=fprintf(file,"source ")<0||!write_pron_codes(file,source)||fprintf(file,"cases=%u\n",PRON_MAP_CASE_COUNT)<0;
    PronMapDirectFn direct=(PronMapDirectFn)direct_address;
    for(unsigned i=0;i<PRON_MAP_CASE_COUNT&&!failed;i++){
      wchar_t input[386]={0},output[386]={0};unsigned count=0,capacity=385;
      if(i<1020){unsigned code=i/4+1,variant=i%4;input[0]=(wchar_t)(variant==2?1:code);count=1;
        if(variant){input[1]=(wchar_t)(variant==1?code:variant==2?code:1);count=2;capacity=variant==1?2:variant==2?1:3;}}
      else if(i==1020){input[0]=source[0];count=1;}
      else if(i==1021||i==1022){count=i==1021?384:385;for(unsigned j=0;j<count;j++)input[j]=source[0];}
      else if(i==1023){count=0;}
      else if(i==1024){input[0]=source[0];count=1;capacity=0;}
      else if(i<3329){unsigned pair=i-1025;input[0]=(wchar_t)(pair/48+1);input[1]=(wchar_t)(pair%48+1);count=2;}
      else {unsigned edge=i-3329;count=edge==0?1:edge==1||edge==2||edge==3||edge==5?385:edge==4?384:3;
        capacity=edge==0||edge==3||edge==4||edge==5?1:edge==6?2:0;
        for(unsigned j=0;j<count;j++)input[j]=(wchar_t)(edge==0||edge==2||edge==3?255:1);
        if(edge==6)input[1]=255;}
      input[count]=0;
#ifdef AASC_CROSS_PRON_MAP
      unsigned status=direct(self,input,1033,output,capacity,2052);
#else
      unsigned status=direct(self,input,output,capacity);
#endif
      if(fprintf(file,"case %u %u ",i,status)<0||!write_pron_codes(file,output))failed=1;
    }
    unsigned result=original_pron_map_convert(self,word);
    const wchar_t *target=((const wchar_t *(__cdecl *)(void *))word_v[0xf0/8])(word);
    if(fprintf(file,"target ")<0||!write_pron_codes(file,target)||fprintf(file,"end=%u\n",PRON_MAP_CASE_COUNT)<0||ferror(file))failed=1;
    if(fclose(file))failed=1;
    if(failed)InterlockedIncrement(&pron_map_failed);else InterlockedIncrement(&pron_map_saved);
    InterlockedDecrement(&pron_map_active);return result;
  }
  InterlockedIncrement(&pron_map_failed);unsigned result=original_pron_map_convert(self,word);
  InterlockedDecrement(&pron_map_active);return result;
}
static int install_pron_map_probe(void){
  HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module)return 0;
  unsigned char *entry=(unsigned char *)module+0xd90a0;const unsigned char expected[12]={0x48,0x89,0x5c,0x24,0x18,0x55,0x56,0x57,0x41,0x56,0x41,0x57};
  if(memcmp(entry,expected,12))return 0;
  unsigned char *tr=VirtualAlloc(NULL,26,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!tr)return 0;
  memcpy(tr,entry,12);tr[12]=0xff;tr[13]=0x25;memset(tr+14,0,4);uintptr_t back=(uintptr_t)entry+12;memcpy(tr+18,&back,8);original_pron_map_convert=(PronMapConvertFn)tr;
  unsigned char patch[12]={0x48,0xb8};uintptr_t target=(uintptr_t)trace_pron_map_convert;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;DWORD old;
  if(!VirtualProtect(entry,12,PAGE_EXECUTE_READWRITE,&old))return 0;
  memcpy(entry,patch,12);VirtualProtect(entry,12,old,&old);FlushInstructionCache(GetCurrentProcess(),entry,12);return 1;
}
