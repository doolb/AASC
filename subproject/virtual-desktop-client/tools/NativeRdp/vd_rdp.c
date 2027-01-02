/* VD 的 FreeRDP 3 适配层。网络流归托管端所有。只有会话线程能调用 GDI 和输入 API。 */
#include <errno.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <freerdp/freerdp.h>
#include <freerdp/gdi/gdi.h>
#include <freerdp/input.h>
#include <freerdp/transport_io.h>
#include <freerdp/settings.h>
#include <freerdp/update.h>
#include <winpr/synch.h>

#if defined(_WIN32)
#define VD_API __declspec(dllexport)
#else
#define VD_API __attribute__((visibility("default")))
#endif

#if defined(__ANDROID__)
#include <jni.h>
/* .NET 通过 dlopen 加载库，系统不会替静态链接的 WinPR 调用 JNI_OnLoad。 */
static int vm_ready;
VD_API int vd_rdp_android_init(JNIEnv* env)
{
    JavaVM* vm = NULL;
    if (!env || (*env)->GetJavaVM(env, &vm) != JNI_OK || !vm) return 0;
    if (!vm_ready) vm_ready = JNI_OnLoad(vm, NULL) == JNI_VERSION_1_6;
    return vm_ready;
}
#endif

/* 回调在会话线程同步执行，缓冲区只在回调期间有效。 */
enum { VD_READ, VD_WRITE, VD_VERIFY, VD_PAINT, VD_READY, VD_INPUT };
typedef int (*vd_callback)(void*,int,void*,int,int,int,int,int,int,int);
typedef struct {
    rdpContext context;
    HANDLE network, input;
    void* opaque;
    vd_callback callback;
    int attached, nla, verified, buttons;
    atomic_int stopping;
} vd_context;

static int vd_read(void* user, void* data, int bytes)
{
    vd_context* v = user;
    /* 先复位再检查队列，避免读空到等待之间丢失唤醒。 */
    ResetEvent(v->network);
    int n = v->callback(v->opaque,VD_READ,data,bytes,0,0,0,0,0,0);
    if (n > 0) SetEvent(v->network);
    if (n == -1) errno = EAGAIN;
    return n;
}

static int vd_write(void* user, const void* data, int bytes)
{
    vd_context* v = user;
    return v->callback(v->opaque,VD_WRITE,(void*)data,bytes,0,0,0,0,0,0);
}

static BOOL vd_close(void* user) { (void)user; return TRUE; }
static HANDLE vd_event(void* user) { return ((vd_context*)user)->network; }
static BOOL vd_wait(void* user, BOOL write, DWORD timeout)
{
    vd_context* v = user;
    if (v->stopping) return FALSE;
    if (write) return TRUE;
    return WaitForSingleObject(v->network,timeout) == WAIT_OBJECT_0 && !v->stopping;
}

static rdpTransportLayer* vd_connect(rdpTransport* transport, const char* host, int port, DWORD timeout)
{
    (void)host; (void)port; (void)timeout;
    vd_context* v = (vd_context*)transport_get_context(transport);
    /* 已经连好唯一许可的目标，不允许协议重连、服务端改向或独立拨号。 */
    if (!v || v->attached || v->stopping) return NULL;
    v->attached = 1;
    rdpTransportLayer* layer = transport_layer_new(transport,0);
    if (!layer) return NULL;
    layer->userContext = v;
    layer->Read = vd_read;
    layer->Write = vd_write;
    layer->Close = vd_close;
    layer->GetEvent = vd_event;
    layer->Wait = vd_wait;
    return layer;
}

static int vd_verify(freerdp* f, const BYTE* data, size_t length, const char* hostname,
                     UINT16 port, DWORD flags)
{
    (void)hostname; (void)port; (void)flags;
    vd_context* v = (vd_context*)f->context;
    if (!data || !length || length > 1048576) return 0;
    /* 在任何身份凭据发出前，验证会话协商到的安全类型和实际证书。 */
    UINT32 selected = freerdp_settings_get_uint32(f->context->settings,FreeRDP_SelectedProtocol);
    if (v->nla ? (selected != 2 && selected != 8) : selected != 1) return 0;
    v->verified = v->callback(v->opaque,VD_VERIFY,(void*)data,(int)length,0,0,0,0,0,0) == 1;
    return v->verified ? 2 : 0;
}

static BOOL vd_begin(rdpContext* c)
{
    c->gdi->primary->hdc->hwnd->invalid->null = TRUE;
    return TRUE;
}

