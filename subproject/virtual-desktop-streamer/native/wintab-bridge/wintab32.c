#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <stdint.h>
#include <string.h>
#include "wintab_shm.h"
#include "wintab_pack.h"

/* ============================================================================
 * Wintab 1.4 标准类型、常量与导出结构（严格保持官方二进制 ABI）
 * ============================================================================ */

#define LCNAMELEN 40
#define WT_DEFBASE 0x7FF0u
#define WT_PACKET_OFF    0u
#define WT_CTXOPEN_OFF   1u
#define WT_CTXCLOSE_OFF  2u
#define WT_CTXUPDATE_OFF 3u
#define WT_CTXOVERLAP_OFF 4u
#define WT_PROXIMITY_OFF 5u
#define WT_INFOCHANGE_OFF 6u

#define CXO_SYSTEM    0x0001u
#define CXO_PEN       0x0002u
#define CXO_MESSAGES  0x0004u

#define WTI_INTERFACE   1u
#define IFC_WINTABID    1u
#define IFC_SPECVERSION 2u
#define IFC_IMPLVERSION 3u
#define IFC_NDEVICES    4u
#define IFC_NCURSORS    5u
#define IFC_NCONTEXTS   6u
#define IFC_CTXOPTIONS  7u
#define IFC_CTXSAVESIZE 8u
#define IFC_NEXTENSIONS 9u
#define IFC_NMANAGERS   10u

#define WTI_STATUS      2u
#define STA_CONTEXTS    1u
#define STA_SYSCTXS     2u
#define STA_PKTRATE     3u
#define STA_PKTDATA     4u
#define STA_MANAGERS    5u
#define STA_SYSTEM      6u
#define STA_BUTTONUSE   7u
#define STA_SYSBTNUSE   8u

#define WTI_DEFCONTEXT  3u
#define WTI_DEFSYSCTX   4u
#define WTI_DDCTXS      400u
#define WTI_DSCTXS      500u

#define WTI_DEVICES     100u
#define DVC_NAME        1u
#define DVC_HARDWARE    2u
#define DVC_NCSRTYPES   3u
#define DVC_FIRSTCSR    4u
#define DVC_PKTRATE     5u
#define DVC_PKTDATA     6u
#define DVC_PKTMODE     7u
#define DVC_CSRDATA     8u
#define DVC_XMARGIN     9u
#define DVC_YMARGIN     10u
#define DVC_ZMARGIN     11u
#define DVC_X           12u
#define DVC_Y           13u
#define DVC_Z           14u
#define DVC_NPRESSURE   15u
#define DVC_TPRESSURE   16u
#define DVC_ORIENTATION 17u
#define DVC_ROTATION    18u
#define DVC_PNPID       19u

#define WTI_CURSORS     200u
#define CSR_NAME        1u
#define CSR_ACTIVE      2u
#define CSR_PKTDATA     3u
#define CSR_BUTTONS     4u
#define CSR_BUTTONBITS  5u
#define CSR_BTNNAMES    6u
#define CSR_BUTTONMAP   7u
#define CSR_SYSBTNMAP   8u
#define CSR_NPBUTTON    9u
#define CSR_NPBTNMARKS  10u
#define CSR_NPRESPONSE  11u
#define CSR_TPBUTTON    12u
#define CSR_TPBTNMARKS  13u
#define CSR_TPRESPONSE  14u
#define CSR_PHYSID      15u
#define CSR_MODE        16u
#define CSR_MINPKTDATA  17u
#define CSR_MINBUTTONS  18u
#define CSR_CAPABILITIES 19u
#define CSR_TYPE        20u

#define WTI_EXTENSIONS  300u

#define TU_NONE         0u
#define TU_INCHES       1u
#define TU_CENTIMETERS  2u
#define TU_CIRCLE       3u

#define HWC_INTEGRATED  0x0001u
#define HWC_TOUCH       0x0002u
#define HWC_HARDPROX    0x0004u
#define HWC_PHYSID_CURSORS 0x0008u

#define CRC_MULTIMODE   0x0001u
#define CRC_AGGREGATE   0x0002u
#define CRC_INVERT      0x0004u

#define ALL_PKT_DATA (WT_PK_CONTEXT | WT_PK_STATUS | WT_PK_TIME | WT_PK_CHANGED | \
    WT_PK_SERIAL_NUMBER | WT_PK_CURSOR | WT_PK_BUTTONS | WT_PK_X | WT_PK_Y | WT_PK_Z | \
    WT_PK_NORMAL_PRESSURE | WT_PK_TANGENT_PRESSURE | WT_PK_ORIENTATION | WT_PK_ROTATION)

typedef uint32_t WTPKT;
typedef uint32_t FIX32;
typedef HANDLE   HCTX;
typedef HANDLE   HMGR;

typedef struct tagAXIS {
    LONG  axMin;
    LONG  axMax;
    UINT  axUnits;
    FIX32 axResolution;
} AXIS;

typedef struct tagLOGCONTEXTA {
    char  lcName[LCNAMELEN];
    UINT  lcOptions;
    UINT  lcStatus;
    UINT  lcLocks;
    UINT  lcMsgBase;
    UINT  lcDevice;
    UINT  lcPktRate;
    WTPKT lcPktData;
    WTPKT lcPktMode;
    WTPKT lcMoveMask;
    DWORD lcBtnDnMask;
    DWORD lcBtnUpMask;
    LONG  lcInOrgX;
    LONG  lcInOrgY;
    LONG  lcInOrgZ;
    LONG  lcInExtX;
    LONG  lcInExtY;
    LONG  lcInExtZ;
    LONG  lcOutOrgX;
    LONG  lcOutOrgY;
    LONG  lcOutOrgZ;
    LONG  lcOutExtX;
    LONG  lcOutExtY;
    LONG  lcOutExtZ;
    FIX32 lcSensX;
    FIX32 lcSensY;
    FIX32 lcSensZ;
    BOOL  lcSysMode;
    int   lcSysOrgX;
    int   lcSysOrgY;
    int   lcSysExtX;
    int   lcSysExtY;
    FIX32 lcSysSensX;
    FIX32 lcSysSensY;
} LOGCONTEXTA;

typedef struct tagLOGCONTEXTW {
    WCHAR lcName[LCNAMELEN];
    UINT  lcOptions;
    UINT  lcStatus;
    UINT  lcLocks;
    UINT  lcMsgBase;
    UINT  lcDevice;
    UINT  lcPktRate;
    WTPKT lcPktData;
    WTPKT lcPktMode;
    WTPKT lcMoveMask;
    DWORD lcBtnDnMask;
    DWORD lcBtnUpMask;
    LONG  lcInOrgX;
    LONG  lcInOrgY;
    LONG  lcInOrgZ;
    LONG  lcInExtX;
    LONG  lcInExtY;
    LONG  lcInExtZ;
    LONG  lcOutOrgX;
    LONG  lcOutOrgY;
    LONG  lcOutOrgZ;
    LONG  lcOutExtX;
    LONG  lcOutExtY;
    LONG  lcOutExtZ;
    FIX32 lcSensX;
    FIX32 lcSensY;
    FIX32 lcSensZ;
    BOOL  lcSysMode;
    int   lcSysOrgX;
    int   lcSysOrgY;
    int   lcSysExtX;
    int   lcSysExtY;
    FIX32 lcSysSensX;
    FIX32 lcSysSensY;
} LOGCONTEXTW;

