/* 保留原分割点选择，只替换候选回调；无模型或授权。 */
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
typedef struct { wchar_t *text;uint32_t length,first,second,state;double score; } Candidate;
typedef struct { Candidate halves[2]; } Split;
typedef struct { Split *records;unsigned seed,profile,count;unsigned queries[1024]; } ProbeState;
static ProbeState *current;
static int check(void *self,void *record,void *attributes,unsigned mode) {
  (void)self;(void)attributes;
  if(!current||mode!=2||current->count>=1024)ExitProcess(20);
  uintptr_t offset=(uintptr_t)record-(uintptr_t)current->records;if(offset%sizeof(Candidate))ExitProcess(20);
  unsigned index=(unsigned)(offset/sizeof(Split)),side=(unsigned)(offset%sizeof(Split)/sizeof(Candidate));
  current->queries[current->count++]=index*2+side;
  unsigned hash=index*17+side*11+current->seed;
  return current->profile==0?0:current->profile==1?1:current->profile==2?hash%3!=0:current->profile==3?hash%5==0:(hash^(hash>>2))%2;
}
int main(int argc,char **argv) {
  if(argc!=2)return 2;
  HMODULE module=LoadLibraryA(argv[1]);if(!module)return 3;uintptr_t base=(uintptr_t)module;
  unsigned char *entry=(unsigned char *)(base+0x21d31c),patch[12]={0x48,0xb8};DWORD previous,unused;
  if(memcmp(entry,"\x48\x89\x5c\x24\x20\x55\x56\x57\x41\x54\x41\x55",12)||!VirtualProtect(entry,12,PAGE_EXECUTE_READWRITE,&previous))return 4;
  uintptr_t target=(uintptr_t)check;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;memcpy(entry,patch,12);FlushInstructionCache(GetCurrentProcess(),entry,12);VirtualProtect(entry,12,previous,&unused);
  unsigned char self[0x60]={0},scoreObject[16]={0};*(unsigned *)(scoreObject+8)=1;
  char line[512];
  while(fgets(line,sizeof(line),stdin)) {
    unsigned length,minimum,scoring;int low,high;ProbeState state={0};
    if(sscanf(line,"%u %d %d %u %u %u %u",&length,&low,&high,&minimum,&scoring,&state.seed,&state.profile)!=7||!length||length>127||low<0||high<low||(unsigned)high>=length||!minimum||minimum>127||scoring>1||state.seed>65535||state.profile>4)return 5;
    Split records[127]={0};state.records=records;
    for(unsigned i=0;i<length;i++)for(unsigned side=0;side<2;side++){unsigned hash=(i*17+side*11+state.seed)%11;const double values[]={0,0.5,0.97,1,2,32,1000,100,0.25,4,8};records[i].halves[side].text=L"fixture";records[i].halves[side].score=values[hash];}
    *(unsigned *)(self+0x38)=minimum;*(void **)(self+0x50)=scoring?scoreObject:NULL;unsigned char attributes[0x28]={0};current=&state;
    int result=((int (*)(void *,void *,void *,void *,int *,int *))(base+0x21d048))(self,records,NULL,attributes,&low,&high);current=NULL;
    printf("%d %d %d %u",result,low,high,state.count);for(unsigned i=0;i<state.count;i++)printf(" %u",state.queries[i]);putchar('\n');
  }
  if(ferror(stdin)||fflush(stdout))return 6;
  FreeLibrary(module);return 0;
}
