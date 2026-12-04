// 隔离参考进程使用的 ONNX Runtime 代理；记录每个模型前几次执行的输入输出。
#include <windows.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

typedef const void *(__cdecl *GetApiFn)(uint32_t);
typedef const char *(__cdecl *GetVersionFn)(void);
typedef struct { GetApiFn get_api; GetVersionFn get_version; } ApiBase;
typedef const ApiBase *(__cdecl *GetApiBaseFn)(void);
typedef void *(__cdecl *CreateFn)(const void *, const void *, size_t, const void *, void **);
typedef void *(__cdecl *RunFn)(void *, const void *, const char *const *, const void *const *, size_t, const char *const *, size_t, void **);
typedef void *(__cdecl *CpuFn)(void *, int);
typedef void *(__cdecl *ShapeFn)(const void *, void **);
typedef void *(__cdecl *TypeFn)(const void *, int *);
typedef void *(__cdecl *CountFn)(const void *, size_t *);
typedef void *(__cdecl *DimsFn)(const void *, int64_t *, size_t);
typedef void *(__cdecl *DataFn)(void *, void **);
typedef void (__cdecl *ReleaseFn)(void *);

typedef struct { void *session; volatile LONG runs; } SessionInfo;
typedef struct { void **original; void *table[512]; } ApiCopy;
static SessionInfo sessions[16];
static ApiCopy copies[32];
static SRWLOCK lock = SRWLOCK_INIT;
static INIT_ONCE init_once = INIT_ONCE_STATIC_INIT;
static const ApiBase *original_base;
static CpuFn original_cpu;
static CreateFn original_create;
static RunFn original_run;
static void **api;
static volatile LONG session_count;

// ORT 失败状态必须释放；无法读取张量时只跳过采样，不改变被测进程的推理。
static int ok(void *status)
{
    if (!status) return 1;
    ((ReleaseFn)api[93])(status);
    return 0;
}

static void save_tensor(LONG session, LONG run, char role, size_t index,
                        const char *name, const void *value)
{
    char dir[2048], data_path[2300], meta_path[2300];
    DWORD dir_len = GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR", dir, sizeof(dir));
    if (!dir_len || dir_len >= sizeof(dir) || !value || !name) return;
    // 名称只写入元数据，拒绝特殊字符以保证输出 JSON 一定可解析。
    for (const char *p = name; *p; ++p)
        if (!((*p >= 'a' && *p <= 'z') || (*p >= 'A' && *p <= 'Z') ||
              (*p >= '0' && *p <= '9') || *p == '_' || *p == '.' || *p == ':')) return;
    void *shape = NULL, *data = NULL;
    int type = 0;
    size_t ndim = 0, count = 1;
    int64_t dims[8] = {0};
    if (!ok(((ShapeFn)api[65])(value, &shape))) return;
    int valid = ok(((TypeFn)api[60])(shape, &type)) && ok(((CountFn)api[61])(shape, &ndim));
    if (valid && ndim <= 8 && ndim) valid = ok(((DimsFn)api[62])(shape, dims, ndim));
    ((ReleaseFn)api[99])(shape);
    if (!valid || ndim > 8 || (type != 1 && type != 6 && type != 7)) return;
    for (size_t i = 0; i < ndim; ++i)
    {
        if (dims[i] < 0 || dims[i] > 8000000 || (dims[i] && count > 8000000U / (size_t)dims[i])) return;
        count *= (size_t)dims[i];
    }
    if (!ok(((DataFn)api[51])((void *)value, &data))) return;
    size_t bytes = count * (type == 7 ? 8 : 4);
    snprintf(data_path, sizeof(data_path), "%s\\s%03ld-r%03ld-%c%02zu.bin", dir, (long)session, (long)run, role, index);
    FILE *raw = fopen(data_path, "wb");
    if (!raw) return;
    size_t written = fwrite(data, 1, bytes, raw);
    if (fclose(raw) != 0 || written != bytes) { remove(data_path); return; }
    snprintf(meta_path, sizeof(meta_path), "%s\\s%03ld-r%03ld-%c%02zu.json", dir, (long)session, (long)run, role, index);
    FILE *meta = fopen(meta_path, "wb");
    if (!meta) { remove(data_path); return; }
    fprintf(meta, "{\"name\":\"%s\",\"type\":%d,\"shape\":[", name, type);
    for (size_t i = 0; i < ndim; ++i) fprintf(meta, "%s%lld", i ? "," : "", (long long)dims[i]);
    fprintf(meta, "],\"bytes\":%zu}\n", bytes);
    fclose(meta);
}

