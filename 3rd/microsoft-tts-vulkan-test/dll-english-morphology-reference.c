/* 隔离原词形状态机：仅词根提供器替换为人工命中，保留原助手和规则应用。 */
#include "dll-phoneme-fixture.h"
typedef struct { uint32_t capacity,reserved;void *memory,*head; } CandidateBuffer;
typedef struct {
  unsigned count;int hit,status;wchar_t phones[129],queries[128][128];
} ProbeState;
static ProbeState *current;
static int mocked_stem(void *self,const wchar_t *word,unsigned length,unsigned flags,CandidateBuffer *output) {
  (void)self;(void)flags;
  if(!current||current->count>=128||length>127)ExitProcess(20);
  unsigned index=current->count++;memcpy(current->queries[index],word,length*2);current->queries[index][length]=0;
  if((int)index!=current->hit)return (int)0x80048017;
  if(current->status<0)return current->status;
  memset(output->memory,0,output->capacity);unsigned char *node=output->memory;output->head=node;
  *(uint32_t *)(node+8)=0x4000;*(uint16_t *)(node+0xc)=0x409;*(uint32_t *)(node+0x10)=1;
  memcpy(node+0x14,current->phones,(wcslen(current->phones)+1)*2);return current->status;
}
int main(int argc,char **argv) {
  if(argc!=3)return 2;
  PhonemeFixture fixture;int initialized=phoneme_fixture_init(&fixture,argv[1],argv[2]);if(initialized)return initialized;
  unsigned char table[32*0x90]={0};
  for(unsigned i=0;i<32;i++) {
    unsigned char *row=table+i*0x90;
    if(((int (*)(void *,const wchar_t *,wchar_t *,unsigned))(fixture.base+0x0dee10))(fixture.phoneme,(wchar_t *)(fixture.base+0x56dbb0+i*0x90),(wchar_t *)row,20)<0)return 10;
    *(uint16_t *)(row+0x38)=1;*(uint16_t *)(row+0x3a)=1;*(uint16_t *)(row+0x88)=1;
    *(uint32_t *)(row+0x8c)=*(uint32_t *)(fixture.base+0x56dbb0+i*0x90+0x8c);
  }
  *(void **)(fixture.self+0x40)=table;*(uint16_t *)(fixture.self+0x20)=0xffff;
  unsigned char *entry=(unsigned char *)(fixture.base+0x1f3b10),saved[12],patch[12]={0x48,0xb8};DWORD protection;
  if(memcmp(entry,"\x48\x89\x5c\x24\x20\x55\x56\x57\x41\x54\x41\x55",12))return 11;
  memcpy(saved,entry,12);uintptr_t target=(uintptr_t)mocked_stem;memcpy(patch+2,&target,8);patch[10]=0xff;patch[11]=0xe0;
  if(!VirtualProtect(entry,12,PAGE_EXECUTE_READWRITE,&protection))return 11;
  memcpy(entry,patch,12);FlushInstructionCache(GetCurrentProcess(),entry,12);DWORD unused;VirtualProtect(entry,12,protection,&unused);
  CandidateBuffer output={0};if(((int (*)(void *,unsigned))(fixture.base+0x16e378))(&output,8192)<0)return 12;
  char line[4096],word[128],encoded[513];
  while(fgets(line,sizeof(line),stdin)) {
    ProbeState state={0};wchar_t text[128]={0};
    if(sscanf(line,"%d %d %127s %512s",&state.hit,&state.status,word,encoded)!=4||state.hit< -1||state.hit>127)return 13;
    unsigned length=(unsigned)strlen(encoded);if(length<12||length%4||length>512)return 13;
    for(unsigned i=0;i<length/4;i++){unsigned code;if(sscanf(encoded+i*4,"%4x",&code)!=1||!code||code>65535)return 13;state.phones[i]=(wchar_t)code;}
    for(unsigned i=0;word[i];i++){unsigned char c=(unsigned char)word[i];if(!((c>='a'&&c<='z')||(c>='A'&&c<='Z')||c=='\''))return 13;text[i]=c;}
    memset(output.memory,0,output.capacity);output.head=NULL;current=&state;
    int result=((int (*)(void *,const wchar_t *,unsigned,void *))(fixture.base+0x1f32d4))(fixture.self,text,0,&output);current=NULL;
    unsigned total=0;for(void *node=output.head;node;node=*(void **)node)if(++total>5)return 14;
    printf("%d %u %u",result,total,state.count);
    for(unsigned char *node=output.head;node;node=*(void **)node){printf(" %u:",*(uint16_t *)(node+0x10));wchar_t *phones=(wchar_t *)(node+0x14);unsigned i=0;for(;i<384&&phones[i];i++)printf("%04x",(unsigned)phones[i]);if(i==384)return 14;}
    for(unsigned i=0;i<state.count;i++){putchar(' ');for(unsigned j=0;state.queries[i][j];j++)printf("%02x",(unsigned)state.queries[i][j]);}
    putchar('\n');
  }
  if(ferror(stdin)||fflush(stdout))return 15;
  if(!VirtualProtect(entry,12,PAGE_EXECUTE_READWRITE,&protection))return 16;
  memcpy(entry,saved,12);FlushInstructionCache(GetCurrentProcess(),entry,12);VirtualProtect(entry,12,protection,&unused);
  ((void (*)(void *))(*(uintptr_t *)(fixture.base+0x2e3dd0)))(output.memory);phoneme_fixture_free(&fixture);return 0;
}
