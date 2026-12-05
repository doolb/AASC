/* 人工片段发音/筛选对照原组合，保留真实音素分类及追加，不加载授权。 */
#include "dll-phoneme-fixture.h"
typedef struct { unsigned index,filtered,policy,pronunciation;wchar_t phones[2][129]; } ProbeState;
static ProbeState *current;
static int pronounce(void *self,const wchar_t *word,void *attributes,wchar_t *output,unsigned capacity) {
  (void)self;(void)word;(void)attributes;unsigned index=current->index++;
  if(index>1||capacity!=384)ExitProcess(20);
  if((current->pronunciation==1&&!index)||(current->pronunciation==2&&index))return 1;
  if(current->pronunciation==3&&index)return (int)0x80004005;
  wcscpy(output,current->phones[index]);return 0;
}
static int select_phones(void *self,const wchar_t *word,const wchar_t *phones) {
  (void)self;(void)word;(void)phones;unsigned index=current->filtered++;
  return current->policy==2?0:current->policy==3&&index?0:1;
}
int main(int argc,char **argv) {
  if(argc!=3)return 2;
  PhonemeFixture fixture;int initialized=phoneme_fixture_init(&fixture,argv[1],argv[2]);if(initialized)return initialized;
  uintptr_t vtable[18]={0},filterTable[15]={0};vtable[17]=(uintptr_t)pronounce;filterTable[14]=(uintptr_t)select_phones;
  void *filter=filterTable;unsigned char self[0x68]={0};*(void **)self=vtable;*(void **)(self+0x28)=fixture.phoneme;
  char line[4096],encoded[2][513];unsigned lengths[2];
  while(fgets(line,sizeof(line),stdin)) {
    ProbeState state={0};if(sscanf(line,"%u %u %u %512s %u %512s",&state.policy,&state.pronunciation,&lengths[0],encoded[0],&lengths[1],encoded[1])!=6||state.policy>3||state.pronunciation>3)return 8;
    wchar_t words[2][128]={0};uintptr_t nodes[2][3]={0};unsigned char parts[0x30]={0};*(void **)parts=nodes[0];
    for(unsigned i=0;i<2;i++) {
      size_t digits=strlen(encoded[i]);if(!lengths[i]||lengths[i]>32||!digits||digits%4||digits>512)return 8;
      for(unsigned j=0;j<lengths[i];j++)words[i][j]=L'a';
      nodes[i][0]=i?0:(uintptr_t)nodes[1];nodes[i][2]=(uintptr_t)words[i];
      for(unsigned j=0;j<digits/4;j++){unsigned code;if(sscanf(encoded[i]+j*4,"%4x",&code)!=1||!code||code>65535)return 8;state.phones[i][j]=(wchar_t)code;}
    }
    *(void **)(self+0x60)=state.policy?&filter:NULL;unsigned char attributes[0x28]={0};wchar_t output[385]={0};current=&state;
    int result=((int (*)(void *,void *,void *,wchar_t *,unsigned))(fixture.base+0x21a9a0))(self,parts,attributes,output,384);current=NULL;
    printf("%d %u %u ",result,state.index,state.filtered);if(result||!output[0])putchar('-');else for(unsigned i=0;output[i];i++)printf("%04x",(unsigned)output[i]);putchar('\n');
  }
  if(ferror(stdin)||fflush(stdout))return 9;
  phoneme_fixture_free(&fixture);return 0;
}
