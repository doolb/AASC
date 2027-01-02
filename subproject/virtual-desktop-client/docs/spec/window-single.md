# 单窗口显示（RemoteApp 模式）· WPF 客户端伪代码

```text
SingleWindowGeometry:
    ClampCrop(x, y, w, h, desktopW, desktopH) -> CropRect?
    ScaleCropToFrame(desktopCrop, desktopW, desktopH, frameW, frameH) -> CropRect?
    MapClientToDesktop(px, py, clientW, clientH, crop, desktopW, desktopH, clamp) -> (bool ok, normX, normY)
    ClampResize(width, height, desktopW, desktopH) -> (w, h)
    FitLocalWindowSize(remotePhysW, remotePhysH, dpiX, dpiY, workW, workH, pixelExact) -> (double dipW, double dipH)
    AnchorExpandedWindow(curLeft, curTop, prevUnion, prevMain, nextUnion, nextMain, dpiX, dpiY, work) -> (double left, double top)
    IsRemoteTitleBarDragZone(px, py, clientW, clientH, crop) -> bool

on D3D11VideoPresenter.Present(sample, layout, request, ..., crop, cropDesktopW, cropDesktopH):
    if crop != null:
        frameCrop = SingleWindowGeometry.ScaleCropToFrame(crop, cropDesktopW, cropDesktopH, layout.Width, layout.Height)
        sourceRegion = RawRect(layout.Left + frameCrop.X, layout.Top + frameCrop.Y, layout.Left + frameCrop.Right, layout.Top + frameCrop.Bottom)
        viewport = VideoViewport.Fit(width, height, frameCrop.Width, frameCrop.Height)
        // GPU 硬件零拷贝裁切（绕过整屏 LS1 尺寸路径）
        VideoProcessorBlt(sourceRegion -> viewport)

on NativeVideoWindow (SingleWindowMode == true, Office / Direct Original / Plugin Video):
    TaskbarPrefix = TaskbarEntry.FormatPrefix(activePublicHost ?? ready.hostName) // "[<首字>] "，缺省 "[远程] "
    on SingleWindowToggle checked:
        fusion.SingleWindowMode = true
        if !fusion.SelectForegroundForSingleWindow():
            // 优先匹配 active == true 的当前前台窗口，兼容旧宿主回退首个未最小化窗口；
            // 若清单尚未首达则记录 pendingForegroundSingle，首份清单到达时自动切入小窗。
            wait for first ApplyList -> auto SelectForegroundForSingleWindow()
    on TaskbarEntry selected(targetId):
        prepareMainPlayerToFront()
        // 原位锚定顺序：先恢复上一个被隐藏的占位入口（稳住旧槽位），再将主窗口切入新目标组并合并到新槽位，最后隐藏新目标重复占位
        if prevSuppressed != null && prevSuppressed != targetId:
            fusion.SuppressActiveEntry(null)
        activeSingleTarget = targetId
        appId = "Aasc.VirtualDesktop.Remote." + (group != null ? "G" + group : "W" + targetId)
        if bounds valid:
            playback.SetOfficeCrop(bounds, desktopW, desktopH)
            EnterSingleSmallWindowIfNeeded(bounds, mainBounds, title, icon)
        refreshed = SyncNativeWindowIdentity(TaskbarPrefix + title, icon, appId) // TaskbarIdentity.Apply + ITaskbarList.DeleteTab/AddTab/ActivateTab
        fusion.SuppressActiveEntry(refreshed ? targetId : null) // 仅在主窗口任务栏图标刷新成功后收起重复占位入口
        send window.activate { target = targetId, noMaximize = true }
    on window.updated / window.current / window.activated / window.resized(targetId, bounds, mainBounds, desktopW, desktopH, minimized, title):
        if targetId == activeSingleTarget:
            if minimized && !wasRemoteMinimized && SingleWindowSmallActive && WindowState != Minimized:
                WindowState = Minimized
            playback.SetOfficeCrop(minimized ? null : bounds, desktopW, desktopH)
            if !minimized && bounds valid && !movingSmallWindow:
                EnterSingleSmallWindowIfNeeded(bounds, mainBounds, title, icon)
                SyncLocalSmallWindowToRemote(bounds, mainBounds) // 若仅弹窗外扩/收起则按 AnchorExpandedWindow 补偿 Left/Top
            SyncNativeWindowIdentity(title, icon)
    on local WindowState changed (Minimized -> Normal) in SingleWindowSmallActive:
        if singleRemoteMinimized && activeSingleTarget != null:
            fusion.RestoreSingleWindow(activeSingleTarget) // 补发 window.activate(noMaximize: true)
    on window.cursor(targetId, cursorId):
        if SingleWindowSmallActive && activeSingleTarget == targetId:
            video.SetRemoteCursor(cursorId) // WM_SETCURSOR 应用对应系统标准 IDC_* 光标
    on window.moveStart(targetId) [when host declares windowMove == true]:
        if SingleWindowSmallActive && activeSingleTarget == targetId && !movingSmallWindow && IsLocalLeftButtonPressed:
            left = false; Button(1, false)
            Dispatcher.BeginInvoke(BeginTitleBarDragMove)
    on SmallWindowHook(WM_SYSCOMMAND):
        // 系统菜单（Alt+Space / 任务栏右键）支持：返回控制中心 (F11)、切换置顶 (Ctrl+Shift+T)、恢复整屏
    on window removed (targetId == activeSingleTarget) while SingleWindowMode == true:
        // 方案 B：关闭当前远程窗口后保持小窗模式并最小化隐藏本机小窗（绝不展开整屏），
        // 清理已关闭目标的裁剪与任务栏分组，等用户点击任务栏其他远程应用图标时立即弹出。
        clear crop, cursor, pending drag, and ClearSingleWindowTaskbarIdentity()
        if SingleWindowSmallActive && WindowState != Minimized:
            WindowState = Minimized
    on exit SingleWindowMode / StopFusion / StopPlayback:
        fusion.SuppressActiveTaskbarEntry(null) // 恢复任务栏占位入口
        video.SetRemoteCursor(0) // 恢复默认箭头
        activeSingleTarget = null
        clear pendingTitleDrag
        playback?.SetOfficeCrop(null)
        if clearHostCrop: send window.crop { target = null }
        if singleEnteredSmallWindow && SmallWindow:
            RestoreWindow()
```

[设计](../design/window-single.md) · [任务](../task/20261230_1940_单窗口独立显示.md)
