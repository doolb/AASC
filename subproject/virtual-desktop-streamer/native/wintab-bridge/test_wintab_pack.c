#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include "wintab_shm.h"
#include "wintab_pack.h"

static void test_tilt_to_orientation(void)
{
    AascWtOrientation ori;
    /* 垂直笔：tilt=(0,0) -> altitude=900 */
    aasc_tilt_to_orientation(0, 0, 0, 1234, &ori);
    assert(ori.orAltitude == 900);
    assert(ori.orTwist == 1234);

    /* 橡皮擦倒置：altitude=-900 */
    aasc_tilt_to_orientation(0, 0, 1, 0, &ori);
    assert(ori.orAltitude == -900);

    /* 向右倾斜 30 度 (tiltX=+300, tiltY=0) -> azimuth≈900 (90°), altitude≈600 (60°) */
    aasc_tilt_to_orientation(300, 0, 0, 900, &ori);
    assert(abs(ori.orAzimuth - 900) <= 2);
    assert(abs(ori.orAltitude - 600) <= 2);
    assert(ori.orTwist == 900);

    /* 向上(12点钟 -Y)倾斜 45 度 (tiltX=0, tiltY=-450) -> azimuth≈0, altitude≈450 */
    aasc_tilt_to_orientation(0, -450, 0, 0, &ori);
    assert(ori.orAzimuth <= 2 || ori.orAzimuth >= 3598);
    assert(abs(ori.orAltitude - 450) <= 2);
}

static void test_pack_packet_order(void)
{
    AascWintabShmSlot slot;
    memset(&slot, 0, sizeof(slot));
    slot.seq = 42;
    slot.timestampMs = 123456;
    slot.screenX = 960;
    slot.screenY = 540;
    slot.normX = 32768;
    slot.normY = 32768;
    slot.pressure = 4096;
    slot.twist = 1800;
    slot.distance = 0;
    slot.flags = AASC_PEN_FLAG_IN_RANGE | AASC_PEN_FLAG_TIP_DOWN | AASC_PEN_FLAG_ERASER;
    slot.tiltX = 300;
    slot.tiltY = 0;
    slot.buttons = 1;

    uint32_t mask = WT_PK_CONTEXT | WT_PK_STATUS | WT_PK_SERIAL_NUMBER | WT_PK_CURSOR |
                    WT_PK_BUTTONS | WT_PK_X | WT_PK_Y | WT_PK_NORMAL_PRESSURE | WT_PK_ORIENTATION;
    uint8_t buf[128];
    size_t len = aasc_pack_wintab_packet(mask, (uintptr_t)0x1001u, 77, &slot, 1000, 2000, WT_PK_X | WT_PK_Y, buf, sizeof(buf));
    size_t expected = sizeof(uintptr_t) + 4 + 4 + 4 + 4 + 4 + 4 + 4 + 12;
    assert(len == expected);

    size_t off = 0;
    uintptr_t hctx = 0; memcpy(&hctx, buf + off, sizeof(hctx)); off += sizeof(hctx);
    assert(hctx == (uintptr_t)0x1001u);

    uint32_t status = 0; memcpy(&status, buf + off, 4); off += 4;
    assert(status == (WT_TPS_PROXIMITY | WT_TPS_INVERT));

    uint32_t serial = 0; memcpy(&serial, buf + off, 4); off += 4;
    assert(serial == 77u);

    uint32_t cursor = 0; memcpy(&cursor, buf + off, 4); off += 4;
    assert(cursor == 2u); /* 橡皮擦 */

    uint32_t buttons = 0; memcpy(&buttons, buf + off, 4); off += 4;
    assert(buttons == 1u);

    int32_t x = 0, y = 0;
    memcpy(&x, buf + off, 4); off += 4;
    memcpy(&y, buf + off, 4); off += 4;
    assert(x == 1000 && y == 2000);

    uint32_t pressure = 0; memcpy(&pressure, buf + off, 4); off += 4;
    assert(pressure == 4096u);

    AascWtOrientation ori; memcpy(&ori, buf + off, sizeof(ori)); off += sizeof(ori);
    assert(abs(ori.orAzimuth - 900) <= 2);
    assert(abs(ori.orAltitude - (-600)) <= 2); /* 橡皮擦倒置为负 */
    assert(ori.orTwist == 1800);
    assert(off == len);
}

static void test_map_axis(void)
{
    assert(aasc_map_axis(0, 0, 1920, 0, 65535) == 0);
    assert(aasc_map_axis(1920, 0, 1920, 0, 65535) == 65535);
    assert(aasc_map_axis(960, 0, 1920, 0, 65535) == 32768);
    assert(aasc_map_axis(1920, 1920, 2560, 0, 65535) == 0);
}

int main(void)
{
    test_tilt_to_orientation();
    test_pack_packet_order();
    test_map_axis();
    printf("wintab_pack C tests PASSED\n");
    return 0;
}
