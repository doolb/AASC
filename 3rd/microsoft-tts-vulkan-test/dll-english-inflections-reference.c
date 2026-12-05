/* 隔离原末音素及S/D追加探针，不读取授权或声学模型。 */
#include "dll-phoneme-fixture.h"
int main(int argc, char **argv) {
  if (argc != 3) return 2;
  PhonemeFixture fixture; int initialized = phoneme_fixture_init(&fixture,argv[1],argv[2]); if (initialized) return initialized;
  char line[4096], encoded[2050]; unsigned kind;
  while (fgets(line, sizeof(line), stdin)) {
    if (sscanf(line,"%u %2049s",&kind,encoded)!=2 || kind>1) return 8;
    size_t digits = strcmp(encoded,"-") ? strlen(encoded) : 0; if (digits%4 || digits>2048) return 8;
    unsigned length = (unsigned)(digits/4); wchar_t text[768] = {0};
    for (unsigned i=0;i<length;i++) { unsigned code; if (sscanf(encoded+i*4,"%4x",&code)!=1 || !code || code>65535) return 8; text[i]=(wchar_t)code; }
    unsigned last = ((unsigned short (*)(void *,const wchar_t *,size_t))(fixture.base+0x0dece0))(fixture.phoneme,text,length);
    uint32_t status = ((uint32_t (*)(void *,wchar_t *,unsigned))(fixture.base+(kind?0x1f5430:0x1f52ec)))(fixture.self,text,length-1);
    printf("%u %u ",status,last); if (!text[0]) putchar('-');
    for (unsigned i=0;i<768&&text[i];i++) printf("%04x",(unsigned)text[i]);
    putchar('\n');
  }
  if (ferror(stdin) || fflush(stdout)) return 9;
  phoneme_fixture_free(&fixture); return 0;
}