static BOOL vd_end(rdpContext* c)
{
    vd_context* v = (vd_context*)c;
    rdpGdi* g = c->gdi;
    HGDI_RGN r = g->primary->hdc->hwnd->invalid;
    if (!r || r->null || !r->w || !r->h) return TRUE;
    return v->callback(v->opaque,VD_PAINT,g->primary_buffer,g->stride,g->width,g->height,
                       r->x,r->y,r->w,r->h) == 1;
}

static BOOL vd_size_ok(UINT32 w,UINT32 h)
{
    return w >= 1 && h >= 1 && w <= 8192 && h <= 8192 && (uint64_t)w*h <= 16777216;
}

static BOOL vd_resize(rdpContext* c)
{
    UINT32 w = freerdp_settings_get_uint32(c->settings,FreeRDP_DesktopWidth);
    UINT32 h = freerdp_settings_get_uint32(c->settings,FreeRDP_DesktopHeight);
    return vd_size_ok(w,h) && gdi_resize(c->gdi,w,h);
}

static BOOL vd_post_connect(freerdp* f)
{
    rdpContext* c = f->context;
    vd_context* v = (vd_context*)c;
    if (!v->verified || !vd_size_ok(freerdp_settings_get_uint32(c->settings,FreeRDP_DesktopWidth),
                                     freerdp_settings_get_uint32(c->settings,FreeRDP_DesktopHeight)))
        return FALSE;
    if (!gdi_init(f,PIXEL_FORMAT_BGRA32)) return FALSE;
    c->update->BeginPaint = vd_begin;
    c->update->EndPaint = vd_end;
    c->update->DesktopResize = vd_resize;
    return v->callback(v->opaque,VD_READY,NULL,0,0,0,0,0,0,0) == 1;
}

static void vd_disconnect(freerdp* f)
{
    if (f->context->gdi) gdi_free(f);
}

VD_API void vd_rdp_free(vd_context* v)
{
    if (!v) return;
    freerdp* f = v->context.instance;
    if (v->network) CloseHandle(v->network);
    if (v->input) CloseHandle(v->input);
    freerdp_context_free(f);
    freerdp_free(f);
}

VD_API vd_context* vd_rdp_new(vd_callback callback,void* user)
{
#if defined(__ANDROID__)
    if (!vm_ready) return NULL;
#endif
    freerdp* f = freerdp_new();
    if (!f) return NULL;
    f->ContextSize = sizeof(vd_context);
    f->PostConnect = vd_post_connect;
    f->PostDisconnect = vd_disconnect;
    f->VerifyX509Certificate = vd_verify;
    if (!freerdp_context_new(f)) { freerdp_free(f); return NULL; }
    vd_context* v = (vd_context*)f->context;
    v->opaque = user;
    v->callback = callback;
    v->network = CreateEvent(NULL,TRUE,FALSE,NULL);
    v->input = CreateEvent(NULL,FALSE,FALSE,NULL);
    const rdpTransportIo* io = freerdp_get_io_callbacks(f->context);
    if (!v->network || !v->input || !io) { vd_rdp_free(v); return NULL; }
    rdpTransportIo callbacks = *io;
    callbacks.ConnectLayer = vd_connect;
    if (!freerdp_set_io_callbacks(f->context,&callbacks)) { vd_rdp_free(v); return NULL; }
    return v;
}

VD_API void vd_rdp_wake(vd_context* v,int event)
{
    if (event == 2) {
        v->stopping = 1;
        SetEvent(v->network);
        SetEvent(v->input);
        BOOL aborted = freerdp_abort_connect_context(&v->context);
        (void)aborted;
    } else SetEvent(event == 1 ? v->input : v->network);
}

/* 键的高位 0x100 表示扩展扫描码。无物理键的输入法用 UTF-16 事件。 */
VD_API int vd_rdp_input(vd_context* v,int kind,int a,int b,int buttons,int wheel)
{
    rdpInput* in = v->context.input;
    if (!in || v->stopping || !v->verified) return 0;
    if (kind == 1) return freerdp_input_send_keyboard_event_ex(in,b!=0,FALSE,(UINT32)a);
    if (kind == 2) return freerdp_input_send_unicode_keyboard_event(in,b?0:KBD_FLAGS_RELEASE,(UINT16)a);
    if (!freerdp_input_send_mouse_event(in,PTR_FLAGS_MOVE,(UINT16)a,(UINT16)b)) return 0;
    const UINT16 flags[] = {PTR_FLAGS_BUTTON1,PTR_FLAGS_BUTTON3,PTR_FLAGS_BUTTON2};
    for (int i = 0; i < 3; i++) {
        int bit = 1 << i;
        if ((buttons ^ v->buttons) & bit) {
            if (!freerdp_input_send_mouse_event(in,flags[i] | ((buttons & bit) ? PTR_FLAGS_DOWN : 0),
                                                (UINT16)a,(UINT16)b)) return 0;
        }
    }
    v->buttons = buttons;
    if (wheel) {
        int delta = wheel > 0 ? 120 : -120;
        if (!freerdp_input_send_mouse_event(in,PTR_FLAGS_WHEEL | (delta & 0x1ff),(UINT16)a,(UINT16)b)) return 0;
    }
    return 1;
}

