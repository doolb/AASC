# 三端统一界面伪代码

状态：2026-11-27三端原生/网页控件实现与构建完成，网页和WPF部署回归通过，Android真机待验证。替代此前共享HTML与JS视口桥草案。

已有声明：web/index.html、认证WS、WebRTC播放器、WPF原生解码与输入、Android原生DirectSession与SurfaceView。
新增定义：UiState { screen, connection, activeTool, toolsVisible, mediaState, platformCapabilities }；DeviceEntry { address, port, mac, account }；UiAction表示连接、打开工具、启动/停止媒体、释放输入等平台无关意图。WPF/Android可复用合适的C#模型与控制客户端，网页使用等价状态语义；这些不是新增服务端协议。

概念状态由各端UI字段维护；共享落地模型为DeviceEntry与ClientUi，工具显隐、控制中心分组及逻辑按键仅为本地状态，不新增服务端接口。

启动 → 读取本平台真实能力与安全的设备元信息 → 网页创建HTML控件 / WPF创建XAML控件 / Android创建.NET Android原生View → 按统一视觉规范显示设备首页 → 不载入或持久化Token。
选择设备 → 显示连接表单 → 校验地址/端口 → 在会话内存使用Token → 沿用既有认证 → 回显真实连接状态。
选择远控桌面 → 切换本平台工作台 → 按平台启动既有媒体流程 → 本端原生工具栏与面板保持可用；仅音频控制则认证控制会话而不自动打开视频。
网页播放 → WebRTC MediaStream置入HTML画面区；WPF播放 → 现有插件媒体客户端驱动MF/D3D11；Android播放 → 原厂账号进入DirectSession并驱动MediaCodec/AudioTrack，插件Token仅用于插件功能。
原生入口 → 直接调用C#业务/协议组件 → 不加载HTML或等待JS桥；同一宿主的音频与输入遵守原有租约，避免控制客户端重复开启媒体。
窗口缩放/旋转/软键盘/面板切换 → 框架重新布局本端控件 → 根据画面实际尺寸更新原生播放面及输入映射；网页合并DOM布局更新，不逐帧轮询。
选择声音/截图/手柄/输入模式/网络档位 → 根据平台能力分发既有业务动作 → 显示真实状态；配置继续走config.set/current，界面导航和面板开关只作为本地UI状态。
展开工具或抽屉 → 本平台布局为面板保留区域并调整播放面 → 避免原生视频窗口盖住WPF/Android控件 → 保证返回/断开入口可触达。
播放中断/失败 → 保留可操作的工作台和重试入口 → 不重复创建播放器或泄漏媒体租约。
离开画面/失焦/切换控制模式/断线/关闭 → 释放键鼠与手柄 → 清理定时器、媒体与平台事件 → 返回设备页或关闭窗口。

测试 → 三端布局与触控尺寸检查 → 共享状态/动作及控制协议检查 → 确认原生入口不依赖WebView → 实际网页/WPF音视频与控制回归 → Android构建与可用设备验证 → 记录截图、构建与验证范围。

参考APK工作台交互 → 保持画面优先 → 打开边缘工具入口 → 显示控制中心分组 → 按需展开画面/网络、声音、键鼠、手柄或设备操作 → 关闭面板时恢复画面可用区域。
切换输入面板/工具自动收起 → 先释放已按下的键鼠/手柄状态 → 保留明确的工具恢复入口。
键盘分区产生逻辑按键 → 按平台映射本项目VK或扫描码 → 复用原输入链路；不直接照搬APK的Android keyCode。

## 原生组件落地伪代码（与实现同步）

已有PluginSessionClient → 提取到Shared供WPF与Android编译 → 认证完成回传session.ready能力；Connect可选择不启动视频 → 配置/监控/错误按消息类型分发，快照二进制独立回调。
WPF UnifiedWindow → 复用重构后的NativeVideoWindow工作台 → 本端XAML设备卡片/连接表单/画面/抽屉 → 控制连接独立存活 → 用户选择视频才创建既有NativePlayback；自动回归入口仍连接并播放。
Android UnifiedActivity → 原生设备页和插件功能工作台 → 原生AudioTrack播放仅音频 → 进入MainActivity前关闭插件音频/释放输入并暂停控制会话 → MainActivity继续原厂账号DirectSession；返回可重新认证插件，不跨Activity明文传递Token。
Android MainActivity → 原生画面容器与可收起控制中心/快捷键/虚拟手柄 → 为展开的工具保留区域 → 取消触控/切换面板/暂停/返回先释放输入；仅布局变化，不更改DirectSession协议。
三端工具 → 画面与声音 / 键鼠 / 手柄 / 设备四组 → 未认证禁用远端动作 → config.set等待config.current回显 → 电源操作二次确认。
验证 → 假插件服务实测认证/控制仅连接/消息与快照/失败和释放 → 构建WPF/Android → 浏览器多尺寸布局与真实插件会话 → Windows原生出画及工具回归 → 记录可用实机验证范围。

截图/视频切换回归修订 → 单帧JPEG到达仅表示图片可显示；独立截图必须等desktop.ready才重启视频 → pending期间禁用重复媒体操作 → operation.error恢复工具和重试入口，不留下空播放器。
停止并切换原生会话 → 依次video.stop/audio.stop → 使用既有session.ping/id等待session.pong，确认前序操作已经处理 → 再打开Android原协议播放器；未收到同步回执则保留错误提示，不抢占新会话。

原生UI APK → versionCode=2、versionName=0.2 → 在既有签名与包名下生成调试验证包；不纳入主工程Offline APK发布清单。

Android原生视频切换 → 认证进行中提示等待 → 对启动操作加本地忙状态 → 只启动一个MainActivity；退出/销毁时不继续启动播放器。
