// 只供显式前缀参考命令运行；输出原匹配状态和消费长度，不导出模型或授权。
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// 原输出可共享子节点；按指针去重传输，避免重复展开造成指数大小。
static unsigned char *treeNodes[60000], *treeKeys[131072];
static unsigned treeIds[131072], treeCount;
static unsigned treeId(unsigned char *node)
{
    if (!node) exit(15);
    size_t slot = (((uintptr_t)node >> 4) * 2654435761U) & 131071;
    while (treeKeys[slot] && treeKeys[slot] != node) slot = (slot + 1) & 131071;
    if (treeKeys[slot]) return treeIds[slot];
    if (treeCount >= 60000) exit(15);
    treeKeys[slot] = node; treeIds[slot] = treeCount; treeNodes[treeCount] = node;
    return treeCount++;
}
static void printTree(unsigned char *root)
{
    if (!root) { printf("null"); return; }
    memset(treeKeys, 0, sizeof(treeKeys)); treeCount = 0;
    treeId(root); printf("{\"root\":0,\"nodes\":[");
    for (unsigned id = 0; id < treeCount; id++) {
        unsigned char *node = treeNodes[id];
        uint32_t type = *(uint32_t *)(node + 8);
        uint16_t count = *(uint16_t *)(node + 0x28);
        if (type > 2) exit(15);
        printf("%s{\"type\":%u,\"cost\":%u,\"textHex\":\"", id ? "," : "", type, *(uint16_t *)(node + 0x2a));
        if (type == 0) {
            uint16_t *text = *(void **)(node + 0x20);
            for (unsigned index = 0; index < count; index++) printf("%04x", text[index]);
        }
        printf("\",\"rule\":%u,\"break\":%u,\"start\":%u,\"end\":%u,\"flag\":%u,\"scopeFlag\":%u,\"attributes\":[",
            *(uint16_t *)(node + 0x34), *(uint32_t *)(node + 0x18), *(uint16_t *)(node + 0x72),
            *(uint16_t *)(node + 0x74), *(uint32_t *)(node + 0x30), *(uint32_t *)(node + 0x78));
        unsigned char *attrs = *(void **)(node + 0x38);
        unsigned attrCount = attrs ? *(uint16_t *)(attrs + 8) : 0;
        if (attrCount > 4096) exit(15);
        for (unsigned a = 0; a < attrCount; a++) {
            unsigned char *value = (*(unsigned char ***)attrs)[a];
            printf("%s[", a ? "," : "");
            for (unsigned b = 0; b < 12; b++) printf("%s%u", b ? "," : "", value[b]);
            printf("]");
        }
        printf("],\"children\":[");
        if (type != 0) for (unsigned index = 0; index < count; index++) {
            printf("%s%u", index ? "," : "", treeId((*(unsigned char ***)(node + 0x10))[index]));
        }
        printf("]}");
    }
    printf("]}");
}

// 只在显式 stages 参考模式安装内存观察器；不修改磁盘 DLL。
static unsigned char *pruneEntry, pruneOriginal[12], pruneJump[12];
static unsigned stageCount;
static void patchPrune(const unsigned char *bytes)
{
    DWORD old, ignored;
    if (!VirtualProtect(pruneEntry, 12, PAGE_EXECUTE_READWRITE, &old)) exit(16);
    memcpy(pruneEntry, bytes, 12);
    FlushInstructionCache(GetCurrentProcess(), pruneEntry, 12);
    if (!VirtualProtect(pruneEntry, 12, old, &ignored)) exit(16);
}
static void printForest(unsigned char *root, int reset)
{
    if (reset) { memset(treeKeys, 0, sizeof(treeKeys)); treeCount = 0; }
    treeId(root); printf("{\"root\":0,\"nodes\":[");
    unsigned links = 0;
    for (unsigned id = 0; id < treeCount; id++) {
        unsigned char *node = treeNodes[id];
        unsigned count = *(uint16_t *)(node + 0x10), type = *(uint32_t *)(node + 0xc);
        links += count;
        if (count > 32767 || links > 200000 || type > 1) exit(17);
        printf("%s{\"rule\":%u,\"token\":%u,\"start\":%u,\"end\":%u,\"cost\":%u,\"type\":%u,\"active\":%u,\"children\":[", id ? "," : "",
            *(uint16_t *)node, *(uint16_t *)(node + 2), *(uint16_t *)(node + 4), *(uint16_t *)(node + 6),
            *(uint16_t *)(node + 8), type, *(uint16_t *)(node + 0x12));
        for (unsigned index = 0; index < count; index++) printf("%s%u", index ? "," : "", treeId((*(unsigned char ***)(node + 0x18))[index]));
        printf("]}");
    }
    printf("]}");
}
static uint32_t observePrune(void *context, unsigned char *root, void *output, void *count)
{
    if (++stageCount > 8) exit(17);
    printf("%s{\"before\":", stageCount > 1 ? "," : ""); printForest(root, 1);
    patchPrune(pruneOriginal);
    uint32_t status = ((uint32_t (*)(void *, void *, void *, void *))pruneEntry)(context, root, output, count);
    printf(",\"after\":"); printForest(root, 0); printf("}");
    patchPrune(pruneJump);
    return status;
}
static void installPrune(HMODULE module)
{
    pruneEntry = (unsigned char *)module + 0x1519b4;
    memcpy(pruneOriginal, pruneEntry, 12);
    pruneJump[0] = 0x48; pruneJump[1] = 0xb8;
    uintptr_t target = (uintptr_t)observePrune;
    memcpy(pruneJump + 2, &target, 8); pruneJump[10] = 0xff; pruneJump[11] = 0xe0;
    patchPrune(pruneJump);
}

