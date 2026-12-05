/* 隔离调用原规则应用：人工属性和候选，只读取原音素定义与静态规则。 */
#include "dll-phoneme-fixture.h"
typedef struct { uint32_t capacity, reserved; void *memory, *head; } CandidateBuffer;
typedef struct RuleNode { struct RuleNode *next; uintptr_t reserved; void *rule; } RuleNode;
static int roots(CandidateBuffer *output, unsigned profile, const wchar_t *phones, unsigned length) {
  memset(output->memory,0,output->capacity); output->head=output->memory;
  unsigned count=profile?2:1; unsigned attributes[5][2]={{1,0},{2,1},{8,9},{1,1},{8,1}};
  unsigned size=(length*2+0x1f)&~7u; unsigned char *node=output->memory;
  if(size*count>output->capacity)return 0;
  for(unsigned i=0;i<count;i++,node+=size) {
    *(void **)node=i+1<count?node+size:NULL; *(uint32_t *)(node+8)=0x4000;
    *(uint16_t *)(node+0xc)=0x409; *(uint32_t *)(node+0x10)=attributes[profile][i];
    wchar_t *text=(wchar_t *)(node+0x14);
    for(unsigned j=0;j<length;j++)text[j]=i?phones[length-1-j]:phones[j];
  }
  return 1;
}
int main(int argc,char **argv) {
  if(argc!=3)return 2;
  PhonemeFixture fixture; int initialized=phoneme_fixture_init(&fixture,argv[1],argv[2]);if(initialized)return initialized;
  unsigned char table[32*0x90]={0};
  for(unsigned i=0;i<32;i++) {
    unsigned char *row=table+i*0x90;
    if(((int (*)(void *,const wchar_t *,wchar_t *,unsigned))(fixture.base+0x0dee10))(fixture.phoneme,(wchar_t *)(fixture.base+0x56dbb0+i*0x90),(wchar_t *)row,20)<0)return 10;
    *(uint16_t *)(row+0x38)=1;*(uint16_t *)(row+0x3a)=1;
    *(uint16_t *)(row+0x50)=2;*(uint16_t *)(row+0x52)=2;*(uint16_t *)(row+0x88)=2;
  }
  *(void **)(fixture.self+0x40)=table;*(uint16_t *)(fixture.self+0x20)=0xffff;
  CandidateBuffer output={0};
  if(((int (*)(void *,unsigned))(fixture.base+0x16e378))(&output,8192)<0)return 11;
  char line[4096],kindtext[128],encoded[2050];unsigned profile;
  while(fgets(line,sizeof(line),stdin)) {
    if(sscanf(line,"%u %127s %2049s",&profile,kindtext,encoded)!=3||profile>4)return 12;
    unsigned length=(unsigned)strlen(encoded);if(!length||length%4||length>512)return 12;length/=4;
    wchar_t phones[129]={0};for(unsigned i=0;i<length;i++){unsigned code;if(sscanf(encoded+i*4,"%4x",&code)!=1||!code||code>65535)return 12;phones[i]=(wchar_t)code;}
    RuleNode nodes[4]={0};unsigned count=0;char *part=strtok(kindtext,",");
    while(part){char *end;unsigned long kind=strtoul(part,&end,10);if(*end||kind>=32||count>=4)return 12;nodes[count].rule=table+kind*0x90;if(count)nodes[count-1].next=&nodes[count];count++;part=strtok(NULL,",");}
    if(!count||!roots(&output,profile,phones,length))return 12;
    RuleNode *head=nodes;
    uint32_t status=((uint32_t (*)(void *,void *,void *))(fixture.base+0x1f4254))(fixture.self,&head,&output);
    unsigned total=0;for(void *node=output.head;node;node=*(void **)node)if(++total>5)return 13;
    printf("%u %u",status,total);
    for(unsigned char *node=output.head;node;node=*(void **)node){printf(" %u:",*(uint16_t *)(node+0x10));const wchar_t *text=(wchar_t *)(node+0x14);unsigned i=0;for(;i<384&&text[i];i++)printf("%04x",(unsigned)text[i]);if(i==384)return 13;}
    putchar('\n');
  }
  if(ferror(stdin)||fflush(stdout))return 14;
  ((void (*)(void *))(*(uintptr_t *)(fixture.base+0x2e3dd0)))(output.memory);
  phoneme_fixture_free(&fixture);return 0;
}
