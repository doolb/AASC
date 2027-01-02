# 会话显示伪代码

```text
声明 sessionDisplay 后提供查询、创建、改尺寸与结束。宽高为偶数 640..7680、480..4320
每个请求绑定唯一 id 与本次连接 → 只读回显的实际拓扑与目标，超时失效并要求重查，旧应答不覆盖新端
修改前 → 确认影响 → 复核授权、目标和所选尺寸 → 停视频、暂停文件并等待确认 → 再发命令
文件前 → 在同一确认中说明视频、排队和临时屏的影响 → 确认后分别等待释放 → 检查仍属同一连接才启动文件
原生端音画停止 → 先发停止与同步心跳，收到回执再释放本机播放；超时保留当前传输或副屏，不继续下一步
创建或改动的回执中若无唯一归属、模式未生效或目标被替换 → 标为未知并要求刷新；失败禁止盲目重发
退出 / 断线 → 清理本轮状态，等待宿主按本连接归属恢复，不修改常驻默认值
```

```text
远程 Display / 多显示器切换（Android 与 WPF 对齐）：
  办公 / 插件会话（UnifiedActivity.Display / NativeVideoWindow.Display）：
    解析 session.ready 与 desktop.displays 中的 x11Display/x11Displays 与 monitor/screens
    仅当 x11Displays.Length > 0 或 screens.Length > 1 时显示切换面板
    切换前先通过 StopForToolsAsync 确认停流 → 发送 config.set (scope: "desktop.x11Display" | "desktop.monitor", target)
    收到 desktop.displays / config.current 后刷新选项，若切换前正在播放则自动重开画面
  原协议直连 / 公网聚合会话（DirectSession / DirectRemoteSession / MainActivity / NativeVideoWindow）：
    读取 SharedStreamerSettings.CanSwitchMonitor，暴露 SwitchMonitor() 在 NetMessagingClient 上发送 MessageType.SwitchMonitor + ForceKeyFrame
    Windows 多屏宿主与 LinuxUnifiedHost 均原生响应 SwitchMonitor 轮切屏幕/会话
    同时监听辅助插件 auxPlugin 的 session.ready / desktop.displays / config.current，Linux 宿主支持按名称热切 X11 DISPLAY 不断连
```