_Static_assert(sizeof(LOGCONTEXTA) == 172, "LOGCONTEXTA ABI mismatch");
_Static_assert(sizeof(LOGCONTEXTW) == 212, "LOGCONTEXTW ABI mismatch");

/* ============================================================================
 * 可选真实 wintab32_real.dll 代理透传（当本机有真板子且远程未激活时自动回退）
 * ============================================================================ */

typedef UINT (WINAPI *PFN_WTInfoA)(UINT, UINT, LPVOID);
typedef UINT (WINAPI *PFN_WTInfoW)(UINT, UINT, LPVOID);
typedef HCTX (WINAPI *PFN_WTOpenA)(HWND, LOGCONTEXTA *, BOOL);
typedef HCTX (WINAPI *PFN_WTOpenW)(HWND, LOGCONTEXTW *, BOOL);
typedef BOOL (WINAPI *PFN_WTClose)(HCTX);
typedef int  (WINAPI *PFN_WTPacketsGet)(HCTX, int, LPVOID);
typedef BOOL (WINAPI *PFN_WTPacket)(HCTX, UINT, LPVOID);
typedef BOOL (WINAPI *PFN_WTEnable)(HCTX, BOOL);
typedef BOOL (WINAPI *PFN_WTOverlap)(HCTX, BOOL);
typedef BOOL (WINAPI *PFN_WTGetA)(HCTX, LOGCONTEXTA *);
typedef BOOL (WINAPI *PFN_WTGetW)(HCTX, LOGCONTEXTW *);
typedef BOOL (WINAPI *PFN_WTSetA)(HCTX, LOGCONTEXTA *);
typedef BOOL (WINAPI *PFN_WTSetW)(HCTX, LOGCONTEXTW *);
typedef int  (WINAPI *PFN_WTPacketsPeek)(HCTX, int, LPVOID);
typedef int  (WINAPI *PFN_WTDataGet)(HCTX, UINT, UINT, int, LPVOID, int *);
typedef int  (WINAPI *PFN_WTDataPeek)(HCTX, UINT, UINT, int, LPVOID, int *);
typedef BOOL (WINAPI *PFN_WTQueuePacketsEx)(HCTX, UINT *, UINT *);
typedef int  (WINAPI *PFN_WTQueueSizeGet)(HCTX);
typedef BOOL (WINAPI *PFN_WTQueueSizeSet)(HCTX, int);

typedef struct RealWintabApi {
    HMODULE module;
    PFN_WTInfoA WTInfoA;
    PFN_WTInfoW WTInfoW;
    PFN_WTOpenA WTOpenA;
    PFN_WTOpenW WTOpenW;
    PFN_WTClose WTClose;
    PFN_WTPacketsGet WTPacketsGet;
    PFN_WTPacket WTPacket;
    PFN_WTEnable WTEnable;
    PFN_WTOverlap WTOverlap;
    PFN_WTGetA WTGetA;
    PFN_WTGetW WTGetW;
    PFN_WTSetA WTSetA;
    PFN_WTSetW WTSetW;
    PFN_WTPacketsPeek WTPacketsPeek;
    PFN_WTDataGet WTDataGet;
    PFN_WTDataPeek WTDataPeek;
    PFN_WTQueuePacketsEx WTQueuePacketsEx;
    PFN_WTQueueSizeGet WTQueueSizeGet;
    PFN_WTQueueSizeSet WTQueueSizeSet;
} RealWintabApi;

/* ============================================================================
 * 虚拟上下文与环形队列状态
 * ============================================================================ */

#define MAX_CONTEXTS      32
#define DEFAULT_QUEUE_CAP 64
#define MAX_QUEUE_CAP     512
#define MAX_PACKET_BYTES  128

typedef struct QueuedPacket {
    uint32_t serial;
    uint32_t size;
    uint8_t  data[MAX_PACKET_BYTES];
} QueuedPacket;

typedef struct VirtualContext {
    int          inUse;
    HCTX         handle;
    HCTX         realHandle; /* 若同时加载了本机真实 wintab32_real.dll */
    HWND         hwnd;
    LOGCONTEXTW  ctx;
    BOOL         enabled;
    int          inRange;
    uint32_t     lastButtons;
    uint32_t     lastPressure;
    int32_t      lastX;
    int32_t      lastY;
    uint32_t     nextSerial;
    int          queueCap;
    int          queueHead;
    int          queueCount;
    QueuedPacket queue[MAX_QUEUE_CAP];
} VirtualContext;

static CRITICAL_SECTION g_lock;
static int              g_initialized = 0;
static HINSTANCE        g_selfModule = NULL;
static RealWintabApi    g_real = { 0 };
static VirtualContext   g_contexts[MAX_CONTEXTS];
static uintptr_t        g_nextHandleValue = 0x1000u;

static HANDLE           g_thread = NULL;
static volatile LONG    g_threadStop = 0;
static HANDLE           g_shmHandle = NULL;
static const AascWintabShmBlock *g_shmView = NULL;
static HANDLE           g_evtHandle = NULL;
static volatile LONG    g_remoteActive = 0;
static const char       g_aascMarker[] = "AASC_VIRTUAL_WINTAB_V1";

const char * WINAPI AascVirtualWintabMarker(void)
{
    return g_aascMarker;
}

/* ============================================================================
 * 内部辅助函数
 * ============================================================================ */

