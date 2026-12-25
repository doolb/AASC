using Android.App;
using Android.Content;
using Android.Content.PM;
using Android.Content.Res;
using Android.Graphics;
using Android.Hardware.Camera2;
using Android.Hardware.Camera2.Params;
using Android.Media;
using Android.OS;
using Android.Util;
using Android.Views;
using Android.Widget;
using Java.Util.Concurrent;
using VirtualDesktopClient.Shared;
using ZXing;
using ZXing.Common;
using ZXing.QrCode;
using Handler = Android.OS.Handler;

namespace VirtualDesktopClient.Android;

/// <summary>轻量相机扫码页：使用 Camera2（API 28+ SessionConfiguration）Y 亮度平面与 ZXing.Net 解码一次性绑定二维码（aasc-bind://v1?...）或新设备入网审批二维码（aasc-approve://v1?...）。</summary>
[Activity(Label = "扫码连接公网 Relay", Exported = false, ConfigurationChanges = ConfigChanges.Orientation | ConfigChanges.ScreenSize | ConfigChanges.KeyboardHidden)]
public sealed class QrScanActivity : Activity, ISurfaceHolderCallback
{
    internal const string ExtraBindUri = "bindUri";
    internal const string ExtraScanMode = "scanMode";
    internal const string ScanModeBind = "bind";
    internal const string ScanModeApprove = "approve";

    private FrameLayout root = null!;
    private SurfaceView preview = null!;
    private TextView hint = null!;
    private bool approveMode;
    private int sensorOrientation = 90;
    private HandlerThread? bgThread;
    private Handler? bgHandler;
    private HandlerExecutor? bgExecutor;
    private CameraDevice? camera;
    private CameraCaptureSession? captureSession;
    private ImageReader? reader;
    private DeviceCallback? deviceCallback;
    private SessionCallback? sessionCallback;
    private FrameListener? frameListener;
    private readonly QRCodeReader qrReader = new();
    private readonly Dictionary<DecodeHintType, object> decodeHints = new()
    {
        [DecodeHintType.TRY_HARDER] = true,
        [DecodeHintType.POSSIBLE_FORMATS] = new List<BarcodeFormat> { BarcodeFormat.QR_CODE }
    };
    private long lastDecodeTick;
    private volatile bool finished;
    private volatile bool cameraOpening;
    private bool surfaceReady;
    private Size selectedSize = new(640, 480);
    private bool supportsContinuousAf;
    private byte[]? yBuffer;
    private byte[]? rowBuffer;

    protected override void OnCreate(Bundle? savedInstanceState)
    {
        base.OnCreate(savedInstanceState);
        ActionBar?.Hide();
        approveMode = string.Equals(Intent?.GetStringExtra(ExtraScanMode), ScanModeApprove, StringComparison.OrdinalIgnoreCase);
        var ui = new NativeUi(this);
        root = new FrameLayout(this);
        root.SetBackgroundColor(Color.Black);
        root.LayoutChange += (_, _) => ApplyPreviewAspectRatio();

        preview = new SurfaceView(this);
        preview.Holder?.AddCallback(this);
        root.AddView(preview, new FrameLayout.LayoutParams(-1, -1, GravityFlags.Center));

        var overlay = ui.Column();
        overlay.SetPadding(ui.Dp(16), ui.Dp(28), ui.Dp(16), ui.Dp(24));
        var topRow = ui.Row();
        var back = ui.Button("取消返回", () => { finished = true; SetResult(global::Android.App.Result.Canceled); Finish(); });
        topRow.AddView(back);
        overlay.AddView(topRow);

        var spacer = new View(this);
        overlay.AddView(spacer, new LinearLayout.LayoutParams(-1, 0, 1));

        hint = ui.Text(
            approveMode
                ? "请扫描新设备屏幕或浏览器 /join 页上的入网审批二维码"
                : "请将服务器终端（account:bind-qr）或 /join 页生成的绑定二维码置于画面中央",
            14, "#FFFFFF");
        hint.SetBackgroundColor(Color.Argb(180, 16, 22, 32));
        hint.SetPadding(ui.Dp(14), ui.Dp(10), ui.Dp(14), ui.Dp(10));
        hint.Gravity = GravityFlags.Center;
        overlay.AddView(hint);

        root.AddView(overlay, new FrameLayout.LayoutParams(-1, -1));
        SetContentView(root);
    }

