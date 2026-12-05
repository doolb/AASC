/* 隔离探针共用的原音素对象，仅加载语言定义，不读取授权。 */
#ifndef AASC_DLL_PHONEME_FIXTURE_H
#define AASC_DLL_PHONEME_FIXTURE_H
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
typedef struct {
  HMODULE module; uintptr_t base; unsigned char *bytes;
  unsigned char phoneme[0x90], self[0x58], segments[0x90]; wchar_t sequences[17][32];
} PhonemeFixture;
static unsigned char *phoneme_fixture_resource(unsigned char *bytes, long size, const unsigned char *key, uint32_t *length) {
  unsigned char *result = NULL;
  for (long i = 0; i + 40 <= size; i += 8) {
    if (memcmp(bytes + i, key, 32)) continue;
    uint64_t count; memcpy(&count, bytes + i + 32, 8);
    if (result || count > 65536 || count > (uint64_t)(size-i-40)) return NULL;
    result = bytes + i + 40; *length = (uint32_t)count;
  }
  return result;
}
static int phoneme_fixture_init(PhonemeFixture *f, const char *dll, const char *model) {
  memset(f,0,sizeof(*f)); f->module = LoadLibraryA(dll); if (!f->module) return 3; f->base = (uintptr_t)f->module;
  FILE *file = fopen(model,"rb"); if (!file || fseek(file,0,SEEK_END)) return 4;
  long size = ftell(file); if (size < 40 || size > 128*1024*1024 || fseek(file,0,SEEK_SET)) return 4;
  f->bytes = malloc((size_t)size); if (!f->bytes || fread(f->bytes,1,(size_t)size,file)!=(size_t)size) return 4; fclose(file);
  const unsigned char key[32] = {0x4b,0x58,0xa5,0x29,0x6f,0x5a,0x4d,0x4d,0xbc,0x81,0x7b,0x52,0x44,0x68,0xfe,0x8c,0x64,0x1b,0x3f,0x15,0xac,0x81,0x2e,0x4c,0x8e,0xab,0x13,0x2a,0x1a,0xef,0x81,0xc3};
  uint32_t length=0; unsigned char *definitions=phoneme_fixture_resource(f->bytes,size,key,&length);
  if (!definitions || length<8 || *(uint32_t *)definitions!=52 || *(uint32_t *)(definitions+4)>1024 || 8+*(uint32_t *)(definitions+4)*52!=length) return 5;
  *(uintptr_t *)f->phoneme=f->base+0x2ee848;
  if (((int (*)(void *,void *,unsigned,unsigned short))(f->base+0x0de8e8))(f->phoneme,definitions+8,*(uint32_t *)(definitions+4),0x409)<0) return 6;
  const wchar_t *names[]={L"AX Z",L"S",L"Z",L"D",L"IH D",L"T",L"R",L"V",L"W",L"DH",L"JH",L"AX L",L"AX L ER",L"L ER",L"AX D",L"IY",L"L"};
  const unsigned offsets[]={0x10,0x28,0x30,0x38,0x48,0x50,0x58,0x60,0x68,0x70,0x78,8,0x18,0x20,0x40,0x80,0x88};
  for(unsigned i=0;i<17;i++) {
    if (((int (*)(void *,const wchar_t *,wchar_t *,unsigned))(f->base+0x0dee10))(f->phoneme,names[i],f->sequences[i],32)<0) return 7;
    *(void **)(f->segments+offsets[i])=f->sequences[i];
  }
  *(void **)(f->self+8)=f->phoneme; *(void **)(f->self+0x38)=f->segments;
  return 0;
}
static void phoneme_fixture_free(PhonemeFixture *f) { free(f->bytes); if(f->module)FreeLibrary(f->module); }
#endif
