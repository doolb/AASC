# 单窗口独立显示（RemoteApp 模式）· 宿主插件伪代码

```text
ready.windowSingle = windows != null && windows.CanSingleWindow
ready.windowMove = ready.windowSingle && windows.CanWindowMove
ready.hostName = Environment.MachineName (trimmed, sanitized, <= 64 chars)

on WindowsAppWindows.List():
    foreground = GetForegroundWindow()
    collect top-level eligible windows via EnumWindows
    for each window:
        read process creation time via OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION) + GetProcessTimes
        mark active = (window == foreground || OwnedBy(foreground, window))
    sort ascending by (processCreationTime, firstSeenIndex) so window.list matches remote Windows taskbar left-to-right order (same-process windows adjacent) instead of Z-order

on WindowCatalog.ExecuteAsync(request):
    require valid wf- id, authorized(), HasWindowSwitch
    switch request.Type:
        case "window.list":
            populate id, title, icon, group (per-session opaque 16-hex key per DesktopWindow.Process), active (bool foreground), and optional (x, y, width, height, mainX/Y/W/H, minimized), desktopWidth, desktopHeight
            // preserve first-seen stable sort order (process creation time + discovery sequence) across refreshes
        case "window.activate":
            entry = findKnown(request.Target)
            (max, bounds) = single != null
                ? single.ActivateWindowAsync(entry.Window, request.NoMaximize, authorized, token)
                : (platform.ActivateAsync(entry.Window, authorized, token), null)
            if request.NoMaximize:
                focusedCropWindow = entry.Window
            reply window.activated { maximized = max, windowBounds = bounds }
        case "window.resize":
            require single != null && validId(request.Target) && rateLimit(100ms)
            entry = findKnown(request.Target)
            bounds = single.ResizeAsync(entry.Window, request.Width, request.Height, authorized, token)
            reply window.resized { windowBounds = bounds }
        case "window.crop":
            if request.Target == null:
                focusedCropWindow = null
                reply window.cropped { windowBounds = null }
            else:
                entry = findKnown(request.Target)
                focusedCropWindow = entry.Window
                reply window.cropped { windowBounds = single?.Bounds(entry.Window) }
        case "window.release":
            focusedCropWindow = null
            Reset()

on OfficeStream.ReadCrop():
    if focusedCropWindow == null: return null
    bounds = windowCatalog.ReadFocusedCrop()
    return bounds == null || bounds.Minimized ? null : expandWithMargin(bounds, 16)

on OfficeEncoder.Encode(frame, now, token, pressure, crop):
    if reset || crop == null:
        encode all changed/due regions
        previous = frame
    else:
        for each region:
            if !intersects(region, crop):
                mark skippedRegion = true
                continue
            encode region and copy into syncedBaseline
        // 仅将本轮实际发出的区域合入基线，跳过区域保持旧像素，
        // 窗口移动或退出单窗口时自动补齐差异。
        previous = skippedAny ? syncedBaselineFrame : frame
```

[设计](../design/window-single.md) · [任务](../task/20261230_1940_单窗口独立显示.md)
