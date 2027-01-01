# Qwen3.5 0.8B 蒸馏版独立测试 APK

日期：2026-12-03。状态：独立Android源码、构建、安装及当前范围验收已完成；固定开启思考，关闭模式留到后续。

用户要求从现有集成中拆出该模型的独立Android测试APK。新增3rd/mnn-llm-test，应用名为Qwen3.5 MNN测试，applicationId为com.aasc.mnntest，arm64-v8a、Android API26以上。采用原生界面和本地推理，独立安装、独立私有数据目录。构建使用现有Gradle wrapper和固定revision的MNN预编译包。

## 需求和界面

固定模型为qwen3.5-0.8b-claude-opus-distilled-mnn，来源revision c1bc31b15286afa708f37f690099d10f21d1cc74。把现有9份完整模型文件随APK打包，首次启动在后台校验、物化到独立私有目录；本地文件合计约519MiB，最终APK大小以构建结果为准。清单使用固定文件名、大小与SHA-256，不把模型或APK提交Git。

界面提供模型准备/加载/释放状态、文本输入、系统图片选择、固定开启思考、最大输出token数、开始/停止/清空输出，以及大核数/小核数设置。默认使用2大0小。CPU配置分别选择实际核类别，全部选中的核共同完成单个LLM请求，线程数等于实际选中核数；不引入ASR多音频工作槽。改核数在当前请求结束后、下一次推理前重建runtime。界面显示实际CPU列表及线程数，报告绑核降级。

界面显示流式输出、模型准备耗时、native加载耗时、首个可见输出延迟、生成总耗时、当前进程PSS与native heap。本版固定开启思考并显示模型返回文本；关闭模式按用户指示留到后续，保留的过滤器不代表模型已停止生成思考。耗时和内存分别标明测量阶段；PSS是本测试进程范围，不能当作权重文件大小或整个手机内存。没有可靠token计数时不把字符数或chunk数冒充token/s。

单个测试请求使用独立上下文，不保存多轮聊天；输出清空只影响界面，运行时停止需要显式取消。文本/图片均经本地MNN处理，不依赖AASC服务或WebView。

## 复用边界

Gradle以明确白名单复用主工程MnnLlmEngine.kt、CpuCluster.kt、CpuAffinity.kt，保留原package以匹配JNI。复用主工程CMakeLists.txt及aasc_mnn_jni.cpp、cpu_affinity.cpp，固定MNN运行库revision d407447ed56c4121a11ccbd266dc184ca1ead0c2。主工程源文件保持原位置，优先直接引用；如实施中确需修改共享代码，应先补充具体方案再确认。

新增MainActivity负责原生界面、图片选择和主线程渲染；TestSessionController负责单请求状态、串行worker、请求ID、取消、配置换代和释放；BundledModelInstaller负责清单校验及首次物化；TestMetrics负责进程内存及各阶段计时。界面销毁后不更新旧Activity，释放与推理串行，取消不能访问已经释放的native指针。图片只复制系统授权选中文件到本应用临时目录，保留至请求终止后清理。

## 构建、验证与风险

在package.json新增build:apk:mnn-test入口，调用子工程build.js；入口校验固定MNN包、模型文件大小/SHA、生成受管assets后构建，输出output/aasc-mnn-qwen35-test.apk及摘要/构建清单。APK不包含Node、MMD、ASR、TTS等模块。APK内部代码仍可含被白名单引用的原package，applicationId独立保证与正式端并存。

已构建Debug测试包，并在现有ADB设备独立安装、启动，验证原生生成/图片链路、取消/重复运行、CPU/线程数切换，以及最终包固定开启思考的真实界面输出与统计。关闭思考按用户指示不在本轮验收范围。安装测试包不覆盖普通/Offline显示端；设备测试先核对可用内存。独立工程不改变Offline待出包标记或Node min公网文件；若共享生产代码确需变更，另按实际影响更新状态。

主要风险为模型解包时间/空间、原生加载内存、取消和释放并发、CPU设置待生效提示以及首次依赖下载。逐文件校验和原子目录切换、单worker和请求ID、配置快照与下一请求应用、明确阶段统计用于控制这些风险。