    public override void OnConfigurationChanged(Configuration newConfig)
    {
        base.OnConfigurationChanged(newConfig);
        root.Post(ApplyPreviewAspectRatio);
    }

    protected override void OnResume()
    {
        base.OnResume();
        StartBackgroundThread();
        if (surfaceReady) OpenCamera();
    }

    protected override void OnPause()
    {
        CloseCamera();
        StopBackgroundThread();
        base.OnPause();
    }

    protected override void OnDestroy()
    {
        finished = true;
        CloseCamera();
        StopBackgroundThread();
        base.OnDestroy();
    }

    public void SurfaceCreated(ISurfaceHolder holder)
    {
        surfaceReady = true;
        OpenCamera();
    }

    public void SurfaceChanged(ISurfaceHolder holder, Format format, int width, int height) { }

    public void SurfaceDestroyed(ISurfaceHolder holder)
    {
        surfaceReady = false;
        CloseCamera();
    }

    private void StartBackgroundThread()
    {
        if (bgThread != null) return;
        bgThread = new HandlerThread("qr-scan-cam");
        bgThread.Start();
        bgHandler = new Handler(bgThread.Looper!);
        bgExecutor = new HandlerExecutor(bgHandler);
    }

    private void StopBackgroundThread()
    {
        if (bgThread == null) return;
        try { bgThread.QuitSafely(); bgThread.Join(1000); } catch { }
        bgThread = null;
        bgHandler = null;
        bgExecutor = null;
    }

    private void OpenCamera()
    {
        if (camera != null || cameraOpening || finished || !surfaceReady || bgHandler == null) return;
        try
        {
            var mgr = GetSystemService(CameraService) as CameraManager;
            if (mgr == null) { UpdateHint("未检测到相机服务"); return; }
            string? selectedId = null;
            CameraCharacteristics? selectedChars = null;
            foreach (string id in mgr.GetCameraIdList())
            {
                var chars = mgr.GetCameraCharacteristics(id);
                var facing = (Java.Lang.Integer?)chars.Get(CameraCharacteristics.LensFacing);
                if (facing != null && facing.IntValue() == (int)LensFacing.Back)
                {
                    selectedId = id;
                    selectedChars = chars;
                    break;
                }
                if (selectedId == null) { selectedId = id; selectedChars = chars; }
            }
            if (selectedId == null || selectedChars == null) { UpdateHint("未找到可用摄像头"); return; }

            sensorOrientation = ((Java.Lang.Integer?)selectedChars.Get(CameraCharacteristics.SensorOrientation))?.IntValue() ?? 90;
            selectedSize = ChooseYuvSize(selectedChars, GetTargetSensorAspectRatio());
            supportsContinuousAf = SupportsContinuousAf(selectedChars);
            ApplyPreviewAspectRatio(updateFixedSize: true);

            cameraOpening = true;
            deviceCallback = new DeviceCallback(this);
            mgr.OpenCamera(selectedId, deviceCallback, bgHandler);
        }
        catch (Exception ex)
        {
            cameraOpening = false;
            UpdateHint("打开相机失败：" + ex.Message);
        }
    }

    private int GetDisplayRotationDegrees()
    {
        try
        {
            var rot = OperatingSystem.IsAndroidVersionAtLeast(30)
                ? Display?.Rotation
                : WindowManager?.DefaultDisplay?.Rotation;
            return rot switch
            {
                SurfaceOrientation.Rotation90 => 90,
                SurfaceOrientation.Rotation180 => 180,
                SurfaceOrientation.Rotation270 => 270,
                _ => 0
            };
        }
        catch { return 0; }
    }

