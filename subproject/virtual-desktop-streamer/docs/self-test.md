# 自测

`npm test` 当前 160 项通过：令牌短/长/UTF-8、错误值、重启读回、两文件失败恢复、跨会话配置广播、本机免令牌/读取限制及插件生命周期。Linux 不执行生产 AppDomain。

Windows `npm run test:authentication:windows -- -ReportPath <结果> -RestartStreamer` 在真实主域桥接设置 1/5000 字符及中文首尾空格，外部 Origin 强制认证，校验错误值、本机逐字读取、私有文件及实际重启；finally 恢复原用户 Token。报告只含长度、修订号和结果。101 实测通过，原 Token 已恢复。

`npm run test:web:streamer:windows -- <报告> <截图>` 在独立 Chromium 配置验证认证、状态、自动刷新、短/中文/1024 字符令牌保存、输入清空、无 storage 和退出，异常时经本机 WS 恢复原 Token。101 实测通过。Linux `test:web` 当前浏览器进程在导航/运行时退出，不能记为通过。

Windows 新 WPF 原生播放、正常退出和统一入口交接另见 [客户端自测](../../virtual-desktop-client/docs/self-test.md)。真实睡眠、WOL 网卡效果、物理手柄与完整原厂客户端兼容仍依赖硬件验收；一次 WOL 已恢复 101 端口连接，不能据此替代完整电源兼容矩阵。

三分钟刷新回归：scripts/dashboard-timer-probe.cjs 只在测试浏览器中记录实际 setTimeout，断言 180000ms 并主动触发原回调，检查真实 /plugins 响应和页脚文案；登录与手动刷新保持即时，退出取消定时器。生产页面不包含探针。
