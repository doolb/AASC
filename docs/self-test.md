# 自测功能文档

## 千问网页浏览器会话（2027-01-02）

运行 npm run check:chat2api、npm run test:chat2api-remote-login、npm run test:chat-streaming 和 chat-model-tier-service.test.js。Chromium 用拦截请求模拟官网实聊，关闭登录页后验证共享 Cookie、流式和非流式、票据不匹配拒绝发送。检查旧账号选择、验证弹窗、模型错误、取消释放和不重复发送。

## 千问网页回复（2027-01-02）

运行 npm run check:chat2api、npm run test:chat-streaming 以及 llm-service-responses-transport-recovery.test.js 等专项测试。用模拟网页 HTTP 响应串联国内千问适配、Responses、档位客户端和群聊，检查验证、空流无成功会话写入，正常正文只写一次。

## 聊天快选与外部登录（2027-01-02）

用 chat-model-tier-service、chat-model-tier-browser、pi-optional-dependencies、chat-config-transport、chat2api 控制端测试检查网关就绪、监听地址、密钥隔离、实例变更与双端同步。运行 npm run test:chat2api-remote-login 和 npm run test:server-llm-control 验证登录回执、输入与本地服务。

## Chat2API 登录输入队列（2027-01-02）

npm run test:chat2api-remote-login 覆盖连续 80 次滚动和 80 次移动、松开、键入后立即保存、失败取消、关闭清队及旧版客户端突发请求。

## Chat2API 网页登录与模型（2027-01-02）

运行 npm run check:chat2api、npm run test:chat2api-remote-login 和手工账号、聊天档位、浏览器档位测试。核对新增认证选项与存量账号、两站模型代码和自定义覆盖、Windows 安装目录及端口冲突。Linux Chromium 按 Windows 无头启动参数实测截图和重连，Windows 服务及真实账号仍需实机验收。

## 聊天 Think 历史弹窗（2027-01-02）

Chromium 复现英文双引号截断并验证修复。覆盖换行、长文本、特殊字符、会话过滤、重绘和多按钮对应关系。`npm run test:chat-streaming` 70 项与 `node --test tests/chat-think-ui.test.js` 2 项通过。

## Windows 本机语音生成（2027-01-02）

`node --test tests/windows-tts.test.js tests/server-voice-feature-toggle.test.js src/apps/server/modules/task-engine/task-manager.test.js` 10 项，`npm run test:tts-cpu` 18 项，`npm run test:chat-streaming` 69 项通过。覆盖固定摘要、坏文件、取消、重试、切换地址、旧任务和控制页重连。Windows 程序通过 Wine 合成实测，未连接用户的 Windows 设备。见 [操作说明](usage/tts-cpu.md)。

## 桌面模型自动准备（2027-01-01）

`npm run test:server-llm-control` 11 项、`npm run test:gpu-inference` 30 项、`npm run test:chat-streaming` 69 项、`node --test tests/llm-model-download.test.js tests/llm-local-routing.test.js tests/task-route-llm-contract.test.js` 26 项均通过。覆盖模拟 Windows 启动、默认映射、损坏重试、取消、状态重连、路由及未启动网关。外网源站 HTTPS 实测空缓存安装与无网络复用。实际显卡验收见 [GPU 使用说明](usage/gpu-inference.md)。

## 桌面本机 LLM 协议（2027-01-01）

`node --test src/external/llm/llm-service-responses.test.js tests/llm-local-routing.test.js` 通过 27 项。使用真实 HTTP 与 HTTPS 回环端口验证旧配置，每次仅收到一条 POST /v1/responses。检查 Chat Completions、IPv6 回环、本机 IP、异端口、自定义路径和外部地址。

## Windows x64 本地 LLM（2027-01-01）

`npm run test:server-llm-control` 8/8、`npm run test:gpu-inference` 30/30。Linux 上交叉编译的 EXE 在 Wine 下通过 Intel HD 610 完成中文问答、中文文件名 PNG 识别。真实 Windows NVIDIA 需按 [GPU 使用说明](usage/gpu-inference.md) 验收。温度 0 时新旧版均有算术回答错误，见 [任务记录](task/2027-01-01_Windows服务端本地LLM.md)。

## Android 动画 WebP VP8 硬解（2026-12-11）

`TMPDIR=/dev/shm node --test tests/display-playlist-image-preload.test.js tests/display-webp-vp8.test.js tests/playlist-app-service.test.js` 22 项通过；覆盖 VP8 帧无重编码、局部帧和无损拒绝、浏览器能力判定、解码出错回退及切换垫帧。SM-N9500 的 WebView 实际播放中日志确认 `OMX.qcom.video.decoder.vp8`，5 秒窗口 `totalVideoFrames` 增加 303、`droppedVideoFrames` 增加 64；该样本约 61 fps，仍有丢帧。色度逐帧比对、其他机型和功耗未验证。源文件未转换，服务包待更新。

## 桌面 LLM 原图与多模态位置（2026-12-04）

`npm run test:gpu-inference` 24/24，`npm run test:server-llm-control` 6/6；`npm run test:gpu-inference:host -- --build --llm-only` 8/8，覆盖正方/横/竖图、WebP、多图、错误恢复和纯文本。真实矩形 GPU 视觉特征与 CPU 参考余弦最低 0.999999924。真实网关以流式 WebP 验证 Page Assist 使用的请求结构；实际扩展 UI 待验收。

## 独立 CPU TTS 与 Wine DLL 对照（2026-12-04）

`npm run test:tts-cpu` 验证 HTTP/故障及 AASC 任务，共 16 项；独立组件 `npm test` 验证模型与前端/资源，共 59 项。`npm run test:tts-cpu:real` 使用显式环境授权，在隔离端口验证正式模型 24 文本、50 次合成、速度、中文 12 并发/英文 6 并发、长文本、真实断连/强杀和原客户端，不切换生产默认。网页自测不自动启动模型或 Wine。

原 DLL 探针 10,354 组数组变换一致，68 组词对忽略词界后的音素/声调一致；同一 22 组整段音素对照 17 组完全匹配，剩余差异明确返回失败。新增原中英文属性词典 5554 次、英语 LTS 2563 次原函数对照完全一致；新增 4 组英文整体编辑 28→8、两组完全一致，另外保留集和 OpenAI 仍有差异。禁用 eSpeak 的正式模型验证通过覆盖文本；新增原 LSTM 800 标签/词列表及65536字符分类、原音节化2575序列对照一致；LSTM尚未接服务，词性选择、完整规范化/韵律/语速和人工质量仍未通过，CPU 为实验。命令与资料边界见 [组件验证说明](../3rd/microsoft-tts-vulkan-test/docs/usage/dll-frontend-validation.md)。

横屏设备双列：`tests/control-device-columns-browser.test.js` 验证媒体与显示页面在 1440×900、844×390 横屏及 390×844 竖屏的设备列表位置、可见宽度及三套主题；播放与 CPU 控件、媒体卡片回归通过。真实设备操作仍待验收。

媒体库与紧凑布局：`tests/control-compact-media-browser.test.js` 在 1440 横屏及 390 竖屏检查封面铺满、主题、触屏/键盘操作和裁剪展开重算；控制端 15 主题布局、播放/CPU 控制及 B 站入口专项通过。真实设备及外部媒体服务仍需现场验收。

控制端界面：`tests/control-workspace-browser.test.js` 检查 15 套主题下显示、聊天、媒体库和任务控件在 390/1440 像素内可见，并检查其他主面板尺寸；主题配置、预览和媒体控制布局回归通过。动态业务数据与真实手机触控仍需现场验收。

背景图片与声音：`node --test tests/background-media.test.js tests/background-media-browser.test.js` 覆盖图片/GIF 状态及切换、播放拒绝和迟到操作；真实 Chromium 对 WAV 和含 AAC 音轨视频测得非零音频。设备声音与音频焦点待验收；`npm run test:media-loop` 19/20，原有临时上传浏览器用例超时。

通用背景媒体：控制端自测只读检查背景控件和显示页节点；`node --test tests/background-media.test.js` 覆盖状态校验、通道切换、音量及睡眠恢复，真实媒体解码、设备音频输出与自动播放策略需设备验收。

## 壁纸角色倾斜与镜头平移增强（2026-11-12）

`npm run test:hologram-camera` 通过 3 项：设备事件经显示端入口不再截断角色角度，弱噪声忽略、中等移动产生可观察的镜头偏移，横竖屏、回中及 PMX/VRM 相机方向保持正确；`npm run test:mmd-production:ik` 21 项通过。真实手机手感待验收。

## 抖音自动调用网页媒体（2026-11-12）

32 项定向测试覆盖按需启动与复用、推荐 ID、网页媒体取流和失败提示；桌面独立 Vivaldi 读取 19 条精选推荐并从第一条取得 HTTP 206、1024 字节分段。Android 浏览器标识单测和原生编译通过；真实 WebView 和播放待验收。

## Offline 网页媒体与会话（2026-11-12）

运行 `node --test tests/browser-media-android.test.js tests/browser-media-service.test.js tests/browser-media-api.test.js src/apps/server/modules/task-engine/builtin-tasks/browser-media.test.js`。覆盖默认与自定义上限、超限保留、代理拒绝、本机令牌桥和原有请求；Android Kotlin 编译与 NodeServerService 启动环境单测通过。新版 APK 的实际网页加载、登录和抖音视频播放待真机验收。

## 壁纸手机平移（2026-11-12）

角色跟随增益与限幅翻倍由 `npm run test:hologram-camera` 验证；同时检查 PMX/VRM 镜头限幅保持不变。外网设备升级后的观感待验收。

`npm run test:hologram-camera` 覆盖网页运动事件、倾斜分离、横屏、自动回中、禁用及无传感器。SM-N9500 Android 9、Offline v95 主屏壁纸 WebView 实测 5 秒 38 个 devicemotion 均带有效线性加速度；实际移动观感和漂移仍需验收。

## 浏览器媒体接口（2026-11-11）

控制端以无凭据状态请求验证接口拒绝或未启用，不启动浏览器。自动化测试覆盖脚本、令牌、二进制与挑战状态，并回归既有任务；真实 Cloudflare 人工验证后的访问仍待现场验收。

## IMU保持积分量的降噪与原生显示死区分离（2026-10-31）

```text
入口 := npm run test:imu:six-axis-test
最终 := 91通过/0失败/0取消/0跳过，131.99秒；/tmp/aasc-imu-conservative-verified.log
新增 := imu-six-axis-conservative.test.js共9项；24组合三轴往返×0/12Hz低通、高显示死区、单向/慢动作、脉冲、偏置/噪声、源时钟60000秒及50/100/300ms延迟、低通独立数值求积、控制生命周期、协议
守恒 := 三频率×四时长×抖动，对同一输入基线末v/p误差<1e-8；不抹掉抖动采样自身残差；动作峰值27..32cm，zeroCorrections=0
低通 := 极低频0.000001/0.01Hz及12/50Hz的三阶区间积分，与独立Simpson求积误差<1e-10
静置 := 合成手持噪声及已学restNoise，在原静稳确认后位置持续保持、v与积分加速度0；初始漂移有界<0.1m，此为特定噪声夹具，不是手机精度上限
保留 := 孤立真实脉冲原生/区间均保峰值与冲量，单向加速后v=0.2，恒定偏置/真实慢动作不清掉；重置/恢复不带旧滤波尾巴
浏览器 := 原APK链路加1.33显示死区，原始0.2慢加速经真实WS/Chromium，显示字段0、实际积分字段约0.2，API历史同步，后续校准/磁场/300ms链路继续通过
同配置对照 := 冻结f38488e2，50Hz/30cm往返/12Hz+1.33+降噪，旧p=0.363385/v=0.115495，新p/v约1e-15；未用真值清速，不能当手机误差
性能 := 本机Node push+snapshot/1001输入/3轮弃首轮，每输入轮均值0.796/0.924ms、末缓存31点；不代替手机性能/最坏单帧时延
记录 := .cache/imu-conservative-verification-20261031/comparison.json；旧基线模块与原169点/原始快照另存原目录，缓存/图/日志不入Git
应用 := 旧8769已无监听，基于已有备份启动新版；.cache/imu-conservative-update-2026-10-31T10-48-09.316Z记录启动与健康，7文件HTTP/大小/SHA-256一致
边界 := 真实偏置/姿态误差不会自动消失；新一轮实际快速运动/静置仍待刷新网页、APK重新连接后验收，无需重装APK
```

## IMU降噪及硬死区失真复现（2026-10-31，修复前数学探针）

闭合解析p=0.3*sin(π*(t-1))^4，源1..2秒，gyro/noise/bias/rest/deadzone/filter全关闭。50Hz无降噪积分末v/p约浮点零；原300ms降噪在4.7源秒v=0.164210910、p=0.525474913。单关降噪/低通且开1.33硬死区，5源秒v=-0.099062342、p=-0.346718198，证明截断也会改变冲量。

固定时间平滑+原函数区间积分的x轴原型，对25/50/100Hz×0.8/1/1.2/1.6秒×有/无15%抖动24组，与同输入基线的结束p/v差最大2.96e-15/9.80e-16。未实现低通/脉冲/三轴/噪声/生命周期，不能称产品修复或手机精度。输入/输出JSON、PNG/SVG均在.cache/imu-drift-after-preintegration-2026-10-31T05-32-40.337Z；没有更改或重跑仓库82项，产品方案待确认，详情见对应task。

## IMU预积分后原始/处理数据核对（2026-10-31）

只读取得500原始、600处理发布历史（143不同源time）和169时速轨迹点；142个tracking帧按源time匹配原始，rawAccel/rawGyro全部逐轴一致。瞬时端点路径已生效，运动dt约19.978ms，原始最新与延迟最新不能直接相比。快照在.cache/imu-drift-after-preintegration-2026-10-31T05-32-40.337Z。

31.5440..33.2421秒linear全零、恒速模长0.21663m/s持续1.6981秒、估计位移0.36786m，33.3021才legacy清速；这不解释所有运动偏差。局部同初值/空静稳窗口/关闭磁场的deadzone=1.33/0.44/0.08/0敏感性回放均留残速，无物理真值不判精度。末paused零速属于断流。本轮无产品或测试代码变更，未重跑82项，不记实机漂移已解决；细节见对应task。

## IMU瞬时采样预积分修复（2026-10-31）

```text
入口 := npm run test:imu:six-axis-test
最终 := 82通过/0失败/0取消/0跳过，147.67秒；/tmp/aasc-imu-preintegration-final.log
新增 := imu-six-axis-preintegration.test.js共9项；三频率恒速/平滑/解析多轴旋转、抖动混合平移、真实单点脉冲、生命周期、磁航向、快停重启及诊断协议
数值 := 不调用产品旋转积分生成真值，解析q及机体系角速度独立提供；静稳/死区/滤波/磁场均关闭，显式源时间配对
恒速旋转 := 50Hz/7rad/s/2秒，原引擎虚假位置模长1.37265m，新约3.4e-15m；原引擎源码冻结80b0cf34，提供同一带配对字段的瞬时输入
多轴旋转 := 50Hz/10秒/峰值5.5493rad/s，原24.06786m→新0.58970m，姿态峰值6.2712°→0.2481°；仍有数值残差，不当手机实际精度或完整实采回放
平移 := 原始/300ms延迟支路均按各自输出time，对解析初速度+线性变化加速度积分，位置/速度误差<1e-8；脉冲冲量保留，匀速不被清零
生命周期 := 暂停/缺口/原点/航向/校准/参数/采样约定切换清前值，旧区间基线保留；非法配对拒绝且不推进样本
集成 := APK合成样本经真实WS/Chromium携带配对时间，页面显示瞬时端点模式，延迟输出integration.time与frame.time相同；API逐帧白名单存储并严格拒绝错时刻/非法诊断，旧帧可无新增字段
性能 := 本机Node带300ms降噪及snapshot，1001输入×4遍弃首遍，新链每输入整段均摊中位1.507ms、最大轮均值2.672ms，缓存31点；非手机或单帧最坏耗时保证
证据 := .cache/imu-preintegration-verification-20261031/comparison.json及冻结原始引擎；所有缓存/日志不提交Git
现场 := .cache/imu-preintegration-update-2026-10-31T05-23-13.694Z保存更新前550可见点/600逐帧/500原始样本；只更新独立8769，6静态文件HTTP200/大小/SHA-256匹配，采集端需重新连接
范围 := 不出APK、不改正式Offline发布状态；用户新的实际快速运动仍待复核
```

## IMU快速运动只读诊断（2026-10-31）

550点轨迹及160个不同源time发布帧已备份；78.2322秒future快停生效，其后位置保持，偏移在运动中累积。临时解析探针区分原生瞬时与模拟器区间采样：50Hz恒速7rad/s无平移旋转2秒，原引擎出现0.6863m/s²虚假加速度；单轴从零平滑旋转两者线性残差相近，但原版姿态误差约3.99°；多轴10秒可复现显著虚假平移，时序候选改善但仍有误差。数据和JSON在.cache/imu-fast-motion-2026-10-31T05-01-02.515Z，详情见对应task。

本节记录最初只读阶段，当时仅查源码、现场和数学算例；用户确认后的产品实现、82项回归与应用结果见上节，不称手机SNR/实际位置精度或完整实采回放。

## IMU移动后快停（2026-10-31）

```text
入口 := npm run test:imu:six-axis-test
最终 := 73通过/0失败/0取消/0跳过，163.53秒，日志/tmp/aasc-imu-fast-stop-tests.log
新增 := imu-six-axis-stop-recovery.test.js共7项；25/50/100Hz与时间抖动，减速后清残速、不回写旧位置、未来窗口不足/缺口和原静稳兜底
反例 := 三种频率的无减速匀速、正向启动、单点反向脉冲、持续0.3m/s²加速、持续旋转及较大波动，均无快停修正
重启 := 新源中心到来才退出，0.2m/s²缓动继续积分；完整引擎先撤销旧raw静稳，暂停/校准/参数切换清证据
协议 := stopRecovery可选、旧帧接受，类型/范围/枚举/未来证据时间区间验证，未知字段丢弃
真实浏览器 := 合成APK观测经WS到Chromium，快停开关实际点击、legacy来源显示、同帧诊断逐帧保存、切换预热；原Three/时速/延迟/重连等66项继续通过
重建回放 := 保存的158帧27.0033..30.3000源秒，rawAccel乘记录姿态并去重力，原始gyro和原hold，同初值/配置对照
回放结果 := 原分支29.900378854归零，新分支28.481818698，证据截至28.781514010；提前1.418560156源秒，重建末点差1.682027130米
限制 := 记录姿态已平滑且缺完整原始融合输入，上述不是原轨迹精确重演、物理停止真值或定位精度提升；手机持机误停和总延迟待验
性能 := 本机Node同158帧各12遍，弃前2遍，整段均摊每输入中位耗时原约1.023ms/新约0.766ms；JIT/调度影响，不宣称加速或手机性能，缓存512/证据128有界
应用 := 更新前500原始样本/轨迹/状态备份.cache/imu-fast-stop-update-20261031；独立8769已重启，5个静态文件HTTP200/大小/SHA-256同本地，旧页面需刷新
范围 := 不构建APK、不改正式Offline发布状态，不上传轨迹缓存/日志
```

## 内置IK下半身微动作（2026-10-29）

```text
定向 := node --test --test-concurrency=1 tests/display-mmd-ik.test.js tests/mmd-ik-motion.test.js → 19/19
范围 := 28类边界/降级/真实Morph源码；脚锚定与显式优先；旧动作/手动生命周期；取消空目标及基础姿态、不改输入
真实Ammo := 30/60fps×比心/庆祝/鞠躬；骨盆0.99～1.27厘米、轻沉/起伏膝变化14～16°、脚漂移2.95～4.65毫米；781项原生分配固定，dispose归零
取消修复 := 原60fps脚滑13.06毫米→同一物理世界回位后<5毫米；未放宽1厘米断言
MMD-AR := node --test tests/mmd-builtin-ik-browser.test.js 最终独立1/1，57.6秒；真实米娅+正式Human/模板/drive，实际骨盆/膝/脚、外部时钟、停止；截图和JSON在/tmp/aasc-mmd-ar-lowerbody-ik.*
Offline := Note8 min74/code164临时JS覆盖；五动作10张ADB系统截图及实际坐标，错误0/不可达0/候选1；覆盖已撤销并刷新原磁盘页，不写聊天
观感 := 系统截图角色完整、脚稳定，未见此前明显裙摆翻起；手机采样7.5～10.6fps，不当逐帧穿模或性能提升证明
完整回归 := npm run test:mmd-production本轮65通过/1既有跳过/7取消；合并浏览器7通过/1取消（Promise resolution is still pending but the event loop has already resolved），均不记全量通过
发布 := servicePackage已true；未构建部署或安装APK；其他PMX和正式包仍待验收
```


## HMR普通CPU/WASM（2026-10-22）

```text
门禁 := CPU不依赖GPU；缺模型禁用两模式；缺GPU运行时不影响CPU，旧GPU清单不误开CPU
生命周期 := 同后端热次复用；进行中或空闲切后端均释放旧Worker；错设备回包拒绝
专项 := test:mmd-hmr-web 85通过；API/深度浏览器9通过；网页构建成功
真实GPU回归 := test:mmd-hmr-web:real 1通过；完整模型与默认深度保持
真实CPU := test:mmd-hmr-web:wasm 1通过；页面/Worker屏蔽navigator.gpu，默认整图深度完成
一致性 := 合成RGBA对Node最大xy差0.000153px、xyz差2.98e-7；不代表人物识别精度
性能 := 含SHA加载39.63秒，首推理8.70秒，热次10.23秒；未测峰值内存
范围 := 本轮专项；上轮仓库全量未完成/失败的待办保留，不宣称全量通过
```

## HMR纯网页可选模式（2026-10-22）

```text
可选资源 := 缺目录/损坏 → unavailable；probe只取清单/HEAD；缺文件或WebGPU → 选项禁用
预处理 := 同RGBA/框对Node四张量逐值一致；输出形状/finite/正深度严格拒错
大文件SHA := 512MiB+1流式数据对Node crypto，修正长度高32位大端编码
生命周期 := 取消/超时终止Worker，旧消息隔离；真实UI缺模型不创建Worker/加载权重
语义 := hmr2-web保留来源，同一真实PMX的FK目标与API来源一致
专项 := npm run test:mmd-hmr-web → 83通过；既有depth-ui-browser → 9通过
真实模型 := npm run test:mmd-hmr-web:real → 1通过；默认整图深度并行完成，热次不重读权重
数值 := 同合成RGBA对Node CPU；xyz差4.36e-7，xy差0.000397px；不是识别精度GT
性能 := 加载含SHA39.94秒；首推理3.06秒；热次0.376秒；未确认峰值显存/内部精度
构建 := npm run build:web:mmd-ar-test成功；ORT1.26 WebGPU配套Asyncify
边界 := 桌面Chrome/GTX1660，Human UI壳；人物/手机/实际PMX画面仍需实机验收
```

## HMR2 Node独立原图服务与模型准备（2026-10-22）

`npm run test:hmr2`全部MJS静态检查和89 tests：87 pass/0 fail/2 file-symlink明确skip，directory junction拒绝已实测。原8合同/稳定角/真实CPU Add、流式模型tiny/cache/竞争/路径、严格raw协议/CORS/Bearer/nonce/finite、WASM双dtype/BMP20新增、fake相机/单飞/批次/CLI及页面VM9项。skip不申请提权，不冒称GPU/DOM真实通过。

真实2.7GB本机导入双SHA、cache复用、启动--check modelVerified=true且无监听/模型加载。29同bytes/框继承当前原Python prepare_image CPU参考，四输入SHA全一致/maxAbs0；原3/大框Gaussian/r0/r1/threshold/fraction/border/EXIF1–8/gray/palette/RGBA/CMYK/变K/BMP/WebP/JPEG/gray16/ICC。首轮CMYK inputmax2.10893/decoded134实差修正为保留CMYK pipeline与原256移位整数换色，旧错误报告保留；BMP扩展/gap/过量palette/行padding强拒，接纳范围收紧并说明。

真完整CPU ONNX session和自有port0四图HTTP（原3＋Gaussian）、cold不load/ready/final、一次load、实际HTML/Three/nonce/CSP通过，关闭自身资源；这不是fake，但不是新增DML端到端/识别GT准度。Node页面2D/3D共同canonical BODY25/来源/schema/EP/FP32门禁由纯builtin VM验证，不称实际浏览器render通过。原Python/8768/MMD和E权重/runtime/75包保留，当前AI没启动正式8769。见[完整使用与证据](<../3rd/hmr2-node-onnx/docs/usage/hmr2-node-onnx-service.md>)。


## Node ASS信息与网页版位置对齐（2026-10-22）

专项27/27（`npm run test:node-display-mpv`）、真实网页布局1/1（`npm run test:node-display-mpv:layout`）、隔离实屏3/3（render）、真实mpv IPC 1/1、独立包22/22、语音/重连/Windows输入22/22，共76项通过、零跳过。无新增生产依赖；代码语法与差异检查通过。

网页布局测试用临时静态服务器打开真实display.html/CSS/JS，800×600与600×800各四方向共8组，比较TTS最终盒边、时间/连接锚点和ASR底部中心，不用生产函数互相自证。TTS及两角锚点误差小于2px、ASR小于3px；包含实际180度bottom-center偏移与窄屏32/12px时钟/连接字号。测试不连接用户服务、不改网页生产布局。

真实Xvnc检查空闲信息、四方向中文TTS/ASR及移除前后亮像素差，媒体裁剪不改变位置；真实视频暂停时1Hz时钟418处像素变化，纯音频/清空继续显示，关闭信息层无残影、常驻PID保持。ASS转义与mpv官方escape-ass输出一致。首次180度位置及format=none缺data问题均在真实测试中发现并修正；未将失败算作通过。

系统音频测试保留原队列回调/AEC数据，逐条文字只在子进程spawn后显示，下载中与后续队列不抢占，停止后的旧通知作废；真实main成功/ignored ASR回调进入信息层，状态栏目标过滤与TTS文字透传通过。初始化过程中媒体/能力变更不被旧恢复覆盖，崩溃后时钟不重复重启；退出无刷新/隐藏计时器。Windows实际屏幕、中文字体与DPI效果待现场，未构建发布本轮独立包。见[任务](task/20261022_Node子显示端ASS信息叠加.md)。

## Node子显示端裁剪移动（2026-10-22）

`npm run test:node-display-mpv`21/21、`npm run test:node-display-mpv:real`1/1、`npm run test:node-display-mpv:render`2/2、`npm run test:offline-voice-display-node`22/22，共46项、零跳过。专项补充Linux/Windows无scale属性的四方向缩放/横纵移动、200次在途输入合并（少于20次属性写入，无zoom/pan归零中间值）、尺寸延迟、音频阶段记忆、媒体/清空取消旧更新及权威恢复的真实IPC回执。

隔离Xvnc实际渲染：红色编码原图横轴、绿色编码纵轴，独立坐标逆变换推导预期；四方向各四个位置共16组图片像素匹配（误差小于8），真实编码视频2组位置误差小于10。缩放减半、contain复位与常驻PID通过，既有四方向contain/cover黑边测试保持。未访问用户桌面或开放VNC/TCP监听；Windows实际画面仍待验收，未构建发布独立包。见[任务](task/20261022_Node子显示端裁剪移动.md)。

## Node配置ERROR与原生panscan（2026-10-22）

配置测试4/4、mpv专项17/17、真实mpv null输出1/1、隔离Xvnc真实画面1/1、语音/重连28/28、独立包22/22，合计73项通过、零跳过。配置测试通过真实启动进程验证ERROR/绝对路径/原因、退出码1且不加载TUI/网络/录音/播放器模块；Windows失败暂停和退出码保留作契约检查。

原生测试覆盖panscan=0/1及动态中间值、无尺寸/旧mpv无scale、裁剪切换复位及四方向高度/宽度语义。Xvnc使用自动分配隔离显示和私有Unix接入，不开放VNC/TCP监听；四方向同一边缘采样contain=[0,0,0]、cover=[0,255,0]，常驻PID不变。首轮虚拟显示夹具因无接入端点启动失败，修正为私有Unix socket后通过，未将失败记为通过。Windows实机及双击错误提示可见性仍待现场验收，本轮未构建发布。

## Node子显示端常驻mpv与保留系统TTS（2026-10-22）

`npm run test:node-display-mpv`15/15、`npm run test:node-display-mpv:real`1/1通过，零跳过。专项通过真实socket/独立子进程验证Linux/Windows配置、认证探测、单实例、媒体/临时文件、控制回执/超时、崩溃重建、清空/退出、恢复竞态及VoiceDisplay真实消息分支；96组几何和网页真实applyCrop对照。TTS验证Windows PowerShell/Linux aplay实际分支，TTS开始/停止不调用mpv，媒体清空不停止TTS。

真实mpv使用null音视频输出，验证生成的视频/音频/图片、暂停断点、旋转属性、切换/清空PID保持与目录回收；不打开桌面或发声。语音/重连回归28/28、独立包回归22/22通过；语法/差异检查通过。Linux真实屏幕/X11认证、Windows实机和共享音频混音未验收，不以模拟或null输出替代；本轮未构建/发布产物。见[任务](task/20261021_Node子显示端常驻mpv跨平台播放.md)和[使用说明](usage/node-display-mpv.md)。

## MMD-AR HMR2 GPU API 与当前整图深度（2026-10-21，完成）

定向数值/协议/真实PMX/Ammo测试152/152，浏览器28/28（原MediaPipe实际页面1、Clipboard18、新HMR HTTP mock/真实DA集成9），合计180项通过、零跳过。新[HTTP客户端](<../tests/mmd-ar-hmr2-client.test.js>)63项、[深度](<../tests/mmd-ar-human-depth.test.js>)19项、[真实PMX回环与提交](<../tests/mmd-ar-hmr2-retarget.test.js>)9项；原FK/相机/投影/RTMPose等27项及物理/阻尼/IK-PBD/相机所有者34项保留。使用已有 `npm run build:web:mmd-ar-test` 构建，无独立针对性npm script时使用 `node --test --test-isolation=none`。

- 新浏览器测试真实Canvas编码PNG、实际 `/health`/`/infer` 字段/xyxy/25点、503和八种取消变体；取消必须看到原生fetch `AbortError`及HTTP真实关闭，再放行迟到回复。HMR服务器是同源HTTP mock、Human提交记录是UI stub，**不代表真实GPU联网或生产CORS，也不代表PMX识图精度**。
- 深度是实际Worker/ORT/WASM/固定量化ONNX，不是固定PNG或替身输出：1600×900→924×518，478632个有限Float32，P5/P95=0.497973/3.339385，低蓝高黄；当前图热图400×225。一次桌面推理 `session.run` 约10.38秒，不含加载/预处理，不承诺手机性能；真实Worker计算阶段取消、终止、换图清热图及迟到结果隔离通过。进度消息不是细粒度WASM栈观测。
- 真实PMX合成BODY25不改原数据/骨长，当前模型旋转/缩放及屈膝、原生冲突、八段白名单/正权重、DA惩罚scale与单位不变通过。真实Ammo入口验证MP空/全拒绝辅助同步且head保持；HMR合成姿态另走真实异步FK/提交/物理推进与取消，不由UI stub冒充。原实际MediaPipe浏览器仍应用11目标、相机11对应约1.9%图片高度误差，取消/无人保持旧目标。
- 曾修复：退化门限不一致、空辅助切换MP及丢head、场景/米单位混用、压缩传输长度误拒绝、纯UI额外Three依赖；取消首跑是fixture释放回复过早的观测竞态，严格断言保留后复测。一次数值失败因与构建清理并行读VMD；构建结束后完整152项重跑通过，不算未执行用例为通过。

证据：[最终浏览器报告](<../tmp/mmd-pose/hmr2-depth-integration/2026-10-21T09-58-31-016Z-58548/evidence.json>)、[390px动态深度](<../tmp/mmd-pose/hmr2-depth-integration/2026-10-21T09-58-31-016Z-58548/real-da-depth-hmr-mock-390px.png>)、[接入任务](<../3rd/hmr2-node-onnx/docs/task/20261021_1536_MMDAR接入HMR2GPU与整图相对深度.md>)。真实HMR跨域/LAN、用户系统剪贴板/手机权限、移动内存和复杂姿态质量留待实机；不启动用户服务、不修改外部Python、不出APK/发布包。

## 棋盘无效点击飘字与Qwen默认普通（2026-10-21）

`npm run test:game-chat`64/64通过、零跳过。新增真实浏览器鼠标/触屏点击disabled交点，验证占用、AI回合、处理中、断线、同步及终局提示；8次快速点击只显示一个节点和一个动画，1.5秒后自动隐藏。按下无效而松手前解锁的手势不落子；完成当前棋步后旧点击不补发、E3保持空位，前端和真实服务端分支均验证。两种视口和四向旋转共8种组合核对飘字不越界、触控透传及减少动态效果；隐藏对话清除提示，旧请求错误不污染当前提示。模型选择测试9/9通过，发行JSON及Qwen普通请求别名校验通过。Android不同WebView触屏和更新后的种子恢复待设备验收。


## 双端上下文占用与聊天管理计数（2026-10-21）

执行 `npm run test:chat-context`：8/8通过、零跳过。隔离配置与模拟 HTTP 模型验证 raw/OpenAI 裁剪后输入、现有预算开销、关闭历史、固定提示超预算、旧成对记录、私聊100与全局配置、清空和会话隔离；Responses两轮真实流式请求验证第二轮只发送增量时仍采用本地历史计数。WS查询携带请求编号/范围、计入游戏提示且不回传正文，不请求模型。真实Chromium加载两端模块，验证390×740输入上方布局、当前聊天实时统计、旧查询与旧会话/聊天推送忽略、清空后0/100及断线未知值。既有游戏63/63，历史范围、聊天展开、控制端游戏tips及Responses兼容回归24/24通过、零跳过；设备软键盘和正式部署待验收。


## 五子棋标尺与默认专业棋力（2026-10-21）

`npm run test:game-chat` 63/63通过、零跳过，覆盖棋盘标尺和规则默认专业；新增真实页面全部样式、游戏/聊天/舞台模块验证，组合320×640与740×390视口、四种尺寸及真实四向旋转共32种场景，逐个检查列字母（含I）、行号、标尺对齐及棋盘内边界，点击标签不落子，点击C3发送正确坐标；切换快照及增量后没有残留或重复标签。聊天覆盖棋盘的独立回归15/15通过。Android设备标尺可读性、触控与真实模型专业策略待部署后验收。见[任务](task/20261021_五子棋坐标标尺与默认专业棋力.md)。

## 五子棋多行 GameMap 回执（2026-10-21）

`npm run test:game-chat`：62/62通过、零跳过。新增9/11/13/15路的开局、双方落子、查看地图行列与分隔符校验，用户15路样本逐字对照及坐标核对，摘要只显示元数据；独立会话、模型续答、终局胜负、正文/TTS隔离和显示端原同步格式回归通过。只修改GM文本，未增加显示端行列标记；服务更新后的真实模型理解效果待验收。见[任务](task/20261021_五子棋多行GameMap回执.md)。

## 游戏期间打开上层聊天（2026-10-21）

`node --test tests/display-chat-opening-browser.test.js tests/display-game-browser.test.js`：17/17通过、零跳过。真实游戏、聊天与舞台模块覆盖群聊/私聊、两种角色层序和四向旋转的8种组合，实际点击打开聊天、输入发送、关闭并继续落子，原棋子、棋局编号和版本保留。原历史/清空、设置层序、游戏点击锁、恢复和演示回归通过；Android设备触控与键盘待更新服务后验收。见[任务](task/20261021_游戏期间打开上层聊天.md)。

## 五子棋棋力三档规则（2026-10-21）

`npm run test:game-chat` 的真实规则回包测试核对普通、专业、资深及默认普通、切档、共同落子检查和各档策略；活动棋局继续使用同一规则。56/56通过、零跳过，仅证明提示送达和链路回归，真实模型的策略执行与棋力区别待验收。见[任务](task/20261021_五子棋棋力三档规则提示.md)。

## 五子棋点击状态与重复请求（2026-10-21）

`npm run test:game-chat` 包含独立会话、游戏桥、服务端真实 `gameMove/gameRecover` 分支和 Chromium 显示端浏览器测试，本次56/56通过、零跳过。覆盖快速连点、旧快照和旧回包、AI落子后聊天仍在处理、失败释放、活动对话/可见性/空位门控、重连恢复在途编号，以及原有协议、规则、胜负和演示。无 Chromium 环境会明确跳过浏览器用例；真机连点和断线恢复待服务更新后验收。见[任务](task/20261021_棋盘点击状态门控与重复请求防护.md)。

## 本机试验仅保留HMR与人物分割（2026-10-16，已完成）

精确删除25,688个旧试验文件，合计4,187,805,966字节；七个专用目录不存在，旧RTMW/XYZ/NLF/rigid/肩髋/SAM/MP探针HTTP入口404。102项保护模型、原图、HMR七份结果、分割推理/物理和共享深度/控制SHA保持，观察清单内37,983保留文件仍在。仅清理本机试验，正式MediaPipe/IK、生产缓存、Offline状态不变。

实际执行：
- [保留自检](../tmp/mmd-pose/depth-eval/check-retained.cjs)默认124项、加`--worker`138项通过；真实PPHumanSeg/RTMPose Worker三图九输入完成，mask分别74104/183150/74104像素、原图逐点最大差0，两session释放及取消通过，本机GET无图片上传，无页面异常。结果只写独立检查摘要，不改原inference/physics/visual-review。
- 人物分割unit21、leg-unit24、results89、leg-results58项通过；完整姿态qualityPasses仍为0。浏览器三图/三输入25项、leg36项通过，390px无溢出、旧分割快照可访问、整腿失败与动漫资格回退仍显式显示。
- HMR三图、四动漫候选、24骨段/25点受光视图、拖动复位、WebGL/深度缺失/SHA不符回退、390px、本机GET/页面无错误通过；自选文件/粘贴/人物框接口使用HMR注入测试结果，浏览器Depth真实WASM推理通过。
- 修改源码node --check通过。未重跑HMR Python或Ammo物理求解，不声称姿态质量改善；自选`--real`和手机/更多图质量仍待后续。

