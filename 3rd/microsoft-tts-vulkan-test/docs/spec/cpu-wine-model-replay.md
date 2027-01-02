# CPU 复现及参考数据采集伪代码

## 晓晓通用英文与韵律补齐（工程已实现）

```text
数字按晓晓中文音色语义统一规范化，包括英文片段中的数值；拉丁单词保留英语发音来源
异步启动 eSpeak NG 的 quiet + IPA + phoneme separator 模式，仅取得音素，不生成语音
stdin 文本必须以换行结束；受控实验确认当前 eSpeak 版本缺少换行会漏读最后字符或小数尾部
有界收集输出 -> 解析英语元音/辅音/主次重音 -> 英语音节 -> 当前模型音素名称
兼容覆盖已对照的词；其他英文词经过通用规则，不再因未列入有限表而拒绝
兼容映射只匹配自身词条，不把 constructor 等对象原型属性当成读法
中文按全文推导读音，应用上下文轻声和变调；显式数字逐字读法保留其声调语义
合并重复标点的最强边界；分句和长文本保留标点，优先词边界后才使用字符上限
用户确认只需晓晓 -> 保留原单模型及音色校验，不增加其他模型或别名
```

## CPU 服务前处理扩展

```text
原始文本 -> 类型、字符数及控制字符检查 -> 全角数字和明确标点规范化
年份、日期、时间、百分数、带符号小数、普通整数 -> 显式中文读法
拒绝无法明确解析的日期、表达式、表情或缺少英文发音映射的词
规范化中文 -> 全文上下文拼音 -> 分词 -> 声调与边界 -> 模型音素表编号
连续中文数词和时间单位作为一组；年/月/日作为日期组的结束，不把数词每字插入词间停顿
已验证领域词“语速”在中文分词拆开时合并；其他词边界仍需质量对照
原文、规范化结果和音素数组分别设上限；任何阶段不允许静默丢字
参考采集可指定语速和音色，仅隔离对照进程使用 Wine
每个 CPU 请求校验编号与速度 -> 重置流状态 -> 推理 -> 有限 PCM -> 内存 WAV
长段优先约 80 字按词组/弱标点分块，单个长词不拆；每请求至多 4096 音素，超过边界拒绝
强制分块保留完整英文词，不在已验证英文词内部截断
语速在各独立文本段CPU波形上分别使用Sonic quality1和原21档float32比例，再拼接PCM；编码器speed_ratios保持1
常驻 worker 从环境取授权并创建模型，stdin 逐行接收编号和比例
stdout 只输出带请求编号的协议 JSON；错误只返回固定分类，不回显授权或底层异常
```

## 正式模型的内存加载（进行中）

```text
接收本地模型路径与外部提供的授权串
验证授权串非空并取得 Key: 后的 UTF-8 字节
读取文件，按 4 字节小端解析头部长度，检查长度及正文边界
按授权字节循环异或正文，在内存中还原模型
解析 ONNX 结构，验证含有效计算图；失败时返回明确错误
将还原字节交给 CPU 运行时，不保存解码后的模型文件
对本机三个模型，与捕获的 ONNX 字节逐项比较
独立 CPU 实验允许指定正式模型目录及保存授权的环境变量名
从指定模型目录在内存中还原三个模型，并复用现有捕获输入和状态对照
未指定正式模型目录时保持原捕获模型路径，避免改变原实验行为
```

授权串从调用者传入，不能打印或硬编码；测试使用虚构授权及微型 ONNX 模型。仅验证当前模型封装，异常输入不得导致越界读取或错误地视为有效模型。

## 任意模型输入的 CPU 合成实验（进行中）

```text
接受已完成前处理的音素编号数组和每音素语速比例
检查音素编号范围及语速长度、有限性和正数约束
在内存中解封装三个正式模型并创建 CPU 会话
执行编码器取得真实输出帧数，不读取捕获的分段文件
以最多 64 帧为块，尽量以 32 帧对齐并保留最后非空尾块
首次、中间、末尾分别标记流控制值；单块使用末尾标记
从零初始化状态，依次运行流式解码器并传递其 LSTM 状态
拼接全部解码特征，检查帧数，生成声码器零初始状态
按现有缩放规则执行整段声码器，返回有限音频
检查同一模型输入与已捕获分段的输出，以及变化帧数和重复请求
```

