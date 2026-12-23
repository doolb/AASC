using System.IO;
using System.Runtime.InteropServices;
using Vortice.Direct3D11;
using Vortice.MediaFoundation;
using static Vortice.MediaFoundation.MediaFactory;

namespace VirtualDesktopClient.Media;

/// <summary>Windows 系统 H.264 MFT 解码；DXGI 输出纹理直接交给 D3D11，不经过 JPEG。</summary>
internal sealed class MediaFoundationVideoDecoder : IDisposable
{
    private static readonly Guid Video = new("73646976-0000-0010-8000-00aa00389b71");
    private static readonly Guid H264 = new("34363248-0000-0010-8000-00aa00389b71");
    private static readonly Guid Nv12 = new("3231564e-0000-0010-8000-00aa00389b71");
    private readonly IMFTransform decoder;
    private readonly IMFDXGIDeviceManager manager;
    private readonly Action<IMFSample, VideoFrameLayout> present;
    private int width, height;
    private readonly int displayWidth, displayHeight;
    private bool first = true;
    public VideoFrameLayout Layout { get; private set; } = null!;
    public int Width => width;
    public int Height => height;
    public long Decoded { get; private set; }
    [DllImport("ole32.dll")] private static extern int CoCreateInstance(in Guid clsid, nint outer, uint context, in Guid iid, out nint instance);

    public MediaFoundationVideoDecoder(ID3D11Device device, int width, int height, Action<IMFSample, VideoFrameLayout> present)
    {
        this.width = width; this.height = height; displayWidth=width;displayHeight=height;this.present = present;
        MFStartup(false).CheckError();
        manager = MFCreateDXGIDeviceManager();
        decoder = CreateDecoder();
        try
        {
            try { manager.ResetDevice(device).CheckError(); Initialize(true); }
            catch (Exception hardwareError) when (hardwareError is SharpGen.Runtime.SharpGenException or COMException)
            {
                // 某些显卡驱动声明 D3D11 能力但拒绝绑定；重建实例，避免保留失败状态。
                decoder.Dispose();decoder = CreateDecoder();
                try { Initialize(false); }
                catch (Exception softwareError) { throw new AggregateException("系统硬件和软件解码初始化均失败",hardwareError,softwareError); }
            }
        }
        catch { decoder.Dispose();manager.Dispose();MFShutdown();throw; }
    }

    private static IMFTransform CreateDecoder()
    {
        Guid clsid = new("62ce7e72-4c71-4d20-b15d-452831a87d9d"), iid = typeof(IMFTransform).GUID;
        Marshal.ThrowExceptionForHR(CoCreateInstance(clsid, 0, 1, iid, out nint pointer));
        return new IMFTransform(pointer);
    }

    private void Initialize(bool hardware)
    {
        using (var attributes = decoder.Attributes)
        {
            attributes.Set(new Guid("9c27891a-ed7a-40e1-88e8-b22727a024ee"), true).CheckError();
            if (hardware && attributes.GetUInt32(TransformAttributeKeys.D3D11Aware) != 0)
                decoder.ProcessMessage(TMessageType.MessageSetD3DManager, (nuint)manager.NativePointer);
        }
        using var input = MFCreateMediaType();
        input.Set(MediaTypeAttributeKeys.MajorType, Video).CheckError();
        input.Set(MediaTypeAttributeKeys.Subtype, H264).CheckError();
        input.Set(MediaTypeAttributeKeys.FrameSize, ((ulong)(uint)width << 32) | (uint)height).CheckError();
        input.Set(MediaTypeAttributeKeys.FrameRate, (60UL << 32) | 1UL).CheckError();
        input.Set(MediaTypeAttributeKeys.InterlaceMode, 2u).CheckError();
        decoder.SetInputType(0, input, 0);
        SetOutput();
        decoder.ProcessMessage(TMessageType.MessageNotifyBeginStreaming, 0);
        decoder.ProcessMessage(TMessageType.MessageNotifyStartOfStream, 0);
    }

