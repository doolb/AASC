using System.Text.Json;
using Android.Views;
using Android.Widget;
using VirtualDesktopClient.Shared;

namespace VirtualDesktopClient.Android;

public sealed partial class UnifiedActivity
{
    private SessionDisplayClient? displayClient;
    private LinearLayout remoteDisplayPanel = null!, remoteX11Row = null!, remoteMonitorRow = null!;
    private Spinner remoteX11Spinner = null!, remoteMonitorSpinner = null!;
    private Button remoteX11Button = null!, remoteMonitorButton = null!;
    private TextView remoteDisplayNote = null!;
    private string[] remoteX11Targets = [];
    private string[] remoteMonitorTargets = [];
    private bool remoteDisplaySwitching, restartVideoAfterDisplaySwitch;
    private string? pendingDisplaySwitchId;

    // 先等同一连接确认停止音画。播放器的普通停止逻辑会显示错误，这里还需把失败传播给后续操作。
    private async Task<bool> StopForToolsAsync()
    {
        var current=session;
        if(current==null)return false;
        await pluginMediaGate.WaitAsync();
        try{
            if(current!=session||!foreground||IsDestroyed)return false;
            Release();audio.Checked=false;
            await current.StopMediaAsync();
            if(current!=session||IsDestroyed)return false;
            await StopPluginVideoCoreAsync(false);
            return current==session&&foreground;
        }
        catch(Exception){if(!IsDestroyed)pluginVideoStatus.Text="宿主未确认停止音画，未继续操作";return false;}
        finally{pluginMediaGate.Release();}
    }

    private void BuildRemoteDisplaySwitcher(LinearLayout root)
    {
        remoteDisplayPanel = ui.Column();
        remoteDisplayPanel.Visibility = ViewStates.Gone;
        root.AddView(remoteDisplayPanel);
        remoteDisplayPanel.AddView(ui.Text("切换远程显示", 16));
        remoteDisplayNote = ui.Text("", 12, "#52637C");
        remoteDisplayPanel.AddView(remoteDisplayNote);

        remoteX11Row = ui.Row();
        remoteX11Row.Visibility = ViewStates.Gone;
        remoteX11Spinner = new Spinner(this) { ContentDescription = "远程 X11 会话" };
        remoteX11Button = ui.Button("切换会话", () => _ = SwitchRemoteDisplayAsync("desktop.x11Display", remoteX11Spinner, remoteX11Targets), true);
        remoteX11Row.AddView(remoteX11Spinner, new LinearLayout.LayoutParams(0, -2, 1));
        remoteX11Row.AddView(remoteX11Button, new LinearLayout.LayoutParams(-2, -2));
        remoteDisplayPanel.AddView(remoteX11Row);

        remoteMonitorRow = ui.Row();
        remoteMonitorRow.Visibility = ViewStates.Gone;
        remoteMonitorSpinner = new Spinner(this) { ContentDescription = "远程显示器" };
        remoteMonitorButton = ui.Button("切换屏幕", () => _ = SwitchRemoteDisplayAsync("desktop.monitor", remoteMonitorSpinner, remoteMonitorTargets), true);
        remoteMonitorRow.AddView(remoteMonitorSpinner, new LinearLayout.LayoutParams(0, -2, 1));
        remoteMonitorRow.AddView(remoteMonitorButton, new LinearLayout.LayoutParams(-2, -2));
        remoteDisplayPanel.AddView(remoteMonitorRow);
    }