该阶段只接受已知音素编号，尚不等于支持任意文本；分段策略根据现有捕获结果推导，未证明覆盖所有语言和边界，需完成跨样本质量验证后才可接入生产。

## 中文文本前处理初始实验（历史阶段记录）

```text
从所选模型读取音素表，加载经不同字交叉比对的拼音音节映射
校验输入为已支持的中文与标点，拒绝未经验证的字符和音节
使用现有 pinyin-pro 根据完整文本上下文推导拼音与声调，使用中文词语分段划分韵律候选
按可验证的规则应用第三声连读和标点边界，产生音素名称序列
根据模型音素表将名称转换为编号，缺少音素时明确失败
和 Wine 捕获的同一段文本编号、音频及识别结果比较，记录实际差异
数值规范化、通用英文和主要韵律接入实验服务；专名、同形异音和完整韵律继续待验收；用户取消其他音色，不切换正式默认
```

音节映射按本机微软音色样本推导，不代表微软完整文本前处理规则；同音字交叉验证也不能证明多音字与上下文均正确。暂时只用于研究，严格拒绝未覆盖输入。

```text
隔离启动 Wine 版微软 worker，代理 ONNX Runtime 内存会话
参考采集允许通过环境变量指定测试文本，并拒绝空文本及过长输入
记录每个模型会话首次执行的输入、输出张量，包含名称、数据类型和形状
按原路径继续执行推理并保存本次 WAV 参考音频
在独立进程加载 Wine 版捕获的三个模型
按实验规则将流式自定义算子转换为标准 ONNX 算子
读取 Wine 版同一会话真实输入，分别执行 CPU 编码器、解码器、声码器
将每个流式自定义算子尝试映射为普通 ONNX 算子，修正整数 output_padding 属性
拼接参考分段的声学特征与声码器输出，分别对编码器、解码器、声码器进行隔离对照
按照采集文件发现连续的分段，拒绝缺失或触及采集上限的参考数据
运行编码器、解码器、声码器组成的独立整段 CPU 推理
按参考分段执行流式解码器，自主传递 LSTM 状态
将解码器输出转置为声码器输入布局并乘以 0.25
可选择 CPU 编码器或 Wine 捕获的编码器输出，以隔离前级数值误差
分别记录初始化、整段推理耗时与对照额外耗时，不将多次诊断计算混入合成耗时
生成实验 WAV，并对比整体波形与 Wine WAV，只有满足明确容差才标记一致
否则报告失败与未解决的算子，不伪报完整 TTS 可用
```

## 自定义算子受控样例

```text
构造单算子 ONNX 测试图，使用 Wine DLL 注册微软算子
按首段、中间段、末段依次发送已知数值与控制标志
记录输出形状与数值，并与独立 CPU 研究实现逐段比较
覆盖三段、单段、重启流、长度不一致和长度为一的加法输入
StreamingConv -> 跨段等待右侧上下文，末段输出包含右侧填充的余量
真实解码器使用 ORT CPU 标准卷积计算，减少不同累加顺序导致的量化误差
StreamingPad -> 首段补左侧、中间段不补、末段补右侧
分别检查 edge、reflect 和 constant 三种填充模式
StreamingConvTranspose -> 保存可能被后段叠加的输出，末段释放余量
StreamingAdd -> 双输入各自缓存多出的时间样本，按先后次序配对
StreamingAdd 同维度长度为 1 -> 按流式输入排队，不自动视为标量广播
StreamingAdd 低维偏置向量 -> 对三维输入使用普通广播
独立研究实现通过显式时间轴处理不同张量布局
解析 Wine 版解码器的权重和算子顺序，分别持有每个流式卷积及加法的状态
把标准量化 LSTM 和投影节点交给 ONNX Runtime CPU 执行
按 Wine 捕获的控制标志和分段输入顺序执行实验解码器
分别使用 Wine 参考状态和独立实现上一段的状态运行整条流
逐段对比声学特征与全部 LSTM 状态，不一致时保留失败结果
```