    private void SetOutput()
    {
        for (int index = 0; index < 32; index++)
        {
            using var media = decoder.GetOutputAvailableType(0, index);
            if (media.GetGUID(MediaTypeAttributeKeys.Subtype) != Nv12) continue;
            decoder.SetOutputType(0, media, 0);
            ulong size = media.GetUInt64(MediaTypeAttributeKeys.FrameSize);
            width = (int)(size >> 32); height = (int)(size & uint.MaxValue);
            if (width <= 0 || height <= 0) throw new InvalidDataException("系统解码器输出尺寸无效");
            int stride=media.GetUInt32(MediaTypeAttributeKeys.DefaultStride,out uint storedStride).Success?unchecked((int)storedStride):width;
            byte[]? aperture=null;
            foreach(var key in new[]{MediaTypeAttributeKeys.MinimumDisplayAperture,MediaTypeAttributeKeys.GeometricAperture}) {
                if(media.GetBlobSize(key,out uint length).Success&&length>0){aperture=media.GetBlob(key);break;}
            }
            Layout=VideoFrameLayout.Create(width,height,displayWidth,displayHeight,stride,aperture);
            return;
        }
        throw new NotSupportedException("系统 H.264 解码器没有 NV12 输出");
    }

    public void Decode(EncodedVideoSample frame)
    {
        try
        {
            using var sample = MFCreateSample(); using var buffer = MFCreateMemoryBuffer(frame.Data.Length);
            buffer.Lock(out nint bytes, out _, out _);
            try { Marshal.Copy(frame.Data, 0, bytes, frame.Data.Length); }
            finally { buffer.Unlock(); }
            buffer.CurrentLength = frame.Data.Length; sample.AddBuffer(buffer);
            sample.SampleTime = frame.Time; sample.SampleDuration = frame.Duration;
            sample.Set(SampleAttributeKeys.CleanPoint, frame.KeyFrame).CheckError();
            if (first) { sample.Set(SampleAttributeKeys.Discontinuity, true).CheckError(); first = false; }
            decoder.ProcessInput(0, sample, 0);
            Drain();
        }
        catch(Exception error)
        {
            VideoDiagnosticLog.Note($"Media Foundation ProcessInput/Output 失败 · {error.GetType().Name} · 0x{error.HResult:X8}");
            throw;
        }
    }

    private void Drain()
    {
        while (true)
        {
            var info = decoder.GetOutputStreamInfo(0);
            var output = new OutputDataBuffer { StreamID = 0 };
            IMFSample? allocated = null;
            if ((info.Flags & 0x100) == 0)
            {
                allocated = MFCreateSample(); using var bytes = MFCreateMemoryBuffer(Math.Max(info.Size, width * height * 3 / 2));
                allocated.AddBuffer(bytes); output.Sample = allocated;
            }
            try
            {
                var result = decoder.ProcessOutput(ProcessOutputFlags.None, 1, ref output, out _);
                if (result.Code == unchecked((int)0xc00d6d72)) return;
                if (result.Code == unchecked((int)0xc00d6d61)) { SetOutput(); continue; }
                result.CheckError();
                if (output.Sample == null) throw new IOException("系统解码器未返回视频采样");
                // 解码纹理可能按宏块对齐为 1088 行；显示与输入坐标仍按宿主可见的 1080 行裁剪。
                present(output.Sample, Layout); Decoded++;
            }
            finally
            {
                output.Events?.Dispose();
                if (output.Sample != null && output.Sample.NativePointer != allocated?.NativePointer) output.Sample.Dispose();
                allocated?.Dispose();
            }
        }
    }

    public void Dispose()
    {
        try { decoder.ProcessMessage(TMessageType.MessageCommandFlush, 0); }
        finally { decoder.Dispose(); manager.Dispose(); MFShutdown(); }
    }
}