所有HTTP/Edge回归只启动并关闭测试自己的临时服务；未接管/重启用户服务器，未重建web-dist或APK。完整执行、权限拒绝与SAM嵌套Git补清单见[任务](../3rd/mmd-ar-test/docs/task/20261016_MMD姿态试验仅保留HMR与人物分割.md)。下文旧独立模型报告属于历史验证记录，路径已清理，不再是可运行入口。

## Android显示页60FPS与Offline系统栏（2026-10-16）

已实现Android文档同帧60FPS放行与原生逐回调调度、真实时间戳与取消/新增/异常语义，以及按APK资源统一系统栏与同分辨率60Hz偏好。调度器node --check、HTML解析确认头部首个脚本、git diff空白检查通过；没有新增/运行测试，也未编译原生、出包发布或做设备帧率验收。60/90/120/144Hz、停止/恢复、Offline首屏与焦点/旋转、普通APK沉浸和DeX仍待验，不将静态检查当性能通过。见[任务](task/20261016_Android显示页60FPS与Offline关闭沉浸.md)。

## Android SAF服务器面板重选（2026-10-16，源码完成）

已实现API29+宿主能力探测、当前主节点/远程子节点动作、单会话系统选择器、完整持久授权后替换、取消保留、后台提示、Node终态观察与媒体库刷新；控制端有限轮询可续查。三个JS静态语法、Manifest XML解析、git diff空白检查通过；未新增/运行测试，未编译APK或真实出包/发布。Android10+选择器/旋转/并发/取消/首次无授权及旧APK兼容仍待设备验收，不以静态检查冒充功能通过。用例见[任务](task/20261016_控制端服务器面板重选AndroidSAF目录.md)。

## Offline发布后按本次资源校验与进度（2026-10-16）

已实现发布器selected范围传入HTTP校验，仅回读本次包；签名清单及未变更资源的发布前检查保留。新独立模块负责流式SHA-256、按秒进度/等待/文件完成/失败与计时器释放，release:offline及独立服务发布CLI均接入。旧四参数HTTP校验API未传范围时继续全量。三个脚本静态语法、命令帮助和diff空白检查通过；未新增/运行测试，也未演练新HTTP发布。待验用例含选择范围/分组/去重/未知URL、大小与SHA失败、暂停/取消及旧调用兼容，见[任务](task/20261016_Offline发布校验进度显示.md)。

## Offline自动出包与恢复入口（2026-10-16）

`release:offline -- --help` 和显式 all/组合 dry-run 已调用并返回0；六种选择早期预览 code113/deps11/task2/node113/min64/full65，steps包含min构建/包装、服务构建和full构建。最终默认预览code114/min64，避开期间新增占用。仅计划输出，不升版、不产生报告/锁，不构建或发布。

代码新增状态选择、联动依赖、共同APK版本、失败预留编号、目录锁/正常停止、SHA/源码指纹、自动识别及指定报告恢复、fresh和联合清单基线保护。待实际执行的用例清单见[任务](task/20261016_Offline自动升版按需出包与发布命令.md)，本轮未新增/运行测试，也未做真实出包、发布或强杀恢复演练。使用见[命令说明](usage/offline-release-cli.md)。

无路径恢复dry-run实际识别工作区既有min63/code113中断报告，因源码快照不同正确返回1，报告未写入；不把拒绝结果当作已恢复/已发布。用户已确认fresh删除旧报告及未发布包，新增精确清理模块与版本高水位，未执行真实删除或演练。

最终版本策略预览：`--fresh --dry-run --manifest-file=/mnt/aasc-offline/manifest.json` 返回0，复用当时最近任务已分配的 code115/min65；候选列表中 code114/min64 已标为 published，实际清理会保留。`--new --only=full --dry-run` 预览 full66。数字取决于报告及版本高水位，并非固定参数。均为只读预览，未执行删除、构建或发布。

## 二维投影刚体与深度辅助（2026-10-16，本机评估完成，质量未达标）

已按用户确认完成临时原型与追加深度三图对照。102项合成力、145项实际完整性/同初值/原始哈希/释放、22项报告切换/视图/叠加/390px/异常检查通过；269项工具检查与18个姿态质量失败分开，质量通过0。当前初值实际投影RMS真人8.29→8.42%、动漫7.36→7.36%、示意7.67→7.67%，无稳定深度收益。模型27,258,801字节/WASM单线程，三图约1.44/2.61/2.88秒，3/1/0条表面候选没有分割/遮挡归属证明，不当有效关节z；真人腿部没有线索。原映射构造例27.67°越限在临时副本降到约0.00038°，正式未修；实际原生与共享角度框架仍最高53.46°、人物/代理最高约38cm差。18支720子步与72正侧图保留失败，原生分配每支finally归零。截图改临时标准材质避免跨渲染器shadowBias错误，重跑数值相同且页面无异常。报告只读，运行中取消/手机/WebGPU/相机联合拟合未验；正式代码/模型分发/Offline状态保持，未重复生产测试。

完整身份、参数、失败与命令见[执行记录](../3rd/mmd-ar-test/docs/task/20261016_MMDAR二维投影驱动刚体姿态评估.md)和[测试方法](../3rd/mmd-ar-test/docs/usage/mmd-pose-model-testing.md)。本机可运行工具在忽略目录，不作为正式可分发自测模块。

## 左右腿对应候选对照（2026-10-16，本机完成）

新增临时xyz-correspondence及实际回读/报告检查，原始/仅换踝/换膝踝完整字段与来源索引变换，髋和上身固定，固定6点与权重。146项候选字段/原始不变/三图反例通过。首轮有2.303mm初始头臂差，记录保留不排名；最终统一321骨位置/旋转/缩放，150项检查覆盖九分支rig初始/实际初始点/相机完全一致、至少270子步/实际有限性/骨长/相机门槛与历史文件哈希。

18记录/11实际回读/22正侧图、7相机拒绝；7份实际相对限位失败如实保留，不当全部约束通过。真人腿部对应RMS9.57→5.21/4.34%，实际对齐9.94→8.63/8.79%，但交换候选肩臂有约45～47°超阈值，建议不确定；另两图按对应保留原始。二次元原始及换膝踝相机通过，也不证明对应正确。99项报告三图/三候选/COCO编号/原始默认/来源号/正侧/参考与匹配相机/实际叠加/旋转重置/390和540px/放大/异常/历史预览通过。原始推理和历史xyz-results哈希未变，历史报告独立保留；正式代码与77项既有生产测试不变、未重跑，手机未验。完整命令和失败证据见[同一评估任务](../3rd/mmd-ar-test/docs/task/20261016_MMDAR人体三维深度辅助模型评估.md)。

## 完整XYZ三维方向与相机试验（2026-10-16，本机完成）

候选试验前的补核记录：官方索引/本地语义/连线及固定输出原图xy一致；真人踝原对应/交换后两点RMS40.71/10.23px，髋3.49/31.62px；二次元踝10.81/21.11px、示意4.48/56.60px。是预测器间对应冲突诊断，非真值准确率，不能全局换腿。当时仅核查，后续已确认的编号/候选/实际回读验证见上节。

复用固定X的三图133点缓存，按默认内参/root_z回投影完整XYZ、髋中点归零，合法FK方向初值+二维/方向软约束；同参数复跑baseline/Z/XYZ及相机阶段，拟合不写源骨，三份baseline与生产目标差0。12记录/10实际回读/20正侧图，真人头颈/双臂初始最大2.274mm微差，其余身体/相机与另两图一致。65项坐标/根/坏输入、94项记录/有限性/骨长/基线/初值/相机边界、36项报告/叠加/原生3D旋转/放大/390和540px/异常检查通过；实际骨长变化<6.9e-9，原方案二次元胸/肩相对限位失败仍保留，辅助断言通过不等于姿态质量通过。

XYZ实际对齐RMS真人15.90%、二次元1.84%、示意4.33%，仅二次元相机成功、直接RMS1.73%；另两图拒绝未绕门槛。真人目标1.40%却实际15.90%，独立270～1080子步诊断仍约15.68%、最大控制差.626m，目标到软物理/显示落差待定位。报告`tmp/mmd-pose/depth-eval/xyz-report.html`可切正侧面、原图实际骨架与模型XYZ旋转，保留错误；完整命令见[同一任务](../3rd/mmd-ar-test/docs/task/20261016_MMDAR人体三维深度辅助模型评估.md)。未运行Python封装检测/裁剪、重跑ONNX、改生产或构建APK；手机未验，原Z试验记录如下。

## 人体三维辅助模型评估（2026-10-16，本机完成）

补充b-arac/rtmpose3d源码核查：确认默认L/可选X、133点、Python依赖及内参/root_z回投影流程；不是新增运行测试。完整XYZ移植若实施，须另测反裁剪、轴向、根基准、内参与骨段方向/实际PMX正侧面，不能复用既有Z软约束结果宣称通过。

RTMW3D固定权重在Edge/ORT Web 1.26.0单线程WASM与NVIDIA Turing WebGPU三图各重复两次，133点峰位重复及跨后端差0。9项坐标/语义/非法输出、8份实际骨架髋中点基准、28项静态报告切换/图像加载/390和540px/异常检查通过；三图×三分支有8份实际PMX回读和16张正侧面，MP示意图真实失败保留。无深度副本与生产目标差0；所有相机一致、真人初始头颈双臂最多2.1mm微差，其余两图初始骨架一致。

实际骨长最大相对变化<6.9e-9；原方案二次元胸/肩约3.66°、MP辅助二次元右肘约1.80°相对关节检查未过，作为失败诊断显示，不能以45项辅助检查通过冒称所有物理约束通过。首次试验根定义不一致已通过独立复核发现，旧结果保留不用来判断收益；根断言先红后绿。真人/示意图贴合与当前方案接近，二次元投影改善但无3D真值。完整命令与数值见[评估记录](../3rd/mmd-ar-test/docs/task/20261016_MMDAR人体三维深度辅助模型评估.md)。生产代码未改，未重跑既有77项或构建APK，手机未验。

## RTMPose三维回环与实际骨架修正（2026-10-16）

原缺陷：本机`diagnose-lift-roundtrip.cjs`读取真实米娅，精确当前姿态投影后回喂，upperBody Z=.35时二维误差.00091876，却有右腕.231610m/右脚.256631m偏移。旧二维/骨长验收漏掉了这个问题。

新增`tests/mmd-ar-human-pose-fk.test.js`：真实PMX合法姿态在弱透视和真实透视下精确投影，倾斜躯干、弯肘屈膝、模型缩放旋转后，回环目标位置≤1mm、旋转≤.1°；只读真实父链与中间骨、共享限位、显式骨盆范围、取消/缺点原子失败，绑定参考候选不继承前图根朝向。真实米娅0°直膝不符合显式最小0.5°，真值先按原限位规范，不靠放宽限制通过。

physics新增拟合中取消/相机/用户控制变更拒绝迟到提交，以及骨盆位置和旋转同时开启的真实Ammo牵引回归。后者原代码被零链长包络抵消，600帧后仍偏约.25场景单位，修正后满足<.03场景单位。浏览器三图回读270子步后实际骨架、骨长和目标差值，并可保存正/侧面；不是只验target有限。结果和边界见[修正记录](../3rd/mmd-ar-test/docs/task/20261016_MMDAR二维姿态三维映射修正.md)。

最终WEB构建完成后，58项Node、19项真实浏览器全部通过且无跳过；38项源/生成语法、19模块内容、38导入指纹、相机副本与模型SHA通过。真人/二次元/示意图实际对齐诊断分别.181751→.024585、.146875→.100872、.122247→.039598，骨长相对变化<1.1e-11；六张正侧视图已查看。二次元深度/躯干仍明显偏离，不当完整还原；手机未验。首版以下数据是历史记录，不替代新FK回归。


测试方法归档：[不同姿态模型测试方法](../3rd/mmd-ar-test/docs/usage/mmd-pose-model-testing.md)。包含原始推理/静态对照/真实IK三层、版本与哈希、色序/ROI/语义对应、失败与计时口径，以及当前RTMPose构建不能直接复跑旧MediaPipe Worker探针的限制。此次仅核查并记录方法，未重跑四模型。

## RTMPose-m首版接入记录（2026-10-16，当前3D验证以上节为准）

新增`tests/mmd-ar-human-rtmpose.test.js`：5项先红后绿，实际384×288/RGB/NCHW/1.25取景、SimCC维度/正逆仿射、17语义/空槽/无world、低分/NaN/退化拒绝、固定模型SHA与真实PMX投影/非平面双腿/模型变换。physics测试新增二维批量应用/坏输入原子保留/270帧骨长与限位。与既有图片/阻尼/相机/实际投影共50项Node定向检查。

真实Edge/ORT Web 1.26.0：全身IK唯一入口→参考图17点→10目标/270子步→相机匹配/恢复/手动接续→取消/空图保持旧目标；二次元图鼻点[223.0,114.6]、身体11/12、9目标，低分腕跳过。另通过本机环境变量追加真人坐姿与交叉腿示意图，两者身体12/12、10目标，实际骨长相对变化<1.1e-11；独立计算实际骨架弱透视对齐残差分别.18176→.01360、.12224→.05765。残差针对模型二维点，不是标注准确率/深度真值，后者仍须手调。

剪贴板/叠加/相机DOM共18项与真实ONNX/PMX浏览器1项通过。旧断言修正：Off点本应跟随实际骨骼，只比较On/Hold/Comply的目标位置，同时仍校验全部控制状态。真实模型指纹、生成模块依赖指纹与WEB构建验证通过；手机WASM内存/耗时及系统剪贴板待实机验。

命令：先`npm run build:web:mmd-ar-test`完成，再`node --test --test-concurrency=1 tests/mmd-ar-human-{rtmpose,image-pose,pose-camera,pose-projection,camera-ownership,damping,physics}.test.js`（按shell展开或逐文件列出）；浏览器设`PUPPETEER_EXECUTABLE_PATH`后运行image-pose-browser与image-pose-clipboard-browser。可选`AASC_MMD_POSE_ANIME_IMAGE`及`AASC_MMD_POSE_EXTRA_IMAGES`（本机路径JSON数组）追加用户图，不把用户图提交。

## 坐姿四模型临时对照（2026-10-16）

再追加236×314交叉腿人体示意图：MP真实client可靠姿态失败、OP184/368均无有效人物；YOLOX检出1人，RTM/DW同框/全图均实测。三图预览明确MP错误/热图禁用和空骨架，不强补。`verify-diagram-comparison.cjs`验证失败状态、两个有效模型12点、取景像素差异、腿臂裁剪、三图/同尺寸图不混用和390px通过，页面异常0；全身/手臂截图已查看。RTM腕误到颈部、DW交叉膝偏下，不能按12/12点宣称准确。

追加450×407用户二次元图：真实当前client返回3候选且默认女孩，鼻点[208.10,110.78]；YOLOX0框，RTM/DW明确回退全图；OpenPose184无有效人物，368只得5/12身体点且无下肢。原型增加双图切换、手臂放大、低分红空心点和无骨架提示。`verify-dual-comparison.cjs`验证切换尺寸/数据、空框回退、档位/热图变化、腿臂裁剪及390px布局通过，页面异常0；全身/368档/腿部截图已查看。四者均未完整还原，未接入正式网页。

完成同一236×314图片的MediaPipe、RTMPose-m、DWPose及传统OpenPose真实推理；前3类/YOLOX在Edge单线程WASM，OpenPose在临时PyTorch CPU环境。比较的是身体12点二维骨架，不比较手/脸准确率或3D深度。DWPose已核查同全图/同YOLOX框及RGB/BGR，OpenPose保留默认184与368档结果，没有人为补点。

独立HTML预览及JSON位于忽略目录`tmp/mmd-pose/model-comparison/`。临时`verify-model-comparison.cjs`验证四画布、OpenPose两档/取景切换像素确实变化、腿部放大、热图/名称/显隐及390px不溢出，页面异常0；全身/腿部截图已目视检查。正式代码未变，不以该原型取代现有65项集成回归，也不声称手机推理通过。详见四模型任务。

## 全身IK实际骨架与图片相机（2026-10-15）

新增`mmd-ar-human-pose-projection.test.js`、`mmd-ar-human-pose-camera.test.js`、`mmd-ar-human-camera-ownership.test.js`，分别验证真实PMX实际骨骼投影、已知相机前/背侧与竖图拟合、鲁棒/退化/取消、普通相机状态与恢复、零时长单帧VMD控制权。扩展粘贴浏览器至18项，覆盖实际骨架/固定参考视角/对齐/隐藏恢复，以及相机拟合按钮、取消和姿态变化拒绝应用。

完整PMX/ONNX浏览器链路新增真实参考照片相机估计、真实骨骼合成已知视角、连续帧不弹回/手动旋转/恢复及目标保持。构建先结束再运行web-dist浏览器，手机性能和更多二次元图精度待实机验收。完整执行结果记录在相机匹配任务和changelog。

## 显示端三下拉音色筛选（2026-10-15）

独立终审补充：740×390横屏列表原被压到0，新增失败用例后修复为列表最小120px、短屏面板内部可滚动定位；740×390及390×400当前项位于列表/面板交集、页面scrollY=0均通过，复核新旧浏览器2/2，最终定向仍19/19。

用户后续确认横屏左设置/右音色列表，正式接入后增加几何回归：740×390两列同顶不重叠、面板不越界、列表/选中项可见；再切回390×400及390×740仍保持单列和定位。

新增只读`display_voice_filters`检查部署HTML的三个原生select、当前音色、清除和列表；缺少任何入口失败，不改变配置或播放音频。真实Chrome定向19/19（含新旧音色面板、聊天打开、舞台面板及TTS配置），既有手动/并发21/21通过；新用例覆盖94项/女32/三维度交集1项、搜索/清除、选中CSS、保存失败/成功、首开异步与缓存重开定位、未知ID/原生、迟到目录、断线重连和390×740边界。仅本地离线回归，无Android实物/真实合成，详见[任务记录](task/20261015_音色面板筛选Tab与选中定位.md)。

## 全身IK图片粘贴（2026-10-15）

`tests/mmd-ar-human-image-pose-clipboard-browser.test.js`使用真实DOM和图片解码，13个子场景/含父测试计14项：PNG像素预览、无头Edge真实ClipboardItem.write/原生Ctrl+V/按钮读取、面板/折叠/可编辑作用域、纯文字/多图首张、损坏/超限、拒权/无图片/API缺失、读取晚到后换图/关闭/折叠/销毁、旧Bitmap释放。只在无头测试浏览器中写入合成PNG再读回，不读取用户已有剪贴板；未将其称为系统Snipaste或手机手工验收。

完整ONNX浏览器在原文件导入后再粘贴同一本机参考图片，后续识别/真实PMX应用使用粘贴像素，保留三图/取消/候选切换回归。本轮粘贴14项、图片模块10项、完整浏览器1项，共25/25通过、0失败/跳过。构建先完成再运行依赖web-dist的测试；独立粘贴测试直接加载源码UI，不需要启动整个人体渲染或ONNX。

## MMD-AR 全身IK图片姿态 ONNX（2026-10-15）

新增`tests/mmd-ar-human-image-pose.test.js`，覆盖224/NCHW检测预处理、2254个锚点、人物选择、256/NHWC旋转ROI、33点/估计3D解码、坏输出、真实PMX骨长/左右/变换、Worker取消/晚到与传输失败、延迟Ammo初始化取消。`mmd-ar-human-physics.test.js`补充图片姿态原子应用，坏输入保持旧目标且后续仍可拖动。

多候选修复补充低于0.5的独立候选、IoU重复锚点抑制、最多3次姿态预算、退化检测拒绝、身体完整性排序、出画/无效点质量和应用一致性。定向56项通过。浏览器环境变量`AASC_MMD_POSE_ANIME_IMAGE`指定本机用户图片时增加真实推理回归，不将图片加入仓库；验证3候选、默认鼻点[208.1,110.8]及上半身肩点、候选切换不改骨骼、低可信部位提示和应用10目标。未提供该变量时只运行原公开照片/无人/取消流程，不代表完成二次元图验收。

`tests/mmd-ar-human-image-pose-browser.test.js`加载真实米娅和真实ONNX，通过全身IK唯一图片入口上传本地参考图，验证33点预览、真实左右腕/右膝方向、应用11个目标并持续270物理子步、取消和无人图不覆盖目标；观察真实Worker消息，不替换推理结果。原物理浏览器用例验证PBD选项已隐藏，内部API切换仍用于生命周期回归。

执行前先完成`npm run build:web:mmd-ar-test`，再运行定向测试，不能让构建重建web-dist与依赖其待机夹具的测试重叠。浏览器建议`--test-concurrency=1`以免软件GPU互相争用。设置`PUPPETEER_EXECUTABLE_PATH`与`AASC_MMD_POSE_TEST_IMAGE`；默认参考图缓存为`3rd/mmd-ar-test/model-cache/pose-onnx/reference-person.jpg`，来源`https://storage.googleapis.com/mediapipe-assets/pose.jpg`，SHA-256 `c8a830ed683c0276d713dd5aeda28f415f10cd6291972084a40d0d8b934ed62b`。缺浏览器/图片会明确跳过，不把跳过当作真实验证成功。最终结果见任务记录。

## 豆包Chat音色快选与显示端重播（2026-10-15）

新增只读`doubao_voice_catalog`面板测试，核对94项、女32/男62、唯一id=style_id。真实Chromium含390×740视口、搜索、方式隔离、保存失败、最终回复重播/原输入/顶层speech及停止恢复；TTS/浏览器/协议定向201/201、既有手动与并发21/21通过。Chat2API259/262，3项既有Windows权限失败；旧MMD测试同HEAD基线13项失败未扩大修复。没有逐一真实合成或Android实物播放。详见[任务记录](task/20261015_豆包Chat音色快选与显示端回复播放.md)。

## 独立任务代码ZIP（2026-10-15）

`npm run test:task-code-sync`66/66、`npm run test:task-dependencies`106/106通过；Android JVM `:app:testDebugUnitTest`285项0失败/1既有归档环境跳过，新任务原生11项全通过。定向夹具覆盖独立签名ZIP、任务与服务/依赖兼容性、白名单/链接/越界/额外文件、有效HTTP/入口/重发来源、Node和Puppeteer代码与数据目录分离、受管前置只读、任务单独下载预算、完整组合回滚和精确清理。VM中同实例恢复20次后仍只有一个计时器、一组监听和一份DOM，停止后为零；Puppeteer用例使用evaluate VM夹具，未启动真实Chromium。

首批4任务6源码文件31,019字节，同构建参数样ZIP13,119字节；未生成正式签名资源、未发布或操作设备。真机min迁移、首装、实际网络流量/重连耗时、render-display视觉留待发布后验收。使用步骤见[独立任务代码更新](usage/task-code-sync.md)。

## MMD-AR VaM 分部位阻尼（2026-10-15）

`tests/mmd-ar-human-damping.test.js`验证差异化默认、非法输入/副本隔离、真实Ammo调参耗散以及真实米娅10组逐部位牵引保持/Off释放。`mmd-ar-human-physics.test.js`补充连续局部合并与切换模式保留；既有重力/限位/多点/资源回归继续执行。`mmd-ar-human-physics-browser.test.js`新增面板十组默认展示、input立即生效、跨部位保留与恢复默认，再执行真实拖点、重力、模式和窄屏流程。

执行：`node --test tests/mmd-ar-human-damping.test.js tests/mmd-ar-human-physics.test.js tests/mmd-ar-human-ik-pbd.test.js tests/mmd-ar-ik-markers.test.js tests/mmd-ar-ik-camera-gestures.test.js tests/mmd-ar-human-actions.test.js`；45/45通过。范围端点另覆盖全局/部位均取0.2或2.5的四组合，真实PMX三目标牵引及释放保持有界。先`npm run build:web:mmd-ar-test`，再设置`PUPPETEER_EXECUTABLE_PATH`为本机Chrome/Edge路径并运行`node --test tests/mmd-ar-human-physics-browser.test.js`；真实浏览器1/1通过、无跳过。Windows夹具import通过pathToFileURL加载，兼容Linux。详细数值与边界见任务记录。

## 模型任务依赖首次下载与懒加载（2026-10-14）

`npm run test:task-dependencies`106/106通过；新任务依赖用例覆盖真实签名ZIP、本机HTTP下载、并发去重、重启离线缓存、SHA/版本/签名/元数据篡改、链接/额外包拒绝、失败后重试、停止后不转发、common排除ORT与独立版本复用、发布/同步/HTTP验收与精确清理。完整Offline资产用例验证ORT未进入APK暂存资产且打包输入保留。

`npm run test:task-dependencies:browser`真实Chromium1/1通过：实际npm的ort.webgpu.min.js由生产懒加载器加载，首屏无ORT请求、同页只加载一次、InferenceSession入口及WASM同源路径正确。未使用LFM-VL模型做真实GPU推理，Android与正式独立生产ZIP待部署验收。`git diff --check`与受影响入口语法检查通过。

## Offline分组依赖真实归档验证（2026-10-14）

Android251/251、test:offline-bootstrap62/62通过。OfflineDependencyGroupsTest新增真实ZIP分组入口与排他合并、旧完整单包必须manifest/Express、缺失/空组/越界/其他文件拒绝、篡改内容SHA拒绝、scoped及嵌套生产锁路径、错版本/链接拒绝。额外用出包机签名清单及v9 common/android包完成归档SHA/大小、安全解压、组内容指纹、合并及code85生产锁版本校验；通过AASC_OFFLINE_GROUP_ARCHIVE_ROOT、AASC_OFFLINE_GROUP_MANIFEST、AASC_OFFLINE_GROUP_PUBLIC_KEY显式提供，不依赖联网。此额外真实包用例在未提供归档的开发机跳过，其余ZIP夹具独立运行。common含35502项，内存盘缩短自测逐文件sync耗时，生产调用未绕过。ADB SM-N9500 full50覆盖后85/9双版本/根路径/bundled-baseline、健康后旧code76清理与日常重启标记不变通过；同一actual APK DEX在隔离目录仅公网源完成原生ALL下载、校验、分组、锁及pending指针安装。隔离服务未启动，真实环境另验HTTPS/API与生产健康=true；fixture、自有ADB转发及推送JAR/DEX均已清理。min51/full50两端发布完成，min完整HTTP SHA验证、full目标SHA及索引/HEAD通过。

## 全身IK独立面板、像素控制点与牵引调硬（2026-10-13）

`tests/mmd-ar-ik-markers.test.js`4/4验证近远视距/相机zoom/正交投影的32px尺寸、20–48px规范化、四方向舞台与非正方形画布、相机后方/视锥外过滤、44px命中及重叠最近点。真Ammo身体新增两项覆盖默认强度0.85的0.5/1秒误差小于0.01模型单位、软硬档响应差异、峰值位移小于初始目标距离1.35倍，以及强档Hold四目标/重力600帧有限姿态/PMX限位/分配稳定。与原身体/PBD/镜头/动作用例合计31/31通过。

真实米娅浏览器1/1通过独立按钮/面板、旧Human入口移除、模式与实际启用/重置/关闭按钮、32→40→32px调节、收起保留IK和目标、实际Chromium鼠标拖点、多点/旋转、PBD七点与物理十一点、Escape及540×800/800×540面板边界和动作面板互斥。原镜头浏览器1/1通过（约159秒）。

`npm run build:web:mmd-ar-test`成功，14源/测试文件语法及定向差异空白检查通过。17体合成目标相同初始状态的新旧默认短测：0.5/1秒误差0.01189/0.01332→0.00719/0.00793模型单位，降低39.6%/40.5%；旧驱动仅临时读取，不复制提交。新默认峰值位移0.39035（原目标距离约0.32125），仍有瞬时超调，较高阻尼可减小摆动；此例不能推广至任意PMX/手机或所有强度单调更好。手机真实触控/手感、其他骨骼及VMD/服饰/AR共存待人工验收。

## 独立MMD-AR身体物理（2026-10-13）

`tests/mmd-ar-human-physics.test.js`使用项目实际Ammo/WASM及17体合成PMX骨架，10/10；合并既有PBD与IK/镜头用例18/18。覆盖手部牵引带动躯干、膝脚多目标/PMX限制/骨长、On/Hold/Comply/旋转、Off后的重力与地面、骨盆center平移/相对关节角、30/60/120fps、重置/关闭/模式切换、迟到加载取消/失败保持PBD、原生分配稳定及释放。

`tests/mmd-ar-human-physics-browser.test.js`真实米娅1/1：通过实际UI切换模式、11点与至少15体、鼠标拖手、脚与手旋转目标、有限姿态、重置/切PBD/关闭和零pageerror。`tests/mmd-ar-ik-camera-gestures-browser.test.js`1/1：原反向环绕、双指平移/缩放及膝点。Chromium使用仓库既有共享内存参数；拖点读取最新实际标记并由原生输入发送鼠标事件，屏幕坐标与达成骨骼分开。早期资源耗尽/拖点超时未被当作成功或跳过。

`npm run build:web:mmd-ar-test`、修改模块语法与定向差异空白检查通过。桌面合成17体膝脚双目标约106.09°屈膝；1/2/7目标各预热30帧、采样150帧，人体步骤中位数0.59/0.55/0.55ms，P95 1.94/2.22/2.31ms（含骨骼回写，不含衣物/GPU）。只代表本机短测；手机性能、其他PMX、VMD/各服饰后端/AR实际共存及皮肤穿模观感待人工验收。

## qwen-chat全部播报业务（2026-10-13）

定向TTS Provider＋policy＋文本媒体服务/player＋语音/提醒路由＋隔离浏览器配置151/151，npm run test:mmd-production:tts19/19。先运行RED，再实现：非AI业务解析、保存/重载与权威回填/重连、页面两类选项和只读自测、四业务各自音色、纯表情零上游/缓存、文本预取null释放/取消迟到隔离、正式系统及自定义生成跳过、语音批次尾标记、其他来源原文保持。终审2项Important均修复：批次期间切换Provider仍按快照收尾，旧显示端处理status=skipped后推进下一项并清理批次，正式函数VM模拟验证。

所有生成使用模拟服务或localhost；隔离Chromium不读取实际浏览器账号。未发送真实合成或操作主服务器，真实阅读/声音和设备体验待部署验收。

## Chat2API 四路统一应用与音色映射（2026-10-13）

`npm run check:chat2api` 231项：228通过，3项为基线已有Windows chmod断言；TTS Provider全集85/85，`npm run test:mmd-production:tts`19/19，普通LLM19/19。新增用例覆盖旧映射兼容、qiaoxiaojiao模型/音色默认、覆盖与冲突、typed媒体零请求拒绝、API账号格式元数据、四路speech/Responses、取消/截止、安全日志和网页配置往返。旧API集成使用隔离Chat2API库与localhost-only请求，55/55通过。独立终审两个问题（规划预算/取消、Pi metadata拒绝）均修复并验证，定向8/8。

控制端TTS自测仍只读，接受映射模型名并显示四路账号管理边界；不自动聊天或合成。全部为虚构凭据/本地音频/隔离浏览器测试，未读取真实账号、主服务未重启，真实API/网页完整业务/设备声音仍待授权验收。

## 豆包纯Node Responses会话复用（2026-10-13）

新增`chat2api-doubao-session.test.js`与`chat2api-doubao-responses.test.js`共20项：版本化状态/身份摘要、旧observed、ACK冲突/缺ACK、中间结束隔离、同ID增量、私有Store重建、流式/非流式、取消/未消费/排队、16/256容量、并行JSON保存、Pi snapshot、写失败阻断和总时限。测试仅虚构Cookie/profile与隔离内存Store；`npm run check:chat2api`201/204，同3项旧Windows chmod；普通LLM/Core/Responses24/24、旧TTS19/19。

真实协议仅获确认的两轮：首轮随机标记/OK，第二轮不携带旧正文且同ACK会话，准确回忆；CDP已断、Node传输、空section/null index。之后正式实现只做模拟验证，没有新增真实请求。独立审查无重要缺陷，两项小问题已修复；不重启主服务或保存实际凭据/原始帧。UI只读自测不能自动请求，正式部署/长期/设备/think/expert仍另验。

## Offline 热更旧版本目录回收（2026-10-13）

`cd src/apps/android-display && ./gradlew :app:testDebugUnitTest --no-daemon`，199/199通过。新增用例覆盖pending health期间保留回滚目录、健康版本只清理非活动严格命名目录、历史目录回收、符号链接树整体跳过且目标不变、APK/data-repair/模型/其他数据保留、缺失或pending活动指针时不清理。首次回归发现预期跳过链接树时Android `Log.w` 的JVM桩会抛异常；该跳过分支不再调用Android日志，实际删除错误仍保留警告。

本轮只完成源码与JVM回归，没有构建或发布min APK；`release/offline-release-status.json.minApk=true`，设备清理行为需安装包含本改动的min APK后生效。

## 豆包纯Node普通LLM（2026-10-13）

新增自测模块`chat2api-doubao-node-protocol.test.js`：8项覆盖profile字段/同账号fp、0/1/3模式、无浏览器传输、流式结束、最终URL、取消/403无重试、凭证包导入脱敏、真实Store混合账号池和msToken优先级。只使用虚构身份及临时存储，不访问用户Chrome。执行`npm run check:chat2api`：181/184，同3项旧Windows chmod失败；Ogg/WASM21/21、旧TTS19/19。

独立获授权的真实诊断：读取一次所选账号Cookie/device/web/fp/UA到内存后断CDP，正式Provider工厂和CoreAdapter由Node自行构造新会话，流式/非流式均实际回复OK并正常结束，无a_bogus、页面fetch或浏览器签名。本轮未保存真实凭据或原始响应；仅普通模式Windows Node正例，不扩大为think/expert、长期运行或设备能力。UI只读自测不能自动发送新的聊天或语音。

## 独立 MMD-AR PMX PBD 全身 IK（2026-10-13）

定向验证：`node --test tests/mmd-ar-human-ik-pbd.test.js tests/mmd-ar-ik-camera-gestures.test.js`，8/8通过。PBD数学用例检查误差按角度杠杆分配、每轮限幅、零梯度/非有限权重安全返回和膝盖偏好弯曲面；合成三骨腿链检查膝/踝同时拖动、深屈膝、祖先共同旋转、骨段长度不变、脚目标误差下降、PMX范围及reset恢复。

真实浏览器：`node --test tests/mmd-ar-ik-camera-gestures-browser.test.js`，1/1通过；加载米娅 PMX、显示七个头/腕/膝/踝控制点，检查IK镜头环绕、双指平移与捏合缩放，并确认无pageerror。该用例未自动拖动真实模型控制点；实际PMX拖点造型、其他模型和手机帧时仍待人工验收。

`npm run build:web:mmd-ar-test`成功，新PBD模块已进入版本化构建依赖。构建保留既有 Blender 大 chunk 提示。未构建APK、未发布网页/服务包；Offline发布状态未修改。

## 独立MMD-AR PMX全身IK（2026-10-12）

构建：`npm run build:web:mmd-ar-test`。人工验收在独立网页加载标准日文骨骼名、英文别名及缺失末端的PMX，打开「动作 → Human 生理与后天行为 → PMX 全身 IK」，核对七个控制点、未拖动时跟随VMD、拖动后保持目标、重置/关闭/换模型清理；拖动时不触发相机旋转或轻触注视。继续核对原生IK/grant后、手部避让前的帧顺序，以及Ammo/XPBD、物理暂停和模型/helper销毁。记录移动设备帧时与复杂服饰观感；桌面结果不替代手机验收。

自动化覆盖见上方2026-10-13 PBD全身IK记录；实际拖点姿态、骨骼限位、恢复和手机性能仍待浏览器/设备验收。

2026-10-13新增一次原会话Node诊断（不计离线通过）：用户明确授权当前会话、凭据仅内存，断CDP后Node发送一次，newConversation=false、HTTP200/SSE、529ms、STREAM_ERROR数字718013001，无有效回复，固定映射doubao_upstream_failed/502。该码专门含义未在两仓源码中确认，不等于先前710022004；仅测试现有Node请求加会话字段，并未完整复制网页参数/签名。停止不重试，无新网页fetch/TTS或主服务器操作，不改测试代码。

2026-10-13原Chrome标签真实测试成功（不计离线通过数量）：用户明确另授权原标签测试，空输入框中脚本发送一次短文；POST /chat/completion、普通mode0、既有会话newConversation=false、无TTS，HTTP200/SSE无业务错误并正常SSE_REPLY_END。恢复监听/拦截且不关闭原标签/Chrome，无秘密或正文存盘。前次自建临时页的新会话710022004不能归纳为账号/Chrome或所有自动化均不可用；原标签成功不等同于项目bridge或纯Node成功。本轮没有运行单元测试或修改自测代码。

2026-10-13新增真实官网路径观察（不计离线测试通过）：获授权在同登录context的自建临时官方页输入一次“请只回复：OK”，POST /chat/completion带a_bogus/msToken等query，HTTP200/SSE、STREAM_ERROR业务码710022004，无有效回复；结束并关闭自建页，不重试、不保存秘密或原始流。用户随后报告手动浏览器消息成功，这是用户证据，未被本工具独立捕获；需区分原标签手动与临时页自动输入，不宣称整个账号/Chrome均遭风控或“只因缺签名”。无新运行代码或主服务器操作。

2026-10-13豆包新增真实诊断（不计离线用例通过数量）：用户明确授权Chrome凭据及一次Node短消息，唯一官方标签Cookie仅内存使用；doubao普通模式“请只回复：OK”，实际一次POST、502ms、HTTP200/SSE，业务风控被现有适配器映射doubao_risk_control/403，没有有效完整回复。未记录具体上游原始码/帧/响应正文，未保存凭据；停止且不重试，未调用真实网页fetch/TTS、未操作主服务器。本轮不改自测代码，面板仍不得自动进行真实请求。

## 豆包网页朗读WAV（2026-10-12，离线模拟通过，真实运行待验收）

执行 `node --test tests/tts-ogg.test.js tests/tts-opus-decoder.test.js`：21/21通过。使用本地构造的静音/非静音Opus包，没有读取凭据或请求豆包。覆盖精确魔数、CRC、页序/serial、Opus头/标签、跨页Tags/音频包、四种帧结构、BOS/EOS、pre-skip/末尾裁剪、Q8增益、实际48kHz WAV、32MiB PCM/16MiB音频、双worker容量、取消/超时及固定错误。三项独立审查问题各先RED再修复。

