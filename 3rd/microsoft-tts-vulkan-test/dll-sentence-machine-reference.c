/* 隔离人工词元入口：人工空语言对象，不读取模型或授权。 */
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
typedef unsigned(__cdecl *TokenFn)(void *,void *,unsigned,void *);
static uintptr_t empty_list[2];
static void *__cdecl get_empty(void *self){(void)self;return empty_list;}
static unsigned short __cdecl get_language(void *self){(void)self;return 2052;}
static unsigned char __cdecl get_false(void *self){(void)self;return 0;}
int main(int argc,char **argv){
 if(argc!=2)return 2;
 HMODULE dll=LoadLibraryA(argv[1]);if(!dll)return 3;
 TokenFn scan=(TokenFn)((char *)dll+0x1b7018);
 uintptr_t methods[24];for(unsigned i=0;i<24;i++)methods[i]=(uintptr_t)get_empty;
 methods[0x60/8]=(uintptr_t)get_false;methods[0x68/8]=(uintptr_t)get_language;
 uintptr_t language[2]={(uintptr_t)methods,0};
 unsigned index,mode,brackets;char hex[4097];
 while(scanf("%u %u %u %4096s",&index,&mode,&brackets,hex)==4){
  size_t n=strlen(hex);if((strcmp(hex,"-")&&n%4)||n/4>1024||mode>15||brackets>1)return 4;
  unsigned length=strcmp(hex,"-")?(unsigned)(n/4):0;
  if(index>length)return 4;
  wchar_t text[1026]={0};
  for(unsigned i=0;i<length;i++){
   unsigned code=0;for(unsigned j=0;j<4;j++){char c=hex[i*4+j];if(!((c>='0'&&c<='9')||(c>='a'&&c<='f')))return 4;code=(code<<4)|(unsigned)(c<='9'?c-'0':c-'a'+10);}text[i]=(wchar_t)code;
  }
  union {uintptr_t align;unsigned char bytes[0x100];} state,token;
  memset(&state,0,sizeof(state));memset(&token,0,sizeof(token));
  *(wchar_t **)state.bytes=text;*(unsigned *)(state.bytes+8)=length;*(unsigned *)(state.bytes+12)=index;
  *(void **)(state.bytes+0x80)=language;*(unsigned *)(state.bytes+0x88)=brackets;
  unsigned status=scan(state.bytes,token.bytes,mode,NULL);
  printf("%u %u %u %u %u %u %u %u %u\n",status,*(unsigned *)(token.bytes+8),*(unsigned *)(token.bytes+12),*(unsigned *)(token.bytes+16),*(unsigned *)(token.bytes+20),*(unsigned *)(token.bytes+24),*(unsigned *)(state.bytes+16),*(unsigned *)(state.bytes+0x74),*(unsigned *)(state.bytes+0x78));
 }
 return ferror(stdin)||ferror(stdout)?5:0;
}
