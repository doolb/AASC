# Windows 公网办公接入

手机已经接入同一套授权与传输。新版网关和插件的配套版本、调度及旧版兼容性见[办公滚动复用与流量控制](office-compression.md)。

在 BrowserMedia 的 OriginalTlsGateway 增加办公信令分支，与原协议并存。办公会话通过本机插件 v2 的挑战授权获得媒体和输入，禁止透传管理令牌。已有 net471 与 net10.0 RemoteGamepad 提供 OfficeStream，保留原宿主 EXE 和 SDK。用构建脚本统一生成两端 OfficeTransport 和第三方许可。

保持公网账号、设备证书、网关指纹、短期授权和在线撤权。二维码绑定只进行一次。请求方必须有 original.control、plugin.session 的 media 权限，键鼠、剪贴板和文件仍逐项校验。双方通过已有双向 TLS 信令交换本次连接的临时证书和 ICE 候选，按授权的控制端身份验签。敏感信息仅存内存，不写日志、命令行和发布目录。

传输进程采用 Pion ICE 和 quic-go，使用标准输入输出与本地 .NET 10 进程交换有界记录。直连只收集本机和 STUN 映射的 UDP 候选，协商选中的地址对承载 QUIC 及 TLS 1.3 双向认证。各自临时证书只信任本次协商的对端。直达失败且允许中转时才重新协商 TURN。认证失败、主机身份变化、权限不足或用户取消不触发回退。不存在本地端口转发规则，客户端无需另填插件令牌。

分离可靠控制、画面和大文件流，音频使用 Opus 和 QUIC 数据报，绝对鼠标移动可丢弃过期样本，按键和相对位移保持可靠。保留办公分块确认、无损补清、极致省流、均衡办公和无损高清。用户勾选或取消已有中转选项决定连接策略。状态须反映实际候选对，局域网直达不能统计成跨网打洞。

停止采集时取消排队的声音和办公画面。写入已经开始的消息必须完成本帧或达到发送时限，不能让单路媒体停止取消共享 WebSocket。收到撤权、宿主退出或断网时仍立即终止整个会话。

[实现伪代码](../spec/public-office.md) · [执行任务](../task/2026-12-29_公网办公直连.md)

## 实施结果

OriginalTlsGateway 发布办公能力版本 1，并附带向后兼容扩展标记 `officeExtended: true`。OfficeGateway 管理授权、ICE、会话撤销和资源回收，OfficeMessages 负责媒体与输入映射（白名单已放行 `window.resize`、`window.crop` 与 `display.resolution.status / match / restore`，仍由宿主插件按权限与会话锁逐条校验）。Windows 发行包内的 BrowserMedia 通过 OfficeTransport.targets 携带传输程序和许可。进程间记录由类型字节、四字节大端长度及载荷组成，各类型分别限制长度。

网关与 net471 插件已部署到 61 的数据目录。终端设备、网关和目录沿用现有绑定。原厂 EXE、SDK 和 Android 保持原样。[验收记录](../self-test.md#public-office)分别给出公网打洞、同机操作、生产插件和回退路径的测试范围。
