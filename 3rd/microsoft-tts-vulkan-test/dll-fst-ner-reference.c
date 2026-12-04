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

static size_t writeInteger(unsigned char *output, int value)
{
    uint32_t magnitude = value < 0 ? 0u - (uint32_t)value : (uint32_t)value;
    unsigned char tail[5]; size_t count = 0, written = 0;
    while (magnitude > 0x3f) { tail[count++] = (unsigned char)(magnitude & 0x7f); magnitude >>= 7; }
    output[written++] = (unsigned char)(magnitude | (value < 0 ? 0x40 : 0) | (count ? 0x80 : 0));
    while (count) { count--; output[written++] = (unsigned char)(tail[count] | (count ? 0x80 : 0)); }
    return written;
}

static size_t writeAdjusted(unsigned char *output, int value, unsigned position, int dependent)
{
    unsigned delta = position & 0x7f;
    if (dependent) value += delta < 64 ? (int)delta : -(int)delta;
    return writeInteger(output, value);
}

typedef struct { unsigned char bytes[512]; size_t length; unsigned position; int mode, compression; } ObjectInput;

static void appendInteger(ObjectInput *input, int value, int adjusted)
{
    size_t used = adjusted ? writeAdjusted(input->bytes + input->length, value, input->position, input->mode)
                           : writeInteger(input->bytes + input->length, value);
    input->length += used; input->position += (unsigned)used;
    if (input->length > sizeof(input->bytes) - 32) exit(11);
}

static void appendObject(ObjectInput *input, unsigned serial, unsigned depth, int forced)
{
    int type = forced < 0 ? (int)(serial % 7) : forced;
    if (forced < 0) appendInteger(input, type, 0);
    if (type == 0) {
        int value = (int)(serial * 37 % 100000);
        appendInteger(input, serial & 1 ? -value : value, 0);
    } else if (type == 1) {
        unsigned value = serial * 107 % 65536;
        input->bytes[input->length++] = (unsigned char)(value >> 8);
        input->bytes[input->length++] = (unsigned char)value; input->position += 2;
    } else if (type == 2 || type == 3) {
        unsigned count = serial % 5; appendInteger(input, (int)count, 1);
        for (unsigned index = 0; index < count; index++) {
            unsigned value = (serial * 13 + index * 127) % 65536;
            if (input->compression == 0x15) appendInteger(input, (int)value, 1);
            else { input->bytes[input->length++] = (unsigned char)(value >> 8); input->bytes[input->length++] = (unsigned char)value; input->position += 2; }
        }
    } else if (type == 4 || type == 5) {
        unsigned count = depth ? serial % 3 : 0;
        int childType = serial % 4 ? (int)(serial % 7) : -1;
        appendInteger(input, (int)count, 0); appendInteger(input, childType, 0);
        for (unsigned index = 0; index < count; index++) appendObject(input, serial * 7 + index + 3, depth - 1, childType);
    } else {
        unsigned count = serial % 7; appendInteger(input, (int)count, 0);
        for (unsigned index = 0; index < count; index++) input->bytes[input->length++] = (unsigned char)(serial + index * 37);
    }
    if (input->length > sizeof(input->bytes) - 32) exit(11);
}

static unsigned emittedObjects;
static int emitObject(const unsigned char *node, unsigned depth)
{
    if (!node || depth > 16 || ++emittedObjects > 100000) return 0;
    unsigned type = *(const unsigned *)(node + 8);
    if (type == 0 || type == 1) {
        unsigned value = type == 0 ? *(const unsigned *)(node + 16) : *(const unsigned short *)(node + 16);
        printf("{\"type\":%u,\"value\":%u}", type, value);
        return 1;
    }
    if (type != 2 && type != 3 && type != 5) return 0;
    unsigned count = *(const unsigned *)(node + 16);
    const void *contents = *(void *const *)(node + 24);
    if (count > 65536 || (count && !contents)) return 0;
    printf("{\"type\":%u,\"%s\":[", type, type == 2 ? "codes" : type == 3 ? "items" : "bytes");
    for (unsigned index = 0; index < count; index++) {
        if (index) putchar(',');
        if (type == 2) printf("%u", ((const unsigned *)contents)[index]);
        else if (type == 5) printf("%u", ((const unsigned char *)contents)[index]);
        else if (!emitObject(((const unsigned char *const *)contents)[index], depth + 1)) return 0;
    }
    printf("]}");
    return 1;
}

