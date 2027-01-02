using System.Threading.Channels;
using Android.Graphics;
using Android.Views;
using VirtualDesktopClient.Media;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

/// <summary>
/// 办公模式的增量画布与 WPF 共用。渲染只在一个后台任务执行，避免 JPEG 解码堵塞界面或音频。
/// 仅呈现完整序号，再向宿主确认。待处理队列满时等待，不丢弃后续复制所依赖的像素。
/// </summary>
internal sealed class OfficePlayback : IAsyncDisposable
{
    private readonly Channel<byte[]> queue = Channel.CreateBounded<byte[]>(new BoundedChannelOptions(8)
        { SingleReader = true, SingleWriter = false, FullMode = BoundedChannelFullMode.Wait });
    private readonly CancellationTokenSource stop = new();
    private readonly OfficeCanvas canvas;
    private readonly Surface surface;
    private readonly Guid streamId;
    private readonly PluginSessionClient client;
    private readonly Action<int, int> resized;
    private readonly Action<Exception> failed;
    private readonly Task worker;
    private readonly int[] jpegPixels = new int[OfficeWire.Region * OfficeWire.Region];
    private int[] pixels = [];
    private Bitmap? bitmap;
    private long submitted, received;
    internal string Tier { get; }
    internal bool UsesRfx { get; }
    internal bool UsesYuv { get; }
    internal OfficeWire.OfficeMode Mode { get; }
    internal string? Sampling => canvas.Sampling;
    internal string Dimensions => Submitted == 0 ? "等待首帧" : $"{canvas.Width}×{canvas.Height}";
    internal long Submitted => Interlocked.Read(ref submitted);
    internal long Bytes => Interlocked.Read(ref received);
#if VD_TEST_PROFILE
    internal long Copies => Interlocked.Read(ref canvas.Copies);
    internal long Palettes => Interlocked.Read(ref canvas.Palettes);
    internal long Filters => Interlocked.Read(ref canvas.Filters);
    internal long Previews => Interlocked.Read(ref canvas.PalettePreviews) + Interlocked.Read(ref canvas.YuvPreviews) + Interlocked.Read(ref canvas.RfxPreviews);
    internal long YuvBlocks => Interlocked.Read(ref canvas.YuvBlocks);
    internal long ClearBlocks => Interlocked.Read(ref canvas.ClearBlocks);
    internal long RfxBlocks => Interlocked.Read(ref canvas.RfxBlocks);
#endif

    internal OfficePlayback(Surface target, Guid id, string tier, PluginSessionClient current,
        Action<int,int> resize, Action<Exception> onError)
    {
        surface = target;
        streamId = id;
        Tier = tier;
        client = current;
        resized = resize;
        failed = onError;
        UsesRfx = ClientUi.Capability(current.Capabilities, "officeRfx");
        UsesYuv = !UsesRfx && ClientUi.Capability(current.Capabilities, "officeYuv");
        Mode = UsesRfx ? OfficeWire.OfficeMode.ClearRfx : UsesYuv ? OfficeWire.OfficeMode.Yuv : OfficeWire.OfficeMode.Legacy;
        canvas = new OfficeCanvas(id,tier == "lossless",DecodePreview,UsesYuv ? tier : null,Mode);
        worker = Task.Run(ConsumeAsync);
    }

    internal async Task FeedAsync(ReadOnlyMemory<byte> payload)
    {
        if (payload.Length is <=0 or >OfficeWire.MaxPacket) throw new InvalidDataException("无效办公分片长度");
        try { await queue.Writer.WriteAsync(payload.ToArray(),stop.Token).ConfigureAwait(false); }
        catch (OperationCanceledException) when (stop.IsCancellationRequested) { }
        catch (ChannelClosedException) when (stop.IsCancellationRequested) { }
        catch (ObjectDisposedException) when (stop.IsCancellationRequested) { }
    }

    // 旋转和工具栏展开会改变 Surface 尺寸。静止桌面没有新帧，直接重画上次的完整位图。
    internal void Repaint() => queue.Writer.TryWrite([]);

    private void DecodePreview(OfficeWire.Area area, byte[] data, byte[] target)
    {
        using Bitmap? preview = BitmapFactory.DecodeByteArray(data,0,data.Length);
        if (preview == null || preview.Width != area.Width || preview.Height != area.Height)
            throw new InvalidDataException("办公预览图片尺寸不符");
        preview.GetPixels(jpegPixels,0,area.Width,0,0,area.Width,area.Height);
        Buffer.BlockCopy(jpegPixels,0,target,0,area.Width * area.Height * 4);
    }

    private void UpdatePixels()
    {
        int width = canvas.Width, height = canvas.Height;
        if (bitmap == null || bitmap.Width != width || bitmap.Height != height)
        {
            bitmap?.Dispose();
            bitmap = Bitmap.CreateBitmap(width,height,Bitmap.Config.Argb8888!);
            pixels = new int[width * height];
            resized(width,height);
        }
        // 发送端 BGRX 的第四字节未定义。只在 Android 呈现副本设不透明，保留复制基线的原始字节。
        Buffer.BlockCopy(canvas.Pixels,0,pixels,0,canvas.Pixels.Length);
        for (int i=0;i<pixels.Length;i++) pixels[i] |= unchecked((int)0xff000000);
        bitmap.SetPixels(pixels,0,width,0,0,width,height);
    }

    private void Draw(Paint paint)
    {
        if (bitmap == null || stop.IsCancellationRequested) return;
        if (!surface.IsValid) throw new IOException("办公画面窗口已关闭");
        using var output = surface.LockCanvas(null) ?? throw new IOException("办公画面尚未就绪");
        try
        {
            using var bounds = new Rect(0,0,output.Width,output.Height);
            output.DrawBitmap(bitmap,null,bounds,paint);
        }
        finally { surface.UnlockCanvasAndPost(output); }
    }

    private async Task ConsumeAsync()
    {
        using var paint = new Paint(PaintFlags.FilterBitmap);
        try
        {
            await foreach (byte[] frame in queue.Reader.ReadAllAsync(stop.Token).ConfigureAwait(false))
            {
                if (stop.IsCancellationRequested) break;
                if (frame.Length == 0) { Draw(paint); continue; }
                OfficeResult result = canvas.Apply(frame);
                if (result == OfficeResult.Ignore) continue;
                Interlocked.Add(ref received,frame.Length + 1);
                if (result == OfficeResult.Pending) continue;
                if (result == OfficeResult.Present)
                {
                    UpdatePixels();
                    Draw(paint);
                    Interlocked.Increment(ref submitted);
                }
                if (stop.IsCancellationRequested) break;
                await client.SendAsync(new {
                    type = result == OfficeResult.Present ? "office.ack" : "office.sync",
                    id = streamId.ToString("N"), data = canvas.Sequence.ToString(System.Globalization.CultureInfo.InvariantCulture)
                }).ConfigureAwait(false);
            }
        }
        catch (Exception error)
        {
            if (!stop.IsCancellationRequested) failed(error);
        }
        finally
        {
            stop.Cancel();
            queue.Writer.TryComplete();
            bitmap?.Dispose();
        }
    }

    public async ValueTask DisposeAsync()
    {
        stop.Cancel();
        queue.Writer.TryComplete();
        await worker.ConfigureAwait(false);
        stop.Dispose();
    }
}