static void try_load_real_wintab(void)
{
    WCHAR path[MAX_PATH];
    DWORD envLen = GetEnvironmentVariableW(L"AASC_REAL_WINTAB_DLL", path, MAX_PATH);
    if (envLen == 0 || envLen >= MAX_PATH) {
        if (g_selfModule == NULL) return;
        DWORD modLen = GetModuleFileNameW(g_selfModule, path, MAX_PATH);
        if (modLen == 0 || modLen >= MAX_PATH) return;
        WCHAR *slash = wcsrchr(path, L'\\');
        if (slash == NULL) return;
        size_t dirLen = (size_t)(slash - path + 1);
        const WCHAR *realName = L"wintab32_real.dll";
        if (dirLen + wcslen(realName) + 1 >= MAX_PATH) return;
        wcscpy(path + dirLen, realName);
    }

    HMODULE mod = LoadLibraryW(path);
    if (!mod) return;
    /* 防自递归保护：绝不把自身或其他版本的 AASC 虚拟 wintab32.dll 当作原厂驱动透传 */
    if (mod == g_selfModule || GetProcAddress(mod, "AascVirtualWintabMarker") != NULL) {
        FreeLibrary(mod);
        return;
    }
    g_real.module = mod;
#define LOAD_WT(name) g_real.name = (PFN_##name)(void *)GetProcAddress(mod, #name)
    LOAD_WT(WTInfoA);
    LOAD_WT(WTInfoW);
    LOAD_WT(WTOpenA);
    LOAD_WT(WTOpenW);
    LOAD_WT(WTClose);
    LOAD_WT(WTPacketsGet);
    LOAD_WT(WTPacket);
    LOAD_WT(WTEnable);
    LOAD_WT(WTOverlap);
    LOAD_WT(WTGetA);
    LOAD_WT(WTGetW);
    LOAD_WT(WTSetA);
    LOAD_WT(WTSetW);
    LOAD_WT(WTPacketsPeek);
    LOAD_WT(WTDataGet);
    LOAD_WT(WTDataPeek);
    LOAD_WT(WTQueuePacketsEx);
    LOAD_WT(WTQueueSizeGet);
    LOAD_WT(WTQueueSizeSet);
#undef LOAD_WT
}

static void fill_default_context_w(LOGCONTEXTW *lc, int isSys)
{
    memset(lc, 0, sizeof(*lc));
    wcscpy(lc->lcName, isSys ? L"AASC Remote Wintab System" : L"AASC Remote Wintab");
    lc->lcOptions = CXO_MESSAGES | (isSys ? CXO_SYSTEM : 0u);
    lc->lcMsgBase = WT_DEFBASE;
    lc->lcDevice = 0;
    lc->lcPktRate = 250;
    lc->lcPktData = ALL_PKT_DATA;
    lc->lcPktMode = 0;
    lc->lcMoveMask = ALL_PKT_DATA;
    lc->lcBtnDnMask = 0xFFFFFFFFu;
    lc->lcBtnUpMask = 0xFFFFFFFFu;

    int deskL = GetSystemMetrics(SM_XVIRTUALSCREEN);
    int deskT = GetSystemMetrics(SM_YVIRTUALSCREEN);
    int deskW = GetSystemMetrics(SM_CXVIRTUALSCREEN);
    int deskH = GetSystemMetrics(SM_CYVIRTUALSCREEN);
    if (deskW <= 0) deskW = GetSystemMetrics(SM_CXSCREEN);
    if (deskH <= 0) deskH = GetSystemMetrics(SM_CYSCREEN);
    if (deskW <= 0) deskW = 1920;
    if (deskH <= 0) deskH = 1080;

    lc->lcInOrgX = 0;
    lc->lcInOrgY = 0;
    lc->lcInOrgZ = 0;
    lc->lcInExtX = 65535;
    lc->lcInExtY = 65535;
    lc->lcInExtZ = 255;

    lc->lcOutOrgX = 0;
    lc->lcOutOrgY = 0;
    lc->lcOutOrgZ = 0;
    lc->lcOutExtX = isSys ? deskW : 65535;
    lc->lcOutExtY = isSys ? -deskH : 65535;
    lc->lcOutExtZ = 255;

    lc->lcSensX = 0x00010000u;
    lc->lcSensY = 0x00010000u;
    lc->lcSensZ = 0x00010000u;
    lc->lcSysMode = FALSE;
    lc->lcSysOrgX = deskL;
    lc->lcSysOrgY = deskT;
    lc->lcSysExtX = deskW;
    lc->lcSysExtY = deskH;
    lc->lcSysSensX = 0x00010000u;
    lc->lcSysSensY = 0x00010000u;
}

static void convert_ctx_w_to_a(const LOGCONTEXTW *src, LOGCONTEXTA *dst)
{
    WideCharToMultiByte(CP_ACP, 0, src->lcName, LCNAMELEN, dst->lcName, LCNAMELEN, NULL, NULL);
    dst->lcName[LCNAMELEN - 1] = '\0';
    memcpy(&dst->lcOptions, &src->lcOptions, sizeof(LOGCONTEXTA) - LCNAMELEN);
}

static void convert_ctx_a_to_w(const LOGCONTEXTA *src, LOGCONTEXTW *dst)
{
    MultiByteToWideChar(CP_ACP, 0, src->lcName, LCNAMELEN, dst->lcName, LCNAMELEN);
    dst->lcName[LCNAMELEN - 1] = L'\0';
    memcpy(&dst->lcOptions, &src->lcOptions, sizeof(LOGCONTEXTA) - LCNAMELEN);
}

static VirtualContext *find_context_locked(HCTX hctx)
{
    if (!hctx) return NULL;
    for (int i = 0; i < MAX_CONTEXTS; i++) {
        if (!g_contexts[i].inUse) continue;
        if (g_contexts[i].handle == hctx || (g_contexts[i].realHandle != NULL && g_contexts[i].realHandle == hctx)) {
            return &g_contexts[i];
        }
    }
    return NULL;
}

static int count_active_contexts_locked(void)
{
    int count = 0;
    for (int i = 0; i < MAX_CONTEXTS; i++) {
        if (g_contexts[i].inUse) count++;
    }
    return count;
}

static void ensure_shm_open(void)
{
    if (!g_shmView) {
        HANDLE h = OpenFileMappingA(FILE_MAP_READ, FALSE, AASC_WINTAB_SHM_NAME_A);
        if (h) {
            const void *ptr = MapViewOfFile(h, FILE_MAP_READ, 0, 0, sizeof(AascWintabShmBlock));
            if (ptr) {
                g_shmHandle = h;
                g_shmView = (const AascWintabShmBlock *)ptr;
            } else {
                CloseHandle(h);
            }
        }
    }
    if (!g_evtHandle) {
        g_evtHandle = OpenEventA(SYNCHRONIZE, FALSE, AASC_WINTAB_EVT_NAME_A);
    }
}

static void close_shm(void)
{
    if (g_shmView) { UnmapViewOfFile(g_shmView); g_shmView = NULL; }
    if (g_shmHandle) { CloseHandle(g_shmHandle); g_shmHandle = NULL; }
    if (g_evtHandle) { CloseHandle(g_evtHandle); g_evtHandle = NULL; }
}

static void queue_push_locked(VirtualContext *vc, uint32_t serial, const uint8_t *bytes, uint32_t size)
{
    if (size == 0 || size > MAX_PACKET_BYTES) return;
    int cap = vc->queueCap;
    if (cap < 1) cap = 1;
    if (cap > MAX_QUEUE_CAP) cap = MAX_QUEUE_CAP;

    if (vc->queueCount >= cap) {
        vc->queueHead = (vc->queueHead + 1) % cap;
        vc->queueCount--;
    }
    int idx = (vc->queueHead + vc->queueCount) % cap;
    vc->queue[idx].serial = serial;
    vc->queue[idx].size = size;
    memcpy(vc->queue[idx].data, bytes, size);
    vc->queueCount++;
}

