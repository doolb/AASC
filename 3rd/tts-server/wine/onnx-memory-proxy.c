// 仅供隔离实验使用：转发微软打包的 ONNX Runtime，同时记录内存会话的模型数据。
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef const void *(__cdecl *GetApiFn)(uint32_t);
typedef const char *(__cdecl *GetVersionFn)(void);
typedef struct { GetApiFn get_api; GetVersionFn get_version; } ApiBase;
typedef const ApiBase *(__cdecl *GetApiBaseFn)(void);
typedef void *(__cdecl *CreateSessionFromArrayFn)(const void *, const void *, size_t, const void *, void **);
typedef void *(__cdecl *CpuProviderFn)(void *, int);
typedef void *(__cdecl *RunFn)(void *, const void *, const char *const *, const void *const *, size_t, const char *const *, size_t, void **);
typedef void *(__cdecl *GetShapeFn)(const void *, void **);
typedef void *(__cdecl *GetTypeFn)(const void *, int *);
typedef void *(__cdecl *GetCountFn)(const void *, size_t *);
typedef void *(__cdecl *GetDimensionsFn)(const void *, int64_t *, size_t);
typedef void *(__cdecl *GetDataFn)(void *, void **);
typedef void (__cdecl *ReleaseFn)(void *);

// API 表按版本各自保存，避免不同版本调用覆盖函数表。单次实验最多观察 32 个版本。
typedef struct { uint32_t version; void **original; void *copy[512]; } ApiCopy;
static ApiCopy copies[32];
static SRWLOCK copy_lock = SRWLOCK_INIT;
static INIT_ONCE init_once = INIT_ONCE_STATIC_INIT;
static const ApiBase *original_base;
static CpuProviderFn original_cpu;
static volatile LONG capture_count;
static CreateSessionFromArrayFn original_create;
static RunFn original_run;
static void **original_api;
static void *first_session;
static volatile LONG captured_inputs;

// 消费 ORT 状态对象；诊断遇错时跳过捕获，不影响原本的合成请求。
static int check_status(void *status)
{
    if (!status) return 1;
    ((ReleaseFn)original_api[93])(status);
    return 0;
}

static void capture_inputs(const char *const *names, const void *const *values, size_t count)
{
    char directory[2048], path[2200];
    DWORD length = GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR", directory, sizeof(directory));
    if (!length || length >= sizeof(directory) || count != 2 ||
        strcmp(names[0], "inputs") || strcmp(names[1], "speed_ratios")) return;
    int64_t widths[2] = {0, 0};
    for (size_t i = 0; i < 2; ++i)
    {
        void *shape = NULL, *data = NULL;
        int type = 0;
        size_t ndim = 0;
        int64_t dims[2] = {0, 0};
        if (!check_status(((GetShapeFn)original_api[65])(values[i], &shape))) return;
        int valid = check_status(((GetTypeFn)original_api[60])(shape, &type)) &&
                    check_status(((GetCountFn)original_api[61])(shape, &ndim));
        if (valid && ndim == 2) valid = check_status(((GetDimensionsFn)original_api[62])(shape, dims, 2));
        ((ReleaseFn)original_api[99])(shape);
        if (!valid || ndim != 2 || dims[0] != 1 || dims[1] < 1 || dims[1] > 10000 ||
            type != (i == 0 ? 6 : 1) || !check_status(((GetDataFn)original_api[51])((void *)values[i], &data))) return;
        widths[i] = dims[1];
        snprintf(path, sizeof(path), "%s\\input-%zu.raw", directory, i);
        FILE *file = fopen(path, "wb");
        if (!file) return;
        size_t bytes = (size_t)dims[1] * 4;
        size_t written = fwrite(data, 1, bytes, file);
        if (fclose(file) || written != bytes) { remove(path); return; }
    }
    if (widths[0] != widths[1]) return;
    snprintf(path, sizeof(path), "%s\\inputs.json", directory);
    FILE *metadata = fopen(path, "wb");
    if (!metadata) return;
    fprintf(metadata, "{\"width\":%lld,\"inputs\":\"input-0.raw\",\"speed_ratios\":\"input-1.raw\"}\n", (long long)widths[0]);
    fclose(metadata);
    fprintf(stderr, "[onnx-probe] 已保存首个模型真实输入，长度=%lld\n", (long long)widths[0]);
}