    private void BindRemoteDisplaySwitcher(JsonElement payload)
    {
        if (IsDestroyed || remoteDisplayPanel == null) return;
        if (session == null || payload.ValueKind != JsonValueKind.Object)
        {
            remoteDisplaySwitching = false;
            restartVideoAfterDisplaySwitch = false;
            pendingDisplaySwitchId = null;
            remoteX11Targets = [];
            remoteMonitorTargets = [];
            remoteDisplayPanel.Visibility = ViewStates.Gone;
            return;
        }

        bool hasDisplayScope = !payload.TryGetProperty("access", out var accessEl) || accessEl.ValueKind != JsonValueKind.Array ||
            accessEl.EnumerateArray().Any(x => x.ValueKind == JsonValueKind.String && x.GetString() == "display");

        string currentX11 = payload.TryGetProperty("x11Display", out var curX11) && curX11.ValueKind == JsonValueKind.String
            ? curX11.GetString() ?? "" : "";
        List<string> x11Labels = [], x11Values = [];
        int x11Selected = 0;
        if (payload.TryGetProperty("x11Displays", out var x11Arr) && x11Arr.ValueKind == JsonValueKind.Array)
        {
            foreach (JsonElement item in x11Arr.EnumerateArray())
            {
                string disp = item.TryGetProperty("display", out var dEl) && dEl.ValueKind == JsonValueKind.String ? dEl.GetString() ?? "" : "";
                if (disp.Length == 0) continue;
                int w = item.TryGetProperty("width", out var wEl) && wEl.TryGetInt32(out int wv) ? wv : 0;
                int h = item.TryGetProperty("height", out var hEl) && hEl.TryGetInt32(out int hv) ? hv : 0;
                if (disp == currentX11) x11Selected = x11Values.Count;
                x11Values.Add(disp);
                x11Labels.Add(w > 0 && h > 0 ? $"{disp} · {w}×{h}" : disp);
            }
        }
        remoteX11Targets = x11Values.ToArray();
        if (x11Labels.Count > 0)
        {
            remoteX11Spinner.Adapter = new ArrayAdapter<string>(this, global::Android.Resource.Layout.SimpleSpinnerDropDownItem, x11Labels);
            remoteX11Spinner.SetSelection(x11Selected);
        }

        int currentMon = payload.TryGetProperty("monitor", out var curMon) && curMon.TryGetInt32(out int mv) ? mv : 0;
        List<string> monLabels = [], monValues = [];
        int monSelected = 0;
        if (payload.TryGetProperty("screens", out var scrArr) && scrArr.ValueKind == JsonValueKind.Array)
        {
            foreach (JsonElement item in scrArr.EnumerateArray())
            {
                int idx = item.TryGetProperty("index", out var iEl) && iEl.TryGetInt32(out int iv) ? iv : monValues.Count;
                int w = item.TryGetProperty("width", out var wEl) && wEl.TryGetInt32(out int wv) ? wv : 0;
                int h = item.TryGetProperty("height", out var hEl) && hEl.TryGetInt32(out int hv) ? hv : 0;
                bool primary = item.TryGetProperty("primary", out var pEl) && pEl.ValueKind == JsonValueKind.True;
                if (idx == currentMon) monSelected = monValues.Count;
                monValues.Add(idx.ToString());
                monLabels.Add($"屏幕 {idx + 1} · {w}×{h}" + (primary ? "（主屏）" : ""));
            }
        }
        remoteMonitorTargets = monValues.ToArray();
        if (monLabels.Count > 0)
        {
            remoteMonitorSpinner.Adapter = new ArrayAdapter<string>(this, global::Android.Resource.Layout.SimpleSpinnerDropDownItem, monLabels);
            remoteMonitorSpinner.SetSelection(monSelected);
        }

        bool showX11 = x11Values.Count > 0;
        bool showMon = monValues.Count > 1;
        remoteX11Row.Visibility = showX11 ? ViewStates.Visible : ViewStates.Gone;
        remoteMonitorRow.Visibility = showMon ? ViewStates.Visible : ViewStates.Gone;
        remoteDisplayPanel.Visibility = (showX11 || showMon) ? ViewStates.Visible : ViewStates.Gone;

        bool canSwitch = hasDisplayScope && !remoteDisplaySwitching;
        remoteX11Button.Enabled = canSwitch && showX11;
        remoteMonitorButton.Enabled = canSwitch && showMon;
        if (!remoteDisplaySwitching)
        {
            remoteDisplayNote.Text = !hasDisplayScope
                ? "当前会话缺少显示权限（display），仅可查看。"
                : (showX11
                    ? $"当前会话：{currentX11}" + (monValues.Count > 0 ? $" · 共 {monValues.Count} 块屏幕" : "")
                    : $"当前采集：屏幕 {currentMon + 1}");
        }
    }

