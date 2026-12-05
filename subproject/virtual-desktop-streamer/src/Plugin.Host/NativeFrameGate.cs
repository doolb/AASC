using System;
using System.Diagnostics;
using System.IO.MemoryMappedFiles;
using System.Linq;
using System.Reflection;
using Aasc.Streamer.FrameSignals;

namespace Aasc.Streamer.Plugin.Host
{
    internal enum FrameSubmissionReason { Duplicate, Changed, KeyFrame, Vibration, KeepAlive, Fallback }

    /// <summary>只提交成功编码的帧身份；失败与重复轮询不推进序号或保活期限。</summary>
    internal sealed class FrameSubmissionPolicy
    {
        private readonly long keepAliveTicks;
        private bool hasSuccess;
        private long successfulAt;
        private SourceFrame successfulFrame;
        internal FrameSubmissionPolicy(long keepAliveTicks) { this.keepAliveTicks = keepAliveTicks; }
        internal FrameSubmissionReason Evaluate(SourceFrame frame, bool keyFrame, bool vibration, long now)
        {
            if (keyFrame) return FrameSubmissionReason.KeyFrame;
            if (vibration) return FrameSubmissionReason.Vibration;
            if (!frame.Valid) return FrameSubmissionReason.Fallback;
            if (!hasSuccess || !frame.Equals(successfulFrame)) return FrameSubmissionReason.Changed;
            if (now - successfulAt >= keepAliveTicks) return FrameSubmissionReason.KeepAlive;
            return FrameSubmissionReason.Duplicate;
        }
        internal void Commit(SourceFrame frame, long now) { successfulAt = now; successfulFrame = frame; hasSuccess = true; }
    }

    /// <summary>在共享纹理互斥内读取源身份，在编码前检查整数序号；全程不读取或比较像素。</summary>
    internal sealed class NativeFrameGate : IDisposable
    {
        private readonly Action<string> log;
        private readonly FrameSubmissionPolicy policy = new FrameSubmissionPolicy(2 * Stopwatch.Frequency);
        private MemoryMappedFile? mapping;
        private MemoryMappedViewAccessor? view;
        private object? source;
        private SourceFrame captured, pending;
        private long retryAfter;
        private bool disposed, reported, vibrationFailure;
        private FieldInfo[]? motors;
        private FieldInfo? amplitude;
        private long checks, skipped, submitted, encodeFailures, keyFrames, vibrations, keepAlives, unknown;
        private SourceFrame observed;
        private long observedFrames,publishedFrames,sourceStarted,sourceLast;
        internal static bool Supported { get; set; }
        internal static bool Available => Supported && Environment.GetEnvironmentVariable("AASC_STREAMER_FRAME_GATE") != "0";
        internal NativeFrameGate(Action<string> log) { this.log = log; }

        internal void Capture(object texture)
        {
            captured = default(SourceFrame);
            if (disposed) return;
#if !NETFRAMEWORK
            if (!OperatingSystem.IsWindows()) return;
#endif
            try
            {
                if (!ReferenceEquals(source, texture)) { Release(); source = texture; retryAfter = 0; }
                if (view == null)
                {
                    if (Stopwatch.GetTimestamp() < retryAfter) return;
                    retryAfter = Stopwatch.GetTimestamp() + Stopwatch.Frequency;
                    Type resourceType = texture.GetType().Assembly.GetType("SharpDX.DXGI.Resource") ?? throw new MissingMemberException("DXGI.Resource");
                    MethodInfo query = texture.GetType().GetMethods().Single(method => method.Name == "QueryInterface" && method.IsGenericMethodDefinition && method.GetParameters().Length == 0);
                    using (var resource = (IDisposable)query.MakeGenericMethod(resourceType).Invoke(texture, null)!)
                    {
                        IntPtr handle = (IntPtr)resourceType.GetProperty("SharedHandle")!.GetValue(resource, null)!;
                        if (handle == IntPtr.Zero) throw new InvalidOperationException("共享纹理没有句柄");
                        mapping = MemoryMappedFile.OpenExisting(FrameSignalWire.Name(handle), MemoryMappedFileRights.Read);
                        view = mapping.CreateViewAccessor(0, FrameSignalWire.Size, MemoryMappedFileAccess.Read);
                    }
                }
                captured = FrameSignalWire.Read(view);
                if(captured.Valid && !captured.Equals(observed))
                {
                    long now=Stopwatch.GetTimestamp();
                    if(observedFrames==0) sourceStarted=now;
                    bool sameGeneration=captured.GenerationLow==observed.GenerationLow && captured.GenerationHigh==observed.GenerationHigh;
                    publishedFrames+=sameGeneration && captured.Sequence>observed.Sequence ? captured.Sequence-observed.Sequence : 1;
                    observedFrames++;observed=captured;sourceLast=now;
                }
                if (captured.Valid && !reported) { reported = true; log("frame-sequence source connected"); }
            }
            catch (Exception ex)
            {
                Release();
                retryAfter = Stopwatch.GetTimestamp() + Stopwatch.Frequency;
                if (!reported) { reported = true; log("frame-sequence signal unavailable; original submit fallback: " + ex.GetBaseException().Message); }
            }
        }

