/* 仅隔离参考：对末尾字符和EOF直接调用原词元函数，不读取模型或授权。 */
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
typedef unsigned (__cdecl *TokenFn)(void *,void *,unsigned,void *);
int main(int argc,char **argv){
  if(argc!=2)return 2;
  HMODULE dll=LoadLibraryA(argv[1]);if(!dll)return 3;
  TokenFn tokenize=(TokenFn)((char *)dll+0x1b7018);
  unsigned code,index;while(scanf("%x %u",&code,&index)==2){
    if(!code||code>65535||index>1)return 4;
    uintptr_t input[32]={0},token[4]={0};wchar_t text[2]={(wchar_t)code,0};input[0]=(uintptr_t)text;*(unsigned *)((char *)input+8)=1;*(unsigned *)((char *)input+12)=index;
    unsigned status=tokenize(input,token,0,NULL);
    printf("%04x %u %u %u %u %u %u %u %u\n",code,index,status,*(unsigned *)((char *)token+8),*(unsigned *)((char *)token+12),*(unsigned *)((char *)token+16),*(unsigned *)((char *)token+20),*(unsigned *)((char *)token+24),*(unsigned *)((char *)input+16));
  }
  return ferror(stdin)||ferror(stdout)?5:0;
}
