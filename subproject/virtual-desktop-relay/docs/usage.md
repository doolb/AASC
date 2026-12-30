# 使用说明

## 同账号设备的初始权限

新控制端或新宿主完成配对后，同一账号下的新设备对默认允许原协议控制和 17 项插件权限，包含应用、文件读写、端口转发、电源和工作站锁定。只批准你信任的设备。管理员可以在权限管理中单独缩小范围、设置期限或撤权。客户端需要重新连接才能使用新授权。宿主还必须支持相应能力，TURN 中转仍受管理员和双方策略限制。

已登记设备重连不会重授已撤销的权限。不同账号、未登记设备和临时协助均不享有自动扩权。局域网的原协议账号与插件凭据单独校验。

如需复核旧版默认权限，在受保护的目录内使用只读快照和目标宿主证书指纹文件运行以下命令。输出只包含数量。不传输出路径时，原文件保持不变。

```sh
npm run permissions:migrate -- --directory "$SNAPSHOT" --host-file "$HOST_FINGERPRINT_FILE"
```

先逐项核对账号归属和变更数。历史数据不记录授权来源，手动设置成完全相同七项且顺序一致的授权无法区分。添加 `--output "$CANDIDATE" --expected "$COUNT"` 只会排他创建新的候选文件。由管理员停写、复核最新数据、备份并原子切换，重启后检查健康状态和预检结果。不要用较早的候选覆盖在线数据。

## 双栈测试与使用范围

设备目录可以报告合法 ULA 和 IPv4，目录展示不授予控制权限。可在隔离环境执行 `npm run test:directory:ipv6` 与 `npm run test:ipv6:original`。

- [本地证书设备目录与内网 STUN](usage/local-directory.md)

## 复现公网直达失败

从本目录执行 `npm run test:udp:original-retry`。加 `-- --blocked` 模拟持续受限，加 `-- --cancel` 验证中途取消。实验需要 Linux 用户和网络命名空间、ip、nft、Node、.NET 与 openssl。过程只使用临时身份，无需手机或线上 Relay。详见[自测步骤](self-test.md#直达重试与中转)。

要复现宿主比客户端先报告 ICE 失败，在 `npm run test:udp:original-retry` 或 `npm run test:tcp:original-turn` 后加 `-- --host-failed`。该选项在实验目录中使用 Bash 转接指定轮次的信令，最后一轮直接运行真实工作进程。TCP 中转实验还需 coturn，可通过 `AASC_TURNSERVER` 指定可执行文件。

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

`c.aasc.us` 已由 `as` 的 systemd 用户管理器托管。请使用 [用户级与系统级部署手册](usage/relay-systemd.md) 核对模板、启动器、UDP 443、定时健康检查和回滚。线上实例使用 `deploy/systemd/user/`，两套模板不得同时启用。

## Relay 管理员中转权限（2026-12-28）

只有启用的管理员账号所绑定的控制端能发起 TURN 中转。普通用户和未绑定账号的旧证书仍能按原授权使用直达。降级后，内置 TURN 在账号刷新时撤销分配。外置 TURN 的旧票据可能持续有效至过期。