最终Chat2API159/162通过，3项仍为既有Windows chmod断言失败；TTS/解码/配置/浏览器回归95/95，既有播报与并发回归19/19。独立审查的总时长和权威音色回填两项问题均先RED再修复。 新增Frontier协议/适配器10/10、speech11/11，覆盖独立会话、多句完整结束、严格绑定、不换号/重试、403/取消/超时、总120秒及HTTP断连；业务薄层/默认关闭/AI限制/固定参数与无凭据、权威音色回填和保存均通过。公开模块最小只读核对不读取Cookie/聊天内容，不发新聊天/合成。speech、缓存和播放器保持WAV；Android Node/WASM及显示端声音、队列与MMD事件待设备验收。浏览器自测和音色查询只读，不自动合成。

## 独立MMD-AR拖动飞散修复（2026-10-12，独立场景验收完成）

先跑`npm run build:web:mmd-ar-test`。定向命令：`node --test tests/mmd-ar-xpbd-webgl-bone-texture.test.js tests/mmd-ar-xpbd-webgl.test.js tests/mmd-pmx-helper.test.js`；真实PMX拖动与生命周期分别串行运行`node --test tests/mmd-ar-xpbd-webgl-drag-browser.test.js`和`node --test tests/mmd-ar-xpbd-webgl-browser.test.js`。package没有这组专用script，未跑全仓通用test或APK构建。

接触shader新增八个真实WebGL2场景：正间距静止、允许闭合、过快闭合、已分离速度、重叠、反弹、接触摩擦及已分离旧摩擦。旧公式前四项失败，新增失效摩擦也先失败；修复后八项通过。小骨架连续根移动/旋转、显式同步后重新直连，旧端点缓存导致type2速度不连续，修复后通过；最终补齐type0位置/旋转端点和type2位置缓存覆盖后，定向26/26通过，零跳过（14.0秒），50次GPU资源循环回到0，骨矩阵最大误差7.7858567237854e-6。

真实PMX拖动测试调用原页面renderFrame，固定60Hz正delta，验证每普通帧均实际推进physics，播放mixer时间增加、暂停不变；鼠标右键平移/左键旋转、触摸双指平移/单指旋转均断言枢轴确实变化。诊断边界按需同步后遍历全部实际蒙皮顶点，不使用缓存boundingBox；同时检查刚体范围、速度、GL错误及普通帧真实readRenderTargetPixels调用。3/45子步×播放/暂停×直连/同步，每配置四个连续输入场景，共32段；各配置起点重置，配置内不重置，最终1/1通过（846.0秒）。最大蒙皮半径10.83、刚体半径10.76、速度217.22，GL错误0；实际输入期间物理推进且普通直连帧完整读回0。截图已保存为`%TEMP%/mmd-webgl-drag-independent-3-45-20261012.png`并查看，无跨屏飞散；局部饰物动态观感仍需实机验收。

最新生成页生命周期1/1通过（215.5秒）：默认防穿模兼容提示、开关单次读回、连续播放/暂停普通帧零读回、UI/API诊断、编辑/T Pose、上下文解绑/恢复、两轮后端重建、关开物理及VMD重载通过，无pageerror；GPU/CPU矩阵最大误差6.9141387939453125e-6。直连截图`%TEMP%/mmd-webgl-direct-lifecycle-20261012.png`已查看；定向核心合计28/28通过、零跳过，排除下述未解决序列。生成collision/solver/physics依赖11条指纹通过，语法及定向空白检查通过；README既有FSR末行CRLF空白提示保留，不改其他任务内容。

45子步纯直连不重置累计验收1/1通过（382.2秒），暂停/播放八段鼠标/触摸平移/旋转；普通帧完整读回0，最大蒙皮半径10.38/刚体9.99/速度96.67，GL错误0。最终真实直连截图已保存为`%TEMP%/mmd-webgl-drag-cumulative-45-direct-20261012.png`并查看，裙摆正常、无跨屏飞散。运行中不重置或裁剪状态，测试末帧仍调用真正页面渲染。

验收限制：首次未重置的累计序列在3子步同步触摸旋转出现蒙皮半径83.19、刚体半径82.40、速度345.61。最终3子步累计复跑仍失败（82.8秒），播放同步触摸平移的蒙皮半径84.14/刚体83.74，最后速度222.27、期间瞬时速度1891.34/锚点目标变化约0.98；GL错误0、正delta及输入仍真实生效，尚未定位剩余原因。默认独立配置及45直连通过不能替代该失败；最终轮合计30项29通过/1累计失败/0跳过。

在PowerShell设置`$env:MMD_DRAG_ACCUMULATE='1'`、`$env:MMD_DRAG_SUBSTEPS='3'`运行拖动测试，仅检查3子步并保留跨配置状态；结束后移除这两个环境变量。45子步纯直连累计验收使用`MMD_DRAG_SUBSTEPS='45'`及`MMD_DRAG_DIRECT_ONLY='1'`，执行后清理本次三个环境变量。测试提供已有CPU状态的目标/速度trace，不新增读回。一轮模型加载超时未产生物理结论；并发重型软件GPU测试的生命周期超时也不算成功。手机、长时运行/更多模型及性能未验收，未发布、提交或改用户配置/results。

## 独立MMD-AR GPU物理直连骨骼纹理（2026-10-12）

命令：`node --test tests/mmd-ar-xpbd-webgl-bone-texture.test.js tests/mmd-ar-xpbd-webgl.test.js tests/mmd-ar-xpbd-webgl-browser.test.js tests/mmd-pmx-helper.test.js`；面板另跑 `node --test tests/mmd-ar-web-panel-groups.test.js`。本地Chrome/SwiftShader执行真实WebGL2，测试端生成页加载真实米娅PMX；未使用CPU替身冒充GPU。

骨骼纹理2项、求解器1项和PMX helper14项最终17/17通过，零跳过：type0/1/2、暂停、模型缩放/旋转、矩阵与CPU对照、无普通帧读回、退出单次同步；父type1/子type2在门控暂停时平移+旋转一致，兼容10帧后type0子锚点恢复一致。修复前分别捕获吞根变换及0.22231375锚点误差；修复后通过。矩阵最大误差7.7858567237854e-6；50次创建/直连/退出/重置/幂等释放后geometry/texture/program由0回0。

最后模式转换修正后的真实PMX生成页复验1/1通过（205.3秒），核心合计18/18通过，零失败/跳过；覆盖默认关闭和存储选择、默认手部防穿模同步兼容提示、连续播放/暂停至少3物理帧且renderer实际读回调用不增长、UI/API诊断即时/逐帧同步及退出恢复、编辑read/T Pose、显式同步和矩阵对照、上下文丢失解绑/恢复重建、两轮CPU/GPU后端重建释放旧实例、关开物理及默认VMD重载。真实PMX矩阵最大误差7.614493370056152e-6；恢复首直连帧readbacks=0、319pass、预算9050752 bytes。不把SwiftShader帧时写作手机性能。逐像素颜色/深度/阴影、实际点击拾取和手机P95不在已验证清单。

面板8项6通过2失败，零跳过；原灯光未分类静态夹具按build过滤正式专属节点后通过，新增开关默认关闭/归属物理、ID完整保留及未知控件停止构建均通过。其余两项为高光开关状态失败、关闭相机等待定位按钮禁用超时；用HEAD测试源码在相同当前生成页复现同名失败，另列todo，不改灯光/AR运行代码迎合断言。

`npm run build:web:mmd-ar-test`成功；10项源码/测试语法、25条XPBD/编辑生成模块内容指纹通过。构建保留既有Blender大chunk提示，不作为失败。没有全仓/手机验收，不声明提速；未改正式端/Offline产物状态，未提交或发布网页、模型、APK/ZIP、配置及results。

## 正式分类与子分类标题背景透明度（2026-10-12）

面板浏览器6/6、`npm run test:mmd-performance`100/100、共享主题28/28，共134项通过，零失败/跳过。面板定向命令：`node --test --experimental-test-isolation=none tests/display-mmd-production-panels.test.js`；主题定向包括display-theme-sync/ui-theme/ui-theme-card-contrast/ui-theme-preview。使用已安装Chrome，真实正式HTML按原link顺序加载全部CSS，无启动/重启HTTP服务器或加载模型。

深色、浅色、暖色各0/50/100覆盖28分类标题和8原生子分类，按实际background-color alpha验证，按钮background-image为none、标题主题文字色与可用控件/祖先opacity=1；原禁用控件弱化及普通浅色按钮渐变保留。三滑条/output同步、change持久化37、重建页面恢复、坏值/存储禁止默认50且写失败仍回显25；SSGI/本地资源嵌套开合不误切开关，嘴型summary Enter可开合，390×740和844×390面板不越界可滚动，Canvas身份/尺寸不变。

修复前浅/暖色两项确实捕获标题残留不透明渐变；深色首次暴露测试误把disabled控件既有弱化当失败，调整仅保留既有禁用态，不改运行代码迎合断言。最初npm通用入口无法限定文件且测试隔离受沙箱spawn EPERM，单进程浏览器又因调试管道被拒；均非功能结果。用户调整权限后全部回归通过，不宣称全仓或Android真机通过。只修改CSS、测试和文档，服务代码包仍待出包，未构建发布APK/服务包或独立网页。

## MMD CPU/GPU渲染耗时（2026-10-12）

`npm run test:mmd-performance` 100/100通过，零失败/跳过：82项纯mock覆盖WebGL1/2异步/多个结果、合法零值与异常、查询容量4/所有权、disjoint、上下文失效/恢复、释放与持续驱动异常；18项性能/接入/指纹及真实浏览器验证窗口独立均值、代次失效/无旧值、CPU不含query且物理在区间外、finally异常语义、后台/模型重置与监听释放。Windows已安装Chrome运行真实DOM390px：CPU/GPU数值与不支持/失效占位、FPS与工具栏/安全区/指针、面板显示/角色隐藏恢复通过，截图已查看。

真实WebGL2 data-URL测试无HTTP服务器：timer支持，异步三角形查询返回有限非负毫秒（示例0.01024、0），GL错误0，队列≤4，reset清空；模拟contextLost后延后100ms恢复，状态重新supported、代次递增、dispose幂等。模拟恢复最初立即请求超时，测试改为事件派发后的延后恢复；生产计时器不新增等待或定时器。软件GPU只证明流程，不作为手机性能结论。

`npm run prepare:mmd-production`与`npm run build:web:mmd-ar-test`成功。固定MPL上游TLS失败后，从已发布HTTP目录取得同一版本3文件，大小/SHA-256与原清单全部一致，未改资源版本；164个非vendor/Blender脚本语法与147条模块指纹通过，GPU叶子→性能→runtime顺序及重复import去重已回归，ShadowMap注入锚点保留。

`npm run test:mmd-production` 218项211通过/6失败/1跳过；失败都为旧物理fixture解析three绝对URL时误识别web目录，找不到3rd/mmd-ar-test/three.module.js。fixture及适配依赖未改，与HEAD同名6项失败复现，另列todo，不改运行代码迎合夹具。未运行完整PMX/VRM/独立重型浏览器或手机验收，未全仓测试。新增GPU功能尚未发布或构建APK，servicePackage=true；缓存、截图与生成产物不提交。

## MMD帧率/耗时与角色控件隐藏（2026-10-12）

`npm run test:mmd-production`最终130/130通过，包括新增性能12项（采样与真实间隔、低频发布、物理异常/实例包装、后台与模型重置、VRM帧入口、真实DOM/完整CSS/编辑工具栏与安全区）。正式PMX浏览器1/1（133.4秒）与独立PMX浏览器1/1（191.8秒）通过，无pageerror，共132项。正式验证Ammo/XPBD实际耗时、关闭清值、HUD及右侧按钮/面板隐藏与恢复；原灯光/动作/MPL/真实TTS、独立Worker/风/避让与物理重建兼容。最终WEB构建及语法/diff通过，截图已检查，软件GPU耗时不作为手机性能结论。

额外`display-mmd-runtime.test.js`及rotation共24项16通过8失败；runtime单独20项12通过8失败，修改前HEAD读源码同名8项失败。旧断言未同步模块拆分/帧上下文，记todo，未为其改运行代码；不宣称全仓通过。日志、快照和截图在`.git/mmd-performance/`，不提交生成资源。独立外网同步、手机及实际GLB/VRM观感待验收。

## 正式高级动作跟随TTS（2026-10-11）

`npm run test:mmd-production` 118/118，`npm run test:mmd-production:tts` 19/19，`npm run test:mmd-production:browser` 1/1（69.5秒），共138项无失败/跳过/pageerror；最后时钟修订复核9/9动作单元。新增动作自测覆盖生成准备/失败释放、并发乱序同句关联、未发声不接管、暂停/缓冲/续播、跳播去重、手动接管及句尾爱心。扩展正式真实PMX/WASM/WAV：提前准备1动作但零自动层，发声后轨道推进；暂停差0.172ms并保持，恢复继续，取消自动层时音频/口型继续。初轮发现的启动帧延迟和暂停位置缓存已修复；普通/Agent路由及Provider原输入并发回合回归通过。

独立WEB npm构建、正式HTML内联及模块语法/差异检查通过。额外旧chat-tts-interruption仍断言不存在的displayChatTtsStop，修改前快照已无该控件，见todo，不声称全仓通过。新服务包尚未发布，手机视觉/性能待验收。


## MMD-AR高级动作单按钮与静默填入MPL（2026-10-11）

删除内置/服务器动作旁独立“编辑MPL”按钮，真实目录28个内置及测试注入后的3个服务器条目均只有动作按钮。6类动作前3次MPL折叠、后3次展开，真实动作按钮获得焦点并记录各祖先滚动位置；源码填入/实际编译后，折叠状态与焦点保持，各滚动轴偏移不超过1px；实际播放与手动预览VMD逐字节一致。快切/输入/停止迟到保护、待机原文、用户手动打开编辑器后下载/预览、纯VMD保留文本、动作库不变，以及原时长/本地优先/物理开关刷新/XPBD回归通过。

命令：`node --test tests/mmd-ar-emoji-gestures.test.js tests/mmd-ar-human-actions.test.js`，15/15通过（22.5秒）；`AASC_MMD_TEST_WEB_ROOT=<冻结构建目录> node --test tests/mmd-ar-human-actions-browser.test.js`，1/1通过（182.8秒），共16项，无失败/跳过/pageerror。保留原146符号、28模板×4强度真实编译覆盖。本地`npm run build:web:mmd-ar-test`与27条生成导入指纹通过，3个修改源码/测试语法检查通过。浏览器无关资源404不作为页面异常；真实风吹仍有原碰撞近似的残余接触，本次不变更物理算法或宣称手机性能已验收。未发布外网或构建APK。

## MMD-AR Emoji高级动作与自动MPL（2026-10-11）

57项单元（8项新增Emoji/模板/跟随兼容+7动作+22避让+20头部）及1项真实Chromium浏览器通过，共58项，无失败/跳过/pageerror。新增逐一验证146个符号/颜文字及肤色/性别/完整ZWJ、代码/引用保护、资源上限；全28模板在0/0.4/0.7/1强度共112次固定WASM编译，真实米娅17类可用Morph，默认比心双腕约±0.775/y12.494/z1.692（胸前镜像）。最终浏览器177.8秒，6类实际播放与编辑预览VMD逐字节一致；快速切换/用户输入/停止不会被迟到源码覆盖，待机源码/下载、舞蹈原15.2秒、本地优先、开关刷新/XPBD重建均通过。npm网页构建与27条生成模块相对导入指纹通过。真实风吹6帧仍有残余接触（最大穿透0.01132976），有安全回归试探、无接受；不以本次结果声称任意网格零穿模或手机性能通过。

命令：`node --test tests/mmd-ar-emoji-gestures.test.js tests/mmd-ar-human-actions.test.js tests/mmd-ar-human-arm-avoidance.test.js tests/mmd-ar-human-head-recovery.test.js`；真实浏览器使用冻结构建与`tests/mmd-ar-human-actions-browser.test.js`，排除不使用的Blender引擎资源，避免并发构建覆盖输入。符号统计只记录汇总，测试夹具不读取/写入私人聊天历史。另从HEAD加14个源码/自测片段组成只读候选，57/57再次通过（28.1秒），不依赖其他会话手动眼球修改。

## MMD-AR用户待机MPL与避让安全回归（2026-10-11，最新）

最终按用户原文：双臂bend forward 35°、双肘10°、双腕-10°，无turn，0/8秒同一idle。源码/生成MPL文本完全一致、固定WASM六轨道旋转等价、左右镜像及8秒循环通过。VMD1406字节，SHA-256 `90e66b5fcc3d17d7039ccb26931a2da4f9318017e1db89cef68f1640ecb3d014`。真实12439个蒙皮点到裙面距离0.00003457056模型单位，低于先前0.5静态余量；记录实际接近裙面，不以旧姿态或降低阈值冒充静态防穿模通过。前一版30°肘旧间距断言失败属已被用户替换的姿态历史。

安全回归先验证已显示暖启动姿态无穿透，再按600ms角速度朝原动作试探；原形状容差保留间隙，受阻回退并1/4步长重试，两侧合并最多2轮。22项避让含30/60/120fps主动回归/遇阻停留/边界噪声/双侧独立回退、短断续/600ms释放/关节限位/物理销毁/暂停空间通过，7动作与20头部回归通过，共49/49单元。命令：`node --test tests/mmd-ar-human-arm-avoidance.test.js tests/mmd-ar-human-actions.test.js tests/mmd-ar-human-head-recovery.test.js`。

只读HEAD对照：同一简化球形障碍退让但原动作仍有接触，旧实现修正11.468343°永久保持、无试回归；新实现回归至8.794732°，238轮试探/5次接受、120帧剩余穿透0。交替风吹断言允许单调回归净位移，以累计路径与净位移识别来回抖动，未以“始终不动”冒充稳定。

npm网页构建、30条Human/reply/MPL生成指纹、默认/服务器待机源码、原舞蹈/唯一开关检查通过。真实浏览器1/1通过（146.4秒），默认待机、MPL载入/预览/下载、挥手/舞蹈、开关刷新和XPBD重建均通过，无pageerror。真实风吹短采样6帧全部接触，最大修正13.7682°、最大单步0.4424°、最大剩余穿透0.00993888模型单位；没有出现安全回归条件，returnAttempts/returning均0，主动回归由受控夹具验证。刚体近似/限位仍有残余接触，不宣称真实裙面零穿模或手机性能已验收。冻结构建避免并发重建覆盖输入，总49项单元+1项浏览器=50项，无失败/跳过。另从当前HEAD依赖加本任务13文件片段组成只读候选，49/49单元再次通过（19.2秒），不依赖其他会话的手动眼球修改。手机与外网发布另待处理。

## MMD-AR服务器动作、待机与手部避让（2026-10-11）

7项动作/源码、17项刚体/IK/风吹稳定、20项600ms头部回归，共44/44受控单元通过，无跳过。命令：`node --test tests/mmd-ar-human-actions.test.js tests/mmd-ar-human-arm-avoidance.test.js tests/mmd-ar-human-head-recovery.test.js`。不将其他会话3项未提交注视测试计入本次验证。额外从当前HEAD基线与本次33文件提交片段构建只读候选，44/44单元再次通过，未依赖其他会话的手动注视源码。

真实固定WASM与米娅PMX/12439个蒙皮手部点验证：上臂贴身、肘内收、前臂外斜，腕保持Tpose掌面并镜像下压10°，手部到静态裙面最小距离0.570318；直接编译可编辑MPL与默认VMD六轨道逐帧相同。球/盒/胶囊、碰撞过滤/坐标空间、4次迭代/35°限位、30/60/120fps目标反转/弱接触出入/600ms关闭与100ms短断续保持/500ms释放、原动作接管、不可达角限制及销毁快照回归通过。

浏览器命令：`AASC_MMD_TEST_WEB_ROOT=<冻结构建目录> node --test tests/mmd-ar-human-actions-browser.test.js`。验证可见模型像素、动态名称/15.2秒原长/本地优先、全部模板及待机源码、晚到不覆盖输入、VMD暂无MPL、展开编辑/原源码下载/编译预览/默认资源与动作库不变、过期编译下载禁用、风吹真实接触、物理开关保存/刷新/XPBD重建。最终浏览器1/1通过，共45项定向检查，无失败/跳过/pageerror，约152.4秒。真实风吹软件GPU采样4帧、4帧存在接触，最大修正6.715102°、最大步长0.766802°、最大剩余穿透0.013714模型单位；每方向3秒有界采样，连续30/60/120fps由单元覆盖。待机采样求解帧时中位13.6ms/最大34.4ms，不能代替手机性能或承诺任意网格零穿模。 初轮/tmp软件GPU资源不足/固定120帧超预算已记录，现使用/dev/shm和每方向3秒/最多60帧、报告实际采样数量，不作手机性能证明。

`npm run build:web:mmd-ar-test`成功，30条Human/reply/MPL生成依赖指纹、默认待机/原舞蹈、唯一开关通过。外网发布与手机验收待处理。

扩展旧物理回归35项13通过/22失败，修改前HEAD `ea3de4b3`只读快照同名失败，涉及旧频率/设置接口/锚点及data URL相对导入夹具，另记todo；未修改旧测试/正式物理源码，不宣称全仓通过。详见服务器动作、待机风吹、源码编辑三个20261011任务记录。

## TTS 多 Provider（2026-10-11）

- 最新Qwen-Audio 3.1与豆包上下文：154/154相关回归通过、20个生产JS语法检查通过。新模型/乔小娇及三个默认开关开启；显式配置保留、新旧官方路径与自定义代理、已知WAV占位修复/普通截断拒绝、同轮用户文本/并发引用/临时与Agent配对/缺失来源/2000Unicode上限、豆包真实模拟HTTP中的additions JSON字符串和context_texts、非AI与不兼容资源隔离、只读浏览器自测均通过。真实Qwen当前账户生成115244字节上游WAV，生产speed=1处理后有效；无设备播放。npm重启后3静态脚本200、/control权威配置脱敏、新模型/路径/音色/三个enabled=true。未出新包。
- 额外旧chat-tts-interruption静态断言1项失败，当前HEAD对照同名失败；期待旧display.html内联结构，另2项通过，记todo维护。以下为历史诊断与验证记录。

- 新需求诊断（尚未实施）：qwen-audio-3.1-tts-flash/qiaoxiaojiao_v3.1旧端点HTTP400/InvalidParameter；正确SpeechSynthesizer契约请求WAV成功84524字节，但RIFF/data占位长度为0x7fffffbf/0x7fffff9b。84480字节PCM、24kHz/mono/16bit、1.76秒；诊断副本重包装后严格校验和speed=1通过，PCM相同。豆包上一句上下文已形成方案，新增生产代码/自测待确认。

- 最新Qwen/豆包错误提示：TTS Provider、手动AI、Agent与服务端并发定向回归96/96，无失败/跳过；集成52项含46项新增父子用例，验证HTTP与成功HTTP业务错误、欠费/凭证/权限/参数/配额/限流/模型、豆包共用码原因、未知码/非JSON/16KiB超限/断开/超时、无原文泄露/无缓存/无回退与成功恢复。3个生产JS语法检查通过。真实百炼调用显示`Qwen API HTTP 400 [Arrearage]：账户欠费，请检查百炼余额及 API Key 所属账户`，未拿到音频或播放。原WAV错误仍待复现；context_texts已核查尚未接入。新增源码与测试已实现；npm run restart:server后HTTP静态脚本200，/control WSS初始化成功。servicePackage=true，尚未出新包。

- 2026-10-11 Qwen API诊断：当前qwen3-tts-flash/Maia请求HTTP 400/Arrearage，无音频下载。标准524字节WAV通过，未知data长度与截断样本均复现原报错；原故障根因未确定。当时仅记录方案；本轮用户确认后已实现，最新回归见上方，原6项集成基线也通过。

用户指定模型/音色真实探测：直接调用网页适配器绕过本地白名单，qwen3-tts-flash+Maia上游4000002/0字节；同模型+网页默认音色同样4000002，QUARK_VOICE+Maia为5000005/0字节。默认组合前后分别生成97484/98924字节有效WAV，五次连接均建立且参数原样发送。未修改生产配置、未播放设备声音、未把百炼目录当网页可用目录。详见[音色核查任务](task/20261011_千问音色与Android恢复来源核查.md)；本轮仅诊断，不重复前轮回归或出包。

最新网页模型与Android恢复修复：`npm run check:chat2api`120/120、TTS相关85/85、Android JVM195/195，共400项通过，无失败/跳过；6个修改的生产JS语法检查通过。覆盖历史错误模型读取恢复、非法新模型不落盘与WS原权威值回传、模型下拉、Cookie-only及ticket更新、三个允许来源Cookie、其他Provider/一次性/过期兼容、大小写与默认端口、恶意来源与脱敏提示。Android首次两项旧ASR大文件测试因/tmp配额失败，使用项目缓存临时目录重跑后全通过，Kotlin编译成功。

本机8081已重启，实际WSS拒绝qwen3-tts-flash保存并返回不变配置、模型QUARK_VOICE；HTTP200网页含新模型选项。原事故文本实际手动入口生成8段有效WAV，13915ms、TTS失败0，未播放设备声音。尚未安装新APK或验收原始拒绝来源；minApk/servicePackage保持true。具体命令与临时目录处理见[本轮任务](task/20261011_千问音色与Android恢复来源核查.md)。以下为历史验证记录。

最新qwen-chat emoji筛选：TTS/手动/自动AI/Agent回归82/82、`npm run check:chat2api`117/117，共199项通过，无失败或跳过。事故原文的真实分句与手动handler用例只请求8段正文，4段纯表情不调用Chat2API、不缓存、不下发；肤色、ZWJ家庭、国旗、键帽及普通数字/标点边界已验证。两条普通AI实际回调及Agent队列接受null跳过，正文上游失败仍报告。其他Provider原文与WAV校验保持。浏览器回归使用独立临时目录避免/tmp用户配额，回归后清理；SelfTest仍只读、不请求云端音频。

本机8081已重启加载筛选；通过真实WSS控制端手动入口提交原事故文本，只向诊断控制端返回playOnControl并读取缓存，不播放设备声音。收到8段音频，全部HTTP200并通过WAV校验，分别33128/45682/171976/271510/434282/74356/172798/37588字节，14964ms，期间TTS失败0。6个生产JS语法检查通过；未全仓测试或构建Offline包。见[纯表情TTS任务](task/20261011_纯表情TTS空音频诊断.md)。

最新国内千问纯Node鉴权：`npm run check:chat2api`117/117、TTS及手动路径73/73通过，共190项，无失败/跳过。新增真实本地HTTP校时Cookie、通用/语音关联注册与刷新、HMAC固定向量、并发令牌消费、账号隔离/更新/闲置、令牌非法/过期/重复/错误设备、响应限长/坏JSON/401、总超时/迟到队列与16会话上限。SelfTest仍只读配置与AI语音来源，不发送外网音频。

真实账号默认服务连续生成原文本252044字节及第二句69644字节；消耗令牌后refresh一次并生成97484字节；禁止加载Puppeteer后生成123884字节，浏览器尝试0次。均校验完整WAV、未播放设备声音。默认语音路径已无Chrome或临时目录依赖。未全仓测试或Offline出包；其他音色和设备声音待验收。具体命令与证据见[直接接口鉴权任务](task/20261011_千问语音直接接口鉴权.md)。以下为前轮历史验证记录。

本轮聊天面板手动播放新增8项定向检查，实际Chat消息/流式捕获、完整控制端handler、有序调度与Provider解析、真实Chromium按钮点击和只读SelfTest均通过。覆盖私聊/Agent/临时旧历史角色、AI默认/原生、speech、客户端伪造配置忽略、非法来源、模板更新与批次快照、默认速度/音量、无主显示端控制端播放及displayIds多端。扩大回归95/95，另5个历史文件Node6/6通过，最终手动路径8/8复验，6个JS语法检查通过。本机服务已重启，实际HTTP200静态脚本包含新版来源字段，WSS配置初始化成功。命令与边界见[手动播放任务](task/20261011_聊天手动播放使用AI语音配置.md)；未全仓测试或真实云端试听。

前轮原生沿用既有生成设备/服务端开关/原生音色名称，移除新增Provider开关与ID；qwen-chat只调用Chat2API统一speech服务，不查询或保存账号。`npm run check:chat2api` 100/100，TTS及既有业务/路由/模板兼容两组41/41和76/76、扣除3项重复共114/114通过，无跳过；界面/原生/HTTP整理后最终9/9复验。

临时真实Chat2API账号库覆盖国内/国际、停用/状态/限额/无凭证、已保存策略与账号更新；真实HTTP验证Bearer鉴权、二进制WAV、无账号与错误脱敏，本地WebSocket验证正文/结束/去重/完整音频及签名总时限。真实配置写盘、原生旧enabled=false不阻断、名称接口/显示端回退/缓存满与原API兼容通过。Chromium验证原生无开关/ID/query、千问无账号选择/计时器、原生标签实际display隐藏、模板继承/显式原生、保存/失败/断线/重连和只读SelfTest；360px截图已查看。

本机服务已通过npm run restart:server重启，实际WSS初始化确认新版ttsProviderConfig且无旧字段。Chat2API默认签名仍需Chrome；远端签名成功、真实音色和设备声音待验收。未运行全仓npm test，既有chat-tts-interruption旧按钮夹具问题保持；未构建或发布Offline服务包。完整命令、边界与部署记录见[本轮任务](task/20261011_原生TTS路径与Chat2API统一语音.md)，前两轮历史测试详见原TTS及账号任务。

## MMD-AR傍晚灯光预设（2026-10-11）

37项定向自测全部通过（14项数据、2项分类/真实网页、13项屏幕光照、8项TAA），无失败/跳过；Chromium/SwiftShader验证首次补入、选择傍晚十组逐字段一致、覆盖后刷新保持、删除后刷新不复活、日光复位/刷新与原文件往返、导出全部包含完整傍晚且不含安装标记。npm run build:web:mmd-ar-test成功；6项生成导入指纹、傍晚与原记录深比较、日光默认SHA保持、模块语法及git diff --check通过。

命令：`node --test --test-concurrency=1 tests/mmd-ar-lighting-presets.test.js tests/mmd-ar-lighting-presets-browser.test.js tests/mmd-ar-screen-lighting.test.js tests/mmd-ar-temporal-aa.test.js`。新库和无安装标记旧库兼容；补入不改变选择/场景，存储失败/坏文件/满100条无局部修改且可重试；同来源ID保留用户版本，同名不同ID生成后缀。安装元数据只用于浏览器内部库，JSON格式仍v1。独立web-dist已构建，未发布外网；手机验收与此前旧面板回归待处理项保持。


## MMD-AR日光默认配置（2026-10-11）

33项定向检查全部通过（10项数据、2项分类/真实网页、13项屏幕光照、8项TAA），无失败/跳过；真实Chromium/SwiftShader验证全新上下文十组日光逐字段相等、保存值优先、坏JSON/null组回日光、完整复位/命名库保持/刷新一致，以及原文件往返与设备降档。npm run build:web:mmd-ar-test成功；5项生成模块导入SHA指纹、默认源与原文件SHA一致、模块语法及git diff --check通过。

测试命令：`node --test --test-concurrency=1 tests/mmd-ar-lighting-presets.test.js tests/mmd-ar-lighting-presets-browser.test.js tests/mmd-ar-screen-lighting.test.js tests/mmd-ar-temporal-aa.test.js`。默认源JSON与/mnt/mmd-ar-lighting-preset.json SHA-256均为2dba75ef82a7e46f4e6a23877075cfa5f11a937ec8e8ab56003f7bebc264da58（3027字节）。新默认按文件开启全AO/SSGI及2048阴影，不增加逐帧流程；软件GPU结果不替代手机性能验收。已本地构建，未发布外网，先前旧面板回归待处理项保持。


## MMD-AR统一灯光预设（2026-10-11）

29项定向检查全部通过（6项数据、2项分类/真实网页、13项屏幕光照、8项TAA），无失败/跳过；npm run build:web:mmd-ar-test成功。真实Chromium/SwiftShader完成十组逐字段往返、刷新、实际下载/上传、错误文件无副作用、能力降级、覆盖/删除、动作物理定位保持及390px窄屏折叠/无横向溢出；截图已查看。

定向命令：`node --test --test-concurrency=1 tests/mmd-ar-lighting-presets.test.js tests/mmd-ar-lighting-presets-browser.test.js tests/mmd-ar-screen-lighting.test.js tests/mmd-ar-temporal-aa.test.js`。数据检查含坏JSON/版本/字段/第二条记录失败、配额错误的原子性、HTTP ID、100条/256KiB限制和大型库回读。分类检查保留原select ID唯一，旧default/soft/bright不再生成。屏幕光照及TAA旧回归通过。

扩展tests/mmd-ar-web-panel-groups.test.js为6通过/2失败：静态夹具未同步正式页新增控件，groupWebPanels报未分类节点；校准弹窗测试等待关闭相机后的定位按钮禁用超时。原测试未调用本次预设构建适配，未改写夹具或宣称全仓通过；另列待处理。

本地网页已构建，未发布外网；手机观感/性能待现场验收。详情见[任务记录](../3rd/mmd-ar-test/docs/task/20261011_MMDAR统一灯光预设与文件导入导出.md)。


## 状态圆钮VAD与识别结果尺寸（2026-10-10）

四文件25项通过；真实RMS百分比/阈值同刻度、停录暂停及非法值，ASR共享16–36px布局、旋转和键盘高度；真实Chromium内部48px圆形、半圆填色/红线、短句放大、长结果滚动不越界、安全文本与原圆钮点击通过。截图已查看，93项最终组合及code56内外网发布已完成；手机现场待验收。

最终21文件93/93通过，无跳过。包含全部原五项、控制端卡片模式、原生音量柱/圆钮、ASR及旧顶部文字、四向旋转/300%缩放/天气和TTS弹窗。原弹窗正则因空行缩进不匹配导致提取为空，修正夹具后全套通过；无关声纹配置旧定位失败不包含本组，不宣称全仓通过。code56已发布LAN/WAN并通过全组件校验。

截图复核补充：交互组半屏自动宽度已改为显式整行宽度，长结果真实浏览器至少85%视口断言通过，修正后截图已查看；最终v56的93项组合及LAN/WAN发布校验已通过。

## 控制端模式按钮与最终组合回归（2026-10-10）

20个定向文件78/78通过，无跳过；覆盖原五项、真实原生PCM音量柱、浏览器频谱、采集/监听/资源生命周期、控制端模式按钮请求到真实服务端保存广播、保存失败/发送异常/超时/断线/重连、多设备及迟到回执。Chromium实际验证按钮只在VAD卡片、双向点击和回执等待、深浅主题、列表无入口、VAD焦点/编辑值保持；截图已查看。此前扩大检查的1项既有声纹配置定位失败已记录，本次不包含该无关夹具，不宣称全仓通过；服务包待发布，设备音频待验收。

## Native AudioRecord 音量柱（2026-10-10）

新增三项真实 PCM/绘图运行测试，与采集及语音UI四文件16/16通过。扩大至原五项、原生音量柱、采集、监听和生命周期16文件64项，63通过/1既有夹具失败、无跳过：global-voice-playback-recording-pause仍在消息分支内查找已抽到applyVoiceprintConfig的赋值，HEAD原文件也相同。新功能检查均通过，不宣称全仓通过。原生实际声音柱、暂停恢复和手机帧率待设备验收；控制端模式按钮新增方案待确认，最终包待发布。

## Offline声纹固定数据根与界面修复（2026-10-10）

9文件43/43通过，无跳过。真实声纹模块进程跨版本注册/读取/删除、默认桌面路径/显式根/不恢复旧库；真实控制页360/480竖屏三按钮避让和800横屏原位置；群聊/小爱名称、配置前空配置无虚构项；实时按钮默认开启、实际双向点击、深浅主题、权威等待/失败/断线及Offline对象恢复；主题未选中中性样例与关闭恢复均通过。初轮的浅色CSS覆盖和夹具未复位已修正，全套重跑通过。截图已核对，最新服务包待构建发布，设备音频现场待验收。

## VAD数字并入状态文字（2026-10-09）

21/21相关测试通过，无跳过。真实浏览器验证数字位于同一状态容器、无独立背景或VAD前缀，两位小数、状态/助手名、暂停与停止清空、纯文本安全、结果位置、旋转以及原按钮/角色恢复；截图已查看。未修改监听或识别判定；code52已发布LAN/WAN，931文件源字节一致/CRC/签名及完整组件HTTP大小/哈希/精确清理通过。

## 显示端ASR/VAD反馈与手动结束（2026-10-09）

8个定向文件41/41通过，无跳过。覆盖未过阈值、静音起点为空、静音未满、最短时长不足、仍在讲话的再次点击立即停止且无提取/ASR；合格提交一次、静音严格大于/最短时长大于等于边界、真实RMS自动结束与超时不能绕过静音。浏览器真实按钮验证讲话中取消及合格提交，ASR位置/长文本/安全文本、VAD两位小数/停止隐藏、旋转及Offline角色恢复通过。保留真实RMS/本端ASR回包/声纹与过期门控测试，旧监听夹具已适配底部结果路由。未运行全仓测试；手机原生录音现场待验收。code51包CRC/931文件源字节一致/签名和组件约束通过；LAN/WAN清单一致、完整组件HTTP大小/SHA-256和精确清理通过。

## 显示端语音状态按钮、助手名及Offline选择恢复（2026-10-09）

`display-voice-controls.test.js` 15/15、`display-voice-controls-browser.test.js` 1/1通过，无跳过。夹具加载正式handleTTS及语音运行时，不模拟整个按钮动作；浏览器真实点击分别验证持续模式停止本端播报并发送stop、手动模式停止后开始一次录音并显示监听中、再次点击结束。保留四方向旋转点击以及权限、模式切换、迟到ASR、采集取消回归；实际Android麦克风与ASR需设备验收。code50包931文件逐字节一致、CRC/签名/组件约束通过；LAN/WAN所有组件HTTP大小/SHA-256与签名清单通过，精确清理无错误。最终8文件34/34及聊天/会话范围16/16，共50项通过、无跳过；新增隔离真实会话写入/服务重启、连接恢复与门控，以及新文档隐藏面板的正确选择/语音目标、助手名前缀/aria-label、旧快照/null与HTML字符安全。display-chat-mmd全文件另有12项既有渲染/手势夹具失败，记录到本轮任务；不宣称全仓通过。

## MMD-AR FSR2覆盖率与空间轮廓（2026-10-09，最新修正）

