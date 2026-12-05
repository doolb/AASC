using System.Text.Json;
using System.Windows;
using VirtualDesktopClient.Media;

namespace VirtualDesktopClient;

public partial class NativeVideoWindow
{
    // 回放探针使用正式设置入口，检查原窗口、生成帧与关闭后的播放恢复。
    internal async Task RunInWindowFrameGenerationProbe(string clip, string shaderDirectory, string report, int seconds, string mode = "fg")
    {
        using var cancellation = new CancellationTokenSource();
        var replay = new LocalVideoReplay();
        Task? feed = null;
        string? error = null;
        nint original = 0, originalParent = 0;
        long sourceBefore = 0, generatedBefore = 0, generatedAtStop = 0, sourceAfter = 0, generatedAfter = 0;
        long startPresented = 0, startGenerated = 0, startReceived = 0, startDropped = 0, startReplaced = 0, startSkipped = 0, measurementStarted = 0;
        long measurementPresented = 0, measurementGenerated = 0, measurementReceived = 0, measurementDropped = 0, measurementReplaced = 0, measurementSkipped = 0;
        int queued = 0;
        double measuredSeconds = 0;
        object? presentedTiming = null, outputTiming = null, decodeTiming = null;
        double maximumPresentGap = 0;
        double maximumOutputGap = 0;
        double displayRefresh = 60;
        int selectedTarget = 60;
        long firstOutput = 0, secondOutput = 0, secondGenerated = 0;
        double firstSeconds = 0, secondSeconds = 0;
        bool sameWindow = false;
        string status = "";
        try
        {
            enhancementTesting = true;
            ShowWorkspace();
            VideoContainer.Visibility = Visibility.Visible;
            VideoPlaceholder.Visibility = Visibility.Collapsed;
            UpdateLayout();
            original = video.VideoHandle;
            originalParent = GetParent(original);
            playback = new NativePlayback(original);
            playback.Failed = ex => { error = ex.Message; cancellation.Cancel(); };
            var active = playback;
            feed = Task.Run(() => replay.RunAsync(active, clip, cancellation.Token, mode == "fgburst" ? 3 : 1));
            await Task.Delay(2500, cancellation.Token);
            if (!string.Equals(Path.GetFullPath(shaderDirectory).TrimEnd(Path.DirectorySeparatorChar),
                               Path.GetFullPath(InWindowShaderDirectory).TrimEnd(Path.DirectorySeparatorChar), StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("测试资源必须位于程序目录中的 shaders/lsfg");
            enhancementScale.SelectedIndex = mode is "ls1" or "combined" ? 1 : 0;
            bool fixedMode=mode is "fg60" or "target30" or "targetswitch" or "fixedx2";
            enhancementMode.SelectedIndex=fixedMode?1:0;
            enhancementFg.IsChecked = mode is "fg" or "combined" or "fg60" or "target30" or "fgburst" or "targetswitch" or "lowswitch" or "fixedx2" or "gapchange" or "low1" or "low2" or "low5" or "low10" or "low15" or "low20" or "low24";
            selectedTarget = mode == "target30" ? 30 : 60;
            enhancementTarget.SelectedIndex = Array.IndexOf(EnhancementTargets,selectedTarget);
            startPresented = Interlocked.Read(ref active.Frames);
            startGenerated = Interlocked.Read(ref active.GeneratedFrames);
            startReceived = Interlocked.Read(ref replay.Frames);
            startDropped = active.Dropped;
            startReplaced = active.ReplacedDecodedFrames;
            startSkipped = Interlocked.Read(ref active.SkippedInterpolations);
            active.Presented.Reset();active.OutputPresented.Reset();active.DecodeTime.Reset();
            measurementStarted = System.Diagnostics.Stopwatch.GetTimestamp();
            if(mode != "off") StartInWindowFrameGeneration();
            if(mode is "targetswitch" or "lowswitch")
            {
                int duration=Math.Clamp(seconds,10,90);
                await Task.Delay(TimeSpan.FromSeconds(duration/2d),cancellation.Token);
                firstSeconds=System.Diagnostics.Stopwatch.GetElapsedTime(measurementStarted).TotalSeconds;
                long splitFrames=Interlocked.Read(ref active.Frames),splitGenerated=Interlocked.Read(ref active.GeneratedFrames);
                firstOutput=splitFrames-startPresented+splitGenerated-startGenerated;
                enhancementTarget.SelectedIndex=Array.IndexOf(EnhancementTargets,30);
                long secondStart=System.Diagnostics.Stopwatch.GetTimestamp();
                await Task.Delay(TimeSpan.FromSeconds(duration/2d),cancellation.Token);
                secondSeconds=System.Diagnostics.Stopwatch.GetElapsedTime(secondStart).TotalSeconds;
                secondGenerated=Interlocked.Read(ref active.GeneratedFrames)-splitGenerated;
                secondOutput=Interlocked.Read(ref active.Frames)-splitFrames+secondGenerated;
            }
            else if(mode == "gapchange")
            {
                // 片段开始的 1 FPS 历史需要预热；单独测量恢复到 30 FPS 后的稳定输出。
                int duration=Math.Clamp(seconds,10,90);
                await Task.Delay(TimeSpan.FromSeconds(duration-4),cancellation.Token);
                long splitFrames=Interlocked.Read(ref active.Frames),splitGenerated=Interlocked.Read(ref active.GeneratedFrames);
                long secondStart=System.Diagnostics.Stopwatch.GetTimestamp();
                await Task.Delay(TimeSpan.FromSeconds(4),cancellation.Token);
                secondSeconds=System.Diagnostics.Stopwatch.GetElapsedTime(secondStart).TotalSeconds;
                secondGenerated=Interlocked.Read(ref active.GeneratedFrames)-splitGenerated;
                secondOutput=Interlocked.Read(ref active.Frames)-splitFrames+secondGenerated;
            }
            else await Task.Delay(TimeSpan.FromSeconds(Math.Clamp(seconds, 5, 90)), cancellation.Token);
            measuredSeconds = System.Diagnostics.Stopwatch.GetElapsedTime(measurementStarted).TotalSeconds;
            measurementPresented = Interlocked.Read(ref active.Frames) - startPresented;
            measurementGenerated = Interlocked.Read(ref active.GeneratedFrames) - startGenerated;
            measurementReceived = Interlocked.Read(ref replay.Frames) - startReceived;
            measurementDropped = active.Dropped - startDropped;
            measurementReplaced = active.ReplacedDecodedFrames - startReplaced;
            measurementSkipped = Interlocked.Read(ref active.SkippedInterpolations) - startSkipped;
            queued = active.Queued;
            presentedTiming = active.Presented.Snapshot();
            outputTiming = active.OutputPresented.Snapshot();
            decodeTiming = active.DecodeTime.Snapshot();
            maximumPresentGap = active.Presented.MaximumMilliseconds;
            maximumOutputGap = active.OutputPresented.MaximumMilliseconds;
            displayRefresh = active.DisplayRefreshRate;
            status = enhancementStatus.Text;
            sameWindow = video.VideoHandle == original && GetParent(original) == originalParent;
            sourceBefore = Interlocked.Read(ref active.Frames);
            generatedBefore = Interlocked.Read(ref active.GeneratedFrames);
            await StopEnhancementAsync();
            generatedAtStop = Interlocked.Read(ref active.GeneratedFrames);
            await Task.Delay(2000, cancellation.Token);
            sourceAfter = Interlocked.Read(ref active.Frames);
            generatedAfter = Interlocked.Read(ref active.GeneratedFrames);
        }
        catch (OperationCanceledException) { }
        catch (Exception exception) { error = exception.ToString(); }
        finally
        {
            cancellation.Cancel();
            if (feed != null) try { await feed; } catch (OperationCanceledException) { }
            await StopEnhancementAsync();
            bool fixedMode=mode is "fg60" or "target30" or "targetswitch" or "fixedx2";
            bool expectsGeneration = mode is "fg" or "combined" or "fg60" or "target30" or "fgburst" or "targetswitch" or "lowswitch" or "fixedx2" or "gapchange" or "low1" or "low2" or "low5" or "low10" or "low15" or "low20" or "low24";
            string expectedStatus = mode switch { "ls1" => "上采样运行中", "combined" => "上采样及帧生成运行中", "off" => "增强已关闭", _ => "帧生成运行中" };
            bool statusOk = status.StartsWith(expectedStatus,StringComparison.Ordinal);
            double output=measurementPresented+measurementGenerated;
            double targetRate=expectsGeneration?Math.Min(selectedTarget,displayRefresh):displayRefresh;
            double maximumOutput=mode is "targetswitch" or "lowswitch"?Math.Min(60,displayRefresh)*firstSeconds+Math.Min(30,displayRefresh)*secondSeconds:targetRate*measuredSeconds;
            double expectedOutput=expectsGeneration&&!fixedMode?maximumOutput:Math.Min(expectsGeneration?measurementReceived*2d:measurementReceived,maximumOutput);
            if(mode=="gapchange") expectedOutput=Math.Max(0,measuredSeconds-3)*targetRate;
            double warmupGap=mode=="gapchange"?1600:measurementReceived>0?Math.Max(300,measuredSeconds*1500/measurementReceived+100):300;
            bool smooth = measurementReceived > 0 && output >= expectedOutput * 0.75 && (!expectsGeneration || output <= maximumOutput * 1.12 + 4) && measurementDropped <= measurementReceived * 0.02 && maximumOutputGap < warmupGap;
            bool switchVerified=mode == "gapchange" ? secondSeconds>0&&secondOutput/secondSeconds>=45&&secondOutput/secondSeconds<=70&&secondGenerated>10&&measurementSkipped>0 : mode is not ("targetswitch" or "lowswitch") || (firstSeconds>0&&secondSeconds>0&&firstOutput/firstSeconds>=45&&firstOutput/firstSeconds<=70&&secondOutput/secondSeconds>=22&&secondOutput/secondSeconds<=38&&secondGenerated>10);
            bool passed = error == null && sameWindow && statusOk &&
                          (!expectsGeneration || generatedBefore > 10) && smooth && switchVerified && sourceAfter > sourceBefore &&
                          generatedAfter <= generatedAtStop + 1;
            File.WriteAllText(report, JsonSerializer.Serialize(new {
                passed, error, mode, status, sameWindow, sourceBefore, sourceAfter, generatedBefore, generatedAtStop, generatedAfter,
                selectedTarget, fixedMode, displayRefresh, lastSlots=playback?.LastInterpolationSlots, lastTimestamp=playback?.LastSourceTimestamp, measuredSeconds, measurementPresented, measurementGenerated, measurementReceived, measurementDropped, measurementReplaced, measurementSkipped, queueOverflows=playback?.QueueOverflows, queueHighWater=playback?.QueueHighWater, queued, maximumPresentGap, maximumOutputGap, smooth, switchVerified, firstOutput, secondOutput, secondGenerated, firstSeconds, secondSeconds, presentedTiming, outputTiming, decodeTiming,
                sourceFrames = replay.Frames, sourceFps = replay.Fps, checkedUtc = DateTime.UtcNow
            }, new JsonSerializerOptions { WriteIndented = true, PropertyNamingPolicy = JsonNamingPolicy.CamelCase }));
            Close();
        }
    }
}
