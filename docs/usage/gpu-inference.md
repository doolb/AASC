# 正式GPU推理

Linux x64 支持硬件 GPU，ASR/声纹默认Vulkan Compute，Qwen3.5支持GPU文本和图片，沿用原Chat/Responses接口及llm-server任务。无有效GPU、运行库或模型时报告该能力不可用，不回退CPU。显式选择Android目标仍经原路由。

桌面 LLM 原图支持 PNG、JPEG 和 WebP 的 Base64 data URL，每次最多4张、每张最多6 MiB。Linux WebP 依赖系统 `libwebp.so.7`，缺少时返回明确错误；图像会按比例缩放并限制视觉 token 数。Page Assist 使用 OpenAI 兼容接口并关闭“从图片中提取文字（OCR）”时，图片本身进入模型；实际识别质量取决于模型。图像推理可能需要数十秒。

控制端设备列表中打开具体Android设备的能力设置，可单独启停“本机语音GPU”，并为ASR和声纹分别选择OpenGL MRT4-FP16（默认）或Vulkan MRT4-FP16、防卡顿默认关闭。配置按设备稳定ID经AASC持久化、广播控制端并只下发目标设备，重连补发独立快照；状态显示实际后端和错误。旧APK须更新至支持protocolVersion=2的版本。移动LLM继续CPU图文推理，原核数和亲和性设置保留。

## Windows x64 服务器本地 LLM

使用 x64 Node、支持 Vulkan 1.1 计算的显卡与驱动。无需 CUDA。该入口只提供 Qwen3.5 文本和图像推理。Windows 通过 WIC 解码图片，WebP 需要系统提供对应解码器。

1. 部署与服务代码配套的 `src/native/gpu-inference/runtime/win32-x64/`，保留 `manifest.json` 和 `bin/aasc-llm-worker.exe` 的相对路径。源码检出不含编译产物。
2. 如需从源码构建，安装 Git、CMake 3.22+、Ninja、MinGW-w64 x64 g++ 及 Vulkan SDK，确保 `glslangValidator` 和 `spirv-val` 在 PATH。Windows 运行 `npm run prepare:gpu-inference`。Linux 出包机具备 Vulkan 开发头文件、着色器工具、x86_64-w64-mingw32-g++ 和 dlltool 时可运行 `npm run prepare:gpu-inference -- --windows` 交叉构建。首次构建需要获取固定版本 MNN 源码。
3. 在“设置 → 服务端”启用服务器本地 LLM。更新前已开启的服务重启后自动检查。首次通过 HTTPS 下载约 551 MB 到 `res/models/llm/qwen3.5-0.8b-claude-opus-distilled-mnn`，可在控制页查看文件和百分比。每个文件最多尝试三次，失败后关闭再开启可重试。已通过 SHA-256 校验的文件可复用，修改过的 JSON 会先备份。
4. 启动 llm-server 网关任务。就绪后查看显卡、设备本地内存和推理后端。内存值是 Vulkan 设备本地堆总容量，核显可能共享系统内存。
5. NVIDIA 验收可在停止其他本机推理任务后运行 `npm run test:gpu-inference:host -- --llm-only --expect-nvidia`，检查 `build/gpu-inference-host-results.json`。其他显卡去掉 `--expect-nvidia`。

优先选择有计算队列的 NVIDIA，再选其他独显、核显。同类设备优先本地内存较大的设备。已选设备初始化失败时报告错误，不自动切换到另一张卡。Windows 暂不包含 Linux 音频和独立视觉执行器。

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

### 推理内核选择、详细性能分析与一键性能测试

在「设置 → 服务端 → 启用服务器本地 LLM」区域可以配置与查看本机推理内核及性能：

1. **推理内核选择**（通过现有 AASC WebSocket 远端配置持久保存并同步至全部控制端，支持 `AASC_LLM_KERNEL=auto|v2|v3`）：
   - `自动（默认）`：NVIDIA GPU 优先加载 `v3-nvidia-warp`，初始化或 Subgroup 能力不满足时自动回退至 `v2-intel-subgroup` 并展示回退原因；Intel 及其他支持 Subgroup 的桌面 GPU 默认加载 `v2-intel-subgroup`。若 `v2` 也不支持则明确报错，不再回退旧版 `v3-uvec4`，且不静默回退 CPU。
   - `v2 Intel / 兼容内核`：强制使用 `v2-intel-subgroup`。
   - `v3 NVIDIA 专用内核`：强制使用 `v3-nvidia-warp`（要求 Vulkan Compute Subgroup Basic+Arithmetic 且 `subgroupSize=32`，不支持时明确提示原因）。
   - 切换内核或开关后，服务端自动取消/隔离在途请求、释放旧执行器显存并按新配置重新加载模型。
2. **实际运行信息**：就绪后展示 GPU 型号、显存容量、Vulkan 后端、用户选择内核、实际加载内核、Subgroup 大小、驱动/Vulkan 版本及自动回退原因；旧版程序未上报内核字段时显示“内核未上报”。
3. **详细性能分析开关**（默认关闭，开启零影响关闭态推理速度）：开启后利用 Vulkan Timestamp Query 采集 GPU 实际计算耗时、分模块耗时、Queue Submit、Fence 等待、数据回读与 CPU 采样耗时。
4. **一键性能测试与复制测试报告**：使用固定模型、固定输入与固定随机种子，先预热再分别测试 64 与 128 输出 Token（多轮运行并输出均值与中位数），支持自动对比 `v2` 与 `v3` 并核验输出一致性。测试不写入聊天历史、不触发 TTS 与 SubAI，支持随时中止，结束后自动恢复原有配置与常驻执行器；点击“复制测试报告”可复制纯文本报告用于跨设备对比与调优。
