# 正式服务端 GPU 推理接入（桌面与移动）

## Intel 桌面 v2 推理内核（2026-12-04）

2026-12-04：已从本轮历史会话记录中完整恢复原始 v2 着色器（`llm_q4_gemv_v2.comp` 四行 `uint32` + `subgroupAdd`、`llm_q4_gemm_v2.comp` 8-token + `subgroupAdd`，`local_size_x=32`），并在 `Qwen35VkRuntime` 中按设备能力自动选核：Intel 设备（`vendorID == 0x8086`）且支持 Compute Subgroup Basic/Arithmetic 且 `subgroupSize >= 8` 时启用 `v2-intel-subgroup`，其他 GPU、能力不足、管线创建失败或显式设置 `AASC_LLM_KERNEL=v3` 时自动回退 `v3-uvec4`；原图处理、视觉特征及三轴 mRoPE 逻辑保持不变，并通过 `llm-worker` 的 `ready` 与 `metrics.kernel` 报告实际生效内核。详见 `docs/task/2026-12-04_Intel桌面LLM的v2内核.md`。

## 原图处理修复（2026-12-04）

参考 llama.cpp 的 Qwen 视觉网格与 mRoPE 处理，桌面 GPU 按原图比例选择 32 像素对齐的矩形网格，每图最多 169 个视觉 token；极端比例还受网格单边上限约束。图文生成分别追踪 KV 缓存位置与多模态旋转位置。保留现有 MNN 视觉模型、GPU 和网关协议；WebP 原图按内容使用系统 libwebp.so.7 解码，不使用 OCR。模型矩形网格及 GPU/CPU 数值已验证；实际 Page Assist 客户端仍待验收。详见 `docs/task/2026-12-04_Qwen原图多模态处理.md`。

## 需求与范围

2026-12-03：桌面正式GPU及DeX真机验收完成（服务5/5、设备11/11、JVM5/5）。签名Offline产物仍待出包机生成。

用户已确认桌面图像、移动GPU语音、防卡顿开关、移动LLM CPU与真机测试。首轮桌面目标为当前Linux x64，其他桌面系统尚未验收。移动服务端指Android APK内置Node及其原生执行层，沿用现有AASC显示端桥接。

| 模块 | 当前实现 | 默认 |
| --- | --- | --- |
| 桌面ASR | 自研SenseVoice Vulkan Compute，原CPU执行入口退出正式链路 | GPU FP32 |
| 桌面声纹 | ERes2Net-base GPU提取，保留512维历史库、阈值和门控 | Vulkan Compute FP32 |
| 桌面Qwen3.5 | 自研Vulkan语言内核、官方MNN Vulkan视觉模块、现有Chat/Responses网关 | GPU文本及图片 |
| 移动ASR/声纹 | 原生GPU，分别选择OpenGL或Vulkan graphics MRT4-FP16 | OpenGL MRT4-FP16、防卡顿关闭 |
| 移动LLM | 官方MNN CPU文本及图片，保留核数和亲和性 | 既有CPU策略 |

音频解析、Fbank、CTC、分词、图片预处理与位置坐标属于宿主处理。声纹小型seg1 GEMM尾部沿用原实现；多人分割使用ORT segmentation，embedding统一GPU，不再隐藏加载第二套CPU声纹模型。宿主平均连接聚类保留已知人数固定簇数及AUTO相似度阈值语义。独立3rd对照测试仍可保留CPU参考。

## 图像与历史测速的关系

原自研qwengpu CLI只接收文本token，缺少视觉执行、特征注入及多模态位置编码，因此原测速只有文本。模型本身包含visual.mnn，独立APK原来经官方MNN CPU支持图片；GPU并非只能处理文字。

正式语言模型采用已验证的自研Qwen35VkRuntime；完整官方MNN Vulkan语言路径在本机出现异常输出，未采用。视觉模块固定MNN revision d407447ed56c4121a11ccbd266dc184ca1ead0c2，使用Vulkan buffer后端。原融合无缓存Attention在本机产生错误视觉向量，现仅在内存将其拆为等价MatMul/Softmax等GPU算子，不修改原模型或权重摘要。重型算子若落到CPU则报错。声纹Vulkan MRT4在Adreno540上对conv3x3片元shader单独使用glslang -Os简化控制流，其余shader保留既有编译方式；仍为mediump和四路FP16颜色附件。

图片按宽高比缩放至32像素对齐的动态网格，最多169个视觉token；正方图维持416×416。复用官方Tokenizer/Jinja模板。固定模型只有image_embeds输出和四个语言输入，无deepstack；不能依据陈旧has_deepstack配置强行注入。mRoPE角度由原模型轻量位置子图产生，不执行CPU语言模型。语言内核支持4096上下文、128-token分块prefill与图文embedding输入。

