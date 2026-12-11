# Virtual Desktop Relay

虚拟桌面设备目录、连接协调与可选中转子项目。当前实现仅包含**内网证书设备目录、独立宿主上线代理和基础 STUN Binding**；统一宿主操作授权、远程协商和媒体中转尚未实现。局域网远控仍可不使用本服务。

使用前阅读 [本地证书设备目录与内网 STUN](docs/usage/local-directory.md)；完整目标与边界见 [连接设计](docs/design/transport-aggregation.md) 和 [设备认证设计](docs/design/device-identity-and-authorization.md)。
