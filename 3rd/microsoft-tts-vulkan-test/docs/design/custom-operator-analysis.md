# Wine 版流式算子行为分析

## 验证方法和范围

通过 Wine 版 `Microsoft.CognitiveServices.Speech.extension.embedded.tts.dll` 导出的 `RegisterCustomOps` 注册原算子，构造包含单个算子的 ONNX 图，向同一会话依次输入可手算的数据。`operator-probe.py` 调用 `operator-probe.c` 执行原 DLL，并与 `streaming_ops.py` 的研究实现逐段比较。

这属于**行为反推**：未获得微软源码，下面规则只覆盖本次验证的一维参数。研究实现为清晰起见累积并重算历史数据，时间和内存消耗不适合生产环境。

## 已验证的控制值

- `0`：开始新流并清理上次状态。
- `1`：继续已有流。
- `2`：结束流并输出尾部；在新会话中单独使用时可处理完整单段。

这些结果针对卷积、转置卷积及填充的测试样例。加法没有显式控制输入，使用算子实例持有的缓冲区。

## StreamingConv

对于卷积核 `[1, 2, 3]`、步长 1、左右填充各 1，依次输入 `[1,2,3,4]`、`[5,6,7,8]`、`[9,10,11,12]`，三个输出为：

```text
[8, 14, 20]
[26, 32, 38, 44]
[50, 56, 62, 68, 35]
```

普通卷积中最后一个位置还需要下一段的右侧样本；算子保留这些位置，直至收到后续输入或结束信号。单段以控制值 2 输入时，输出 `[8,14,20,11]`。

## StreamingPad

仅首段补左边，末段补右边，中段不补。样例验证了 `edge`、`reflect`、`constant`：例如 `edge` 左右各 1 时，首段 `[1,2,3,4]` 输出 `[1,1,2,3,4]`，末段 `[9,10,11,12]` 输出 `[9,10,11,12,12]`。

## StreamingConvTranspose

算子保留下一段仍可能叠加的位置，结束时输出剩余部分。核 `[1,2,3]`、步长 2、左右填充 1、`output_padding=1` 的三个四样本输入，输出长度依次是 7、8、9；拼接结果与整段转置卷积相符。

## StreamingAdd

同维度的两路流按时间顺序分别缓存；每次只配对两路都已经到达的样本。例如每次左路长度为 4、右路依次为 3、5、4，输出长度依次为 3、5、4。即使同维度右路时间长度为 1，也作为流式数据排队；但 `[batch,time,channel]` 与一维通道偏置相加时，原 DLL 执行普通广播。研究实现由调用方显式指定时间轴；微软 DLL 对所有维度和广播组合的选择规则尚未完全确定。

## 真实解码器与剩余差异

根据真实模型节点构建的 `streaming_decoder.py` 在两个参考文本上，对 Wine 的四段解码器输出及 LSTM 状态逐项对照通过（容差 1e-4）。其卷积使用 ONNX Runtime CPU 内核；单纯使用 NumPy 累加会引入微小误差，后续动态量化可能放大这些误差。

实测 Wine 版将解码器输出转置并乘 `0.25` 后送入声码器。两个样例中，采用参考编码器输出的独立后半链路通过原始声码器波形的 1e-4 容差；采用独立 CPU 编码器时仍不等价。针对首个样例的节点定位表明，首个双向 `DynamicQuantizeLSTM` 的输入一致而输出存在差异；具体内核差异及任意文本前处理仍待调查。

## 量化 LSTM 的首个跨平台差异（2026-12-04）

相同模型和输入下，Wine 中的微软专用 ONNX Runtime 与官方 Windows ONNX Runtime 1.15.1 的输出逐值一致；独立 CPU 上的普通 ONNX Runtime 1.15.1 和 1.29.0 则产生同样的差异。首个双向 LSTM 输入一致，首个可定位分歧出现在一个循环状态的量化整数矩阵乘法。

