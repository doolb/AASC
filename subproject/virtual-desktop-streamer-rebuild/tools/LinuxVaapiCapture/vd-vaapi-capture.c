/*
 * vd-vaapi-capture.c
 * Linux X11 零拷贝 GPU 桌面采集与 VAAPI H.264 硬件编码辅助工具（无需 root / CAP_SYS_ADMIN / 合成器）。
 * 流程：XCB DRI3 GPU Pixmap + xcb_copy_area(GPU-to-GPU) + XFixes/XRender 硬件光标叠加
 *      + XDamage 静止帧表面复用 + DRM_PRIME VAAPI 导入 + VAAPI VPP (BGRX->NV12/缩放)
 *      + libavcodec h264_vaapi，通过 stdout 输出长度前缀的原始 H.264 Annex-B 帧。
 */
#define _POSIX_C_SOURCE 200809L

#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/uio.h>
#include <time.h>
#include <unistd.h>

#include <xcb/xcb.h>
#include <xcb/dri3.h>
#include <xcb/damage.h>
#include <xcb/xfixes.h>
#include <xcb/render.h>

#include <va/va.h>
#include <va/va_drm.h>
#include <va/va_drmcommon.h>
#include <va/va_vpp.h>

#include <libavcodec/avcodec.h>
#include <libavutil/hwcontext.h>
#include <libavutil/hwcontext_vaapi.h>
#include <libavutil/log.h>
#include <libavutil/opt.h>

static volatile sig_atomic_t g_stop = 0;

static void on_signal(int sig) {
    (void)sig;
    g_stop = 1;
}

static int write_all(int fd, const void *buf, size_t len) {
    const uint8_t *p = (const uint8_t *)buf;
    while (len > 0) {
        ssize_t n = write(fd, p, len);
        if (n < 0) {
            if (errno == EINTR) {
                if (g_stop) return -1;
                continue;
            }
            return -1;
        }
        if (n == 0) return -1;
        p += (size_t)n;
        len -= (size_t)n;
    }
    return 0;
}

static int write_frame_v(int fd, const uint8_t fh[5], const uint8_t *data, size_t len) {
    struct iovec iov[2];
    iov[0].iov_base = (void *)fh;
    iov[0].iov_len = 5;
    iov[1].iov_base = (void *)data;
    iov[1].iov_len = len;
    int idx = 0;
    while (idx < 2) {
        ssize_t n = writev(fd, &iov[idx], 2 - idx);
        if (n < 0) {
            if (errno == EINTR) {
                if (g_stop) return -1;
                continue;
            }
            return -1;
        }
        if (n == 0) return -1;
        size_t rem = (size_t)n;
        while (idx < 2 && rem > 0) {
            if (rem >= iov[idx].iov_len) {
                rem -= iov[idx].iov_len;
                idx++;
            } else {
                iov[idx].iov_base = (uint8_t *)iov[idx].iov_base + rem;
                iov[idx].iov_len -= rem;
                rem = 0;
            }
        }
    }
    return 0;
}

static int parse_int(const char *s, int min_v, int max_v, int *out) {
    if (!s || !*s) return -1;
    char *end = NULL;
    long v = strtol(s, &end, 10);
    if (!end || *end != '\0' || v < min_v || v > max_v) return -1;
    *out = (int)v;
    return 0;
}

