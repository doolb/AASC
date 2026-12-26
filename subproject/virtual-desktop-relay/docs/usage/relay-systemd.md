# 公网 Relay 的 systemd 部署与运维

当前 `c.aasc.us` 使用 **用户级** 方案。以 `as` 登录后执行 `systemctl --user`。服务在 `/home/as/vd-relay-service` 内运行，前台启动器为 `start-public.sh`。仅同步仓库模板或核对线上状态时，执行第一节即可。

## 1. 只读巡检

在运维机的 `subproject/virtual-desktop-relay` 目录运行以下命令。比较四个文件同名行的 SHA-256，不传输启动器、证书或数据目录。

~~~sh
(cd deploy/systemd/user && sha256sum vd-relay.service vd-relay-health.timer vd-relay-health.service vd-relay-recover.service)
ssh as@c.aasc.us 'cd ~/.config/systemd/user && sha256sum vd-relay.service vd-relay-health.timer vd-relay-health.service vd-relay-recover.service'
~~~

Windows PowerShell 可用 `Get-FileHash -Algorithm SHA256 -Path ./deploy/systemd/user/vd-relay*.service,./deploy/systemd/user/vd-relay*.timer` 计算本地摘要。以下命令在服务器的 `as` 会话中执行。

~~~sh
loginctl show-user as -p Linger
systemctl --user is-enabled vd-relay.service vd-relay-health.timer
systemctl --user show vd-relay.service vd-relay-health.timer vd-relay-health.service \
  -p Id -p ActiveState -p SubState -p Result -p MainPID -p NRestarts \
  -p LastTriggerUSec -p ExecMainStatus -p NeedDaemonReload -p FragmentPath -p DropInPaths
systemctl --user list-timers --all vd-relay-health.timer
journalctl --user -u vd-relay-health.service --no-pager -n 12
curl --noproxy '*' -fsS --max-time 4 -w ' HTTP %{http_code}\n' http://127.0.0.1:38970/vd-relay/healthz
ss -Hltn 'sport = :38970'
ss -Hlun 'sport = :443'
~~~

- 期望 `Linger=yes`、两个 `enabled`、主服务 `active/running`、定时器 `active/waiting`。确认实际加载路径和额外覆盖项，`NeedDaemonReload=no`。首次触发后检查 `LastTriggerUSec` 及日志中的成功记录。一次性检查完成后 `inactive/dead` 且 `Result=success`、`ExecMainStatus=0` 属于正常状态。
- 回环接口预期 HTTP 200 和 `{"ok":true}`。另从外部网络执行 `curl -fsS --max-time 6 -w ' HTTP %{http_code}\n' https://c.aasc.us/vd-relay/healthz` 验证反代。若域名 HTTPS 握手重置，分别核对反代和客户端已绑定的证书固定路径，不关闭证书验证。
- HTTPS 正常只说明 HTTP 服务有响应。还需用现有 WPF 的「刷新公网电脑」核对已授权宿主恢复公网就绪、最近活跃时间和网关身份。旧宿主可能不报版本。UDP 443 需单独做 STUN Binding 验证，监听存在不能证明跨网 ICE 或视频成功。
- 向他人提供诊断结果时只保留状态、计数和短设备 ID，勿导出进程完整参数、环境、目录、令牌或媒体内容。

## 2. 选择管理器并准备启动器

