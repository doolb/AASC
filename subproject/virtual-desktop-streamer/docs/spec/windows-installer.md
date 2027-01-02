# Windows 宿主与插件一体安装伪代码

对应[安装设计](../design/windows-installer.md)。保留原脚本入口，一体安装使用独立的包校验和预检。

## 现有脚本

```text
install-windows.ps1 读取 Mode、AascDataRoot、PluginHome、InstallDirectory
    未指定 PluginHome 时拼接 AascDataRoot 与 VirtualDesktopStreamer
    all 或 data 调用 install-data-windows.ps1 初始化配置、工具和用户环境
    all 或 binaries 调用 install-binaries-windows.ps1 检查目标 EXE、备份、替换并验证
    汇总各阶段报告
目标 EXE 缺失时二进制阶段失败，all 模式的数据阶段可能已经写入
```

## 单文件入口

```text
构建单文件
    核对固定版本原包的摘要与身份
    PatchEngine.Patch 只允许已审计的 8412fb16…（已禁原厂强制更新）和原版 5add9376…
    记录实际输入摘要，写完后重新核对原件不变，保留现有方法与元数据校验
    新的一体包以 8412fb16… 为基础生成插件引导与七项编码器配置转发 → 实际输出与固定摘要 095f989c… 一致才允许封装；全新安装时先由原版 1.34.19.0 安装程序部署服务和驱动，再覆盖为 095f989c…
    旧引导的摘要只参与已装版本识别，禁止作为新包输出
    使用与原版匹配的插件引导副本，验证插件清单与 Host、SDK、插件 DLL、配套运行文件的实际摘要
    按明确的文件清单封装原包、脚本、插件和工作组件，排除运行数据、令牌、旧版本和调试产物
    AASC/Tools ← BrowserMedia（含 core）、StreamerPlugins（含 features、assemblies）与 WintabBridge（x64/x86 wintab32.dll）
    AASC/VirtualDesktopStreamer/plugins ← plugin-dashboard.dll 与 remote-gamepad.dll
    不封装 VDClient 或 VDClientWebView → 一体包无客户端种子，旧数据脚本的 VDClient 复制数为 0
    将压缩包和其 SHA-256 嵌入 Windows 向导，逐项复核成品
选择目录
    程序目录 ← 已登记目录或 Program Files 下的 Virtual Desktop Streamer
    Data ← 当前用户 VD_PLUGIN_HOME 或已识别的历史配置目录
    无已有配置 → 使用脚本默认 D:\AASC-Data\VirtualDesktopStreamer
    有多个目录且无权威选择 → 提示手动选择
    仅在用户手动指定时更换 Data，不复制或删除旧数据
    PluginHome ← 最终选择的目录，禁止再次追加 VirtualDesktopStreamer
    AascDataRoot ← 现有 Tools 的根目录或 PluginHome 上级，保持 Tools 与插件目录分离
安装前
    规范化并校验选择的目录，拒绝路径冲突、重解析点和未知宿主
    校验调用用户和权限，解包至独占临时目录，校验全部安装材料后再开始变更
原版阶段
    已有受支持版本且路径匹配 → 复用原版安装
    全新安装 → 传入 /exenoupdates /exenoui /qn /norestart RUNAPPLICATION=0 和独立 APPDIR 参数
    取消或失败 → 报告阶段和退出码，停止
    需要重启 → 提示重启后再次打开安装器，停止
    核对所选目录的实际文件及支持的摘要，失败则停止
插件阶段
    记录本次变更前的文件、配置、用户环境和运行状态
    传递实际 InstallDirectory 与 PluginHome，仅更新本次所需的组件路径
    仅首次安装初始化令牌与配置，保留已有账号和启用状态
    备份并部署匹配的二进制，复核摘要，以目标用户的插件目录启动
    按实际端口验证管理服务与已启用插件，输出不含凭据的报告
    失败 → 恢复本次插件变更，分别记录原始错误和恢复结果
```

## 权限和运行组件

