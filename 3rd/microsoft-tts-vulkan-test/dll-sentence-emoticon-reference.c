/* 隔离调用原ASCII表情符号预识别，不加载模型或授权。 */
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
typedef unsigned char (__cdecl *MatchFn)(const wchar_t *,unsigned,unsigned *);
int main(int argc,char **argv){
  if(argc!=2)return 2;
  HMODULE dll=LoadLibraryA(argv[1]);if(!dll)return 3;
  MatchFn original=(MatchFn)((char *)dll+0x1b5eb4);typedef unsigned (__cdecl *ClassFn)(uint16_t);ClassFn classify=(ClassFn)((char *)dll+0x0d5708);
  /* 原表对常用汉字必须同时给出字母和字母数字标志，才能使用受限映射。 */
  for(unsigned code=0x4e00;code<=0x9fa5;code++){unsigned bits=classify((uint16_t)code);if(!(bits&0x10000000)||!(bits&0x10400000))return 6;}
  char hex[2001];unsigned index;
  while(scanf("%u %2000s",&index,hex)==2){size_t n=strlen(hex);if(!n||n%4||n/4>499)return 4;wchar_t text[500];unsigned length=(unsigned)(n/4);
    for(unsigned i=0;i<length;i++){unsigned code=0;for(unsigned j=0;j<4;j++){char c=hex[i*4+j];if(!((c>='0'&&c<='9')||(c>='a'&&c<='f')))return 4;code=(code<<4)|(unsigned)(c<='9'?c-'0':c-'a'+10);}if(!code||(code>127&&(code<0x4e00||code>0x9fa5)))return 4;text[i]=(wchar_t)code;}
    if(index>=length)return 4;
    text[length]=0;unsigned matched=length-index;unsigned success=original(text,index,&matched)!=0;
    printf("%u %u\n",success,success?matched:0);
  }
  return ferror(stdin)||ferror(stdout)?5:0;
}