| 项目 | 用户级，线上方案 | 系统级，兼容入口 |
| --- | --- | --- |
| 源目录 | [deploy/systemd/user](../../deploy/systemd/user/) | [deploy/systemd](../../deploy/systemd/) 直属四个文件 |
| 安装位置 | `~/.config/systemd/user/` | `/etc/systemd/system/` |
| 运行身份 | `as` 的用户管理器 | 系统管理器指定 `User=as` |
| 自启 | [linger](https://manpages.debian.org/bookworm/systemd/loginctl.1.en.html) 和 `default.target` | `multi-user.target` |
| 恢复命令 | `systemctl --user --no-block try-restart` | `systemctl --no-block try-restart` |

**同一台机器只启用一套。** 两者使用同名服务和同一组端口。迁移前分别检查 `systemctl --user is-active vd-relay.service`、`systemctl is-active vd-relay.service` 和监听状态。安排维护窗口，先停用旧管理器的定时器和自启，再正常停止旧服务。手工进程只对已确认归属的 PID 发送 SIGTERM，等待 TCP 38970、UDP 443 均释放。切换会中断现有连接。

在已配置好 Relay 的服务器执行。仓库单元只管理进程，不生成启动器、账号、密钥或配置。首次部署请先阅读[公网参数与反代配置](public-relay-2fa.md)。把已核验的模板放在受控目录，以下命令使用 POSIX shell，从 Relay 子项目根目录运行。每步均须成功才可继续。

~~~sh
test "$(id -un)" = as
test -r /home/as/vd-relay-service/start-public.sh
/bin/sh -n /home/as/vd-relay-service/start-public.sh
(cd /home/as/vd-relay-service && node --version && node -p 'require("ws/package.json").version')
/usr/bin/curl --version
cat /proc/sys/net/ipv4/ip_unprivileged_port_start
systemd-run --user --wait --pipe --collect /bin/sh -c 'command -v node'
~~~

启动器应以 `exec node src/server.cjs …` 在前台运行，显式准备环境，不依赖交互式 shell。使用 Node ≥ 18.20、已安装的 `ws` 和支持 [`--retry-all-errors`](https://manpages.debian.org/bookworm/curl/curl.1.en.html) 的 curl。确保 `as` 能读所需文件、写数据目录，私有运行目录不在 Web 根目录内。若选用系统级模板，按系统服务环境确认 Node 路径，无需执行 `systemd-run --user`。

当 UDP 443 低于本机非特权端口起点时，核对启动器实际解析的 Node。线上 `/usr/sbin/getcap /usr/bin/node` 应显示 `cap_net_bind_service=ep`。升级或切换 Node 后重新检查。用户主服务不能照抄系统版的 `NoNewPrivileges=yes`，否则可能无法在执行 Node 时取得既有文件能力。若缺少能力，先由管理员评估，优先考虑只给服务授予所需能力的系统级方案。模板安装不会改动 Node 二进制、系统端口策略或用户权限。相关机制见 [systemd.exec](https://manpages.debian.org/bookworm/systemd/systemd.exec.5.en.html)。

## 3. 首次启用或维护窗口更换单元

先备份当前四个单元和应用版本，记录启用状态。已有定时器时先执行 `systemctl --user disable --now vd-relay-health.timer`，确认没有运行中的检查和排队的恢复任务。系统级方案使用相应的系统命令。更新已有主服务时，在窗口内先正常停止，避免旧进程仍在运行时只改磁盘文件。

### 用户级

以 `as` 运行。`enable-linger` 仅在需要跨登录自启且尚未启用时执行。若策略要求授权，应由管理员完成。

~~~sh
loginctl enable-linger as
loginctl show-user as -p Linger
systemd-analyze --user verify deploy/systemd/user/vd-relay*.service deploy/systemd/user/vd-relay*.timer
mkdir -p -m 700 "$HOME/.config/systemd/user"
install -m 600 deploy/systemd/user/vd-relay*.service deploy/systemd/user/vd-relay*.timer "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable --now vd-relay.service
~~~

**先验收主服务。** 执行第一节的回环、监听和客户端检查。健康路径为 404 的旧程序应先更新或回滚。通过后再启用定时器，等待首轮检查并复查第一节所有状态。

~~~sh
systemctl --user enable --now vd-relay-health.timer
systemctl --user list-timers --all vd-relay-health.timer
~~~

### 系统级

仅供选择系统管理器的机器使用。系统主服务明确用 `AmbientCapabilities` 和 `CapabilityBoundingSet` 限定 `CAP_NET_BIND_SERVICE`，保留 `NoNewPrivileges=yes`。以具备安装权限的身份运行以下命令，用户级服务必须已经停用。

~~~sh
systemd-analyze --system verify deploy/systemd/vd-relay*.service deploy/systemd/vd-relay*.timer
sudo install -m 644 deploy/systemd/vd-relay*.service deploy/systemd/vd-relay*.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now vd-relay.service
~~~

同样先确认健康路径、UDP 443 和宿主重连，再运行 `sudo systemctl enable --now vd-relay-health.timer`。后续巡检使用系统管理器，跳过 linger 检查。不要递归复制模板目录，也不要把 `.wants` 目录传给 verify。

## 4. 恢复、排障与回滚

- **进程退出**。`Restart=always` 等待 5 秒后重启，主服务 300 秒内限 6 次启动。手动停主服务会通过 `PartOf` 停止定时器。不能同时用 cron 或后台脚本拉起另一份 Relay。
- **健康检查失败**。[定时器](https://manpages.debian.org/bookworm/systemd/systemd.timer.5.en.html)首次约 60 秒触发，随后按上次激活时间每 60 秒检查，精度 5 秒。定时器不依赖主服务先启动，避免与 `timers.target`、`basic.target` 成环。检查服务用 [After 和 Requisite](https://manpages.debian.org/bookworm/systemd/systemd.unit.5.en.html) 要求主服务已在运行。回环请求禁用代理，单次 4 秒，curl 错误最多重试 2 次，间隔 2 秒。HTTP 200 但正文不匹配时由 shell 直接判失败。检查单元总时限 25 秒。
- **自动恢复**。失败触发 `vd-relay-recover.service`，调用同一管理器的 [try-restart](https://manpages.debian.org/bookworm/systemd/systemctl.1.en.html)，只重启仍在运行的服务。恢复单元 600 秒内最多启动 2 次。手动启动检查单元同样可能引发恢复，日常无副作用探测请直接用 curl。
- **排障**。`EACCES` 先检查实际 Node、端口能力与文件权限。`EADDRINUSE` 先排查双实例。遇到 `start-limit-hit` 先停用定时器、排除根因，再用 `systemctl --user --failed` 确认失败单元。只对命中限频的单元解除限制，例如 `systemctl --user reset-failed vd-relay-recover.service`。启动主服务并单独验收后再启用定时器。
- **回滚**。先停用定时器，确认无恢复任务，再正常停止服务并恢复同一管理器下的上一套单元或兼容应用。执行 `daemon-reload`，恢复先前的启用状态，先验主服务，再验定时器。首次永久吊销后目录采用 v6，旧服务可能拒绝加载。保留当前设备、授权和吊销记录，不用旧目录、账号或证书覆盖生产数据。若退回不支持健康检查的版本，保持定时器禁用。

验证入口及隔离演练见[自测说明](../self-test.md#systemd-部署验证)。