    private async Task SwitchRemoteDisplayAsync(string scope, Spinner pickerSpinner, string[] targets)
    {
        var current = session;
        if (current == null || !foreground || IsDestroyed || remoteDisplaySwitching) return;
        int pos = pickerSpinner.SelectedItemPosition;
        if (pos < 0 || pos >= targets.Length) return;
        string target = targets[pos];

        bool wasPlaying = HasPlayback || pluginVideoBusy;
        remoteDisplaySwitching = true;
        restartVideoAfterDisplaySwitch = wasPlaying;
        remoteX11Button.Enabled = false;
        remoteMonitorButton.Enabled = false;
        remoteDisplayNote.Text = scope == "desktop.x11Display"
            ? $"正在切换至 X11 会话 {target}…"
            : $"正在切换至屏幕 {int.Parse(target) + 1}…";

        try
        {
            if (wasPlaying && !await StopForToolsAsync())
            {
                remoteDisplaySwitching = false;
                restartVideoAfterDisplaySwitch = false;
                if (session == current && !IsDestroyed) BindRemoteDisplaySwitcher(current.Capabilities);
                return;
            }
            if (session != current || !foreground || IsDestroyed) return;
            string id = pendingDisplaySwitchId = "vd-disp-" + Guid.NewGuid().ToString("N");
            await current.SendAsync(new { type = "config.set", id, scope, target });
        }
        catch (Exception error)
        {
            remoteDisplaySwitching = false;
            restartVideoAfterDisplaySwitch = false;
            pendingDisplaySwitchId = null;
            if (!IsDestroyed)
            {
                remoteDisplayNote.Text = "切换失败：" + error.GetBaseException().Message;
                if (session == current) BindRemoteDisplaySwitcher(current.Capabilities);
            }
        }
    }

    private bool HandleRemoteDisplayMessage(JsonElement message)
    {
        if (message.ValueKind != JsonValueKind.Object) return false;
        string? type = message.TryGetProperty("type", out var tEl) && tEl.ValueKind == JsonValueKind.String ? tEl.GetString() : null;
        if (type == "desktop.displays")
        {
            BindRemoteDisplaySwitcher(message);
            return true;
        }
        string? id = message.TryGetProperty("id", out var idEl) && idEl.ValueKind == JsonValueKind.String ? idEl.GetString() : null;
        if (id == null || !id.StartsWith("vd-disp-", StringComparison.Ordinal) || type is not ("config.current" or "operation.error"))
            return false;
        if (id != pendingDisplaySwitchId) return true;
        pendingDisplaySwitchId = null;
        remoteDisplaySwitching = false;
        bool shouldRestart = restartVideoAfterDisplaySwitch;
        restartVideoAfterDisplaySwitch = false;
        if (type == "operation.error")
        {
            string? err = message.TryGetProperty("error", out var eEl) && eEl.ValueKind == JsonValueKind.String ? eEl.GetString() : null;
            remoteDisplayNote.Text = err switch
            {
                "access_denied" => "当前会话缺少显示权限（display）",
                "display_unavailable" => "目标 X11 会话不可用或尚未登录",
                "monitor_unavailable" => "目标显示器不可用或已断开",
                _ => "切换远程显示失败：" + (err ?? "unknown")
            };
            remoteX11Button.Enabled = remoteX11Targets.Length > 0;
            remoteMonitorButton.Enabled = remoteMonitorTargets.Length > 1;
            return true;
        }
        remoteDisplayNote.Text = "已切换远程显示。";
        remoteX11Button.Enabled = remoteX11Targets.Length > 0;
        remoteMonitorButton.Enabled = remoteMonitorTargets.Length > 1;
        if (shouldRestart) _ = RestartVideoAfterDisplaySwitchAsync();
        return true;
    }