这些规则仅经过指定的一维测试参数验证，不代表覆盖所有模型参数和流式边界。

采集限于本次独立进程；不更改项目的 Wine 服务运行库。模型、音频、张量和诊断输出保存在本地缓存，不提交 Git。

固定样本实测：编码器 1 段、解码器 4 段、声码器 7 段。完整模型直接替换普通算子的早期版本解码器最大误差 0.1627；流式研究解码器在两段参考输入下均通过 1e-4 容差。声学特征乘 0.25 后，采用参考编码器输出时声码器原始波形通过 1e-4；采用独立 CPU 编码器时仍不等价，命令返回 2。两个测试文本的独立 CPU WAV 未截幅，SenseVoice 均识别出对应测试文本。标准 ONNX Runtime 1.15.1 的编码器偏差不变；首个双向 `DynamicQuantizeLSTM` 的一处差异已定位到乘加饱和，其他差异仍待验证。

## 参数化 Windows 16 位饱和量化乘加（`win_sat_encoder.py`，默认开启）

```text
CpuEngine.__init__(model_dir, license_key, win_saturate=None):
  若 win_saturate is None:
    win_saturate = env('TTS_CPU_WIN_SATURATE', '1').lower() not in ('0', 'false', 'off')
  若 win_saturate 为 True:
    self.encoder = WinSatEncoder(encoded_encoder_bytes, sess_options=options)
  否则:
    self.encoder = ort.InferenceSession(encoded_encoder_bytes, ...)

WinSatEncoder(model_bytes, sess_options):
  在内存中加载 ONNX 图并补足 DynamicQuantizeLSTM 输出 shape，执行 shape_inference
  按 DynamicQuantizeLSTM 与 int8 权重 MatMulInteger 切分图：
    - 普通子图（卷积、uint8×uint8 节点等）仍由 ORT InferenceSession 执行
    - _SaturatingWeights 预扫描相邻权重对 (w[2k], w[2k+1])，提取 |w[2k] + w[2k+1]| > 128 的稀疏高风险索引
    - 前向乘加：先计算标准 int32 整数矩阵乘积，再仅对高风险对计算 pair = x0*w0 + x1*w1，
      叠加 clip(pair, -32768, 32767) - pair，随后执行标准零点补偿与浮点缩放
    - DynamicQuantizeLSTM 门激活继续复用 ORT 子图以保持与原版浮点一致
  接口兼容 ort.InferenceSession.run(output_names, input_feed, run_options)
```

`tts-cpu.js` 在 `runtimeOptions` 中解析 `TTS_CPU_WIN_SATURATE`（默认 `true`），向子进程显式透传 `TTS_CPU_WIN_SATURATE=1/0` 并在 `/api/tts/status` 报告 `winSaturate`。实测 8 个 Wine 缓存编码器样本最大绝对误差 `2.38418579e-7`、时长差异 `0`；全语速 `-10..10` 21 档对照中 `speed=0` 采样数差 `0`、相关系数 `1.000000`、平均绝对 PCM 差 `0.68`。

## SSML 音频层静音插入与段级语速伪代码

```text
CpuEngine.synthesize(phonemes, speed_ratios=None, silences=None):
  features, durations = self.encoder.run(None, inputs)[:2]
  samples = vocoder(decoder(features))
  若 silences 非空:
    # durations 为每个输入音素占用的声学帧数（每帧 300 采样 = 12.5ms）
    按 phoneIndex 升序遍历每个 { phoneIndex, durationMs }:
      校验 0 <= phoneIndex < len(phonemes), 0 <= durationMs <= 65535
      pos = clamp(sum(durations[:phoneIndex + 1]) * 300, 0, len(samples))
      在 pos 处插入 round(durationMs * 24) 个 float32 零样本（累计后续偏移）
  返回 samples

native_rate.change_native_rate_segments(segments, speed, segment_ratios=None):
  对每段 (audio, ratio):
    effective_speed = float32(_RATES[speed + 10] * ratio)
    若 effective_speed == 1.0: 直接保留原 PCM
    否则调用 Sonic stream (quality=1, speed=effective_speed) 变速
  按原 WAV fmt 扩展头拼接所有段 PCM

cpu_worker.validate_request / synthesize_request:
  兼容可选字段 silences（每段静音列表）与 segmentRates（每段正浮点语速倍率）
  未提供时与原 plain 请求 100% 等价
```

