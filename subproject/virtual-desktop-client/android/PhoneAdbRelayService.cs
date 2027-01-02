using Android.App;
using Android.Content;
using Android.OS;
using System.Security.Cryptography.X509Certificates;
using VirtualDesktopClient.Native;
using VirtualDesktopClient.Shared;
using Kind = Android.Content.PM.ForegroundService;
using OperationCanceledException = System.OperationCanceledException;

namespace VirtualDesktopClient.Android;

// 极轻量公网 UDP 转发本机 ADB 前台服务（方案 B）：
// 仅将 Relay 公网 UDP/WebRTC ForwardTcp 隧道转发到本机 127.0.0.1:<adbPort>，
// 不含任何视频编码、原协议、插件协议、系统录屏或无障碍依赖。
[Service(Name = "com.aasc.vd.PhoneAdbRelayService", Exported = false, ForegroundServiceType = Kind.TypeSpecialUse)]
public sealed class PhoneAdbRelayService : Service
{
    private const int NoticeId = 7326;
    private const string ChannelId = "vd_phone_adb_relay";

    internal sealed record Request(Uri RelayUrl, string RelayPin, string StunUrl, string GrantPubPem,
        string HostId, int AdbPort)
    {
        internal string Id { get; } = Guid.NewGuid().ToString("N");
        internal PhoneAdbRelayService? Owner;
    }

    internal static Request? Current { get; private set; }
    internal static bool Active => Current != null;
    internal static string Status { get; private set; } = "";
    internal static event Action? Changed;

    private static void Update(string text) { Status = text; Changed?.Invoke(); }

    private readonly Handler main = new(Looper.MainLooper!);
    private readonly CancellationTokenSource stop = new();
    private Request? active;
    private bool stopped;

    internal static RelayAccountStore HostStore(Context context) =>
        new(System.IO.Path.Combine(context.FilesDir!.AbsolutePath, "phone-host-identity"));

    internal static string GrantPemPath(Context context) =>
        System.IO.Path.Combine(context.FilesDir!.AbsolutePath, "phone-host-identity", "grant-pub.pem");

    internal static void Begin(Activity owner, Request request)
    {
        if (Current != null || MobileLanService.Current != null || MobileShareService.Active)
            throw new InvalidOperationException("请先停止当前正在运行的共享或转发服务");
        if (request.AdbPort is < 1 or > 65535)
            throw new InvalidOperationException("本机 ADB 端口必须为 1–65535");
        Current = request;
        try
        {
            Update("正在启动公网 UDP ADB 转发…");
            owner.StartForegroundService(new Intent(owner, typeof(PhoneAdbRelayService)).SetAction("begin-" + request.Id));
        }
        catch
        {
            Current = null;
            Update("启动失败");
            throw;
        }
    }

    internal static void End(string reason)
    {
        if (Current?.Owner is { } owner) { owner.FinishRelay(reason); return; }
        Current = null;
        Update(reason);
    }

    public override IBinder? OnBind(Intent? intent) => null;

    public override StartCommandResult OnStartCommand(Intent? intent, StartCommandFlags flags, int startId)
    {
        const StartCommandResult mode = StartCommandResult.NotSticky;
        var request = Current;
        if (request == null) { StopSelf(); return mode; }
        if (intent?.Action == "stop-" + request.Id) { End("已从通知停止公网 UDP ADB 转发"); return mode; }
        if (intent?.Action != "begin-" + request.Id || request.Owner != null) return mode;
        active = request;
        request.Owner = this;
        try
        {
            ShowNotification(request);
            _ = RunRelayAsync(request);
        }
        catch (Exception ex)
        {
            FinishRelay("无法启动公网 UDP ADB 转发：" + ex.Message);
        }
        return mode;
    }

    private void ShowNotification(Request request)
    {
        var mgr = (NotificationManager)GetSystemService(NotificationService)!;
        mgr.CreateNotificationChannel(new NotificationChannel(ChannelId, "VD 手机公网 ADB 转发", NotificationImportance.Low));
        if (!mgr.AreNotificationsEnabled() ||
            mgr.GetNotificationChannel(ChannelId)?.Importance is not { } level || level == NotificationImportance.None)
            throw new InvalidOperationException("请先开启通知权限以便随时停止转发");

        var stopIntent = new Intent(this, typeof(PhoneAdbRelayService)).SetAction("stop-" + request.Id);
        var pending = PendingIntent.GetService(this, NoticeId, stopIntent,
            PendingIntentFlags.Immutable | PendingIntentFlags.UpdateCurrent)!;
        using var builder = new Notification.Builder(this, ChannelId);
        if (OperatingSystem.IsAndroidVersionAtLeast(31))
            builder.SetForegroundServiceBehavior((int)NotificationForegroundService.Immediate);
        builder.SetDeleteIntent(pending);
        var notification = builder
            .SetSmallIcon(global::Android.Resource.Drawable.IcMenuView)!
            .SetOngoing(true)!
            .SetContentTitle($"VD 手机公网 UDP 转发 · ADB {request.AdbPort}")!
            .SetContentText("仅限本机 127.0.0.1 ADB · 点按通知立即停止")!
            .SetContentIntent(pending)!
            .Build()!;
        if (OperatingSystem.IsAndroidVersionAtLeast(34))
            StartForeground(NoticeId, notification, Kind.TypeSpecialUse);
        else
            StartForeground(NoticeId, notification);
    }

    private async Task RunRelayAsync(Request request)
    {
        Action<string> report = msg => main.Post(() => { if (active == request && !stopped) Update(msg); });
        X509Certificate2? hostCert = null;
        try
        {
            hostCert = await Task.Run(() => HostStore(this).EnsureCertificate("aasc-phone-adb").Certificate, stop.Token)
                .ConfigureAwait(false);
            await AdbRelayHost.RunAsync(request.RelayUrl, request.RelayPin, request.StunUrl,
                hostCert, request.GrantPubPem, request.AdbPort, report, stop.Token).ConfigureAwait(false);
            main.Post(() => FinishRelay("公网 UDP ADB 转发已停止"));
        }
        catch (OperationCanceledException) { }
        catch (Exception ex)
        {
            main.Post(() => FinishRelay("公网 UDP ADB 转发异常停止：" + ex.GetBaseException().Message));
        }
        finally
        {
            hostCert?.Dispose();
        }
    }

    private void FinishRelay(string message)
    {
        if (stopped) return;
        stopped = true;
        var req = active;
        active = null;
        stop.Cancel();
        StopForeground(StopForegroundFlags.Remove);
        StopSelf();
        if (Current == req) { Current = null; Update(message); }
    }

    public override void OnTaskRemoved(Intent? rootIntent) { FinishRelay("已移除转发任务"); base.OnTaskRemoved(rootIntent); }
    public override void OnDestroy() { FinishRelay("公网 UDP ADB 转发已停止"); base.OnDestroy(); }
}
