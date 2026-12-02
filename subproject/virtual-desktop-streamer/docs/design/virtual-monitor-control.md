# 插件虚拟屏控制（已实现并分发）

## 需求与范围

用户要求插件提供接口控制原厂虚拟屏；自动模式只在没有有效活动显示输出时创建，默认1920×1080。实体屏和GameViewer等第三方虚拟屏同等计入已有输出；仅安装驱动、禁用输出和强制无显示器路径不能当作有效活动屏幕。手动添加属于显式命令，不由自动策略触发。

## 已有能力与实机依据

101原厂IVirtualMonitor.Add已返回true，DISPLAY37对应Root\vdvmd、Linux FHD/LNX0000；DXGI在RTX2080Ti上成功出帧。从交互会话调用IServiceManager.Connect(真实Streamer进程ID)后，原厂服务创建Server并开放控制端点；SSH会话直接连接不可作为宿主可用性的判据。

AddIfNecessary的实测版本IL按“目标数量减活动输出数”补加，活动输出按AttachedToDesktop枚举，不能仅凭方法名认定它已经实现有效显示器识别、1920×1080默认值和插件所有权约束。插件需要单独判断有效拓扑，再调用原厂能力。

## 接口与流程方案

SDK新增可选IHostVirtualMonitorServices，不修改已有插件必须实现的接口；宿主负责Windows拓扑、WCF连接、操作串行化及真实状态回读。RemoteGamepad插件通过已有认证WebSocket暴露monitor.status、monitor.ensure、monitor.add、monitor.remove、monitor.mode命令，以请求id关联回复。设置通过config.set / scope=display.virtual校验尺寸范围、规范化并持久化，广播权威config.current，连接初始化补发；不新增HTTP配置接口。

自动模式使用有效活动输出判断：已有任意屏幕则复用，不强制切换主屏；全无时创建一个原厂虚拟屏并应用1920×1080。重复调用幂等；原厂虚拟屏已经活动时不再追加。自动热插拔复核使用串行队列与短暂稳定窗口，枚举失败视为未知，不视为空屏。另一屏幕出现后只允许移除可确认由本控制器创建的屏幕，无法区分时返回冲突并保留现场。

原厂Remove没有目标ID，必须结合操作前后拓扑和归属核对；多原厂屏或归属不明时拒绝猜测删除。分辨率只接受驱动支持的模式并回读实际物理尺寸；失败明确返回，不声称成功。宿主不应通过设置进程级DPI改变现有UI；拓扑/尺寸读取采用局部DPI上下文或物理模式。

## 实现文件

src/Plugin.Sdk/IHostVirtualMonitorServices.cs；src/Plugin.Host/HostVirtualMonitors.cs、DisplayTopology.cs、VendorMonitorBackend.cs、HostMediaHub.cs及必要的宿主初始化接线；plugins/RemoteGamepad/VirtualMonitorControl.cs、RemoteGamepadPlugin.cs、RemoteFeatures.cs；tests/HostTests/VirtualMonitorChecks.cs及测试入口；对应Windows自测、打包清单与分发changlog.txt。

## 验收与限制

GPU链路仅101/RTX2080Ti实测；61仅安装与实体屏复用验证。覆盖：已有GameViewer不新建、已有实体屏不新建（缺实体屏时明确未实测）、无屏创建1080p、重复请求不重复创建、尺寸回读、权限拒绝、端点失败、并发及所有权冲突。显示变化后复核真实DXGI首帧/缓存和NVDEC。原厂虚拟屏工作不代表原厂头显会话已使用自研编码器；原厂多屏手动功能保持独立。

## 2026-12-02 完成与分发

用户已确认认证WS接口、唯一自建屏归属保护和原厂服务依赖方案，并追加101与61分发要求。接口代码、配置持久化/权威广播、自测均已完成；没有新增HTTP配置接口。

- `npm run build`、`npm run build:media`成功；`npm test`共280项通过。
- 101交互会话真实WS：无屏创建1920×1080、改1280×720、恢复1080p、移除和重建通过。实际Streamer安装后status/config.set/ensure/拒绝非自建屏删除通过，当前原厂DISPLAY49为1920×1080。
- 61实际Streamer安装和相同API检查通过；保留ANX7530 U实体屏1280×800，不启动额外原厂屏；serviceReady=false表示当前未连接原厂显示服务，不影响现有屏复用。
- 101 RTX2080Ti真实DXGI→Compute编码1000帧通过，1920×1080，p50=24.3403ms、p95=24.485ms、重建0、鼠标事件236。此值是该采集编码探针耗时，不是纯编码或头显端到端延迟。
- 101另取6帧，经内存管道交给软件解码与NVDEC，6帧哈希一致，媒体文件写盘0；编码路径无像素CPU回读。解码校验本身需获取像素哈希。
- 分发目录`/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin`更新Host、SDK、remote-gamepad、补丁清单和`changlog.txt`；`AASC/Tools/VirtualMonitor`附说明和两种Windows测试脚本。
- 两机保留各自原有EXE字节，仅升级本轮插件组件。101备份：`D:/AASC-Data/Tools/StreamerBackups/aasc-dashboard-backup-20261202-150324-6a4cebfd`；61备份：`D:/AASC/Tools/StreamerBackups/aasc-dashboard-backup-20261202-150650-2d97e720`。
- 报告归档：`artifacts/virtual-monitor-verification-20261202/{101,61}`，不提交二进制和机器报告。原厂头显会话使用自研编码器、整机重启及跨适配器热插拔仍未验收。
