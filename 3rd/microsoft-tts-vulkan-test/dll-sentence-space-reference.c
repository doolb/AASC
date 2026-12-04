/* 仅隔离参考：逐码元调用原句子空白函数，不读取模型或授权。 */
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
typedef int (__cdecl *SpaceFn)(uint16_t);
int main(int argc,char **argv){
  if(argc!=2)return 2;
  HMODULE dll=LoadLibraryA(argv[1]);if(!dll)return 3;
  SpaceFn original=(SpaceFn)((unsigned char *)dll+0x0d57b0);
  for(unsigned code=0;code<=65535;code++)putchar(original((uint16_t)code)?'1':'0');
  putchar('\n');return 0;
}
