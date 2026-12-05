/* 人工查询和评分核验原候选缓存；本进程不加载模型或授权。 */
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
typedef struct { unsigned count,oracle,lists,scoring;wchar_t queries[32][128]; } ProbeState;
typedef struct { wchar_t *text;uint32_t length,first,second,state;double score; } Candidate;
static ProbeState *current;
static int lookup(void *self,const wchar_t *word,void *attributes) {
  (void)attributes;unsigned length=(unsigned)wcslen(word);if(length>*(unsigned *)((char *)self+0x3c))return 1;
  if(!current||current->count>=32||length>127)ExitProcess(20);
  unsigned index=current->count++;wcscpy(current->queries[index],word);
  const int values[]={1,0,index?0:1,(int)0x80004005,index>1?(int)0x80004005:1,2};return values[current->oracle];
}
static int score(void *self,const wchar_t *word,double *value) {
  (void)self;(void)word;unsigned kind=current->scoring;
  if(kind==1)return 1;
  if(kind==5)return (int)0x80004005;
  *value=kind==2?0.5:kind==3?0.97:1.1;return 0;
}
static int excluded(void *self,const wchar_t ***words,unsigned *count) {
  (void)self;static const wchar_t *list[]={L"cats"};*words=list;*count=current->lists==2?1:0;return 0;
}
static int suffix0(void *self,const wchar_t ***words,unsigned *count) {
  (void)self;static const wchar_t *list[]={L"s",L"er",L"ly"};*words=list;*count=current->lists?3:0;return 0;
}
static int suffix1(void *self,const wchar_t ***words,unsigned *count) {
  (void)self;static const wchar_t *list[]={L"ly",L"s",L"ed"};*words=list;*count=current->lists?3:0;return 0;
}
static int patch(uintptr_t base,unsigned rva,uintptr_t target,const unsigned char *expected) {
  unsigned char *entry=(unsigned char *)(base+rva),bytes[12]={0x48,0xb8};DWORD before,unused;
  if(memcmp(entry,expected,12)||!VirtualProtect(entry,12,PAGE_EXECUTE_READWRITE,&before))return 0;
  memcpy(bytes+2,&target,8);bytes[10]=0xff;bytes[11]=0xe0;memcpy(entry,bytes,12);FlushInstructionCache(GetCurrentProcess(),entry,12);
  return VirtualProtect(entry,12,before,&unused)!=0;
}
int main(int argc,char **argv) {
  if(argc!=2)return 2;
  HMODULE module=LoadLibraryA(argv[1]);if(!module)return 3;uintptr_t base=(uintptr_t)module;
  if(!patch(base,0x21bdac,(uintptr_t)lookup,(const unsigned char *)"\x48\x8b\xc4\x48\x89\x58\x10\x4c\x89\x40\x18\x55"))return 4;
  if(!patch(base,0x19b2d0,(uintptr_t)score,(const unsigned char *)"\x48\x89\x5c\x24\x08\x48\x89\x6c\x24\x18\x56\x57"))return 4;
  uintptr_t vtable[17]={0};vtable[14]=(uintptr_t)excluded;vtable[15]=(uintptr_t)suffix0;vtable[16]=(uintptr_t)suffix1;
  unsigned char self[0x60]={0},scoreObject[16]={0};*(void **)self=vtable;*(unsigned *)(self+0x30)=3;*(unsigned *)(self+0x3c)=16;*(double *)(self+0x58)=0.97;*(unsigned *)(scoreObject+8)=1;
  char line[1024],encoded[257];
  while(fgets(line,sizeof(line),stdin)) {
    Candidate record={0};ProbeState state={0};unsigned mode;
    if(sscanf(line,"%u %u %u %u %u %u %u %256s",&record.first,&record.second,&record.state,&mode,&state.oracle,&state.lists,&state.scoring,encoded)!=8||mode>2||state.oracle>5||state.lists>2||state.scoring>5)return 5;
    size_t digits=strcmp(encoded,"-")?strlen(encoded):0;if(digits%2||digits>254)return 5;
    wchar_t text[128]={0};for(unsigned i=0;i<digits/2;i++){unsigned c;if(sscanf(encoded+i*2,"%2x",&c)!=1||!c||c>127)return 5;text[i]=(wchar_t)c;}
    record.text=text;record.length=(unsigned)digits/2;record.score=0.42;*(void **)(self+0x50)=state.scoring?scoreObject:NULL;current=&state;
    unsigned char attributes[0x28]={0};int result=((int (*)(void *,void *,void *,unsigned))(base+0x21d31c))(self,&record,attributes,mode);current=NULL;
    uint64_t bits;memcpy(&bits,&record.score,8);printf("%d %u %u %u %016llx %u",result,record.first,record.second,record.state,(unsigned long long)bits,state.count);
    for(unsigned i=0;i<state.count;i++){putchar(' ');if(!state.queries[i][0])putchar('-');for(unsigned j=0;state.queries[i][j];j++)printf("%02x",(unsigned)state.queries[i][j]);}putchar('\n');
  }
  if(ferror(stdin)||fflush(stdout))return 6;
  FreeLibrary(module);return 0;
}
