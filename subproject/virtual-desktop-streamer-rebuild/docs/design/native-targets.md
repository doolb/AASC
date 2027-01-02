# Linux 宿主本地授权与会话控制

已接入本地命令分派、授权检查、只读屏幕枚举和单次会话停止。目录、手动许可和撤权由网关统一处理。命令本身不获取 X11 输入和屏幕权限。转发 SIGTERM 及 Ctrl+C 让子进程按会话回收。

机主可在命令行登记原生 VNC、RDP 或已配对的 Android 设备。只在本机运行管理命令，使用已有 BrowserMedia 安装位置。读取目标和停止会话都不启动 X11 采集、插件或账号登录。默认无目标授权，Android 控制单独配置。参见[网关设计](../../../virtual-desktop-streamer/docs/design/native-targets.md)。