    private bool IsSensorSwapped()
    {
        int displayDeg = GetDisplayRotationDegrees();
        return ((displayDeg == 0 || displayDeg == 180) && (sensorOrientation == 90 || sensorOrientation == 270))
            || ((displayDeg == 90 || displayDeg == 270) && (sensorOrientation == 0 || sensorOrientation == 180));
    }

    private double GetTargetSensorAspectRatio()
    {
        int viewW = root.Width > 0 ? root.Width : (Resources?.DisplayMetrics?.WidthPixels ?? 1080);
        int viewH = root.Height > 0 ? root.Height : (Resources?.DisplayMetrics?.HeightPixels ?? 1920);
        if (viewW <= 0 || viewH <= 0) return 4.0 / 3.0;
        return IsSensorSwapped() ? (double)viewH / viewW : (double)viewW / viewH;
    }

    /// <summary>按传感器真实宽高比等比居中设置预览区域，避免竖屏下强行拉伸填满导致画面压缩变形。</summary>
    private void ApplyPreviewAspectRatio() => ApplyPreviewAspectRatio(updateFixedSize: false);

    private void ApplyPreviewAspectRatio(bool updateFixedSize)
    {
        if (IsFinishing || IsDestroyed) return;
        RunOnUiThread(() =>
        {
            if (IsFinishing || IsDestroyed || selectedSize.Width <= 0 || selectedSize.Height <= 0) return;
            int viewW = root.Width > 0 ? root.Width : (Resources?.DisplayMetrics?.WidthPixels ?? 0);
            int viewH = root.Height > 0 ? root.Height : (Resources?.DisplayMetrics?.HeightPixels ?? 0);
            if (viewW <= 0 || viewH <= 0) return;

            bool swapped = IsSensorSwapped();
            int orientedW = swapped ? selectedSize.Height : selectedSize.Width;
            int orientedH = swapped ? selectedSize.Width : selectedSize.Height;
            double scale = Math.Min((double)viewW / orientedW, (double)viewH / orientedH);
            int targetW = Math.Max(1, (int)Math.Round(orientedW * scale));
            int targetH = Math.Max(1, (int)Math.Round(orientedH * scale));
            if (preview.LayoutParameters is not FrameLayout.LayoutParams cur || cur.Width != targetW || cur.Height != targetH)
            {
                preview.LayoutParameters = new FrameLayout.LayoutParams(targetW, targetH, GravityFlags.Center);
            }
            if (updateFixedSize)
            {
                try { preview.Holder?.SetFixedSize(selectedSize.Width, selectedSize.Height); } catch { }
            }
        });
    }

    private static Size ChooseYuvSize(CameraCharacteristics chars, double targetSensorRatio)
    {
        try
        {
            var map = chars.Get(CameraCharacteristics.ScalerStreamConfigurationMap) as StreamConfigurationMap;
            var sizes = map?.GetOutputSizes((int)ImageFormatType.Yuv420888);
            if (sizes == null || sizes.Length == 0) return new Size(640, 480);
            // 优先选宽度 640–1280 之间、最贴近屏幕比例且清晰度适中的受支持分辨率。
            var candidates = sizes
                .Where(s => s.Width >= 640 && s.Width <= 1280 && s.Height >= 480 && s.Height <= 1080)
                .ToArray();
            if (candidates.Length == 0)
                candidates = sizes.Where(s => s.Width >= 480 && s.Width <= 1600).ToArray();
            if (candidates.Length == 0) candidates = sizes;
            return candidates
                .OrderBy(s => Math.Abs((double)s.Width / Math.Max(1, s.Height) - targetSensorRatio))
                .ThenBy(s => Math.Abs(s.Width - 1080))
                .First();
        }
        catch { return new Size(640, 480); }
    }

