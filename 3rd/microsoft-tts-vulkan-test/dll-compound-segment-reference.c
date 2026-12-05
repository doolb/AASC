/* 人工原始片段核验原入口、短段合并及最终验证，无模型和授权。 */
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
typedef struct { unsigned count,calls,oracle,scoring;wchar_t parts[16][128];uintptr_t base; } ProbeState;
static ProbeState *current;
static int search(void *self,const wchar_t *text,void *attributes,void *output) {
  (void)text;(void)attributes;if(!current)ExitProcess(20);current->calls++;
  for(unsigned i=0;i<current->count;i++){int result=((int (*)(void *,void *,const wchar_t *,size_t))(current->base+0x21bb84))(self,output,current->parts[i],wcslen(current->parts[i]));if(result<0)return result;}return 0;
}
static int lookup(void *self,const wchar_t *word,void *attributes) {
  (void)attributes;if(wcslen(word)>*(unsigned *)((char *)self+0x3c))return 1;
  unsigned hash=0;for(unsigned i=0;word[i];i++)hash=hash*33+(unsigned)word[i];
  return current->oracle==0?0:current->oracle==1?1:current->oracle==2?(int)(hash%3==0):(int)0x80004005;
}
static int score(void *self,const wchar_t *word,double *value) {
  (void)self;(void)word;if(current->scoring==4)return (int)0x80004005;
  *value=current->scoring==1?0.5:current->scoring==2?0.97:1.2;return 0;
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
  if(!patch(base,0x21c900,(uintptr_t)search,(const unsigned char *)"\x48\x8b\xc4\x55\x53\x56\x57\x41\x54\x41\x55\x41"))return 4;
  if(!patch(base,0x21bdac,(uintptr_t)lookup,(const unsigned char *)"\x48\x8b\xc4\x48\x89\x58\x10\x4c\x89\x40\x18\x55"))return 4;
  if(!patch(base,0x19b2d0,(uintptr_t)score,(const unsigned char *)"\x48\x89\x5c\x24\x08\x48\x89\x6c\x24\x18\x56\x57"))return 4;
  unsigned char self[0x60]={0},scoreObject[16]={0};*(uintptr_t *)self=base+0x2f96b0;*(unsigned *)(scoreObject+8)=1;*(unsigned *)(self+0x3c)=16;*(unsigned *)(self+0x40)=3;*(unsigned *)(self+0x44)=6;*(double *)(self+0x58)=0.97;
  char line[2048],parts[1024];
  while(fgets(line,sizeof(line),stdin)) {
    ProbeState state={0};unsigned minimum,maximum;state.base=base;
    if(sscanf(line,"%u %u %u %u %1023s",&minimum,&maximum,&state.oracle,&state.scoring,parts)!=5||!minimum||minimum>8||!maximum||maximum>8||state.oracle>3||state.scoring>4)return 5;
    wchar_t text[128]={0};unsigned length=0;char *part=strtok(parts,",");
    while(part){if(state.count>=16)return 5;unsigned j=0;while(part[j]){unsigned char c=(unsigned char)part[j];if(c<33||c>127||length>=127||j>=127)return 5;state.parts[state.count][j++]=(wchar_t)c;text[length++]=(wchar_t)c;}state.count++;part=strtok(NULL,",");}
    *(unsigned *)(self+0x38)=minimum;*(unsigned *)(self+0x34)=maximum;*(void **)(self+0x50)=state.scoring?scoreObject:NULL;
    unsigned char attributes[0x28]={0},output[0x30]={0};*(unsigned *)(output+0x28)=10;current=&state;
    int result=((int (*)(void *,const wchar_t *,void *,void *))(base+0x21c340))(self,text,attributes,output);current=NULL;
    unsigned total=0;if(!result)for(void **node=*(void ***)output;node;node=node[0])if(++total>128)return 6;
    printf("%d %u %u",result,total,state.calls);
    if(!result)for(void **node=*(void ***)output;node;node=node[0]){wchar_t *word=node[2];if(!word||!*word)return 6;putchar(' ');for(unsigned i=0;word[i];i++)printf("%02x",(unsigned)word[i]);}
    putchar('\n');
    for(void **node=*(void ***)output;node;node=node[0])((void (*)(void *))(base+0x2d9ffc))(node[2]);
    ((void (*)(void *))(base+0x05b894))(output);
  }
  if(ferror(stdin)||fflush(stdout))return 7;
  FreeLibrary(module);return 0;
}
