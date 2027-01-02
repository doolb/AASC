#ifndef AASC_WINTAB_PACK_H
#define AASC_WINTAB_PACK_H

#include <math.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include "wintab_shm.h"

/* Wintab 1.4 标准 PK_* 数据位定义 */
#define WT_PK_CONTEXT          0x0001u
#define WT_PK_STATUS           0x0002u
#define WT_PK_TIME             0x0004u
#define WT_PK_CHANGED          0x0008u
#define WT_PK_SERIAL_NUMBER    0x0010u
#define WT_PK_CURSOR           0x0020u
#define WT_PK_BUTTONS          0x0040u
#define WT_PK_X                0x0080u
#define WT_PK_Y                0x0100u
#define WT_PK_Z                0x0200u
#define WT_PK_NORMAL_PRESSURE  0x0400u
#define WT_PK_TANGENT_PRESSURE 0x0800u
#define WT_PK_ORIENTATION      0x1000u
#define WT_PK_ROTATION         0x2000u

/* Wintab 1.4 PK_STATUS 标志 */
#define WT_TPS_PROXIMITY       0x0001u
#define WT_TPS_QUEUE_ERR       0x0002u
#define WT_TPS_MARGIN          0x0004u
#define WT_TPS_GRAB            0x0008u
#define WT_TPS_INVERT          0x0010u

typedef struct AascWtOrientation {
    int32_t orAzimuth;
    int32_t orAltitude;
    int32_t orTwist;
} AascWtOrientation;

typedef struct AascWtRotation {
    int32_t roPitch;
    int32_t roRoll;
    int32_t roYaw;
} AascWtRotation;

/* 将笛卡尔倾角 (0.1°) 反算为 Wintab 球坐标 (orAzimuth 0..3599, orAltitude -900..900, orTwist 0..3599) */
static inline void aasc_tilt_to_orientation(
    int16_t tiltXDeci, int16_t tiltYDeci, int inverted, uint16_t twistDeci,
    AascWtOrientation *outOri)
{
    const double pi = 3.14159265358979323846;
    double txDeg = (double)tiltXDeci / 10.0;
    double tyDeg = (double)tiltYDeci / 10.0;
    if (txDeg > 89.9) txDeg = 89.9;
    if (txDeg < -89.9) txDeg = -89.9;
    if (tyDeg > 89.9) tyDeg = 89.9;
    if (tyDeg < -89.9) tyDeg = -89.9;

    double tanX = tan(txDeg * (pi / 180.0));
    double tanY = tan(tyDeg * (pi / 180.0));
    double r = sqrt(tanX * tanX + tanY * tanY);

    outOri->orTwist = (int32_t)(twistDeci % 3600u);
    if (r < 1e-6) {
        outOri->orAzimuth = 0;
        outOri->orAltitude = inverted ? -900 : 900;
        return;
    }

    double altDeg = atan2(1.0, r) * (180.0 / pi);
    double azDeg = atan2(tanX, -tanY) * (180.0 / pi);
    if (azDeg < 0.0) azDeg += 360.0;
    int32_t az = (int32_t)llround(azDeg * 10.0) % 3600;
    if (az < 0) az += 3600;
    int32_t absAlt = (int32_t)llround(altDeg * 10.0);
    if (absAlt < 0) absAlt = 0;
    if (absAlt > 900) absAlt = 900;

    outOri->orAzimuth = az;
    outOri->orAltitude = inverted ? -absAlt : absAlt;
}

/* 将屏幕像素坐标线性映射到 Wintab 输出坐标（兼容正负 lcOutExt，例如 Y 轴翻转） */
static inline int32_t aasc_map_axis(
    int32_t screenCoord, int32_t sysOrg, int32_t sysExt, int32_t outOrg, int32_t outExt)
{
    if (sysExt == 0) return outOrg;
    double t = (double)(screenCoord - sysOrg) / (double)sysExt;
    if (t < 0.0) t = 0.0;
    if (t > 1.0) t = 1.0;
    double mapped = (double)outOrg + t * (double)outExt;
    return (int32_t)llround(mapped);
}

static inline size_t aasc_append_bytes(uint8_t *dst, size_t pos, size_t cap, const void *src, size_t len)
{
    if (pos + len > cap) return (size_t)-1;
    memcpy(dst + pos, src, len);
    return pos + len;
}

