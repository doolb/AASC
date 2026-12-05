/* 隔离人工词表直接调用原特殊词匹配，不读取模型或授权。 */
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
typedef uintptr_t (__cdecl *MatchFn)(const wchar_t *,unsigned,unsigned,void *,void *);
int main(int argc,char **argv){
  if(argc!=2)return 2;
  HMODULE dll=LoadLibraryA(argv[1]);if(!dll)return 3;MatchFn original=(MatchFn)((char *)dll+0x1b61e4);
  const wchar_t *all[]={L"A",L"A!",L"A.",L"A.B",L"AB",L"A_B",L"Ab",L"B",L"Ba",L"a",L"ab"},*extra[]={L"x",L"xy",L"z"};
  unsigned mask,extra_mask,min_prefix,index;char hex[2001];
  while(scanf("%u %u %u %u %2000s",&mask,&extra_mask,&min_prefix,&index,hex)==5){
    size_t n=strlen(hex);if(!n||n%4||n/4>499||mask>2047||extra_mask>7||min_prefix>128)return 4;
    wchar_t text[500];unsigned length=(unsigned)(n/4);for(unsigned i=0;i<length;i++){unsigned code=0;for(unsigned j=0;j<4;j++){char c=hex[i*4+j];if(!((c>='0'&&c<='9')||(c>='a'&&c<='f')))return 4;code=(code<<4)|(unsigned)(c<='9'?c-'0':c-'a'+10);}if(!code||code>127)return 4;text[i]=(wchar_t)code;}
    if(index>=length)return 4;
    text[length]=0;const wchar_t *a[11],*b[3];unsigned ac=0,bc=0;
    for(unsigned i=0;i<11;i++)if(mask&(1u<<i))a[ac++]=all[i];
    for(unsigned i=0;i<3;i++)if(extra_mask&(1u<<i))b[bc++]=extra[i];
    uintptr_t left[2]={(uintptr_t)a,ac},right[2]={(uintptr_t)b,bc};uintptr_t result=original(text+index,length-index,min_prefix,left,bc?right:NULL);
    printf("%llu\n",(unsigned long long)result);
  }
  return ferror(stdin)||ferror(stdout)?5:0;
}