static void dispatch_slot_to_contexts(const AascWintabShmHeader *hdr, const AascWintabShmSlot *slot)
{
    typedef struct PendingMsg {
        HWND   hwnd;
        UINT   msg;
        WPARAM wParam;
        LPARAM lParam;
    } PendingMsg;

    PendingMsg msgs[MAX_CONTEXTS * 2];
    int msgCount = 0;

    int inRange = ((slot->flags & AASC_PEN_FLAG_IN_RANGE) != 0 && (slot->flags & AASC_PEN_FLAG_CANCEL) == 0) ? 1 : 0;
    InterlockedExchange(&g_remoteActive, inRange ? 1 : 0);

    EnterCriticalSection(&g_lock);
    for (int i = 0; i < MAX_CONTEXTS; i++) {
        VirtualContext *vc = &g_contexts[i];
        if (!vc->inUse || !vc->enabled) continue;

        UINT base = vc->ctx.lcMsgBase ? vc->ctx.lcMsgBase : WT_DEFBASE;
        int sendMsgs = (vc->ctx.lcOptions & CXO_MESSAGES) != 0 && vc->hwnd != NULL && IsWindow(vc->hwnd);

        if (vc->inRange != inRange) {
            vc->inRange = inRange;
            if (sendMsgs && msgCount < MAX_CONTEXTS * 2) {
                msgs[msgCount].hwnd = vc->hwnd;
                msgs[msgCount].msg = base + WT_PROXIMITY_OFF;
                msgs[msgCount].wParam = (WPARAM)vc->handle;
                msgs[msgCount].lParam = MAKELPARAM(inRange ? 1 : 0, 1);
                msgCount++;
            }
        }

        if (!inRange) {
            vc->lastButtons = 0;
            vc->lastPressure = 0;
            continue;
        }

        int32_t sysOrgX = vc->ctx.lcSysExtX != 0 ? vc->ctx.lcSysOrgX : hdr->desktopLeft;
        int32_t sysOrgY = vc->ctx.lcSysExtY != 0 ? vc->ctx.lcSysOrgY : hdr->desktopTop;
        int32_t sysExtX = vc->ctx.lcSysExtX != 0 ? vc->ctx.lcSysExtX : (hdr->desktopWidth > 0 ? hdr->desktopWidth : 1920);
        int32_t sysExtY = vc->ctx.lcSysExtY != 0 ? vc->ctx.lcSysExtY : (hdr->desktopHeight > 0 ? hdr->desktopHeight : 1080);

        int32_t outX = aasc_map_axis(slot->screenX, sysOrgX, sysExtX, vc->ctx.lcOutOrgX, vc->ctx.lcOutExtX);
        int32_t outY = aasc_map_axis(slot->screenY, sysOrgY, sysExtY, vc->ctx.lcOutOrgY, vc->ctx.lcOutExtY);
        /* 标准 Wintab 默认以左下为原点：当 lcOutExtY > 0 且非系统上下文时翻转 Y */
        if (vc->ctx.lcOutExtY > 0 && (vc->ctx.lcOptions & CXO_SYSTEM) == 0) {
            outY = vc->ctx.lcOutOrgY + vc->ctx.lcOutExtY - (outY - vc->ctx.lcOutOrgY);
        } else if (vc->ctx.lcOutExtY < 0) {
            /* 负扩展常见于屏幕坐标系 (0..height-1) -> 从 lcOutOrgY 开始向上延伸 */
            outY = aasc_map_axis(slot->screenY, sysOrgY, sysExtY, vc->ctx.lcOutOrgY, -vc->ctx.lcOutExtY);
        }

        uint32_t changed = 0;
        if (outX != vc->lastX) changed |= WT_PK_X;
        if (outY != vc->lastY) changed |= WT_PK_Y;
        if ((uint32_t)slot->pressure != vc->lastPressure) changed |= WT_PK_NORMAL_PRESSURE;
        if ((uint32_t)slot->buttons != vc->lastButtons) changed |= WT_PK_BUTTONS;
        changed |= WT_PK_ORIENTATION | WT_PK_STATUS | WT_PK_CURSOR;

        vc->lastX = outX;
        vc->lastY = outY;
        vc->lastPressure = slot->pressure;
        vc->lastButtons = slot->buttons;

        uint32_t serial = ++vc->nextSerial;
        if (serial == 0) serial = ++vc->nextSerial;

        uint8_t packed[MAX_PACKET_BYTES];
        size_t packedLen = aasc_pack_wintab_packet(
            vc->ctx.lcPktData, (uintptr_t)vc->handle, serial,
            slot, outX, outY, changed, packed, sizeof(packed));
        queue_push_locked(vc, serial, packed, (uint32_t)packedLen);

        if (sendMsgs && msgCount < MAX_CONTEXTS * 2) {
            msgs[msgCount].hwnd = vc->hwnd;
            msgs[msgCount].msg = base + WT_PACKET_OFF;
            msgs[msgCount].wParam = (WPARAM)serial;
            msgs[msgCount].lParam = (LPARAM)vc->handle;
            msgCount++;
        }
    }
    LeaveCriticalSection(&g_lock);

    for (int i = 0; i < msgCount; i++) {
        PostMessageW(msgs[i].hwnd, msgs[i].msg, msgs[i].wParam, msgs[i].lParam);
    }
}

static DWORD WINAPI shm_dispatch_thread(LPVOID param)
{
    (void)param;
    uint64_t localSeq = 0;
    int synced = 0;

    while (InterlockedCompareExchange(&g_threadStop, 0, 0) == 0) {
        ensure_shm_open();
        if (!g_shmView) {
            Sleep(25);
            continue;
        }

        AascWintabShmHeader hdr = g_shmView->header;
        if (hdr.magic != AASC_WINTAB_SHM_MAGIC || hdr.version != AASC_WINTAB_SHM_VER) {
            Sleep(25);
            continue;
        }

        if (!synced) {
            /* 若打开共享内存时宿主已处于活跃笔态，回退 1 槽确保不丢首帧入屏包 */
            localSeq = (hdr.active != 0 && hdr.writeSeq > 0) ? (hdr.writeSeq - 1) : hdr.writeSeq;
            synced = 1;
        }

        uint64_t remoteSeq = hdr.writeSeq;
        if (remoteSeq < localSeq) {
            /* 宿主重启导致序列号回零，重新同步 */
            localSeq = remoteSeq;
        } else if (remoteSeq - localSeq > AASC_WINTAB_RING_CAP) {
            localSeq = remoteSeq - AASC_WINTAB_RING_CAP;
        }

        int processed = 0;
        while (localSeq < remoteSeq) {
            localSeq++;
            AascWintabShmSlot slot = g_shmView->slots[localSeq % AASC_WINTAB_RING_CAP];
            dispatch_slot_to_contexts(&hdr, &slot);
            processed = 1;
        }

        /* 宿主异常退出兜底：超过 2000ms 无更新时自动发离屏取消，防止绘图软件卡笔 */
        if (InterlockedCompareExchange(&g_remoteActive, 0, 0) != 0) {
            uint64_t nowMs = GetTickCount64();
            if (hdr.active == 0 || (nowMs > hdr.lastUpdateTickMs && nowMs - hdr.lastUpdateTickMs > 2000u)) {
                AascWintabShmSlot cancelSlot;
                memset(&cancelSlot, 0, sizeof(cancelSlot));
                cancelSlot.flags = AASC_PEN_FLAG_CANCEL;
                dispatch_slot_to_contexts(&hdr, &cancelSlot);
            }
        }

        if (!processed) {
            if (g_evtHandle) {
                DWORD wr = WaitForSingleObject(g_evtHandle, 4);
                /* ManualReset 事件保持置位时避免空转占 CPU */
                if (wr == WAIT_OBJECT_0 && g_shmView->header.writeSeq == localSeq) {
                    Sleep(2);
                }
            } else {
                Sleep(2);
            }
        }
    }

    close_shm();
    return 0;
}