static void * __cdecl capture_run(void *session, const void *options, const char *const *in_names,
                                  const void *const *inputs, size_t in_count,
                                  const char *const *out_names, size_t out_count, void **outputs)
{
    LONG index = -1;
    for (LONG i = 0; i < 16; ++i) if (sessions[i].session == session) { index = i; break; }
    LONG run = index >= 0 ? InterlockedIncrement(&sessions[index].runs) : 0;
    if (index >= 0 && run <= 10)
        for (size_t i = 0; i < in_count; ++i) save_tensor(index + 1, run, 'i', i, in_names[i], inputs[i]);
    void *status = original_run(session, options, in_names, inputs, in_count, out_names, out_count, outputs);
    if (!status && index >= 0 && run <= 10)
        for (size_t i = 0; i < out_count; ++i) save_tensor(index + 1, run, 'o', i, out_names[i], outputs[i]);
    return status;
}

static BOOL CALLBACK initialize(PINIT_ONCE once, PVOID parameter, PVOID *context)
{
    (void)once; (void)parameter; (void)context;
    HMODULE module = LoadLibraryA("onnxruntime-original.dll");
    if (!module) return FALSE;
    union { FARPROC raw; GetApiBaseFn typed; } base;
    union { FARPROC raw; CpuFn typed; } cpu;
    base.raw = GetProcAddress(module, "OrtGetApiBase");
    cpu.raw = GetProcAddress(module, "OrtSessionOptionsAppendExecutionProvider_CPU");
    original_cpu = cpu.typed;
    if (!base.typed || !original_cpu) return FALSE;
    original_base = base.typed();
    return original_base != NULL;
}

static void * __cdecl capture_create(const void *env, const void *data, size_t bytes,
                                     const void *options, void **session)
{
    LONG number = InterlockedIncrement(&session_count);
    char dir[2048], path[2300];
    DWORD length = GetEnvironmentVariableA("AASC_ONNX_CAPTURE_DIR", dir, sizeof(dir));
    if (length && length < sizeof(dir) && data && bytes && bytes <= 1073741824ULL)
    {
        snprintf(path, sizeof(path), "%s\\model-%03ld.bin", dir, (long)number);
        FILE *file = fopen(path, "wb");
        if (file)
        {
            size_t written = fwrite(data, 1, bytes, file);
            if (fclose(file) || written != bytes) remove(path);
        }
    }
    void *status = original_create(env, data, bytes, options, session);
    if (!status && number <= 16 && session) sessions[number - 1].session = *session;
    return status;
}

static const void * __cdecl capture_get_api(uint32_t version)
{
    void **table = (void **)original_base->get_api(version);
    MEMORY_BASIC_INFORMATION memory;
    if (!table || !VirtualQuery(table, &memory, sizeof(memory))) return NULL;
    if ((size_t)((char *)memory.BaseAddress + memory.RegionSize - (char *)table) < sizeof(copies[0].table)) return NULL;
    AcquireSRWLockExclusive(&lock);
    ApiCopy *slot = NULL;
    for (size_t i = 0; i < 32; ++i)
    {
        if (copies[i].original == table) { slot = &copies[i]; break; }
        if (!slot && !copies[i].original) slot = &copies[i];
    }
    if (slot && !slot->original)
    {
        if (original_create && original_create != (CreateFn)table[8]) slot = NULL;
        else
        {
            original_create = (CreateFn)table[8]; original_run = (RunFn)table[9]; api = table;
            slot->original = table;
            memcpy(slot->table, table, sizeof(slot->table));
            slot->table[8] = (void *)capture_create; slot->table[9] = (void *)capture_run;
            fprintf(stderr, "[reference] OrtApi 版本 %u\n", version);
        }
    }
    ReleaseSRWLockExclusive(&lock);
    return slot ? slot->table : NULL;
}

static const char * __cdecl wrapped_version(void) { return original_base->get_version(); }
static const ApiBase wrapped_base = { capture_get_api, wrapped_version };
__declspec(dllexport) const ApiBase * __cdecl OrtGetApiBase(void)
{
    return InitOnceExecuteOnce(&init_once, initialize, NULL, NULL) ? &wrapped_base : NULL;
}
__declspec(dllexport) void * __cdecl OrtSessionOptionsAppendExecutionProvider_CPU(void *options, int arena)
{
    return InitOnceExecuteOnce(&init_once, initialize, NULL, NULL) ? original_cpu(options, arena) : NULL;
}
