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
        printf("\",\"children\":[");
        if (type != 0) for (unsigned index = 0; index < count; index++) {
            printf("%s%u", index ? "," : "", treeId((*(unsigned char ***)(node + 0x10))[index]));
        }
        printf("]}");
    }
    printf("]}");
}

int main(int argc, char **argv)
{
    if (argc != 3) return 2;
    HMODULE module = LoadLibraryA(argv[1]);
    if (!module) return 3;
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
    unsigned char *resource = NULL;
    uint32_t resourceSize = 0;
    for (long offset = 0; offset + 40 <= size; offset += 8) {
        if (memcmp(bytes + offset, key, 32)) continue;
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
    status = ((FactoryFn)((uintptr_t)module + 0x150230))(0x804, 1, resource, resourceSize, NULL, NULL, &transducer);
    if (status || !transducer) return 12;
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
        status = ((MatchFn)((uintptr_t)module + 0x14e318))(transducer, tape, 0, 2, L"sp:default", 1, &tree, &consumed);
        printf("{\"status\":%u,\"consumed\":%u,\"matched\":%s,\"tree\":", status, consumed, tree ? "true" : "false");
        printTree(tree); printf("}\n");
        fflush(stdout);
        if (tree) ((uint32_t (*)(void *))((uintptr_t)module + 0x1bef8c))(tree);
        // 输入带的虚表第0项是原析构函数；避免批量参考时积累输入对象。
        ((void *(*)(void *, unsigned))(*(uintptr_t **)tape)[0])(tape, 1);
    }
    ((void *(*)(void *, unsigned))(*(uintptr_t **)transducer)[10])(transducer, 1);
    free(bytes);
    FreeLibrary(module);
    return 0;
}