static void start_dispatch_thread_locked(void)
{
    if (g_thread != NULL) return;
    InterlockedExchange(&g_threadStop, 0);
    g_thread = CreateThread(NULL, 0, shm_dispatch_thread, NULL, 0, NULL);
}

static void stop_dispatch_thread_if_idle(void)
{
    HANDLE toJoin = NULL;
    EnterCriticalSection(&g_lock);
    if (count_active_contexts_locked() == 0 && g_thread != NULL) {
        InterlockedExchange(&g_threadStop, 1);
        toJoin = g_thread;
        g_thread = NULL;
    }
    LeaveCriticalSection(&g_lock);
    if (toJoin) {
        WaitForSingleObject(toJoin, 500);
        CloseHandle(toJoin);
    }
}

/* ============================================================================
 * WTInfoA / WTInfoW 查表实现
 * ============================================================================ */

static UINT copy_info_bytes(LPVOID dst, const void *src, UINT size)
{
    if (dst && src && size > 0) memcpy(dst, src, size);
    return size;
}

static UINT copy_info_str(LPVOID dst, const WCHAR *wide, int isWide)
{
    if (isWide) {
        UINT bytes = (UINT)((wcslen(wide) + 1) * sizeof(WCHAR));
        if (dst) memcpy(dst, wide, bytes);
        return bytes;
    }
    char narrow[128];
    int len = WideCharToMultiByte(CP_ACP, 0, wide, -1, narrow, (int)sizeof(narrow), NULL, NULL);
    if (len <= 0) return 0;
    if (dst) memcpy(dst, narrow, (size_t)len);
    return (UINT)len;
}

