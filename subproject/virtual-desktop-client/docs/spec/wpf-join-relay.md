# WPF 公网扫码会话伪代码

对应[设计](../design/wpf-join-relay.md)。客户端调用原有 HTTPS 接口。所有生产请求沿用现有 TLS 协商、系统代理与证书方法。

~~~text
PublicRelayJoin.CreateAsync(目录, 校验输入, 设备名, 取消标记)
    验证 wss 目录和可选路径前缀，规范化 ca 或显式的 SHA-256 指纹
    StartAsync 用外部取消标记建立 20 秒总时限，包括首次请求、DNS 和备用请求
    按给定目录和校验策略调用 CreateJoinRequestAsync，角色固定为 controller
    捕获握手提前中止
        要求地址等于 DefaultPublicRelayUrl 且证书策略为 ca
        要求 HttpRequestError 是 SecureConnectionError，内部为握手时 IO 中断或连接重置
        校验证书失败、取消、普通网络或业务错误原样抛出
        通过 TryResolveDefaultPublicRelayIpEndpointAsync 取得 IPv4 和预置证书指纹
        检查取消状态，无可用 IPv4 时保留原异常
        仅在此处重试一次，失败立即返回错误
    核对审批 URI 的角色、地址、申请编号及四位数字确认码
    二维码边长 21 至 177，行数和列数均等于边长，每格必须是 0 或 1
    返回由本次创建结果、实际目录、校验策略组成的会话

PublicRelayJoin.PollAsync(取消标记)
    使用会话目录与指纹，提交同一申请编号和轮询密钥
    返回 pending、approved 或过期状态，不重新创建申请

PublicRelayJoin.确认绑定(审批结果)
    要求有效的 approved、controller 和原申请对应的目录
    仅当域名服务返回 ca 时允许继续沿用用户给定的显式指纹
    其他指纹不一致均拒绝，实际绑定使用创建成功的证书策略
    返回核对后的 RelayBindUri，交给既有 BindWithUriAsync 执行一次

NativeVideoWindow.StartPublicJoinQrAsync()
    取消旧任务，保留本次取消源，禁用重复创建，显示正在申请
    等待创建成功，核对本次取消源仍有效后显示二维码和确认码
    每隔两秒等待同一会话的状态，返回后再核对取消源
    pending → 更新剩余时间
    approved → 校验绑定参数、停止轮询、执行 mTLS 绑定并刷新目录
    其他 → 终止并提示过期或失败
    本次任务仍有效时显示网络或超时错误，恢复按钮
    主动取消或被替换的任务静默退出，不修改新任务的状态
~~~

~~~text
arch0 自测
    检查域名直达、受控握手异常、DNS 结果、固定证书策略以及禁止切换的分支
    本机临时 Relay 和隔离身份 → 创建 → pending → 审批 → 绑定 → 列表
    可选公网探测 → 创建和轮询 → 保持未审批，到期自动失效
    空白 Wine 前缀，测试进程仅用回环 TLS 目录和临时指纹
        若指定测试字体，确认码也使用该字体，兼容 Wine 中缺少 Consolas、Segoe UI 的情况
        点击公网 → 自动创建 → 读取 WPF 位图尺寸和确认码长度 → 确认轮询更新倒计时
        重新生成后立即取消 → 创建新申请 → 检查旧任务没有隐藏图片或修改状态
        切回设备 → 检查轮询结束、二维码和确认码清空
        故意输入不匹配指纹 → 必须拒绝并允许重新申请
    package:native → 按 native-manifest.json 核对文件、大小和 SHA-256 → 打包复核
    另取空目录解压交付 ZIP，加入四个独立窗口测试入口文件，再次使用包内 WPF 和运行时执行窗口检查
~~~