    private static bool SupportsContinuousAf(CameraCharacteristics chars)
    {
        try
        {
            var modes = chars.Get(CameraCharacteristics.ControlAfAvailableModes)?.ToArray<int>();
            return modes != null && modes.Contains((int)ControlAFMode.ContinuousPicture);
        }
        catch { return false; }
    }

    private void StartPreview(CameraDevice device)
    {
        cameraOpening = false;
        if (finished || !surfaceReady || bgHandler == null || bgExecutor == null)
        {
            try { device.Close(); } catch { }
            return;
        }
        camera = device;
        try
        {
            var previewSurface = preview.Holder?.Surface;
            if (previewSurface == null || !previewSurface.IsValid)
            {
                UpdateHint("预览画面未就绪，请重试");
                CloseCamera();
                return;
            }
            reader?.Close();
            reader = ImageReader.NewInstance(selectedSize.Width, selectedSize.Height, ImageFormatType.Yuv420888, 4);
            frameListener = new FrameListener(this);
            reader.SetOnImageAvailableListener(frameListener, bgHandler);
            var readerSurface = reader.Surface!;

            var builder = device.CreateCaptureRequest(CameraTemplate.Preview);
            builder.AddTarget(previewSurface);
            builder.AddTarget(readerSurface);
            if (supportsContinuousAf)
                builder.Set(CaptureRequest.ControlAfMode!, Java.Lang.Integer.ValueOf((int)ControlAFMode.ContinuousPicture)!);

            sessionCallback = new SessionCallback(this, builder);
            var configs = new List<OutputConfiguration>
            {
                new(previewSurface),
                new(readerSurface)
            };
            var sessionConfig = new SessionConfiguration((int)SessionType.Regular, configs, bgExecutor, sessionCallback);
            device.CreateCaptureSession(sessionConfig);
        }
        catch (Exception ex)
        {
            UpdateHint("启动相机预览失败：" + ex.Message);
            CloseCamera();
        }
    }

    private void OnImageAvailable(ImageReader imgReader)
    {
        Image? image = null;
        try
        {
            image = imgReader.AcquireLatestImage();
            if (image == null || finished) return;
            long now = SystemClock.ElapsedRealtime();
            if (now - lastDecodeTick < 200) return;
            lastDecodeTick = now;

            var planes = image.GetPlanes();
            if (planes == null || planes.Length == 0) return;
            var yPlane = planes[0];
            int width = image.Width;
            int height = image.Height;
            int rowStride = yPlane.RowStride;
            var buffer = yPlane.Buffer;
            if (buffer == null || width <= 0 || height <= 0) return;
            int needed = width * height;
            if (yBuffer == null || yBuffer.Length != needed) yBuffer = new byte[needed];
            int remaining = buffer.Remaining();
            if (rowStride == width && remaining >= needed)
            {
                buffer.Get(yBuffer, 0, needed);
            }
            else
            {
                if (rowBuffer == null || rowBuffer.Length < rowStride) rowBuffer = new byte[rowStride];
                for (int y = 0; y < height; y++)
                {
                    int avail = buffer.Remaining();
                    if (avail < width) break;
                    int toRead = y == height - 1 ? width : Math.Min(rowStride, avail);
                    buffer.Get(rowBuffer, 0, toRead);
                    Buffer.BlockCopy(rowBuffer, 0, yBuffer, y * width, width);
                }
            }

            var source = new PlanarYUVLuminanceSource(yBuffer, width, height, 0, 0, width, height, false);
            string? text = TryDecodeQr(source) ?? TryDecodeQr(source.invert());
            if (!string.IsNullOrEmpty(text))
            {
                bool matched = approveMode
                    ? text.StartsWith("aasc-approve://v1?", StringComparison.OrdinalIgnoreCase)
                    : (text.StartsWith("aasc-bind://v1?", StringComparison.OrdinalIgnoreCase) ||
                       text.StartsWith(RelayRegisterInviteUri.Prefix, StringComparison.OrdinalIgnoreCase));
                if (matched)
                {
                    finished = true;
                    RunOnUiThread(() =>
                    {
                        var result = new Intent();
                        result.PutExtra(ExtraBindUri, text);
                        SetResult(global::Android.App.Result.Ok, result);
                        Finish();
                    });
                }
                else
                {
                    UpdateHint(approveMode
                        ? "已识别非入网审批码，请扫描新设备上的 aasc-approve 二维码"
                        : "已识别非 AASC 绑定/注册码，请扫描服务器绑定码或管理员注册邀请二维码");
                }
            }
        }
        catch { /* 忽略单帧采样或关闭竞态异常，避免后台线程崩溃 */ }
        finally
        {
            try { image?.Close(); } catch { }
        }
    }

