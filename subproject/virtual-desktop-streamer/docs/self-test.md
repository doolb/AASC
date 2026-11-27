# 自测

新增低带宽验证：`npm test` 当前169项；`npm run test:browser-media` 当前30项，涵盖48kbps Opus真实编解码、反馈节流/降码率/恢复上限/关键帧与非法数值、旧配置默认、配置广播与持久化、保持其他配置。`npm run test:webrtc:relay -- <本机IPv4> <报告路径>`启动5分钟自动退出的专用UDP限速器；仅测试时设置Windows环境VD_WEBRTC_BANDWIDTH_TEST=1及VD_WEBRTC_RELAY_SERVER/CLIENT，再运行test:webrtc:windows。测试将ICE强制经过限速器，并检查持续60秒真实浏览器解码增长、吞吐、音频能量、截图和重连；临时动画窗口自动退出。限速器将IP/UDP开销计入300,000字节/秒发送预算，不修改整机网络规则。最终实测已通过：60.098秒2013解码帧/1920×1080、音视频载荷144200字节/秒、播放推进60.09829秒；动态窗口1560次更新、零位移输入确认、非零音频、截图/重连。接收8个丢包仍持续出画，平均抖动缓冲约232ms，不等同端到端延迟；WPF原包与进程释放回归通过。新增VideoClock检查避免目标30fps与实际36fps不一致导致60秒时钟漂移，默认客户端构建及共享测试通过。历史WebRTC记录见下。

早期认证回归的 `npm test` 160 项通过：令牌短/长/UTF-8、错误值、重启读回、两文件失败恢复、跨会话配置广播、本机免令牌/读取限制及插件生命周期。Linux 不执行生产 AppDomain。

Windows `npm run test:authentication:windows -- -ReportPath <结果> -RestartStreamer` 在真实主域桥接设置 1/5000 字符及中文首尾空格，外部 Origin 强制认证，校验错误值、本机逐字读取、私有文件及实际重启；finally 恢复原用户 Token。报告只含长度、修订号和结果。101 实测通过，原 Token 已恢复。

`npm run test:web:streamer:windows -- <报告> <截图>` 在独立 Chromium 配置验证认证、状态、自动刷新、短/中文/1024 字符令牌保存、输入清空、无 storage 和退出，异常时经本机 WS 恢复原 Token。101 实测通过。Linux `test:web` 当前浏览器进程在导航/运行时退出，不能记为通过。

Windows 新 WPF 原生播放、正常退出和统一入口交接另见 [客户端自测](../../virtual-desktop-client/docs/self-test.md)。真实睡眠、WOL 网卡效果、物理手柄与完整原厂客户端兼容仍依赖硬件验收；一次 WOL 已恢复 101 端口连接，不能据此替代完整电源兼容矩阵。

三分钟刷新回归：scripts/dashboard-timer-probe.cjs 只在测试浏览器中记录实际 setTimeout，断言 180000ms 并主动触发原回调，检查真实 /plugins 响应和页脚文案；登录与手动刷新保持即时，退出取消定时器。生产页面不包含探针。


## WebRTC 分流

`npm test` 通过 163 项宿主检查，`npm run test:browser-media` 通过 19 项媒体检查；保留原 npm test 的 EXE 参数传递。新增缺组件/未建联 ICE 拒绝并保留原控制会话、PCM 跨块/Opus 实际编解码/重置与对齐、H264 SPS/SDP 编码族选择。`npm run test:browser-media -- <ws地址> <私有Token文件>` 额外运行真实网络 Peer，39→101 已经 UDP/DTLS/SRTP 收到20帧353655字节；首帧可解码为1920×1080 High H264。该网络测试证明传输，浏览器解码另测。

`npm run test:webrtc:windows -- <报告>` 在101实际默认图形环境通过：1920×1080、77帧解码、61632音频字节、Opus音频能量大于零、截图1920×1080、停止/重连/退出。会播放短暂低幅度音调；不把播放状态当作有声音的证据。首轮禁用GPU未提供High编码族，明确失败；未改写profile或重编码来隐藏差异。

网页结束后检查BrowserMedia进程为0，再运行原WPF包64129e6ed362，30帧/DXGI/退出码0通过，EXE0441d46b…c4e23a不变。未重新发布WPF或Android。更多浏览器/profile、RTCP PLI/IDR、弱网与长时音画同步另待验证；不以短测宣称端到端延迟数字。

## 原生控件与网页工作台

本轮UI无需更改Host/SDK/EXE或媒体编码参数；HostTests169项通过。客户端 `npm run test:ui` 验证四种布局尺寸、仅控制认证、配置/快照与输入释放，`test:unified:client:windows` 改为原生UIAutomation。`test:webrtc:windows` 使用新工具分组选择截图，继续实际H264/Opus、零位移输入、停止/重连及无Token持久化检查。新的测试记录以本次task/changelog为准，旧的WebView2统一页交接结果不作为新原生UI验收。

## 2026-11-27 单入口与单文件回归

网页`npm run test:ui`：四视口无页面溢出、单入口会话、认证、截图租约、工具切换、中心坐标点击、黑边不按下、越界拖动释放通过。Windows test-unified-client-windows.ps1：单文件真实认证、监控、截图、视频/停止保留控制通过；--native-test：30帧1920×1080、DXGI、音频、退出0。test-webrtc-windows.cjs：真实H264/Opus非零能量、输入确认、截图和重连通过。Host169项通过。清理后再次原生播放通过。Android构建、v3签名校验通过，实体手机操作尚未验证。报告位于Streamer artifacts/singlefile-*.json与客户端artifacts/ui-review/，不纳入Git。

- Windows `test-unified-client-windows.ps1` 增加 Address/Port 与 InputProbe 参数；隔离模式只允许 192.168.1.39:38961，使用客户端的 native-input-probe.cs。具体运行方法、49 项坐标单测与消息检查见 virtual-desktop-client/docs/self-test.md。实际接收与消息生成分开验证，正式播放仍使用原生协议。