#define VD_OPT(call) do { if (!(call)) return UINT32_MAX; } while (0)
#define VD_BOOL(k,value) VD_OPT(freerdp_settings_set_bool(s,FreeRDP_##k,(value)))
#define VD_INT(k,value) VD_OPT(freerdp_settings_set_uint32(s,FreeRDP_##k,(value)))
#define VD_TEXT(k,value) VD_OPT(freerdp_settings_set_string(s,FreeRDP_##k,(value)))

VD_API UINT32 vd_rdp_run(vd_context* v,const char* host,int port,const char* user,const char* domain,
                         const char* password,int width,int height,int nla)
{
    rdpContext* c = &v->context;
    freerdp* f = c->instance;
    rdpSettings* s = c->settings;
    if (!vd_size_ok(width,height) || port < 1 || port > 65535) return UINT32_MAX;
    v->nla = nla;
    VD_TEXT(ServerHostname,host); VD_INT(ServerPort,port);
    VD_TEXT(Username,user); VD_TEXT(Domain,domain); VD_TEXT(Password,password);
    VD_INT(DesktopWidth,width); VD_INT(DesktopHeight,height); VD_INT(ColorDepth,32);
    VD_INT(TcpConnectTimeout,15000);
    VD_BOOL(ExternalCertificateManagement,TRUE); VD_BOOL(IgnoreCertificate,FALSE);
    VD_BOOL(NlaSecurity,nla); VD_BOOL(TlsSecurity,!nla);
    VD_BOOL(RdpSecurity,FALSE); VD_BOOL(ExtSecurity,FALSE);
    VD_BOOL(NegotiateSecurityLayer,TRUE); VD_BOOL(Authentication,TRUE);
    VD_BOOL(AutoReconnectionEnabled,FALSE); VD_BOOL(NetworkAutoDetect,FALSE);
    VD_BOOL(SupportGraphicsPipeline,FALSE); VD_BOOL(SupportDynamicChannels,FALSE);
    VD_BOOL(SoftwareGdi,TRUE); VD_BOOL(DesktopResize,TRUE);
    VD_BOOL(RemoteFxCodec,TRUE); VD_BOOL(NSCodec,TRUE);
    VD_BOOL(AudioCapture,FALSE); VD_BOOL(AudioPlayback,FALSE);
    VD_BOOL(DeviceRedirection,FALSE); VD_BOOL(RedirectDrives,FALSE);
    VD_BOOL(RedirectPrinters,FALSE); VD_BOOL(RedirectClipboard,FALSE);
    VD_BOOL(RedirectSmartCards,FALSE); VD_BOOL(RedirectSerialPorts,FALSE);
    VD_BOOL(RedirectParallelPorts,FALSE);
    BOOL ok = !v->stopping && freerdp_connect(f);
    if (ok) {
        while (!v->stopping && !freerdp_shall_disconnect_context(c)) {
            HANDLE handles[64];
            handles[0] = v->input;
            DWORD count = freerdp_get_event_handles(c,handles+1,63);
            if (!count || count > 63) { ok = FALSE; break; }
            DWORD event = WaitForMultipleObjects(count+1,handles,FALSE,1000);
            if (v->stopping) break;
            if (event == WAIT_FAILED) { ok = FALSE; break; }
            if (event == WAIT_OBJECT_0 && !v->callback(v->opaque,VD_INPUT,NULL,0,0,0,0,0,0,0)) {
                ok = FALSE; break;
            }
            if (!freerdp_check_event_handles(c)) { ok = FALSE; break; }
        }
    }
    UINT32 error = freerdp_get_last_error(c);
    BOOL disconnected = freerdp_disconnect(f);
    (void)disconnected;
    return error ? error : (ok ? 0 : UINT32_MAX);
}