static void printNormalized(HMODULE module, void *tree, uint16_t language)
{
    printf(",\"normalizedHex\":\"");
    if (tree) {
        void *output = NULL, *result = NULL;
        wchar_t *text = NULL;
        uint32_t status = ((uint32_t (*)(void **))((uintptr_t)module + 0x152e6c))(&output);
        if (status || !output) exit(18);
        uintptr_t *vt = *(uintptr_t **)output;
        status = ((uint32_t (*)(void *, uint16_t))vt[0xf0 / 8])(output, language);
        if (!status) status = ((uint32_t (*)(void *, void *))vt[0xc8 / 8])(output, tree);
        if (!status) status = ((uint32_t (*)(void *, int))vt[0xc0 / 8])(output, 1);
        if (!status) status = ((uint32_t (*)(void *, void **))vt[0x28 / 8])(output, &result);
        if (status || !result) exit(18);
        status = ((uint32_t (*)(void *, wchar_t **))(*(uintptr_t **)result)[4])(result, &text);
        if (status) exit(18);
        if (text) for (unsigned i = 0; text[i]; i++) { if (i >= 8192) exit(18); printf("%04x", (uint16_t)text[i]); }
        ((uint32_t (*)(void *))(*(uintptr_t **)result)[2])(result);
        ((uint32_t (*)(void *))vt[2])(output);
    }
    printf("\"");
}

/* 隔离读取原输出对象的最终属性对；不保存语言包或输出树。 */
static void printResultAttributes(HMODULE module, void *tree, uint16_t language)
{
    printf(",\"resultAttributes\":[");
    if (tree) {
        void *output = NULL, *result = NULL;
        uint32_t status = ((uint32_t (*)(void **))((uintptr_t)module + 0x152e6c))(&output);
        if (status || !output) exit(18);
        uintptr_t *vt = *(uintptr_t **)output;
        status = ((uint32_t (*)(void *, uint16_t))vt[0xf0 / 8])(output, language);
        if (!status) status = ((uint32_t (*)(void *, void *))vt[0xc8 / 8])(output, tree);
        if (!status) status = ((uint32_t (*)(void *, int))vt[0xc0 / 8])(output, 1);
        if (!status) status = ((uint32_t (*)(void *, void **))vt[0x28 / 8])(output, &result);
        if (status || !result) exit(18);
        uintptr_t *rvt = *(uintptr_t **)result;
        uint32_t count = 0;
        status = ((uint32_t (*)(void *, uint32_t *))rvt[5])(result, &count);
        if (status || count > 1024) exit(18);
        for (uint32_t index = 0; index < count; index++) {
            uint32_t pair = 0;
            if (((uint32_t (*)(void *, uint32_t, uint32_t *))rvt[6])(result, index, &pair)) exit(18);
            printf("%s[%u,%u]", index ? "," : "", pair & 0xffff, pair >> 16);
        }
        ((uint32_t (*)(void *))rvt[2])(result);
        ((uint32_t (*)(void *))vt[2])(output);
    }
    printf("]");
}

