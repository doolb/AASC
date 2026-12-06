// 隔离原CPhoneme名称转换参考；不读取授权，不参与独立运行时。
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
static unsigned char *resource(unsigned char *bytes, long size, const unsigned char *guid, uint32_t *length)
{
    unsigned char *found = NULL;
    for (long offset = 0; offset + 40 <= size; offset += 8) {
        if (memcmp(bytes + offset, guid, 32)) continue;
        uint64_t count;
        memcpy(&count, bytes + offset + 32, 8);
        if (found || count > 65536 || count > (uint64_t)(size - offset - 40)) return NULL;
        found = bytes + offset + 40;
        *length = (uint32_t)count;
    }
    return found;
}

/* 仅使用人工音素输入直接核验原1737a0；不加载声学或授权。 */
static int compare_phones(uintptr_t base,unsigned char *phoneme){
    unsigned mode,left_count,right_count,trials=0;
    while(scanf("%u %u %u",&mode,&left_count,&right_count)==3){
        if(mode>1||left_count>384||right_count>384||++trials>200000)return 9;
        uint16_t left[385]={0},right[385]={0};
        for(unsigned i=0;i<left_count;i++){unsigned code;if(scanf("%u",&code)!=1||!code||code>65535)return 9;left[i]=(uint16_t)code;}
        for(unsigned i=0;i<right_count;i++){unsigned code;if(scanf("%u",&code)!=1||!code||code>65535)return 9;right[i]=(uint16_t)code;}
        int result=((int (*)(const uint16_t *,const uint16_t *,unsigned,void *))(base+0x1737a0))(left,right,mode,phoneme);
        if(result!=0&&result!=1)return 9;
        printf("%d\n",result);
    }
    return 0;
}
/* 人工虚表仅替换词典数据来源；原查询/遍历/比较/CTTSWord写回保持执行。 */
typedef wchar_t *(__stdcall *AllocateStringFn)(const wchar_t *);
static AllocateStringFn allocate_string;
struct RnnProbeItem { uintptr_t *table;uint16_t ids[385]; };
struct RnnProbeList { uintptr_t *table;unsigned count;struct RnnProbeItem items[8]; };
struct RnnProbeDictionary { uintptr_t *table;int status;unsigned calls;struct RnnProbeList *list; };
static int rnn_probe_release(void *self){(void)self;return 0;}
static int rnn_probe_count(struct RnnProbeList *self,unsigned *count){*count=self->count;return 0;}
static int rnn_probe_item(struct RnnProbeList *self,unsigned index,void **item){if(index>=self->count)return (int)0x80070057u;*item=&self->items[index];return 0;}
static int rnn_probe_phone(struct RnnProbeItem *self,wchar_t **text){*text=allocate_string((const wchar_t *)self->ids);return *text?0:(int)0x8007000eu;}
static int rnn_probe_query(struct RnnProbeDictionary *self,const wchar_t *word,unsigned language,unsigned flags,void *attribute,void **output,unsigned filter){
    (void)attribute;self->calls++;
    if(!word||word[0]!=0x7532||word[1]||language!=2052||flags!=0||filter!=1)return (int)0x80070057u;
    if(self->status>=0)*output=self->list;
    return self->status;
}
static int rnn_writeback(uintptr_t base,unsigned char *phoneme){
    HMODULE automation=LoadLibraryA("oleaut32.dll");if(!automation)return 10;
    allocate_string=(AllocateStringFn)(uintptr_t)GetProcAddress(automation,"SysAllocString");if(!allocate_string)return 10;
    unsigned source,model_count,candidate_count,trials=0;int query_status;
    while(scanf("%u %d %u %u",&source,&query_status,&model_count,&candidate_count)==4){
        if(source>29||model_count>384||candidate_count>8||++trials>20000)return 10;
        uint16_t model[385]={0};
        for(unsigned i=0;i<model_count;i++){unsigned id;if(scanf("%u",&id)!=1||!id||id>65535)return 10;model[i]=(uint16_t)id;}
        uintptr_t item_table[9]={0},list_table[6]={0},dictionary_table[1]={(uintptr_t)rnn_probe_query};
        item_table[2]=(uintptr_t)rnn_probe_release;item_table[8]=(uintptr_t)rnn_probe_phone;
        list_table[2]=(uintptr_t)rnn_probe_release;list_table[4]=(uintptr_t)rnn_probe_count;list_table[5]=(uintptr_t)rnn_probe_item;
        struct RnnProbeList list={list_table,candidate_count,{{0}}};
        for(unsigned i=0;i<candidate_count;i++){
            unsigned count;if(scanf("%u",&count)!=1||count>384)return 10;list.items[i].table=item_table;
            for(unsigned j=0;j<count;j++){unsigned id;if(scanf("%u",&id)!=1||!id||id>65535)return 10;list.items[i].ids[j]=(uint16_t)id;}
        }
        struct RnnProbeDictionary dictionary={dictionary_table,query_status,0,&list};
        unsigned char tagger[0x80]={0},word[0x500]={0};*(uintptr_t *)(tagger+0x70)=(uintptr_t)&dictionary;*(uintptr_t *)(tagger+0x30)=(uintptr_t)phoneme;
        ((void *(*)(void *))(base+0x0f9478))(word);
        if(((int (*)(void *,const wchar_t *,size_t))(base+0x0f89c0))(word,L"\u7532",1)<0)return 10;
        *(unsigned short *)(word+0x80)=2052;
        uint16_t initial[2]={**(uint16_t **)(phoneme+0x10),0};
        if(((int (*)(void *,const uint16_t *,unsigned,unsigned))(base+0x0fa2f0))(word,initial,source,1)<0)return 10;
        uint32_t status=((uint32_t (*)(void *,void *,const uint16_t *))(base+0x12cce0))(tagger,word,model);
        const uint16_t *phones=((const uint16_t *(*)(void *))(base+0x0fa400))(word);
        printf("{\"status\":%u,\"source\":%u,\"queries\":%u,\"ids\":[",status,*(unsigned *)(word+0x380),dictionary.calls);
        for(unsigned i=0;phones&&phones[i]&&i<385;i++)printf("%s%u",i?",":"",phones[i]);
        puts("]}");
    }
    return 0;
}
/* 人工词典仅提供底层数据；执行原2132ac的分段、首候选选择和音素拼接。 */
struct HanProbeEntry { wchar_t text[129];int status;struct RnnProbeList list; };
struct HanProbeDictionary { uintptr_t *table;unsigned count,calls;struct HanProbeEntry entries[16];wchar_t queries[1024][129]; };
static int han_probe_query(struct HanProbeDictionary *self,const wchar_t *word,unsigned language,unsigned flags,void *attribute,void **output,unsigned filter){
    (void)attribute;
    if(!word||wcslen(word)>127||self->calls>=1024||language!=2052||flags||filter!=1)return (int)0x80070057u;
    wcscpy(self->queries[self->calls++],word);
    for(unsigned i=0;i<self->count;i++)if(!wcscmp(word,self->entries[i].text)){
        if(self->entries[i].status>=0)*output=&self->entries[i].list;
        return self->entries[i].status;
    }
    return (int)0x80048017u;
}
static int han_fallback(uintptr_t base,unsigned char *phoneme){
    HMODULE automation=LoadLibraryA("oleaut32.dll");if(!automation)return 11;
    allocate_string=(AllocateStringFn)(uintptr_t)GetProcAddress(automation,"SysAllocString");if(!allocate_string)return 11;
    for(unsigned i=0;i<*(unsigned *)(phoneme+0x18);i++){
        unsigned char *record=*(unsigned char **)(phoneme+0x10)+i*52;
        if(!wcscmp((wchar_t *)(record+2),L"-"))*(uint16_t *)(phoneme+0x20)=*(uint16_t *)record;
        if(!wcscmp((wchar_t *)(record+2),L"&"))*(uint16_t *)(phoneme+0x22)=*(uint16_t *)record;
    }
    unsigned length,capacity,count,trials=0;
    while(scanf("%u %u %u",&length,&capacity,&count)==3){
        if(length>127||capacity>4096||count>16||++trials>10000)return 11;
        wchar_t text[129]={0};uint16_t output[4097]={0};
        for(unsigned i=0;i<length;i++){unsigned code;if(scanf("%u",&code)!=1||code<0x4e00||code>0x9fa5)return 11;text[i]=(wchar_t)code;}
        uintptr_t item_table[9]={0},list_table[6]={0},dictionary_table[1]={(uintptr_t)han_probe_query};
        item_table[2]=(uintptr_t)rnn_probe_release;item_table[8]=(uintptr_t)rnn_probe_phone;
        list_table[2]=(uintptr_t)rnn_probe_release;list_table[4]=(uintptr_t)rnn_probe_count;list_table[5]=(uintptr_t)rnn_probe_item;
        struct HanProbeDictionary *dictionary=calloc(1,sizeof(*dictionary));if(!dictionary)return 11;dictionary->table=dictionary_table;dictionary->count=count;
        for(unsigned i=0;i<count;i++){
            unsigned chars,phones;int status;if(scanf("%u %d %u",&chars,&status,&phones)!=3||!chars||chars>127||phones>383)return 11;
            struct HanProbeEntry *entry=&dictionary->entries[i];entry->status=status;entry->list.table=list_table;entry->list.count=1;entry->list.items[0].table=item_table;
            for(unsigned j=0;j<chars;j++){unsigned code;if(scanf("%u",&code)!=1||code<0x4e00||code>0x9fa5)return 11;entry->text[j]=(wchar_t)code;}
            for(unsigned j=0;j<phones;j++){unsigned code;if(scanf("%u",&code)!=1||!code||code>65535)return 11;entry->list.items[0].ids[j]=(uint16_t)code;}
        }
        unsigned char manager[0x28]={0},scope[0x30]={0};
        *(uintptr_t *)(manager+8)=(uintptr_t)dictionary;*(uint16_t *)(manager+0x10)=2052;*(uintptr_t *)(manager+0x18)=(uintptr_t)phoneme;*(uint16_t *)(manager+0x20)=80;
        ((void *(*)(void *,const wchar_t *))(base+0x0551b0))(scope,L"");
        uint32_t status=((uint32_t (*)(void *,const wchar_t *,void *,uint16_t *,unsigned))(base+0x2132ac))(manager,text,scope,output,capacity);
        printf("{\"status\":%u,\"ids\":[",status);
        for(unsigned i=0;output[i]&&i<4096;i++)printf("%s%u",i?",":"",output[i]);
        printf("],\"queries\":[");
        for(unsigned i=0;i<dictionary->calls;i++){printf("%s[",i?",":"");for(unsigned j=0;dictionary->queries[i][j];j++)printf("%s%u",j?",":"",(unsigned)dictionary->queries[i][j]);printf("]");}
        puts("]}");free(dictionary);
    }
    return 0;
}
static int writeback(uintptr_t base, unsigned char *phoneme) {
    unsigned source, count, trials = 0;
    while (scanf("%u %u", &source, &count) == 2) {
        if (source > 29 || !count || count > 8192 || ++trials > 10000) return 7;
        wchar_t label[8193] = {0}; float confidence;
        for (unsigned i = 0; i < count; i++) { unsigned code; if (scanf("%x", &code) != 1 || !code || code > 65535) return 7; label[i] = (wchar_t)code; }
        if (scanf("%f", &confidence) != 1 || !(confidence >= 0 && confidence <= 1)) return 7;
        unsigned char word[0x500] = {0}, manager[0x108] = {0}, result[8] = {0}; uintptr_t runtime[9] = {0}, tagger[12] = {0};
        wchar_t *labels[1] = {label}; *(uintptr_t *)(manager + 0x80) = (uintptr_t)labels;
        tagger[1] = (uintptr_t)manager; tagger[9] = (uintptr_t)phoneme;
        memcpy(result + 4, &confidence, 4); runtime[3] = (uintptr_t)result;
        ((void *(*)(void *))(base + 0x0f9478))(word);
        uint16_t initial[2] = {**(uint16_t **)(phoneme + 0x10), 0};
        if (((int (*)(void *, uint16_t *, unsigned, unsigned))(base + 0x0fa2f0))(word, initial, source, 1) < 0) return 8;
        uint32_t status = ((uint32_t (*)(void *, void *, void *, void *))(base + 0x1a3c20))(tagger, word, word, runtime);
        const uint16_t *phones = ((uint16_t *(*)(void *))(base + 0x0fa400))(word);
        printf("{\"status\":%u,\"source\":%u,\"confidence\":%.9g,\"ids\":[", status, *(unsigned *)(word + 0x380), *(float *)(word + 0x448));
        for (unsigned i = 0; phones && phones[i] && i < 385; i++) printf("%s%u", i ? "," : "", phones[i]);
        puts("]}");
    }
    return 0;
}
int main(int argc, char **argv) {
    if (argc != 3 && argc != 4) return 2;
    HMODULE module = LoadLibraryA(argv[1]); if (!module) return 3;
    FILE *file = fopen(argv[2], "rb"); if (!file || fseek(file, 0, SEEK_END)) return 4;
    long size = ftell(file); if (size < 40 || size > 128 * 1024 * 1024 || fseek(file, 0, SEEK_SET)) return 4;
    unsigned char *bytes = malloc(size); if (!bytes || fread(bytes, 1, size, file) != (size_t)size) return 4;
    fclose(file);
    const unsigned char key[32] = {0x4b,0x58,0xa5,0x29,0x6f,0x5a,0x4d,0x4d,0xbc,0x81,0x7b,0x52,0x44,0x68,0xfe,0x8c,0x64,0x1b,0x3f,0x15,0xac,0x81,0x2e,0x4c,0x8e,0xab,0x13,0x2a,0x1a,0xef,0x81,0xc3};
    uint32_t length = 0; unsigned char *phones = resource(bytes, size, key, &length);
    if (!phones || length < 8 || *(uint32_t *)phones != 52 || *(uint32_t *)(phones + 4) > 1024 || 8 + *(uint32_t *)(phones + 4) * 52 != length) return 5;
    unsigned char phoneme[0x90] = {0}; *(uintptr_t *)phoneme = (uintptr_t)module + 0x2ee848;
    *(uintptr_t *)(phoneme + 0x10) = (uintptr_t)(phones + 8); memcpy(phoneme + 0x18, phones + 4, 4);
    if (argc == 4 && strcmp(argv[3], "writeback") == 0) return writeback((uintptr_t)module, phoneme);
    if(argc==4&&strcmp(argv[3],"han-fallback")==0)return han_fallback((uintptr_t)module,phoneme);
    if(argc==4&&strcmp(argv[3],"rnn-writeback")==0)return rnn_writeback((uintptr_t)module,phoneme);
    if (argc == 4 && strcmp(argv[3], "compare") == 0) return compare_phones((uintptr_t)module, phoneme);
    unsigned capacity, count, trials = 0;
    while (scanf("%u %u", &capacity, &count) == 2) {
        if (!capacity || capacity > 4096 || count > 65536 || ++trials > 10000) return 6;
        wchar_t text[65537] = {0}; uint16_t output[4096];
        for (unsigned i = 0; i < 4096; i++) output[i] = 0x7777;
        for (unsigned i = 0; i < count; i++) { unsigned code; if (scanf("%x", &code) != 1 || !code || code > 65535) return 6; text[i] = (wchar_t)code; }
        uint32_t status = ((uint32_t (*)(void *, wchar_t *, uint16_t *, unsigned))((uintptr_t)module + 0x0dee10))(phoneme, text, output, capacity);
        printf("{\"status\":%u,\"ids\":[", status);
        unsigned at = 0;
        while (at < capacity && output[at] && output[at] != 0x7777) { printf("%s%u", at ? "," : "", output[at]); at++; }
        printf("],\"terminated\":%s}\n", at < capacity && !output[at] ? "true" : "false");
    }
    free(bytes); return 0;
}