历史835文本测速CPU约10—11tok/s、自研Vulkan约6.61tok/s，支持用户保留移动CPU选择；这些旧数字不能替代本轮图像端到端验证。桌面与真机的新结果见任务文档，所有短样本均不作为长期性能或准确率承诺。

## 配置与生命周期

2026-12-04：服务器本机LLM新增运行时开关，llm.desktopGpuEnabled默认false；启用后仍使用本节GPU图文执行器，关闭即撤销本机路由并释放进程，网关和其他设备保留独立生命周期。配置及验收见[LLM开关与媒体搜索设计](server-llm-media-search.md)。

移动语音权威配置现按设备稳定displayId保存{enabled,asr,voiceprint}，两项推理分别保存{backend,smooth}。backend仅允许opengl-mrt4-fp16与vulkan-mrt4-fp16，缺省OpenGL、防卡顿false。控制端在设备能力设置中发送带type、displayId的setGpuInferenceConfig，服务端复用设备状态保存流程，经config.set持久化后广播全部控制端并只下发目标设备；重连补发该设备快照，不增加HTTP配置接口。历史全局配置仅用于首次迁移。设备级后续实现及验收见[设备级语音设计](device-speech-inference.md)。

APK串行应用配置，引擎锁覆盖推理、换代与释放；新引擎创建成功后替换，失败保留旧引擎并报告错误。状态展示实际backend、ready、device、smooth及实际小块调度；旧APK缺桥明确提示更新。GPU失败报告能力不可用，不回退CPU。开启防卡顿时请求低优上下文/队列并缩小提交批次，无法保证所有驱动提供硬件低优。

设备关闭或尚未收到权威配置时不自动下载、加载语音模型；关闭后在途推理结束再释放引擎，下载和模型准备通过启用代次过滤迟到回调。关闭推理保留录音/上传能力及磁盘缓存。POST /api/asr/recognize统一选择已启用且就绪的桌面或设备执行器，server/display为优先类别，首选不可用时可用另一类别；请求来源与执行器分别保存。

ASR与声纹各自拥有EGLContext/Surface，不能终止WebView和其他引擎共享的EGLDisplay；每次调用恢复原线程EGL状态。DeX验收固定当前显示屏，同签名debug测试入口在主应用进程执行，release不包含该入口。

桌面常驻worker由Node客户端维护有限队列、请求ID、真实ready、超时与退出清理。llm-server任务引用计数控制本机节点生命周期；本机GPU就绪时默认优先，显式Android目标保持原路由。取消终止活动worker后有界重建，后续请求正常准入，不重放旧生成。停止最后任务、SIGTERM及服务退出清理进程。

## 构建与文件

- src/native/gpu-inference：正式音频/LLM worker、Android JNI、Vulkan声纹MRT4、视觉编码及Attention拆解。
- src/external/gpu、src/external/asr、服务器voiceprint/llm/config模块：运行清单校验、业务适配及既有网关联动。
- Android GpuAudioNative/GpuAudioOptions、AsrEngine、VoiceprintEngine、NativeBridge：原生GPU及权威配置桥；旧CPU策略仅保留协议读取兼容。
- gpu-inference-settings.js及display.html：两项独立后端/防卡顿设置、配置应用和实际状态。
- prepare-gpu-inference.js及npm自测脚本：由受控源码生成着色器，编译、原子暂存平台程序和MNN库，最后写尺寸/SHA256清单。生产启动不依赖3rd/build目录；代码根与稳定模型数据根分离。

生产包从src收集平台运行资源，缺资源/校验失败则相应能力不可用。二进制、模型、日志、APK不提交Git。移除根sherpa-onnx-node依赖；独立Node显示端自己的依赖不随此次改动删除。

Offline servicePackage、minApk、dependenciesPackage待出包标记为true，taskCode及独立显示端包保持原值。普通withserver APK用于当前真机验收；签名Offline产物由持有密钥的出包机另行构建，当前不宣称已发布。

## 验收与风险

单元验证请求隔离、队列、取消/重建、配置校验、权威广播与清单损坏；真实桌面验证三种音频GPU后端、历史声纹数值、文本/红蓝图片、正式Chat/Responses、流式和取消后恢复。真机覆盖两种MRT4及防卡顿组合、CPU参考声纹兼容、双OpenGL共存/换代、临时库匹配、多人分段与CPU图文LLM。测试不写持久化声纹库。

主要限制为固定模型与Linux桌面目标、旧Adreno驱动兼容性及设备内存。硬件/模型不可用不启动CPU兜底，不影响媒体等无关能力。验收结果和APK摘要在对应task记录。

需求分析曾按analyze-requirement-level的enterprise模式记录为L6模块契约、L7集成联动；现已按上述数据流拆解并获得用户确认，不再保留已被图像要求替代的仅文本建议。