    private async Task RestartVideoAfterDisplaySwitchAsync()
    {
        var current = session;
        if (current == null || !foreground || IsDestroyed) return;
        try
        {
            await Task.Delay(120);
            if (session == current && foreground && !IsDestroyed && !HasPlayback && !pluginVideoBusy)
                await StartPluginVideoAsync();
        }
        catch (Exception error)
        {
            if (!IsDestroyed) remoteDisplayNote.Text = "已切换显示，重开画面失败：" + error.GetBaseException().Message;
        }
    }

    private void BuildSessionDisplay(LinearLayout root)
    {
        var panel=ui.Column();root.AddView(panel);panel.Visibility=ViewStates.Gone;
        panel.AddView(ui.Text("会话虚拟副屏",17));
        panel.AddView(ui.Text("需宿主已有显示驱动，断开时尝试回收。添加副屏不会自动切换采集源。",13));
        var note=ui.Text("");var outputs=ui.Text("");
        panel.AddView(note);panel.AddView(outputs);
        var width=ui.Field(panel,"宽度","1920");var height=ui.Field(panel,"高度","1080");
        width.InputType=height.InputType=global::Android.Text.InputTypes.ClassNumber;
        width.SaveEnabled=height.SaveEnabled=false;
        var refresh=ui.Button("刷新实际显示器",()=>_=Apply("status"));panel.AddView(refresh);
        var swap=ui.Button("交换宽高",()=>{(width.Text,height.Text)=(height.Text,width.Text);});
        var add=ui.Button("创建临时副屏",()=>_=Apply("add"));
        var mode=ui.Button("应用到本次副屏",()=>_=Apply("mode"));
        var end=ui.Button("结束并回收",()=>_=Apply("end"));
        foreach(var button in new[]{swap,add,mode,end})panel.AddView(button);
        displayClient=new SessionDisplayClient(o=>session?.SendAsync(o)??Task.FromException(new IOException()),Render);
        void Render()
        {
            if(IsDestroyed||displayClient is not {} display)return;
            panel.Visibility=display.Supported?ViewStates.Visible:ViewStates.Gone;
            if(!display.Supported){width.Text="1920";height.Text="1080";}
            note.Text=display.Note;outputs.Text=display.Outputs;
            refresh.Enabled=width.Enabled=height.Enabled=swap.Enabled=!display.Busy;
            add.Enabled=!display.Busy&&display.CanAdd;
            mode.Enabled=end.Enabled=!display.Busy&&display.Known&&display.Active;
        }
        async Task Apply(string operation)
        {
            if(session is not {} current||!foreground||picker!=null||displayClient is not {} display)return;
            int.TryParse(width.Text,out int w);int.TryParse(height.Text,out int h);
            var files=fileClient;bool pause=files?.Busy==true,stop=HasPlayback||audio.Checked||pluginVideoBusy;
            async Task<bool> Prepare()
            {
                string verb=operation=="end"?"结束并回收本次副屏":(operation=="mode"?"调整本次副屏至 ":"创建临时副屏 ")+w+"×"+h;
                if(!await ConfirmFileAction(verb+(stop?"，停止本次音画":"")+(pause?"，暂停文件传输":"")+"。继续吗？","会话虚拟副屏"))return false;
                if(current!=session||files!=fileClient||!foreground||IsDestroyed)return false;
                Release();
                if(pause&&!await files!.PauseAllAsync()){note.Text="文件暂停未确认";return false;}
                if(current!=session||!foreground||files?.Busy==true)return false;
                if(stop&&!await StopForToolsAsync())return false;
                return current==session&&foreground&&!HasPlayback&&!audio.Checked&&!pluginVideoBusy&&files?.Busy!=true;
            }
            await display.ExecuteAsync(operation,w,h,operation=="status"?null:Prepare);
        }
    }
}