/* 严格按照 Wintab 1.4 lcPktData 低位到高位顺序打包变长 PACKET 结构 */
static inline size_t aasc_pack_wintab_packet(
    uint32_t pktDataMask,
    uintptr_t hctx,
    uint32_t serial,
    const AascWintabShmSlot *slot,
    int32_t mappedX,
    int32_t mappedY,
    uint32_t changedMask,
    uint8_t *outBuf,
    size_t outCap)
{
    size_t pos = 0;
    int inverted = (slot->flags & AASC_PEN_FLAG_ERASER) != 0 ? 1 : 0;
    int inRange = (slot->flags & AASC_PEN_FLAG_IN_RANGE) != 0 ? 1 : 0;

    if (pktDataMask & WT_PK_CONTEXT) {
        pos = aasc_append_bytes(outBuf, pos, outCap, &hctx, sizeof(hctx));
        if (pos == (size_t)-1) return 0;
    }
    if (pktDataMask & WT_PK_STATUS) {
        uint32_t status = (inRange ? WT_TPS_PROXIMITY : 0u) | (inverted ? WT_TPS_INVERT : 0u);
        pos = aasc_append_bytes(outBuf, pos, outCap, &status, sizeof(status));
        if (pos == (size_t)-1) return 0;
    }
    if (pktDataMask & WT_PK_TIME) {
        uint32_t ts = slot->timestampMs;
        pos = aasc_append_bytes(outBuf, pos, outCap, &ts, sizeof(ts));
        if (pos == (size_t)-1) return 0;
    }
    if (pktDataMask & WT_PK_CHANGED) {
        pos = aasc_append_bytes(outBuf, pos, outCap, &changedMask, sizeof(changedMask));
        if (pos == (size_t)-1) return 0;
    }
    if (pktDataMask & WT_PK_SERIAL_NUMBER) {
        pos = aasc_append_bytes(outBuf, pos, outCap, &serial, sizeof(serial));
        if (pos == (size_t)-1) return 0;
    }
    if (pktDataMask & WT_PK_CURSOR) {
        uint32_t cursor = inverted ? 2u : 1u; /* 1=笔尖 Stylus, 2=橡皮擦 Eraser */
        pos = aasc_append_bytes(outBuf, pos, outCap, &cursor, sizeof(cursor));
        if (pos == (size_t)-1) return 0;
    }
    if (pktDataMask & WT_PK_BUTTONS) {
        uint32_t buttons = (uint32_t)slot->buttons;
        pos = aasc_append_bytes(outBuf, pos, outCap, &buttons, sizeof(buttons));
        if (pos == (size_t)-1) return 0;
    }
    if (pktDataMask & WT_PK_X) {
        pos = aasc_append_bytes(outBuf, pos, outCap, &mappedX, sizeof(mappedX));
        if (pos == (size_t)-1) return 0;
    }
    if (pktDataMask & WT_PK_Y) {
        pos = aasc_append_bytes(outBuf, pos, outCap, &mappedY, sizeof(mappedY));
        if (pos == (size_t)-1) return 0;
    }
    if (pktDataMask & WT_PK_Z) {
        int32_t z = (int32_t)slot->distance;
        pos = aasc_append_bytes(outBuf, pos, outCap, &z, sizeof(z));
        if (pos == (size_t)-1) return 0;
    }
    if (pktDataMask & WT_PK_NORMAL_PRESSURE) {
        uint32_t pressure = (uint32_t)slot->pressure;
        pos = aasc_append_bytes(outBuf, pos, outCap, &pressure, sizeof(pressure));
        if (pos == (size_t)-1) return 0;
    }
    if (pktDataMask & WT_PK_TANGENT_PRESSURE) {
        uint32_t tangent = 0u;
        pos = aasc_append_bytes(outBuf, pos, outCap, &tangent, sizeof(tangent));
        if (pos == (size_t)-1) return 0;
    }
    if (pktDataMask & WT_PK_ORIENTATION) {
        AascWtOrientation ori;
        aasc_tilt_to_orientation(slot->tiltX, slot->tiltY, inverted, slot->twist, &ori);
        pos = aasc_append_bytes(outBuf, pos, outCap, &ori, sizeof(ori));
        if (pos == (size_t)-1) return 0;
    }
    if (pktDataMask & WT_PK_ROTATION) {
        AascWtRotation rot;
        rot.roPitch = 0;
        rot.roRoll = 0;
        rot.roYaw = (int32_t)(slot->twist % 3600u);
        pos = aasc_append_bytes(outBuf, pos, outCap, &rot, sizeof(rot));
        if (pos == (size_t)-1) return 0;
    }
    return pos;
}

#endif /* AASC_WINTAB_PACK_H */
