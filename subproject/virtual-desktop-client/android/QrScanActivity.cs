using Android.App;
using Android.Content;
using Android.Content.PM;
using Android.Graphics;
using Android.Hardware.Camera2;
using Android.Hardware.Camera2.Params;
using Android.Media;
using Android.OS;
using Android.Util;
using Android.Views;
using Android.Widget;
using Java.Util.Concurrent;
using ZXing;
using ZXing.Common;
using ZXing.QrCode;
using Handler = Android.OS.Handler;

namespace VirtualDesktopClient.Android;

/// <summary>轻量相机扫码页：使用 Camera2（API 28+ SessionConfiguration）Y 亮度平面与 ZXing.Net 解码一次性绑定二维码（aasc-bind://v1?...）。</summary>
[Activity(Label = "扫码绑定公网 Relay", Exported = false, ConfigurationChanges = ConfigChanges.Orientation | ConfigChanges.ScreenSize | ConfigChanges.KeyboardHidden)]
public sealed class QrScanActivity : Activity, ISurfaceHolderCallback
{
    internal const string ExtraBindUri = "bindUri";

    private SurfaceView preview = null!;
    private TextView hint = null!;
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
        var ui = new NativeUi(this);
        var root = new FrameLayout(this);
        root.SetBackgroundColor(Color.Black);

        preview = new SurfaceView(this);
        preview.Holder?.AddCallback(this);
        root.AddView(preview, new FrameLayout.LayoutParams(-1, -1));

        var overlay = ui.Column();
        overlay.SetPadding(ui.Dp(16), ui.Dp(28), ui.Dp(16), ui.Dp(24));
        var topRow = ui.Row();
        var back = ui.Button("取消返回", () => { finished = true; SetResult(global::Android.App.Result.Canceled); Finish(); });
        topRow.AddView(back);
        overlay.AddView(topRow);

        var spacer = new View(this);
        overlay.AddView(spacer, new LinearLayout.LayoutParams(-1, 0, 1));

        hint = ui.Text("请将服务器终端（account:bind-qr）生成的二维码置于画面中央", 14, "#FFFFFF");
        hint.SetBackgroundColor(Color.Argb(180, 16, 22, 32));
        hint.SetPadding(ui.Dp(14), ui.Dp(10), ui.Dp(14), ui.Dp(10));
        hint.Gravity = GravityFlags.Center;
        overlay.AddView(hint);

        root.AddView(overlay, new FrameLayout.LayoutParams(-1, -1));
        SetContentView(root);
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

            selectedSize = ChooseYuvSize(selectedChars);
            supportsContinuousAf = SupportsContinuousAf(selectedChars);
            try { preview.Holder?.SetFixedSize(selectedSize.Width, selectedSize.Height); } catch { }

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

    private static Size ChooseYuvSize(CameraCharacteristics chars)
    {
        try
        {
            var map = chars.Get(CameraCharacteristics.ScalerStreamConfigurationMap) as StreamConfigurationMap;
            var sizes = map?.GetOutputSizes((int)ImageFormatType.Yuv420888);
            if (sizes == null || sizes.Length == 0) return new Size(640, 480);
            // 优先选宽度 640–1280 之间最接近 960px 的受支持分辨率，兼顾清晰度与帧率。
            Size? preferred = sizes
                .Where(s => s.Width >= 480 && s.Width <= 1280 && s.Height >= 360 && s.Height <= 960)
                .OrderBy(s => Math.Abs(s.Width - 960))
                .FirstOrDefault();
            if (preferred != null) return preferred;
            return sizes.OrderBy(s => Math.Abs(s.Width - 640)).First();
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
                if (text.StartsWith("aasc-bind://v1?", StringComparison.OrdinalIgnoreCase))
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
                    UpdateHint("已识别非 AASC 绑定码，请扫描服务器 account:bind-qr 二维码");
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
