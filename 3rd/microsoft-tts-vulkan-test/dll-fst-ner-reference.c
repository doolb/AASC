// 仅用于隔离采集原 DLL 的白名单匹配结果，不参与独立 CPU 推理。
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct { uintptr_t *vtable; const unsigned char *bytes; size_t length, position; } ByteReader;

static int readBytes(ByteReader *reader, void *output, uint32_t length)
{
    if (length > reader->length - reader->position) return (int)0x80070057u;
    memcpy(output, reader->bytes + reader->position, length);
    reader->position += length;
    return 0;
}

static void emitInteger(uintptr_t base, const unsigned char *bytes, size_t length, int first)
{
    uintptr_t methods[1] = {(uintptr_t)readBytes};
    ByteReader reader = {methods, bytes, length, 0};
    int consumed = 0;
    int value = ((int (*)(void *, int *))(base + 0x286ec8))(&reader, &consumed);
    printf("%s[%d,%d]", first ? "" : ",", value, consumed);
}

static uint32_t nextRandom(uint32_t *state)
{
    *state ^= *state << 13; *state ^= *state >> 17; *state ^= *state << 5;
    return *state;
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
    unsigned char *data = malloc((size_t)size);
    if (!data || fread(data, 1, (size_t)size, file) != (size_t)size) return 4;
    fclose(file);
    const unsigned char key[16] = {0x32,0xc5,0x34,0x26,0xab,0x70,0x3b,0x49,
                                   0xbb,0x84,0x29,0xf8,0xdd,0x22,0x6a,0x00};
    unsigned char *resource = NULL;
    uint64_t length = 0;
    for (long offset = 0; offset + 40 <= size; offset += 8) {
        if (memcmp(data + offset, key, 16) || memcmp(data + offset + 16, key, 16)) continue;
        if (resource) return 5;
        memcpy(&length, data + offset + 32, 8);
        if (!length || length > 32 * 1024 * 1024 || length > (uint64_t)(size - offset - 40)) return 5;
        resource = data + offset + 40;
    }
    if (!resource) return 5;
    uintptr_t base = (uintptr_t)module;
    void *matcher = NULL;
    int status = ((int (*)(void **, const wchar_t *))(base + 0x1f1744))(&matcher, L"AASC-isolated-ner");
    if (status < 0 || !matcher) return 6;
    void *loader = (char *)matcher + 0x18;
    uintptr_t *vtable = *(uintptr_t **)loader;
    status = ((int (*)(void *, void *, uint32_t))vtable[2])(loader, resource, (uint32_t)length);
    if (status < 0 || !*(void **)((char *)matcher + 0x38)) return 7;
    // 装载后的原字段供独立头解析器比较，不输出语言数据或授权。
    unsigned char *networks = **(unsigned char ***)((char *)matcher + 0x38);
    if (!networks) return 7;
    uint32_t count = *(uint32_t *)(networks + 0x428);
    uint32_t *offsets = *(uint32_t **)(networks + 0x488);
    uint32_t *offsetsEnd = *(uint32_t **)(networks + 0x490);
    if (count > 65535 || !offsets || offsetsEnd < offsets || (size_t)(offsetsEnd - offsets) != count) return 7;
    printf("{\"header\":{\"signature\":%u,\"compression\":%u,\"version\":%u,\"extensionEnd\":%u,"
           "\"metadata\":%u,\"headerEnd\":%u,\"networkCount\":%u,\"flag\":%u,\"mode\":%u,"
           "\"reserved\":%u,\"resourceType\":%u,\"offsets\":[",
           *(uint32_t *)(networks + 0x410), networks[0x414], *(uint32_t *)(networks + 0x418),
           *(uint32_t *)(networks + 0x41c), *(uint32_t *)(networks + 0x420), *(uint32_t *)(networks + 0x424),
           count, *(uint32_t *)(networks + 0x42c), *(uint32_t *)(networks + 0x430),
           *(uint32_t *)(networks + 0x434), *(uint32_t *)(networks + 0x438));
    for (uint32_t index = 0; index < count; index++) printf("%s%u", index ? "," : "", offsets[index]);
    puts("]}}");
    // 全部一/双字节及可重复的长整数由原函数解码；后续与独立实现逐项比较。
    printf("{\"integers\":[");
    unsigned char encoded[5];
    for (unsigned first = 0; first < 128; first++) {
        encoded[0] = (unsigned char)first;
        emitInteger(base, encoded, 1, first == 0);
    }
    for (unsigned first = 0; first < 128; first++) for (unsigned tail = 0; tail < 128; tail++) {
        encoded[0] = (unsigned char)(first | 0x80); encoded[1] = (unsigned char)tail;
        emitInteger(base, encoded, 2, 0);
    }
    uint32_t seed = 0x20261204;
    for (unsigned index = 0; index < 2048; index++) {
        unsigned width = 3 + index % 3;
        for (unsigned at = 0; at < width; at++)
            encoded[at] = (unsigned char)((nextRandom(&seed) & 0x7f) | (at + 1 < width ? 0x80 : 0));
        emitInteger(base, encoded, width, 0);
    }
    puts("]}");
    fflush(stdout);
    uintptr_t holder[2] = {(uintptr_t)matcher, 0};
    char line[8192];
    while (fgets(line, sizeof(line), stdin)) {
        size_t bytes = strlen(line);
        if (!bytes || (line[bytes - 1] != '\n' && !feof(stdin))) return 8;
        line[strcspn(line, "\r\n")] = 0;
        wchar_t text[1025];
        int units = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, line, -1, text, 1025);
        if (units < 2) return 8;
        uintptr_t matches[3] = {0};
        status = ((int (*)(void *, void *, uint32_t, void *))(base + 0x1f0c30))
                 (holder, text, (uint32_t)(units - 1), matches);
        if (matches[1] > 1024 || (matches[1] && !matches[0])) return 9;
        printf("{\"status\":%d,\"matches\":[", status);
        for (size_t index = 0; index < matches[1]; index++) {
            unsigned char *item = (void *)(matches[0] + index * 32);
            printf("%s[%u,%u]", index ? "," : "", *(unsigned *)item, *(unsigned *)(item + 4));
        }
        puts("]}");
        fflush(stdout);
        // 原结果含单独分配的类别字符串；使用原 DLL 分配器释放，避免批量采样持续增长。
        for (size_t index = 0; index < matches[1]; index++) {
            void *label = *(void **)(matches[0] + index * 32 + 8);
            if (label) ((void (*)(void *))(base + 0x2d9ffc))(label);
        }
        if (matches[0]) ((void (*)(void *))(base + 0x2d9ffc))((void *)matches[0]);
    }
    return 0;
}
