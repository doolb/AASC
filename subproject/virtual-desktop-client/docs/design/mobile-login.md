# 手机连接令牌

用户确认采用插件的固定令牌方式。机主在手机的「主动共享给 VD」页面设置自己的连接令牌，保留到更换或清除为止。WPF 和 Android 接收端只填私网地址、端口和令牌。选择 Android 手机默认使用自带网关，连接按钮自动查目标、取屏幕并以仅观看打开首个可用屏幕。想改用 DeX、控制或双屏预览可以先读取屏幕。只读共享使用相同登录流程。独立网关、VNC、RDP 和旧插件的权限不变。

## 身份和生命周期

- 与插件的 HostAuthenticationSettings 一致，令牌是非空字符串。逐字保留 UTF-8 的大小写、中文、首尾空格及长值。空值不开放连接。沿用协议 2 的 session.authenticate 和 session.ready，手机使用认证成功后的原手机数据协议。手机和电脑宿主分别设置，均无内置默认令牌。手机无须开放插件管理服务。
- 手机上只留令牌的 SHA-256 摘要。用 Android Keystore 中不可导出的密钥和 AES-GCM 保护后原子写入应用私有不备份目录。令牌不可回显。机主可在停止共享后更改或清除。WPF 与 Android 接收端仅在会话内使用令牌，读取目标与屏幕合并为一次。取消、修改目标、退出和重新连接必须重新认证。收藏没有令牌、其摘要或重新登录的凭据。
- 先使用双向 TLS 交换设备证书，证书有效期和私钥持有仍要检查。首次接触通过现有 Bouncy Castle 的 J-PAKE 和双方密钥确认来自动核对证书，把角色、线路和双方证书摘要绑定到参与者标识。双方均确认后才允许在加密通道中发送插件登录消息，避免把固定令牌交给填错的地址或未验证的自签名证书。后续连接只认这一对已验证的设备证书，仍检查令牌。每轮只允许一个通过认证的接收端，认证出错不开始采集，多次失败有退避。新旧版本不相互降级。
- 本地 ADB 调试公钥与 VD 登录独立。手机主动启动，系统授权必须由本人确认。保留本机可见的停止入口、仅观看默认、分屏权限和锁屏结束。设备目录、通知和诊断信息不得出现任何令牌材料。

依据包括[既有插件设置代码](../../../virtual-desktop-streamer/src/Plugin.Host/HostAuthenticationSettings.cs)、[既有插件会话](../../src/Shared/PluginSessionClient.cs)、[Android Keystore](https://developer.android.com/privacy-and-security/keystore)、[RFC 8236](https://www.rfc-editor.org/rfc/rfc8236.html) 和 [Bouncy Castle 的参与者接口](https://github.com/bcgit/bc-csharp/blob/release-2.7.0/crypto/src/crypto/agreement/jpake/JPakeParticipant.cs)。

查屏和切屏为同一接收端保留两分钟，之后原接收端仍可连接，其他接收端需从头证明并校验令牌。该保留期不限制等待和观看时间。普通断开或掉线后立即释放接收端绑定，继续等待新的令牌登录。

## WPF 手机连接

WPF 的手机连接使用客户端已有的 Bouncy Castle TLS。连接页只在内存中持有临时证书，允许同一接收端查询、观看和切屏，避免把电脑原有的长期设备证书发给未验证的手机。每次都完成新的双向 TLS 握手，两端继续执行同一线路校验、首次口令证明和插件令牌登录。原生 Windows 与兼容环境走同一路径。手机服务、Android 接收端、电脑插件、RDP、VNC 和独立转发网关保留各自的 TLS 实现。

旧版接收路径依赖系统 Schannel 的客户端证书请求和禁止会话恢复能力。在隔离 Wine 环境中前者返回空客户端证书，后者返回不支持。两种失败都在发送令牌前中止。可参阅 [.NET 10 的 Schannel 调用](https://github.com/dotnet/runtime/blob/v10.0.0/src/libraries/System.Net.Security/src/System/Net/Security/SslStreamPal.Windows.cs)、[Bouncy Castle TLS 客户端](https://github.com/bcgit/bc-csharp/blob/release-2.7.0/crypto/src/tls/DefaultTlsClient.cs)和[客户端证书接口](https://github.com/bcgit/bc-csharp/blob/release-2.7.0/crypto/src/tls/TlsAuthentication.cs)。

### 显示验证范围

用 `tests/NativeRenderSmoke` 独立复现 WPF 的 Direct3D 11 显示路径，使用与专用测试页相同的可见分辨率。保留已有的桌面尺寸、填充行和显存样本。只发送自绘图案，无须连接手机或打开共享。传输、解码、窗口呈现分开记录，避免把收到第一帧视为已经呈现。
