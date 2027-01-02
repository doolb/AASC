# Linux 宿主原生目标管理伪代码

```text
--native 只转交本机管理动作，init/add/pin/inspect/allow/run/list/stop/revoke/remove
服务运行期间收 SIGTERM 或 Ctrl+C → 通知 BrowserMedia 正常停止 → 等待子进程结束并返回退出码
不存在配套网关时给出安装提示，退出码 2
```

```text
收到 --native 本地管理命令
    在准备 X11 前确认 BrowserMedia 已安装
    以 ArgumentList 原样传入参数，移除子进程不需要的 VD_ACCOUNT
    等待完成并返回相同退出码
其他命令沿用原来的入口
```

由 BrowserMedia 维护私有目标文件、目标授权和运行状态。生命周期与回收见[网关协议](../../../virtual-desktop-streamer/docs/spec/native-targets.md)。

```text
pin、inspect、remove 原样交给 BrowserMedia，由同一策略文件校验并执行
```
