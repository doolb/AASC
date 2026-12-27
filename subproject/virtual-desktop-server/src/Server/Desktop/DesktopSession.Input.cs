using System.Globalization;
using Aasc.Streamer.Plugin.RemoteGamepad;
using VirtualDesktop.Server.Platform;

namespace VirtualDesktop.Server.Desktop;

internal sealed partial class DesktopSession
{
    private Task? feedback;
    private readonly object inputGate = new();
    private int inputEpoch;
    private bool released = true;
    private DesktopTablet? tablet;

    private async Task SendInputAsync(RemoteRequest request)
    {
        if (input == null) throw new InvalidDataException("input_unavailable");
        Task delay;
        int epoch;
        lock (inputGate)
        {
            if (!host.Acquire(this)) throw new InvalidDataException("input_busy");
            epoch = inputEpoch;
            delay = timing.BeforeAsync(request.Kind, request.Code, Cancel);
        }
        await delay;
        lock (inputGate)
        {
            CheckActive();
            if (epoch != inputEpoch) return;
            if (request.Kind == "ReleaseAll") { ReleaseInput(); return; }
            if (tablet?.Mouse(request, Environment.TickCount64) != true) input.Apply(request);
            timing.Delivered(request.Kind, request.Code);
            if (!input.Holding && tablet?.Pressed != true) host.Release(this);
        }
        if (request.Kind == "Gamepad" && input.Rumble && feedback == null)
        {
            feedback = FeedbackAsync();
            background.Add(feedback);
        }
        if (request.Id != null) await ReplyAsync(new { type = "input.accepted", id = request.Id });
    }

    private async Task FeedbackAsync()
    {
        int previous = 0;
        while (!Cancel.IsCancellationRequested)
        {
            await Task.Delay(40, Cancel);
            int motors = input?.Feedback ?? 0;
            if (motors == 0 && previous == 0) continue;
            previous = motors;
            string data = string.Create(CultureInfo.InvariantCulture, $"{(motors & 255) / 255f},{(motors >> 8) / 255f}");
            await ReplyAsync(new { type = "input.feedback", data });
        }
    }

    private void SendTouch(RemoteRequest request)
    {
        lock (inputGate)
        {
            Cancel.ThrowIfCancellationRequested();
            if (tablet == null) throw new InvalidDataException("touch_unavailable");
            if (!host.Acquire(this)) throw new InvalidDataException("input_busy");
            tablet.Touch(request, Environment.TickCount64);
            if (!tablet.Pressed && input?.Holding != true) host.Release(this);
        }
    }

    private async Task WatchTabletAsync()
    {
        while (!Cancel.IsCancellationRequested)
        {
            await Task.Delay(150, Cancel);
            lock (inputGate)
                if (tablet?.Expire(Environment.TickCount64) == true && input?.Holding != true) host.Release(this);
        }
    }

    private void ReleaseInput(bool detach = false)
    {
        lock (inputGate)
        {
            inputEpoch++;
            try
            {
                if (tablet?.Release(detach) == false) released = false;
                if (input?.Release() == false) released = false;
                timing.Reset();
            }
            finally { host.Release(this); }
        }
    }
}