新增真实GPU解析半平面参考夹具，96组覆盖比例0.5/1、12种正负角度、两种亚像素位置和透明/双色背景；直接执行生产resolve/present GLSL。先失败再修正：比例1中心RGBA最大误差255→0；最大面积偏差128.859375→30.140625；平均覆盖绝对误差0.02013870→0.00671247（约降67%）。最终输出误差0.02027482→0.00767101（约降62%）；最大覆盖重心位移为重建0.6244/最终0.6429输出像素，均在半个输入像素的单帧采样量化范围内。

原跨jitter夹具修正后仍验证六组RMS下降；部分覆盖数量仅验证重建/滤波生效，不再用增加10个像素代替空间质量验收。历史滤波方向与普通TAA保持，新修正不增加纹理目标。SwiftShader静态结果不代表手机动态画质或性能。

## MMD-AR FSR2轮廓滤波（2026-10-09）

真实WebGL静态长条测试对比FSR2最终present滤波开/关，分别跑0°/45°/90°、比例0.5/1.0和多轮jitter。alpha跨帧RMS变化（滤波前→后）：0.5比例水平/斜向/垂直为35.1389/44.7639/35.1389→34.3737/30.8670/34.3737；1.0比例为34.7781/30.7673/33.5204→33.5596/21.2193/32.3604。六种组合部分覆盖像素增加；中心RGBA固定[85,170,221,255]、`gl.getError()===0`。TAA真实GPU颜色/透明/背景揭露fixture通过，新方向滤波只用于FSR2。

最终方向修正后真实米娅模式/PNG/AO/接触/SSGI浏览器回归1/1通过，320×400输出与160×200 FSR2输入保持。该轮SwiftShader样本TAA61.6ms、FSR2 52.1ms；前轮结果明显不同，软件GPU计时受环境影响，不作收益比较或手机推断。网页构建成功，Vite报告chunk大于500kB警告。静态边缘fixture改善不保证所有动态角色/AR设备一致，实机验收待进行。

## MMD-AR TAA / FSR2模式（2026-10-09）

`node --test tests/mmd-ar-temporal-aa.test.js`：8/8通过，覆盖旧存储迁移、TAA/FSR2模式选择、内部/输出尺寸、FSR2 jitter、模式切换清历史、WebGL2旁路与PNG旁路标记恢复。真实WebGL2（SwiftShader）TAA/FSR2 shader夹具分别通过：FSR2实际32×32输入升采样到64×64输出，12帧后历史有效，中心场景颜色正确且`gl.getError()===0`。

真实米娅页面回归1/1通过：DPR2、Canvas倍率0.5时输出320×400，FSR2比例0.5内部160×200；普通TAA/FSR2切换、AO/接触/SSGI组合、历史目标数5、PNG 160×200导出及预览尺寸恢复均通过。对导出期间Canvas和真实scene render target同步观测，确保异步Blob读取时目标没有再次降为80×100。

同一SwiftShader模型及输出下，两次预热后三次readPixels+finish测量中位数：普通TAA 118.0ms；FSR2比例0.5（输入160×200，输出320×400）94.1ms。五个历史目标估算：普通TAA 4,096,000 bytes，FSR2 3,328,000 bytes，不含AO/GI/场景目标。该软件GPU单机小样本只记录事实，不推断手机性能。

`npm run build:web:mmd-ar-test`成功，Vite报告chunk大于500kB的既有警告。附带的`tests/mmd-ar-web-panel-groups.test.js`仍有1项失败（该 fixture 在组装lighting group前未纳入正式HTML已有的shadow-bias、shadow-map、fill-facing、AO-concavity节点；相关源和分组模块未修改），该组合其它15项通过、7项跳过。Android WebView/手机实际AR画面与性能仍待验收。

## MMD-AR TAA抖动参数（2026-10-09）

上传时合并远端920fca8d接触阴影偏置/alpha对齐，重新构建后六文件28/28通过、无跳过：TAA7/屏幕光照13/TAA浏览器2/接触追踪与Shader4/滤波1/刷新1。米娅四组合18542/18542/18543/18543、GLB21953；周期4/8/16/32同条件中位数129.4/128.4/129.5/128.6ms，均五目标。以下24项及性能为合并前同轮记录，不跨轮混合；合并没有改相机运行代码，之前相机2项通过。最终构建与日志见`logs/taa-jitter-merge-*`。

最终`node --test --test-concurrency=1 tests/mmd-ar-temporal-aa.test.js tests/mmd-ar-screen-lighting.test.js tests/mmd-ar-temporal-aa-browser.test.js tests/mmd-ar-camera-motion.test.js`24/24通过、无跳过；另本轮后台3项、真实刷新/接触内部1项通过，覆盖共28项。未运行全仓npm test。单位先失败再实现：4/8/16/32投影和相位循环、默认八相位手工旧基线逐值兼容、强度0/1/2、非法输入、直接改值清历史、透视/正交/AR裁切和65×97尺寸恢复。

真实网页捕获实际场景绘制矩阵与相位，不仅检查设置字段；四周期每帧场景提交数相同，强度0无偏移，修改清历史，保存0.35/32刷新、复位1/8、WebGL2禁用select且保留Canvas可调通过。GPU静态轮廓中间alpha0→150，内部颜色误差≤1，透明/AO开关/RGBA8回退[0,0,114,128]，背景[0,0,0,0]。米娅四组合18542有效像素，GLB21953；PNG与后台保持。320px分类截图已查看。

同姿态米娅、320×400、AO/接触/SSGI启用、抖动强度1/历史0.9，两次预热三次readPixels+finish的SwiftShader中位数：4/8/16/32周期128.3/128.6/127.8/128.8ms，均五目标。仅软件GPU小样本，不代表手机帧率或增大周期必然更好。

初轮28项中相机VMD等待超时，孤立重跑2/2通过；旧用例time>from+delta在接近循环duration时不可达，改为模duration推进后三处恢复/循环等待通过，未改相机逻辑。最终上述24项为修正后的完整串行复验。独立复核无功能缺陷；语法、diff及网页构建通过。日志与截图在被忽略的`logs/taa-jitter-*`，未发布外网/APK，运动向量继续暂缓。

## MMD-AR TAA与Canvas倍率（2026-10-09）

上传前合并远端PMX导出功能并重新构建。TAA/屏幕光照/GPU/真实模型20项与PMX单位7项通过；附加PMX浏览器用例先因CDP同名覆盖、等待新文件名超时失败。每轮独立下载目录保留各比较样本后，该浏览器用例1/1通过（26.37秒），实际完成参数/复制/关节修改、ZIP恢复、导出模型配贴图重载，共28项通过、无跳过。网页导出逻辑未修改；下表性能仍是原完整31项同轮记录。

最终代码经`npm run build:web:mmd-ar-test`构建后，八个定向文件以`node --test --test-concurrency=1`执行31/31通过，无失败/跳过。测试文件为`mmd-ar-temporal-aa.test.js`、`mmd-ar-screen-lighting.test.js`、`mmd-ar-temporal-aa-browser.test.js`、`mmd-ar-contact-shadow-browser.test.js`、`mmd-ar-contact-filter-browser.test.js`、`mmd-ar-screen-lighting-refresh-browser.test.js`、`mmd-ar-background-resume.test.js`、`mmd-ar-camera-motion.test.js`；设置PUPPETEER_EXECUTABLE_PATH指向本机Chromium以执行旧相机用例，没有将跳过当验证。

实际GPU检查：64²旋转平面静态轮廓的中间alpha从0增至150，内部RGB由[76,150,204]变为[77,151,204]，差≤1。颜色变蓝不残留旧色，揭露背景输出[0,0,0,0]。透明蓝色与实际AO合成TAA开/关、RGBA8强制回退均[0,0,114,128]。复核发现旧AO关闭TAA输出[0,0,193,128]，真实对照先失败，独立生成composite统一直色变换/预乘后通过。

单位18项覆盖DPR与.25/.5/1/1.5/2尺寸、限制上限、8相位与AR裁切/逆投影恢复、历史首帧/失效/异常、读写隔离/关闭释放/WebGL2旁路、PNG/rest/seek，以及SSGI基础投影切断。异步同ID重播在开始/等待后提交双重清历史，回归先失败再通过；原相机用例隐藏入口已按现有角色面板修正，并在TAA开启/0.5倍率验证VMD循环/暂停/恢复和AR接管。

真实米娅在四种接触/SSGI组合有效像素均18542，静态西施GLB21953。实际动画骨骼变化、seek失效、160×200 PNG和预览尺寸恢复、DPR1/2倍率、刷新/复位、正式分类展开及后台根position/quaternion/scale和相机position/quaternion/zoom/投影保持通过；原接触内部亮度49.5605、无遮挡211.2952保持。并发软件GPU运行曾超时，已改串行完整执行通过，不提高断言宽容度。

固定米娅姿态/相机、DPR2、AO与低质量接触启用/GI关闭，两次预热后三次测量，readPixels+finish强制GPU完成。以下为最终同轮SwiftShader中位数，包含全部绘制成本，仅说明这台桌面软件GPU结果；样本少且环境负载影响明显，不能推定手机收益。

| Canvas倍率 | 实际像素 | TAA关闭 | TAA开启 | TAA五目标额外存储 |
|---|---|---|---|---|
| 0.5 | 320×400 | 58.8ms | 69.0ms | 3.91MiB |
| 1 | 640×800 | 121.3ms | 163.8ms | 15.63MiB |
| 2 | 1280×1600 | 297.0ms | 757.9ms | 62.50MiB |

存储按三张HalfFloat RGBA和两张RGBA8深度计算，不含AO/GI/场景目标、驱动和其它缓冲。默认TAA关闭/倍率1；没有完整骨骼/morph速度矢量，快速发片/衣服残影、WebView帧时、实际AR及操作系统后台仍需实机验收。独立复核两项P2已红测修复；语法与diff检查通过，未运行全仓测试、构建APK或外网发布。

提交前将倍率移至分辨率标题下一行，避免窄屏flex挤压；再构建后单位/屏幕光照/TAA浏览器20/20通过，实际320px页面滑块左右边界在面板内，顶部与分类截图已查看。布局调整不改变渲染代码；上表保留同轮31项验收时的性能读数，不混合不同时段样本。

## 显示端监听开关与语音状态按钮（2026-10-09）

新增 tests/display-voice-controls.test.js：15 项覆盖六状态、显示端独立配置和保存失败、打断与单次提交、声纹过滤、模式/权限/暂停/断线后的过期结果、异步麦克风取消与启动去重、播报恢复以及服务端不重复处理。结合相关语音、资源、旋转、设备状态和 Offline 会话同步，定向 31/31 通过。浏览器独立夹具 1/1 通过，执行正式舞台/控件/CSS，验证横竖屏、四角旋转、居中及点击。合计 32 项；浏览器不加载真实模型或实际麦克风，手机 Native AudioRecord 与实际 ASR/TTS 仍需设备验证。

已有 display-chat-mmd.test.js 50 项中 38 通过、12 失败；用 HEAD 的本次受影响源码替换读入后，12 个失败完全一致（AR、补光、MMD 指针/枢轴旧契约），本次无新增失败。不是全量 npm test 结论。临时浏览器目录改用用户缓存 TMPDIR 后成功启动；启动失败会明确跳过，页面/断言失败仍报失败。

## MMD-AR PMX文件导出（2026-10-09）

`node --test tests/mmd-ar-pmx-export.test.js`：7/7通过。独立手工二进制夹具覆盖PMX2.0/2.1、UTF-8/UTF-16、SDEF/QDEF、软体、物理坐标与上下限、索引1→2字节扩展、冲量/软体删除和重排、新建无骨骼刚体与关节、源身份跨工程重建和损坏输入；兼容输出再由Three.js原MMDParser独立回读。

真实模型：实际MMDLoader GeometryBuilder生成编辑参数后，米娅及`/mnt/mmd/pmx`四个雪初音的未编辑导出全部逐字节一致；质量/Z位置改变后的原字节扫描值正确，原物理段外字节一致。源码语法、diff检查及网页构建通过。

`tests/mmd-ar-pmx-export-browser.test.js`提供完整按钮下载、属性编辑/复制、关节K、ZIP保存/打开及导出PMX配贴图重新加载回归。当前Chrome/Chromium在启动阶段退出，打包Chrome错误为`Target.setDiscoverTargets: Target closed`；没有进入页面，不能声明浏览器交互通过。桌面及手机/APK下载、PMX Editor打开待人工验收，任务见`3rd/mmd-ar-test/docs/task/20261009_MMDAR网页导出PMX.md`。

## MMD-AR接触投影优化与独立alpha保边模糊（2026-10-09）

`tests/mmd-ar-contact-shadow-browser.test.js`四项通过：执行旧GI60组、新正交54组、新透视84组，合计198组真实生产GLSL输入。除正/反连续交点、薄表面、晚段、厚度外轮廓、自遮挡/背景外，覆盖朝相机、屏幕边缘裁剪及真正到达近平面。完整SSGI/滤波/颜色、历史深度与接触范围归约五类shader链接通过，16个采样器符合WebGL2最低数量。

`tests/mmd-ar-contact-filter-browser.test.js`真实GPU执行接触alpha和GI RGB两模式，平面尖峰平滑，深度阶跃/法线折面/背景不串暗色，另一通道保持。精确5×3奇数深度归约覆盖单像素薄片、背景混合及边缘夹紧，near/far向外量化确实包住全部原像素。单位12项检查两组默认/夹取/显隐/存储/复位、串行ping-pong、每帧当前深度、奇数/DPR尺寸、关闭释放及异常目标恢复；上述17/17通过，无跳过。

补充float32整数深度码边界32767/65535后，原归约严格包络断言失败；乘法舍入使ceil码仍可能低于真实深度。near/far各额外向外扩一码并夹紧、背景near保留1后通过；该最终精度补丁在下述性能比较之后，已重新构建/质量回归，未复测性能。

最终重建后实际米娅模糊/刷新1项通过，亮度不变；相关后台/清单/模拟轨道3项通过。连同算法、设置和GPU17项，累计定向21项全部通过，无跳过；不是仓库全量测试结论。最终保守量化补丁只读复核通过。

真实米娅刷新用例增加接触3轮/第三轮半径4存储与展开，DPR1/2角色实际像素、完整viewport；固定近景强度1/距离3/30步比较0/1/3轮。脖子亮度关闭118.4264，0轮48.6027，1轮49.5605，3轮49.9570；无遮挡胸部均211.2952，重复静态帧与1轮完全一致。追踪本身覆盖内部，滤波不以扩散代替遮挡。完整网页构建通过，本地新shader与生成shader SHA-256一致。后台资源与预览回归单列，既有仓库全量失败记录仍保留。

独立复核发现并验证P1：固定起点deviceDepth偏置与最终物理bias不一致，朝相机的交点全部拒绝；已按各探针局部w换算偏置并统一细化/确认。新增朝相机回归在修复过程中确实失败后通过，后续复审P1已消除，无新增确定缺陷。真正近平面补充方向为normalize(.45,0,1)，遮挡从NDC -.38起，平面-.3/-.15，4–64步均通过。

软件GPU性能对比使用可选`MMD_AR_COMPARE_BASELINE=1`夹具，与提交aee7d27b的原模块比较；固定模型/相机/768×752，包含范围归约、滤波与AO/合成。初次仅gl.finish测得1ms提交时间不足以说明完成，已改为读回像素强制完成。12/30/64步总耗时中位数：旧557.0/583.5/608.9ms，新0轮565.5/571.2/597.6ms，新1轮607.8/621.2/650.4ms，P95见任务。30/64步粗筛约减2%，12步约增1.5%；默认一轮相对新0轮增7.5–8.8%，未观察到大幅总帧率提升，不以软件GPU代表手机收益。设备同视角发际/衣领/透明边界及真实GPU性能留待现场，未发布外网或构建APK。

## MMD-AR后台自动清理与显式复位（2026-10-09）

`node --test tests/mmd-ar-background-resume.test.js`在Windows使用Puppeteer已安装Chromium，HTTP夹具提供CSS/JSON正确MIME，退出时关闭所有连接。两个浏览器用例实际执行、2/2通过，无跳过。

合并远端版本化模型资源更新后新增生成清单检查：模型/动作URL必须以`./mmd/`开头且本地文件存在。旧网页转换不识别64位版本目录，清单检查失败且真实模型加载超时；补网页构建转换后最终3/3通过（1项清单、2项浏览器），重建及追加复核通过。夹具没有伪造版本化模型API，保证验证独立静态站点的实际资源加载。

真实米娅冻结动画/物理后实际平移80/40像素、缩放1.8及调整相机方向，比较两轮visibilitychange、pagehide/pageshow和resize前后的模型根position/quaternion/scale与相机position/quaternion/zoom（容差1e-5），覆盖蓝框标记与共享直接复位分支；恢复画布可见像素>1000。校准摄像头权限延迟返回的真实canvas轨道在隐藏及重复pagehide后ended，位置/倍率保留；真实AR相机仍退出，显式手动停止仍复位zoom=1/根X=0。模拟定位运行时旧视频轨道ended、前台新轨道ID不同，手动停止后不自动重启。

原实现真实模型根X由1.739变0而失败；扩展测试又发现一概跳过idle适配器复位破坏手动停止，改为自动清理显式传标记、普通取消默认复位后通过。Web构建及独立代码复核通过。扩展相机/重力8项为5通过/2失败/1跳过；两项动态import回调缺失在HEAD旧源码基线也失败，VMD旧浏览器发现路径导致跳过。未运行本轮全仓测试；手机系统后台及原生SLAM资源释放需设备验收。

## MMD-AR接触阴影反向穿越与内部像素回归（2026-10-08）

`tests/mmd-ar-contact-shadow-browser.test.js`执行真实生产GLSL：4/12/20/30/32/64步共60组检查，覆盖正向/反向连续交点、单向及双向厚度外轮廓跳变、自遮挡/背景。反向仅在接触策略true时命中，GI策略false保持旧行为；完整SSGI、Reduction/HZB及滤波Shader编译链接保持通过。旧实现在反向交点4步用例失败后才改源码。

`tests/mmd-ar-screen-lighting-refresh-browser.test.js`追加真实米娅强度1/距离3/30步：先等待resize节流结束，再冻结物理/动画、恢复绑定姿势与固定近景，直接读画布比较关闭/开启效果。脖子内部9×9区域亮度至少下降15%，无遮挡胸部变化小于3/255；避免把只看到模型、错读动画后的坐标或整体压暗当作修复验证。原刷新、DPR1/2、正式分类、64步存储检查继续执行。

定向13/13通过、无跳过；Web构建通过。真实内部亮度118.43→48.60、无遮挡胸部211.30→211.30；临时仅关闭新反向策略后内部用例失败，恢复后通过。设备观感、透明多层及手机GPU性能仍待现场验收。前轮全量既有失败记录保留，本轮仅运行受影响的接触阴影/屏幕光照定向回归，不把它等同全仓库自测通过。

## MMD-AR独立接触采样、正式分类与刷新回归（2026-10-08）

`tests/mmd-ar-screen-lighting.test.js`覆盖旧质量迁移、非法/越界/小数归一化、整数显示与持久化/复位，以及独立接触64步与SSGI32步同时传入。`tests/mmd-ar-contact-shadow-browser.test.js`真实生产追踪函数7种深度×4/12/20/32/64步共35组，包含64步后段交点、自遮挡/背景/厚度拒绝；完整SSGI及Reduction/HZB/滤波Shader编译链接通过。

`tests/mmd-ar-screen-lighting-refresh-browser.test.js`真实加载米娅，开启两效果后刷新，直接读取角色像素和完整480×640 viewport；真实鼠标展开下方正式接触阴影、间接光/SSGI分类，修改64步并验证刷新恢复，DPR2仍保留逻辑viewport且物理画布宽960。HTTP夹具提供正确CSS MIME，退出时关闭浏览器和HTTP连接。

网页构建通过。全量1263项中本次13项通过；全量1083通过、159失败、21跳过，不能视为仓库全量绿色。既有环境/路径失败及挂起处理见`3rd/mmd-ar-test/docs/task/20261008_MMDAR接触阴影独立采样步数.md`。手机阴影观感与真实GPU帧耗时待验收。

## 六轴IMU共享3D网页（2026-10-03）

`npm run test:imu:six-axis-test`：11项全部通过（9算法/轴向/相机、1真实WS、1Chromium界面）。算法测试真实生成测量并积分，覆盖组合旋转/位置、默认匀速不清速度、静置/六面校准、固定种子噪声对照、时间缺口/缺轴、手机自然轴映射、右相机位移跟随、航向重置保留倾斜及暂停共享时间。WS测试实际双源/观察端、晚加入、所有权/顺序拒绝与断线。浏览器测试真实鼠标拖动XYZ箭头/旋转圆环、相机偏移不变、数据关闭后左侧冻结、390px手机布局和事件适配/共享，不通过写估计位姿绕过算法。

Android实测SM-N9500/Samsung Internet，ADB localhost可信上下文，约60Hz、3.5秒208真实样本、静置校准成功；独立观察端70帧/最新205样本。实际移动距离/轨迹、手机六面动作、iOS和长时间性能留待现场；模拟误差不能作为真机定位精度。源码语法与变更空白检查通过。

## MMD AR正式刚体受风同步回归（2026-10-02）

新增tests/mmd-ar-production-wind.test.js，核对正式/测试数值模块与XPBD包装同源，以及正式Ammo经共享构建重复适配不重复声明。真实正式Ammo/XPBD覆盖强风、旋转缩放、type2位置驱动及重复释放。定向风/光照共20项通过；独立网页构建与59脚本/4内联/40指纹检查通过。生成Ammo/真实米娅XPBD及首次加载PMX/光照浏览器另外11项通过，合计31项无失败/跳过。签名服务包code46的ZIP/922文件源码一致性、RSA签名、LAN/WAN全组件HTTP大小与SHA-256通过，旧版本精确清理无错误；两端manifest字节一致且code HEAD均200。正式手机观感与全功能现场验收待执行。

## MMD AR光照方向函数作用域回归（2026-10-02）

5项通过：mmd-ar-light-direction.test.js四项执行真实模块、主运行时创建/解构及主补光定位语句，覆盖六个方向轴、默认31/46、数值异常/夹取、重新定位及尺度；mmd-ar-light-direction-browser.test.js在Chromium/SwiftShader首次加载真实米娅PMX并更新主补光，约31秒、pageerror为0。npm网页构建及59脚本/4内联/40指纹检查通过，本地web-dist已更新。用户要求后，修复及回归连同共享拆分纳入本次提交；未构建APK或发布外网。

## 刚体衣服受风改进（2026-10-02）

Ammo/刚体XPBD已接入球/盒/胶囊代理迎风面积、相对受力点气流、连续空间阵风和子步稳定阻力；原风强度0–30、经纬度/阵风控件保持。type2保留位置驱动及原角加速度限幅，风关闭保留已有速度。顶点布料模块未修改，未实现遮风/绕流；强度为模型效果等级，受风量与旧质量×强度路径不同，可重新调节。

24项定向自测通过（tests/mmd-ar-physics-wind.test.js及mmd-ar-rigid-wind.test.js），含真实Ammo/XPBD、米娅、生成Ammo、形状朝向、同速/逆风、强风微小质量、跨频率、type2及64次创建销毁。先用已提交基线叠加本任务源码快照通过npm网页构建及43脚本/4内联/34指纹校验；共享迁移修复后直接工作区构建通过，59脚本/4内联/40指纹校验通过，本地web-dist已更新。未发布外网或构建APK，手机观感/性能待验收。


## TMP14自动分组顶点布料静态检查及人工验收（2026-10-02）

本轮仅现有npm网页构建及静态检查，未新增或运行测试、物理模拟、浏览器或真机。7源/8生成/4内联语法、27导入/22指纹、6控件唯一、三选项/基准3–180/default45与3模块源生成一致通过。实际效果和性能仍待验收。

- [ ] 按Loader最终type1/2+蒙皮权重>=0.5自动组，材质只标注，包/金属/毛毛可关闭；无物理候选时清空旧组。
- [ ] 青色固定/橙色自由点；静态接缝及直接六轴全锁根部固定，type2非全锁/自由下摆/呆毛末端不自动锁死，无固定组默认关闭。
- [ ] 独立组开关按模型保存，组变化复位到当前动画；共享骨骼部分覆盖保留原驱动且选区不会双重蒙皮，其他部分继续Ammo。
- [ ] 球/盒/胶囊代理、碰撞掩码、强风/风关闭/阵风及旋转，3/5/10/45子步的固定边、穿透和耗时；首版无自碰撞允许层间互穿。
- [ ] UV接缝/正反重叠、表情位置及材质morph、透明度/光照/阴影/AO；原几何关闭后恢复，AR旋转/缩放及角色移动无重复缩放。
- [ ] 暂停/后台/恢复、快速旋转物理门控、模型/VMD/求解器/物理开关；初始化失败回滚、双helper所有权、预览/clone/native资源回收。
- [ ] 三种求解器和旧偏好迁移、存储受限/损坏、状态数量/耗时、隐藏面板停止DOM刷新、手机内存与帧率。
## MMD AR阴影像素对齐与移动跟随（2026-10-02）

十项阴影定向单元通过，新增真实Three双光/四档整像素及连续100帧亚像素移动、注入跟随/平移不重复拟合/缩放和复位用例；默认倍率仍1，基准半幅减半断言通过。每次先还原正交基准中心，避免连续小移动的补偿冻结相机。网页构建成功，40生成脚本/4内联/28指纹导入检查通过。真实PMX浏览器回归通过（约347秒），覆盖四档真实网格、倍率宽高/预览覆盖、真实translateModelByPixels移动、setArPose位置/缩放、resetArPose复位、保存和GPU资源回收；两项提交片段面板静态检查通过。手机阴影闪动和裁切观感待验收。

## MMD AR阴影相机范围倍率（2026-10-01）

八项尺寸/预览/相机定向自测通过，新增倍率归一和真实注入拟合投影两项：0.1/0.5/1/2、0.01取整、非法/旧偏好回1，两灯正交范围及投影矩阵等比变化，往返与重复拟合不累乘，近远裁面仍由原自动范围计算。生成网页构建与40脚本/4内联/28指纹检查通过。真实PMX浏览器回归通过（约265秒）：0.1/0.5/1/2投影、缩小范围提高角色覆盖、重新拟合不累乘、尺寸/GPU资源保持、刷新恢复0.5与默认复位1，主补光模式及预览隐藏/关闭回收通过；提交片段的两项面板静态检查也通过。自测HTTP服务器补充text/css响应，确保浏览器加载真实面板布局。手机裁切观感尚待现场验收。

## MMD AR阴影尺寸及ShadowMap预览（2026-10-01）

`mmd-ar-shadow-map-size.test.js`六项通过：四档/坏输入/设备降档、map/mapPass幂等释放、整图Y翻转/掩码覆盖统计、关闭/折叠/屏幕外不分配和4Hz复用、GPU异常状态恢复、面板及唯一锚点清理。`mmd-ar-shadow-map-browser.test.js`一项真实PMX回归通过：四档实际生成、两灯/复用/关闭、角色及空白像素、比例/实际尺寸、折叠停读回、启用增加一个预览目标、关闭回收、连续换尺寸不累积贴图、2048刷新恢复/1024复位。初期测试未await异步关闭物理而触发模型重载干扰统计/等待，修正测试顺序后通过。面板4项相关回归通过。

npm网页构建通过，40生成脚本/4内联及28指纹导入核对通过。仅测试网页构建，未重新打包APK或真机性能验收；固定256²读回、最多4Hz，手机高档位阴影及实际CPU/GPU开销待验收。

提交片段的完整ID静态检查补齐HEAD已有物理后端两个控件，并将已有最低纠错/子步值的旧30断言同步为当前3，避免旧夹具误报；完整ID及未知控件拒绝两项复验通过，未知控件用例与前述回归重复计一次。

## 2026-10-01 MMD AR关节六K轴图形（人工待验收）

本轮追加静态通过：关节轴与原RGB选中轴透明队列/opacity1，99/100/101顺序；6源/5生成/4内联语法、19导入/16指纹、3源生成一致。只读米娅261关节的1566个K值全0；无新增或运行测试/模拟。

- [ ] 球遮挡开关开/关及遮挡透明度0/50/100%时，RGB轴/K轴/实际标记都在球后叠加，尺寸保持球尺度。
- [ ] 米娅K轴全灰，硬限位仍显示，白/红实际标记与灰K轴可辨识。

本轮仅网页构建和静态结构检查，未新增/运行测试、物理模拟或真机验证；模型旁文字卡片已替换，面板保留读数。

- [ ] 平移XYZ直箭头/短刻度1/2/3，旋转XYZ小/中/大圆弧，六K独立颜色、两组固定对数色阶，K0/同正值/全0。
- [ ] 区间和端点、范围弧和端点、锁定菱形/自由虚线；不因K0取消硬限位。
- [ ] 选中仅归属关节、不显示下一节，兼容反向A/B和无亲缘第二端归属；多个自身关节、空关联、取消选择全量。
- [ ] 新关节轴与原RGB选中轴均和球同尺度，大小倍率/模型旋转缩放后局部轴方向及锚点。
- [ ] Ammo/XPBD真实位移十字/角度指针，白色实际和红色越界或超显示范围；物理关闭未模拟且无实际标记。
- [ ] 平移图形归一范围与面板精确值，非零锁值、反向/全圈旋转、Euler跳变。
- [ ] 默认关、本地保存、关闭/隐藏模型不读取姿态绘制，面板隐藏只停止DOM刷新；模型/VMD/后端切换清缓存和资源。
- [ ] 手机全量图形密度及两个批次的耗时，无Canvas文本，无逐关节独立draw call。


## XPBD全锁绑定不向末端传递静态检查（2026-10-01）

本地web-dist已重建，npm run build:web:mmd-ar-test退出0；10源/10生成模块、5段内联脚本/importmap语法、25本地导入、20内容指纹及4控件唯一性检查通过。rigid源与生成内容除依赖指纹外一致，静态锚点集合没有扩展/BFS；Ammo/XPBD两个选项与基准3–180/step1/default45保持。未运行或新增测试、物理模拟或设备验证，实际摆动/限位残差与手机耗时待现场验收；未APK、提交或发布。

静态核对createAnchoredBindings只读取原staticAnchors，静态/动态两侧门控及重复绑定去重存在，没有queue/graph/staticAnchors.add，rigid源与生成内容一致。只读米娅拓扑的直接绑定对应21体，原递归规则为30；未创建物理实例或推进模拟，未将该统计当作运行时运动验证。

待人工验收呆毛4及呆毛2/3、包1～6动态响应，同时保持呆毛1/右側髪_0_1和包0/7固定；覆盖自身PMX限位、部分锁轴、反向/非零值、碰撞/风、reset/模型/VMD切换与手机耗时。以下整链绑定章节为较早检查记录，当前以本节为准。

## THREE-XPBD移除静态检查（2026-10-01）

用户确认后完成移除，执行`npm run build:web:mmd-ar-test`退出0，仅构建及静态检查，未新增或运行测试/物理模拟/设备验证。10源模块、10生成模块、5段内联脚本/importmap语法通过；25本地模块导入和20内容指纹正确，4个相关控件唯一，求解器仅ammo/xpbd，基准3–180/step1/default45。生成目录无第三后端模块/vendor文件，helper无第三实例导入；Display/runtime生成代码包含将旧three-xpbd输入规范化为xpbd的共享函数。

待人工验收旧偏好刷新迁移与存储受限、Ammo/XPBD切换及失败回滚、骨骼/碰撞体/动作复位、模型/VMD切换与手机耗时。呆毛模型和全锁规则保持，旋转范围另行讨论。本地web-dist已同步，未APK/提交/发布；下面关于三后端及固定vendor的检查属于此前历史记录，当前以本节为准。

## 自写XPBD通用全锁与部分旋转锁轴静态检查（2026-10-01）

仅执行`npm run build:web:mmd-ar-test`和静态检查，未新增/执行测试、物理模拟、浏览器或设备验证。9个源模块、29个生成模块、5段内联脚本/importmap语法、62处本地导入、24处内容指纹和4个控件唯一性通过；基准3–180/step1/default45、rigid源与生成内容一致、锁轴提示进入HTML，固定上游核心目录three-xpbd-c7bec6aaaf1e保持。源码与相关文档差异空白检查通过。

人工待验收：米娅右側髪_0_1与其他发根锁定随头部；后续链/部分旋转锁轴与自由轴、非零锁值、反向和多段全锁、无静态锚点动态链、多关节耦合残差；type0/1/2、旋转/缩放/骨骼回写、风/碰撞/静摩擦、reset/暂停/换模型/VMD/刷新及3/5/10/45子步手机耗时。检查诊断anchoredBodyCount与锁轴投影信息、面板额外纠正提示。静态检查不能证明实际锁轴误差或性能已合格。

## 自写XPBD完整效果对齐静态检查（2026-10-01）

仅执行`npm run build:web:mmd-ar-test`和静态检查，未新增/执行测试、物理模拟、浏览器或设备验证。

9个源模块、29个生成模块语法、5段内联脚本/importmap、62处本地导入、24处内容指纹及4个控件唯一性检查通过；基准滑条3–180/step1/default45、两个自写模块与生成内容一致。两个优化源模块与生成模块除依赖URL指纹外完全一致，上游vendor指纹目录three-xpbd-c7bec6aaaf1e未变。改动及本轮相关配置/spec/design/task/todo差异空白检查通过。

人工待验收：同模型动作和子步设置下，对照两后端静止抖动、摩擦滑移、胶囊/盒侧面支撑、关节/弹簧、强风、type0/1/2、分组与相连禁碰；覆盖3/5/10/45子步、不同画面帧率、实际手机物理耗时、刷新/切换模型/VMD/开关及真实接触诊断。静态检查不能证明“精度相同”或“保持原速度”。未打包APK、提交或发布。

## MMD AR基准下限3静态检查（2026-10-01）

用户最新指定下限3，步长1/default45/max180保持；4个配置/提示源码和web-dist同步。npm网页构建通过，6源/10生成模块/5段内联或importmap语法、4控件唯一、24导入指纹及三处公式/滑条一致性通过。仅静态检查，没有新增或执行测试；已有1/2偏好恢复和低子步实际效果待现场观察。当时自写XPBD仅源码分析；完整方案实现与检查见上方最新记录。

## MMD AR基准下限1静态检查（2026-10-01）

按用户明确要求下限开放1、滑条步长1，默认45/上限180保持；Ammo参考Hz和两种XPBD子步数仍共用参数。仅执行npm网页构建及静态检查，不新增或运行测试。6源文件/10生成模块/5段内联或importmap语法通过；4控件唯一、24导入内容指纹一致，滑条1–180/step1/default45及ESM/Display/面板归一化公式静态一致。物理Hz规则未修改。

待人工比较1/2/5/10子步的动作、接触、强风及帧耗时，刷新/切换模型/VMD/求解器保持小整数，Ammo低参考Hz保持可用；本轮未做设备验证、APK/提交/发布。

## THREE-XPBD第三后端静态检查（2026-10-01）

本轮未运行或新增测试；只执行`npm run build:web:mmd-ar-test`与静态语法/导入检查。29源/核心模块、28生成模块、5段内联或importmap语法通过；4控件唯一，三求解器选项齐全，62处本地模块导入解析与24处内容指纹一致，两源物理类离线导入通过。构建校验固定上游ESM哈希，运行闭包没有Game/World/GUI依赖或远程资源。

待人工验收：三项保存/刷新/切换失败/物理开关、模型/VMD/暂停/恢复、PMX type0/1/2与骨骼回写、六轴限制与弹簧、碰撞掩码及相连禁碰、凸球/胶囊/盒/快速运动、风及实际刚体/接触诊断。10/45/180子步、不同帧率和手机耗时需同条件比较；静态检查不证明物理效果或性能。

## XPBD关节速度约束与静止接触减抖静态检查（2026-10-01）

`npm run build:web:mmd-ar-test`完成；4个源文件/12个生成模块/5段内联或importmap语法通过，4相关控件唯一，21处相对导入指纹一致。碰撞/核心/PMX适配指纹为`bb7766640f74` / `b8ceec30f33c` / `a46ffd9df1a8`。

静态核对：位置与速度共享关节线/角坐标梯度及惯量；锁定轴投影相对速度，自由轴/范围内部保留，边界只限制继续越界速度，type0/2驱动线速度由零逆质量保持。接触带进入SAP和球/胶囊/盒窄阶段，位置只修正超容差穿透，正间距允许闭合；低速反弹阈值含固定下限、实际重力步长和容差速度项。每子步仍单轮位置/速度阶段，无新增子步参数、全局阻尼或休眠。

未新增或执行自动测试，也未验证真实物理运动或手机性能。仍需人工确认静止衣服/头发及动作接触抖动改善、锁定/范围/自由轴、type0/1/2、形状尺度/高恢复系数/强风、10/45/180子步和不同画面帧率，不能据静态检查认定抖动已消除。

## XPBD每帧子步与基准下限10静态检查（2026-10-01）

`npm run build:web:mmd-ar-test`通过；检查7个本轮源文件/12个生成模块及5段内联脚本/importmap语法，4个相关控件ID唯一，基准HTML min10/max180/step5/default45；21处相对导入指纹一致。生成核心/PMX适配/共享基准指纹分别为`b421bb90c31a` / `848eb1725b17` / `8b802f71a249`。

静态核对：XPBD以基准数值作为每帧N子步，h=有效delta/N，每子步关节/接触各求解1轮、清零lambda、重新积分/插值/碰撞/速度回算；不读取物理Hz步长。构造与实时setter共用10–180规范化；面板复用控件按模式显示单位/当前子步数，XPBD禁用物理Hz，切回Ammo恢复。未新增或执行测试，未做浏览器或手机运动验证；待人工覆盖10/45/180子步、不同帧率、强风/接触/骨骼驱动、暂停/VMD/刷新和两求解器切换。

## MMD AR可选XPBD刚体求解静态检查（2026-10-01）

本轮未新增/执行自动测试，也未做浏览器运动或手机验证。`npm run build:web:mmd-ar-test`完成，检查9个源文件/11个生成模块及5个内联脚本/importmap语法，2个求解器控件ID唯一、21个导入指纹一致。生成的碰撞/核心/PMX适配指纹分别为`ed4c8726663b` / `eebf8831025e` / `a7367fbcfcc4`。

