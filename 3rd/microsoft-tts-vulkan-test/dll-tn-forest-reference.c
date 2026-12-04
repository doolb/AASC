// 显式隔离参考：人工 DAG 调用原剪枝函数，不读取模型和授权。
#include <windows.h>
#include <stdint.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
typedef struct Node {
    uint16_t header[4], cost, pad;
    uint32_t type;
    uint16_t count, active;
    uint32_t pad2;
    struct Node **children;
    unsigned char reserved[28];
    uint32_t cached;
} Node;
_Static_assert(sizeof(Node) == 0x40 && offsetof(Node, children) == 0x18 && offsetof(Node, cached) == 0x3c, "node layout");
int main(int argc, char **argv) {
    if (argc < 2) return 2;
    HMODULE module = LoadLibraryA(argv[1]);
    if (!module) return 3;
    typedef void (*Prune)(void *, Node *, void *, void *);
    Prune prune = (Prune)((unsigned char *)module + 0x1519b4);
    unsigned count, root;
    while (scanf("%u %u", &count, &root) == 2) {
        if (!count || count > 60000 || root >= count) return 4;
        Node *nodes = calloc(count, sizeof(Node));
        if (!nodes) return 5;
        unsigned links = 0;
        for (unsigned i = 0; i < count; i++) {
            unsigned type, cost, children;
            if (scanf("%u %u %u", &type, &cost, &children) != 3 || type > 1 || cost > 65535 || children > 32767 || (type && !children)) return 6;
            links += children;
            if (links > 200000) return 6;
            nodes[i].type = type; nodes[i].cost = (uint16_t)cost; nodes[i].count = (uint16_t)children;
            nodes[i].children = calloc(children ? children : 1, sizeof(Node *));
            if (!nodes[i].children) return 5;
            for (unsigned j = 0; j < children; j++) {
                unsigned child;
                // 参考输入按拓扑顺序生成，拒绝环和超深递归由 JS 调用方负责。
                if (scanf("%u", &child) != 1 || child >= i) return 7;
                nodes[i].children[j] = nodes + child;
            }
        }
        prune(NULL, nodes + root, NULL, NULL);
        printf("[");
        for (unsigned i = 0; i < count; i++) {
            printf("%s{\"active\":%u,\"children\":[", i ? "," : "", nodes[i].active);
            for (unsigned j = 0; j < nodes[i].count; j++) printf("%s%llu", j ? "," : "", (unsigned long long)(nodes[i].children[j] - nodes));
            printf("]}");
        }
        printf("]\n");
        for (unsigned i = 0; i < count; i++) free(nodes[i].children);
        free(nodes);
    }
    return 0;
}
