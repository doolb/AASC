# 授权会话本地地址伪代码

```text
插件认证并完成会话准入
    保持现有挑战、凭据验证、会话权限和拒绝路径
    若协议为 v2 且通过 relay.grant 授权桌面媒体，且非协助
        取普通插件监听端口和本机私网接口，排除回环、未分配地址和不明确选择
        地址有效且端口有效时把可选 lanAddress 与 lanPort 附加到 session.ready
    其他情况省略字段，旧控制端忽略新字段
网络查询异常时继续发送原始能力，不影响已有连接
```

[设计](../design/lan-device-hint.md) · [实机验收](../self-test.md#devices-yuv)