静态核对：物理工厂根据physicsSolver创建独立XPBD或原Ammo；XPBD跳过Ammo加载，失败向上抛出以便选项回滚；首次加载前读取偏好；普通创建和手动VMD重建都传入solver。XPBD诊断读取JS姿态和接触，不调用Ammo指针；临时物理坐标用finally恢复模型P/Q/S，风沿用共享规范化模块。

人工验收仍需覆盖：真实模型长时间稳定性/三类形状及六轴限制/零质量/type0/1/2、边界角度和不同模型尺度、强风、模型旋转及暂停恢复、开关与刷新/换模型/换动作、选中骨骼接触/刚体质量显示、同条件性能对照。离散碰撞没有CCD；本轮不把静态检查记录为物理效果验证通过。

## 非日志/非模型提交检查（2026-10-01）

六组定向测试：`mmd-ar-local-assets`、`mmd-ar-rigid-body-debug`、`mmd-ar-skeleton-debug`、`mmd-ar-web-panel-groups`、`display-pmx-ao`、`display-mmd-ar-production`；38项中31通过、7失败。骨骼6项在夹具初始化时因缺少`renderer.capabilities.isWebGL2`失败；本地资源1项仍断言物理默认65Hz，实际90Hz。此轮仅提交现有改动，未修改这两类测试；待处理记录在todo。23个源文件语法及代码/项目文档差异空白检查通过；原始笔记和第三方许可证保持原格式，完整差异空白检查仍有这些文件的格式提示。未重新构建APK或执行原生/手机测试。

## MMD AR风力上限30（2026-10-01）

14项风场定向测试通过，新增覆盖30/31/999等明确上限，ESM与经典Display均规范化到30；强度30和0.3在30/90/180Hz与30/60/144画面FPS各模拟1秒，速度分别约−213.2106与−2.132106，符合原连续外力公式及缓动积分。强度30阵风下type2局部位置/线性因子保留、极小惯量风矩限幅；偏好强度30恢复、异常池回收、64轮native释放与真实米娅90/180Hz各2秒强风有限通过。网页构建及35脚本/4内联/21指纹检查通过；实际LAN控件max30、手动30/实际物理30、API31截断30与刷新恢复30验证通过，无页面异常，未打包APK，手机强风观感与CPU另验收。


## MMD AR物理风场（2026-10-01）

58项定向自测通过：风14（真实Ammo/参数/经纬度/阵风/存储/64轮销毁/真实米娅）、稳定性16（注入风的真实物理类，默认关闭仍保持原旋转修复及20秒米娅结果）、子步6、生命周期6、动作8、面板8。跨30/90/180Hz及不同画面FPS恒风吹1秒，x速度均约−2.132106，差低于3e-7；type2保留位置/线性因子、微小惯量风矩有限、零偏移无虚构转矩，异常归还池向量。

实际LAN页面默认风关0.3/0/0/0，输入0.5/经45/纬30/阵50后当前物理同步且164动态体受风；恢复默认VMD后新物理保留同值，刷新保持，关闭强度清零但已有速度保留，损坏存储回退默认，无页面异常；各状态native对象数1198保持。网页构建及35脚本/4内联/21指纹通过。真实米娅2秒90/180Hz有风/无风姿态均有限，墙钟受JIT与并发影响，不据此宣称风改善性能。未打包APK，真机风效果与帧率待验收。



补充非单位缩放及旋转枢轴用例，修正测试夹具将Three.Vector3分量误作方法后单项通过；最终58项唯一测试通过。独立暂存面板夹具也补入HEAD既有补光/骨骼遮挡7个控件ID，两项静态分组复验通过。
## MMD AR默认纠错45Hz与物理90Hz（2026-10-01）

51项定向回归通过：rate7、stability16、substeps6、lifecycle6、motion8、panel8。全套原面板1项因夹具遗漏工作区已有控件失败，同步后单项通过；其余49项通过，新增显示层归一化1项通过。真实Ammo默认unitStep=1/90、参考45、六轴ERP约0.275431；显式65仍恢复，蝴蝶结旋转回写及20秒米娅180Hz静止等回归通过。

网页构建及34脚本、4内联、19相对指纹通过。Puppeteer在用户LAN地址验证fresh90/45、manual180/130、saved180/130、invalid90/45、before-reset180/45、reset90/45，真实六轴ERP与公式一致且无页面异常。未打包APK，手机实际布料手感/性能待验收。


## MMD AR补光范围与骨骼遮挡处透明度（2026-10-01）

12个源/生成模块与5段内联脚本/importmap静态语法通过，网页构建成功；3个新控件HTML各1个，辅助模块→骨骼→runtime内容指纹匹配。生成代码包含设置/模型身份同步范围、遮挡不透明度重建补发、独立角色深度捕获和仅球深度预绘；AO算法未改。未新增或执行测试，没有运行时shader/页面交互或真机视觉验证。

待现场检查：范围缺失/非法/交叉/边界、强补光/主光阴影与補光模式、刷新和灯光复位；不透明度0/50/100、球部分穿出角色、同/跨类型球间遮挡、VMD形变/物理后角色深度、AO/法线预览、换模型/后台/resize、名称/轴/轻点及手机帧率。缺少深度纹理支持时应退回普通球显示。详细清单见 `3rd/mmd-ar-test/docs/task/20261001_MMDAR补光范围与骨骼遮挡透明度.md`。

## MMD AR骨骼小球遮挡（2026-10-01）

按用户纠正改为“小球相互遮挡”。三个修改源码、三个生成模块及五段内联脚本/importmap静态语法通过，网页构建成功；控件HTML唯一，骨骼指纹617ffe2b4cb7、runtime0cda1aa3f234。开启时球测试/写入本层深度，叠加前只clearDepth不清颜色；取消骨骼角色深度补绘需求。未新增或执行测试。

待现场检查：默认关闭→开启后同/跨类型前球挡后球→关闭恢复；旋转相机时按球面深度更新，始终穿透角色；AO/法线预览、碰撞体样式、大小/名称、刷新/换模型/后台返回、隐藏角色时球随角色隐藏。观察诊断同时开启的帧率。名称/轴/拾取不受此开关限制。任务见 `3rd/mmd-ar-test/docs/task/20261001_MMDAR骨骼小球遮挡开关.md`。

## MMD AR补光继承背光区域（2026-10-01）

共享lighting-mode源语法与网页构建通过，web-dist已生成；未新增或运行测试。待现场对比背光区域/受光区域/几何遮挡、明暗交界，以及主光阴影开关和补光三种模式切换，检查普通/Toon与角色旋转。补光无/独立阴影不应用新增门控；实际画面尚未验收。任务见 `3rd/mmd-ar-test/docs/task/20261001_MMDAR补光继承背光区域.md`。

强补光反馈后过渡默认扩大为-0.3至0.3，后续已增加范围参数及角色遮挡处半透明，见上方最新章节。固定范围版本的历史静态检查/构建通过；实际强补光与手机视觉仍待现场验收。

## MMD AR主光阴影偏移（2026-10-01）

源`web-shadow-bias.js`/`web-panel-groups.js`/`build.js`，阴影与完整面板内联模板、生成runtime静态语法通过；生成网页4段内联脚本和importmap JSON语法通过，两个控件各1个且位于主光分组，范围/步长/默认值与集中字段一致。npm网页构建成功，runtime指纹`bb62ffb19c38`与动态导入一致；AO仍为`8eae1293cfd9`且与既有源码一致，差异空白检查通过。

本轮未新增或执行测试，未做运行时交互/手机观感验证。待手工检查同视角逐项调bias从-0.0005到-0.001/-0.002，或normalBias从0.02到0.03/0.04，区分条纹改善与接触阴影脱离；刷新/恢复默认/模型切换/后台返回及主光、补光沿用/独立阴影模式。详细清单见 `3rd/mmd-ar-test/docs/task/20261001_MMDAR主光阴影偏移.md`。AO红线不作为本轮阴影验收指标。

## MMD AR低模浅凹 AO 抑制（2026-10-01）

本轮只做源文件/面板内联脚本静态语法检查、网页构建与生成资源核对；未新增或运行测试，未进行手机视觉验收。控件位于灯光AO分类，默认10°、0–45°，原AO/合成补算复用同一门限函数；未设置测试参数时原0.08–0.3门限保留。没有新增渲染通道或模型法线变更。

检查结果：源/生成AO模块、面板源文件/内联模板语法通过，生成网页4段内联脚本及importmap JSON语法通过；npm网页构建成功，源/生成AO字节一致，runtime导入内容指纹`8eae1293cfd9`匹配。检查脚本最初将importmap作为普通JS解析，改为按JSON检查后通过；不是网页执行错误。未声称已完成实际视觉验证。

待手工验收：同一低模内凹交界近距离比较4.5/10/20°，确认暗带减弱；检查半/全分辨率、半分辨率补算与边界修正开关，法线预览不变；刷新恢复保存值，灯光恢复默认回10°；确认真实浅凹槽AO变弱为预期限制、较陡接触遮蔽仍可见。详细清单见 `3rd/mmd-ar-test/docs/task/20261001_MMDAR低模浅凹AO抑制.md`。

## MMD AR后蝴蝶结末端旋转回写（2026-10-01）

稳定性新增5项、合计14项真实Three/Ammo回归通过，连同频率/子步/生命周期/动作切换/骨骼/点选/碰撞体51项，总计65项通过。固定刚体、父子多轴大角度、type1/type2每帧动作恢复、非单位模型缩放及父级世界旋转、异常释放和连续1300次native池稳定均覆盖。旧回写合成夹具平均每帧自旋约116度，新回写角增量0，不修改实际角速度。

实际米娅骨骼247/255、刚体120/127：1200次固定回写末300次，旧逻辑平均角增量右122.522767度/左118.519752度，新逻辑均0。180Hz、60FPS连续模拟20秒，两个末端最大旋转回写误差约0.000003度，骨骼帧间转角跟随物理目标；末5秒真实角速度RMS右0.180452、左0.251757 rad/s，仍有残余物理扰动。跨Hz旧9项仍通过，不能将不同窗口的聚合值与目标两体直接比较。边界互换夹具首次未正确交换，修正测试占位后复测通过。

npm网页构建成功，33生成脚本（包含两物理vendor副本）/4内联语法/19相对导入指纹通过。实际用户LAN网页180Hz播放12帧/暂停12帧/恢复13帧，共37帧，两目标归一世界旋转最大误差4.214685e-8 rad，骨骼4实例组且无页面错误；物理模块内容指纹f3d9add20d67，手机观感待现场验收；固定vendor和生产Offline未变，测试APK共用补丁但本轮未重新打包。


## MMD AR原生摄像头竖屏方向（2026-10-01）

`CameraPreviewGeometryTest.kt`对生产Kotlin几何实现进行6项JUnit自测，全部通过：竖屏不重复旋转传感器、64种传感器/显示/窗口组合中的等比居中cover、768条不同深度/非中心内参射线的投影像素对应、TextureView补偿矩阵四角和内部点、同尺寸180度旋转、近远裁剪与非法输入。使用现有Gradle `:app:testDebugUnitTest`，不依赖Android模拟对象；JUnit仅为测试依赖。两端控件及原生/模拟输入分流2项Node回归通过。

`npm run build:apk:mmd-ar-test`成功，校验76网页文件、14模型文件和原生资源。修正版产物95,174,279字节，SHA-256 `b1eebc89a0226e0c68cd9a4d8b472c75cad00c4513c90da647cdfbbbed9e7d30`。已覆盖安装SM-N9500，真实原生采集640×480；720×1480/display0 → 1480×720/display90 → 720×1480/display0同进程连续显示，方向变化未中断定位。180度同尺寸旋转已由JUnit覆盖，未另做手机倒置验收。恢复自动旋转1/user_rotation0，APK方向保持unspecified；实际地图精度仍待既有现场验收。

## MMD AR网页全功能同步APK（2026-10-01，已验证）

新增 `tests/mmd-ar-apk-parity.test.js` 4项验证全部控件一致、共用模块内容、目录相对路径/取消/旧回调/退出、真实/模拟定位分流和相机释放恢复，以及实际APK页面灯光/动作/定位展开、阴影/骨骼设置、原生目录适配加载真实PMX/贴图、随后本地VMD加载。目录与VMD完成后检查真实profile为local，防止只更新名称却加载默认模型。无页面异常和业务资源404；浏览器用Android桥接模拟消息，系统选择器及SLAM精度另做真机验收。

APK4项、本地资源2项、相机动作2项、进度/分类/频率/动作切换24项共32项定向测试通过。npm网页/APK构建通过；两端各31个生成脚本、4段内联语法及18个导入内容指纹正确。APK全量检查76网页文件、14模型文件、原生库/词袋/许可证摘要；95,114,012字节，SHA-256 `c71b3c2200e2c71ebd9e397761964d2548bb4750b2caaab3d876f1a597cf22df`。

已覆盖安装到SM-N9500，三面板展开/收起日志和官方定位图回环HTTP200/大小/摘要核对通过。手机目录/贴图实际选择、原生首定位/尺度/标定/失锁回环及持续性能尚待现场验收，本轮未发布外网或构建Offline包。

## MMD AR PMX碰撞体显示（2026-10-01，已验证）

新增 `tests/mmd-ar-rigid-body-debug.test.js` 9项通过，连同骨骼8项、面板8项、动作切换/Ammo生命周期14项共39项。覆盖球/盒/胶囊尺寸、球形端帽比例与Y轴、三色线框、实际COM姿态优先骨骼、无物理/无骨骼配置预览、非单位缩放坐标、旧physics替换、异常恢复、几何复用和幂等释放。真实Ammo连续1000帧读取后manager native对象数量稳定，4MiB探针地址复用、堆64MiB，未改变刚体速度；原128轮native生命周期回归通过。关闭物理立即传入预览模式，包含异步模型重载等待期间。

新增真实浏览器1项通过，约225秒，覆盖独立开关、AO、物理关/开、两次PMX切换、VMD与刷新，合计40项。实际183体分类红19/黄16/绿148，33实例组/31共享几何，重载与切换释放132旧组，VMD复用，无页面异常；物理关闭提示未模拟。默认米娅原始形状为134盒/49胶囊，无球体；球体由Three几何与真实Ammo模块用例覆盖，浏览器不假设PMX包含所有形状。截图已确认线框位置、尺寸与颜色；SwiftShader连续8帧采样骨骼开启基线877.89ms/帧、再开碰撞体923.57ms/帧，软件渲染短窗口不能代表手机性能。网页构建、30生成脚本/4段内联语法、16导入指纹与用户LAN HTTP200通过，外网未发布；手机密集部位观感和性能另验收。

## MMD AR 骨骼物理状态球（2026-09-30，已验证）

新增 `tests/mmd-ar-skeleton-debug.test.js` 8项全部通过：红type0/黄type2/绿type1/灰色分类、最终刚体type转换与多类型优先、非法索引、真实Three世界坐标/父级变换/球缩放、默认关闭和首帧隐藏、独立场景/材质、绘制异常恢复、实例/材质/几何回收及偏好存储异常。原面板8项与动作切换/Ammo生命周期14项通过，共30项定向验证。新增真实网页测试1项通过，约195秒，覆盖动作更新、开关、刷新、AO、物理关/开重载与两次PMX/一次VMD切换，合计31项。实际321骨骼：红18/黄16/绿148/灰139；generation=5，旧16实例组释放、当前4组，VMD切换复用球资源，无页面异常。测试按新模型首帧隐藏规则等待球资源创建后再比较释放数量；截图确认小球在关节点且穿透可见。SwiftShader软件WebGL连续8帧采样关闭732.16ms/帧、开启778.13ms/帧，此短窗口不能代表手机性能。

`npm run build:web:mmd-ar-test` 通过，28个生成脚本/4段内联语法及13个模块导入内容指纹通过。用户局域网URL HTTP200提供骨骼开关。当前未发布外网；手机密集骨骼观感与性能仍需现场确认。

## MMD AR 跨Hz稳定性（2026-09-30，已验证）

新增9项真实Ammo稳定性测试，连同频率、子步、生命周期、切换、重力及既有PMX/面板回归首批82/82通过，约169秒；另补充真实type2关节角冲量1项通过，定向共83项覆盖。覆盖30/65/90/120/180Hz与10/30/60/90/120/144FPS恒速时间推进、65Hz原ERP及六轴变频刷新、type2受控位置/自由旋转、阻尼1跟随、偏移/动态父骨骼、异常阻尼/池恢复、64轮受控刚体回收及128轮原生命周期释放。暂停/循环不新增通用清零，换模型/动作两帧门控保持。

默认米娅真实183刚体/261关节、60FPS静止模拟8秒，末1秒15个小质量刚体的角速度RMS(rad/s)：

| Hz | 原流程 | 修复后 |
|---|---:|---:|
| 30 | 1.958293 | 0.165598 |
| 65 | 1.514808 | 0.063439 |
| 90 | 0.653841 | 0.025390 |
| 120 | 0.558105 | 0.084257 |
| 180 | 0.315354 | 0.094321 |

180Hz该指标约降低70%；仅说明同一默认PMX/窗口物理残余，不宣称所有模型手感一致或手机视觉已验收。真实锁定关节0.1秒位置残余多数Hz为0.001517，65Hz因含6个完整步而为0.002094，时间归一后相近。动态父骨骼保持局部位置，跟随帧前目标，最多一画面帧延迟。

`npm run build:web:mmd-ar-test`、15个源/生成/自测脚本及4个内联脚本语法、11个导入关系/9个模块内容指纹通过。本地网页已更新；实际浏览器3/3通过，共86项覆盖：约576秒完成24次VMD/4次PMX切换，创建32/销毁31/当前1实例，堆67108864字节、探针跨度3227080字节（约3.08MiB），无OOM/页面异常。真实ERP与type2线性因子/阻尼恢复、两帧门控、播放/暂停继承动作、变频不重建、480旧值钳制180均通过。用户局域网地址HTTP200回读新实现。仅独立WEB_MODE，不改Offline标记、不发布外网或APK。

## MMD AR 布料480Hz（2026-09-30）

定向回归57/57、本地资源真实浏览器3/3、面板/本地vendor共10项最终覆盖通过，合计70项。新增频率自测4项覆盖30–480Hz边界、非法值、5Hz规范化、默认65Hz、低频3子步与高频0.1秒预算，补丁缺失/重复锚点失败；实际固定Three/Ammo在480Hz下按60/30/10FPS分别模拟一秒，恒速位移误差小于1cm，三组模拟耗时67ms（桌面环境，仅算法验证）。实际helper创建和手动切换使用1/480秒步长、49子步预算，绑定姿态与速度清零、关闭物理、回滚释放通过。实时调回65Hz保持实例与速度。

真实Chromium全流程约589秒，验证滑条min30/max480/step5/value65、控件/API/存储统一480Hz、物理重载、24次VMD和4次PMX连续切换、播放及暂停的首两帧顺序、模型继承动作和内存回收。最终创建32、销毁31、存活1个物理实例；WASM堆67108864字节，4MiB探针预热后跨度3516552字节（约3.35MiB，小于8MiB）。降回65Hz不创建新物理且预算变3；再设480并刷新，控件/API恢复480。无页面异常/OOM。既有128轮真实Ammo native分配全部回零仍通过。

首次扩展回归发现旧夹具失配：AO测试缺少已有主光阴影控件导致初始化提前退出，补齐后完整定向57/57；面板旧夹具缺少现有过滤/IMU/重力控件且仍期待96%默认，同步当前分类与50%后针对3项复测3/3，其余7项此前已通过。未修改灯光或面板功能逻辑。

`npm run build:web:mmd-ar-test`通过；9个源/生成脚本、4个内联脚本语法、6个导入内容指纹和定向差异空白检查通过。正式源滑条仍90Hz，新增适配仅WEB_MODE；没有构建APK或发布外网，480Hz手机CPU负荷、实际帧率和布料观感待现场验收。

## 显示端状态栏独立开关（2026-09-30）

待现场手动验收：在两台在线显示端的 VAD 卡片中分别关闭和开启状态栏，确认设置互不覆盖；关闭端隐藏连接状态、语音/摄像头状态、音频监视器和会话倒计时，时间、媒体文件名、语音正文及模型任务进度继续显示；刷新控制端、刷新显示端并重连后确认各自状态恢复；旧配置缺少 `showStatusBar` 时确认默认显示；控制端竖屏时确认导航固定在底部，横屏时位于左侧。

## 显示端背景光晕和控制端竖屏导航（2026-09-30）

待现场手动验收：在系统设置调节全局共享的背景亮度和扩散范围，确认多个显示端即时同步且重连后恢复；确认媒体内容不受背景影响、睡眠遮罩保持纯黑。窄竖屏下确认底部导航可横向滚动和点击、内容不被遮挡；横屏下确认导航仍固定在左侧且纵向滚动正常。

## MMD AR 继承动作与 T Pose 分帧初始化（2026-09-30）

定向/既有回归64/64，本地资源真实浏览器3/3，共67项通过。动作8项、生命周期6项、进度4项、重力6项及既有PMX/helper/物理40项验证：加载阶段不执行update(0)，物理从模型绑定姿态创建；使用网页实际renderFrame验证第一帧动作时间为0且只运行物理并隐藏模型，第二帧才应用VMD并显示。暂停/物理关闭、失败回退、过期、全部刚体速度与残留力清理、后续重力和循环不清零均覆盖。

真实Chromium（430秒）通过目录/多选/下拉PMX继承内置VMD、另一个PMX继承本地VMD、名称和文件引用保持及物理重载。压力阶段24次动作/4次模型切换，前12次播放开启、后12次暂停；记录真实vendor物理创建和前两帧，第一帧animation=false，第二帧按开关执行。关闭播放选PMX时无自动动作。最终物理创建32、销毁31、当前1个存活，WASM堆67108864字节；4MiB探针预热后跨度3299496字节（约3.15MiB，小于8MiB），无页面异常/OOM。真实Ammo另有128轮创建/步进/释放全部原生分配回零。

首次浏览器压力观测在上一切换尚有首两帧回调时清空了记录，导致等待数量超时；补充等待上一切换完成再重置，且无mixer的物理模型不访问动作记录，完整复跑3/3通过。重力数学用例原先隐式依赖120ms默认，而工作区默认已改为20ms；改为显式120ms，浏览器显式存储测试值，最终6/6通过，不修改重力运行参数。

`npm run build:web:mmd-ar-test`、9个源/生成脚本与4个内联脚本语法、模块内容指纹及定向差异空白检查通过。构建复用既有机制，无需改build；仅网页副本，本轮未发布网页/APK，独立网页不影响Offline产物标记。真机布料与不同PMX动作兼容性待验收。以下旧自测结果记录历史行为，当前切换规则以本节及最新实现文档为准。

## MMD AR Ammo 频繁切换内存释放（2026-09-30）

`node --test tests/mmd-ar-physics-lifecycle.test.js tests/mmd-ar-motion-switch.test.js tests/mmd-ar-load-progress.test.js tests/mmd-ar-gravity.test.js` 24/24通过，既有PMX/helper/物理40/40通过。新增生命周期6项验证固定真实Ammo连续128轮创建三种形状刚体与约束、步进、helper.remove，每轮全部自建native指针归零；每轮4MiB探针在预热后稳定复用同一地址，WASM堆保持64MiB。

覆盖移除/销毁依赖顺序、重复dispose、借用world不销毁所有者、第二刚体/约束/构造失败与helper物理创建后IK失败清理及网格变换恢复、新动作回滚不释放旧物理、成功移除旧helper不复位新零帧。速度归零和自动循环用例改用网页生命周期补丁后的真实vendor，语义保持。

`node --test tests/mmd-ar-local-assets.test.js` 3/3通过，包含24次真实VMD文件选择及4次PMX/贴图重选。最终物理创建32、销毁31、存活1；逐轮确认已销毁manager拥有分配为0，WASM堆为67108864字节，4MiB探针预热后地址跨度3197784字节（约3.05MiB，小于8MiB），无OOM/页面异常。连同定向24项、既有40项共67项通过。

测试入口对齐真实按钮的清空file input行为，确保重选同一文件也派发change；真实模型的空闲块地址受新旧物理短暂并存/分配布局影响，不要求逐次完全相同，而检查有界范围，并保持逐轮存活对象/销毁资源/堆容量断言。修正后完整网页回归通过。

`npm run build:web:mmd-ar-test`、源/生成/内联脚本语法、helper与物理内容指纹核对通过。补丁仅网页副本，源vendor/正式端与APK不变；本轮未发布，手机持续切换、布料/性能及大模型峰值待现场验收。

## MMD AR 加载进度与初始化速度清理（2026-09-30）

进度4/4、动作/初始化清理8/8、重力6/6、本地资源3/3、既有PMX/helper/物理40/40，共61项通过。定向命令：`node --test tests/mmd-ar-load-progress.test.js tests/mmd-ar-motion-switch.test.js tests/mmd-ar-gravity.test.js`；浏览器命令：`node --test tests/mmd-ar-local-assets.test.js`；回归命令：`node --test tests/mmd-pmx-helper.test.js tests/mmd-pmx-physics-rotation.test.js tests/display-mmd-runtime.test.js`。

进度验证覆盖立即显示、不定阶段、真实比例单调且提交前不超过99%、成功100%和1500ms收起、旧回调/定时器隔离、失败保留和多个PMX等待。真实Chromium原生目录/多文件选择、明确选PMX和VMD验证开始即显示、模型校验/贴图及VMD起始姿态阶段、失败无100%且保留旧内容，物理重载和恢复默认继续通过。

真实固定Three.js/Ammo验证全部刚体类型和无骨骼索引刚体的线/角速度归零、位姿保持，下一步进无残留X速度且重力仍能产生运动。当前Ammo未暴露总力读取接口，使用步进行为验证残留力已清理；模拟用例另验证清力、异常释放和模型初始化接入。VMD自动循环未增加初始化清理调用次数。

`npm run build:web:mmd-ar-test`和源/生成脚本语法、定向差异空白检查通过；共享build保留APK原进度渲染器。最新网页未发布，手机文件选择器、阶段可见时长、布料及帧率待现场验收。

## MMD AR 切换 VMD 先姿态后物理（2026-09-30）

`node --test tests/mmd-ar-motion-switch.test.js` 6/6 通过：严格先零帧/矩阵后物理、物理关闭/无刚体/暂停播放、失败恢复骨骼/网格父级/表情/IK、Ammo失败/异步过期、等待期间停止旧 helper 帧但继续锚点更新，以及真实固定 Three.js vendor 与 Ammo 读取新动作第0帧姿态建立刚体，暂停后时间保持0并可恢复推进。

扩展 `tests/mmd-ar-local-assets.test.js` 3/3 通过，在真实 PMX/VMD 与开启物理/暂停播放条件下，记录 vendor 的无物理 update(0) 后才执行物理初始化，检查 animationWarmup=false / warmup=0；重复选同一VMD与恢复默认动作均保持顺序和暂停，无页面异常。重力6项与原有PMX/helper/物理40项也通过，合计55项。网页已生成，未发布外网；真机布料视觉与帧率待现场验收。

## MMD AR 完整重力方向、死区与缓动（2026-09-30）

`node --test tests/mmd-ar-gravity.test.js` 6/6 通过：不缩放方向、死区抑噪与慢转累计、60/120Hz 一致收敛、归零绕过死区、零参数、降低阈值重新接受原始输入、首次姿态归零、旧灵敏度存储无效、缺 alpha/无效倾斜、坐标重建、迟到权限取消及归零后手动角度保持。

`tests/mmd-ar-local-assets.test.js` 的真实生成网页用例加入控件默认值、参数保存、合成姿态事件、小抖动过滤、30°完整方向与居中归零，并验证本地模型/物理重载保留参数。调试期间启用尚未完成时合成倾斜未被处理；测试明确等待传感器启用完成后连续派发，最终完整回归 3/3 通过。构建与浏览器服务按顺序执行，避免读取正在生成的资源。既有 PMX/helper/物理回归 40/40 通过。网页构建和静态语法检查通过。手机传感器方向、噪声、布料和帧率待现场验收，当前重力修改未发布外网。

## MMD AR 本地 PMX、贴图与 VMD 选择（2026-09-30）

`npm run build:web:mmd-ar-test` 成功。`node --test tests/mmd-ar-local-assets.test.js` 3/3 通过：目录/Windows 分隔符/大小写/平铺唯一匹配，重复与歧义拒绝、缺失贴图预检、对象 URL 释放后不可读取及旧映射不可复用；真实 Chromium 深层目录网页的 PMX＋贴图 file input、VMD 加载和暂停、损坏 VMD/缺贴图 PMX 保留旧内容、物理重载、恢复默认动作与模型均通过，未产生虚拟本地路径 HTTP 请求或页面异常。

`node --test tests/mmd-pmx-helper.test.js tests/mmd-pmx-physics-rotation.test.js tests/display-mmd-runtime.test.js` 40/40 通过。源/生成脚本静态语法和定向差异空白检查通过。手机需现场检查目录/多选与取消、同一文件重选、多 PMX 下拉、不同 PMX 的材质/VMD 兼容性、灯光/阴影、重力旋转、图片定位和帧率；本次自动检查不证明真机视觉/性能。独立网页已生成，未发布外网。

## MMD AR 独立重力旋转（2026-09-30，初版验证记录，最新结果见上文）

`npm run build:web:mmd-ar-test` 成功。构建为独立网页控制器/显示 API/PMX runtime 注入重力模式，原正式源文件保持；生成页面分类和控件为“重力旋转”。重力目标与手动角度独立保存，PMX 实际相机更新在组合角色旋转之前，原相机第二层缓动仍保留。

源构建脚本、重力注入模块及生成的显示/AR/PMX 脚本静态语法检查通过，定向差异空白检查通过。本次未新增或运行测试。构建和语法检查只能检查资源生成/解析，不能证明物理或真机方向正确。待验证 beta/gamma 倾斜、alpha 缺失与仅航向变化、手动叠加与关闭/居中保留、屏幕切换、迟到权限取消、模型重载及与 IMU 相机融合同时使用。web-dist 已同步，未发布外网。

## MMD AR 合并 Mind Basic 相机预测（2026-09-30，待验证）

`npm run build:web:mmd-ar-test` 成功，web-dist 已生成 IMU/质量面板、相机 rig、固定蓝框世界锚点和三个新增 JS 资源，内容指纹加载。构建复用固定校验的模型与 MindAR 资源。IMU 适配、定位适配和构建脚本静态语法检查通过；生成 PMX runtime 仍使用原 `smoothingMs / 1000` 和相机死区处理。

本次未新增或运行测试；构建成功不代表真实 IMU/MindAR/PMX 运行通过。待验证双场景开关、校准/漂移、权限等待取消、原始失败接管、三帧重获、质量分/过期、固定蓝框对齐、PMX 缓动/near=1、模型根节点/物理不受定位改写、停止/切换/后台恢复及真机性能。未发布外网。

## MindAR Basic 相机预测与固定模型（2026-09-30，待验证）

本次未运行测试；主脚本、IMU 模块及现有浏览器用例的静态语法检查通过，定向差异空白检查通过。现有浏览器回归已同步相机 rig 的模拟对象及运动断言：纯视觉相机位置为目标相对位置的逆，陀螺仪更新相机四元数，加速度更新世界相机位置，场景开关冻结/恢复相机而保持模型显示。

此前 34/34 结果属于 `20260930-imu-phase-4`，不能作为本次相机实现的通过结论。后续需验证固定世界锚点的位置/朝向/尺度保持、相机纯旋转/平移、参考图重投影对齐、MindAR near/far、重新识别、IMU 降级、停止/换图及实际 Android 精度与性能。版本 `20260930-camera-world-5` 尚未发布外网。

## MindAR Basic 两个场景开关（2026-09-30）

`node --test tests/mind-basic-imu.test.js tests/mind-basic-quality.test.js tests/mind-basic-custom-target.test.js tests/mind-basic-custom-target-browser.test.js`：34/34 通过。新增算法用例验证暂停吸收累计位移、清零速度、保持失锁时间和重新开启不补积分；浏览器覆盖可见场景关闭冻结预测、不可见场景开启同时更新旋转/位置、关闭不可见场景保持模型、仅开启可见开关不会在失锁时预测、重新开启继续，以及原拍照裁剪工作流。场景测试结束显式恢复 targetFound 后再验证关闭 IMU 的视觉更新，避免测试状态遗漏。定向 diff 空白检查通过，未进行真机精度/性能验收，尚未发布。


## MindAR Basic 死区翻倍与快速失锁（2026-09-30）

`node --test tests/mind-basic-imu.test.js tests/mind-basic-quality.test.js tests/mind-basic-custom-target.test.js tests/mind-basic-custom-target-browser.test.js`：33/33 通过。新增检查死区翻倍后的高低迟滞门限、间歇失败重置重获计数且不延长失锁窗口。浏览器模拟原始 isTracking=false 但尚未触发 targetLost，恢复的前两帧保持原显示位姿，第三帧才平滑纠偏；旧融合/漂移/质量/拍照流程通过。未进行真机快速横移或低速灵敏度验收，未发布外网。


## MindAR Basic 旋转与平移抗漂移（2026-09-30）

`node --test tests/mind-basic-imu.test.js tests/mind-basic-quality.test.js tests/mind-basic-custom-target.test.js tests/mind-basic-custom-target-browser.test.js`：31/31 通过。新增覆盖至少 1.2 秒的双零偏校准、短突发/断流拒绝、10 秒静止噪声不累计位姿、慢转/快转响应、视觉＋IMU 静止归零、移动视觉/无视觉不归零、加速度扣偏与断流清除滤波记忆。

浏览器校准用受控单调时钟，不把宿主机调度停顿当作真实设备运动断流；原有融合、可信度及拍照裁剪流程继续通过。真实手机旋转轴向、低速灵敏度、背景、漂移及性能尚未验收，当前未发布。


## MindAR Basic 可信度观测（2026-09-30）

`node --test tests/mind-basic-quality.test.js tests/mind-basic-imu.test.js tests/mind-basic-custom-target.test.js tests/mind-basic-custom-target-browser.test.js`：27/27 通过。质量模块覆盖有效点/比例/分布/误差、分辨率归一、不修改原始输入、原矩阵引用保持、拆除包装、在途回调取消和算法异常原样传播。旧融合及拍照裁剪流程继续通过。真实手机精度/分数阈值/帧率未标定，当前评分仅用于观察。


真实库接入检查：Chromium 加载本地 A-Frame 1.5.0/MindAR 1.2.5，向模拟摄像头绘制官方卡片，使用真实 .mind 与跟踪算法（glTF 使用空模型）。一次采样为 21/32 有效点、特征分布 67%、RMSE 0.34 px、72/100 分；IMU 未启用时也正常显示。停止处理后面板分数清空并显示过期，触发丢失显示“定位已丢失”，点击停止显示“未运行”。最初使用 networkidle 等待导航超时，改用 DOMContentLoaded 后接入与状态检查完成。JS 语法与定向 diff 空白检查通过。此检查不等于手机实拍精度、完整模型加载或性能验收。

## MindAR Basic 同时视觉惯性定位（2026-09-29）

`node --test tests/mind-basic-imu.test.js tests/mind-basic-custom-target.test.js tests/mind-basic-custom-target-browser.test.js`：22/22 通过。新覆盖正常跟踪期间的加速度平移、纠偏保留速度及坐标换轴、进入失锁无跳回、稳定三帧重获、超时冻结平移但持续旋转、传感器断流不跨间隔积分。浏览器覆盖实际页面 IMU 事件驱动平移、拒绝 MindAR 失败容忍窗口旧矩阵、保留模型及停止清除，原有拍照/裁剪/保存流程继续通过。更新脚本版本后测试注入仍正常。

此回归使用模拟传感器、MindAR/A-Frame 测试替身和模拟编译器，不代表真实手机定位精度、漂移及帧率通过；本版尚未发布。另用本地真实 A-Frame 1.5.0/MindAR 1.2.5 加载页面（模拟摄像头，空 glTF 替代模型），实际视频 640×480、paused=false、z-index=0，renderer clearAlpha=0，截图可见摄像头背景。JS 语法与定向 diff 空白检查通过。

## MindAR Basic 镜头背景与关闭扫描提示（2026-09-29）

`node --test tests/mind-basic-custom-target-browser.test.js tests/mind-basic-custom-target.test.js`：9/9 通过。另以 Chromium 加载真实 MindAR 1.2.5 UI 类，关闭 uiScanning 后反复调用 showScanning/hideScanning，扫描遮罩数量为 0；模拟 MindAR 的 body 直属视频及 -2 内联层级，计算样式得到视频 z-index 0、场景 1、面板 20，场景/画布背景透明。核对 renderer.alpha 与场景配置生效。此检查验证 UI 类和 DOM/CSS 层级，不代表真实摄像头/WebGL 合成画面已验收。未同步外网。

## MindAR Basic IMU 主导旋转（2026-09-29）

`node --test tests/mind-basic-imu.test.js tests/mind-basic-custom-target.test.js tests/mind-basic-custom-target-browser.test.js`：19/19 通过。算法覆盖逆旋转位置/方向一致、15Hz/60Hz 时间纠偏一致、快速转动降低延迟观测回拉、视觉异常确认、短失锁渐进恢复/超时重锚、实体宽度换算、位移限幅、静止校准筛选。浏览器覆盖只更新 matrix 的锚点、无新视觉帧时持续渲染、传感器中断退回视觉、失锁超时隐藏、视觉事件中断保护、恢复/方向切换及关闭 IMU 后持续视觉更新，并继续跑原有拍照/裁剪/保存/模拟编译流程。

新增传感器行为使用受控 `performance.now` 与手动 A-Frame tick，避免宿主机调度延迟被误当成真实传感器断流。MindAR/A-Frame、摄像头、编译器和传感器均为测试替身；不能据此宣称真机定位精度或渲染帧率通过。两个 JS 的 `node --check` 与 `git diff --check` 通过。代码尚未同步外网，实际 Android 传感器轴向、视觉延迟和运动观感待验证。

## MMD AR 拖动角色与相机缩放外网发布（2026-09-29）

按右键/双指中点移动角色、滚轮/双指捏合缩放相机的语义重新构建 `web-dist` 并发布到 `https://c.aasc.us/mnt/mmd-ar/`。仅上传 5 个变化文件；页面引用的 62 个静态文件均通过 HTTPS 返回且 SHA-256 与本地一致，首页 SHA-256 为 `89c13378b6cd034cefd352c00b3f10fdf3ec7931faed7ba46b7690d270554d42`。远端已有的隐藏文件与 LICENSE 保留。本次未运行自动测试；桌面和 Android WebView 真机手势待验收。