该位置的两个无符号量化输入为 `[239,116]`，对应有符号权重为 `[122,36]`，相邻两项乘积之和为 33334。Windows 结果与将该两项和截到有符号 16 位上限 32767 的计算一致；普通独立 CPU 路径保留 33334，最终该矩阵结果相差 567。量化输入和零点在两边一致，输入矩阵乘法对照也一致。这解释了首个已定位的数值偏差，尚需验证其是否解释整个模型及其他输入的全部偏差。

当前已获用户授权实现参数化开关：新增 `win_sat_encoder.py`（`WinSatEncoder`），在 `CpuEngine.__init__(..., win_saturate=None)` 与 `3rd/tts-server/tts-cpu.js` 中通过 `win_saturate` / `TTS_CPU_WIN_SATURATE` 控制（默认开启 `True`，传入 `False` 或 `TTS_CPU_WIN_SATURATE=0/false/off` 可切回标准 Linux ORT 编码器）。`WinSatEncoder` 将编码器中的 `DynamicQuantizeLSTM` 与有符号权重 `MatMulInteger` 拆为边界，采用“NumPy 整数归约 + 稀疏高风险相邻对（`|w0 + w1| > 128`）逐对 int16 饱和修正”精确还原 Windows `pmaddubsw` 语义，其余卷积、uint8×uint8 节点及 LSTM 门激活继续交由 ORT 执行。

实测验证（2026-12-08）：
- 8 个 Wine 缓存编码器样本：最大绝对误差 **`2.38418579e-7`**（float32 精度级），时长预测差异 **`0`**，单次编码器推理 **19.5–130.4 ms**。
- 全语速 `-10..10`（21 档）多段中英混语端到端对照（`.cache/rate-e2e-UitFES`）：开启 `win_saturate=True` 后两段原声采样数与 Wine **完全一致（`[63300, 75000]`，消除此前关闭时的 `+300` 采样 / `+1` 帧差）**；`speed=0`、`speed=-5`、`speed=+10` 采样数差为 **`0`**，`speed=0` 波形相关系数 **`1.000000`**（平均绝对 PCM 差仅 **`0.68`** int16 单位）；全 21 档相对时长差由 `+0.09%..+0.26%` 收敛至 **`-0.062%..+0.033%`**。
- 最终替换验收对照（2026-12-08，含原 DLL Sonic 前 PCM 截断转换与段首尾 300 采样清零）：
  - **8 组真实 Wine SSML WAV**：**8/8 全部 `0` 采样差**，波形相关系数 **`0.99865–0.9999999998`**（含 `break-strengths`、`break-time`、`prosody-rate`、`mixed-ssml` 等）。
  - **10 组多场景高密度真实文本 WAV（最高 29.125s / 699,000 采样）**：**10/10 全部 `0` 采样差**，波形相关系数 **`0.9772–0.99999997`**。
  - **同机 CPU vs Wine 基准（`npm run benchmark:tts-cpu`）**：服务就绪 CPU **1.41s** vs Wine **12.14s**（快 8.6 倍）；2.64–2.79s 音频热态合成 CPU **399–480ms** vs Wine **625–732ms**（快 32%–39%）。
