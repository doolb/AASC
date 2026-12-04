// 只供显式参考命令运行：调用原 DLL 网络加载器，对照输出叶和属性摘要，不导出模型或授权。
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static uint64_t digest(uint64_t value, const unsigned char *bytes, size_t size)
{
    for (size_t index = 0; index < size; index++) {
        value ^= bytes[index];
        value *= 1099511628211ULL;
    }
    return value;
}

// 稳定二进制摘要：节点字段、UTF16、原属性记录，再按顺序递归子节点。
static uint64_t treeDigest(uint64_t hash, unsigned char *node, unsigned depth)
{
    if (depth > 16) exit(20);
    uint32_t type = *(uint32_t *)(node + 8);
    uint16_t count = *(uint16_t *)(node + 0x28);
    uint16_t length = type == 0 ? count : 0, children = type == 0 ? 0 : count;
    if (type > 2) exit(20);
    hash = digest(hash, node + 8, 4);
    hash = digest(hash, node + 0x18, 4);
    hash = digest(hash, node + 0x2a, 2);
    hash = digest(hash, node + 0x72, 4);
    hash = digest(hash, (void *)&length, 2);
    if (length) hash = digest(hash, *(void **)(node + 0x20), (size_t)length * 2);
    unsigned char *attributes = *(void **)(node + 0x38);
    uint16_t attributeCount = attributes ? *(uint16_t *)(attributes + 8) : 0;
    hash = digest(hash, (void *)&attributeCount, 2);
    for (unsigned index = 0; index < attributeCount; index++) {
        hash = digest(hash, (*(unsigned char ***)attributes)[index], 12);
    }
    hash = digest(hash, (void *)&children, 2);
    for (unsigned index = 0; index < children; index++) {
        hash = treeDigest(hash, (*(unsigned char ***)(node + 0x10))[index], depth + 1);
    }
    return hash;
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
    unsigned count = *(uint32_t *)(network + 0x68);
    unsigned char **groups = *(void **)(network + 0x70);
    const wchar_t *texts[] = {L"x", L" \tab c\r ", L"\u00a0abc\u3000"};
    uint64_t hash = 14695981039346656037ULL;
    uint32_t cases = 0;
    HMODULE crt = GetModuleHandleA("ucrtbase.dll");
    int (*space)(unsigned short) = crt ? (void *)GetProcAddress(crt, "iswspace") : NULL;
    if (!space) return 22;
    uint64_t spaceHash = 14695981039346656037ULL;
    for (unsigned code = 0; code < 65536; code++) {
        unsigned char value = space((unsigned short)code) != 0;
        spaceHash = digest(spaceHash, &value, 1);
    }
    printf("{\"spaceDigest\":\"%016llx\",\"groups\":[", (unsigned long long)spaceHash);
    for (unsigned group = 0; group < count; group++) {
        uint64_t groupHash = 14695981039346656037ULL;
        for (unsigned sample = 0; sample < 3; sample++) {
            unsigned char node[0xb8] = {0}, tape[0x50] = {0};
            ((void *(*)(void *))((uintptr_t)module + 0x1bed2c))(node);
            *(void **)(tape + 0x10) = (void *)texts[sample];
            *(uint16_t *)(tape + 0x18) = (uint16_t)wcslen(texts[sample]);
            typedef uint32_t (*OutputFn)(void *, void *, void *, uint16_t, uint16_t, void *);
            status = ((OutputFn)((uintptr_t)module + 0x1c0000))(groups[group], node, tape, 0,
                *(uint16_t *)(tape + 0x18), network);
            if (status) return 21;
            hash = treeDigest(hash, node, 0);
            groupHash = treeDigest(groupHash, node, 0);
            // 栈对象仅调用析构（flag=0），其子树/字符串由原DLL回收。
            ((void *(*)(void *, unsigned))(*(uintptr_t **)node)[0])(node, 0);
            cases++;
        }
        printf("%s\"%016llx\"", group ? "," : "", (unsigned long long)groupHash);
    }
    printf("],\"cases\":%u,\"digest\":\"%016llx\"}\n", cases, (unsigned long long)hash);
    return 0;
}
