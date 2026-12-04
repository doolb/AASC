# 正式GPU推理

桌面当前支持Linux x64硬件GPU：ASR/声纹默认Vulkan Compute，Qwen3.5支持GPU文本和图片，沿用原Chat/Responses接口及llm-server任务。无有效GPU、运行库或模型时报告该能力不可用，不回退CPU。显式选择Android目标仍经原路由。

桌面 LLM 原图支持 PNG、JPEG 和 WebP 的 Base64 data URL，每次最多4张、每张最多6 MiB。WebP 依赖系统 `libwebp.so.7`，缺少时返回明确错误；图像会按比例缩放并限制视觉 token 数。Page Assist 使用 OpenAI 兼容接口并关闭“从图片中提取文字（OCR）”时，图片本身进入模型；实际识别质量取决于模型。图像推理可能需要数十秒。

控制端设备列表中打开具体Android设备的能力设置，可单独启停“本机语音GPU”，并为ASR和声纹分别选择OpenGL MRT4-FP16（默认）或Vulkan MRT4-FP16、防卡顿默认关闭。配置按设备稳定ID经AASC持久化、广播控制端并只下发目标设备，重连补发独立快照；状态显示实际后端和错误。旧APK须更新至支持protocolVersion=2的版本。移动LLM继续CPU图文推理，原核数和亲和性设置保留。

## APK、网页与模型存放位置

ASR、声纹和LLM由外部Linux服务端执行时，网页只需提交音频、文字或图片并接收结果，无需下载这些推理模型。普通APK和Offline APK连接外部服务时也可使用服务端能力；执行位置由各模块路由决定，选择GPU后端不会自动改变执行位置。

Android显示端有独立的NativeDisplay原生推理路径。普通APK的原生模型缓存在应用私有目录files/models下，不属于网页缓存。Offline APK通过OfflineModelStore管理本地模型；原生ASR和声纹直接使用其模型目录，不要求网页另存一份。手机内嵌Node服务负责请求与路由，Android模型推理由原生桥执行：ASR/声纹使用移动GPU，LLM保持CPU。

关闭某设备的本机语音GPU后，该设备不再自动下载、加载ASR/声纹模型，也不再领取识别任务；录音和上传继续可用，已有缓存保留。原生层在收到本设备权威配置前也保持关闭，避免启动能力检测触发下载。移动LLM及TTS使用各自独立的启用和模型管理配置，不受该语音开关控制。

所有录音端继续使用POST /api/asr/recognize，displayId只表示录音来源。服务端按“语音识别优先位置”选择已启用且就绪的服务端或设备执行器，首选类别不可用时可用另一类别；设备端内部继续按连接顺序选择，全部不可用时返回明确错误。关闭某设备不等于关闭该设备的录音，结果仍回到来源端。桌面服务端当前以整段音频匹配声纹，Android快速多人分段仍走原有原生实现；不会因关闭本地GPU恢复CPU语音兜底。

Offline APK独立运行且需要本地推理时，模型必须保存在手机上；连接外部服务端执行推理时，可以由外部服务端持有模型，但需要网络和服务端在线。完整allserver构建配置包含sensevoice、tts、voiceprint模型种子，allserver-min和普通withserver构建配置的models为空；安装包不内置模型不代表运行时永远不下载模型。

完整Offline APK中已声明的内置模型，经解包和校验后直接复用，不需要再由网页或原生引擎下载一份。内置ASR/声纹校验或加载失败时，该分支报告错误，不自动改向本机HTTP接口下载；Offline模型入口另行负责模型准备和修复。首次从APK解包或复制模型属于本地操作，不是网络下载。

普通APK当前不内置上述模型，使用应用私有目录的下载缓存。ASR已有模型、tokens及有效校验记录时复用缓存，但可能请求服务端的小型hash文件；服务端hash变化或缓存不满足条件时重新下载。声纹已有完整模型时跳过下载，后来启用多人分割而缺少segmentation时会补下所需文件；LLM的已验证缓存与模型清单匹配时也直接复用。普通APK不会自动扫描任意assets中的模型，手动把文件放进APK而未接入对应模型目录和管理流程，不能保证被复用。

当前引擎通过实际文件路径加载模型，继续使用既有解包和缓存复用机制。“模型留在APK内且不解包”已于2026-12-03按用户要求暂缓，不属于本轮设备级语音改造范围；核查记录见[设备级语音设计](../design/device-speech-inference.md)。

防卡顿会缩小提交批次并请求低优上下文/队列，吞吐可能下降；硬件低优能力取决于驱动。它不是固定帧率保证。历史声纹库仍为512维，不需要重注册；测试不会覆盖用户数据库。

开发环境安装CMake、Vulkan/EGL/GLES开发库、glslangValidator及spirv-val。执行npm run prepare:gpu-inference生成正式平台资源；首次缺少MNN源码缓存会从官方仓库检出固定revision，已有不同revision会拒绝构建。Android预编译库沿用prepare:mnnllm-android入口。Linux验证使用GCC14。产物位于src/native/gpu-inference/runtime/linux-x64，包含worker、MNN库和尺寸/SHA256清单，不提交Git。部署代码与模型数据可分目录，分别由AASC_CODE_ROOT与AASC_PROJECT_ROOT确定；图片临时文件默认置于稳定数据根tmp/gpu-inference，可用TMPDIR显式覆盖。

验证命令：

```sh
npm run test:gpu-inference
npm run test:device-speech
npm run test:device-speech:jvm
AASC_TEST_DEVICE=192.168.1.6:5555 AASC_TEST_DISPLAY=2 npm run test:device-speech:service
npm run test:gpu-inference:host
npm run test:gpu-inference:service
AASC_TEST_DEVICE=192.168.1.6:5555 AASC_TEST_DISPLAY=2 npm run test:gpu-inference:device
```

service测试默认现有https://127.0.0.1:8081，临时改变GPU配置后恢复原值。device测试需要最新withserver debug APK、同签名androidTest APK和手机缓存的SenseVoice/ERes2Net/Pyannote/Qwen模型；保留DeX显示屏2，不使用迁到默认屏的Instrumentation运行方式。可通过scrcpy --display-id=2 --mouse=uhid输入。报告位于build/gpu-inference-{host,service,device}-results.json，包含真实设备与本轮runId。

device-speech:service使用同一HTTPS接口分别验证手机与桌面GPU执行、远端Vulkan/防卡顿切换、双控制端及重连、DeX关闭后重启和缓存复用；finally恢复选中设备GPU配置及服务端ASR开关/优先位置，不修改声纹库。报告为build/device-speech-service-results.json。普通APK已通过真机11项及正式服务6项验收，最终包摘要和发布校验以对应task为准。

Offline服务包、依赖包与min APK仍需出包机签名生成；待发布状态以release/offline-release-status.json为准。