2026-12-03范围确认：仅新增独立Android测试APK，不新增网页版。共享Kotlin源码由Gradle Sync按三文件白名单生成编译输入，仍以主工程源文件为唯一维护来源；不改生产源码。图片在worker校验/解码后转PNG，使用既有<img>私有路径</img>协议传给JNI。NativeTestEngine适配器隔离真实引擎，Controller通过假引擎验证取消、串行和生命周期。


2026-12-03用户明确暂不处理关闭思考模式：本版界面固定开启思考，关闭入口禁用；不继续修复底层关闭思考。此前8项设备结果只作为生成/线程池/图片链路/取消验收，不把raw非空或过滤为空当作关闭思考通过。最终包补测界面默认开启思考及真实生成。


## 完成与实测边界

- ✅ [2026-12-03] 完成独立Qwen3.5 0.8B蒸馏版Android测试APK，包名com.aasc.mnntest，支持文本/图片、本地核数配置、流式生成/停止/释放和进程内存/阶段耗时统计。本版固定开启思考，关闭模式按用户明确要求留到后续；没有网页版。
  - 新增`3rd/mnn-llm-test`工程及固定9文件模型清单；复用三个主工程Kotlin文件与正式CMake/JNI，本地测试JNI负责无会话时清池、直接绑定并核对实际参与的MNN worker。可信模型文件内置且逐文件SHA校验，APK/模型/中间产物不提交Git。
  - `package.json`新增`build:apk:mnn-test`和`test:mnn-test`。Node6/6、JVM8/8通过，APK包名/arm64-v8a/签名/包内9文件摘要验证通过。2大、4大、1大1小、1小的线程数/亲和性及原生生成、图片链路、取消/再运行已验收；该原生流程记录不作为关闭思考或总体准确率证明。
  - 最终APK版本1.0.0/code1，产物`3rd/mnn-llm-test/output/aasc-mnn-qwen35-test.apk`，544,890,120字节（519.65MiB），SHA-256 `bedc28901fe15f9e27bbc81f8d0e2bb943b21191948088e97180467ab2fff6bd`；构建HEAD92857b21、gitDirty=true。
  - ADB192.168.1.6:5555独立安装，最终base.apk摘要与本地一致，显示屏2启动。最终包通过真实界面默认开启思考、16token短生成、CPU/内存/耗时显示及释放按钮验收：模型准备 51ms · 最近加载 1314ms；首可见输出 2213ms · 本次生成 6023ms；本进程PSS 628.7 MiB · native heap 158.6 MiB；工作线程允许CPU 4-5。这是单次短样本，不是性能均值/峰值或准确率。
  - 对应design/spec/task/usage/self-test同步，完成的APK事项从todo移除；仅保留明确延后的关闭模式。生产Android源码未修改，Offline出包状态保持原值。


## 2026-12-03 Token测速结束

本轮仅用既有MNN原生程序、同版本运行库和固定模型做速度观察；用户明确“可以了，不用再测”，因此停止测速并恢复独立APK界面。既有原生日志保留，不新增继续测试任务；原生decode速度不等同于APK界面端到端速度。


## 正式GPU图文集成的共享边界（2026-12-03）

主工程复用vk_llm语言内核，forward可选接收外部embedding与模型位置角度；位置数据附加到既有norm缓冲，保持旧Adreno的SSBO数量限制。当前固定Qwen3.5无deepstack，可选注入能力默认关闭；原CLI调用不传扩展参数，文本基准保持。独立APK设置AASC_BUILD_GPU_AUDIO=OFF，不引入正式语音着色器依赖；共享JNI显式固定语言和视觉CPU并新增实际配置只读查询。正式GPU视觉模块及网关属于主工程，独立测试APK仍使用原CPU图文路径。

## Qwen 桌面复用（2027-01-01）

文本和 ViT 共享只读权重映射及硬件选卡规则，兼容 Windows x64、Linux 及原有 POSIX 路径。优先 NVIDIA，单核显设备仍可使用其 Vulkan 计算队列。Windows 部署由主工程负责。