- 去 Python 运行时与预解密 ONNX 包（2026-12-08）：
  - 新增 `export_onnx_cpu_bundle.py`（一次性离线导出 `3rd/tts-server/models/onnx-cpu/`，103 文件共 7.83 MiB，已加入 `.gitignore`）与原生 C++17 worker `native_cpu_worker.cpp`（215 KB，直接链接系统 `-lonnxruntime -lsonic`，支持 `TTS_CPU_WIN_SATURATE=1/0`）。
  - `3rd/tts-server/tts-cpu.js` 检测到预解密包与原生二进制后直接启动 C++ worker，**运行时零 Python、零 `AASC_TTS_MODEL_LICENSE` 依赖**（未就绪时自动回退 Python worker）。
  - 实测：原生 C++ worker 独立启动 **191.3ms**，整服务启动 **0.81–0.91s**，峰值 RSS 降至 **474 MB**（较 Python 553 MB 下降 ~79 MB）；与 Python 两种模式共 **16/16 WAV 逐字节完全一致**（float32 误差 0）；8 组 Wine SSML WAV 全部 **0 采样差**；137 次真实服务集成回归（`.cache/service-L4bmgT`）全部通过。
  - 统一 plain/SSML 后端 PCM 规则与 256 段上限（2026-12-08）：`native_cpu_worker.cpp` 与 `cpu_worker.py` 对所有请求统一执行原 DLL `0f68d8` 向零截断转 int16 与 `0f5e00` 段首尾 300 采样清零，并放开 `native_cpu_worker.cpp` 合成段数上限至 `256`（与前端一致）；全 21 档语速 `-10..10` 端到端对照精确等长档位由 `3/21` 增至 **`11/21`**，最大采样差由 `144` 降至 **`21`（0.875ms）**，等长档最低相关系数由 `0.2386` 升至 **`0.999758`**。
- Intel HD 610 Vulkan GPU 声码器测速原型与三方对比（2026-12-08，离线实验，不改动生产服务）：
  - 新增 `export_vocoder_vk_weights.py`、`vulkan_vocoder_bench.cpp`、`build_vulkan_vocoder_bench.sh` 与 `shaders/vocoder_*.comp`，在 `Intel(R) HD Graphics 610 (KBL GT1)`（Vulkan 1.4.357）上完整运行 `vocoder.onnx` 全部 277 节点（含 2 个 GRU）。
  - **纯声码器对比**：FP32 精度极佳（3 组实测 `maxAbsError <= 2.19e-5`，`corr >= 0.9999999999`），但 HD 610（12 EU）上短/中/长句（2.79s / 10.35s / 29.13s）Vulkan FP32 耗时分别为 **563.9 / 2176.7 / 6289.1 ms**（FP16 权重 600.6 / 2320.8 / 6780.4 ms），较单线程 ORT CPU（**320.6 / 907.2 / 2512.8 ms**）慢 1.76×–2.50×，不适合在该低功耗核显启用 GPU 推理。
  - **端到端对比（原生 C++ CPU 单线程 vs Wine）**：短句（2.79s）原生 CPU **555.6 ms** 快于 Wine **720.3 ms**（快 23%）；中句（10.35s）原生 CPU 2192.5 ms vs Wine 1484.7 ms；长单段（27.19s）原生 CPU 5348.3 ms vs Wine 3384.3 ms。后续提速应优先从 CPU 多线程（`intra_op_num_threads`）与 `WinSatEncoder` SIMD 优化入手，而非低功耗核显。
- 原生 C++ CPU SSSE3 `pmaddubsw` 向量化与缓冲复用优化（2026-12-08）：
  - `native_cpu_worker.cpp` + `build_native_cpu_worker.sh`：x86-64 启用 `-mssse3`，`Matrix::multiplyInto` 改用硬件 `_mm_maddubs_epi16`（16 路并行 + 原生 16 位饱和）与 4 列展开，LSTM 复用缓冲并保留 ORT MLAS 门激活；支持 `TTS_CPU_THREADS` 控制 `vocoder` 线程数（双核机实测默认 `1` 最优，避免与 Node 争核）。
  - 实测（`floatMaxAbsError = 0.0` 双模式零误差）：短句（2.79s）`555.6 → 442.0 ms`（**-20.4%**，比 Wine `720.3 ms` **快 39%**）；中句（10.35s）`2192.5 → 1840.1 ms`（**-16.1%**）；长单段（27.19s）`5348.3 → 4174.1 ms`（**-22.0%**）。