static void writeBase64(const unsigned char *bytes, size_t length)
{
    static const char alphabet[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    for (size_t index = 0; index < length; index += 3) {
        uint32_t value = (uint32_t)bytes[index] << 16;
        if (index + 1 < length) value |= (uint32_t)bytes[index + 1] << 8;
        if (index + 2 < length) value |= bytes[index + 2];
        putchar(alphabet[value >> 18]); putchar(alphabet[value >> 12 & 63]);
        putchar(index + 1 < length ? alphabet[value >> 6 & 63] : '=');
        putchar(index + 2 < length ? alphabet[value & 63] : '=');
    }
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
    // 真实原上下文只用于隔离对照；运行结束前恢复设置，再采样白名单匹配。
    unsigned char *network = *(unsigned char **)(networks + 8) + 0x80;
    unsigned char *context = *(unsigned char **)(network + 0x78);
    if (!context) return 10;
    int savedMode = *(int *)(context + 0x20);
    unsigned char savedCompression = context[0x24];
    uint32_t stringSeed = 0x7a11babe;
    printf("{\"strings\":[");
    for (unsigned index = 0; index < 1024; index++) {
        int mode = (int)(index & 1), compression = (index & 2) ? 0x15 : 0x13;
        unsigned start = (index * 17) % 256, pos = start, countSymbols = index % 9;
        unsigned char input[64]; size_t written = 0, used;
        used = writeAdjusted(input + written, (int)countSymbols, pos, mode); written += used; pos += (unsigned)used;
        for (unsigned symbol = 0; symbol < countSymbols; symbol++) {
            unsigned value = nextRandom(&stringSeed) & 0xffff;
            if (compression == 0x15) { used = writeAdjusted(input + written, (int)value, pos, mode); written += used; pos += (unsigned)used; }
            else { input[written++] = (unsigned char)(value >> 8); input[written++] = (unsigned char)value; pos += 2; }
        }
        *(int *)(context + 0x20) = mode; context[0x24] = (unsigned char)compression;
        uintptr_t methods[1] = {(uintptr_t)readBytes};
        ByteReader reader = {methods, input, written, 0}; unsigned cursor = start;
        unsigned char *node = ((void *(*)(void *, void *, unsigned *))(base + 0x286f78))(context, &reader, &cursor);
        if (!node || *(unsigned *)(node + 16) != countSymbols || reader.position != written) return 10;
        unsigned *codes = *(unsigned **)(node + 24);
        printf("%s{\"position\":%u,\"consumed\":%zu,\"codes\":[", index ? "," : "", cursor, reader.position);
        for (unsigned symbol = 0; symbol < countSymbols; symbol++) printf("%s%u", symbol ? "," : "", codes[symbol]);
        printf("]}");
    }
    puts("]}");
    printf("{\"objects\":[");
    for (unsigned index = 0; index < 512; index++) {
        ObjectInput input = {{0}, 0, (index * 17) % 256, (int)(index & 1), (index & 2) ? 0x15 : 0x13};
        unsigned start = input.position;
        appendObject(&input, index + 1, 3, -1);
        *(int *)(context + 0x20) = input.mode; context[0x24] = (unsigned char)input.compression;
        uintptr_t methods[1] = {(uintptr_t)readBytes};
        ByteReader reader = {methods, input.bytes, input.length, 0}; unsigned cursor = start;
        const unsigned char *node = ((void *(*)(void *, void *, unsigned *))(base + 0x287618))(context, &reader, &cursor);
        if (!node || reader.position != input.length) return 11;
        printf("%s{\"position\":%u,\"consumed\":%zu,\"node\":", index ? "," : "", cursor, reader.position);
        emittedObjects = 0;
        if (!emitObject(node, 0)) return 11;
        putchar('}');
    }
    puts("]}");
    *(int *)(context + 0x20) = savedMode; context[0x24] = savedCompression;
    // 直接从同一实际网络重读属性表，与独立解析器逐节点比较；原资源内容只流经隔离进程。
    if (!count || offsets[0] >= length) return 12;
    size_t networkBytes = (count > 1 ? offsets[1] : length) - offsets[0];
    uintptr_t methods[1] = {(uintptr_t)readBytes};
    ByteReader realReader = {methods, resource + offsets[0], networkBytes, 0};
    unsigned realPosition = 0;
    int prefix[3];
    for (int index = 0; index < 3; index++)
        prefix[index] = ((int (*)(void *, unsigned *))(base + 0x286ec8))(&realReader, &realPosition);
    int propertyCount = ((int (*)(void *, unsigned *))(base + 0x286ec8))(&realReader, &realPosition);
    if (propertyCount < 0 || propertyCount > 64) return 12;
    printf("{\"network\":{\"prefix\":[%d,%d,%d],\"positionDependent\":%s,\"properties\":[",
           prefix[0], prefix[1], prefix[2], savedMode ? "true" : "false");
    for (int index = 0; index < propertyCount; index++) {
        const unsigned char *key = ((void *(*)(void *, void *, unsigned *))(base + 0x286f78))(context, &realReader, &realPosition);
        const unsigned char *value = ((void *(*)(void *, void *, unsigned *))(base + 0x287618))(context, &realReader, &realPosition);
        printf("%s{\"key\":", index ? "," : "");
        emittedObjects = 0; if (!emitObject(key, 0)) return 12;
        printf(",\"value\":");
        if (!emitObject(value, 0)) return 12;
        printf(",\"consumed\":%zu,\"position\":%u}", realReader.position, realPosition);
    }
    puts("]}}");
    const unsigned char *alphabet = ((void *(*)(void *, void *, unsigned *))(base + 0x287160))
                                    (context, &realReader, &realPosition);
    int pairCount = ((int (*)(void *, unsigned *))(base + 0x286ec8))(&realReader, &realPosition);
    int arity = ((int (*)(void *, unsigned *))(base + 0x286ec8))(&realReader, &realPosition);
    if (!alphabet || pairCount < 0 || pairCount > 65536 || (arity != 1 && arity != 2)) return 12;
    printf("{\"alphabet\":{\"node\":");
    emittedObjects = 0; if (!emitObject(alphabet, 0)) return 12;
    printf(",\"arity\":%d,\"pairs\":[", arity);
    for (int index = 0; index < pairCount; index++) {
        int first = ((int (*)(void *, unsigned *))(base + 0x286ec8))(&realReader, &realPosition);
        printf("%s[%d", index ? "," : "", first);
        if (arity == 2) {
            int second = ((int (*)(void *, unsigned *))(base + 0x286ec8))(&realReader, &realPosition);
            printf(",%d", second);
        }
        putchar(']');
    }
    printf("],\"consumed\":%zu,\"position\":%u}}\n", realReader.position, realPosition);
    unsigned char *arcVector = *(unsigned char **)(network + 0x58);
    if (!arcVector) return 12;
    const unsigned char *arcBegin = *(unsigned char **)(arcVector);
    const unsigned char *arcEnd = *(unsigned char **)(arcVector + 8);
    uint32_t arcStart = *(uint32_t *)(network + 0x60), arcCount = *(uint32_t *)(network + 0x64);
    if (!arcBegin || arcEnd < arcBegin || (size_t)(arcEnd - arcBegin) % 8 ||
        arcCount > 1000000 || (uint64_t)arcStart + arcCount > (uint64_t)(arcEnd - arcBegin) / 8) return 12;
    printf("{\"graph\":{\"packed\":\"");
    writeBase64(arcBegin + (size_t)arcStart * 8, (size_t)arcCount * 8);
    puts("\"}}");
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
