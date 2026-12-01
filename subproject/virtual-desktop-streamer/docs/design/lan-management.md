# 局域网 HTTP 管理

用户已确认先不使用 HTTPS，并允许局域网所有设备访问管理网页。当前监听由 `listen-address=0.0.0.0`、`port=38890` 指定，保留同端口本机访问；LAN 数据和管理操作仍要求令牌，真实同源回环延续免令牌规则。

HostConfig 新增 `allowLanHttp`，默认 false，不改变未配置部署的行为。明确开启后允许显式 RFC1918 IPv4 或新字段 `listen-address=0.0.0.0` 的 HTTP；新配置不直接接收 *、+、域名或公网 IP。旧 prefix 的限制及 HTTPS 兼容保留。全网卡模式内部使用 HTTP.sys 的 + 前缀，细节见 [地址端口拆分](listen-address.md)。配置只在启动时读取，不新增 HTTP 配置接口。

部署脚本增加监听地址及允许局域网 HTTP 参数，复用现有配置校验，备份 DLL/配置并保留令牌及其他插件。局域网模式自动创建针对目标 IP/端口的 Windows 入站规则（全网卡模式 LocalAddress=Any），RemoteAddress 为 LocalSubnet、所有网络配置文件生效。已有同名规则必须匹配，否则停止；失败仅撤销本次创建的规则并恢复旧文件。原 EXE 不修改。

验收覆盖配置边界、旧配置兼容、本机入口保留、Windows 实际启动与本地子网防火墙，以及从 192.168.1.39 直接访问页面/无令牌/错误令牌/正确令牌查询和浏览器登录刷新。局域网所有设备可建立连接，敏感操作继续认证；不增加 Linux 转发。

2026-11-26 已完成：构建和 74 项检查通过，原网页交互与 Windows Framework 实际插件域回归通过；实际 Windows 配置启用局域网 HTTP，两个入口均返回页面，防火墙实查为 TCP/38890、LocalAddress=192.168.1.101、RemoteAddress=LocalSubnet、Profile=Any。39 直接查询页面 200，无令牌及错误令牌 401，正确令牌查询 200；真实 Chromium 登录、运行状态、自动刷新和退出通过。模拟程序启动失败时恢复原文件并重新打开，重复部署保留配置与令牌通过。

Windows C 盘实测为零可用空间，曾导致 Framework 加载失败。仅清理本工程过期影子副本后仍不足，因此将本任务创建的原版 EXE 备份迁至 `D:\AASC-Tools\StreamerBackups\original-11b24b240a03420c814efef05b691f49\VirtualDesktop.Streamer.exe`，旧 C 盘备份文件路径保留符号链接。迁移前后 SHA-256 均为 `8412fb169f6fb2737e25a54838072dc024421232440b674bd4d130f3f5ed4a51`，当时释放约 25 MiB。备份目录其他文件和用户数据未修改。实际安装 EXE 保持原修改版哈希。

防火墙参数参考 [Microsoft New-NetFirewallRule](https://learn.microsoft.com/en-us/powershell/module/netsecurity/new-netfirewallrule)。

## DX12 Compute 后续进展（2026-12-01）

后续进展：DX12 Compute 第一阶段已实现，61真实GPU的颜色转换/整数变换全部通过CPU逐项对照，见 [独立原型设计与性能记录](dx12-compute-encoder.md)。前文“未实施”指选型时状态；完整H.264编码器仍未实现。