## 去 Python 运行时：预解密 ONNX 包与原生 C++ 声学 Worker 伪代码

```text
export_onnx_cpu_bundle.py (离线一次性准备，产物写入忽略目录 models/onnx-cpu/，不入 Git):
  读取加密模型 am_v5_encoder.bin / am_v5_decoder.bin / device_vocoder_v6_streaming.bin 与授权
  1. 导出 encoder_raw.onnx（供 TTS_CPU_WIN_SATURATE=0 直接加载）
  2. 按 WinSatEncoder 切分编码器子图 enc_part_*.onnx，并导出各 DynamicQuantizeLSTM / int8 MatMulInteger 的
     量化权重（int8/float32 原始二进制 .bin）与稀疏高风险相邻对索引（|w0 + w1| > 128）
  3. 按 StreamingDecoder 切分解码器子图 dec_part_*.onnx，并导出各 StreamingConv / StreamingAdd 的
     拓扑参数与权重二进制 .bin
  4. 导出已转换自定义算子的 vocoder.onnx
  5. 写出 bundle.json 清单（记录所有子图路径、输入输出名、层参数与权重文件名）

native_cpu_worker.cpp (g++ -O3 链接系统 -lonnxruntime -lsonic，零 Python 运行时):
  启动时读取环境变量 TTS_CPU_BUNDLE_DIR、TTS_CPU_WIN_SATURATE（默认 1）与 TTS_CPU_THREADS（默认 1，仅作用于 vocoder 且多线程时关闭 allow_spinning）：
    - 创建 ORT 会话（编码器/解码器固定 1 线程，vocoder 使用 TTS_CPU_THREADS）加载各预切分 .onnx 子图与二进制权重
    - 编码器 WinSatEncoder：x86-64 SSSE3 平台使用硬件 _mm_maddubs_epi16 (pmaddubsw) + _mm_madd_epi16 4 列展开向量化内积
      （硬件原生 16 位饱和，非 SSSE3 平台保留标量 + 稀疏对修正回退），LSTM 复用缓冲并保留 ORT MLAS 门激活以维持 0.0 误差
    - 输出 {"type":"ready"}
  主循环逐行读取 stdin JSON 请求（兼容 { id, chunks, speed, silences, segmentRates }，段数上限 256）：
    - 编码器：win_saturate=1 执行预切分子图 + C++ 稀疏 int16 饱和量化 LSTM；win_saturate=0 执行 encoder_raw.onnx
    - 解码器：按 frame_chunks(T) 驱动 StreamingDecoder（C++ O(N) 滑动窗口流式卷积 + ORT 子图）
    - 声码器：mel 转置乘 0.25 送入 vocoder.onnx
    - 音频后处理（plain 与 SSML 统一）：按 durations 精确帧边界插入 SSML 零样本静音 ->
      原 DLL 0f68d8 向零截断转 int16 -> 0f5e00 段首尾各 300 采样清零（长度 >= 300）->
      libsonic 21 档/段级倍率变速 -> 拼接 WAV（含 18 字节 fmt 扩展头）
    - 输出 {"id":...,"audio":"<base64>"}；发生异常输出 error 并退出 1 交由父进程回收重启

3rd/tts-server/tts-cpu.js:
  runtimeOptions 检测 TTS_CPU_NATIVE_WORKER / models/onnx-cpu/native_cpu_worker 与 bundle.json：
    - 存在原生 C++ worker 与预解密 bundle 时直接启动原生二进制，运行时零 Python、零 AASC_TTS_MODEL_LICENSE 依赖
    - 否则回退旧 Python cpu_worker.py（保留向后兼容）
```

## 独立 Vulkan GPU 声码器测速原型伪代码（实验对照）