        internal bool Vibrating(object metadata)
        {
            if (motors == null)
            {
                // 已核对版本的振动结构含幅度与Point，不依赖混淆字段名；失败不缓存半初始化结果。
                var candidates = metadata.GetType().GetFields(BindingFlags.Public | BindingFlags.Instance).Where(field =>
                {
                    var members=field.FieldType.GetFields(BindingFlags.Public | BindingFlags.Instance);
                    return field.FieldType.IsValueType && members.Length==2 && members.Count(member=>member.FieldType==typeof(float))==1 &&
                        members.Any(member=>member.FieldType.FullName=="Xenko.Core.Mathematics.Point");
                }).ToArray();
                if (candidates.Length != 2 || candidates[0].FieldType != candidates[1].FieldType) throw new NotSupportedException("frame vibration metadata contract");
                amplitude = candidates[0].FieldType.GetFields(BindingFlags.Public | BindingFlags.Instance).Single(field=>field.FieldType==typeof(float));
                motors = candidates;
            }
            return motors.Any(field => (float)amplitude!.GetValue(field.GetValue(metadata))! != 0);
        }

        internal bool Prepare(object metadata, bool keyFrame)
        {
            if (disposed) return true;
            checks++; pending = captured;
            bool vibration;
            try { vibration = Vibrating(metadata); }
            catch (Exception ex)
            {
                if (!vibrationFailure) { vibrationFailure = true; log("frame-sequence metadata fallback: " + ex.GetBaseException().Message); }
                unknown++; pending = default(SourceFrame); return true;
            }
            var reason = policy.Evaluate(captured, keyFrame, vibration, Stopwatch.GetTimestamp());
            if (reason == FrameSubmissionReason.Duplicate) { skipped++; return false; }
            if (reason == FrameSubmissionReason.KeyFrame) keyFrames++;
            if (reason == FrameSubmissionReason.Vibration) vibrations++;
            if (reason == FrameSubmissionReason.KeepAlive) keepAlives++;
            if (reason == FrameSubmissionReason.Fallback) unknown++;
            return true;
        }

        internal void Complete(bool success)
        {
            if (!success) { encodeFailures++; return; }
            submitted++;
            if (pending.Valid && !disposed) policy.Commit(pending, Stopwatch.GetTimestamp());
        }
        private void Release() { view?.Dispose(); mapping?.Dispose(); view = null; mapping = null; }
        public void Dispose()
        {
            if (disposed) return;
            disposed = true;
            log(string.Format(System.Globalization.CultureInfo.InvariantCulture,
                "frame-sequence checks={0} skipped={1} submitted={2} encodeFailures={3} keyFrames={4} vibrations={5} keepAlives={6} unknown={7} observed={8} published={9} sourceSpanMs={10:F1}",
                checks, skipped, submitted, encodeFailures, keyFrames, vibrations, keepAlives, unknown, observedFrames,publishedFrames,(sourceLast-sourceStarted)*1000d/Stopwatch.Frequency));
            Release(); source = null;
        }
    }
}