int main(int argc, char **argv)
{
    if (argc != 3 && argc != 4) return 2;
    int stages = argc == 4 && strcmp(argv[3], "stages") == 0;
    int caseNetwork = argc == 4 && strcmp(argv[3], "case-network") == 0;
    int resultAttributes = argc == 4 && strcmp(argv[3], "detector-attributes") == 0;
    int detector = resultAttributes || (argc == 4 && strcmp(argv[3], "detector") == 0);
    uint16_t language = strstr(argv[2], "MSTTSLocEnUS.dat") ? 0x409 : 0x804;
    HMODULE module = LoadLibraryA(argv[1]);
    if (!module) return 3;
    // 单独核对原CRT的全部UTF16字母分类；输出仅供本机隔离比较。
    if (argc == 4 && strcmp(argv[3], "alpha") == 0) {
        HMODULE crt = LoadLibraryA("ucrtbase.dll");
        if (!crt) return 15;
        int (*classify)(unsigned short) = (void *)GetProcAddress(crt, "iswalpha");
        if (!classify) return 15;
        for (unsigned index = 0; index < 65536; index++) putchar(classify(index) ? '1' : '0');
        putchar('\n');
        FreeLibrary(crt); FreeLibrary(module); return 0;
    }
    FILE *file = fopen(argv[2], "rb");
    if (!file || fseek(file, 0, SEEK_END)) return 4;
    long size = ftell(file);
    if (size < 40 || size > 128 * 1024 * 1024 || fseek(file, 0, SEEK_SET)) return 4;
    unsigned char *bytes = malloc((size_t)size);
    if (!bytes || fread(bytes, 1, (size_t)size, file) != (size_t)size) return 4;
    fclose(file);
    const unsigned char key[32] = {
        0xab,0x41,0x58,0x7d,0x6f,0x51,0xc0,0x42,0xa6,0x4c,0xc6,0xe3,0x16,0x66,0x68,0xd2,
        0x01,0x07,0x8d,0xea,0xfd,0xb3,0x46,0x42,0x98,0x36,0x25,0xc1,0x5b,0x96,0x23,0x0d
    };
    const unsigned char caseKey[32] = {
        0x9a,0x56,0xa6,0x19,0x1f,0xbf,0x8d,0x4e,0xa1,0x3e,0xf2,0xda,0xf5,0x7d,0xd6,0x6b,
        0x01,0x07,0x8d,0xea,0xfd,0xb3,0x46,0x42,0x98,0x36,0x25,0xc1,0x5b,0x96,0x23,0x0d
    };
    unsigned char *resource = NULL;
    uint32_t resourceSize = 0;
    for (long offset = 0; offset + 40 <= size; offset += 8) {
        if (memcmp(bytes + offset, caseNetwork ? caseKey : key, 32)) continue;
        uint64_t length;
        memcpy(&length, bytes + offset + 32, 8);
        if (resource || length > 32 * 1024 * 1024 || length > (uint64_t)(size - offset - 40)) return 5;
        resource = bytes + offset + 40;
        resourceSize = (uint32_t)length;
    }
    if (!resource) return 5;
    // 使用原构造器和原内存读取函数。只读模式保留原资源作为后备，进程结束前不释放。
    unsigned char network[0x128] = {0}, reader[0x20] = {0};
    ((void *(*)(void *))((uintptr_t)module + 0x1c0a54))(network);
    *(void **)(reader + 8) = resource;
    *(uint32_t *)(reader + 0x10) = resourceSize;
    uint32_t status = ((uint32_t (*)(void *, void *, uint32_t))((uintptr_t)module + 0x1c0fb4))(network, reader, 0);
    if (status || *(uint32_t *)(reader + 0x14) != resourceSize) return 6;

    // 对照固定中文普通输入：原构造、输入带、匹配和释放均调用原方法。
    void *transducer = NULL;
    typedef uint32_t (*FactoryFn)(uint16_t, int, void *, uint32_t, void *, void *, void **);
    status = ((FactoryFn)((uintptr_t)module + 0x150230))(language, caseNetwork ? 0 : 1, resource, resourceSize, NULL, NULL, &transducer);
    if (status || !transducer) return 12;
    if (stages) installPrune(module);
    char line[8192];
    unsigned cases = 0;
    while (fgets(line, sizeof(line), stdin)) {
        if (++cases > 4096) return 13;
        size_t length = strcspn(line, "\r\n");
        line[length] = 0;
        wchar_t text[1025];
        if (!length || !MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, line, -1, text, 1025)) return 13;
        void *tape = NULL, *tree = NULL;
        uint16_t consumed = 0;
        typedef uint32_t (*InputFn)(void *, void *, int, void **, void *, int);
        status = ((InputFn)((uintptr_t)module + 0x14a260))(transducer, text, 0, &tape, NULL, 0);
        if (status || !tape) return 14;
        typedef uint32_t (*MatchFn)(void *, void *, uint16_t, uint32_t, void *, int, void **, uint16_t *);
        stageCount = 0;
        if (stages) printf("{\"forests\":[");
        status = ((MatchFn)((uintptr_t)module + 0x14e318))(transducer, tape, 0, caseNetwork ? 0 : detector ? 1 : 2,
                                                          caseNetwork || detector ? NULL : L"sp:default", 1, &tree, &consumed);
        if (stages) printf("],"); else printf("{");
        printf("\"status\":%u,\"consumed\":%u,\"matched\":%s,\"tree\":", status, consumed, tree ? "true" : "false");
        printTree(tree);
        if (stages || caseNetwork) printNormalized(module, tree, language);
        if (resultAttributes) printResultAttributes(module, tree, language);
        printf("}\n");
        fflush(stdout);
        if (tree) ((uint32_t (*)(void *))((uintptr_t)module + 0x1bef8c))(tree);
        // 输入带的虚表第0项是原析构函数；避免批量参考时积累输入对象。
        ((void *(*)(void *, unsigned))(*(uintptr_t **)tape)[0])(tape, 1);
    }
    ((void *(*)(void *, unsigned))(*(uintptr_t **)transducer)[10])(transducer, 1);
    free(bytes);
    if (stages) patchPrune(pruneOriginal);
    FreeLibrary(module);
    return 0;
}
