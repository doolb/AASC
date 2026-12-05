/* 原21c900完整搜索的人工候选回调，无模型和授权。 */
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
typedef struct { wchar_t *text;uint32_t length,first,second,state;double score; } Candidate;
typedef struct { unsigned mode,before[3];double score;wchar_t text[128]; } Query;
typedef struct { unsigned seed,profile,count;Query queries[8192]; } ProbeState;
static ProbeState *current;
static int check(void *self,Candidate *record,void *attributes,unsigned mode) {
  (void)self;(void)attributes;
  if(!current||current->count>=8192||record->length>127||mode>2)ExitProcess(20);
  Query *query=&current->queries[current->count++];query->mode=mode;query->before[0]=record->first;query->before[1]=record->second;query->before[2]=record->state;query->score=record->score;memcpy(query->text,record->text,record->length*2);query->text[record->length]=0;
  uint32_t hash=current->seed;for(unsigned i=0;i<record->length;i++)hash=hash*33+(unsigned)record->text[i];
  int result=current->profile==0?0:current->profile==1?1:current->profile==2?hash%3!=0:current->profile==3?record->length<=4&&record->length>=2:current->profile==4?mode==1&&hash%2==0:mode==2&&hash%5!=0;
  if(!record->state){record->first=hash%2;record->second=hash%3==0;record->state=1+hash%3;}
  if(result)record->score=(double)(hash%7+1)/10;
  return result;
}
int main(int argc,char **argv) {
  if(argc!=2)return 2;
  HMODULE module=LoadLibraryA(argv[1]);if(!module)return 3;uintptr_t base=(uintptr_t)module;
  unsigned char *entry=(unsigned char *)(base+0x21d31c),patch[12]={0x48,0xb8};DWORD previous,unused;
  if(memcmp(entry,"\x48\x89\x5c\x24\x20\x55\x56\x57\x41\x54\x41\x55",12)||!VirtualProtect(entry,12,PAGE_EXECUTE_READWRITE,&previous))return 4;
  uintptr_t target=(uintptr_t)check;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;memcpy(entry,patch,12);FlushInstructionCache(GetCurrentProcess(),entry,12);VirtualProtect(entry,12,previous,&unused);
  unsigned char self[0x60]={0},scoreObject[16]={0};*(unsigned *)(scoreObject+8)=1;
  static ProbeState state;char line[512],word[128];
  while(fgets(line,sizeof(line),stdin)) {
    unsigned minimum,maximum,scoring;memset(&state,0,sizeof(state));
    if(sscanf(line,"%u %u %u %u %u %127s",&minimum,&maximum,&scoring,&state.seed,&state.profile,word)!=6||!minimum||minimum>127||maximum>127||scoring>1||state.seed>65535||state.profile>5)return 5;
    wchar_t text[128]={0};for(unsigned i=0;word[i];i++){if(word[i]<'a'||word[i]>'z')return 5;text[i]=(wchar_t)word[i];}
    *(unsigned *)(self+0x38)=minimum;*(unsigned *)(self+0x34)=maximum;*(void **)(self+0x50)=scoring?scoreObject:NULL;
    unsigned char attributes[0x28]={0},output[0x30]={0};*(unsigned *)(output+0x28)=10;current=&state;
    int result=((int (*)(void *,const wchar_t *,void *,void *))(base+0x21c900))(self,text,attributes,output);current=NULL;
    unsigned total=0;for(void **node=*(void ***)output;node;node=node[0])if(++total>128)return 6;
    printf("%d %u %u",result,total,state.count);
    for(void **node=*(void ***)output;node;node=node[0]){wchar_t *part=node[2];if(!part||!*part)return 6;putchar(' ');for(unsigned i=0;part[i];i++)printf("%02x",(unsigned)part[i]);}
    for(unsigned i=0;i<state.count;i++){Query *query=&state.queries[i];uint64_t bits;memcpy(&bits,&query->score,8);printf(" %u,%u,%u,%u,%016llx,",query->mode,query->before[0],query->before[1],query->before[2],(unsigned long long)bits);if(!query->text[0])putchar('-');for(unsigned j=0;query->text[j];j++)printf("%02x",(unsigned)query->text[j]);}putchar('\n');
    for(void **node=*(void ***)output;node;node=node[0])((void (*)(void *))(base+0x2d9ffc))(node[2]);
    ((void (*)(void *))(base+0x05b894))(output);
  }
  if(ferror(stdin)||fflush(stdout))return 7;
  FreeLibrary(module);return 0;
}