    private string? TryDecodeQr(LuminanceSource source)
    {
        try
        {
            qrReader.reset();
            var decoded = qrReader.decode(new BinaryBitmap(new HybridBinarizer(source)), decodeHints);
            return decoded?.Text;
        }
        catch { return null; }
    }

    private void UpdateHint(string message)
    {
        if (IsFinishing || IsDestroyed) return;
        RunOnUiThread(() => { if (!IsFinishing && !IsDestroyed) hint.Text = message; });
    }

    private void CloseCamera()
    {
        cameraOpening = false;
        try { captureSession?.StopRepeating(); } catch { }
        try { captureSession?.Close(); } catch { }
        captureSession = null;
        try { camera?.Close(); } catch { }
        camera = null;
        try { reader?.Close(); } catch { }
        reader = null;
    }

    private sealed class HandlerExecutor(Handler handler) : Java.Lang.Object, IExecutor
    {
        public void Execute(Java.Lang.IRunnable? command)
        {
            if (command != null) handler.Post(command);
        }
    }

    private sealed class DeviceCallback(QrScanActivity owner) : CameraDevice.StateCallback
    {
        public override void OnOpened(CameraDevice device)
        {
            try { owner.StartPreview(device); }
            catch (Exception ex) { owner.cameraOpening = false; owner.UpdateHint("相机初始化失败：" + ex.Message); try { device.Close(); } catch { } }
        }

        public override void OnDisconnected(CameraDevice device)
        {
            owner.cameraOpening = false;
            try { device.Close(); } catch { }
            if (ReferenceEquals(owner.camera, device)) owner.camera = null;
        }

        public override void OnError(CameraDevice device, CameraError error)
        {
            owner.cameraOpening = false;
            try { device.Close(); } catch { }
            if (ReferenceEquals(owner.camera, device)) owner.camera = null;
            owner.UpdateHint("相机打开异常（" + error + "），可返回使用粘贴绑定码");
        }
    }

    private sealed class SessionCallback(QrScanActivity owner, CaptureRequest.Builder builder) : CameraCaptureSession.StateCallback
    {
        public override void OnConfigured(CameraCaptureSession session)
        {
            if (owner.finished || owner.camera == null) { try { session.Close(); } catch { } return; }
            owner.captureSession = session;
            try { session.SetRepeatingRequest(builder.Build(), null, owner.bgHandler); }
            catch (Exception ex) { owner.UpdateHint("相机预览启动失败：" + ex.Message); }
        }

        public override void OnConfigureFailed(CameraCaptureSession session)
            => owner.UpdateHint("相机会话配置失败，请返回改用粘贴绑定码");
    }

    private sealed class FrameListener(QrScanActivity owner) : Java.Lang.Object, ImageReader.IOnImageAvailableListener
    {
        public void OnImageAvailable(ImageReader? reader) { if (reader != null) owner.OnImageAvailable(reader); }
    }
}
