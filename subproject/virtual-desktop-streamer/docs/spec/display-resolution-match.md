# 远程虚拟分辨率匹配本机当前屏幕 · 宿主伪代码

```text
ready.displayResolution = protocol == 2 && access.Has("display") && WindowsResolutionBackend.Supported

WindowsDisplayResolutionBackend:
    EnumerateModes(device):
        cur = ReadRawMode(device, ENUM_CURRENT_SETTINGS, flags = 0)
        wantOrient = ReadOrientation(cur) // dmDisplayOrientation @ offset 84 (when DM_DISPLAYORIENTATION bit set)
        modes = scan EnumDisplaySettingsExW(device, i, EDS_ROTATEDMODE=0x4) keeping 32bpp && ReadOrientation == wantOrient
        if modes is empty:
            fallback scan with flags = 0 keeping 32bpp && (wantOrient == 0 || ReadOrientation == wantOrient)
        return deduplicated even modes in [640..7680] x [480..4320]

    ApplyDynamicMode(device, target):
        wantOrient = ReadOrientation(current)
        pick raw mode matching target.W/H && ReadOrientation == wantOrient (EDS_ROTATEDMODE first, then flags=0)
        require ChangeDisplaySettingsExW(device, raw, 0, CDS_TEST=2, 0) == 0
        require ChangeDisplaySettingsExW(device, raw, 0, CDS_DYNAMIC=0, 0) == 0
        verify current readback == target.W x target.H

    SetPrimaryDisplay(targetDevice):
        QueryDisplayConfig(QDC_ONLY_ACTIVE_PATHS) -> paths[72B] + modes[64B]
        locate SOURCE_MODE whose GET_SOURCE_NAME == targetDevice -> read (dx, dy)
        if dx == 0 && dy == 0 -> return true
        shift all SOURCE_MODE positions by (-dx, -dy) so targetDevice sits at (0, 0)
        SetDisplayConfig(paths, modes, SDC_APPLY | SDC_USE_SUPPLIED_DISPLAY_CONFIG | SDC_ALLOW_CHANGES) // 无 SDC_SAVE_TO_DATABASE，绝不写注册表
        verify TryReadPrimary().deviceName == targetDevice

DisplayResolutionControl (process-wide coordinator + per-connection DisplayResolutionSession):
    SelectBestMode(modes, current, targetW, targetH, allowNearest) -> (mode?, bool exact):
        if modes contains (targetW, targetH):
            return (pickRefreshClosestTo60(exactMatches), exact = true)
        if !allowNearest:
            return (null, false)
        // 仅选择比当前分辨率更接近目标的受支持模式，绝不反向降级
        better = modes where distance(m, target) < distance(current, target)
        sameAspect = better where |aspect(m) - aspect(target)| <= 0.03
        pick = minByDistance(sameAspect.Any() ? sameAspect : better)
        return (pick, exact = false)

    TryAddVirtualMonitorAsync(monitors, sessionDisplay, targetW, targetH, token):
        if sessionDisplay != null:
            added = monitors.ExecuteSessionAsync(sessionDisplay, monitor.session.add(targetW, targetH))
            if added.Error == null && sessionDisplay.Active -> return (mode = "session", state = added)
            if added.Error != "unsupported" -> return (mode = "none", state = added)
        // 兼容旧版宿主机 SDK：回退 monitor.add，遇 VirtualDesktop.Server 冷启动超时重试一次
        added = monitors.ExecuteAsync("monitor.add", null, targetW, targetH)
        if added.Error is transient WCF warmup timeout:
            await Delay(800ms)
            added = monitors.ExecuteAsync("monitor.add", null, targetW, targetH)
        if added.Error == null && has owned valid vendorMonitor -> return (mode = "legacy", state = added)
        return (mode = "none", state = added)

    ExecuteAsync(owner, request, monitors, sessionDisplay, token):
        validate id (non-empty) and authorization Has("display")
        switch request.Type:
            case "display.resolution.status":
                return current primary mode + owner active override status
            case "display.resolution.match":
                validate even width in [640..7680], height in [480..4320]
                if another session holds override -> error "display_busy"
                // 策略 A 第一步：当前主屏已匹配或支持精确分辨率
                (primaryDevice, current, modes) = backend.EnumeratePrimary()
                if current.W == targetW && current.H == targetH:
                    return current (source = promotedVirtualPrimary ? currentSource : "primary", exact = true)
                if exactMode on primary exists:
                    record originalPrimary if not yet recorded
                    backend.ApplyDynamicMode(primaryDevice, exactMode)
                    verify readback -> return actual (source = promotedVirtualPrimary ? currentSource : "primary", exact = true, active = true)
                // 策略 A 第二步：主屏不支持精确模式 -> 尝试原厂虚拟屏 (Root\vdvmd) 并动态设为主屏
                if monitors != null:
                    state = monitors.ExecuteAsync("monitor.status")
                    if existing valid vendorMonitor:
                        pick exact or nearest supported mode on vendorMonitor.Source
                        record originalPrimary (if unset) and originalVirtualMode (if unset & not created by us)
                        monitors.ExecuteAsync("monitor.mode", vendorMonitor.Target, mode.W, mode.H)
                        if backend.SetPrimaryDisplay(vendorMonitor.Source): promotedVirtualPrimary = true
                        return actual (source = createdByUs ? "virtual_session" : "virtual", exact, active = true)
                    else if hasExternalDisplay:
                        (addMode, added) = TryAddVirtualMonitorAsync(monitors, sessionDisplay, targetW, targetH)
                        if addMode != "none":
                            record originalPrimary (if unset)
                            track sessionVirtualCreated or legacyVirtualTarget
                            if backend.SetPrimaryDisplay(addedOut.Source): promotedVirtualPrimary = true
                            return actual (source = "virtual_session", exact = true, active = true)
                // 策略 A 第三步：虚拟屏不可用时，若主屏存在更接近目标的受支持模式则动态应用
                (nearest, _) = SelectBestMode(modes, current, targetW, targetH, allowNearest)
                if nearest != null:
                    record originalPrimary if not yet recorded
                    backend.ApplyDynamicMode(primaryDevice, nearest)
                    return actual (source = "primary", exact = false, active = true)
                return error "resolution_unsupported" (with primary current/max info)
            case "display.resolution.restore":
                return RestoreAsync(owner, monitors, sessionDisplay)

    RestoreAsync(owner, monitors, sessionDisplay):
        // 严格顺序：先切回原主屏 -> 再卸载本会话虚拟屏/恢复既有虚拟屏 -> 最后校正原主屏分辨率
        if promotedVirtualPrimary && originalPrimaryDevice != null:
            backend.SetPrimaryDisplay(originalPrimaryDevice)
        if sessionVirtualCreated && sessionDisplay?.Active == true:
            monitors.ReleaseSessionAsync(sessionDisplay)
        if legacyVirtualTarget != null && monitors != null:
            monitors.ExecuteAsync("monitor.remove", legacyVirtualTarget, 0, 0)
        if virtualTarget != null && originalVirtualW > 0 && monitors != null:
            monitors.ExecuteAsync("monitor.mode", virtualTarget, originalVirtualW, originalVirtualH)
        if originalPrimary.Valid && originalPrimaryDevice != null:
            backend.ApplyDynamicMode(originalPrimaryDevice, originalPrimary)
        clear owner override state
```

[设计](../design/display-resolution-match.md) · [任务](../task/20261231_0940_远程虚拟分辨率匹配本机屏幕.md)