static UINT wt_info_common(UINT wCategory, UINT nIndex, LPVOID lpOutput, int isWide)
{
    if (wCategory == WTI_INTERFACE) {
        WORD v16;
        UINT v32;
        switch (nIndex) {
            case IFC_WINTABID:    return copy_info_str(lpOutput, L"AASC Virtual Wintab 1.4", isWide);
            case IFC_SPECVERSION: v16 = 0x0104; return copy_info_bytes(lpOutput, &v16, sizeof(v16));
            case IFC_IMPLVERSION: v16 = 0x0100; return copy_info_bytes(lpOutput, &v16, sizeof(v16));
            case IFC_NDEVICES:    v32 = 1; return copy_info_bytes(lpOutput, &v32, sizeof(v32));
            case IFC_NCURSORS:    v32 = 3; return copy_info_bytes(lpOutput, &v32, sizeof(v32)); /* 0:Puck, 1:Stylus, 2:Eraser */
            case IFC_NCONTEXTS:   v32 = MAX_CONTEXTS; return copy_info_bytes(lpOutput, &v32, sizeof(v32));
            case IFC_CTXOPTIONS:  v32 = CXO_SYSTEM | CXO_PEN | CXO_MESSAGES; return copy_info_bytes(lpOutput, &v32, sizeof(v32));
            case IFC_CTXSAVESIZE: v32 = 0; return copy_info_bytes(lpOutput, &v32, sizeof(v32));
            case IFC_NEXTENSIONS: v32 = 0; return copy_info_bytes(lpOutput, &v32, sizeof(v32));
            case IFC_NMANAGERS:   v32 = 1; return copy_info_bytes(lpOutput, &v32, sizeof(v32));
            default:              return 0;
        }
    }

    if (wCategory == WTI_STATUS) {
        UINT v32 = 0;
        WTPKT pkt = ALL_PKT_DATA;
        switch (nIndex) {
            case STA_CONTEXTS:
                EnterCriticalSection(&g_lock);
                v32 = (UINT)count_active_contexts_locked();
                LeaveCriticalSection(&g_lock);
                return copy_info_bytes(lpOutput, &v32, sizeof(v32));
            case STA_SYSCTXS:  v32 = 1; return copy_info_bytes(lpOutput, &v32, sizeof(v32));
            case STA_PKTRATE:  v32 = 250; return copy_info_bytes(lpOutput, &v32, sizeof(v32));
            case STA_PKTDATA:  return copy_info_bytes(lpOutput, &pkt, sizeof(pkt));
            case STA_MANAGERS: v32 = 1; return copy_info_bytes(lpOutput, &v32, sizeof(v32));
            case STA_SYSTEM:   v32 = 1; return copy_info_bytes(lpOutput, &v32, sizeof(v32));
            default:           return 0;
        }
    }

    if (wCategory == WTI_DEFCONTEXT || wCategory == WTI_DEFSYSCTX ||
        wCategory == WTI_DDCTXS || wCategory == WTI_DSCTXS) {
        int isSys = (wCategory == WTI_DEFSYSCTX || wCategory == WTI_DSCTXS);
        LOGCONTEXTW lcw;
        fill_default_context_w(&lcw, isSys);
        if (isWide) return copy_info_bytes(lpOutput, &lcw, sizeof(lcw));
        LOGCONTEXTA lca;
        convert_ctx_w_to_a(&lcw, &lca);
        return copy_info_bytes(lpOutput, &lca, sizeof(lca));
    }

    if (wCategory >= WTI_DEVICES && wCategory < WTI_DEVICES + 16) {
        if (wCategory != WTI_DEVICES) return 0;
        UINT v32;
        WTPKT pkt;
        AXIS axis;
        AXIS ori[3];
        switch (nIndex) {
            case DVC_NAME:       return copy_info_str(lpOutput, L"AASC Remote Wintab", isWide);
            case DVC_HARDWARE:   v32 = HWC_INTEGRATED | HWC_HARDPROX | HWC_PHYSID_CURSORS; return copy_info_bytes(lpOutput, &v32, sizeof(v32));
            case DVC_NCSRTYPES:  v32 = 3; return copy_info_bytes(lpOutput, &v32, sizeof(v32));
            case DVC_FIRSTCSR:   v32 = 0; return copy_info_bytes(lpOutput, &v32, sizeof(v32));
            case DVC_PKTRATE:    v32 = 250; return copy_info_bytes(lpOutput, &v32, sizeof(v32));
            case DVC_PKTDATA:    pkt = ALL_PKT_DATA; return copy_info_bytes(lpOutput, &pkt, sizeof(pkt));
            case DVC_PKTMODE:    pkt = 0; return copy_info_bytes(lpOutput, &pkt, sizeof(pkt));
            case DVC_CSRDATA:    pkt = ALL_PKT_DATA; return copy_info_bytes(lpOutput, &pkt, sizeof(pkt));
            case DVC_XMARGIN:
            case DVC_YMARGIN:
            case DVC_ZMARGIN:    v32 = 0; return copy_info_bytes(lpOutput, &v32, sizeof(v32));
            case DVC_X:
            case DVC_Y:
                axis.axMin = 0; axis.axMax = 65535; axis.axUnits = TU_INCHES; axis.axResolution = 2540u << 16;
                return copy_info_bytes(lpOutput, &axis, sizeof(axis));
            case DVC_Z:
                axis.axMin = 0; axis.axMax = 255; axis.axUnits = TU_NONE; axis.axResolution = 1u << 16;
                return copy_info_bytes(lpOutput, &axis, sizeof(axis));
            case DVC_NPRESSURE:
                axis.axMin = 0; axis.axMax = AASC_WINTAB_MAX_PRESSURE; axis.axUnits = TU_NONE; axis.axResolution = 1u << 16;
                return copy_info_bytes(lpOutput, &axis, sizeof(axis));
            case DVC_TPRESSURE:
                axis.axMin = 0; axis.axMax = 0; axis.axUnits = TU_NONE; axis.axResolution = 0;
                return copy_info_bytes(lpOutput, &axis, sizeof(axis));
            case DVC_ORIENTATION:
                ori[0].axMin = 0; ori[0].axMax = 3600; ori[0].axUnits = TU_CIRCLE; ori[0].axResolution = 3600u << 16;
                ori[1].axMin = -900; ori[1].axMax = 900; ori[1].axUnits = TU_CIRCLE; ori[1].axResolution = 3600u << 16;
                ori[2].axMin = 0; ori[2].axMax = 3600; ori[2].axUnits = TU_CIRCLE; ori[2].axResolution = 3600u << 16;
                return copy_info_bytes(lpOutput, ori, sizeof(ori));
            case DVC_ROTATION:
                ori[0].axMin = -900; ori[0].axMax = 900; ori[0].axUnits = TU_CIRCLE; ori[0].axResolution = 3600u << 16;
                ori[1].axMin = -900; ori[1].axMax = 900; ori[1].axUnits = TU_CIRCLE; ori[1].axResolution = 3600u << 16;
                ori[2].axMin = 0; ori[2].axMax = 3600; ori[2].axUnits = TU_CIRCLE; ori[2].axResolution = 3600u << 16;
                return copy_info_bytes(lpOutput, ori, sizeof(ori));
            case DVC_PNPID:      return copy_info_str(lpOutput, L"AASC0001", isWide);
            default:             return 0;
        }
    }

    if (wCategory >= WTI_CURSORS && wCategory < WTI_CURSORS + 3) {
        UINT idx = wCategory - WTI_CURSORS;
        UINT v32;
        BYTE v8;
        WTPKT pkt;
        switch (nIndex) {
            case CSR_NAME:
                return copy_info_str(lpOutput, idx == 2 ? L"Inverted Eraser" : (idx == 1 ? L"Stylus" : L"Puck"), isWide);
            case CSR_ACTIVE:       v32 = 1; return copy_info_bytes(lpOutput, &v32, sizeof(v32));
            case CSR_PKTDATA:      pkt = ALL_PKT_DATA; return copy_info_bytes(lpOutput, &pkt, sizeof(pkt));
            case CSR_BUTTONS:      v8 = 3; return copy_info_bytes(lpOutput, &v8, sizeof(v8));
            case CSR_BUTTONBITS:   v8 = 3; return copy_info_bytes(lpOutput, &v8, sizeof(v8));
            case CSR_NPBUTTON:     v8 = 0; return copy_info_bytes(lpOutput, &v8, sizeof(v8));
            case CSR_PHYSID:       v32 = 0xAA00u + idx; return copy_info_bytes(lpOutput, &v32, sizeof(v32));
            case CSR_CAPABILITIES: v32 = idx == 2 ? CRC_INVERT : 0u; return copy_info_bytes(lpOutput, &v32, sizeof(v32));
            case CSR_TYPE:         v32 = idx == 2 ? 0x082Au : (idx == 1 ? 0x0822u : 0x0802u); return copy_info_bytes(lpOutput, &v32, sizeof(v32));
            default:               return 0;
        }
    }

    if (wCategory >= WTI_EXTENSIONS) return 0;
    return 0;
}

/* ============================================================================
 * 导出函数实现
 * ============================================================================ */

UINT WINAPI WTInfoA(UINT wCategory, UINT nIndex, LPVOID lpOutput)
{
    if (g_real.WTInfoA && InterlockedCompareExchange(&g_remoteActive, 0, 0) == 0) {
        UINT realRes = g_real.WTInfoA(wCategory, nIndex, lpOutput);
        if (realRes != 0) return realRes;
    }
    return wt_info_common(wCategory, nIndex, lpOutput, 0);
}

UINT WINAPI WTInfoW(UINT wCategory, UINT nIndex, LPVOID lpOutput)
{
    if (g_real.WTInfoW && InterlockedCompareExchange(&g_remoteActive, 0, 0) == 0) {
        UINT realRes = g_real.WTInfoW(wCategory, nIndex, lpOutput);
        if (realRes != 0) return realRes;
    }
    return wt_info_common(wCategory, nIndex, lpOutput, 1);
}

