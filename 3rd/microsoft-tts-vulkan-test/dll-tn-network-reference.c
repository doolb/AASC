// 只供显式参考命令运行：调用原 DLL 网络加载器，输出摘要，不导出模型或授权。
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
    printf("{\"status\":%u,\"bytes\":%u,\"versions\":[%u,%u],\"markers\":[%u,%u],\"tables\":[",
        status, resourceSize, *(uint32_t *)(network + 0xe4), *(uint32_t *)(network + 0xe8),
        *(uint16_t *)(network + 0xd0), *(uint16_t *)(network + 0xd2));
    const unsigned strides[] = {64, 12, 16, 4, 28, 8, 4, 12};
    for (unsigned table = 0; table < 8; table++) {
        unsigned count = table ? *(uint32_t *)(network + 0x38 + table * 16) : *(uint16_t *)(network + 0x38);
        if (count > 500000) return 7;
        unsigned char **records = *(void **)(network + 0x40 + table * 16);
        uint64_t value = 14695981039346656037ULL;
        for (unsigned index = 0; index < count; index++) value = digest(value, records[index], strides[table]);
        printf("%s{\"count\":%u,\"digest\":\"%016llx\"}", table ? "," : "", count, (unsigned long long)value);
    }
    printf("],\"pools\":[");
    for (unsigned index = 0; index < 3; index++) {
        unsigned char *pool = *(void **)(network + 0xb8 + index * 8);
        unsigned count = pool ? *(uint32_t *)(pool + 4) : 0;
        unsigned length = count * (index == 2 ? 1 : 2);
        if (length > resourceSize) return 7;
        uint64_t value = pool ? digest(14695981039346656037ULL, *(void **)(pool + 16), length) : 14695981039346656037ULL;
        printf("%s{\"bytes\":%u,\"digest\":\"%016llx\"}", index ? "," : "", length, (unsigned long long)value);
    }
    printf("],\"startFilter\":{");
    const uint16_t extra[] = {0xa0,0xe9,0x3000,0x3002,0x4e00,0x4e8c,0x4eba,0x4f60,
        0x516b,0x5929,0x5e74,0x91cd,0xff10,0xff21,0xd83d,0xde00,0xffff};
    uint64_t gateDigest = 14695981039346656037ULL;
    uint32_t gateCases = 0;
    unsigned char tape[0x50] = {0};
    uint16_t input[2] = {0,0};
    *(void **)(tape + 0x10) = input;
    typedef unsigned char (*GateFn)(void *, void *, uint16_t, uint16_t);
    GateFn gate = (GateFn)((uintptr_t)module + 0x1c18c0);
    unsigned ruleCount = *(uint16_t *)(network + 0x38);
    for (unsigned rule = 0; rule < ruleCount; rule++) {
        *(uint32_t *)(tape + 8) = 0;
        *(uint16_t *)(tape + 0x18) = 1;
        for (unsigned index = 0; index < 127 + sizeof(extra) / sizeof(extra[0]); index++) {
            input[0] = index < 127 ? (uint16_t)(index + 1) : extra[index - 127];
            unsigned char result = gate(network, tape, 0, (uint16_t)rule) ? 1 : 0;
            gateDigest = digest(gateDigest, &result, 1); gateCases++;
        }
        for (unsigned structured = 0; structured < 2; structured++) {
            *(uint32_t *)(tape + 8) = structured;
            unsigned char result = gate(network, tape, 1, (uint16_t)rule) ? 1 : 0;
            gateDigest = digest(gateDigest, &result, 1); gateCases++;
        }
    }
    printf("\"cases\":%u,\"digest\":\"%016llx\"}}\n", gateCases, (unsigned long long)gateDigest);
    // 原对象持有资源视图；由隔离进程统一回收，避免跨 CRT 释放原对象。
    return 0;
}