## PMX 首帧延迟显示（2026-09-27）

`npm run build:web:mmd-ar-test` 成功；PMX、物理与 MMD AR 面板定向回归 41/41 通过。新增运行时行为测试模拟隐藏状态、首帧和第二帧：隐藏时不消耗标记；首帧物理更新而模型不绘制；绘制后恢复用户播放开关和枢轴原有可见状态；第二帧推进 VMD 并显示。`node --check` 与 `git diff --check` 通过。外网仅替换 PMX 运行时、显示模块及首页，HTTPS 200，三个公网 SHA-256 与本地一致；未构建 APK。真机首屏观感待现场验收。

## PMX 首次动作延迟一帧（2026-09-27）

`npm run build:web:mmd-ar-test` 成功；`node --test tests/display-mmd-runtime.test.js tests/mmd-pmx-helper.test.js tests/mmd-ar-web-panel-groups.test.js` 40/40 通过，MindAR 网页定位浏览器回归 1/1 通过。新增回归核对成功提交模型才标记延迟、首个实际渲染帧只关闭 animation 而仍调用物理帧更新、帧后恢复用户开关；显式换动作不创建标记。外网仅替换运行时、显示模块和首页，HTTPS 返回 200，三文件 SHA-256 与本地一致。真机首屏布料观感待现场验收；未构建 APK。

## PMX 取消初始化首帧与物理预热（2026-09-27）

`npm run build:web:mmd-ar-test` 成功。`node --test tests/mmd-pmx-helper.test.js tests/display-mmd-runtime.test.js` 32/32 通过，验证首载与换动作都传 `warmup=0`、`animationWarmup=false`，不再从 runtime 注入 180 步预热；无物理路径仍不请求 Ammo。网页面板、PMX 旋转和单位缩放相关回归 14/14 通过；`git diff --check` 通过。仅本地网页构建，未发布外网或 APK；实际首屏布料抖动和 Android WebView 观感待现场验收。

## MMD AR 测试网页物理开关（2026-09-26）

`npm run build:web:mmd-ar-test` 成功。`node --test tests/mmd-pmx-helper.test.js tests/display-mmd-runtime.test.js tests/mmd-ar-web-panel-groups.test.js` 39/39 通过：带刚体 PMX 关闭物理时不请求 Ammo、不预热，VMD 仍播放；网页“物理”分类出现默认开启的控件，并从专用 localStorage 恢复设置。切换使用模型重载而非暂停当前 Bullet 世界。`git diff --check` 通过。未发布外网或 APK；实际布料穿模观感待现场验收。

## MMD AR 测试网页动作播放开关（2026-09-26）

`npm run build:web:mmd-ar-test` 成功。`node --test tests/mmd-pmx-helper.test.js tests/display-mmd-runtime.test.js tests/mmd-ar-web-panel-groups.test.js`：37/37 通过。覆盖灯光面板首分类与默认开启、切换后写入独立 localStorage 键、刷新恢复关闭、无效值回退开启；运行时 setter 只改 `helper.enabled.animation`，physics 保持 true，关闭期间帧更新仍继续调用 helper。只更新本地测试网页，未发布外网或 APK；真实 PMX 的暂停/布料表现待现场验收。

## MMD AR 定位图底面/立面切换（2026-09-26）

`npm run build:web:mmd-ar-test` 成功。`node --test tests/mmd-ar-camera-runtime.test.js` 1/1 通过：底面原有中心映射保持，立面时角色脚底投影对齐目标图下边缘中点；模式切换立即更新相机，模型位置、缩放与物理根节点不变。面板和 MindAR 锚点回归 8/8 通过，覆盖按钮本地保存/刷新恢复、分类开合与自定义图重启。`git diff --check` 通过；本次未发布网页或 APK，真实手机立面观感待现场验收。

## MMD AR 蓝框与角色相机重锁同步（2026-09-26）

`npm run build:web:mmd-ar-test` 成功；`node --test tests/mmd-ar-web-tracking.test.js` 1/1 通过，覆盖首锁、失锁、重锁时没有后续 `targetUpdate`、PMX 暂时拒绝位姿后恢复同步；`node --test tests/mmd-ar-camera-runtime.test.js` 1/1 通过，覆盖失锁后继续跟随及 100%/50% 距离下角色脚底中心与定位图中心投影一致；`node --test tests/mmd-ar-background-resume.test.js` 1/1 通过。适配器语法与 `git diff --check` 通过。仅本地构建，未发布外网或 APK；真实手机蓝框/角色对齐和缓动观感待现场验收。

## MMD AR 相机防抖版外网发布（2026-09-26）

重新执行 `npm run build:web:mmd-ar-test` 成功；与外网对比仅首页、显示模块和 PMX 相机运行时三个文件不同。三文件暂存后 SHA-256 与本地一致，按 runtime→显示模块→首页顺序原子切换；公网 HTTPS 三文件内容 SHA-256 全部一致，首页为 `c8a24f2a4c1da1bc0484b74bb3313c081d93ca107397cd3044b0aea259a68d52`。除远端既有隐藏文件外，整站资源哈希与本地构建一致。`MMD_AR_TEST_URL=https://c.aasc.us/mnt/mmd-ar/ node --test tests/mmd-ar-web-tracking.test.js` 1/1 通过；本地面板 7/7、相机合成姿态 1/1、相关回归 10/10 已在发布前通过。未打 APK；真实手机弱光抖动和跟手体验待现场确认。

## MMD AR 相机防抖与中心连线距离（2026-09-26）

`npm run build:web:mmd-ar-test` 成功。`node --test tests/mmd-ar-web-panel-groups.test.js` 7/7 通过：新增“相机跟随”分类，四个滑条按默认值显示，修改距离后保存到测试页 localStorage，刷新恢复，手机窄屏开合和滚动仍正常。`node --test tests/mmd-ar-camera-runtime.test.js` 1/1 通过：距离 50% 使相机相对定位图中心的三轴位移均减半，模型根节点和相机朝向不变；微小平移/旋转不触发画面抖动，真实移动仍跟随，缓动无瞬移，失锁时立即冻结未完成的缓动。2026-09-26 新增距离 50% 下定位图越过 1% 死区仍须跟随的断言，确认死区以锚点位姿而非相机位移判定，定向回归 1/1 通过；面板及 A-Frame 锚点回归 8/8 通过。后台恢复、A-Frame 锚点及校准既有回归 10/10 通过；四个 JS 语法检查和差异检查通过。真机弱光抖动、快速移动与 50% 透视效果尚待验收；本次修正未发布外网或 APK。

## MMD AR HTTPS 测试网页外网发布（2026-09-26）

重新执行 `npm run build:web:mmd-ar-test` 成功；本地与外网对比仅有九个静态文件不一致，模型/纹理/VMD 无差异。九个文件经暂存 SHA-256 校验后按脚本、清单、首页顺序原子替换到 `/home/as/a/mmd-ar/`；公网 `https://c.aasc.us/mnt/mmd-ar/` 对九个文件逐一请求，内容 SHA-256 全部与本地一致，首页 SHA-256 为 `aa26b8b9823b2e379baf65f0337bb82621487b3b9b6e960fc1aebf946c9c15ea`。`MMD_AR_TEST_URL=https://c.aasc.us/mnt/mmd-ar/ node --test tests/mmd-ar-web-tracking.test.js` 1/1 通过，涵盖 MindAR 锚点、目标丢失及自定义图重启。真实手机相机与视觉观感仍待现场验收；未打 APK。

## MMD AR 失锁保留与模拟图平面旋转（2026-09-26）

`npm run build:web:mmd-ar-test` 成功；`node --test tests/mmd-ar-camera-runtime.test.js` 1/1 通过：失锁后模型仍可见、根节点和最后相机位置不变，停止定位恢复普通视角。`node --test tests/mmd-ar-sim-camera.test.js` 1/1 通过：非正方形原图按等长平面坐标先旋转、再做经纬度透视，90° 几何关系及 360° 回到原方向均正确，拍照校准和模拟 MindAR 首锁通过。后台恢复、A-Frame 锚点、正式校准定向回归 10/10 通过；三个 JS 语法检查与 `git diff --check` 通过。真实手机视觉和失锁/重锁手感待现场确认；未发布外网或 APK。

## MMD AR 模拟图双侧透视与水平旋转（2026-09-26）

`npm run build:web:mmd-ar-test` 成功。`node --test tests/mmd-ar-sim-camera.test.js` 1/1 通过：左经度、右纬度、下方 0–360° 水平旋转布局与原图比例滑条长度正确；90° 旋转符合绕画面中心变换，360° 回到原方向，重置、图片平移、模拟拍照、MindAR 首锁和流释放均通过。`tests/mmd-ar-background-resume.test.js` 1/1、原定位与校准回归 9/9 通过。真实手机触控和竖屏布局待验收；本轮未发布外网或 APK。

## MMD AR 模拟定位前台恢复与相机独立（2026-09-26）

`npm run build:web:mmd-ar-test` 成功；`node --test tests/mmd-ar-background-resume.test.js` 1/1 通过：测试页用 `document.visibilitychange` 模拟切后台，已运行的模拟定位释放旧轨道，回前台用同一目标建立新轨道；手动停止后不会自行恢复。`node --test tests/mmd-ar-camera-runtime.test.js` 1/1 通过：加载实际 PMX 后模拟目标姿态平移，模型根节点位置和缩放从定位前到停止后始终相同，相机位置随锚点变化。原定位与校准回归 9/9 通过。真实浏览器后台节流及手机实拍待现场验收；未发布外网或 APK。

## MMD AR 模拟取景按原图比例（2026-09-26）

`npm run build:web:mmd-ar-test` 成功；`node --test tests/mmd-ar-sim-camera.test.js` 1/1 通过。无摄像头 Chromium 先加载 662×867 竖图，再切换为 812×429 横图：模拟画布宽度保持 960，纵向分别按原图比例取整；预览记录原图宽高比，纬度滑条分别随原图比例更新。横图的拍照校准、IndexedDB 保存图和 MindAR 输入视频尺寸一致，模拟首锁和流释放通过。原有定位与校准回归 9/9 通过，语法及 `git diff --check` 通过。未运行真实摄像头或手机验收；未发布外网或 APK。

## MMD AR 平放定位图相机与纬度滑条（2026-09-26）

`npm run build:web:mmd-ar-test` 成功。`node --test tests/mmd-ar-sim-camera.test.js` 1/1 通过：纬度滑条高度由横向滑条宽度和 960×540 取景比例计算、受预览高度限制，模拟图仍可被 MindAR 首锁并向 PMX 发送相机姿态。`node --test tests/mmd-ar-camera-runtime.test.js` 1/1 通过：加载实际 PMX 后，平放目标锚点的逆矩阵将相机放在图上方，模型脚底在目标中心；锚点平移带动视角，失锁隐藏模型，停止恢复普通展示状态。原有定位与校准回归 9/9 通过。上述为 Chromium 合成输入/姿态测试，非真实手机摄像头验收；外网网页和 APK 未发布。

## MMD AR 电脑模拟视角控制（2026-09-26）

`npm run build:web:mmd-ar-test` 成功；`node --test tests/mmd-ar-sim-camera.test.js` 1/1 通过。无实体摄像头 Chromium 在内网式深层路径上传 `testimg/mindar.JPG`，经纬度与缩放滑条改变同一平面的透视，画面拖动仅改变平移，重置恢复默认。模拟拍照校准保存的四角与画面一致，官方目标仍可从模拟流首锁；`getUserMedia` 未被调用，停止后流已释放。控件布局和透视几何断言已加入测试。正式校准及面板等定向回归 15/15 通过；A-Frame 锚点测试与另一个 Chromium 测试并跑时首锁失败一次，单独复跑 1/1 通过。真实手机摄像头及外网页面不是本轮验收范围；未发布外网或构建 APK。

## MMD AR 测试网页拍后矩形选区（2026-09-26）

`npm run build:web:mmd-ar-test` 成功；`node --test tests/display-mmd-ar-calibration.test.js` 8/8 通过，覆盖网页矩形八个缩放块、整体移动、右边和左上角缩放，以及正式显示端 0°/90°/180°/270° 四角拖动原行为。`node --test tests/mmd-ar-sim-camera.test.js` 1/1 通过：浏览器从内网式深层路径加载，模拟画面拍照后移动并缩放矩形，IndexedDB 保存的 `selectedQuad` 与选区一致；随后官方目标仍可首锁，模拟流停止后无页面异常。真实手机手指命中与视觉效果待现场验收；本轮没有发布外网或重打 APK。

## MMD AR 内网路径与模拟拍照校准（2026-09-26）

同一 `web-dist` 在 `/mnt/mmd-ar/` 与 `/mnt/AASC/3rd/mmd-ar-test/web-dist/` 两种路径的浏览器回归分别通过；模拟模式下“拍照校准”预览 960×540 透视画面，拍摄并保存的 IndexedDB 图片也是 960×540，未调用 `getUserMedia`，保存后绘制计时器结束，随后可再次运行 A-Frame 官方目标定位。实际内网 HTTP `http://192.168.1.39/mnt/AASC/3rd/mmd-ar-test/web-dist/` 返回最新本地构建，Chromium 在 `isSecureContext=false` 下正常打开模拟校准，取消后流停止，页面错误 0；页面 JS/CSS、MindAR vendor、官方图、MMD 清单和 PMX 请求返回 200。`node --test tests/mmd-ar-web-tracking.test.js tests/mmd-ar-sim-camera.test.js` 2/2、面板 7/7、正式校准/编译/阴影 11/11 通过。外网仍是上次发布内容，未执行本轮外网发布。

## MMD AR HTTPS 网页模拟摄像头透视输入（2026-09-26）

`npm run build:web:mmd-ar-test` 成功；无实体摄像头 Chromium 上传 `testimg/mindar.JPG`，透视四角拖动改变画布内容，隐藏/恢复操作点保持当前四角，重置恢复默认。A-Frame 使用 960×540 模拟流，真实 MindAR 官方目标成功首锁，`getUserMedia` 调用 0 次；停止后绘制定时器与视频轨道释放。定位与面板定向回归 9/9 通过。已发布到 `https://c.aasc.us/mnt/mmd-ar/`，首页及两份变更脚本通过外网 HTTP 和 SHA-256 校验；未构建 APK。真机真实摄像头首锁仍待现场验收。

## MMD AR HTTPS 页 A-Frame 目标锚点定位（2026-09-25）

`npm run build:web:mmd-ar-test` 成功。`node --test tests/mmd-ar-web-tracking.test.js` 本地及 `MMD_AR_TEST_URL=https://c.aasc.us/mnt/mmd-ar/` 线上各 1/1 通过；Chromium 将 `testimg/mindar.JPG` 持续绘制到模拟相机，官方 MindAR Basic `.mind` 目标触发 `targetFound` 和 `targetLost`，蓝色矩形与十字附着在 A-Frame 目标锚点，单次相机申请，停止后宿主隐藏、视频移除、Controller 释放；自定义目标经既有裁剪/编译生成临时 `.mind` 后成功重启。校准/面板/阴影回归 16/16，编译与指标测试 6/6；语法与 `git diff --check` 通过。已发布 `https://c.aasc.us/mnt/mmd-ar/`：当前构建的 55 个资源线上 SHA-256 均与本地一致，其中首页 `166f126a78dd53d9837ce42a7ee72f5d0cf76bd1aaeae28eb8c282a0d767d94f`。真实手机的首锁、透视对齐和高分辨率性能待现场验证。旧 Controller 分辨率档位及其历史自测记录不适用于新版 A-Frame 网页。

## MindAR Basic 自定义图片定位（2026-09-25）

语法检查通过；`node --test tests/mind-basic-custom-target.test.js tests/mind-basic-custom-target-browser.test.js`：8/8 通过。390×844 Chromium 视口模拟摄像头端到端验证完整帧拍摄、默认四边内缩 10% 的蓝色叠加框、框体移动、角点缩放、没有单独裁剪缩略图、重拍重置、IndexedDB 保存及控制面板默认展开/折叠/恢复。真实 MindAR 1.2.5 Compiler 对调整后的目标实际编译并启动通过；HTTPS 发布页同一浏览器测试通过。首页/CSS/JS/几何脚本本地与 HTTPS SHA-256 一致：`c04e5dc27499af557112001b0a0e17951c57edf02fceaba9854abe90006b7446`、`388c228dbae5dffe176341e5206ee939a3d28c85647863a3cb28361f06073d36`、`297fcdd1f3bfcfbb5cf2fc091fd179f106722dc79652f0fdc3995b2d6fce72ca`、`ceb2f1f9f900c1eac34d34b31e20ed26ec69d5e1e83943a018f6f1df7750f6f9`。`/mnt/mmd-ar/` 首页 SHA-256 未变化。照片未上传；手机真触摸命中、真实摄像头目标首锁及模型对齐待现场验证。

## MindAR Basic IMU 外网发布（2026-09-29）

将 IMU 姿态防抖与失锁补偿页面发布到 `https://c.aasc.us/mnt/mind-basic/`。仅替换 `index.html`、`mind-basic.css`、`mind-basic.js` 并新增 `mind-basic-imu.js`；几何脚本未变。公网 HTTPS 五个文件的 SHA-256 与本地一致：首页 `5c1a78b850e611332491526898cf4167031289a6464e97b24ae6be585a208880`，CSS `58488855c80d51f292cd7d5ffacc797c3a1b2f5b1f8cdb6e24c4bdec52266429`，主 JS `5bfb1ba60889ce0eaf9db3e5186ee0a58232229d60e9202bac2df44aeabb0101`，IMU JS `f3fd3d2b25559a23371e37c48f2a43f05d51f1301fedb6e61ce1f80189a2feb2`，几何 JS `ceb2f1f9f900c1eac34d34b31e20ed26ec69d5e1e83943a018f6f1df7750f6f9`。未更改 `/mnt/mmd-ar/`。已完成的 MindAR Basic 定向回归 14/14；Android Chrome 真机传感器方向和效果待现场确认。

## MindAR Basic 官方示例外网发布（2026-09-25）

官方 Basic 副本首次发布记录：旧版首页 HTTP 200，2,631 bytes，SHA-256=`ff688f1a6715d07912b41ac57321e6efdf3512425e42533d3cd32f4a00cb9d4a`；后续已由上方自定义目标版本替换。A-Frame、MindAR、目标文件、卡片图、glTF、bin 和纹理资源均为官方 CDN 资源。页面保留官方 MindAR target 与 Softmind 动画模型，并展示 CC BY 4.0 署名。

## MMD AR 测试网页纯定位标记（已被取代的中间版本，2026-09-25）

当时短暂构建并发布过不加载 MMD 的纯定位页；该版本已按用户澄清被完整 MMD 测试页取代。其历史自动化结果不能作为当前网页验证。

## MMD AR 完整测试页定位标记分支（2026-09-25）

`npm run build:web:mmd-ar-test` 成功，完整输出 54 个文件、19,350,632 bytes（18.45 MiB），包含 MMD canvas/runtime、Three.js/Ammo、MindAR、默认 PMX/12 张纹理/VMD 和 profile。HTTPS 首页 HTTP 200，41,337 bytes，SHA-256=`1bd94c8e6eacc9df5fd67359792639505ad8cf60f983c864b619a287ea1a3abd`；全部 54 个文件均 HTTP 200 且公网 SHA-256 与本地一致。静态结构确认模型初始化存在，标记分支显示后提前返回、不调用该帧模型姿态更新；构建脚本与 AR 脚本 `node --check`、定向 `git diff --check` 通过。未运行自动化测试套件；手机摄像头、标记视觉对齐及实时模型交互待现场验收。MindAR Basic 首页继续 HTTP 200 且哈希未变。

## APK 与 Offline 热更产物 Git 来源

在 Git 仓库中分别生成 APK、服务 code-only/all 包及 min APK 清单。检查 APK `build-manifest.json` 的 `source.gitCommit` 是完整提交 hash，`source.gitDirty` 与打包时工作区状态一致；检查服务签名清单 `components.code.source`、all 模式下新生成的 `components.dependencies.source` 和 min APK 的 `components.apkMin.source` 与各自输入一致。修改 payload 后清单 RSA 签名应仍可校验；无 Git 仓库的打包测试夹具应得到 `gitCommit=null`、`gitDirty=null`，旧的无 source 清单仍可通过验签和解析。

## testimg/mindar.JPG 定位找到后回放（2026-09-25）

只读诊断，无代码或发布变更。`3rd/mmd-ar-test/testimg/mindar.JPG` 为 812×429 网页截图，官方定位图位于截图局部。Chromium 将整张截图绘制到 1920×1080 模拟相机，使用页面内置官方 PNG 为目标、35% 识别输入（672×378）：约 4.1 秒首锁，采到 6 个新样本、3 个可见样本、3 次姿态更新；点击回调约 0.94 秒，切空白画面后返回 `lost`。这验证直接 MindAR session 路径，不等于完整页面模型显示通过。静态 `canvas.captureStream()` 在本机没有重绘时 1.6 秒产生 0 次 `requestVideoFrameCallback`，持续重绘后同等时间产生 15 次，因此静态源不能用于验证依赖视频帧回调的完整页面流程。完整页面重绘回放在无硬件 GPU 的 Chromium 中超时，未取得可用的模型姿态/按钮/停止流程结论；ADB 当前无设备。真机上需用该图再次检查“开始定位 → 找到 → 模型跟随 → 面板可点 → 丢失 → 结束定位”。

## HTTPS MMD AR 识别分辨率档位（2026-09-25）

`npm run build:web:mmd-ar-test` 成功；`node --test tests/mmd-ar-web-panel-groups.test.js tests/mmd-ar-web-tracking.test.js tests/display-mmd-ar-calibration.test.js`：15/15 通过。生成页只在 HTTPS 模式出现 25%／35%／50%／75%／100% 档位，默认 100% 相对摄像头原始帧。浏览器测试验证 35% 对 1920×1080 得到 672×378、刷新后选项恢复、运行中选择 50% 提示下次生效，且仍可锁定官方图、响应点击和退出定位。公网首页与 MindAR 适配脚本 SHA-256 和本地一致。100% 高分辨率真机性能未模拟，现场需测并可预先降档。

## HTTPS MMD AR 识别后页面响应（2026-09-25）

`npm run build:web:mmd-ar-test` 成功。`node --test tests/mmd-ar-web-tracking.test.js tests/display-mmd-ar-calibration.test.js tests/mmd-ar-web-panel-groups.test.js`：15/15 通过。Chromium 使用 1920×1080 合成视频对准官方定位图，MindAR 输入限制在 640×480 像素预算内；识别后页面点击回调在 1 秒内执行，姿态写入限速，随后空白帧能退出定位。网页首页和两段 AR 脚本的公网 SHA-256 与本地一致。合成视频不代表真机 GPU/PMX/AO 压力，手机持续跟踪时实际按钮响应与帧率待现场验收。

## HTTPS MMD AR 单算法、手机滚动和阴影来源（2026-09-25）

`npm run build:web:mmd-ar-test` 后检查生成页不含算法选择器/旧跟踪器脚本，`web-dist/js/` 不含旧跟踪器文件。`node --test tests/mmd-ar-web-panel-groups.test.js tests/display-chat-mmd.test.js tests/display-mmd-ar-calibration.test.js`：59/59 通过，包含真实触摸上滑、分组、阴影旧配置迁移与 AR 校准。PMX AO/阴影浏览器定向回归 12 通过、2 项因测试环境跳过。使用 `testimg/target.jpg` 和三张实拍图独立会话静态回放 MindAR，3/3 可锁定；结果仅代表样本，真机连续视频首锁与阴影画质仍需现场验收。外网 5 个页面/脚本文件公网 SHA-256 与本地一致，旧网页跟踪器文件已精准移除；正式源码保留。`display-mmd-runtime.test.js` 仍有 1 项既有 helper 签名断言失败。

## MindAR 编译回调修正版外网发布（2026-09-24）

独立 MMD AR 测试 APK 已覆盖上传到 `http://120.79.245.103/mnt/aasc-offline/apk/aasc-mmd-ar-test.apk`。本地、SSH 远端文件和公网 GET 响应的 SHA-256 均为 `54e4e2be3acfbf56dff1b59259c05410ab0dc657d3deab8f02114b971a39a985`，文件大小均为 `13,620,450` bytes，HTTP 返回 200。未修改服务更新清单。MindAR 实际相机编译与图片首锁仍待设备验证。

## 显示端交互层旋转适配（2026-09-23）

运行 `node --test tests/display-stage-rotation.test.js tests/display-chat-mmd.test.js tests/display-broadcast-text-rotation.test.js`，59/59 项通过：覆盖 0°/90°/180°/270°逻辑视口、安全区和软键盘边映射、MMD Canvas 逆旋转坐标、聊天/MMD 分层和独立播报层旋转。`node --check` 检查 `display-stage.js`、`display-mmd.js`、`display-mmd-ar.js` 通过。四方向视觉布局、真实触摸命中、软键盘与 Android WebView 表现仍需现场验收。

## MMD AR HTTPS 测试页（2026-09-24）

2026-09-25 主光阴影/MindAR 取帧回归：`npm run build:web:mmd-ar-test` 成功；`tests/mmd-ar-web-tracking.test.js` 在 Chromium 合成 640×480 视频中先人为设定 300×150 DOM 视频尺寸，启动时同步为 640×480 后可定位内置官方图，切空白帧后能退出定位。主光默认开启、标题开关本地保存与补光三模式组合由 `tests/mmd-ar-web-panel-groups.test.js` 和 `tests/mmd-ar-web-shadow.test.js` 覆盖；真实 PMX WebGL 组合回归包含在 62/62 通过的定向测试中。HTTPS 测试页首页与四个变更脚本的公网 SHA-256 和本地一致；现场摄像头首锁仍须手机复测，真机效果不由合成视频结果代替。

2026-09-25 校准/双光回归：执行 `npm run build:web:mmd-ar-test` 及 `node --test tests/mmd-ar-web-panel-groups.test.js tests/mmd-ar-web-shadow.test.js tests/display-chat-mmd.test.js tests/display-mmd-ar-calibration.test.js`，62/62 通过。Chromium 360×600/DPR 3 下校准弹窗未越出可视区，单个定位按钮在摄像头关闭时禁用、跟踪中显示“结束定位”并调用停止；真实 PMX 加载后依次切换补光无阴影、沿用主光阴影、自身阴影，没有 GLSL/WebGL 编译错误。四个改动文件的公网 SHA-256 与本地一致；真机摄像头拍照后四角拖动、短屏滚动和双阴影画质/帧率待现场验收。正式显示端及测试 APK 不启用网页专用双阴影标记。

2026-09-25 分类回归：运行 `node --test tests/mmd-ar-web-panel-groups.test.js`，3/3 通过；确认灯光六类、定位三类、首组默认展开、原控件 ID/值保留，新增未分类控件会使构建失败。Chromium 390×844/DPR 3 下独立开合 AO 与跟踪组，两个首组保持展开，面板宽度未超出视口。`npm run build:web:mmd-ar-test` 成功；公网 HTTPS 首页 200，SHA-256 与本地/SSH 远端均为 `0d39655885b6c22a7d85a87037c01476048f95c13e2cd16a8a8cc3e813dcb0c3`。真实手机触摸和相机流程待现场验收，独立 APK 未重打。

2026-09-25 标题开关回归：灯光分类扩展为七类（边缘光 1/2 独立），定位三类；AO、补光、边缘光 1/2、体感环绕开关移入浅色标题行。`node --test tests/mmd-ar-web-panel-groups.test.js` 3/3 通过；Chromium 390×844/DPR 3 验证点开关不展开、点展开按钮不改变开关、原控件值和面板宽度保持正常。网页构建、脚本语法和差异检查通过；HTTPS 200，公网首页 SHA-256=`9664cd6a1bc6e0a10c87611fe7848502134333063d8132e0cc6a76bc5db90205` 与本地/SSH 远端一致。真机触摸和相机未现场测试；APK 未重打。

2026-09-25 分类标题误触修复：测试真实标题文字的浏览器点击路径，而非仅调用右侧展开按钮。原来的长文字位于复选框 `<label>` 内，点击会改变开关；修复后仅复选框保留在标签内，描述文字占据展开按钮主体。`npm run build:web:mmd-ar-test` 成功，分组定向测试 3/3 通过；Chromium 390×844/DPR 3 下点击 AO 标题文字展开且不改变开关、点击复选框只改开关、再次点文字收起。公网 HTTPS 200，34,993 bytes，SHA-256=`f2daf5204103db0b71d583fc645031fa68a6e9e5c597e8d216c31ec14c8fc20c` 与本地和 SSH 远端一致；APK 未重打。

2026-09-25 完整网页事件链回归：旧版在线页面中 AO 分类点击前后均为收起（`hidden=true`），原因是原灯光/定位面板的 `stopPropagation` 阻断了绑定在 `document` 的开合监听。改为分类按钮自身监听后，`node --test tests/mmd-ar-web-panel-groups.test.js` 4/4 通过：新测试加载全部生成页脚本，并真实打开灯光、定位面板，各分类都能展开及收起。上线后再以完整线上页面验证 AO `true→false→true`、定位跟踪组 `true→false`；Puppeteer 真实点按线上分类标题也确认 AO 展开且开关未变化、跟踪组展开。仅更新测试网页首页，HTTPS 200，34,949 bytes，本地/SSH/公网 SHA-256=`7e03c8da6c8e795f7562df7e14e2dfe9ff91d5061e4faf8abb7e467c29d528ee`；APK 未重打。

运行 `npm run build:web:mmd-ar-test`，确认 `3rd/mmd-ar-test/web-dist/` 包含首页、静态 profile、默认 PMX/VMD、MindAR 和 Ammo WASM。核对所有生成路径以 `/mnt/mmd-ar/` 为前缀；打开 `https://c.aasc.us/mnt/mmd-ar/`，检查首页/清单/PMX/VMD/MindAR/模块/WASM 请求均为 200。远端与本地首页、PMX 和 MindAR 入口 SHA-256 一致。Puppeteer 浏览器检查到 `PMX 模型已加载`、`modelReady=true`，没有页面脚本或资源错误；390×844、3 倍设备像素比下灯光和定位按钮均能打开对应面板。真实摄像头授权、拍照选区和目标首锁仍需手机现场复测。

模型加载进度回归：重新构建网页后，记录 `#mmdArLoadingProgress` 的 `aria-valuenow`，确认 PMX、纹理、VMD、初始化分段单调不倒退，模型 `modelReady=true` 后才到 100%，约 1.5 秒后自动隐藏；无可用 Content-Length 时允许维持阶段起点再跳到下一阶段。窄屏需确认进度条不遮挡灯光/定位按钮。独立 APK 和正式显示端不传 `onLoadProgress`，保持原状态文案。

验证结果：真实 HTTPS Chromium 请求的 PMX 进度从 1% 连续推进到 70%，随后纹理 73–84%、VMD 85–94%、初始化 95/99%、模型 ready 后 100%；`aria-valuenow` 单调，完成后进度层隐藏，页面/资源错误为空。`node --test tests/display-chat-mmd.test.js tests/mmd-ar-benchmark-metrics.test.js tests/mmd-ar-benchmark-compiler.test.js` 为 50/50 通过；手机现场窄屏观感待确认。

Canvas 分辨率回归：`npm run build:web:mmd-ar-test` 后在 Chromium 模拟 390×844/DPR 3，实际绘制缓冲与灯光标题均为 780×1688；切换 844×390/DPR 1.5 后二者均为 1266×585。模型加载完成后灯光面板可打开，无页面错误；HTTPS 线上页面重复验证竖横屏数值一致。正式 `display.html` 含相同标题和共享 Canvas 属性监听，定向测试新增断言后 51/51 通过；正式显示端发布及真机观感待验收，原独立测试 APK 停止维护。

## MMD AR 独立测试 APK 构建检查（2026-09-23）

运行 `npm run build:apk:mmd-ar-test`，Gradle `assembleDebug` 成功。构建器核对 applicationId=`com.aasc.mmdartest`，APK ZIP 目录和压缩数据完整，APK v2 签名有效；内置默认 PMX、12 张纹理及 VMD 共 14 个资源逐文件与 `STATIC_MMD_RELEASE` 清单的大小和 SHA-256 一致，未带其他 PMX/VRM/VMD、Node 依赖或 AASC server assets。最新 APK 为 `13,128,697` bytes，SHA-256=`129379eca1856d6d5ab1852f41bf5f5dd9c369116894b6cf3df2c6f4c562cf6c`。已用 ADB 覆盖安装到 SM-N9500（Android 9/API 28）并在内屏 display 0 启动；截图可见测试页和米娅 PMX，首页、默认 profile、PMX 和 VMD 请求均返回 HTTP 200。

灯光/定位触摸回归：display 0 的系统 Insets 为 top=24/right=48 CSS px；ADB 触摸日志确认灯光与定位按钮都成为 DOM target，两个面板分别成功打开和关闭。触摸根因是测试 harness 抽取按钮时漏了 `display-interaction-layer` 的 z-index 50 父层，导致 MMD canvas 截获 hit-test；补回包装层后通过。模型 swipe 后继续响应旋转，VMD 动作保持运行。相机授权、AR 跟踪和布料物理仍未确认；另观察到旧 Activity 未退出时另建实例会有固定端口绑定冲突，单实例启动通过。

## MMD AR 校准四角触控拖动（2026-09-23）

运行 `node --test tests/display-mmd-ar-calibration.test.js tests/display-chat-mmd.test.js`，51/51 通过。模拟舞台 0°/90°/180°/270° 逆旋转映射，逐一拖动四个角点，断言只更新对应点；覆盖 pointercancel、lostpointercapture 后再次拖动，并检查拖动重绘不重复设置 canvas intrinsic 尺寸。`node --check src/apps/web-mediacenter/ui/public/js/display-mmd-ar.js` 与 `git diff --check` 通过。

`npm run build:apk:mmd-ar-test` 构建成功；APK `13,620,354` bytes，SHA-256=`e099999c4c9adb4b002f03efefdd88698c084a109ab3679671b0d570543bc917`，14 个模型资源和 6 个 A/B 资源校验通过，已覆盖安装到 SM-N9500 / Android 9 / API 28 并启动，PMX 正常加载。真机手指拖点仍待现场确认；Android 13 闪退因当前没有 Android 13 设备和 logcat 未能复现或定因。

## MMD AR 测试 APK 启动失败诊断（2026-09-24）

启动 Activity 的同步异常显示阶段/异常摘要诊断页，完整堆栈写入 `MmdArTest` 日志；WebView 恢复失败或 renderer 退出也显示诊断页。iQOO Z5x 反馈 `window.insetsController` 为空，修正版将全屏初始化移到窗口获得焦点后；空值时恢复普通系统栏和默认内容布局并继续运行。

修正版 `npm run build:apk:mmd-ar-test` 构建成功，大小 `13,620,354` bytes、SHA-256=`71a0cb63844b6516624b8150e1f061a35bdd1f16f701f721e88875e669993d94`；覆盖安装 SM-N9500 / Android 9 / API 28 后 `MainActivity` 处于前台且进程存活。外网文件已替换，HTTP HEAD 返回 200/Content-Length `13620354`，远端 SHA-256 与本机一致。Android 13/iQOO Z5x 尚待用户现场重新安装验证。

## MMD AR MindAR 状态与竖屏提示避让（2026-09-24）

MindAR 适配器仅在共享摄像头视频就绪后启动；这一阶段将定位面板状态更新为“MindAR 准备中”，A/B 状态提示显示引擎加载/目标编译，控制器启动后提示寻找定位图。竖屏生成页将顶部提示右边界收至灯光按钮左侧，横屏规则不变。`node --check` 两个改动脚本通过；`npm run build:apk:mmd-ar-test` 成功，APK `13,620,354` bytes、SHA-256=`3409e3e6a182339118b5cc09a32ce3e5ca0aea46a6e9e5bbe45f980dc548174e`。已覆盖安装 SM-N9500 / Android 9/API 28 并前台启动；临时竖屏截图确认文字不遮挡灯光按钮，随后恢复设备自动旋转设置。实际相机授权、MindAR 编译及图片首锁未实测，需要已保存定位图和现场相机。

## MMD AR 跟踪器 A/B 指标

运行 `node --test tests/mmd-ar-benchmark-metrics.test.js`，4/4 通过，检查首次识别、识别帧率、时间加权可见率、丢失次数和锚点偏差。`npm run build:apk:mmd-ar-test` 产物 `13,607,730` bytes，SHA-256=`7ece4967af75858667c1b300d8d9c5d2d893ee5cd08c4ed04094408cf508131c`；APK 内 MindAR 1.2.5 runtime/Controller/UI 与 LICENSE 按大小/SHA-256 检查，APK ZIP 和 v2 签名通过。已覆盖安装 SM-N9500 / Android 9 / API 28，display 0 截图显示米娅 PMX、定位面板和可切换算法选择器；回环读取的三个 JS 资源 SHA-256 与清单一致。尚未请求相机权限或开始实际识别，因此首锁、FPS、可见率和锚点 RMS 仍待可控目标现场采集。

## MindAR 编译进度回调修复（2026-09-24）

运行 `node --test tests/mmd-ar-benchmark-compiler.test.js tests/mmd-ar-benchmark-metrics.test.js`，6/6 通过，覆盖编译器收到进度回调、缺少回调时拒绝启动，以及既有 A/B 指标。`node --check` 检查编译适配器、MindAR benchmark、APK 构建脚本和回归测试通过。`npm run build:apk:mmd-ar-test` 成功，APK `13,620,450` bytes，SHA-256=`54e4e2be3acfbf56dff1b59259c05410ab0dc657d3deab8f02114b971a39a985`；构建器确认 14 个模型文件和 7 个 A/B 资源齐全。实际相机编译进度与图片首锁仍需使用保存的定位图在设备上验收。

## PMX 旋转缩放容差回归（2026-09-23）

`tests/mmd-pmx-physics-rotation.test.js` 直接执行内置 MMDPhysics 源码与 Ammo，验证中心枢轴连续缓动 180 帧的 yaw/pitch/组合旋转不丢失世界锚点；三个轴分别检查 0.0009 误差保留父节点、0.0011 误差执行既有尺度处理。相关六个测试文件共 72/72 通过。现场需刷新显示页，检查真实 PMX 连续拖动、反向拖动和停转后的布料惯性；自动测试不替代视觉验收。

## 概述

自测功能用于自动检测显示端控制页面的所有功能是否正常工作，帮助开发者快速定位问题。