```text
export_vocoder_vk_weights.py (离线导出至 .cache/vocoder-vk/，不入 Git):
  解析 3rd/tts-server/models/onnx-cpu/vocoder.onnx 的全部 Conv/ConvTranspose/GRU/MatMul/Pad/LeakyRelu/Add/Mul 拓扑
  导出所有 float32 权重 .bin 与 vocoder_plan.json

vulkan_vocoder_bench.cpp (g++ -std=c++17 -O3 -lvulkan，着色器由 glslc 编译 SPIR-V):
  在 Intel HD 610 Vulkan 设备上批量提交 vocoder.onnx 1D 卷积/转置卷积/激活/PQMF 计算着色器
  （支持 FP32 与可选 FP16；2 个小 GRU 按原精确顺序执行）
  输出：
    - 与 ORT CPU vocoder 的最大绝对误差与波形相关系数
    - 短/中/长句下 Wine vs Native C++ CPU vs CPU+Vulkan GPU 三方耗时对比
```

## 全自研零依赖纯 C++17 声学引擎伪代码（PC x86-64 + Android ARM64 通用）

```text
export_pure_cpp_weights.py (离线一次性导出至 models/pure-cpp/，不依赖运行时 ONNX):
  解析已预解密的 encoder_raw.onnx / dec_part_*.onnx / vocoder.onnx 全部权重与拓扑
  将全部张量权重按 16 字节对齐打包至单一 weights.bin，并输出 manifest.json

aasc_tts_engine.hpp (纯 C++17 标准库头文件，零 libonnxruntime、零 libsonic):
  SIMD 内核：
    - x86-64 (__SSSE3__): _mm_maddubs_epi16 (pmaddubsw) + _mm_madd_epi16 4 列展开定点乘加，
      SSE2 4 路浮点卷积/激活；精确对齐 ORT MLAS Sigmoid/Tanh 多项式近似
    - ARM64 (__aarch64__): NEON 向量化内积与浮点卷积
    - 其他平台: 标准 C++ 标量回退（支持 win_saturate=1/0 开关）
  AascTtsEngine:
    - load(bundleDir, winSaturate): 读取 manifest.json + weights.bin，零 ORT 会话初始化
    - runEncoder(phonemes): Embedding -> 4x (Conv1d + GLU + Bi-DynamicQuantizeLSTM + Residual) ->
      Duration Predictor -> Length Regulator -> 返回 (features[T,256], durations[N])
    - runDecoder(features): 按 frame_chunks(T) 流式执行 2x (Uni-DynamicQuantizeLSTM + 3x StreamingConv1d/GLU) ->
      MatMulInteger 投影 -> mel[80, T] * 0.25
    - runVocoder(mel): 融合执行 12x Conv1d + 4x ConvTranspose1d + 2x GRU + 4x MatMul/softsign + PQMF -> wave[300*T]
    - postprocess(wave, durations, silences, speedRatio):
      帧边界零样本静音插入 -> 向零截断转 int16 -> 首尾 300 采样清零 -> 内联纯 C++ Sonic 变速 -> WAV 封装

aasc_tts_worker.cpp (g++ -std=c++17 -O3 [-mssse3]，ldd 仅依赖 libc/libstdc++/libm):
  100% 兼容 native_cpu_worker stdin/stdout JSON 行协议，支持 TTS_CPU_PURE_BUNDLE_DIR / TTS_CPU_WIN_SATURATE
```

## Android SDK 运行库对照记录

```text
从 Android 版使用的微软 SDK AAR 提取 ARM64 ONNX Runtime
在 Android ARM64 设备上执行 Wine 捕获的量化矩阵输入和权重
比较 Android、Wine 与 Linux 结果
以 Wine 捕获的模型和输入执行完整编码器
分别比较编码器浮点输出和时长预测
```

Android 9 的 ARM64 设备上，微软 SDK 自带 ONNX Runtime 1.23.2 的受控矩阵结果与 Linux 完全一致，512 项中 1 项不同于 Wine；编码器输出对 Wine 最大绝对差为 0.018173456，54 项时长预测一致。该测试没有执行完整 Android 应用及音频合成，不能推断其他设备或文本的最终听感。

