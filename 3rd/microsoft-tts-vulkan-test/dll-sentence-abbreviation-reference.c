/* 隔离调用原缩写入口；提供空词表与空Unicode元音配置，不读模型/授权。 */
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
typedef unsigned(__cdecl *AbbrFn)(void *,const wchar_t *,unsigned,void *,unsigned char *);
static uintptr_t empty_list[2];
static void *__cdecl get_empty(void *self){(void)self;return empty_list;}
static unsigned short __cdecl get_language(void *self){(void)self;return 2052;}
int main(int argc,char **argv){
 if(argc!=2)return 2;
 HMODULE dll=LoadLibraryA(argv[1]);if(!dll)return 3;
 AbbrFn match=(AbbrFn)((char *)dll+0x1b6650);
 uintptr_t methods[24];for(unsigned index=0;index<24;index++)methods[index]=(uintptr_t)get_empty;methods[0x68/8]=(uintptr_t)get_language;
 uintptr_t language[2]={(uintptr_t)methods,0};char hex[2001];
 while(scanf("%2000s",hex)==1){
  size_t n=strlen(hex);if((strcmp(hex,"-")&&n%4)||n/4>500)return 4;
  unsigned length=strcmp(hex,"-")?(unsigned)(n/4):0;wchar_t text[501]={0};
  for(unsigned index=0;index<length;index++){
   unsigned code=0;for(unsigned at=0;at<4;at++){char c=hex[index*4+at];if(!((c>='0'&&c<='9')||(c>='a'&&c<='f')))return 4;code=(code<<4)|(unsigned)(c<='9'?c-'0':c-'a'+10);}if(!code)return 4;text[index]=(wchar_t)code;
  }
  union {uintptr_t align;unsigned char bytes[0x100];} state;memset(&state,0,sizeof(state));*(void **)(state.bytes+0x80)=language;
  unsigned char caps=0;unsigned result=match(state.bytes,text,length,NULL,&caps);printf("%u %u\n",result,caps);
 }
 return ferror(stdin)||ferror(stdout)?5:0;
}
