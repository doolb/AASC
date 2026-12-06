/* 仅隔离参考：核验原字符分支位和固定符号，不读模型或授权。 */
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
int main(int argc,char **argv){
 if(argc!=2)return 2;
 HMODULE dll=LoadLibraryA(argv[1]);if(!dll)return 3;
 typedef unsigned(__cdecl *ClassFn)(uint16_t);
 ClassFn classify=(ClassFn)((char *)dll+0xd5708),symbol=(ClassFn)((char *)dll+0x1b5bc4),boundary=(ClassFn)((char *)dll+0x1b5c6c);
 ClassFn digit=*(ClassFn *)((char *)dll+0x2e3cc0),space=*(ClassFn *)((char *)dll+0x2e3cf8);
 unsigned char *ascii=(unsigned char *)dll+0x482770;
 for(unsigned code=0;code<65536;code++){
  unsigned bits=classify((uint16_t)code),value;
  if(code<256){unsigned short_bits=ascii[code];value=(short_bits&15)|((short_bits&3)?16u:0u);}
  else value=((bits&0x100000)?1u:0u)|((bits&0x200000)?2u:0u)|((bits&0x400000)?4u:0u)|((bits&0x800000)?8u:0u)|((bits&0x10000000)?16u:0u);
  printf("%04x %u %u %u %u %u\n",code,value,symbol((uint16_t)code),boundary((uint16_t)code),!!digit((uint16_t)code),!!space((uint16_t)code));
 }
 return ferror(stdout)?4:0;
}
