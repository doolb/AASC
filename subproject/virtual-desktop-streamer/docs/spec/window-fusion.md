# Windows 任务栏融合模式 · 宿主伪代码

对应 [设计](../design/window-fusion.md)。代码位于 plugins/RemoteGamepad。

```text
RemoteGamepadPlugin.HandleAsync 完成认证及协助授权
  在协议 2 会话中确认平台、桌面与宿主输入能力，按每条连接的授权建立独立 WindowCatalog
  只有音频而没有输入能力的宿主不通告该能力，且拒绝窗口查询，不读取任何标题
  将 windowSwitch 能力随 session.ready 返回
  收到 window.list、window.activate 或 window.release 时
    经 RemoteAccessPolicy.Allows 和当前授权复核，再分派给本连接的 WindowCatalog
    检查请求 ID、目标格式、操作间隔和输入桌面
    只向发起的 WebSocket 回传带 id 的 RemoteReply，失败返回 operation.error

WindowCatalog 列表请求
  通过 WindowsAppWindows 或宿主提供的 X11 后端列出当前桌面的普通顶层窗口，清单最多 64 项
  按窗口句柄、线程、进程和类核对前一次记录
  对新身份生成随机标识，移除已消失或已变更的身份
  标题做长度与控制字符限制，图标有大小上限，获取失败使用客户端默认图标
  按快照版本决定是否回传清单，图标只在首次和新增时发送 24 × 24 Pbgra32
  首次枚举新窗口时检查本轮耗时，超过 90 毫秒不再请求更多图标
  WM_GETICON 设置 12 毫秒等待上限，失败时再尝试类图标，复制后仅释放自己的资源
  列表间隔至少 400 毫秒，切换间隔至少 100 毫秒，列表超过 15 秒未刷新则标识失效

WindowCatalog 激活请求
  只从当前会话已发布且尚未失效的记录解析 target
  重新核对目标是否符合枚举条件、身份是否一致、当前授权是否仍有效
  目标被禁用时找到最近活动的可见模态框，按 GW_OWNER 最多回溯八层
  仅允许与目标同进程且确实由目标拥有的对话框，不使用标题或当前焦点猜测归属
  普通目标则尝试还原及最大化
  可调整大小且未最大化的普通窗口发 SW_MAXIMIZE，最小化的固定窗口发 SW_RESTORE
  已经最大化或固定大小的后台窗口用 SetWindowPos 请求放到普通窗口顶端
  保留当前位置、大小与非置顶状态，异步交给目标线程处理，只发出一次前台请求
  请求前台并限时检查实际前台归属，确认后回传 window.activated
  不能聚焦、窗口已消失、非默认桌面、无权限时分别返回错误
收到 window.release 清空当前连接的映射、版本和图标，回复 window.released
连接释放时丢弃所有映射和图标，不执行远端关闭操作

WindowFusionSmoke 仅在隔离测试中调用内部窗口后端
  过滤到本次子进程的测试窗口，覆盖枚举、图标、激活及关闭后拒绝过期标识
  双桌面方式把测试应用和播放器分到两个隔离桌面，用仅回环的临时测试连接传递消息
  不向测试请求方输出 HWND、进程标识或其他应用信息，只回传被测应用的前台、大小和可见性
  在验证结束后退出测试子进程，不遍历或操纵生产应用的控制接口
```

## 插件融合覆盖 X11 和办公会话

```text
on authenticated(protocol, access):
  office = protocol 为 2 且有 media 且当前路径及平台支持办公
  windows = 协议为 2 且具备输入能力及 media + input + apps 且窗口后端可用
  只给本次会话发送实际能力
on office.start:
  租用同一媒体资源，按平台选择采集器
  每轮检查授权和桌面，复用 OfficeEncoder、OfficeWire、确认和节流
on window.request:
  复核权限和会话，复用 WindowCatalog 和独立的请求标识
  只向发起者发送清单或结果，过期或断开后作废
on public.office:
  保留设备凭证、短期授权及现有加密传输，限制允许的控制消息
```

```text
on window.current:
  将 256 KiB 公网控制帧的空间优先留给窗口标识和标题
  按 Base64 实际斜杠转义成本计入图标，超预算时用本机默认图标
  保留所有符合条件的窗口和未变更时的短回执
```

```text
on session.ready:
  仅授权连接询问可选平台探针，探针失败不影响办公画面和输入
  Windows 继续沿用无参构造的交互桌面判断
```

```text
on window.list:
  用同一单调时钟统计每轮 90 毫秒预算
  若某个窗口因时间不足尚未尝试提取图标，先返回有效标题和标识，下次同步再提取
  补到图标后递增清单版本，只附带新图标，不更换标识，不重试实际缺失的图标
```
