using Aasc.Streamer.Plugin.Host;
using Aasc.Streamer.Plugin.RemoteGamepad;

namespace VirtualDesktop.Server.Platform;

/// <summary>同一时间只接受一组完整的触点，手指编号绑定当前视频，超时或设备出错后整组取消。</summary>
internal sealed class DesktopTablet(ITabletOutput output) : IDisposable
{
    private string? stream;
    private int[] pressed = [];
    private long updated;
    private int x, y;
    private bool positioned, mouseHeld;
    internal bool Pressed => pressed.Length != 0;
    internal bool PointerTouch { get; private set; }

    internal static DesktopTablet? Open()
    {
        try
        {
            ITabletOutput output = OperatingSystem.IsWindows() ? new WindowsTabletOutput() : new LinuxTabletOutput();
            return output.Available ? new(output) : null;
        }
        catch (Exception) { return null; }
    }

    internal string Begin()
    {
        Release(true);
        return stream = Guid.NewGuid().ToString("N");
    }

    internal void PointerMode(bool touch)
    {
        if (PointerTouch == touch) return;
        Release(false);
        PointerTouch = touch;
    }

    private void Deliver(int[] next, long now)
    {
        output.Send(pressed, next, false);
        pressed = next;
        updated = now;
    }

    internal void Touch(RemoteRequest r, long now)
    {
        if (stream == null || stream != r.TabletStream || r.Id != "tablet-" + stream || mouseHeld)
            throw new InvalidDataException("touch_unavailable");
        int[] contacts = r.Contacts ?? throw new InvalidDataException("invalid_contacts");
        try
        {
            TabletContacts.Validate(contacts);
            if (r.Kind == "cancel" && contacts.Length == 0) { Release(false); return; }
            bool valid = r.Kind switch
            {
                "start" => !Pressed && contacts.Length != 0,
                "frame" => Pressed && contacts.Length != 0,
                "end" => Pressed && contacts.Length == 0,
                _ => false
            };
            if (!valid || Pressed && now - updated >= 1500) throw new InvalidDataException("invalid_touch_phase");
            Deliver(contacts, now);
        }
        catch { Release(false); throw; }
    }

    internal bool Mouse(RemoteRequest r, long now)
    {
        if (!PointerTouch || stream == null || Pressed && !mouseHeld) return false;
        switch (r.Kind)
        {
            case "MouseMove" or "MouseAbs" when r.X is >= 0 and <= 1 && r.Y is >= 0 and <= 1:
                x = (int)Math.Round(r.X * 65535);
                y = (int)Math.Round(r.Y * 65535);
                positioned = true;
                if (mouseHeld) Deliver([1, x, y], now);
                return mouseHeld;
            case "MouseRelative":
                if (mouseHeld) Release(false);
                positioned = false;
                return false;
            case "MouseDown" when r.Code == 1 && positioned:
                if (!mouseHeld) Deliver([1, x, y], now);
                mouseHeld = true;
                return true;
            case "MouseUp" when r.Code == 1 && mouseHeld:
                Deliver([], now);
                mouseHeld = false;
                return true;
            default: return false;
        }
    }

    internal bool Expire(long now)
    {
        if (!Pressed || now - updated < (mouseHeld ? 60000 : 1500)) return false;
        Release(false);
        return true;
    }

    internal bool Release(bool detach)
    {
        bool released = true;
        int[] previous = pressed;
        pressed = [];
        positioned = mouseHeld = false;
        if (detach) stream = null;
        if (previous.Length > 0) try { output.Send(previous, [], true); } catch (Exception) { released = false; }
        if (detach && output is IDisposable device) try { device.Dispose(); } catch (Exception) { released = false; }
        return released;
    }

    public void Dispose() => Release(true);
}
