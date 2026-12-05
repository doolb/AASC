// 隔离验证原跨语言候选准备；本机语言资源只存在进程内。
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct Token {
    wchar_t *word; uint16_t tag, pad; uint32_t kind;
    uint16_t *candidates; uint64_t count; unsigned char reserved[16];
    uint16_t *variants; uint64_t variantCount; unsigned char reserved2[16];
    struct Token *next;
} Token;
static uint32_t u32(const unsigned char *p) { uint32_t v; memcpy(&v,p,4); return v; }
static unsigned char *readFile(const char *name, long *size) {
    FILE *f=fopen(name,"rb"); if (!f || fseek(f,0,SEEK_END)) return NULL;
    *size=ftell(f); if (*size<40 || *size>128*1024*1024 || fseek(f,0,SEEK_SET)) return NULL;
    unsigned char *data=malloc((size_t)*size); if (!data || fread(data,1,(size_t)*size,f)!=(size_t)*size) return NULL;
    fclose(f); return data;
}
static unsigned char *resource(unsigned char *bytes,long size,const unsigned char *key,uint32_t *length) {
    unsigned char *found=NULL;
    for (long offset=0; offset+40<=size; offset+=8) {
        if (memcmp(bytes+offset,key,32)) continue;
        uint64_t n; memcpy(&n,bytes+offset+32,8);
        if (found || n>32*1024*1024 || n>(uint64_t)(size-offset-40)) return NULL;
        found=bytes+offset+40; *length=(uint32_t)n;
    }
    return found;
}
static const unsigned char lexKey[32]={0x46,0x1f,0xd7,0x7b,0xb1,0xe7,0x64,0x45,0xad,0xee,0x81,0x35,0x48,0x18,0xa3,0x03,0x02,0x9c,0xa9,0xf9,0x90,0x65,0x86,0x45,0x9e,0xb4,0x45,0x76,0x90,0xc1,0xa3,0xc4};
static const unsigned char baseKey[32]={0xd1,0xd1,0x1f,0xf8,0xec,0x6f,0x0d,0x4e,0x88,0x93,0xf4,0xb9,0x41,0x52,0xd5,0xb0,0xb2,0x48,0x13,0xed,0x15,0xfa,0xea,0x49,0x99,0x14,0xb2,0x63,0x33,0x24,0xee,0x48};
static const unsigned char networkKey[32]={0x3c,0xaa,0x58,0x77,0x1f,0xb0,0x9e,0x45,0x83,0x79,0x38,0x84,0x18,0x9a,0xa9,0x09,0x01,0x07,0x8d,0xea,0xfd,0xb3,0x46,0x42,0x98,0x36,0x25,0xc1,0x5b,0x96,0x23,0x0d};
static void *loadLex(HMODULE module,unsigned char *bytes,long size) {
    uint32_t length=0; unsigned char *data=resource(bytes,size,lexKey,&length); void *object=NULL;
    if (!data || ((int (*)(void *,int,void **))((uintptr_t)module+0x207e08))(data,length,&object)<0) return NULL;
    return object;
}
int main(int argc,char **argv) {
    if (argc!=4) return 2;
    HMODULE module=LoadLibraryA(argv[1]); if (!module) return 3;
    long enSize=0,zhSize=0; unsigned char *en=readFile(argv[2],&enSize),*zh=readFile(argv[3],&zhSize);
    if (!en || !zh) return 4;
    void *enLex=loadLex(module,en,enSize),*zhLex=loadLex(module,zh,zhSize),*table=NULL; uint32_t tableSize=0,baseSize=0,networkSize=0;
    unsigned char *bases=resource(zh,zhSize,baseKey,&baseSize),*network=resource(zh,zhSize,networkKey,&networkSize);
    if (!enLex || !zhLex || !bases || baseSize<4 || u32(bases)>4096 || baseSize!=4+u32(bases)*2 || !network) return 5;
    if (((int (*)(void *,void **,uint32_t *))((uintptr_t)module+0x2067a0))(zhLex,&table,&tableSize)<0 || !table || tableSize%10 || tableSize/10>4096) return 5;
    unsigned char manager[0x70]={0}; *(void **)(manager+8)=zhLex; *(void **)(manager+0x10)=table;
    *(uint32_t *)(manager+0x18)=tableSize/10; *(uint32_t *)(manager+0x28)=u32(bases); *(void **)(manager+0x30)=bases+4;
    unsigned char *definitions=calloc(tableSize/10,24); if (!definitions) return 5;
    uint64_t count=0; uint16_t defaultTag=65535;
    for (unsigned i=0;i<tableSize/10;i++) {
        wchar_t *name=NULL; unsigned char definition[24]={0};
        if (((int (*)(void *,uint16_t,wchar_t **))((uintptr_t)module+0x206770))(zhLex,i,&name)<0) return 6;
        uint32_t status=((uint32_t (*)(void *,uint16_t,void *))((uintptr_t)module+0x1a3770))(manager,i,definition);
        if (!status) { memcpy(definitions+count++*24,definition,24); if (name && wcscmp(name,L"unknown")==0) defaultTag=i; }
    }
    if (defaultTag==65535) return 6;
    unsigned char mapping[32]={0}; *(uintptr_t *)mapping=(uintptr_t)module+0x2f39d8;
    *(uint32_t *)(mapping+8)=1; *(uint16_t *)(mapping+12)=defaultTag;
    *(void **)(mapping+16)=definitions; *(uint64_t *)(mapping+24)=count;
    typedef uint32_t (*FactoryFn)(uint16_t,int,void *,uint32_t,void *,void *,void **);
    void *transducer=NULL;
    if (((FactoryFn)((uintptr_t)module+0x150230))(2052,0,network,networkSize,NULL,NULL,&transducer) || !transducer) return 7;
    uintptr_t *vtable=*(uintptr_t **)transducer;
    if (((uint32_t (*)(void *,const wchar_t *))vtable[8])(transducer,L"Native")) return 7;
    struct { void *transducer; } converter={transducer};
    char line[1024]; unsigned cases=0;
    while (fgets(line,sizeof(line),stdin)) {
        if (++cases>4096) return 8;
        line[strcspn(line,"\r\n")]=0; wchar_t word[128];
        if (!line[0] || !MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,line,-1,word,128)) return 8;
        void *entry=NULL;
        uint32_t status=((uint32_t (*)(void *,wchar_t *,uint16_t,uint32_t,int,void **))((uintptr_t)module+0x206b40))(enLex,word,0,0,0,&entry);
        Token token={0}; token.word=word; token.tag=defaultTag; uint32_t prepared=0;
        if (entry) prepared=((uint32_t (*)(void *,void *,void *,uint16_t,void *))((uintptr_t)module+0x1ef984))(&token,entry,mapping,defaultTag,&converter);
        if (token.variantCount>512 || token.count>512) return 9;
        printf("{\"status\":%u,\"prepared\":%u,\"found\":%s,\"variants\":[",status,prepared,entry?"true":"false");
        for (unsigned i=0;i<token.variantCount;i++) printf("%s%u",i?",":"",token.variants[i]);
        printf("],\"candidates\":["); for (unsigned i=0;i<token.count;i++) printf("%s%u",i?",":"",token.candidates[i]);
        printf("]}\n");
        if (entry) ((uint32_t (*)(void *))(*(uintptr_t **)entry)[2])(entry);
    }
    if (ferror(stdout)) return 9;
    ((void *(*)(void *,unsigned))vtable[10])(transducer,1);
    free(definitions); free(en); free(zh); FreeLibrary(module); return 0;
}