static int find_render_formats(xcb_connection_t *c, xcb_visualid_t root_visual,
                               xcb_render_pictformat_t *root_fmt,
                               xcb_render_pictformat_t *argb_fmt) {
    *root_fmt = 0;
    *argb_fmt = 0;
    xcb_render_query_pict_formats_reply_t *rep =
        xcb_render_query_pict_formats_reply(c, xcb_render_query_pict_formats(c), NULL);
    if (!rep) return -1;

    // 1. 查找标准 32 位 ARGB（预乘）格式用于叠加 XFixes 光标纹理。
    for (xcb_render_pictforminfo_iterator_t it = xcb_render_query_pict_formats_formats_iterator(rep);
         it.rem > 0; xcb_render_pictforminfo_next(&it)) {
        xcb_render_pictforminfo_t *f = it.data;
        if (f->type == XCB_RENDER_PICT_TYPE_DIRECT && f->depth == 32 &&
            f->direct.alpha_shift == 24 && f->direct.alpha_mask == 0xff &&
            f->direct.red_shift == 16 && f->direct.red_mask == 0xff &&
            f->direct.green_shift == 8 && f->direct.green_mask == 0xff &&
            f->direct.blue_shift == 0 && f->direct.blue_mask == 0xff) {
            *argb_fmt = f->id;
            break;
        }
    }

    // 2. 查找根窗口 visual 对应的 PictFormat。
    for (xcb_render_pictscreen_iterator_t si = xcb_render_query_pict_formats_screens_iterator(rep);
         si.rem > 0 && *root_fmt == 0; xcb_render_pictscreen_next(&si)) {
        for (xcb_render_pictdepth_iterator_t di = xcb_render_pictscreen_depths_iterator(si.data);
             di.rem > 0 && *root_fmt == 0; xcb_render_pictdepth_next(&di)) {
            for (xcb_render_pictvisual_iterator_t vi = xcb_render_pictdepth_visuals_iterator(di.data);
                 vi.rem > 0; xcb_render_pictvisual_next(&vi)) {
                if (vi.data->visual == root_visual) {
                    *root_fmt = vi.data->format;
                    break;
                }
            }
        }
    }
    free(rep);
    return (*root_fmt != 0) ? 0 : -1;
}

typedef struct {
    xcb_pixmap_t pix;
    xcb_gcontext_t gc;
    xcb_render_picture_t pic;
    uint16_t w, h;
    uint16_t xhot, yhot;
    uint32_t serial;
} CursorCache;

static void free_cursor(xcb_connection_t *c, CursorCache *cc) {
    if (cc->pic) { xcb_render_free_picture(c, cc->pic); cc->pic = 0; }
    if (cc->gc) { xcb_free_gc(c, cc->gc); cc->gc = 0; }
    if (cc->pix) { xcb_free_pixmap(c, cc->pix); cc->pix = 0; }
    cc->w = cc->h = 0;
}

static void refresh_cursor(xcb_connection_t *c, xcb_window_t root,
                           xcb_render_pictformat_t argb_fmt, CursorCache *cc) {
    if (argb_fmt == 0) return;
    xcb_xfixes_get_cursor_image_reply_t *rep =
        xcb_xfixes_get_cursor_image_reply(c, xcb_xfixes_get_cursor_image(c), NULL);
    if (!rep) return;
    if (rep->cursor_serial == cc->serial && cc->pic != 0) {
        free(rep);
        return;
    }
    free_cursor(c, cc);
    if (rep->width > 0 && rep->height > 0 && rep->width <= 256 && rep->height <= 256) {
        uint32_t *pixels = xcb_xfixes_get_cursor_image_cursor_image(rep);
        int plen = xcb_xfixes_get_cursor_image_cursor_image_length(rep);
        if (pixels && plen >= (int)rep->width * (int)rep->height) {
            cc->pix = xcb_generate_id(c);
            xcb_create_pixmap(c, 32, cc->pix, root, rep->width, rep->height);
            cc->gc = xcb_generate_id(c);
            xcb_create_gc(c, cc->gc, cc->pix, 0, NULL);
            xcb_put_image(c, XCB_IMAGE_FORMAT_Z_PIXMAP, cc->pix, cc->gc,
                          rep->width, rep->height, 0, 0, 0, 32,
                          (uint32_t)((size_t)rep->width * rep->height * 4),
                          (const uint8_t *)pixels);
            cc->pic = xcb_generate_id(c);
            xcb_render_create_picture(c, cc->pic, cc->pix, argb_fmt, 0, NULL);
            cc->w = rep->width;
            cc->h = rep->height;
            cc->xhot = rep->xhot;
            cc->yhot = rep->yhot;
            cc->serial = rep->cursor_serial;
        }
    }
    free(rep);
}