- 全自研零外部依赖纯 C++17 声学引擎（2026-12-09，PC x86-64 + Android ARM64 通用）：
  - 新增 `export_pure_cpp_weights.py`、`aasc_tts_engine.hpp`（717 行）、`aasc_tts_worker.cpp`（102 行）与 `build_aasc_tts_worker.sh`；彻底去掉 `libonnxruntime.so` 与 `libsonic.so` 依赖（`ldd` 仅依赖系统 `libc / libstdc++ / libm / libgcc_s`），并已通过 Android ARM64 NDK 交叉编译验证。
  - 纯权重包 `models/pure-cpp/weights.bin` 仅 **5.08 MiB** + `manifest.json` 128 KB，二进制 **350 KB**；`tts-cpu.js` 自动优先启动 `aasc_tts_worker`（未编译时平滑回退 ORT `native_cpu_worker` / Python）。
  - 实测：独立启动中位耗时 **49.1 ms**（比 ORT 303.5 ms 快 6.2 倍）；8 组 Wine SSML WAV 与 3 组短/中/长真实 WAV 均保持 **0 采样差**；内联纯 C++ Sonic 与 `libsonic` **68/68 字节一致**；纯声学短/中/长句中位耗时 **388.8 / 1408.8 / 4067.4 ms**（全线快于 ORT 444.4 / 1648.0 / 4530.5 ms，中句亦快于 Wine 1484.7 ms）；HTTP 端到端热态短句 **346–414 ms**（快于 Wine ~45%），峰值 RSS 降至 **432 MB**（较 Python 553 MB 下降 121 MB）。

### Android ARM64 实测（2026-12-04）

在 Android 9、ARM64 设备上，从 Android 版使用的 Microsoft Embedded Speech SDK 1.51.2 AAR 提取 ONNX Runtime（版本 1.23.2），使用同一 Wine 捕获样本和模型运行。受控循环矩阵样例中，Android 输出与独立 CPU 完全一致：512 项中有 1 项与 Wine 不同，对应结果为 20502 和 19935，相差 567。由此可见该实例在 Android 上没有出现 Wine 路径的 16 位饱和；与 Wine 对照时存在同一数值差异。

完整编码器的 57088 个输出与 Wine 相比，最大绝对差为 0.018173456、平均绝对差为 0.001433217，54 个时长预测完全一致；与 Linux ONNX Runtime 1.29.0 对照的最大绝对差为 2.3841858e-7。这是对 Android SDK 运行库及捕获模型的直接测试，并非 Android TTS 应用端到端合成或听感验证，不能据此断言其他设备、文本或架构均相同。

### 独立 CPU 推理耗时（2026-12-04）

Intel Celeron 3865U、ONNX Runtime 1.29.0、单线程设置，两个捕获样本各独立启动三次：2.7875 秒音频的编码器、分段解码器和整段声码器推理用时 259.6–269.9 毫秒；2.2125 秒音频用时 205.3–207.7 毫秒。每次模型初始化分别为 128.0–208.7 毫秒和 130.4–257.6 毫秒。端到端进程墙钟时间包含 npm/Python 启动、参考数据读取、WAV 写入和对照，分别为 1.10–1.44 秒和 1.05–1.37 秒。

计时复用 Wine 捕获的输入和分段，不含任意文本前处理；声码器整段执行，因此不能作为流式首包延迟或完整产品性能结论。

### Wine 与 Android 对照（2026-12-04）

相同 Xiaoxiao 模型和两段中文，Wine worker 在同一台 Celeron 3865U 上分别执行四次：第一段首轮 1554 毫秒、后续 648–679 毫秒；第二段 584–676 毫秒。计时从发送 worker 请求到收到完整 WAV，含 SDK 文本处理及进程通信，不含启动；本次 worker 从启动到 READY 为 2211 毫秒。

Samsung SM-N9500、Android 9 上的独立 TTS 测试 APK 使用自动 CPU 模式，第一段首次显示 0.58 秒、后续 0.30–0.31 秒；第二段显示 0.24–0.25 秒。应用计时为已初始化合成器的同步 `SpeakText`，不包括初始化、音频播放及界面操作。Android 与 PC 是不同硬件，线程设置也不同；两种完整合成口径都多于独立 CPU 的纯模型推理口径，不能直接用于推断同硬件下的实现速度。
