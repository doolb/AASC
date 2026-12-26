# 使用说明

## 双栈测试与使用范围

设备目录可以报告合法 ULA 和 IPv4，目录展示不授予控制权限。可在隔离环境执行 `npm run test:directory:ipv6` 与 `npm run test:ipv6:original`。

- [本地证书设备目录与内网 STUN](usage/local-directory.md)

## 原协议授权中转试验

在隔离网络内为已启用反向信令的 Relay 配置 --turn-url "turn:10.254.0.1:3479?transport=udp" --turn-secret-file /受保护的路径/turn.key。仅双方均允许时使用，专用 REST 共享密钥为 32–256 位字母、数字、下划线或连字符，Unix 文件仅属主可读写。若同一地址端口也开放 TURN/TCP 才加 --turn-tcp-fallback enabled，也可仅配置 transport=tcp。单端限领一次，有效期 1 小时。独立 coturn 必须按内网测试范围设置配额、带宽和对端地址限制。凭证到期前不能单靠断开反向信令吊销。不要将本测试配置发布到公网。

### 长测

在隔离实验机准备 coturn 和 Release 的 BrowserMedia，按需为 `npm run test:udp:original-turn` 或 `npm run test:tcp:original-turn` 追加 `-- --duration 3900`。仅在本机新建的两侧 NAT 内持续做四路随机回声，每 60 秒记录进程资源与字节。0 秒走短测，上限 7200 秒。若临时 TURN 服务不在 PATH，可用 AASC_TURNSERVER 指定它的可执行路径。

### 签发密钥轮换

管理员先将原协议网关的 relayGrantPublicKeyFile 原子替换为包含旧、新两把 RSA 公钥的 PEM，再替换 Relay 的 --grant-key，确认新签名已被接受后移除旧公钥。每个文件使用独立受限普通文件，Linux 下 TLS、签名和 TURN 私钥文件仅限所有者读取。不可共用 TLS 与签名密钥。重复公钥、损坏文件或缺失均会拒绝后续验证或签发。TLS 监听证书不随签名密钥轮换，设备换证走既有登记流程。中转密钥须与服务端协调切换；删除本地文件无法强制回收现有分配。

建议对真实受控测试启用 relayWatchFile。隔离测试中直接连接的撤权监听耗时 8 ms，兼容签名续验耗时 14218 ms。这是单次测试结果。兼容模式在续验或短期授权到期前仍有延迟。

长测中断时核对最后一次续验与失败阶段。用户取消、目录超时、信令断开和数据通道结束分别记账，不重复消费同一挑战。不得将日志中的字节数作为整轮成功依据。

## ADB 真机聚合自测

从 `virtual-desktop-relay` 运行 `npm run test:android:original -- --check`，仅在独立网络及进程空间检查本轮证书、目录、隔离插件和反向代理。需 Linux 命名空间、Python 3.11+、Node、.NET、openssl、ip 及已构建的 BrowserMedia。测试中转时另指定 `AASC_TURNSERVER` 对应的 coturn 程序。在同一命令加环境变量 `VD_PHONE_TURN=udp` 验证手动中转和恢复直达，`VD_PHONE_TURN=tcp` 验证仅本轮丢弃 UDP 后回退，未指定时核对直接与反向信令。

真机只用于当前获准且空闲的专用设备和内网测试机。先装独立 `validation` 包，令 `VD_IDLE_PHONE` 等于已授权 ADB 序列号，将末尾 `--check` 换为该序列号。内屏已熄灭时还要有本次点亮许可，`VD_WAKE_AUTHORIZED` 须与序列号相同。仅私网测试入口临时放行这台设备，使用本轮随机端口、认证和回声。普通包无测试入口。脚本不修改实际设备网络，不需要原厂密码。

### 限时配对

管理员使用原有 `device.permission.set` 消息，`allowed` 为 true 时可选 `expiresAt`，用 UTC Unix 秒整数表示未来的截止。等级沿用 `directory` 或 `original.control`。修改已有配对时省略截止会保留原时限。已过期条目需明确设置新的未来时间。若要恢复为长期授权，先撤销原配对，再重新授予。授权列表保留历史截止供核对，控制端不会看到已过期宿主。

含限时配对的目录写为 v3，旧服务不能直接加载。新授权到期后停止签发和监听。尚未到期就手动撤销时，未启用独立监听的活动网关只能在下次签名续验察觉。现存中转分配仍遵循 TURN 服务本身的回收策略。

已建立的原协议聚合出现 ICE 暂失时，先保留原通道等待恢复。此时输入及画面可能停顿。底层确认失败、信令结束或授权失效后关闭会话，核对网络和权限后再手动连接。此等待不延长授权。

## 公网 Relay 进程守护

`deploy/systemd/` 适用于服务用户 as 和目录 /home/as/vd-relay-service，沿用已有前台启动器 start-public.sh。模板不会创建证书、账号或密钥。当前公网实例仍是手工会话进程，旧程序的健康路径为 404，不能对旧程序直接启用健康定时器。

1. 在获授权的维护窗口备份目录状态，准备新版服务和已有启动器。检查服务用户可读写原数据目录，确认 node、curl 和启动依赖在 systemd 环境中可用。
2. 运行 `systemd-analyze verify deploy/systemd/vd-relay*`，将四个单元按原名安装到 /etc/systemd/system 后执行 `systemctl daemon-reload`。仅在确认原服务已正常退出后启动新进程，避免重复占用同一端口。
3. 执行 `systemctl enable --now vd-relay.service`。用 `curl --noproxy '*' -fsS http://127.0.0.1:38970/vd-relay/healthz` 检查 HTTP 200 和 JSON 布尔值 ok。确认控制端和宿主能重连后再执行 `systemctl enable --now vd-relay-health.timer`。
4. 检查 `systemctl is-enabled vd-relay.service vd-relay-health.timer` 和定时器下一次触发时间。进程退出由 Restart=always 恢复。健康检查每分钟一次，失败重试两次，恢复单元只重启仍在运行的服务，十分钟最多触发两次。维护时先停用定时器。
5. 首次吊销会生成 v6 目录。旧服务不识别 v6，不应回退到丢失吊销记录的备份。回滚需使用兼容此格式的程序。操作前使用隔离设备验证权限和重连。
