/* 隔离原127478：人工候选虚表仅构造输入，保留原175a50选择、复制及状态传播。 */
#include <windows.h>
#include <objbase.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
typedef struct {uintptr_t *vtable;const wchar_t *phones;} Candidate;
typedef struct {uintptr_t *vtable;unsigned count;Candidate candidates[2];} Candidates;
typedef struct {unsigned mode,queries,indexes;Candidates list;} State;
static State *current;
static int release(void *self){(void)self;return 0;}
static int count_candidates(void *self,unsigned *count){
  Candidates *list=self;if(current->mode==4)return (int)0x80004005;
  *count=current->mode==8?0:list->count;return 0;
}
static int get_candidate(void *self,unsigned index,void **output){
  Candidates *list=self;current->indexes++;if(index!=0)ExitProcess(20);
  if(current->mode==5)return (int)0x80004005;
  *output=&list->candidates[index];return 0;
}
static int get_phones(void *self,wchar_t **output){
  Candidate *candidate=self;*output=NULL;if(current->mode==6)return (int)0x80004005;
  if(current->mode==7)return 0;
  const wchar_t *phones=current->mode==9?L"":candidate->phones;
  size_t length=wcslen(phones)+1;*output=CoTaskMemAlloc(length*sizeof(wchar_t));
  if(!*output)return (int)0x8007000e;
  memcpy(*output,phones,length*sizeof(wchar_t));return 0;
}
static int query(void *self,const wchar_t *word,unsigned short language,unsigned flags,void *attributes,void **output,unsigned filter){
  (void)self;(void)attributes;current->queries++;
  if(!word||wcscmp(word,L"sample")||language!=1033||flags!=0||filter!=1)ExitProcess(21);
  *output=NULL;if(current->mode==1)return (int)0x80048017;if(current->mode==2)return (int)0x80004005;
  *output=&current->list;return current->mode==3?1:0;
}
int main(int argc,char **argv){
  if(argc!=2)return 2;
  HMODULE module=LoadLibraryA(argv[1]);if(!module)return 3;
  uintptr_t list_table[6]={0},candidate_table[9]={0},provider_table[1]={(uintptr_t)query};
  list_table[2]=(uintptr_t)release;list_table[4]=(uintptr_t)count_candidates;list_table[5]=(uintptr_t)get_candidate;
  candidate_table[2]=(uintptr_t)release;candidate_table[8]=(uintptr_t)get_phones;
  void *provider=provider_table;unsigned char dispatcher[0x30]={0};*(unsigned short *)(dispatcher+8)=1033;*(void **)(dispatcher+0x18)=&provider;
  char line[4096],encoded[2][1537];unsigned mode,capacity,count;
  while(fgets(line,sizeof(line),stdin)){
    if(sscanf(line,"%u %u %u %1536s %1536s",&mode,&capacity,&count,encoded[0],encoded[1])!=5||mode>9||capacity<1||capacity>384||count<1||count>5)return 8;
    State state={0};state.mode=mode;state.list.vtable=list_table;state.list.count=count;wchar_t phones[2][385]={0};
    for(unsigned i=0;i<2;i++){
      size_t digits=strlen(encoded[i]);if(!digits||digits%4||digits>1536)return 8;
      for(unsigned j=0;j<digits/4;j++){unsigned code;if(sscanf(encoded[i]+j*4,"%4x",&code)!=1||!code||code>65535)return 8;phones[i][j]=(wchar_t)code;}
      state.list.candidates[i].vtable=candidate_table;state.list.candidates[i].phones=phones[i];
    }
    wchar_t output[385]={0};unsigned char attributes[0x28]={0};current=&state;
    int status=((int (*)(void *,const wchar_t *,void *,wchar_t *,unsigned,void *))((uintptr_t)module+0x127478))(dispatcher,L"sample",attributes,output,capacity,NULL);current=NULL;
    printf("%d %u %u ",status,state.queries,state.indexes);if(!output[0])putchar('-');else for(unsigned i=0;output[i]&&i<384;i++)printf("%04x",(unsigned)output[i]);putchar('\n');
  }
  if(ferror(stdin)||fflush(stdout))return 9;
  FreeLibrary(module);return 0;
}