## 独立 CPU 耗时记录

```text
对每段已捕获输入重复三次，分别启动独立进程
记录模型初始化、编码器到声码器的推理耗时及整个进程墙钟时间
读取 WAV 采样数和采样率，计算音频时长
```

在 Intel Celeron 3865U 单线程测试配置下，2.7875 秒和 2.2125 秒音频的推理分别耗时 259.6–269.9 毫秒、205.3–207.7 毫秒；各次模型初始化分别耗时 128.0–208.7 毫秒、130.4–257.6 毫秒。该数据不包括任意文本前处理，也不代表流式首包耗时。

## 跨实现耗时对照记录

```text
启动 Wine worker，等待 READY
两段相同中文依次各请求四次，记录发出请求至收到 WAV 的时间
启动 Android 独立测试 APK，选择自动 CPU 模式
通过界面输入相同文本，分别记录应用显示的 SpeakText 耗时
对照独立 CPU 的模型推理时间，标明设备和计时范围不同
```

Wine 在 Celeron 3865U 上第一段首轮 1554 毫秒、后续 648–679 毫秒，第二段 584–676 毫秒；发送到响应的计时包含文本处理及进程通信。Android 9 的 Samsung SM-N9500 上，第一段首轮 0.58 秒、后续 0.30–0.31 秒，第二段 0.24–0.25 秒；应用计时不含初始化和播放。独立 CPU 数字仅为捕获输入之后的模型推理，不能与两者视作同口径速度比较。

## Wine 行为对齐修复伪代码

```text
输入参考目录列表及对应请求文本
读取每个目录的全部编码器输入，保持分句顺序
独立前端输出每块编号 -> 按模型音素表比较边界/声调/音素
报告逐项差异和完整匹配组数，失败时不声称等价
中文音色下数值先按已确认的中文规则规范化，拉丁单词保留英语发音来源
按语境重组数词/序数/量词和第三声词组，再应用组内声调规则
新增规则同时覆盖推导样本和保留样本，旧兼容用例不得退化
不在正式运行时读取参考目录或启动 Wine
```

```text
只读解析 PE 节区、RTTI 和引用，定位中文声调类及其虚函数
反汇编/反编译关键函数，识别输入结构、声调条件和资源布局
使用人工构造资源与多语境 Wine 参考验证独立算法
未确认结构不得作为正式前端；原 DLL 仅供离线研究
```

## 原 DLL 第三声函数隔离探针

```text
验证 embedded.tts.dll 的 SHA-256 和 PE x64 标识，只支持已分析版本
编译仅用于参考的 Windows 小程序，在隔离 Wine 中加载该 DLL
构造每音节 0x308 字节、tone 位于 +0x304 的记录，以及 12 字节的词组记录
函数 RVA 0x2256a0 读取词组长度和音节总数，从右向左修改声调
对多种连续第三声、非第三声和跨组输入取得原函数输出
独立移植对相同构造输入逐项比较；未确认与完整合成链连接前，不扩展为全部韵律等价
```

## 从 DLL 移植的第三声状态机

```text
输入 tones 和 wordLengths，检查音节总和一致，声调只允许 0..5（含原 DLL 的轻声编号）
按词组从右向左，按音节从右向左扫描
连续第三声从末尾开始交替保留 3 和改为 2
恰好三个连续第三声的首音节另改为 2，四个及以上保留原状态机的交替结果
右侧词组首音节在处理后仍为 3 且当前组末音节为 3 -> 当前末音节改为 2
独立实现以构造输入对照原 DLL RVA 0x2256a0；这不是整个微软韵律模型
wordTones 使用已确认的单组处理；跨组处理在上游组边界尚未还原前不全局启用
```

## ChineseToneData 独立资源读取与重复词轻声