static uint64_t now_ns(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000000000ULL + (uint64_t)ts.tv_nsec;
}

static void sleep_until_ns(uint64_t target_ns) {
    struct timespec ts;
    ts.tv_sec = (time_t)(target_ns / 1000000000ULL);
    ts.tv_nsec = (long)(target_ns % 1000000000ULL);
    while (!g_stop && clock_nanosleep(CLOCK_MONOTONIC, TIMER_ABSTIME, &ts, NULL) == EINTR) {
    }
}

int main(int argc, char **argv) {
    if (argc < 10 || argc > 11) {
        fprintf(stderr, "usage: vd-vaapi-capture srcX srcY srcW srcH outW outH fps kbps gop [vaapi_device]\n");
        return 2;
    }
    int src_x, src_y, src_w, src_h, out_w, out_h, fps, kbps, gop;
    if (parse_int(argv[1], 0, 16384, &src_x) < 0 ||
        parse_int(argv[2], 0, 16384, &src_y) < 0 ||
        parse_int(argv[3], 16, 7680, &src_w) < 0 ||
        parse_int(argv[4], 16, 4320, &src_h) < 0 ||
        parse_int(argv[5], 16, 7680, &out_w) < 0 ||
        parse_int(argv[6], 16, 4320, &out_h) < 0 ||
        parse_int(argv[7], 5, 120, &fps) < 0 ||
        parse_int(argv[8], 256, 100000, &kbps) < 0 ||
        parse_int(argv[9], 1, 600, &gop) < 0) {
        fprintf(stderr, "invalid numeric arguments\n");
        return 2;
    }
    const char *device = (argc == 11 && argv[10][0] != '\0') ? argv[10] : "/dev/dri/renderD128";

    signal(SIGINT, on_signal);
    signal(SIGTERM, on_signal);
    signal(SIGPIPE, SIG_IGN);
    av_log_set_level(AV_LOG_ERROR);

    int scr_idx = 0;
    xcb_connection_t *c = xcb_connect(NULL, &scr_idx);
    if (!c || xcb_connection_has_error(c)) {
        fprintf(stderr, "xcb_connect failed\n");
        return 10;
    }

    xcb_screen_iterator_t sit = xcb_setup_roots_iterator(xcb_get_setup(c));
    for (int i = 0; i < scr_idx && sit.rem > 0; i++) xcb_screen_next(&sit);
    if (sit.rem <= 0 || !sit.data) {
        xcb_disconnect(c);
        return 11;
    }
    xcb_screen_t *screen = sit.data;
    if (src_x + src_w > screen->width_in_pixels || src_y + src_h > screen->height_in_pixels ||
        (screen->root_depth != 24 && screen->root_depth != 32)) {
        fprintf(stderr, "screen bounds or depth unsupported\n");
        xcb_disconnect(c);
        return 12;
    }

    // 先查询 DRI3 扩展是否存在（Xvnc 等无硬件 GPU 会话在此立即失败，调用方平滑回退 FFmpeg）。
    xcb_query_extension_reply_t *dri3_ext =
        xcb_query_extension_reply(c, xcb_query_extension(c, 4, "DRI3"), NULL);
    int has_dri3_ext = dri3_ext && dri3_ext->present;
    free(dri3_ext);
    if (!has_dri3_ext) {
        xcb_disconnect(c);
        return 13;
    }
    xcb_dri3_query_version_reply_t *dri3_ver =
        xcb_dri3_query_version_reply(c, xcb_dri3_query_version(c, 1, 0), NULL);
    if (!dri3_ver) {
        xcb_disconnect(c);
        return 13;
    }
    free(dri3_ver);

    // 创建与采集区域同尺寸的 GPU Pixmap 并通过 DRI3 导出 DMA-BUF。
    xcb_pixmap_t pix = xcb_generate_id(c);
    xcb_generic_error_t *xerr = xcb_request_check(
        c, xcb_create_pixmap_checked(c, screen->root_depth, pix, screen->root, (uint16_t)src_w, (uint16_t)src_h));
    if (xerr) {
        free(xerr);
        xcb_disconnect(c);
        return 14;
    }
    uint32_t gc_vals[1] = { XCB_SUBWINDOW_MODE_INCLUDE_INFERIORS };
    xcb_gcontext_t gc = xcb_generate_id(c);
    xcb_create_gc(c, gc, pix, XCB_GC_SUBWINDOW_MODE, gc_vals);
    xcb_copy_area(c, screen->root, pix, gc, (int16_t)src_x, (int16_t)src_y, 0, 0, (uint16_t)src_w, (uint16_t)src_h);
    xcb_flush(c);

    xcb_dri3_buffer_from_pixmap_reply_t *dri3_buf =
        xcb_dri3_buffer_from_pixmap_reply(c, xcb_dri3_buffer_from_pixmap(c, pix), NULL);
    if (!dri3_buf) {
        xcb_free_gc(c, gc);
        xcb_free_pixmap(c, pix);
        xcb_disconnect(c);
        return 15;
    }
    int dmabuf_fd = xcb_dri3_buffer_from_pixmap_reply_fds(c, dri3_buf)[0];
    uint32_t pix_stride = dri3_buf->stride;
    uint32_t pix_size = dri3_buf->size;
    free(dri3_buf);

    // 可选初始化 XRender + XFixes 硬件光标叠加与 XDamage 静止检测。
    xcb_render_pictformat_t root_fmt = 0, argb_fmt = 0;
    xcb_render_picture_t pix_pic = 0;
    int has_cursor = 0;
    uint8_t xfixes_cursor_event = 0;
    CursorCache cursor = {0};
    if (find_render_formats(c, screen->root_visual, &root_fmt, &argb_fmt) == 0 && argb_fmt != 0) {
        pix_pic = xcb_generate_id(c);
        xcb_render_create_picture(c, pix_pic, pix, root_fmt, 0, NULL);
        xcb_query_extension_reply_t *xf_ext =
            xcb_query_extension_reply(c, xcb_query_extension(c, 6, "XFIXES"), NULL);
        if (xf_ext && xf_ext->present) {
            xfixes_cursor_event = (uint8_t)(xf_ext->first_event + XCB_XFIXES_CURSOR_NOTIFY);
            xcb_xfixes_query_version_reply_t *xfv =
                xcb_xfixes_query_version_reply(c, xcb_xfixes_query_version(c, 4, 0), NULL);
            if (xfv) {
                free(xfv);
                xcb_xfixes_select_cursor_input(c, screen->root, XCB_XFIXES_CURSOR_NOTIFY_MASK_DISPLAY_CURSOR);
                refresh_cursor(c, screen->root, argb_fmt, &cursor);
                has_cursor = 1;
            }
        }
        free(xf_ext);
    }

    int has_damage = 0;
    uint8_t damage_event = 0;
    xcb_damage_damage_t damage_id = 0;
    xcb_query_extension_reply_t *dmg_ext =
        xcb_query_extension_reply(c, xcb_query_extension(c, 6, "DAMAGE"), NULL);
    if (dmg_ext && dmg_ext->present) {
        damage_event = (uint8_t)(dmg_ext->first_event + XCB_DAMAGE_NOTIFY);
        xcb_damage_query_version_reply_t *dv =
            xcb_damage_query_version_reply(c, xcb_damage_query_version(c, 1, 1), NULL);
        if (dv) {
            free(dv);
            damage_id = xcb_generate_id(c);
            xerr = xcb_request_check(
                c, xcb_damage_create_checked(c, damage_id, screen->root, XCB_DAMAGE_REPORT_LEVEL_NON_EMPTY));
            if (xerr) {
                free(xerr);
                damage_id = 0;
            } else {
                has_damage = 1;
            }
        }
    }
    free(dmg_ext);
    xcb_flush(c);

    // 初始化 FFmpeg VAAPI 设备与 DRM_PRIME v1 零拷贝表面导入。
    AVBufferRef *va_dev = NULL;
    if (av_hwdevice_ctx_create(&va_dev, AV_HWDEVICE_TYPE_VAAPI, device, NULL, 0) < 0) {
        fprintf(stderr, "av_hwdevice_ctx_create failed\n");
        close(dmabuf_fd);
        return 20;
    }
    AVVAAPIDeviceContext *vactx = (AVVAAPIDeviceContext *)((AVHWDeviceContext *)va_dev->data)->hwctx;

    uintptr_t buf_handle = (uintptr_t)dmabuf_fd;
    VASurfaceAttribExternalBuffers ext_buf;
    memset(&ext_buf, 0, sizeof(ext_buf));
    ext_buf.pixel_format = VA_FOURCC_BGRX;
    ext_buf.width = (uint32_t)src_w;
    ext_buf.height = (uint32_t)src_h;
    ext_buf.data_size = pix_size;
    ext_buf.num_planes = 1;
    ext_buf.pitches[0] = pix_stride;
    ext_buf.offsets[0] = 0;
    ext_buf.buffers = &buf_handle;
    ext_buf.num_buffers = 1;

    VASurfaceAttrib attribs[2];
    memset(attribs, 0, sizeof(attribs));
    attribs[0].type = VASurfaceAttribMemoryType;
    attribs[0].flags = VA_SURFACE_ATTRIB_SETTABLE;
    attribs[0].value.type = VAGenericValueTypeInteger;
    attribs[0].value.value.i = VA_SURFACE_ATTRIB_MEM_TYPE_DRM_PRIME;
    attribs[1].type = VASurfaceAttribExternalBufferDescriptor;
    attribs[1].flags = VA_SURFACE_ATTRIB_SETTABLE;
    attribs[1].value.type = VAGenericValueTypePointer;
    attribs[1].value.value.p = &ext_buf;

    VASurfaceID src_surf = VA_INVALID_SURFACE;
    VAStatus vst = vaCreateSurfaces(vactx->display, VA_RT_FORMAT_RGB32, (uint32_t)src_w, (uint32_t)src_h,
                                    &src_surf, 1, attribs, 2);
    if (vst != VA_STATUS_SUCCESS) {
        fprintf(stderr, "vaCreateSurfaces DRM_PRIME failed: %d\n", vst);
        close(dmabuf_fd);
        av_buffer_unref(&va_dev);
        return 21;
    }

    VAConfigID vpp_cfg = VA_INVALID_ID;
    VAContextID vpp_ctx = VA_INVALID_ID;
    if (vaCreateConfig(vactx->display, VAProfileNone, VAEntrypointVideoProc, NULL, 0, &vpp_cfg) != VA_STATUS_SUCCESS ||
        vaCreateContext(vactx->display, vpp_cfg, out_w, out_h, VA_PROGRESSIVE, NULL, 0, &vpp_ctx) != VA_STATUS_SUCCESS) {
        fprintf(stderr, "vaapi vpp init failed\n");
        vaDestroySurfaces(vactx->display, &src_surf, 1);
        close(dmabuf_fd);
        av_buffer_unref(&va_dev);
        return 22;
    }

    const AVCodec *codec = avcodec_find_encoder_by_name("h264_vaapi");
    if (!codec) {
        fprintf(stderr, "h264_vaapi encoder not found\n");
        return 23;
    }
    AVCodecContext *enc = avcodec_alloc_context3(codec);
    enc->width = out_w;
    enc->height = out_h;
    enc->time_base = (AVRational){1, fps};
    enc->framerate = (AVRational){fps, 1};
    enc->pix_fmt = AV_PIX_FMT_VAAPI;
    // 采用 VBR（目标码率 70%、峰值码率 100%）替代严格 CBR，避免静止画面硬塞填充字节占满 20 Mbps；
    // 动态/游戏场景仍可突发至全额 maxrate 保持高画质。
    enc->rc_max_rate = (int64_t)kbps * 1000;
    enc->bit_rate = (int64_t)(kbps * 7 / 10) * 1000;
    if (enc->bit_rate < 500000) enc->bit_rate = enc->rc_max_rate;
    enc->rc_buffer_size = enc->rc_max_rate;
    enc->gop_size = gop;
    enc->max_b_frames = 0;
    enc->compression_level = 7;
    // 显式单 slice 且禁用 AUD/SEI，保证非关键帧为单 NAL（受 H.264 防竞争码 00 00 03 约束，不含第二个起始码）。
    enc->slices = 1;
    if (enc->priv_data) {
        av_opt_set(enc->priv_data, "rc_mode", "VBR", 0);
        av_opt_set_int(enc->priv_data, "aud", 0, 0);
        av_opt_set_int(enc->priv_data, "sei", 0, 0);
    }

    AVBufferRef *frames_ref = av_hwframe_ctx_alloc(va_dev);
    AVHWFramesContext *fctx = (AVHWFramesContext *)frames_ref->data;
    fctx->format = AV_PIX_FMT_VAAPI;
    fctx->sw_format = AV_PIX_FMT_NV12;
    fctx->width = out_w;
    fctx->height = out_h;
    fctx->initial_pool_size = 10;
    if (av_hwframe_ctx_init(frames_ref) < 0) {
        fprintf(stderr, "av_hwframe_ctx_init failed\n");
        return 24;
    }
    enc->hw_frames_ctx = av_buffer_ref(frames_ref);
    if (avcodec_open2(enc, codec, NULL) < 0) {
        fprintf(stderr, "avcodec_open2 failed\n");
        return 25;
    }

    // 写入 12 字节流头：魔数 VDVA1 + 输出宽高（小端）。
    uint8_t stream_hdr[12] = { 'V', 'D', 'V', 'A', '1', 0, 0, 0,
                               (uint8_t)(out_w & 0xff), (uint8_t)((out_w >> 8) & 0xff),
                               (uint8_t)(out_h & 0xff), (uint8_t)((out_h >> 8) & 0xff) };
    if (write_all(STDOUT_FILENO, stream_hdr, sizeof(stream_hdr)) < 0) {
        g_stop = 1;
    }

    // 非阻塞监听 stdin 管道，接收宿主下发的 1 字节 'K' 即时触发下一帧输出 IDR（<16ms）。
    int stdin_open = 0;
    int stdin_flags = fcntl(STDIN_FILENO, F_GETFL, 0);
    if (stdin_flags >= 0 && fcntl(STDIN_FILENO, F_SETFL, stdin_flags | O_NONBLOCK) == 0) {
        stdin_open = 1;
    }

    AVFrame *last_nv12 = av_frame_alloc();
    AVFrame *send_frame = av_frame_alloc();
    AVPacket *pkt = av_packet_alloc();
    int have_nv12 = 0;
    int last_cx = -99999, last_cy = -99999;
    int64_t pts = 0;
    uint64_t tick_idx = 0;
    int static_frames = 0;
    int force_idr = 0;
    int keepalive_step = fps / 3;
    if (keepalive_step < 1) keepalive_step = 1;
    uint64_t start_ns = now_ns();
    uint64_t frame_ns = 1000000000ULL / (uint64_t)fps;

    VARectangle src_rect = { 0, 0, (uint16_t)src_w, (uint16_t)src_h };
    VARectangle dst_rect = { 0, 0, (uint16_t)out_w, (uint16_t)out_h };

    while (!g_stop) {
        if (xcb_connection_has_error(c) != 0) break;

        if (stdin_open) {
            uint8_t cmd[32];
            ssize_t r = read(STDIN_FILENO, cmd, sizeof(cmd));
            if (r > 0) {
                for (ssize_t i = 0; i < r; i++) {
                    if (cmd[i] == 'K' || cmd[i] == 'k') force_idr = 1;
                }
            } else if (r == 0) {
                stdin_open = 0;
            }
        }

        int desktop_dirty = !has_damage || !have_nv12;
        int cursor_dirty = 0;
        xcb_generic_event_t *ev;
        while ((ev = xcb_poll_for_event(c)) != NULL) {
            uint8_t et = ev->response_type & 0x7f;
            if (has_damage && et == damage_event) desktop_dirty = 1;
            else if (has_cursor && et == xfixes_cursor_event) cursor_dirty = 1;
            free(ev);
        }

        int cx = last_cx, cy = last_cy;
        int cursor_moved = 0;
        if (has_cursor) {
            xcb_query_pointer_reply_t *pr =
                xcb_query_pointer_reply(c, xcb_query_pointer(c, screen->root), NULL);
            if (pr) {
                cx = pr->root_x;
                cy = pr->root_y;
                if (cx != last_cx || cy != last_cy) {
                    cursor_moved = 1;
                    last_cx = cx;
                    last_cy = cy;
                }
                free(pr);
            }
            if (cursor_dirty) {
                refresh_cursor(c, screen->root, argb_fmt, &cursor);
            }
        }

        int frame_changed = desktop_dirty || cursor_dirty || cursor_moved || !have_nv12;
        if (frame_changed) {
            static_frames = 0;
            // 先清空 XDamage 再执行 GPU 拷贝，防止并发绘制丢失通知。
            if (has_damage) xcb_damage_subtract(c, damage_id, 0, 0);
            xcb_copy_area(c, screen->root, pix, gc, (int16_t)src_x, (int16_t)src_y, 0, 0,
                          (uint16_t)src_w, (uint16_t)src_h);
            if (has_cursor && cursor.pic != 0) {
                int dx = cx - (int)cursor.xhot - src_x;
                int dy = cy - (int)cursor.yhot - src_y;
                if (dx + (int)cursor.w > 0 && dy + (int)cursor.h > 0 && dx < src_w && dy < src_h) {
                    xcb_render_composite(c, XCB_RENDER_PICT_OP_OVER, cursor.pic, 0, pix_pic,
                                         0, 0, 0, 0, (int16_t)dx, (int16_t)dy, cursor.w, cursor.h);
                }
            }
            // 等待 Xorg 提交 GPU 拷贝指令后再做 VAAPI VPP，保证同帧不撕裂。
            free(xcb_get_input_focus_reply(c, xcb_get_input_focus(c), NULL));

            av_frame_unref(last_nv12);
            if (av_hwframe_get_buffer(frames_ref, last_nv12, 0) < 0) break;
            VASurfaceID dst_surf = (VASurfaceID)(uintptr_t)last_nv12->data[3];

            VAProcPipelineParameterBuffer vpp;
            memset(&vpp, 0, sizeof(vpp));
            vpp.surface = src_surf;
            vpp.surface_region = &src_rect;
            vpp.output_region = &dst_rect;
            vpp.filter_flags = VA_FILTER_SCALING_DEFAULT;

            VABufferID vpp_buf = VA_INVALID_ID;
            if (vaCreateBuffer(vactx->display, vpp_ctx, VAProcPipelineParameterBufferType,
                               sizeof(vpp), 1, &vpp, &vpp_buf) != VA_STATUS_SUCCESS) break;
            VAStatus b1 = vaBeginPicture(vactx->display, vpp_ctx, dst_surf);
            VAStatus b2 = (b1 == VA_STATUS_SUCCESS) ? vaRenderPicture(vactx->display, vpp_ctx, &vpp_buf, 1) : b1;
            VAStatus b3 = (b2 == VA_STATUS_SUCCESS) ? vaEndPicture(vactx->display, vpp_ctx) : b2;
            vaDestroyBuffer(vactx->display, vpp_buf);
            if (b3 != VA_STATUS_SUCCESS) break;
            have_nv12 = 1;
        } else if (force_idr) {
            static_frames = 0;
        } else {
            static_frames++;
            // 画面与光标连续 2 帧（~33ms）无变动后降为 ~3 fps 保活（<0.5 Mbps）；一旦有 XDamage 或鼠标移动下帧即刻恢复满 60 fps。
            if (static_frames > 2 && (static_frames % keepalive_step) != 0) {
                tick_idx++;
                uint64_t next_ns = start_ns + tick_idx * frame_ns;
                uint64_t cur_ns = now_ns();
                if (next_ns > cur_ns) {
                    sleep_until_ns(next_ns);
                } else if (cur_ns - next_ns > frame_ns * 4) {
                    start_ns = cur_ns - tick_idx * frame_ns;
                }
                continue;
            }
        }

        av_frame_unref(send_frame);
        if (av_frame_ref(send_frame, last_nv12) < 0) break;
        send_frame->pts = pts++;
        send_frame->pict_type = force_idr ? AV_PICTURE_TYPE_I : AV_PICTURE_TYPE_NONE;
        force_idr = 0;

        if (avcodec_send_frame(enc, send_frame) < 0) break;
        while (avcodec_receive_packet(enc, pkt) == 0) {
            if (pkt->size > 0 && pkt->size <= 8 * 1024 * 1024) {
                uint8_t fh[5];
                uint32_t sz = (uint32_t)pkt->size;
                int is_key = (pkt->flags & AV_PKT_FLAG_KEY) != 0;
                uint8_t flags = is_key ? 1 : 0;
                // 非关键帧在 slices=1 且 aud=0/sei=0 下，若以 4 字节起始码开头且首 NAL 类型为 1（非 IDR 切片），
                // 则整包必定为单 NAL，供 C# 宿主走 O(1) 原地改写快路径跳过整帧字节扫描。
                if (!is_key && pkt->size > 5 &&
                    pkt->data[0] == 0 && pkt->data[1] == 0 && pkt->data[2] == 0 && pkt->data[3] == 1 &&
                    (pkt->data[4] & 0x1f) == 1) {
                    flags |= 2;
                }
                fh[0] = (uint8_t)(sz & 0xff);
                fh[1] = (uint8_t)((sz >> 8) & 0xff);
                fh[2] = (uint8_t)((sz >> 16) & 0xff);
                fh[3] = (uint8_t)((sz >> 24) & 0xff);
                fh[4] = flags;
                if (write_frame_v(STDOUT_FILENO, fh, pkt->data, (size_t)pkt->size) < 0) {
                    g_stop = 1;
                    av_packet_unref(pkt);
                    break;
                }
            }
            av_packet_unref(pkt);
        }

        tick_idx++;
        uint64_t next_ns = start_ns + tick_idx * frame_ns;
        uint64_t cur_ns = now_ns();
        if (next_ns > cur_ns) {
            sleep_until_ns(next_ns);
        } else if (cur_ns - next_ns > frame_ns * 4) {
            // 负载偶发抖动时重新对齐节拍，避免追帧突刺。
            start_ns = cur_ns - tick_idx * frame_ns;
        }
    }

    av_packet_free(&pkt);
    av_frame_free(&send_frame);
    av_frame_free(&last_nv12);
    avcodec_free_context(&enc);
    av_buffer_unref(&frames_ref);
    vaDestroyContext(vactx->display, vpp_ctx);
    vaDestroyConfig(vactx->display, vpp_cfg);
    vaDestroySurfaces(vactx->display, &src_surf, 1);
    av_buffer_unref(&va_dev);
    close(dmabuf_fd);
    free_cursor(c, &cursor);
    if (damage_id) xcb_damage_destroy(c, damage_id);
    if (pix_pic) xcb_render_free_picture(c, pix_pic);
    xcb_free_gc(c, gc);
    xcb_free_pixmap(c, pix);
    xcb_disconnect(c);
    return 0;
}
