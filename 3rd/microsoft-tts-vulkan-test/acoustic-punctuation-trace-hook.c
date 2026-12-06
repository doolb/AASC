/* 隔离参考：声学标点有序表及连续标点消费；不输出地址，不改变原函数调用次数。 */
typedef int(__cdecl *AcousticMapFn)(void *,void *);
typedef int(__cdecl *AcousticGroupFn)(void *,void **,void *);
static AcousticMapFn original_acoustic_map;
static AcousticGroupFn original_acoustic_group;
static int acoustic_write_hex(FILE *file,const wchar_t *text){
 if(!text||!*text)return fputc('-',file)!=EOF;
 unsigned length=0;while(length<1025&&text[length])length++;
 if(length>1024)return 0;
 for(unsigned at=0;at<length;at++)if(fprintf(file,"%04x",(unsigned)text[at])<0)return 0;
 return 1;
}
static FILE *acoustic_reference_file(const char *prefix,LONG number){
 char directory[2048],filename[2200];DWORD size=GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR",directory,sizeof(directory));
 if(!size||size>=sizeof(directory))return NULL;
 snprintf(filename,sizeof(filename),"%s\\%s-%ld.txt",directory,prefix,(long)number);return fopen(filename,"wb");
}
static int acoustic_write_phones(void *self,LONG number){
 FILE *file=acoustic_reference_file("acoustic-phones",number);if(!file)return 0;
 char *owner=(char *)self;uintptr_t first=*(uintptr_t *)(owner+0x58),end=*(uintptr_t *)(owner+0x60);int valid=1;unsigned count=0;
 if(end<first||(end-first)%0x30||(end-first)/0x30>1024)valid=0;else count=(unsigned)((end-first)/0x30);
 if(fprintf(file,"count=%u\n",count)<0)valid=0;
 for(unsigned at=0;at<count&&valid;at++){
  char *entry=(char *)(first+at*0x30);
  if(fprintf(file,"%u %d ",at,*(int *)(entry+0x28))<0||!acoustic_write_hex(file,*(const wchar_t **)(entry+8))||fputc('\n',file)==EOF)valid=0;
 }
 if(fprintf(file,"complete=%u\n",count)<0||ferror(file))valid=0;
 if(fclose(file))valid=0;
 return valid;
}
static int __cdecl trace_acoustic_map(void *self,void *record){
 InterlockedIncrement(&acoustic_punctuation_active);AcquireSRWLockExclusive(&acoustic_punctuation_lock);
 LONG number=InterlockedIncrement(&acoustic_punctuation_calls);int failed=!self||!record;
 int status=original_acoustic_map(self,record);if(self&&!acoustic_write_phones(self,number))failed=1;FILE *file=acoustic_reference_file("acoustic-punctuation",number);if(!file)failed=1;
 if(file&&!failed){
  char *owner=(char *)self,*value=(char *)record;uintptr_t first=*(uintptr_t *)(owner+0x70),end=*(uintptr_t *)(owner+0x78);
  unsigned count=0;
  if(end<first||(end-first)%0x58||(end-first)/0x58>1024)failed=1;else count=(unsigned)((end-first)/0x58);
  if(fprintf(file,"status=%d count=%u priority=%d\n",status,count,*(int *)(value+0x50))<0)failed=1;
  if(!acoustic_write_hex(file,*(const wchar_t **)(value+8))||fputc(' ',file)==EOF||!acoustic_write_hex(file,*(const wchar_t **)(value+0x30))||fputc('\n',file)==EOF)failed=1;
  for(unsigned at=0;at<count&&!failed;at++){
   char *entry=(char *)(first+at*0x58);
   if(fprintf(file,"%u %d ",at,*(int *)(entry+0x50))<0||!acoustic_write_hex(file,*(const wchar_t **)(entry+8))||fputc(' ',file)==EOF||!acoustic_write_hex(file,*(const wchar_t **)(entry+0x30))||fputc('\n',file)==EOF)failed=1;
  }
  if(fprintf(file,"complete=%u\n",count)<0)failed=1;
 }
 if(file){if(ferror(file))failed=1;if(fclose(file))failed=1;}
 if(failed)InterlockedIncrement(&acoustic_punctuation_failed);else InterlockedIncrement(&acoustic_punctuation_saved);
 ReleaseSRWLockExclusive(&acoustic_punctuation_lock);InterlockedDecrement(&acoustic_punctuation_active);return status;
}
static void *next_acoustic_reference_word(void *value){
 if(!value||!*(void **)((char *)value+0x28))return NULL;
 uintptr_t *node=*(uintptr_t **)((char *)value+0x30),*next=node?(uintptr_t *)node[0]:NULL;
 return next?(void *)next[2]:NULL;
}
static int __cdecl trace_acoustic_group(void *self,void **current,void *output){
 InterlockedIncrement(&acoustic_group_active);AcquireSRWLockExclusive(&acoustic_group_lock);
 LONG number=InterlockedIncrement(&acoustic_group_calls);int failed=!self||!current||!output;
 void *positions[1024];unsigned count=0;void *node=current?*current:NULL;
 while(node&&!failed){
  if(count>=1024){failed=1;break;}
  for(unsigned at=0;at<count;at++)if(positions[at]==node)failed=1;
  if(failed)break;
  positions[count++]=node;node=next_acoustic_reference_word(node);
 }
 FILE *file=acoustic_reference_file("acoustic-group",number);if(!file)failed=1;
 if(file&&!failed){
  if(fprintf(file,"count=%u\n",count)<0)failed=1;
  for(unsigned at=0;at<count&&!failed;at++){
   char *word=(char *)positions[at];
   if(fprintf(file,"%u %u ",at,*(unsigned *)(word+0xb8))<0||!acoustic_write_hex(file,*(const wchar_t **)(word+0xd0))||fputc('\n',file)==EOF)failed=1;
  }
 }
 int status=original_acoustic_group(self,current,output),after=-1;
 if(current&&*current)for(unsigned at=0;at<count;at++)if(positions[at]==*current)after=(int)at;
 if(after<0)failed=1;
 if(file){
  if(fprintf(file,"status=%d after=%d output=",status,after)<0||!acoustic_write_hex(file,output?*(const wchar_t **)((char *)output+8):NULL)||fprintf(file,"\ncomplete=%u\n",count)<0||ferror(file))failed=1;
  if(fclose(file))failed=1;
 }
 if(failed)InterlockedIncrement(&acoustic_group_failed);else InterlockedIncrement(&acoustic_group_saved);
 ReleaseSRWLockExclusive(&acoustic_group_lock);InterlockedDecrement(&acoustic_group_active);return status;
}
static void *install_acoustic_reference_hook(uintptr_t offset,const unsigned char *expected,unsigned length,void *target){
 HMODULE module=GetModuleHandleA("Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll");if(!module||length<12||length>16)return NULL;
 unsigned char *entry=(unsigned char *)module+offset;if(memcmp(entry,expected,length))return NULL;
 unsigned char *tr=VirtualAlloc(NULL,length+14,MEM_COMMIT|MEM_RESERVE,PAGE_EXECUTE_READWRITE);if(!tr)return NULL;
 memcpy(tr,entry,length);tr[length]=0xff;tr[length+1]=0x25;memset(tr+length+2,0,4);uintptr_t back=(uintptr_t)entry+length;memcpy(tr+length+6,&back,8);
 unsigned char patch[16];memset(patch,0x90,sizeof(patch));patch[0]=0x48;patch[1]=0xb8;uintptr_t address=(uintptr_t)target;memcpy(patch+2,&address,8);patch[10]=0xff;patch[11]=0xe0;DWORD old;
 if(!VirtualProtect(entry,length,PAGE_EXECUTE_READWRITE,&old))return NULL;
 memcpy(entry,patch,length);VirtualProtect(entry,length,old,&old);FlushInstructionCache(GetCurrentProcess(),entry,length);return tr;
}
static int install_acoustic_punctuation_trace(void){
 const unsigned char map[15]={0x48,0x8b,0xc4,0x48,0x89,0x58,0x08,0x48,0x89,0x68,0x10,0x48,0x89,0x70,0x18};
 const unsigned char group[16]={0x40,0x55,0x53,0x56,0x57,0x41,0x54,0x41,0x56,0x41,0x57,0x48,0x8d,0x6c,0x24,0xd9};
 original_acoustic_map=(AcousticMapFn)install_acoustic_reference_hook(0xf2100,map,sizeof(map),(void *)trace_acoustic_map);
 original_acoustic_group=(AcousticGroupFn)install_acoustic_reference_hook(0xf2284,group,sizeof(group),(void *)trace_acoustic_group);
 return original_acoustic_map&&original_acoustic_group;
}