```text
向导以当前用户启动 → 校验两个路径并显示现有配置状态
    安装按钮 → 创建本机随机管道 → 仅提权同一安装器的安装进程
    安装进程校验用户 SID → 解压受保护的私有临时目录 → 使用系统 Windows PowerShell 执行 setup 模式
    PowerShell 直接通过标准输出流发送 UTF-8 进度，避免依赖可见控制台或系统代码页
    进度经管道返回，启动宿主时只请求向导启动已选目录中的固定 EXE，传入 VD_PLUGIN_HOME 并返回进程号
    完成或失败清理本次解压目录，保留独立报告与备份
    只有安装脚本返回成功、收到结束状态并存在 install.json 时才报告安装结果
setup 模式
    安装前核对受支持的宿主与安装包，禁止以高版本覆盖已装低版本或反向降级
    校验配置和管理令牌，解析错误仅提示文件名，禁止在错误报告输出原始 JSON
    按宿主监听规则计算本机验证地址与 HTTP URL，限制为回环、明确允许的私有 IPv4 或 0.0.0.0
    只为启用的入口补监听权限。检查服务和媒体端口不冲突，完整插件包仍按原 current.json 版本启动
    原 Tools 仅识别有效本地受管组件，检查 Tools 与 EXE、Data 目录不包含彼此
    输出摘要必须为 095f989c…，原件 5add9376… 允许加插件，目标已是新版时复用 EXE
    已装 d0004366…、8504486e…、ec7b7283… 或 8412fb16… → upgrade → 备份并替换 EXE，不运行原版安装程序
    其他已装摘要 → 停止且不覆盖。部署前再次核对当前 EXE 与预检一致
    含 EXE 的一体安装 → 复查动作只能是加插件或升级，独立校验清单输入为 8412fb16…、输出为包内新版 095f989c…
    备份旧 EXE → 验证备份摘要与预检一致 → 写入 → 复核目标摘要，启动失败恢复并验证旧 EXE
    独立 binaries 模式仍沿用其原有输入和清单校验
    备份配置和环境，分版本放置 BrowserMedia、Client.Core、PluginFeatures、原协议依赖与 WintabBridge
    全局安装 WintabBridge（System32\wintab32.dll 与 SysWOW64\wintab32.dll）：
        检查目标目录与文件无重解析点；若原 wintab32.dll 存在且不含 "AASC_VIRTUAL_WINTAB_V1" 标记，先备份为同目录 wintab32_real.dll 供本机真板透传
        若原 DLL 被运行中绘图软件占用，重命名为同目录 .aasc-old.<guid> 并登记重启删除后再原子落盘新 DLL，复核 SHA-256
        失败回滚按逆序恢复备份的 wintab32.dll 并清理本次新建的 wintab32_real.dll 与 wintab32.dll
    新建配置时生成随机令牌，已有配置仅对齐受管运行路径，保留自定义字段
    按当前监听配置保留或补充本用户 HTTP 监听权限，局域网规则限制为 LocalSubnet
    用同目录临时文件替换受管配置和二进制，保留实际已有内容备份，重试不复制用户凭据
    沿用二进制安装的备份和摘要复核，按 enabled.json 验证插件运行状态
    管理服务未启用时保留停用设置，仅确认进程存活并单独标记未进行接口检查
    失败按相反顺序恢复二进制、配置、环境、网络规则与原启动状态，保留可重试信息
自测
    读取原始安装包和程序清单，拒绝未知摘要或危险归档路径
    通过隔离测试目录与替代的注册表、进程、用户环境、网络、权限操作验证参数、失败边界、重复安装和回滚
    模拟两个已知旧版 → 检查 upgrade、EXE 备份与升级后摘要、认证设置保留、失败恢复和新版重装
    自测传入 ExeSamples → 分别按两个旧版和目标版的固定摘要查找 <摘要>.exe，验摘要后只复制至测试树
    未传入样本目录 → 使用独立占位文件复用同一测试流程。两种模式都不运行任何样本
    用成品验证模式核对归档，逐文件验证可实际写出并按清单定位，测试临时目录只由自测创建与释放
    在解出的 assemblies 上运行客户端 test:protocol，协议清单和类型契约通过后才替换上一版安装器
    校验传递令牌的目标必须为回环管理地址，原先停用的插件保持停用
    校验识别完整插件包时不改写版本指针、版本目录和用作回退的单 DLL
    校验安装前的现有配置与受管文件，确保实际安装路径超限或用户输入冲突时不运行原包
```