static void * __cdecl capture_run(void *session, const void *options, const char *const *input_names,
                                   const void *const *inputs, size_t input_count,
                                   const char *const *output_names, size_t output_count, void **outputs)
{
    if (session == first_session && InterlockedCompareExchange(&captured_inputs, 1, 0) == 0)
        capture_inputs(input_names, inputs, input_count);
    return original_run(session, options, input_names, inputs, input_count, output_names, output_count, outputs);
}

static BOOL CALLBACK initialize(PINIT_ONCE once, PVOID parameter, PVOID *context)
{
    (void)once; (void)parameter; (void)context;
    HMODULE module = LoadLibraryA("onnxruntime-original.dll");
    if (!module) return FALSE;
    union { FARPROC raw; GetApiBaseFn typed; } base_symbol;
    union { FARPROC raw; CpuProviderFn typed; } cpu_symbol;
    base_symbol.raw = GetProcAddress(module, "OrtGetApiBase");
    cpu_symbol.raw = GetProcAddress(module, "OrtSessionOptionsAppendExecutionProvider_CPU");
    GetApiBaseFn base = base_symbol.typed;
    original_cpu = cpu_symbol.typed;
    if (!base || !original_cpu) return FALSE;
    original_base = base();
    return original_base != NULL;
}

static void * __cdecl capture_session(const void *env, const void *data, size_t size,
                                      const void *options, void **session)
{
    char directory[2048];
    DWORD length = GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR", directory, sizeof(directory));
    LONG index = InterlockedIncrement(&capture_count);
    fprintf(stderr, "[onnx-probe] CreateSessionFromArray #%ld bytes=%zu\n", (long)index, size);
    if (length > 0 && length < sizeof(directory) && data && size > 0 && size <= 1073741824ULL)
    {
        char path[2200];
        snprintf(path, sizeof(path), "%s\\model-%03ld.bin", directory, (long)index);
        FILE *file = fopen(path, "wb");
        if (file)
        {
            size_t written = fwrite(data, 1, size, file);
            if (fclose(file) != 0 || written != size)
            {
                fprintf(stderr, "[onnx-probe] 写入失败: %s\n", path);
                remove(path);
            }
        }
        else fprintf(stderr, "[onnx-probe] 无法创建模型文件: %s\n", path);
    }
    void *status = original_create(env, data, size, options, session);
    if (!status && index == 1 && session) first_session = *session;
    return status;
}

static const void * __cdecl wrapped_get_api(uint32_t version)
{
    const void **table = (const void **)original_base->get_api(version);
    if (!table) return NULL;
    MEMORY_BASIC_INFORMATION memory;
    if (!VirtualQuery(table, &memory, sizeof(memory))) return NULL;
    size_t available = (size_t)((const char *)memory.BaseAddress + memory.RegionSize - (const char *)table);
    if (available < sizeof(copies[0].copy)) return NULL;
    AcquireSRWLockExclusive(&copy_lock);
    ApiCopy *slot = NULL;
    for (size_t i = 0; i < 32; ++i)
    {
        if (copies[i].original == (void **)table) { slot = &copies[i]; break; }
        if (!slot && !copies[i].original) slot = &copies[i];
    }
    if (slot && !slot->original)
    {
        CreateSessionFromArrayFn candidate = (CreateSessionFromArrayFn)table[8];
        if (original_create && original_create != candidate) slot = NULL;
        else
        {
            original_create = candidate;
            original_run = (RunFn)table[9];
            original_api = (void **)table;
            slot->version = version;
            slot->original = (void **)table;
            memcpy(slot->copy, table, sizeof(slot->copy));
            slot->copy[8] = (void *)capture_session;
            slot->copy[9] = (void *)capture_run;
            fprintf(stderr, "[onnx-probe] 已接入 OrtApi 版本 %u\n", version);
        }
    }
    ReleaseSRWLockExclusive(&copy_lock);
    return slot ? slot->copy : NULL;
}

static const char * __cdecl wrapped_version(void) { return original_base->get_version(); }
static const ApiBase wrapped_base = { wrapped_get_api, wrapped_version };

__declspec(dllexport) const ApiBase * __cdecl OrtGetApiBase(void)
{
    if (!InitOnceExecuteOnce(&init_once, initialize, NULL, NULL)) return NULL;
    return &wrapped_base;
}

__declspec(dllexport) void * __cdecl OrtSessionOptionsAppendExecutionProvider_CPU(void *options, int arena)
{
    if (!InitOnceExecuteOnce(&init_once, initialize, NULL, NULL)) return NULL;
    return original_cpu(options, arena);
}
