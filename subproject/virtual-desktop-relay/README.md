# Virtual Desktop Relay

虚拟桌面设备目录、连接协调与可选中转子项目。公网部署提供设备授权、反向路由配对和内置 STUN/TURN。局域网远控仍可不使用本服务。

公网实例由 `as` 的 systemd 用户管理器托管。请先阅读[启动、健康检查与回滚](docs/usage/relay-systemd.md)，对应模板位于 [deploy/systemd/user](deploy/systemd/user/)。多账号与反代配置见[公网部署指南](docs/usage/public-relay-2fa.md)。

使用前阅读 [本地证书设备目录与内网 STUN](docs/usage/local-directory.md)；完整目标与边界见 [连接设计](docs/design/transport-aggregation.md) 和 [设备认证设计](docs/design/device-identity-and-authorization.md)。
