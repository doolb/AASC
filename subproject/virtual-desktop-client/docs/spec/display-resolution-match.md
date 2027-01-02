# 远程虚拟分辨率匹配本机当前屏幕 · WPF 客户端伪代码

```text
LocalDisplayProbe.ReadForWindow(hwnd) -> (int physW, int physH, int hz):
    monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST)
    GetMonitorInfoW(monitor, ref MONITORINFOEX)
    EnumDisplaySettingsExW(mi.DeviceName, ENUM_CURRENT_SETTINGS, ref DEVMODE, 0)
    return (dmPelsWidth & ~1, dmPelsHeight & ~1, dmDisplayFrequency)

on NativeVideoWindow.Display:
    BindDisplayResolution(readyCapabilities):
        displayResolutionAvailable = Capability(ready, "displayResolution")
        if session is PluginRemoteSession { IsPublicOffice: true, PublicOfficeExtended: false }:
            show panel with notice "宿主机公网办公网关版本较旧，更新宿主后可使用" and disable buttons (do NOT auto-send display.resolution.status)
            return
        show/hide "远程分辨率 · 匹配本机屏幕" panel
        if displayResolutionAvailable:
            refresh local screen info and send display.resolution.status
            if autoMatchLocalScreen && !autoMatchedThisSession:
                autoMatchedThisSession = true
                MatchLocalScreenResolutionAsync()

    SendDisplayControlAsync(payload):
        if session?.Direct == true: send via auxPlugin
        else: send via session

    on Click "匹配本机当前屏幕":
        (w, h, hz) = LocalDisplayProbe.ReadForWindow(windowHandle)
        send { type: "display.resolution.match", id: "vd-res-...", width: w, height: h, data: "nearest" }

    on Click "恢复远程原分辨率":
        send { type: "display.resolution.restore", id: "vd-res-..." }

    on Receive display.resolution.current / operation.error (id starts with "vd-res-"):
        update remote actual resolution, source ("主屏" / "虚拟屏"), exactness, and enable/disable Restore button
```

[设计](../design/display-resolution-match.md) · [任务](../task/20261231_0940_远程虚拟分辨率匹配本机屏幕.md)

## 远程 X11 Display / 多屏动态切换（WPF）

```text
METHOD BindRemoteDisplaySwitcher(payload):
  IF payload contains x11Displays (count >= 1) OR screens (count > 1):
    Populate remoteX11DisplayCombo (":0 · W×H", ":1 · W×H") and remoteMonitorCombo
    Show remoteDisplaySwitchPanel
  ELSE:
    Hide remoteDisplaySwitchPanel

METHOD BindRemoteDisplaySwitcher(payload):
  IF closing OR disconnecting OR payload is not Object -> hide panel
  IF session.Direct AND NOT auxPluginReady -> hide panel
  Populate x11Displays and screens combos; allow switching via plugin OR auxPlugin (Original Protocol)

METHOD SwitchRemoteDisplayAsync(scope, combo):
  IF session.Direct:
    Require auxPluginReady AND auxPlugin != null
    Send config.set { id="vd-disp-<guid>", scope, target=selectedTag } via auxPlugin (keep direct video alive; host hot-reloads FFmpeg & FormatChanged)
  ELSE:
    wasPlaying := (playback != null OR mediaPending)
    IF wasPlaying: await StopForToolsAsync(session)
    Send config.set { id="vd-disp-<guid>", scope, target=selectedTag }

ON Message:
  CASE "desktop.displays":
    BindRemoteDisplaySwitcher(message)
    IF displayResolutionAvailable: QueryRemoteResolutionStatusAsync()
  CASE "config.current" (id == pendingDisplaySwitchId):
    IF wasPlaying (non-direct): RestartVideoAfterDisplaySwitchAsync()
  CASE "operation.error" (id == pendingDisplaySwitchId):
    Show friendly Chinese error notice
```