## 使用方法

### 启动自测

1. 打开控制端页面 (`/upload.html`)
2. 点击页面右下角的绿色测试按钮 (🧪)
3. 自测程序将自动执行所有测试项目

### 查看结果

- 自测完成后会自动显示结果弹窗
- 结果按类别分组显示
- 绿色勾号表示测试通过
- 红色叉号表示测试失败
- 可点击"导出结果"保存测试报告

## 测试项目

### 基础功能测试

| 测试项 | 说明 | 前置条件 |
|--------|------|----------|
| 显示端连接测试 | 检查是否有显示端连接 | 无 |
| WebSocket连接测试 | 检查WebSocket连接状态 | 无 |
| 控制模块初始化测试 | 检查所有模块是否正确加载 | 无 |
| 服务器状态测试 | 检查服务器连接状态 | 无 |

### 播放控制测试

| 测试项 | 说明 | 前置条件 |
|--------|------|----------|
| 播放命令测试 | 测试播放命令发送 | 已选择显示端 |
| 暂停命令测试 | 测试暂停命令发送 | 已选择显示端 |
| 音量控制测试 | 测试音量调节 | 已选择显示端 |

### 画面控制测试

| 测试项 | 说明 | 前置条件 |
|--------|------|----------|
| 画面填充-适应测试 | 测试适应模式 | 已选择显示端 |
| 画面填充-高度铺满测试 | 测试高度铺满模式 | 已选择显示端 |
| 画面填充-宽度铺满测试 | 测试宽度铺满模式 | 已选择显示端 |
| 画面填充-裁剪测试 | 测试裁剪模式 | 已选择显示端 |
| 旋转-0度测试 | 测试0度旋转 | 已选择显示端 |
| 旋转-90度测试 | 测试90度旋转 | 已选择显示端 |
| 旋转-180度测试 | 测试180度旋转 | 已选择显示端 |
| 旋转-270度测试 | 测试270度旋转 | 已选择显示端 |
| 裁剪重置测试 | 测试裁剪重置功能 | 已选择显示端 |
| 裁剪-旋转缩放测试 | 0°+90°+180°+270° 下四角手柄向外/向内拖拽，裁剪框应正确缩放 | 已进入裁剪模式 |
| 裁剪-旋转拖拽测试 | 各旋转角度下拖拽裁剪框，应跟随鼠标移动 | 已进入裁剪模式 |
| 裁剪-旋转光标测试 | 各旋转角度下手柄光标应与该角功能方向一致 | 已进入裁剪模式 |

### HTML 媒体测试

| 测试项 | 说明 | 前置条件 |
|--------|------|----------|
| 媒体库 HTML 文件发送测试 | 点击 .html 文件弹滚动设置框，确认后显示端 iframe 铺满纯展示 | 已选择显示端，媒体库有 .html 文件 |
| 分页式滚动测试 | 选分页式 3 秒，显示端每 3 秒滚一屏到底停止 | 已发送长页面 html |
| 平滑/循环滚动测试 | 平滑匀速到底停止；循环滚到底回顶循环 | 已发送长页面 html |
| 短页面不滚动测试 | 内容不足一屏的 html 静态显示不滚动 | 已选择显示端 |
| 裁剪框拖拽 HTML 测试 | 裁剪框拖入 .html 文件弹滚动设置框，临时模式发送，裁剪预览区无图片/视频 | 已选择显示端 |
| 粘贴代码发送测试 | 工具栏「发送 HTML」粘贴含中文/data: 图片代码，临时发送渲染正确 | 已选择显示端 |
| 粘贴代码保存媒体库测试 | 勾选「同时保存到媒体库」，媒体库出现 粘贴代码_*.html 且按 url 发送 | 已选择显示端，媒体库可写 |
| 批量播放 HTML 测试 | 含 html 文件夹批量播放：按间隔切换、默认分页 5 秒滚动、暂停冻结/恢复继续 | 已选择显示端 |

### 语音功能测试

| 测试项 | 说明 | 前置条件 |
|--------|------|----------|
| 自定义语音播报测试 | 测试自定义TTS播报 | 已选择显示端 |

### 显示端语音聊天实时顺序手动测试

| 测试项 | 说明 | 前置条件 |
|--------|------|----------|
| 实时完成顺序与刷新历史一致 | 显示端语音输入后观察控制端流式消息，完成时应按“用户输入、助手回复”顺序显示；刷新后顺序和回复正文一致 | 网页控制端连接；显示端语音聊天可用 |
| 临时会话快照保留操作字段 | 临时会话回复完成后确认助手消息思考内容和语音文本仍可通过原有思考/播放入口查看或播放 | 已选择临时页签并配置语音回复 |
| 历史临时会话下拉切换 | 使用下拉选择历史组，确认摘要含时间/角色/条数、历史内容只读；切回“当前对话”后恢复实时记录和发送能力 | 临时页签已有至少一组历史会话 |

### Node 子显示端语音唤醒与路由手动测试

| 测试项 | 说明 | 前置条件 |
|--------|------|----------|
| 等待唤醒拦截普通语音 | Node 子显示端处于 `waitingWake` 时说普通文本，不应发到群聊；内置免唤醒功能命令仍可执行 | Node 子显示端已更新并连接；语音监听开启 |
| 纯唤醒词只切换状态 | 等待唤醒时说纯助手名或“你好+助手名”，确认服务端切换到临时群聊/私聊并播报提示，唤醒词本身不进入聊天 | 已配置至少一个助手 |
| 活跃会话路由 | 唤醒进入群聊/私聊后发送普通语音，确认路由到当前会话；退出或超时后恢复等待唤醒并拦截普通语音 | Node 子显示端支持 TTS，ASR 服务就绪 |
| Go/C# 兼容范围 | Go/C# 客户端代码和连接协议未改；未标记 Node 的子显示连接保持原路径 | 可连接 Go/C# 客户端 |

### Node 子显示端 WebSocket 重连手动测试

| 测试项 | 说明 | 前置条件 |
|--------|------|----------|
| 首次连接失败后持续重试 | 暂停或断开服务端后启动 Node 子显示端，确认进程保持运行且每 3 秒重试；恢复服务端后无需重启即可连接 | Node 子显示端可运行；可临时断开服务端 |
| 重连 ID 保持不变 | 记录首次连接 URL 和控制端显示列表 ID，断开并恢复 WebSocket 后确认请求中的本地 `displayId` 与显示列表项 ID 不变 | Node 子显示端已连接服务端 |
| error/close 单飞和录音恢复 | 触发网络断开或服务端重启，确认异常 socket 被清理、麦克风释放且没有重复连接；重连获得权威能力后，录音关闭时保持关闭、开启时仅恢复一个采集流 | 可观察 WebSocket 连接与系统麦克风占用；可切换录音能力 |

### Node 子显示端麦克风能力关闭手动测试

| 测试项 | 说明 | 前置条件 |
|--------|------|----------|
| 关闭能力释放麦克风 | 控制端关闭目标 Node 子显示端的语音录音能力，确认系统麦克风占用指示熄灭，PvRecorder/AudioIO 设备被停止释放，关闭后不会继续提交 ASR | Node 子显示端已更新并连接；可观察操作系统麦克风占用 |
| 重新开启麦克风 | 重新开启能力，确认服务端确认允许后只创建一个采集流，识别恢复且 TTS 暂停/恢复行为正常 | ASR 服务就绪，目标子显示端有麦克风 |
| 关闭状态重连恢复 | 关闭后重启 Node 子显示端或断开再连接，确认能力仍为关闭且服务器确认前没有麦克风占用；开启后能恢复采集 | 能控制目标子显示端重连 |
| 断线释放与识别竞态 | 连接断开时确认麦克风被释放；正在返回的 ASR 结果在能力关闭后不再触发对话 | 可断开 WebSocket 或服务端连接 |

### 显示端控制测试

| 测试项 | 说明 | 前置条件 |
|--------|------|----------|
| 显示端切换测试 | 测试显示端切换功能 | 至少2个显示端 |

### 显示端摄像头能力开关手动测试

| 测试项 | 说明 | 前置条件 |
|--------|------|----------|
| 控制端关闭摄像头 | 在设备能力树和能力编辑弹窗分别关闭“摄像头采集”，确认显示端普通实时预览及 AR 定位轨道停止、控件禁用，服务端拒绝新摄像头请求 | 显示端支持摄像头，控制端已连接 |
| 摄像头配置重连恢复 | 关闭摄像头后重连显示端，确认控制端仍显示关闭状态，显示端不启动摄像头；重新开启后拍照/预览可用 | 能查看同一 displayId 重连 |
| 摄像头开关与麦克风隔离 | 关闭摄像头后确认麦克风录音能力及现有语音监听设置不变 | 显示端有麦克风 |

### 显示端交互层旋转适配手动测试

| 测试项 | 说明 | 前置条件 |
|--------|------|----------|
| 四方向布局 | 逐个设置 0°、90°、180°、270°，确认 MMD、聊天、灯光/定位按钮和底部三个按钮朝向与媒体一致且没有越界 | 显示端连接控制端，可修改当前显示端旋转角度 |
| 旋转后的面板操作 | 四个角度分别打开聊天、灯光和定位面板，确认输入、滚动、关闭及按钮触摸正常 | 显示端支持触摸或浏览器指针输入 |
| 旋转后的 MMD 命中 | 四个角度分别点击角色和拖动旋转，确认命中位置及旋转方向正确 | 已加载 VRM/PMX 或 Canvas 占位角色 |
| 独立播报层 | 旋转后检查 TTS/天气弹窗和语音文字只旋转一次，定位视频与 MMD 位置对齐 | 可触发播报弹窗并开启定位相机 |

### 显示端 MMD 物理设置手动测试

| 测试项 | 说明 | 前置条件 |
|--------|------|----------|
| MMD AR 动作播放诊断开关 | 网页灯光面板首分类默认勾选；关闭后 VMD 停在当前帧但布料继续模拟，再开启后从暂停帧接续；刷新后动作从第 0 帧开始并恢复上次开关值 | HTTPS 测试页已加载带刚体 PMX/VMD；浏览器允许 localStorage |
| PMX 首载布料稳定预热 | 刷新 MMD AR 页面；模型在物理初始化期间应保持隐藏，显示后布料不应再出现持续数秒的轻微上漂；记录从“初始化模型与物理”到“模型就绪”的耗时。重载页面重复 3 次，并确认 VMD 从正常初始姿态开始播放 | 首次加载带刚体的 PMX 和 Ammo；桌面 Chromium 与目标 Android WebView 分别记录 |
| PMX 物理频率设置 | 打开显示端“灯光”面板，将频率从默认 65 Hz 改到其他档位，确认当前布料继续模拟且输出值同步 | 已加载启用 Ammo 的 PMX |
| 角色上拖动与点击分离 | 分别从 PMX/VRM 角色身体、头部和空白处拖动，确认都能旋转且松开不触发触摸；在角色上轻点确认只触发一次触摸；拖动后取消或移出画布也不触发触摸 | 聊天面板关闭且角色画布可交互；重点检查触屏 8 像素附近的手感 |
| PMX 快转暂停物理 | 将“旋转暂停物理阈值”设为默认 720°/秒，快速拖动 yaw/pitch 和反向拖动，确认动作与角色旋转继续、布料不再被快速锚点牵引穿模；减速后观察布料重新贴合及继续摆动 | 已加载带布料刚体的 PMX；对比 30、720、1440°/秒，留意恢复瞬间跳变 |
| PMX 旋转阈值保存 | 调节阈值后刷新显示页确认恢复；旧版保存的 180°/秒仍应保留；切换柔和/明亮灯光预设应保留该值，“恢复默认”回到 720°/秒 | 浏览器允许 localStorage |
| PMX 锚点牵引旋转试验 | 在模型空白区域连续进行 yaw/pitch 和反向拖动；确认角色真实旋转，布料在缓动中滞后跟随而不爆散/明显穿模，停下后保留惯性并自然收敛；分别试 30、65、90 Hz 和较低渲染帧率 | 已加载带布料刚体的 PMX；与改动前画面比较 |
| PMX 物理频率保存 | 刷新显示页，确认滑块恢复到上次设置；点“恢复默认”后应回到 65 Hz | 浏览器允许 localStorage |
| PMX 灯光预设保持频率 | 改变物理频率后选择柔和/明亮预设，确认物理频率不变 | 已加载 PMX |
| VRM 不受 PMX 频率影响 | 切换 VRM 后改变该设置，确认 VRM SpringBone 正常摆动 | 已加载 VRM |
| VRM 不受 PMX 旋转阈值影响 | 切换 VRM 后快速旋转并改变阈值，确认 SpringBone 仍按原行为更新 | 已加载 VRM |

### 显示端 PMX AO 手动测试

| 测试项 | 说明 | 前置条件 |
|--------|------|----------|
| AO 默认与开关 | 打开“灯光”面板，确认 AO 默认开启；关闭后人物衣褶、头发接触处暗部减弱，恢复默认后再次开启 | 已加载 PMX |
| AO 与透明层 | 检查人物发丝、裙摆边缘及角色外部背景；切换 AO 不应出现黑色方框或背景变实色 | 显示端背景有其他内容 |
| AO 与动作旋转 | 播放 VMD 并拖动旋转角色，AO 应随当前姿态更新且不改变布料物理行为 | 已加载带 VMD 的 PMX |
| AO 性能 | 对比目标 Android WebView 上开关 AO 的帧率和触控响应 | 目标显示设备 |
| AO 保存 | 关闭 AO 后刷新页面应保持关闭；选择柔和/明亮预设应保持开关，恢复默认应重新开启 | 浏览器允许 localStorage |
| AO 去噪 | 观察浅色衣服和头发平坦区域，开启 AO 后不应出现明显随机颗粒；旋转和播放 VMD 时暗部应连续且不越过前后景轮廓 | 已加载 PMX，建议在目标 Android WebView 复查 |
| AO 参数 | 将颜色改为其他颜色、强度调到 0/2、半径调到 1%/20%，确认实时变化、刷新后保存；强度 0 应接近关闭 AO，恢复默认后为 `#931231`/`0.60`/`6%`/半分辨率 | 已加载 PMX |
| AO 分辨率 | 默认显示半分辨率；切换全分辨率后无需重载模型即可看到画面，刷新页面仍为全分辨率；恢复默认回到半分辨率。对比边缘细节及目标 Android 上的帧率/触控响应 | 已加载 PMX |
| AO 采样与降噪 | 默认 24 次，切换 12/32 次后即时生效且刷新保留；恢复默认回 24 次。高强度与移动模型时对比颗粒/闪烁、透明背景和目标手机帧率 | 已加载 PMX |
| AO 多轮模糊 | 默认 1 轮/3 px；切 0 轮后颗粒应更明显，切 2/3 轮并分别设 1/5 px 后检查画面即时变化；刷新后保留，恢复默认回 1 轮/3 px。对比高 DPI 手机帧率、细节与透明轮廓 | 已加载 PMX |
| PMX 环境色忽略 | 关闭 AO，并将环境光、主光强度都调至 0；人物不应因 PMX 材质环境色保持灰亮。恢复灯光后纹理和 toon 阶调仍应显示 | 已加载 PMX |

### 辅助功能测试

| 测试项 | 说明 | 前置条件 |
|--------|------|----------|
| 时间解析功能测试 | 测试通用时间解析 | 无 |

### AASC系统测试

| 测试项 | 说明 | 前置条件 |
|--------|------|----------|
| AASC模块加载测试 | 检查AASC系统模块是否正确加载 | 无 |
| AASC消息API测试 | 测试AASC消息协议API | 无 |
| AASC执行者注册表测试 | 测试执行者注册表API | 无 |
| AASC用户存储测试 | 测试用户存储功能 | 无 |
| AASC能力注册表测试 | 测试能力注册表功能 | 无 |
| AASC集群状态测试 | 测试集群状态功能 | 无 |

### 能力组合系统测试

| 测试项 | 说明 | 前置条件 |
|--------|------|----------|
| AASC管道模块测试 | 测试能力管道执行器模块加载 | 无 |
| AASC组合模块测试 | 测试能力组合定义模块加载 | 无 |
| AASC等级计算器模块测试 | 测试能力等级计算器模块加载 | 无 |
| AASC能力配置文件测试 | 测试能力配置文件加载 | 无 |
| AASC能力等级分布测试 | 测试能力等级分布是否合理 | 无 |
| AASC能力分类测试 | 测试能力分类是否完整 | 无 |
| AASC能力继承测试 | 测试能力继承关系是否正确 | 无 |
| AASC入口导出测试 | 测试入口文件是否正确导出所有模块 | 无 |

## 自测流程

```
1. 初始化
   ├── 加载历史测试结果
   └── 重置测试计数器

2. 执行测试
   ├── 遍历所有测试项
   ├── 显示进度条
   ├── 执行单个测试
   │   ├── 检查前置条件
   │   ├── 执行测试逻辑
   │   └── 记录测试结果
   └── 更新测试统计

3. 显示结果
   ├── 按类别分组
   ├── 显示通过/失败统计
   └── 保存结果到本地存储

4. 导出报告
   └── 生成JSON格式报告
```

## 测试结果说明

### 结果字段

| 字段 | 说明 |
|------|------|
| id | 测试项唯一标识 |
| name | 测试项名称 |
| category | 测试类别 |
| description | 测试描述 |
| success | 是否通过 |
| message | 测试结果消息 |
| details | 详细信息 |
| timestamp | 测试时间戳 |

### 结果示例

```json
{
  "testResults": {
    "passed": 15,
    "failed": 2,
    "skipped": 0,
    "total": 17
  },
  "results": [
    {
      "id": "display_connection",
      "name": "显示端连接测试",
      "category": "基础功能",
      "success": true,
      "message": "已连接 1 个显示端",
      "details": "192.168.1.100",
      "timestamp": "2026-03-30T10:00:00.000Z"
    }
  ],
  "exportTime": "2026-03-30T10:05:00.000Z"
}
```

## 注意事项

### 测试前准备

1. **确保显示端已连接**
   - 打开显示端页面 (`/display.html`)
   - 确认显示端列表中显示已连接

2. **检查网络连接**
   - 确保控制端和显示端在同一网络
   - 检查WebSocket连接状态

3. **检查服务器状态**
   - 确认服务器正在运行
   - 检查服务器日志无错误

### 测试期间

1. **不要操作页面**
   - 测试期间避免点击其他按钮
   - 等待测试完成后再操作

2. **观察显示端**
   - 部分测试会发送命令到显示端
   - 观察显示端是否正确响应

3. **检查控制台**
   - 如有测试失败，检查浏览器控制台
   - 查看是否有错误日志

### 常见问题

| 问题 | 可能原因 | 解决方法 |
|------|----------|----------|
| 显示端连接测试失败 | 显示端未打开 | 打开显示端页面 |
| WebSocket连接测试失败 | 网络问题 | 检查网络连接 |
| 播放命令测试失败 | 未选择显示端 | 先选择一个显示端 |
| 时间解析测试失败 | 服务器API问题 | 检查服务器状态 |
| 模块初始化测试失败 | JS加载失败 | 刷新页面重试 |

## 扩展测试

### 添加新测试项

在 `public/js/self-test.js` 的 `tests` 数组中添加新测试：

```javascript
{
    id: 'custom_test',
    name: '自定义测试',
    description: '测试描述',
    category: '自定义类别',
    run: async () => {
        // 测试逻辑
        if (success) {
            return { success: true, message: '测试通过', details: '详细信息' };
        } else {
            return { success: false, message: '测试失败', details: '错误信息' };
        }
    }
}
```

### 测试函数规范

- 必须是异步函数 (`async`)
- 返回对象包含 `success`, `message`, `details` 字段
- `success`: 布尔值，表示测试是否通过
- `message`: 简短的结果描述
- `details`: 详细信息（可选）

## 相关文件

| 文件 | 说明 |
|------|------|
| public/js/self-test.js | 自测功能实现 |
| public/css/upload.css | 自测界面样式 |
| public/upload.html | 控制端页面 |
| server.js | 服务端API |

## API 接口

### GET /api/status

获取服务器状态

**响应示例：**
```json
{
  "status": "ok",
  "uptime": 3600,
  "displayCount": 1,
  "controlCount": 1
}
```

### POST /api/time/parse

解析时间表达式

**请求体：**
```json
{
  "text": "5分钟后"
}
```

**响应示例：**
```json
{
  "status": "success",
  "result": {
    "timestamp": 1711785600000,
    "description": "5分钟后",
    "type": "relative",
    "confidence": 0.95
  }
}
```

## MMD 角色鼠标和双指平移/缩放（2026-09-29）

自动验证：运行 MMD 指针交互与 AR 相机 runtime 定向测试、mmd-ar 测试网页构建。覆盖滚轮相机缩放、右键角色拖动、两指同步平移角色与捏合相机、取消事件清理、单指旋转/点击不回归，以及 AR pose 更新不覆盖手动角色偏移。手动验证：桌面右键拖动和滚轮；Android 正式 APK 与 HTTPS mmd-ar 页面分别检查单指旋转/点击、双指移动角色并缩放相机、锁定/失锁/重锁后的相对位置。

## 顶点布料 GPU 待验收（2026-10-03）

本轮仅完成独立网页构建、JS语法及四段GLSL编译检查，没有新增或运行测试。后续验收：

- CPU/GPU选项独立保存，重载/切模型/VMD/关闭物理后状态一致。
- 同位置不同权重接缝不分开，UV/硬边不变；反面重复层、多层交汇和不同表情拆点不误焊。
- 根部固定/自由末端、风和球/盒/胶囊碰撞，组开关、表情和复位一致。
- 主材质、阴影/AO、透明、粒子预览同步变形；无逐帧GPU粒子读回。
- WebGL2/浮点能力不足、初始化失败、上下文丢失时显示CPU回退，恢复时资源重建。
- 桌面与Android比较同模型3/5/10/45子步的帧率、CPU提交时间及可测GPU时间；不能把CPU提交时间视为GPU耗时。

本轮静态检查记录：11个相关源文件、构建产物68个JS模块及5段内联脚本/importmap解析通过，4段GLSL编译通过；不代表真实GPU运行与性能验收。

## 六轴IMU默认参数位置偏移回归（2026-10-03）

```text
专用测试 -> 13项通过
默认处理 + 无噪三类轨迹10秒 -> 旋转<1e-6m、平移<1cm、复合<3cm
带噪静置校准10秒 -> 残差<5cm；已有加速度标定 -> 静置对齐不再次引入倾斜
真实浏览器 -> 无噪按钮保留滤波12Hz/加速度死区0.08，噪声归零；原拖动/房间回归
模拟精度与手机实际精度分开，未校准误差不隐藏
```

## 刚体XPBD WebGL2

`node --test tests/mmd-ar-xpbd-webgl.test.js tests/mmd-ar-xpbd-webgl-browser.test.js`：真实Chromium/SwiftShader验证六种形状、关节、type2、全锁、CPU风/重力对照、一次读回、reset、渲染状态恢复、50次资源释放、上下文恢复与默认米娅生成网页切换。软件驱动不替代手机观感/性能验收。结果见[任务记录](../3rd/mmd-ar-test/docs/task/20261003_MMD刚体XPBD_WebGL2.md)。

## 骨骼跟随/顶点自碰撞验收（2026-10-03，未执行）

静态检查：15个相关源模块语法、7段GLSL编译、独立网页构建、74个生成JS和5段内联/importmap解析通过；未新增/运行测试或浏览器模拟。

- 米娅包体/两侧包带/链条/金属/毛毛随同一原骨骼系统运动，接触时局部偏移不整体脱离；比较CPU/GPU。
- 无碰撞时接近Ammo摆动；风/重力不重复；原关节K/限位仍由Ammo生效。
- 点面、边边、跨组接触两侧响应；邻接/接缝/附着不互相顶开，初始重叠层不爆开。
- 大旋转/模型缩放/表情/VMD切换/暂停恢复、组开关与旧偏好；组开关保留原骨骼刚体速度。
- GPU上下文丢失/能力不足回退CPU，位置/法线、透明、阴影/AO、预览与关闭组均一致。
- 快速跨面和深初始穿插的限幅收敛与残余穿透；手机3/5/10/45子步CPU/GPU耗时和内存，区分CPU提交与GPU执行时间。

### 2026-10-03 GPU 顶点布料超时保护

仅执行独立网页构建和源/生成脚本语法解析；未新增或执行自动测试、物理模拟或真机验收。待人工确认：旧GPU选择刷新可恢复；超过500ms回到Ammo且骨骼继续；正常任务可完成；高DPI切片无遗漏；切组/动作/销毁取消旧任务；隐藏页面与上下文丢失不重复提交；存储禁用仍能当次回退。

### 2026-10-03 角色面板/西施GLB

Blender4.5.4后台导出完成：7网格/7材质/22内嵌图像，无骨架/动画/背景板/相机，15,585,752字节。独立网页构建完成，77个顶层生成脚本及5段内联/importmap解析通过，资源清单两角色文件存在。未新增或执行测试，未浏览器/真机验收。待人工核对米娅↔西施、失败保留旧模型、刷新选择恢复、本地模型释放、静态控件禁用、AR/重力/灯光及材质观感。

### 西施“模型地址无效”修复记录
独立构建展开后实际display-pmx-runtime入口已接GLB，保留PMX校验与静态动作限制。构建完成，源及4个生成脚本语法解析通过，实际入口和指纹已核对；未运行自动/浏览器测试，设备加载待验收。

### 西施材质修复产物检查（2026-10-03）

新版GLB为18,837,776字节、7材质、30内嵌图像。实际JSON中身体/龙须emissiveFactor为0；裙子和角均为BLEND，基础色Alpha范围分别0..255和0..254；高光染色/IOR等扩展已保留。导出及独立网页构建成功，脚本语法通过。未新增或运行测试，浏览器视觉观感待人工确认。

### 2026-10-04 西施人物拆分与URL选择

完成记录：人物GLB为11,414,328字节，5网格/5材质/21内嵌图像，节点仅头发/角/脸/裙子/身体；裙子和角透明度保留。资源文件为xishi-ee3602cbb49e.glb，web-dist已重建。源与相关生成脚本语法、实际生成URL选择入口及资源清单检查完成；未新增/执行测试、未实机验收、未提交或发布。

## 2026-10-04 西施2 / AO45°（待设备验收）

仅完成Blender资源生成、PMX结构读取、源脚本语法检查和独立网页构建；未新增或运行测试。待确认：角色URL优先/记忆恢复/往返切换、默认VMD腿IK及身体/手指/衣物权重、Ammo/XPBD与穿插、移动端负载、原静态西施保留，以及AO无保存值45°/重置45°/已有保存值保留。

## 2026-10-04 接触阴影/SSGI及西施2交界（待设备验收）

本轮未新增/运行测试。完成资源导出、相关源/生成JS语法、GLSL ES 3.00着色器及合成片段静态编译、独立网页构建、PMX拓扑权重读取检查。GLSL编译使用静态颜色输出占位函数，不代表实际浏览器驱动/色彩或视觉验收。

待设备确认：默认两项关闭、分别开关/两项叠加、AO关闭、原透明alpha、主光方向更新、米娅/西施/西施2切换、低中高质量耗时、镜头近远和屏幕边缘漏光、透明头发效果、灯光重置。西施2须对照当前物理后端及关闭物理后的衣物表现；已知权重突变修正不等于物理异常全部排除。

## 2026-10-04 西施2胶囊方向静态核对

未运行测试。读取新PMX并按实际Three XYZ公式重建胶囊轴，与对应骨段比较：121个胶囊最大偏差0.000091°，>1°数量74→0；顶点权重相对上次发布变化0。Python语法、资源导出及web-dist构建通过。待设备确认碰撞接触变化；尺寸/位置拟合和具体权重归属不在此静态指标的证明范围内。

## 2026-10-04 西施2真实浏览器测试（已执行）

用户本轮明确要求浏览器测试，执行puppeteer-core + Chromium/SwiftShader，本地HTTP载入实际web-dist。先复现无物理动作尖条及Ammo/XPBD布料异常，再修正连通部件归属、附件权重转移与碰撞体拟合后复跑。主要皮肤/靴子布料权重由261/162/83/83个误归属顶点降为0。

最终独立off/Ammo/XPBD会话均完成静止/动作截图、刚体显示，pageerror=[]，27451顶点invalid=0，浏览器正常退出。初期默认45子步连续重载有TargetCloseError，原因未定；最终480×720、参考/子步10、fromSurface=false截图，AO/阴影关闭用于观察蒙皮，不能声明默认高负载长跑或手机性能通过。照片、执行脚本、日志含中断记录保存在`3rd/mmd-ar-test/output/xishi2/browser-check/`。新资源935cb111b2ba，未发布。

## 2026-10-04 西施2材质与碰撞检查

- 环境：Chromium headless + SwiftShader，480×720，AO与主/补光阴影关闭以检查材质。
- 静态GLB和西施2关闭物理后同相机对照：5个材质名称/PBR类型对应，法线与金属粗糙度恢复；截图保存在`3rd/mmd-ar-test/output/xishi2/browser-check/`。
- 面绕序审计：39067个三角形几何朝向与平均顶点法线同向、10个反向、4个退化；绝大多数重复翻转问题修正，少量源几何特例不强行改法线。
- 碰撞结构：159刚体，3个胸腰横向胶囊，双手/30指节胶囊，10个关节球；固定mode=0、衣物碰撞掩码2；尺寸和坐标均有限。
- Ammo短测：子步参考10，动作3秒，27451顶点均有限、JS错误0、浏览器正常退出。
- 不代表45子步长时间运行或移动端性能通过；已有袖片尖折、披帛穿插仍需精修。

- XPBD最终短测：子步参考10，动作3秒，27451顶点均有限、JS错误0、浏览器正常退出；截图和可复跑的材质/动作/碰撞审计脚本已保留。

## 2026-10-04 接触阴影/SSGI降噪验证

- `output/screen-lighting-check/`保存前后截图、独立浏览器脚本和日志。
- Chromium+SwiftShader，480×720，西施2静止、AO和常规阴影关闭，接触阴影强度0.7/距离0.6，GI强度2/半径2，低质量。
- 旧版软件渲染帧间隔中位数：关闭749ms，阴影731ms，GI723ms，双开741ms；首轮新版约786/882/919ms，双开独立复测约846ms。样本少且抖动大，仅说明新增滤波有开销，不作为硬件GPU性能结论。
- 连续切换测试在进入双开时被SIGKILL终止；独立双开复测正常退出、无JS/Shader编译错误（存在favicon 404）。新增纹理28→25、几何3→2，关闭后释放正常。完整页面出现GL_INVALID_VALUE(1281)，另行隔离排查；不可据此宣布完整页面零GL错误。
- 独立64×64确定性滤波测试：噪点方差比0.0580、深度边界串色0；低/高质量纹理计数均7，关闭后4；GL错误0、页面错误0。此数值只适用于测试输入，不代表角色画面噪点减少94%。

- 全新会话、两项始终关闭复测：纹理23/几何1，依然出现GL_INVALID_VALUE(1281)，说明该错误不依赖新增光照资源；独立新增模块GL错误0。完整页既有GL错误和连续会话稳定性继续列入待查。

## 2026-10-08 SSGI可调保边模糊回归

- `tests/mmd-ar-screen-lighting.test.js` 5/5通过：旧设置默认、参数夹取、0–3轮/逐轮半径、ping-pong目标不自读写、接触阴影alpha旁路、面板持久化与复位。
- 与阴影拟合及公网模型回退测试组合27/27通过；`npm run build:web:mmd-ar-test`成功，构建产物包含轮数/半径控件、设置模块及可变半径滤波Shader。
- 当前Windows环境缺少配置的`/usr/bin/chromium`，未执行GPU Shader实时编译、同角色画面颗粒变化/帧耗时比较；不宣称视觉降噪幅度，待可用浏览器/设备验收。

## 2026-10-08 UE 风格 SSGI 历史输入与分类回归

- `node --test tests/mmd-ar-screen-lighting.test.js tests/mmd-ar-contact-shadow-browser.test.js`：12/12通过；覆盖旧设置与轮数、Reduction/HZB奇数尺寸、相机/质量切换失效、前帧SceneColor采集、双缓冲无纹理反馈、alpha中心保留及UI分类层级。
- Chromium+SwiftShader/WebGL2 实际编译并链接 SSGI 重投影/HZB查询、颜色深度Reduction、双边降噪四类 Shader；同时既有接触阴影真实追踪大跨越测试通过。此次验证为Shader编译/链接和受控追踪，不代表角色画面画质或硬件GPU性能。
- `npm run build:web:mmd-ar-test`成功；构建将实现注入独立测试页生成副本，正式显示端未修改。
- 未进行用户模型实际画面、动态角色拖影、透明发丝边界和手机GPU帧时验收，继续保留在设备待办中。

## 2026-10-08 MMD-AR主相机联动CSM切片回归

- `tests/mmd-ar-shadow-map-size.test.js` 15/15通过；与公网GLB回退回归组合22/22通过。
- 覆盖near至目标角色高度×4的8角切片、角色及随行方向光平移时仍锚定相机切片、角色完全离开切片不回退居中、主相机移动时中心跟随且尺寸稳定、cameraScale 0.5/1/2、关闭联动旧模式及像素对齐。
- `npm run build:web:mmd-ar-test`成功；构建产物包含切片 fitter。当前Windows环境缺少配置的`/usr/bin/chromium`，未进行GPU阴影实时画面/角色覆盖效果对照，需设备或可用浏览器验收。

## 2026-10-08 MMD-AR后台恢复视角保持与Stable CSM

- `node --test tests/mmd-ar-camera-motion.test.js tests/mmd-ar-camera-runtime.test.js tests/mmd-ar-shadow-map-size.test.js tests/mmd-ar-web-characters-build.test.js`：23/23通过，2项真实Chromium浏览器测试因环境没有配置`/usr/bin/chromium`跳过。
- 回归验证独立测试页生成runtime的resize仅更新aspect/projection、不调用`fitCameraToModel`且不写角色根变换；模型首次提交仍保留自动取景。Stable CSM单切片使用切片包围球，主相机转向后半径/正交尺寸不变；既有整ShadowMap texel吸附与连续小位移不累计测试通过。
- 阴影帮助说明已更新为主相机near至目标角色高度×4的CSM切片、联动不额外乘0.5、关闭时保留legacy 0.5。
- `npm run build:web:mmd-ar-test`成功；本轮网页产物含resize保持视角注入。当前环境无法运行真实浏览器/GPU阴影画面，需在用户设备复验后台返回后相机/角色画面及阴影覆盖。

## 2026-10-08 Offline MMD 静态资源持久缓存

- `node --test src/apps/server/modules/mmd/mmd-resource-service.test.js`：17/17通过。覆盖固定版本profile、冷缓存原子写入、热缓存不访问上游、并发请求合并、损坏内容重取、旧版本普通目录清理、符号链接隔离、存储失败回退与旧版本路径兼容。
- `node --test --test-name-pattern='PMX profile validation accepts only local and fixed static same-origin MMD paths' tests/display-mmd-runtime.test.js`：1/1通过；显示端接受严格64位版本路径并保留旧同源路径。
- `node --check` 对 MMD 服务、server-app 与两处显示端脚本通过；`git diff --check`通过。HTTP ETag/immutable/304 与旧路由 no-store 已做路由契约检查。code v47 已发布并完成 LAN/WAN 全组件大小/SHA-256 验证；尚未在 Android Offline APK 上实测首次下载、重启/Runtime 更新后命中及角色初始化耗时，不声称手机性能已验证。

## 2026-10-04 MMD-AR编辑器首版

Chromium/SwiftShader 640×600，西施2，物理参考3子步，AO和阴影关闭用于交互验证。脚本、日志、截图在`3rd/mmd-ar-test/output/editor-check/`。

- 刚体width由0.8869947195改为1.0369947195；撤销/重做、多选阻尼均正确。
- 实际鼠标拖动X轴，位置由-0.00006095改至1.13942612；撤销恢复。
- 新增/删除/撤销/重做，关节springRotation[0]=12.5，预览重建及工程再次打开保持正确。
- 西施2工程自包含源PMX/贴图/VMD/GLB，5材质恢复MeshPhysicalMaterial；源PMX字节SHA一致。
- 透明PNG 256×256、RGBA、含0～255透明度；无编辑面板。
- 独立工程往返：9文件、展开16,503,601字节、再次压缩约14.9MB；K=12.5保持，中央目录声明300MB的输入被提前拒绝。
- 浏览器页面错误0，本地网页构建通过；未验证移动端/独立APK下载行为、大模型或长时间稳定性。

## 2026-10-09 正式MMD渲染同步
- tests/display-mmd-render-production.test.js 2/2通过：真实米娅、正式配置保存/复位/隔离、有效GPU组合、倍率保留相机、TAA历史失效/关闭释放、语音入口保留。
- 正式面板与语音17/17，渲染参数/TAA与屏幕光照20/20，GPU接触追踪/滤波5/5通过。
- npm run build:web:mmd-ar-test成功；31正式与34生成脚本语法通过，生成ESM相对引用无缺失。
- 旧PMX/AO文本及VM测试28项中16通过、12失败；覆盖HEAD源码对照失败名称一致，没有新增失败。
- 大场景测试需要软件GPU时间预算；渲染专项关闭刚体但保留骨骼动画，增加MMD_AR_SLOW_GPU=1选项，实际手机效果/物理和性能仍待验收。

慢GPU最终回归：MMD_AR_SLOW_GPU=1运行mmd-ar-screen-lighting-refresh-browser与mmd-ar-temporal-aa-browser，3/3通过、无跳过/取消；前者184.6秒，真实模型综合391.7秒。连同核心44项共47项定向通过。DPR1/2全部倍率、周期4/8/16/32、透明alpha、保存复位、后台、PNG及GLB均有效；四种光照组合有效像素18542/18542/18543/18543。接触开启下巴亮度118.36降至48.57，无遮挡胸部211.30保持。软件GPU完成时间约0.77–5.15秒，不能外推到Android硬件；TAA额外5张目标，在320×400/640×800/1280×1600时约4.1/16.4/65.5MB。

code48发布验证：931包内文件和工作区一致，RSA清单、LAN/WAN所有组件HTTP大小/SHA-256通过，旧版本精确清理无错误。servicePackage=false；手机/旧夹具待办保留。

### 2026-10-09 FSR2覆盖率最终组合验证