static HCTX wt_open_common(HWND hWnd, const LOGCONTEXTW *lpLogCtx, BOOL fEnable)
{
    if (!lpLogCtx) return NULL;
    EnterCriticalSection(&g_lock);
    VirtualContext *slot = NULL;
    for (int i = 0; i < MAX_CONTEXTS; i++) {
        if (!g_contexts[i].inUse) { slot = &g_contexts[i]; break; }
    }
    if (!slot) {
        LeaveCriticalSection(&g_lock);
        return NULL;
    }

    memset(slot, 0, sizeof(*slot));
    slot->inUse = 1;
    slot->handle = (HCTX)(uintptr_t)(++g_nextHandleValue);
    slot->hwnd = hWnd;
    slot->ctx = *lpLogCtx;
    if (slot->ctx.lcMsgBase == 0) slot->ctx.lcMsgBase = WT_DEFBASE;
    if (slot->ctx.lcPktData == 0) slot->ctx.lcPktData = ALL_PKT_DATA;
    slot->enabled = fEnable ? TRUE : FALSE;
    slot->queueCap = DEFAULT_QUEUE_CAP;

    /* 若同目录存在真实 wintab32_real.dll，同时打开透传句柄 */
    if (g_real.WTOpenW) {
        LOGCONTEXTW copy = *lpLogCtx;
        slot->realHandle = g_real.WTOpenW(hWnd, &copy, fEnable);
    }

    HCTX h = slot->handle;
    start_dispatch_thread_locked();
    LeaveCriticalSection(&g_lock);
    return h;
}

HCTX WINAPI WTOpenW(HWND hWnd, LOGCONTEXTW *lpLogCtx, BOOL fEnable)
{
    return wt_open_common(hWnd, lpLogCtx, fEnable);
}

HCTX WINAPI WTOpenA(HWND hWnd, LOGCONTEXTA *lpLogCtx, BOOL fEnable)
{
    if (!lpLogCtx) return NULL;
    LOGCONTEXTW lcw;
    convert_ctx_a_to_w(lpLogCtx, &lcw);
    return wt_open_common(hWnd, &lcw, fEnable);
}

BOOL WINAPI WTClose(HCTX hCtx)
{
    HCTX realToClose = NULL;
    EnterCriticalSection(&g_lock);
    VirtualContext *vc = find_context_locked(hCtx);
    if (!vc) {
        LeaveCriticalSection(&g_lock);
        return FALSE;
    }
    realToClose = vc->realHandle;
    vc->inUse = 0;
    vc->handle = NULL;
    vc->realHandle = NULL;
    LeaveCriticalSection(&g_lock);

    if (realToClose && g_real.WTClose) g_real.WTClose(realToClose);
    stop_dispatch_thread_if_idle();
    return TRUE;
}

BOOL WINAPI WTEnable(HCTX hCtx, BOOL fEnable)
{
    HCTX realH = NULL;
    EnterCriticalSection(&g_lock);
    VirtualContext *vc = find_context_locked(hCtx);
    if (!vc) { LeaveCriticalSection(&g_lock); return FALSE; }
    vc->enabled = fEnable ? TRUE : FALSE;
    realH = vc->realHandle;
    LeaveCriticalSection(&g_lock);
    if (realH && g_real.WTEnable) g_real.WTEnable(realH, fEnable);
    return TRUE;
}

BOOL WINAPI WTOverlap(HCTX hCtx, BOOL fToTop)
{
    HCTX realH = NULL;
    EnterCriticalSection(&g_lock);
    VirtualContext *vc = find_context_locked(hCtx);
    if (!vc) { LeaveCriticalSection(&g_lock); return FALSE; }
    realH = vc->realHandle;
    LeaveCriticalSection(&g_lock);
    if (realH && g_real.WTOverlap) g_real.WTOverlap(realH, fToTop);
    return TRUE;
}

BOOL WINAPI WTGetW(HCTX hCtx, LOGCONTEXTW *lpLogCtx)
{
    if (!lpLogCtx) return FALSE;
    EnterCriticalSection(&g_lock);
    VirtualContext *vc = find_context_locked(hCtx);
    if (!vc) { LeaveCriticalSection(&g_lock); return FALSE; }
    *lpLogCtx = vc->ctx;
    LeaveCriticalSection(&g_lock);
    return TRUE;
}

BOOL WINAPI WTGetA(HCTX hCtx, LOGCONTEXTA *lpLogCtx)
{
    if (!lpLogCtx) return FALSE;
    LOGCONTEXTW lcw;
    if (!WTGetW(hCtx, &lcw)) return FALSE;
    convert_ctx_w_to_a(&lcw, lpLogCtx);
    return TRUE;
}

BOOL WINAPI WTSetW(HCTX hCtx, LOGCONTEXTW *lpLogCtx)
{
    if (!lpLogCtx) return FALSE;
    HCTX realH = NULL;
    EnterCriticalSection(&g_lock);
    VirtualContext *vc = find_context_locked(hCtx);
    if (!vc) { LeaveCriticalSection(&g_lock); return FALSE; }
    vc->ctx = *lpLogCtx;
    realH = vc->realHandle;
    LeaveCriticalSection(&g_lock);
    if (realH && g_real.WTSetW) g_real.WTSetW(realH, lpLogCtx);
    return TRUE;
}

BOOL WINAPI WTSetA(HCTX hCtx, LOGCONTEXTA *lpLogCtx)
{
    if (!lpLogCtx) return FALSE;
    LOGCONTEXTW lcw;
    convert_ctx_a_to_w(lpLogCtx, &lcw);
    return WTSetW(hCtx, &lcw);
}

BOOL WINAPI WTPacket(HCTX hCtx, UINT wSerial, LPVOID lpPkt)
{
    HCTX realH = NULL;
    int isRealHandle = 0;
    EnterCriticalSection(&g_lock);
    VirtualContext *vc = find_context_locked(hCtx);
    if (!vc) { LeaveCriticalSection(&g_lock); return FALSE; }
    realH = vc->realHandle;
    isRealHandle = (realH != NULL && hCtx == realH) ? 1 : 0;
    if (isRealHandle) {
        LeaveCriticalSection(&g_lock);
        return g_real.WTPacket ? g_real.WTPacket(realH, wSerial, lpPkt) : FALSE;
    }

    int cap = vc->queueCap > 0 ? vc->queueCap : DEFAULT_QUEUE_CAP;
    for (int i = 0; i < vc->queueCount; i++) {
        int idx = (vc->queueHead + i) % cap;
        if (vc->queue[idx].serial == wSerial) {
            if (lpPkt) memcpy(lpPkt, vc->queue[idx].data, vc->queue[idx].size);
            /* 弹出该序号及更早的包（符合 Wintab 1.4 队列语义） */
            vc->queueHead = (idx + 1) % cap;
            vc->queueCount -= (i + 1);
            LeaveCriticalSection(&g_lock);
            return TRUE;
        }
    }
    LeaveCriticalSection(&g_lock);

    if (realH && g_real.WTPacket && InterlockedCompareExchange(&g_remoteActive, 0, 0) == 0) {
        return g_real.WTPacket(realH, wSerial, lpPkt);
    }
    return FALSE;
}

