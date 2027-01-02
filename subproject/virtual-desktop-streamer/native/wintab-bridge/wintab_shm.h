#ifndef AASC_WINTAB_SHM_H
#define AASC_WINTAB_SHM_H

#include <stdint.h>

/* 与 Plugin.Host/WindowsPenOutput.cs 严格逐字节对齐的跨 32/64 位共享内存 ABI */
#define AASC_WINTAB_SHM_NAME_A "Local\\AascWintabBridgeV1_Shm"
#define AASC_WINTAB_EVT_NAME_A "Local\\AascWintabBridgeV1_Evt"
#define AASC_WINTAB_SHM_MAGIC  0x57544141u /* "AAWT" */
#define AASC_WINTAB_SHM_VER    1u
#define AASC_WINTAB_RING_CAP   256u
#define AASC_WINTAB_MAX_PRESSURE 8191u

#define AASC_PEN_FLAG_IN_RANGE (1u << 0)
#define AASC_PEN_FLAG_TIP_DOWN (1u << 1)
#define AASC_PEN_FLAG_BARREL1  (1u << 2)
#define AASC_PEN_FLAG_BARREL2  (1u << 3)
#define AASC_PEN_FLAG_ERASER   (1u << 4)
#define AASC_PEN_FLAG_CANCEL   (1u << 5)

#pragma pack(push, 1)

typedef struct AascWintabShmHeader {
    uint32_t magic;
    uint32_t version;
    uint32_t hostPid;
    uint32_t active;
    int32_t  desktopLeft;
    int32_t  desktopTop;
    int32_t  desktopWidth;
    int32_t  desktopHeight;
    int32_t  monitorLeft;
    int32_t  monitorTop;
    int32_t  monitorWidth;
    int32_t  monitorHeight;
    uint64_t lastUpdateTickMs;
    uint64_t writeSeq;
} AascWintabShmHeader;

typedef struct AascWintabShmSlot {
    uint32_t seq;
    uint32_t timestampMs;
    int32_t  screenX;
    int32_t  screenY;
    uint16_t normX;
    uint16_t normY;
    uint16_t pressure;
    uint16_t twist;
    int16_t  tiltX;
    int16_t  tiltY;
    uint16_t flags;
    uint8_t  distance;
    uint8_t  buttons;
} AascWintabShmSlot;

typedef struct AascWintabShmBlock {
    AascWintabShmHeader header;
    AascWintabShmSlot   slots[AASC_WINTAB_RING_CAP];
} AascWintabShmBlock;

#pragma pack(pop)

_Static_assert(sizeof(AascWintabShmHeader) == 64, "AascWintabShmHeader must be 64 bytes");
_Static_assert(sizeof(AascWintabShmSlot) == 32, "AascWintabShmSlot must be 32 bytes");
_Static_assert(sizeof(AascWintabShmBlock) == 8256, "AascWintabShmBlock must be 8256 bytes");

#endif /* AASC_WINTAB_SHM_H */