```text
打开本机 MSTTSLocZhCN.dat，检查普通文件、大小和根容器 GUID
每节点 = typeGUID[16] + instanceGUID[16] + payloadBytes[u64LE] + payload；节点按 8 字节对齐
只遍历资源目录、按 GUID 定位 ChineseToneData，不整体读取/复制词典文件
声调资源 = tableCount=2 + 两个 offsetCount[u32] + 各表(blockBytes[u32]、offsets[u32]、UTF16LE 字符串区)
逐个 offset 取有界零结尾字符串，两项非空组成词对，空字符串结束当前词对
读取原 ABAB 词对及 A/AB 词对，运行时仅保留已解析的小型词对，不保存资源或授权
前处理命中资源中的重复双音节词 -> 将两词末音节改为轻声
命中单动词与动宾词对 -> 将第二词首音节改为轻声
资源缺失兼容原有限规则；存在但损坏则明确失败，不静默接受越界或不同格式
```

资源轻声应用必须晚于组内第三声变调。A/AB 表中的挂红、碰杯、散热，在原 Wine 的孤立和句内对照均保留第二字原调；独立分词尚未复刻该触发条件，因此对这三组保留原调，避免按文本子串套用产生已知退化。该兼容修正只作用于词对，不使用整句命中表。

## 原 DLL 词典/LTS 优先（当前路径）

```text
有 EnUS 正式资源 -> 独立 CCompAttribLex 查询 -> 保留首候选原音节/重音
未登录且 ASCII 词长 <=127 -> 独立原 LTS 决策树及候选搜索 -> 当前独立音节化
保留已验证读法优先级；缺资源或未知带重音字母组合 -> 既有有界 IPA 兼容路径
整个资源/前端实现仅运行 JS，不加载 DLL；探针命令与服务调用链隔离
原词性选择、大小写拆分、中文 LSTM 与完整韵律尚未完成，默认 Wine
```

## StreamingConv O(N) 滑动窗口流式卷积伪代码

```text
状态字段：
  buf        // 当前保留的 padded 上下文张量 [B, C, M]，初始为 None
  buf_start  // buf[:, :, 0] 对应的全局 padded 坐标，初始 0
  next_pos   // 下一个待产出输出窗口的全局 padded 起点，初始 0
  shape_bc   // 已锁定的 (batch, channels)，用于跨段一致性校验
  finished   // 是否已收到 control == 2

StreamingConv.reset():
  buf = None; buf_start = 0; next_pos = 0; shape_bc = None; finished = False

StreamingConv.run(value, control):
  校验 value 为非空 3D float32、control ∈ {0, 1, 2}、通道数 == in_per_group * groups
  若 control == 0: reset()
  若 finished 或 (buf is None 且 control == 1): 抛 ValueError('需要先开始新的流')
  若 buf is None:
    shape_bc = (B, C)
    buf = zeros(B, C, left, float32)
    buf_start = 0; next_pos = 0
  否则校验 (B, C) == shape_bc

  work = concat([buf, value, (zeros(B, C, right) 若 control == 2 且 right > 0)], axis=-1)
  effective = (kernel - 1) * dilation + 1
  rel_start = next_pos - buf_start
  avail = work.shape[-1] - rel_start
  若 avail >= effective:
    count = (avail - effective) // stride + 1
    slice_end = rel_start + (count - 1) * stride + effective
    sub = work[:, :, rel_start:slice_end]
    output = run_conv(sub)   // onnxruntime 会话或 numpy 分组 einsum + bias
    next_pos += count * stride
  否则:
    output = zeros(B, out_channels, 0, float32)

  若 control == 2:
    buf = empty(B, C, 0, float32); buf_start = next_pos; finished = True
  否则:
    keep_from = next_pos - buf_start
    buf = work[:, :, keep_from:].copy()   // 若 keep_from > work.shape[-1]，保留空并记录 buf_start = work 末尾
    若 keep_from <= work.shape[-1]:
      buf_start = next_pos
    否则:
      buf = empty(B, C, 0, float32)
      buf_start = buf_start + work.shape[-1]
  返回 output
```

```text
Windows → CreateFileW 只读打开 → 检查普通磁盘文件和长度 → 以卷号、文件索引查找共享视图
未命中 → CreateFileMappingW + MapViewOfFile 只读映射，关闭临时句柄，最后一个使用者 UnmapViewOfFile
非 Windows → 维持 open/fstat/mmap 逻辑
```