合并远端共享渲染并重建网页后，设置本机PUPPETEER_EXECUTABLE_PATH和MMD_AR_SLOW_GPU=1，九个定向文件串行执行38/38通过、零跳过（temporal-aa、screen-lighting、temporal-aa-browser、contact-shadow-browser、contact-filter-browser、screen-lighting-refresh-browser、background-resume、camera-motion、display-mmd-render-production）。真实米娅模式/320×400输出与160×200内部场景、PNG/透明/尺寸恢复、配置刷新复位、GLB、AO/接触/SSGI、后台/相机全部通过。新空间夹具追加覆盖重心断言后独立复跑1/1通过。构建/语法/差异检查通过。

全仓首轮npm test：1299项，1111通过/159失败/29跳过；Linux固定依赖路径、模型/构建资源、配置和旧VM/文本fixture等问题未在本任务扩修。mmd-ar-apk-parity挂起子进程被精确结束并记为失败；失败全名单见3rd/mmd-ar-test/docs/task/20261009_MMDAR_FSR2轮廓覆盖率排查.md。全仓结果并非通过，手机画质/性能也未验收。

## 正式FSR2渲染同步（2026-10-09）
- `tests/display-mmd-render-production.test.js`验证正式FSR2存储、刷新/复位、PMX加载、空间场景实际降采样尺寸、模式切换和旁路释放。
- `MMD_RENDER_SOURCE=production node --test --test-name-pattern='真实GPU' tests/mmd-ar-temporal-aa-browser.test.js`用正式模块运行同一解析参考，覆盖96组轮廓面积/重心/像素中心和TAA/FSR2真实Shader。
- `npm run build:web:mmd-ar-test`验证共享内部尺寸和内容指纹；独立真实模型测试覆盖组合效果及PNG旁路。
- Chromium软件GPU仅证明正确性，手机WebView视觉/耗时仍需设备验收。

执行结果：2026-10-09参数/面板/语音37、正式集成2、正式Shader3（96组轮廓参考）、独立真实模型1，共43项通过，无跳过或取消；共享独立构建、源码语法和模块引用通过。手机视觉/性能待验收。

发布验证：code49的931文件源码一致、ZIP CRC、RSA签名及组件约束通过；LAN/WAN全组件HTTP大小与SHA-256一致，精确清理无错误。首次WAN回读中断，完整流程重试成功。

2026-10-10 最终发布：code-v56.zip已发布LAN/WAN，16,936,308字节，SHA-256 3ca3606613e95faa931daa8a974154f2776a6cd6e087beba525cf3d421731e42；源提交34671c31。931文件快照及运行资源完整、ZIP CRC/RSA/组件约束、内外网全部组件HTTP大小/SHA-256通过，签名清单完全一致，精确清理无错误，两端code目录仅保留code-v56.zip。21文件93/93通过，无跳过；servicePackage=false，minApk=true/dependenciesPackage=false保持，未构建原生APK或恢复旧声纹。手机现场验收保留。

## 正式MMD灯光与动作同步（2026-10-11）

npm run test:mmd-production：97/97通过；npm run test:mmd-production:browser：1/1通过（155.0秒）；npm run test:mmd-production:independent：1/1通过（231.7秒）。99项零失败/跳过/pageerror。正式自测包括旧灯光、高光/AO边界键保留、十组预设/保存、固定资源/相对依赖完整、刚体避让解除回归、真实PMX待机/动态目录/MPL无导航及真实WAV/TTS音频时钟互斥。独立覆盖六类源码/预览VMD逐字节一致、下载/迟到保护/原动作/避让/后端重建。

npm run prepare:mmd-production、npm run build:web:mmd-ar-test成功；固定编译器与许可证/待机/舞蹈摘要校验。临时目录配额及测试夹具共用构建目录导致的首轮失败已修正测试环境；最终用任务专属磁盘缓存与固定模型缓存。真实风吹仍有刚体剩余接触，软件GPU观测不证明手机画质/性能或网格零穿模。全仓旧VM/文本及模型依赖失败不在本次扩修，未宣称全仓通过。

签名服务代码包v63已生成：release/offline-update/output-mmd-actions-v63/code/code-v63.zip（4679716字节，SHA-256 b934bf59301820d064d3802ea3b927634f5bb499f091af00e882cb3a62a7c77c），清单manifests/manifest-code-v63.json。516个包内文件逐字节匹配提交5ffa489c的构建快照，ZIP CRC、大小/SHA-256、RSA签名与组件约束通过；dependencies6、Node-min种子39、min APK34、dataRepair2引用沿用。模型资源、固定编译器/许可证与口型字典均齐全。未发布LAN/WAN或构建APK/依赖包。

servicePackage保持true：本次MMD全部收入v63，但工作区其他未提交显示/TTS源码有意未收录，按‘产物未覆盖最新代码时保持true’规则保留全局待出包标记；minApk=true、dependenciesPackage=false保持。包清单gitDirty=true记录原工作区状态，实际包源来自已提交快照并逐文件验证。

## FSR输出重建倍率验证（2026-10-12）

新增tests/mmd-fsr-reconstruction.test.js，两端共8项先失败后通过，覆盖1/2/4及旧存储/非法值、固定输入/不同输出、TAA/关闭/WebGL2旁路、DPR/奇数尺寸/硬件上限与实际元数据、历史失效和输入像素jitter。与原时域单元共16/16通过。

新真实GPU显示尺寸夹具固定场景64×64、显示256×256，输出64/128/256，10个正负15/30/45/60/75度三档对照共30组。独立与正式模块分别复跑通过，平均覆盖绝对误差0.01620951/0.01109060/0.00863342，2/4约降32%/47%；中心alpha255、GL错误0。参考来自解析几何8×8子像素覆盖，显示放大由Canvas2D drawImage执行；仅用于受控静态覆盖质量。

定向首轮62项61通过/1失败：旧模型用例依赖裸默认历史0.9而真实默认预设0.85。固定夹具历史输入后又定位复位应取预设抖动0.20；按当前预设行为修正断言，最新真实模型独立复跑1/1通过。验证160×200源输入下三档输出、4×PNG指定160×200与尺寸恢复、TAA保存重建2但不应用、刷新/复位及GLB。其他61项无失败。最新更严格PNG全帧旁路断言纳入全仓执行；最终汇总记录在任务末尾。

最终核心四文件串行复核23/23通过、零跳过，已包含最新PNG所有请求尺寸帧不得再次缩小的断言。全仓1694项1545通过/131失败/11取消/7跳过；APK-parity挂起进程被按父PID与文件名精确结束，原FSR模式在全仓中60秒超时但串行复核通过。失败/取消全部位置与名称列入docs/task/20261012_MMDAR低倍率FSR斜边优化.md，全仓并非通过。

## 工作区非日志/模型源码归档（2026-10-12）

`npm run test:mmd-production -- tests/mmd-ar-human-gaze.test.js`：226项，225通过、0失败、1跳过（本机浏览器未暴露GPU时间查询）。新增3项覆盖手动字段默认值、合法角度/边界拒绝及共有眼grant读取；已有真实DOM与GPU降级、MPL/动作/物理/头部/TTS回归通过。5份修改源码语法与npm独立WEB构建成功。首轮/tmp配额触发10项环境失败，改用项目内TMPDIR后复查；未为环境问题修改代码。手动眼球真实模型与手机观感未验收，本轮只提交Git，未部署新网页/正式包或APK。

## AI模型发布与双向同步（2026-10-12）

运行npm run test:ai-models，27/27通过，无失败/跳过。覆盖固定分类/稳定清单/拒绝测试数据、重复项和非法路径、符号链接、HTTP截断/超限/坏哈希/错误状态、下载原文件保留及临时清理、分类选择、SSH显式shell、真实Python事务/备份/第二次替换失败回滚、HTTP内容校验与重定向拒绝，以及上传整链路的重复复用。三个源文件语法通过，无新增生产依赖。

实际首次发布30项约1.04GB，重复上传复用30项；远端全量文件指纹与服务器回环HTTPS 30项通过，公开Host/SNI与CA验证保持。客户端外网目录/清单HTTP200、13项小文件完整指纹、GTCRN空目录真实下载/再同步复用、现有模型全30项复用通过；不将回环校验声称为跨WAN全量下载。未运行推理或构建APK，Windows实际兼容待使用环境验证。审计位于.git/ai-model-publish-20261012。

## Offline aimodel开关（2026-10-12）

`TMPDIR=/mnt/AASC/.git/offline-aimodel-sync-20261012 npm run test:offline-sync`：33/33通过，无失败/跳过。覆盖默认关闭且零aimodel请求、`-aimodel`/`--aimodel`与watch组合、重复/带值拒绝、父目录/直接源映射、模型下载和二次复用、根manifest原子写入/不变复用、镜像作为后续下载源、坏哈希保留旧manifest及根manifest符号链接拒绝。watch连续两轮串行成功，后续轮次复用已镜像模型。未运行全仓测试，未同步生产模型目录。

`TMPDIR=/mnt/AASC/.git/offline-aimodel-sync-20261012 npm run test:ai-models`：30/30通过，无失败/跳过；覆盖共用安全路径变更对既有独立模型下载、上传与回滚的回归。

本地播放补充：`node --test tests/tts-provider-doubao-playback.test.js tests/display-mmd-tts-actions.test.js tests/agent-chat-tts.test.js` 22/22通过。使用本地构造Opus包经真实worker解码、现有内存缓存及隔离HTTP，GET/HEAD/Range/416、Chromium Audio实际播放/ended/停止/下一句和DisplayLipSyncAudio来源清理均验证；无上游请求或账号音频。实际MMD模型、Android及其它设备音频仍未验收。

## 豆包普通LLM网页fetch（2026-10-12）

Chat2API173/176通过，仍同3项Windows chmod失败；TTS/解码/权威配置/浏览器97/97，旧播报19/19。bridge9项覆盖背压、来源/context/session绑定、配置关闭/冲突/容量/403/预取消、iframe与主frame导航、连接期间导航/授权撤销/换凭据、迟到连接及CDP detach/目录send挂起截止。配置浏览器验证默认关闭、显式会话授权、WS成功/失败回填/断线与只读自测；真实隔离Chromium CDP、HttpOnly假sessionid与页面fetch/SSE接线通过，所有网页请求本地拦截、清理不关用户标签。自测新增doubao_web_runtime_config只读结构检查，不连接浏览器、读取会话或发聊天。实际官网/用户账号/think和expert/设备未验收。
## PMX加载进度条显示端旋转自测（2026-10-14）

`node --test tests/display-mmd-loading-rotation.test.js tests/display-stage-rotation.test.js` 共5/5通过。测试使用正式显示页结构和舞台/MMD样式，在1280×720横屏与360×800竖屏下分别设置0°/90°/180°/270°；检查文字与进度条旋转方向、屏幕四边界、显示状态、ARIA百分比和填充比例。未构建或发布服务包/APK；Android Offline WebView安全区与实际观感待设备验收，`servicePackage=true`。

## 控制端任务面板、TTS透明度和服务器端口自测（2026-10-14）

`node --test tests/task-panel-portrait-layout.test.js` 共2/2通过：360×800竖屏任务卡片横向滚动、实例/结果列不越界且文档无横向溢出；1280×720横屏仍保持三列。任务筛选继续有效。

`node --test tests/display-tts-background-opacity.test.js tests/server-port-config.test.js` 共7/7通过：TTS透明度默认20%、0%–100%范围/1%步长/规范化、正式控制端Settings双向百分比换算、WebSocket持久化和连接补发、Chromium渐变alpha0.13/1与4px模糊/文字不透明度；服务器端口1/65535边界与非法值拒绝、远端消息契约、控制端和显示端跳转代码及内联脚本解析。Offline code v78签名、大小/SHA-256和ZIP完整性通过；普通子服务包manifest大小/SHA-256匹配。另运行 `tests/display-websocket-reconnect.test.js` 4/4通过；任务链接、主题及光晕相关回归39/39通过。

Offline Android WebView的真实布局/滑块和托管服务器实际端口切换尚未现场执行。Offline code v78未发布；针对SM-N9500的通用强制更新请求被接受但设备服务启动时间未变化，不能视为已更新。`servicePackage=true`、`minApk=false`、`dependenciesPackage=false`。

## MMD-AR单点牵引稳定性回归（2026-10-14）

`tests/mmd-ar-human-physics.test.js`16/16：真实米娅父空间metadata高度、默认深肘屈曲、手/脚/头/骨盆各10秒无重力单点全骨骼位置/转角跨度、反复目标30/60/120fps一致性；兼容原On/Hold/Off/Comply、自由/旋转、PMX限位、骨长、取消加载及原生资源释放。全身末秒位置最大13.64mm、转角最大0.03590rad，可达末端误差小于20mm；不可达目标保留原值。

身体/PBD/标记23项、镜头手势5项、动作7项共35项通过；真实米娅浏览器实际鼠标单点拖动，按900物理子步采样最后90步十一点跨度小于身高2.5%，多目标/重置/模式及面板横竖屏1/1通过。`npm run build:web:mmd-ar-test`通过。桌面无渲染物理步进中位约2.1–2.3ms、P95约3.0–6.7ms，原生分配恒定；不代表手机或完整渲染性能。未出APK/部署，其他PMX/实时动画服饰/AR/手机仍待人工验收。

额外`tests/mmd-ar-camera-motion.test.js`相机VMD回归：默认Chromium参数出现页面断开/模型就绪超时；/tmp包装显式使用共享内存后原测试2/2通过，未改相机源码或测试。

## MMD-AR Off释放稳定与默认关闭重力（2026-10-14）

`node --test tests/mmd-ar-human-physics.test.js tests/mmd-ar-human-ik-pbd.test.js tests/mmd-ar-ik-markers.test.js tests/mmd-ar-ik-camera-gestures.test.js tests/mmd-ar-human-actions.test.js`：39/39通过，无跳过。身体20项包含重力缺省/显式true和UI未勾选、10个真实PMX释放/全Off静置场景、自由身体释放仍保持整体位置、位置Off/旋转On独立状态及取消残余拖动；旧目标/骨长/限位/生命周期和30/60/120fps继续通过。

真实米娅On3秒→Off10秒，关重力末秒全骨位置跨度0.08–1.12mm、角跨度≤0.00240rad、最大角速度≤0.0028rad/s；开重力位置跨度2.75–5.20mm、角跨度≤0.05619rad、最大角速度≤1.621rad/s，仍有接触抖动。原生分配恒定、销毁归零；桌面无渲染物理CPU中位约1.77–2.08ms/P95约2.18–3.95ms，不代表手机完整帧时。

`npm run build:web:mmd-ar-test`及6个源/测试模块语法、定向差异空白检查通过。`TMPDIR=/var/tmp node --test tests/mmd-ar-human-physics-browser.test.js`1/1通过（约348秒）：真实拖点→保持→面板Off→主动重力，每段实际采样904子步，最后12帧Off摆幅占身高0.023%、主动重力0.213%，标记跟随正确；随后多目标/重置/模式与横竖屏继续通过。首轮临时IndexedDB IO失败改用/var/tmp；SwiftShader全灯光约0.3fps导致采样超时，测试通过现有设置关闭阴影/AO/GI/抗锯齿并降至0.25倍率，保留真实蒙皮/衣物物理和全部物理子步，不改产品画面默认。未出APK/发布，手机/其他PMX和实时VMD服饰/AR仍待验收。
## 普通子服务器主服务器更新阶段自测（2026-10-14）

执行`npm run test:subserver-update`：55项通过。实际HTTP与双进程用例验证从主服务器取包、切换独立代码目录及本节点API真实版本；其他用例覆盖锁指纹/依赖版本、APK重装提示、目标机npm失败不停车、TAR链接/越界/校验和/长路径、并发/force、健康失败回滚、异常退出恢复、动态心跳完成结果和原配置/resources/results保护。

边界：当前已验证普通tar事务。用户追加共用Offline服务/依赖ZIP后，待确认方案并补充共享签名清单/ZIP读取、版本固定与发布切换测试；未生成或发布新服务包/APK、未安装设备。

## Offline min 独立首装与 LLM 外置自测（2026-10-14）

`npm run test:ai-models`36/36、`npm run test:offline-bootstrap`60/60及Android `:app:testDebugUnitTest`218/218通过。验证可信目录/TTS与LLM完整集、归档路径、服务种子、独立HTTPS资产、空内置LLM集合、旧兼容指纹、首装版本目录/latest恢复、WebSocket握手和模型/首装中断恢复；控制端`offline_native_models`仅查询原生状态，不下载或加载模型。

扩展回归46项43通过3失败；浮层leftMargin、固定displayId种子和登录按钮旧锚点均在HEAD基线重现，列为自测维护待办。干净设备首装、实际模型上传/无网推理与旧APK覆盖安装仍待验证，未构建或发布正式APK。任务见`docs/task/20261014_OfflineMin独立首装与LLM外置实现.md`。

## 豆包Android完成保存与会话列表复验（2026-10-14）

`npm run check:chat2api`：243项，240通过；三项Windows chmod断言与修改前基线一致。新增测试使用虚构凭据覆盖正式原生回调、固定只读协议、空列表、401/403/匿名/HTML/异常业务/结构/超限/超时/取消、同账号去重及凭据版本保护；本地HTTP贯通正式JS/OAuth/存储及非回环管理鉴权。

`node --test tests/chat2api-mapping-ui-browser.test.js tests/chat2api-manual-account.test.js`：隔离Chromium2项、手动账号7项通过。独立浏览器不加载用户profile，不访问豆包；账号新增/失败仍保存/复验更新和旧API映射通过。真实Android登录完成保存、官网列表响应契约和聊天/TTS能力各自待独立验收。

## 主服务器共享包与平台依赖自测（2026-10-14）

`npm run test:subserver-update`62/62，包含组构建/独立版本复用、主服务器同源ZIP下载与真实双进程API健康、Node min直接Offline分组安装、发布/镜像、平台ABI与文件冲突、缓存篡改和整组回滚。控制端新增`server_runtime_version`，读取实际code/dependencies目录并显示最近更新失败。2MiB随机文件覆盖Node26大ZIP背压回归。

`test:offline-bootstrap`60/60、`test:offline-sync`36/36、签名/发布23/23；Android全部223/223，包括新增5项分组解析/内容指纹/链接/冲突测试。两个ASR大文件夹具在默认/tmp遇配额错误，改用`JAVA_TOOL_OPTIONS=-Djava.io.tmpdir=/var/tmp`后通过。真实四组v9内容指纹及Android/Linux/Windows组合锁验证通过，Linux express/ws/sherpa-onnx-node加载通过；Windows及Android/Termux设备安装、更新、回滚待实机验收。

## 数据修复与 release 基线自测（2026-10-14）

`npm run test:offline-data-repair`46/46、`npm run test:offline-bootstrap`62/62通过；覆盖同源脚本真实执行、配置/版本/产物事务、并发拒绝、中断恢复、签名首装种子联动、0/1/2累计迁移、损坏状态拒绝和只读自测。现有v1/v2验签及原脚本摘要验证通过，实际release数据版本2、两项业务效果正确；重复同步通过。提交快照Android228/228通过（52个测试类，0失败/错误/跳过），包括首装/覆盖保护、签名兼容集合、成功证明与失败去重。

控制端`offline_data_repair_baseline`只读原生版本与pending状态，不执行修复或联网；正式min/服务/累计包发布、真实设备升级与干净安装另验。

## 普通 APK 冷启动端口保留自测（2026-10-14）

Android单元232/232（0失败/错误/跳过）、打包profile与端口契约16/16通过。新增回归覆盖8071重复启动保持、1/65535合法边界、类型/浮点/超界回退、Offline8081兼容，以及健康URL读取真实配置并拒绝损坏JSON。设备通过现有WebSocket设置8071，权威回传和HTTPS 200通过；普通APK同签名v2覆盖安装并force-stop重开后，配置8071、/api/status 200/ok、新连接权威8071与主节点目录在线URL8071通过，nodeId和主地址保持。Offline仅配置8081核对，无安装或启动。

配套`aasc-display-withserver.apk`已原子同步外网node-min；公网HEAD200、16段Range206按ETag锁定同文件，完整282,548,655字节合并SHA-256 `26e01a04bfd42d8609c3fe324a1c8563005d3dc16224735de028cd11eb1a184c`与本地一致。


## Chat2API 默认映射与账号复用（2026-10-14）

`npm run check:chat2api`249/249、`npm run test:offline-data-repair`47/47、`npm run test:offline-bootstrap`62/62，独立Chromium模型编辑/账号2/2。新增defaults模块6项使用虚构账号，覆盖全部10条兜底、未知模型、精确/通配优先、大小写覆盖/删除恢复默认、有效列表只读、并发导入去重、禁用/删除保护、自定义根隔离及真实调度与登录提示。release基线3已真实执行累计修复，种子不含accounts.json；发布器新增四组依赖全字节验证与篡改拒绝用例。首次自测的隐式私人旧资料读取已收紧和清理临时副本，最终测试不使用真实账号。未操作手机升级或运行真实官网聊天。


默认映射发布终验：LAN/WAN最终清单字节一致(code85/deps9四组/min47/repair3/seeds85/数据基线3)；全部资源真实HTTP字节/大小/SHA匹配。最终重复核验仅复用已下载且同URL/强ETag/大小的大文件，清单/修复/种子重新请求。严格四类清理白名单本地/远端回归扩充后47/47；旧LAN seed69/WAN seed79已校验恢复，旧v2归档SHA保持。APK归档DEX核查min41不支持分组/累计兼容，min45支持分组，min47支持分组与compatibleDataVersions，三者均具备最低APK门控；设备未升级，min41需直链安装47。


## 整包首次启动与旧下载目录清理（2026-10-14）

Android完整单元246/246（新增OfflineFullApkActivationTest14项），test:offline-bootstrap62/62。真实临时目录验证安装身份、full/min/普通分支、强制根服务入口、代码/依赖版本及路径、健康前不删/失败回退、同版本重装/日常热更、中断恢复/并发指针、冻结目录/active与previous保护、未知目录/链接/私人数据/ZIP、额外模型保留及备份不跟随链接。未覆盖安装当前ADB Offline，正式full构建/发布与手机真实健康仍未完成。

## min61 完整卸载重装诊断（2026-10-16）

SM-N9500经备份校验后真实uninstall/install min61，首启前files不存在；备份431,640,576字节/26,420项/23,605文件，SHA256 `cd88b4ab5ef4d66f1009cbe19786e900f98ff1c613618ed9ad43fe32d58ef087`，安装APK与已发布min61摘要一致。LAN预览50,949,299字节，网页操作完成启动器106和服务code106/deps10/task1安装，pendingHealth=false；约5分半，解压/校验/合并期间页面错误停留下载100%。

安装页ready后无模型提示；返回显示端/授予摄像头权限后提示才创建，默认TTS+ASR/声纹342MiB。DOM实测first.top=545.92、viewport.height=388、scrollY=0，提示完全在视口外但JS已handled=true，手动滚动后实际可见。证据存`.cache/adb-min61-reinstall-20261016-131120/`，不入Git；未下载权重、未改生产代码、未重跑自动套件。待确认后补首装完成衔接、提示真实可见才确认、解压/校验/合并阶段的自动与设备回归，不能沿用“两帧即展示”的旧验收。


## 首包自动准备、更新确认与模型弹窗回归（2026-10-16）

`npm run test:offline-launcher`36/36，`npm run test:offline-bootstrap`63/63通过；Android Offline/Node定向153项中152通过、1既有publishedV9Groups归档环境跳过。新增真实Chromium验证自动首包无需点击/无取消、返回键不终止首包、分阶段与重载恢复/只读握手重试、更新仍走确认入口、273px下载/稍后按钮完整可见、视口外/后台不消费首次令牌、恢复前台后消费、旧宿主能力兼容、模型进度/取消/完成收起；后端覆盖同快照首装归并、失败不授提示资格、旧原生标记迁移、阶段心跳和计时器清理。原CRC/签名/事务回退用例继续通过。

SM-N9500完整备份后uninstall/install min62，启动前files不存在；隔离签名code110自动下载并完成解压/校验/合并，首包无取消/手动确认，健康后自动收起。模型弹窗默认TTS+ASR/声纹342MiB，273px实际视口提示top0.19，应用最终同源CSS后下载/稍后按钮bottom256.38；稍后收起，权重未下载。最终min62/code112内置18项与源码/ZIP逐文件匹配，CRC/profile/原签名通过；真实原更新提示确认前不下载、稍后可关闭；测试源退出一次连接拒绝后，旧110保持，恢复源/重新检查/确认完成112健康更新。冷启动HTTPS API ok/v112/deps10/task1 verified，launcher112/pending为空，模型提示不重复。

证据在`.cache/adb-min62-first-20261016-134518/`不入Git。首包观测为110、最终112补布局并经真实更新/冷启动；测试源仅改本轮内存配置、未改产物/生产清单，冷启动已恢复默认源，调试/采集/临时HTTP源关闭。未验旧full/真实模型下载加载推理/基准性能，未发布。

## 真人默认两腿前后翻转复核（2026-10-16）

只读复查固定二维点、BODY/PMX映射与18支既有实际数据。真人current的点26膝相对点25膝相机深度差纯二维+0.209126m、加深度+0.216844m；与原图前腿视觉关系相反，记录失败；bent-left/right约-0.086520/-0.086016m，显示前后多解/初值敏感。未发现全局左右链反置，无重推理或算法修正，不将其他种子符号正确称完整姿态通过。

## 肩髋深度线索核查（2026-10-16，未运行新算法）

只读核查原八骨段提示没有左右肩11↔12/左右髋23↔24的横向关系；原始浮点图5×5取样显示真人肩右近、髋略左近，髋分数0.578/0.607未过原0.65门槛。三图肩髋差值与拒绝条件归档于刚体任务，不当可靠关节z；肩髋异号可因扭转或表面污染，不强行同向。后续新增约束须验证胸腔/骨盆独立及交叉手脚反例，不能由同侧髋近直接断言该脚近。本轮没有新推理、物理运行或算法通过声明。

## 肩髋横向深度临时对照（2026-10-16，工具检查完成，质量未达标）

新增忽略子目录torso-depth独立取样/躯干成对力/真实运行报告与三份检查工具；19合成、205实际数据/同初值/历史复现/原始哈希/释放、24报告/切图/正侧/390px检查通过，共248项。9历史二维加本轮18支真实物理共27条质量通过0，不能将工具通过当还原通过。鲜跑旧八段9支与历史实际坐标最大差0，同321骨快照与相机、原二维/左右保持；所有原生实例finally分配归零。真人/示意仅肩接受，动漫两组与三图髋拒绝，原分数门槛0.65保持。肩新力实际进入chest；合成髋进入hips且可与肩反向扭转，不给手脚硬传深度。真人默认RMS8.419934→8.430146%，前膝相对远21.684→19.328cm，仍翻转；动漫完全回退，示意基本不变。原生/显示最大约38.05cm、共享角度差53.53°仍保留。细节、参数和命令见肩髋任务执行记录及模型测试方法；生产未改，手机/WebGPU/运行中推理取消未验。

## 人物分割前置方案（2026-10-16，尚未运行）

核查当前RTMPose整图扩边无人物分割，已形成三图原图/人物裁剪/同框抠图对照方案；拟核对ONNX人物mask、原图双向坐标映射、漏肢/边界/主体不明回退、人物内部深度取样与同初值实际回读。mask不能区分交叉左右腿或证明隐藏关节z，深度主线保留原图上下文。模型仅查官方资料、尚未下载/推理，运行代码未改，无新测试通过声明。具体参数、候选与用例见人物分割评估task。

## 人物分割辅助骨骼三图对照（2026-10-16，临时完成，质量未达标）

PPHumanSeg固定6,163,938字节ONNX/官方LFS摘要，Worker本地三图分割约40.2/29.3/31.3ms；结构筛查3/3但本次视觉复核仅真人/示意可作实验，动漫误含小猪/剑、两新分支拒绝三维并回退原图。九次RTMPose原图/crop/cutout，三原图输出及三实际控制组精确复现历史，原图映射/同321骨/固定相机保持。7实际×720步/28正侧图，真人抠图前膝仍远21.705cm（原图19.328cm），示意共同参考裁剪6.869%优于本次抠图8.212%，不是准确率。21合成+89实际数据/释放/取消/回退+25报告与390px共135项工具检查通过，7姿态质量通过0。Worker取消实际回cancelled、正常2模型释放、物理原生分配归零；报告只读，正式流程/手机未验。完整资源/回退/命令见[人物分割任务](../3rd/mmd-ar-test/docs/task/20261016_MMDAR人物分割辅助姿态计算.md)。

## 真人本图左右腿对应修正（2026-10-16）

按用户标注在临时person-seg增加原始/膝踝/整腿三候选，两种输入共六支720步和24张实际图。24单元+58结果+36报告共118项通过，旧135项复跑通过；原始控制坐标差0、原缓存摘要保持、原生分配归零、390px与12种显示组合通过。局部交换保留髋，实际左膝跟随原26号膝；整腿交换原生/PMX差228.68/416.06mm失败而不采用。默认局部抠图差4.590mm，但抬高膝仍更远169.37mm、腿深度提示0条，六支完整姿态质量0通过。方法及命令见[左右对应任务](../3rd/mmd-ar-test/docs/task/20261016_MMDAR真人坐姿左右腿归属修正.md)；正式全身IK和其他图片未变。

## 默认图片姿态恢复MediaPipe（2026-10-16）

用户确认恢复最早MediaPipe检测＋Pose、33点估计world。默认清单用例先红后绿；定向Node27项和串行真实浏览器19项、WEB构建通过，无环境跳过。公开参考图33/33点、11目标、270实际子步有限，相机11点/1.9%；动漫3候选默认女孩、11/12身体点、10目标。取消/无人图保留目标，原粘贴/叠图/相机回环继续通过；390px无横向溢出。默认仅请求两MediaPipe权重、无RTMPose权重请求、网络全GET；缓存/分发SHA、源与生成副本和56173实际清单一致。模型world是估计，坐姿/遮挡准确度与手机性能未因此通过。详见[恢复任务](../3rd/mmd-ar-test/docs/task/20261016_MMDAR图片识别切回MediaPipePose.md)。


## NLF-S独立试验（2026-10-16）

```text
官方半精度裁剪/整流程比较 → 三图差<0.001mm
官方FP32头/固定ONNX比较 → 三图归一化差<3.1e-6
JS重建/官方XYZ → 三图差<0.001mm
浏览器WASM与WebGPU → 三图有限XYZ与同输入对照<0.005mm
WASM请求审计 → 仅本机GET、实际加载原图与ONNX
390px布局 → 无横向溢出；不是手机推理性能验证
目视质量 → 真人左右腿、动漫手脚不通过，不自动接入VAM
```

复现路径与命令见3rd/mmd-ar-test/docs/usage/mmd-pose-model-testing.md的NLF-S章节。


## 控制端竖屏任务卡片下拉选择（2026-10-22）

`node --test --test-concurrency=1 --test-reporter=tap tests/task-panel-portrait-layout.test.js tests/task-panel-llm-server.test.js tests/task-link-panel.test.js tests/task-common-capabilities.test.js tests/task-widget-log-noise.test.js`：27/27 通过，零跳过，其中完整卡片下拉浏览器专项 8/8。

专项使用真实卡片及实例/结果渲染，验证竖屏展开后纵向滚动、选中后收起为相同完整卡片、状态/进度及全部操作按钮、独立卡片动作、搜索与无匹配提示、刷新保留焦点/光标/滚动位置、任务删除、键盘及手机触控模拟。横屏断言无下拉入口，保留原搜索栏、常驻卡片列表、240/200 像素任务/实例列和三列布局；方向往返及 320 像素浅色主题均通过。页面自测覆盖展开、收起及横屏；展开/收起截图已检查，JavaScript 语法及 git diff --check 通过。

本轮未执行真实任务、Android 实机触控或出包发布；浏览器中拦截创建/配置等动作以验证参数与冒泡，服务代码包待构建，正式设备需部署后检查观感。

- 额外仓库全量 npm test -- --test-concurrency=2 未完成：日志已出现107条失败，涉及符号链接、正式显示端及浏览器模块；多个浏览器测试长时间运行后停止本轮测试进程树。未完成逐项基线归因，不记全量通过；日志保留tmp/hmr2-web-proof/full.log，需独立低并发复测。自动审批拒绝临时目录清理，.tmp-tts-browser-bsCFV1保留且不入Git。

## Chat2API远程登录

- `npm run test:chat2api-remote-login`：12项通过；覆盖独占会话、输入顺序/边界、账号更新冲突、过期/断线及启动中断线清理，复用CLI捕获测试。
- 真实Vivaldi本地夹具覆盖中文输入、拖动、JPEG画面、字段采集和临时profile清理；需要本机Vivaldi，使用headless测试不碰当前登录。
- `npm run check:chat2api`：362项通过；真实官网10种Provider需分别人工验收，本地通过不代表官网登录成功。

### 登录tab关闭回归（2026-10-22）

`npm run test:chat2api-remote-login` 12项通过；真实Vivaldi新增其他标签不被接管/关闭、关闭登录后进程不退出、再次登录PID相同且凭据环境为空、服务stop后目录清理的断言。

本轮`npm run check:chat2api`：363项通过，0失败。

### 外部登录共享豆包浏览器（2026-10-22）

- `npm run test:chat2api-remote-login`：13项通过；真实浏览器共用port租约、关闭登录保留运行页、固定profile重连同WS端点、错误profile拒绝及持久化退出确认。
- `AASC_LOGIN_HEADFUL=1 npm run test:chat2api-remote-login`：13项通过，验证Vivaldi有窗口模式下内置prefs API能修改退出确认；临时profile与正式账号隔离。
- 重连通过主动断开CDP连接模拟服务连接丢失；未强杀正式服务。官网真实账号、验证码和跨平台行为仍待现场验收。

- 最新共享浏览器回归`check:chat2api`为364项：363通过、1失败（speech-upstream.test.js第21行要求相邻启动间隔>=4ms）；重复整套仍出现，单独运行该文件6项通过。本轮未改语音调度代码，不声明整套通过，计时稳定性留待归因。最终有窗口13项含旧登录Context定向回收及旧会话迟到清理保护通过。


### 聊天媒体能力与图片续聊（2026-10-23）

图片35/35、Chat2API399/399、流式66/66、上下文8/8通过；最后片段规范化/工作区签名扩展影响范围55/55和配置/双端图片浏览器等10/10通过。控制端“聊天媒体上传配置”只读检查复选框/profile类型，不发消息、不改配置。

隔离真实LLM模块覆盖raw三轮、参考图ID变化、引用重启保存/失效恢复、禁图与WS权威快照；官网抓包后按保存凭据用Responses独立新会话验证豆包/Qwen/GLM带图与纯文本追问均同会话成功。GLM首次官网误落旧会话的一轮问答尚待精确清理，不能记为无残留。Android入口和部署待验，未构建服务包或APK。


### 视频上传默认关闭（2026-10-23）

图片套件35/35通过，补充新建表单默认false/显式true编辑保留后，配置与两端图片浏览器等定向7/7通过。视频生成仅核查当前官网页面和前端源码，无真实生成请求；实现和端到端验收仍待确认。


### 聊天视频与主AI原生视频（2026-10-23）

新增 `npm run test:chat-videos`，涵盖Provider/Responses、真实LLM隔离、任务状态与恢复、历史/清空、双端DOM和实际解码；控制端“聊天视频播放器”自测只检查标记，不创建聊天或生成任务。视频完整30/30、补部分保存失败定向10/10、图片35/35、Chat2API413/413、流式66/66及清空/生命周期27/27通过；最终提交验证以changelog为准。

豆包与GLM独立任务的实际样片分别用环境变量AASC_VIDEO_PROOF喂入同一浏览器测试，完成原气泡/多视频/文字分片/历史恢复与实际解码。Qwen实际创作积分不足；Android与主AI真实账号工具触发未宣称通过。生产服务未部署。

### Qwen千问创作视频新入口（2026-10-23）

`npm run test:chat-videos` 37/37、`npm run check:chat2api` 419/419；补HTTP/认证边界6/6。用保存账号经正式Node任务服务查询已有视频并保存，627,730字节H.264/1280×720/5.163秒，实际样片双端浏览器2/2。新创建一次返回明确15004（当前余额5、界面费用30），成功创建/参考图最终结果及Android部署后仍待验；测试不写当前AASC聊天。

## 独立 ASR 网页发布（2026-11-16）

静态网页部署到 `https://c.aasc.us/mnt/asr/`，Worker 根据网页目录相对读取 `../aimodel/sensevoice/`；本地服务提供相同 URL 结构。2 项 Node 测试通过；网页、模型、模块与 WASM HTTPS 可访问，远端上传文件 SHA-256 与本地一致；真实麦克风待验收。

## 独立 ASR VAD 红线与模型就绪（2026-11-16）

`/mnt/asr` 的 5 项测试覆盖模型加载失败/重试及录音禁用、静态服务、RMS 与静音倒计时、短语音和 59 秒上限。静态网页已发布，5 个更新文件公网 SHA-256 一致；真实设备的麦克风、VAD 观感和模型加载待验收。

## 独立 ASR 标准 HTTP 缓存（2026-11-16）

本地 `npm test` 5 项通过，包括模型和词表缓存头、ETag 与修改时间 304、ETag 优先和非模型资源。线上 Apache 配置语法检查成功，模型及词表响应带 `public, max-age=0, must-revalidate`，匹配 ETag 返回 304，错误 ETag 返回 200，校验文件及网页未被设置该缓存规则。浏览器大文件实际保留情况未验证。

## 独立 ASR Android 界面同步（2026-11-16）

`npm run build:apk -- --offline --max-workers=1 -Pkotlin.compiler.execution.strategy=in-process` 和 `npm run test:android -- --offline --max-workers=1 -Pkotlin.compiler.execution.strategy=in-process` 成功；VAD 2 项测试覆盖 RMS、倒计时、短语音和最长时长；debug APK v2 签名通过，内置 SenseVoice 模型与词表大小正确。ADB 无连接设备，未验证真实界面、麦克风与模型重试。

## 构建与测试临时目录（2026-12-31）

apk-build-orchestrator、apk-build-profile、offline-apk-build-profile、display-local-media、llm-local-routing 首轮 47 项通过。增加准备失败、复制失败及旧包保留断言后，前三组 19 项通过。检查临时根目录和 tmp/aasc-display-library-* 均无本轮夹具。使用模拟构建，不生成真实 APK。