static int drain_packets_common(HCTX hCtx, int cMaxPkts, LPVOID lpPkts, int remove)
{
    if (cMaxPkts <= 0) return 0;
    HCTX realH = NULL;
    int isRealHandle = 0;
    EnterCriticalSection(&g_lock);
    VirtualContext *vc = find_context_locked(hCtx);
    if (!vc) { LeaveCriticalSection(&g_lock); return 0; }
    realH = vc->realHandle;
    isRealHandle = (realH != NULL && hCtx == realH) ? 1 : 0;
    if (isRealHandle) {
        LeaveCriticalSection(&g_lock);
        if (remove && g_real.WTPacketsGet) return g_real.WTPacketsGet(realH, cMaxPkts, lpPkts);
        if (!remove && g_real.WTPacketsPeek) return g_real.WTPacketsPeek(realH, cMaxPkts, lpPkts);
        return 0;
    }

    int cap = vc->queueCap > 0 ? vc->queueCap : DEFAULT_QUEUE_CAP;
    int take = vc->queueCount < cMaxPkts ? vc->queueCount : cMaxPkts;
    uint8_t *out = (uint8_t *)lpPkts;
    size_t offset = 0;
    for (int i = 0; i < take; i++) {
        int idx = (vc->queueHead + i) % cap;
        if (out) {
            memcpy(out + offset, vc->queue[idx].data, vc->queue[idx].size);
            offset += vc->queue[idx].size;
        }
    }
    if (remove && take > 0) {
        vc->queueHead = (vc->queueHead + take) % cap;
        vc->queueCount -= take;
    }
    LeaveCriticalSection(&g_lock);

    if (take == 0 && realH && InterlockedCompareExchange(&g_remoteActive, 0, 0) == 0) {
        if (remove && g_real.WTPacketsGet) return g_real.WTPacketsGet(realH, cMaxPkts, lpPkts);
        if (!remove && g_real.WTPacketsPeek) return g_real.WTPacketsPeek(realH, cMaxPkts, lpPkts);
    }
    return take;
}

int WINAPI WTPacketsGet(HCTX hCtx, int cMaxPkts, LPVOID lpPkts)
{
    return drain_packets_common(hCtx, cMaxPkts, lpPkts, 1);
}

int WINAPI WTPacketsPeek(HCTX hCtx, int cMaxPkts, LPVOID lpPkts)
{
    return drain_packets_common(hCtx, cMaxPkts, lpPkts, 0);
}

int WINAPI WTDataGet(HCTX hCtx, UINT wBegin, UINT wEnd, int cMaxPkts, LPVOID lpPkts, int *lpNPkts)
{
    (void)wBegin; (void)wEnd;
    int n = drain_packets_common(hCtx, cMaxPkts, lpPkts, 1);
    if (lpNPkts) *lpNPkts = n;
    return n;
}

int WINAPI WTDataPeek(HCTX hCtx, UINT wBegin, UINT wEnd, int cMaxPkts, LPVOID lpPkts, int *lpNPkts)
{
    (void)wBegin; (void)wEnd;
    int n = drain_packets_common(hCtx, cMaxPkts, lpPkts, 0);
    if (lpNPkts) *lpNPkts = n;
    return n;
}

BOOL WINAPI WTQueuePacketsEx(HCTX hCtx, UINT *lpOld, UINT *lpNew)
{
    EnterCriticalSection(&g_lock);
    VirtualContext *vc = find_context_locked(hCtx);
    if (!vc || vc->queueCount <= 0) {
        LeaveCriticalSection(&g_lock);
        return FALSE;
    }
    int cap = vc->queueCap > 0 ? vc->queueCap : DEFAULT_QUEUE_CAP;
    UINT oldest = vc->queue[vc->queueHead].serial;
    UINT newest = vc->queue[(vc->queueHead + vc->queueCount - 1) % cap].serial;
    LeaveCriticalSection(&g_lock);
    if (lpOld) *lpOld = oldest;
    if (lpNew) *lpNew = newest;
    return TRUE;
}

int WINAPI WTQueueSizeGet(HCTX hCtx)
{
    EnterCriticalSection(&g_lock);
    VirtualContext *vc = find_context_locked(hCtx);
    int cap = vc ? vc->queueCap : 0;
    LeaveCriticalSection(&g_lock);
    return cap;
}

BOOL WINAPI WTQueueSizeSet(HCTX hCtx, int nPkts)
{
    if (nPkts < 1 || nPkts > MAX_QUEUE_CAP) return FALSE;
    HCTX realH = NULL;
    EnterCriticalSection(&g_lock);
    VirtualContext *vc = find_context_locked(hCtx);
    if (!vc) { LeaveCriticalSection(&g_lock); return FALSE; }
    vc->queueCap = nPkts;
    vc->queueHead = 0;
    vc->queueCount = 0;
    realH = vc->realHandle;
    LeaveCriticalSection(&g_lock);
    if (realH && g_real.WTQueueSizeSet) g_real.WTQueueSizeSet(realH, nPkts);
    return TRUE;
}

BOOL WINAPI WTConfig(HCTX hCtx, HWND hWnd) { (void)hCtx; (void)hWnd; return FALSE; }
BOOL WINAPI WTExtGet(HCTX hCtx, UINT wExt, LPVOID lpData) { (void)hCtx; (void)wExt; (void)lpData; return FALSE; }
BOOL WINAPI WTExtSet(HCTX hCtx, UINT wExt, LPVOID lpData) { (void)hCtx; (void)wExt; (void)lpData; return FALSE; }
BOOL WINAPI WTSave(HCTX hCtx, LPVOID lpData) { (void)hCtx; (void)lpData; return FALSE; }
HCTX WINAPI WTRestore(HWND hWnd, LPVOID lpSaveInfo, BOOL fEnable) { (void)hWnd; (void)lpSaveInfo; (void)fEnable; return NULL; }
HMGR WINAPI WTMgrOpen(HWND hWnd, UINT wMsgBase) { (void)hWnd; (void)wMsgBase; return (HMGR)(uintptr_t)0x2000u; }
BOOL WINAPI WTMgrClose(HMGR hMgr) { return hMgr != NULL ? TRUE : FALSE; }

BOOL WINAPI DllMain(HINSTANCE hinstDLL, DWORD fdwReason, LPVOID lpvReserved)
{
    (void)lpvReserved;
    if (fdwReason == DLL_PROCESS_ATTACH) {
        DisableThreadLibraryCalls(hinstDLL);
        g_selfModule = hinstDLL;
        InitializeCriticalSection(&g_lock);
        g_initialized = 1;
        try_load_real_wintab();
    } else if (fdwReason == DLL_PROCESS_DETACH) {
        if (g_initialized) {
            InterlockedExchange(&g_threadStop, 1);
            if (g_thread) {
                WaitForSingleObject(g_thread, 200);
                CloseHandle(g_thread);
                g_thread = NULL;
            }
            close_shm();
            if (g_real.module) {
                FreeLibrary(g_real.module);
                g_real.module = NULL;
            }
            DeleteCriticalSection(&g_lock);
            g_initialized = 0;
        }
    }
    return TRUE;
}
