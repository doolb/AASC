# DX12 Compute 编码原型

状态：2026-12-01 已验证DX12帧内压缩、无写盘内存编码与完整CPU对照；最新分段耗时见第四阶段，保留I_PCM和文件调试。

用户希望继续无 AMF 的 GPU 编码路线。现有 61 探测表明普通 D3D12 设备可创建，但 D3D12 Video Encode 与 Vulkan Video 在当前系统/驱动不可用。采用 DX12 Compute 的第一阶段验证颜色转换和整数变换；它是自研编码的计算基础，不代表专用编码器可用或已生成 H.264。

第一阶段使用独立命令行原型，输入确定性 BGRA 测试帧，输出 YUV420 平面、4×4 整数变换系数和 JSON 报告。颜色转换固定 BT.709 limited-range，明确整数系数、舍入、裁剪及 2×2 色度采样规则；平面存储先便于逐项校验，编码接入时再选择 NV12 或 I420。整数变换使用独立有符号残差向量，不把颜色转换的直接输出冒充预测残差。CPU 独立参考与已知答案向量作为正确性基线。

已新增 tools/Dx12ComputeProbe/main.cpp、reference.h、shaders/color-convert.hlsl、shaders/transform.hlsl；main 负责真实硬件适配器选择、资源与描述符、提交、fence、回读和结构化报告。拒绝把软件适配器或 CPU 回退记录成 GPU 成功。使用 RAII 释放 COM、事件及资源；错误记录阶段与 HRESULT，等待有界。编译选用本地已有 MinGW 与目标机系统 shader 编译器，cs_5_0 已在61实测通过。

新增 scripts/build-dx12-compute.cjs 和 scripts/test-dx12-compute-windows.ps1，package.json 暴露 build:dx12-compute 与 test:dx12-compute:windows。通过 SSH 在 61 临时目录运行，保留原 Streamer、插件和驱动。只有实际交付可运行原型时才更新分发 changlog.txt。

验收：黑白/原色/渐变/棋盘/固定种子噪声、不同块边界，CPU/GPU 逐项完全一致；非法或奇数尺寸在分配前明确拒绝；变换覆盖正负残差及极值。测试 1280×720、1280×800，预热后至少 100 次采样，分别记录 GPU timestamp（若支持）和包含上传/同步/回读的墙钟 p50/p95。不把该结果标成编码帧率或端到端串流延迟。

阶段顺序：计算内核 → 共享纹理/I_PCM语法基线 → 帧内压缩；后续为真实DXGI接入、流水线与CPU封装优化、P帧/码率控制及游戏并行运行性能。各阶段独立验收。

参考：[Microsoft 描述符](https://learn.microsoft.com/en-us/windows/win32/direct3d12/creating-descriptors)、[Microsoft 多引擎同步](https://learn.microsoft.com/en-us/windows/win32/direct3d12/user-mode-heap-synchronization)。资源状态与 fence 按官方约束实施。

## 实现与验证结果

2026-12-01 实测通过：本地 4,211 项 CPU 参考检查，Windows 61 的 13 组 GPU 用例与 5 组错误输入用例。每组 5 轮预热 + 100 轮采样，全部逐项匹配，共 1,365 轮。真实适配器为 AMD Custom GPU 0405，Win10 19044，驱动 31.0.14033.2008，COMPUTE 队列与 cs_5_0；未启用软件回退。最小 I420 与系数导出也通过已知答案检查。

| 尺寸 | GPU颜色 p50/p95 ms | GPU变换 p50/p95 ms | 上传/提交/回读 p50/p95 ms |
| --- | --- | --- | --- |
| 1280×720 | 0.20068 / 0.45968 | 0.45828 / 0.48268 | 6.4015 / 7.6673 |
| 1280×800 | 0.18632 / 0.50960 | 0.50916 / 0.53544 | 6.4124 / 8.1340 |

CPU参考生成与逐项比较不计入墙钟样本；两类内核使用独立输入，不是完整编码流水线。GPU时间来自队列timestamp，墙钟包含上传内存复制、命令录制、提交、等待和两份结果回读。单次测试受机器并行负载影响，不代表持续串流性能或相对CPU编码的加速比。

实机覆盖黑白/原色/渐变/棋盘/固定噪声/混合色、2×2与非4/8倍数边界、正负极值残差；错误用例覆盖奇数/零/过大尺寸、无效适配器、缺失shader。5秒fence超时及设备移除报告已实现，但未人为制造GPU挂起或移除来实测。Windows PowerShell脚本使用UTF-8 BOM，并在失败时覆盖总报告为失败，避免残留成功报告误导。

本地报告：`artifacts/dx12-compute-61/reports/report.json`；远端独立目录：`D:/msys64/tmp/aasc-dx12-compute-20261201/`。未修改61的驱动、显示模式或现有Streamer插件。

## 第二阶段范围（2026-12-01，已完成基线）

扩展现有原型，新增 `shared-texture.h` 与 `h264-ipcm.h`，调整 main/reference/HLSL、构建与测试脚本。共享模式在相同真实适配器上使用D3D11普通纹理→GPU复制到共享纹理→D3D12 Texture2D读取，两枚单调递增fence分别表示生产完成和消费完成。输入合成纹理仍有CPU上传，只消除API交接的CPU回读；不将此测试称作已经完成DXGI采集集成。

每次提交交替改变颜色及残差，验证同步和资源复用不会读到旧帧。兼容性失败必须报告具体接口/HRESULT；生产插件、驱动与显示模式保持原状。

先自行组装H.264 I_PCM全IDR码流并通过标准解码器逐字节验收，建立SPS/PPS、裁剪、色彩标记和NAL封装基线。I_PCM是标准允许的未压缩宏块，此步不实现压缩，也不能把已有独立整数变换称为已接入编码。压缩阶段仍需预测/量化/CAVLC与重建闭环，后续单独验证。

参考：[Microsoft共享句柄](https://learn.microsoft.com/en-us/windows/win32/api/d3d12/nf-d3d12-id3d12device-createsharedhandle)、[D3D11共享fence](https://learn.microsoft.com/en-us/windows/win32/api/d3d11_4/nf-d3d11_4-id3d11device5-opensharedfence)、[H.264标准](https://www.itu.int/rec/T-REC-H.264)。

## 第二阶段验证结果

2026-12-01 第二阶段实测通过：4,225项CPU参考/位流边界检查；61通过26组GPU用例（13组buffer静态+13组共享纹理交替），每组105轮，共2,730轮逐项一致，另有8组错误输入用例。共享模式在同一AMD Custom GPU 0405上使用Device5/Context4、两个共享fence及BGRA纹理，未进行D3D11→D3D12交接的CPU像素回读。

输出5段H.264 Constrained Baseline I_PCM码流，尺寸为2×2、6×10、18×34、1280×720、1280×800，各6帧。61便携FFmpeg master与本机FFmpeg 9.0.1均严格解码通过，像素逐字节等于CPU参考；BT.709 limited-range/居中色度、SPS裁剪、逐行33.333ms帧时长均核验。额外CPU码流用例覆盖全0/全255 PCM的防竞争字节；截断码流被严格解码拒绝。短裸码流的ffprobe汇总帧率会受探测影响，验收依据VUI及每帧duration，不能仅取r_frame_rate。

| 共享模式尺寸 | GPU颜色 p50/p95 ms | GPU变换 p50/p95 ms | 合成上传/同步/回读 p50/p95 ms | CPU组码流及文件写入 p50/p95 ms |
| --- | --- | --- | --- | --- |
| 1280×720 | 0.14916 / 0.43696 | 0.46816 / 0.48572 | 6.2899 / 8.1891 | 23.2532 / 23.5614 |
| 1280×800 | 0.16284 / 0.48856 | 0.51904 / 0.54360 | 6.4871 / 8.5859 | 26.1435 / 28.0105 |

前3列各100个正式样本，最后一列只有输出码流的6个样本，含CPU参考I420文件写入；不能相加这些分位数作为端到端延迟。720p/800p的6帧文件分别8,337,686/9,264,086字节，I_PCM没有压缩收益。变换内核仍是独立验证，不参与当前I_PCM码流。合成帧仍有CPU→D3D11上传；实际DXGI采集、帧流水线并发、设备移除/挂起，以及压缩算法未在本阶段验收。

报告位于 `artifacts/dx12-shared-61/reports/report.json` 与 `decode-report.json`，CPU码流用例见 `artifacts/dx12-h264-fixtures/`。远端目录为 `D:/msys64/tmp/aasc-dx12-shared-20261201/`；原Streamer/插件/驱动及显示模式未变。

## 第三阶段：DX12 帧内压缩（2026-12-01，已完成验证）

需求：把共享纹理得到的 YUV 直接送入 GPU 预测、整数变换、量化、反量化和重建；CPU 只对回读的量化系数执行 CAVLC 和 NAL 封装。保留 I_PCM 对照模式。

采用每宏块一个独立 IDR slice、I4×4 DC 预测、4:2:0 色度 DC 预测、色度 DC Hadamard、固定 QP（0..51），关闭去块。宏块间独立，宏块内部按标准块序依赖已重建像素。当前不包含 P 帧、码率控制、真实 DXGI 输入或生产串流接入。独立切片有额外码率开销。

验收：标准 FFmpeg 解码与编码器重建逐字节一致；覆盖不同 QP、奇数宏块边界、噪声/渐变/纯色、交替输入；61 实机核对系数和重建以及 GPU 时间。记录实际压缩比、PSNR，不能以 I_PCM 解码成功替代压缩验收。CAVLC 码表使用 minih264 的 CC0 数据并记录来源。


实现文件：`shaders/intra.hlsl` 直接读取颜色转换产生的GPU平面，调用 `shaders/intra-core.h`；`intra-reference.h` 用同一算术源作标量执行比较，独立规范正确性由FFmpeg解码验证。`cavlc.h` 负责上下文、扫描、level转义、零游程及独立切片；`cavlc-tables.h` 仅复用 [minih264的CC0码表](https://github.com/lieff/minih264/blob/fb3fa2faf21d588b39ab68999a919940abe301a5/minih264e.h)，随附 `minih264-CC0.txt`，没有调用外部编码器。编码器测试由 `intra-fixtures.cpp`、扩展Windows脚本与独立解码脚本构成。

内部验证保留每宏块392个系数和384个重建像素；正式串流后可减少重建回读。当前一线程处理一个宏块，独立切片消除跨宏块依赖；这是正确性优先的起点，压缩率和吞吐仍需后续优化。CPU参考、PSNR统计、I_PCM大小计算均不包含在GPU时间中；CPU封装时间包含三个输出文件写入，不称作纯CAVLC内核时间。

## 第三阶段验收结果

2026-12-01 完成：`build:dx12-compute` 通过4,337项标量/位流/已知答案检查；`test:dx12-intra` 的45组压缩夹具（QP 0/12/26/40/51，9种图案）共270帧经FFmpeg严格解码，与重建逐字节一致。

61（Win10 19044、AMD Custom GPU 0405、驱动31.0.14033.2008）完整自测通过45组GPU用例，每组105轮，共4,725轮逐项一致；10组错误输入均明确失败。24段6帧码流含19段压缩与5段I_PCM，在61 FFmpeg master及Linux FFmpeg 9.0.1均严格解码、尺寸/色彩/帧时长/重建SHA-256通过，截断样本被拒绝。压缩覆盖buffer/共享纹理、交替帧、2×2/6×10/18×34/720p/800p、5档QP；保留原26组回归。

CAVLC栈数组和位流器按字节填充后，全部24段输出SHA-256与优化前完全一致。720p渐变CPU封装含写盘p50由94.23ms降到17.77ms，噪声由245.40ms降到71.97ms。独立FFmpeg解码验证重建正确；C++/HLSL共享算术源的逐项比较仅证明执行一致性。

| QP26输入 | 6帧字节 / I_PCM字节 | 大小比 | YUV PSNR dB | GPU帧内核 p50/p95 ms | 上传/提交/回读 p50/p95 ms | CPU封装+写盘 p50/p95 ms |
| --- | --- | --- | --- | --- | --- | --- |
| 1280×720 渐变 | 633707 / 8337686 | 7.60% | 45.45 | 4.4611 / 5.8896 | 13.5054 / 17.3770 | 17.7685 / 18.5014 |
| 1280×720 噪声 | 4646129 / 8337686 | 55.72% | 35.61 | 4.4422 / 5.9207 | 13.3117 / 17.1885 | 71.9724 / 73.8700 |
| 1280×800 渐变 | 702881 / 9264086 | 7.59% | 45.49 | 4.4073 / 6.4501 | 13.1660 / 19.7263 | 19.7637 / 20.5790 |

GPU/墙钟各100个正式样本，CPU文件输出6个样本。墙钟含合成上传、颜色转换、原独立变换对照、压缩核、fence和验证回读；CPU列含CAVLC/NAL及三文件写入，I_PCM大小基线已移出计时。不能相加这些分位数得到端到端延迟。噪声CPU封装仍为瓶颈，全帧内且每宏块独立切片，不能宣称稳定实时串流或专用硬件编码引擎可用。

报告：`artifacts/dx12-intra-61/reports/report.json`、`decode-report.json`；CPU夹具：`artifacts/dx12-intra-fixtures/decode-report.json`。远端：`D:/msys64/tmp/aasc-dx12-intra-20261201/`。验证工具已同步到 `withplugin/AASC/Tools/Dx12ComputeProbe/` 并更新分发 `changlog.txt`；EXE SHA-256 `8618f901e5e2362ef7308a7a078f2cc7bf2d3c5bc2edbb3047803045db250ce3`。原始报告、视频与二进制不入Git；不影响Offline产物状态。

仍待后续实现：真实DXGI纹理/会话变化接入、CPU封装和验证回读优化、帧流水线、P帧、码率控制、硬件解码客户端及游戏并行负载。生产Streamer插件与驱动未修改。

## 第四阶段：内存编码及CPU对照（2026-12-01）

用户确认取消基准测试中的必需写盘，并要求测CPU编码耗时。需求分析沿用 analyze-requirement-level 的 enterprise 模式：主L6（输入/输出与指标契约），次L4（测量边界），范围明确，可开发；必须落实到下列伪代码。两项强证据是“关闭文件输出分别测耗时”和“看看CPU编码需要耗时多少”。风险为把等待当回读、把计时混入校验、把不存在的网络队列记为零。

设计：编码器返回内存packet；输出sink为none/memory/file，保留原 --h264-output 兼容。intra无输出路径默认memory，每轮实际运行CAVLC；文件输出仍只保存6帧以便严格解码。内存模式不打开或创建媒体/参考文件。独立工具尚无网络发送队列（现有WebSocket发送在生产插件中），networkQueueMs=null且networkStatus=not-connected；本阶段不虚构队列，也不扩展生产协议。

CPU对照使用相同的C++标量算法，单线程，不等同于x264/x265：每轮从同一BGRA执行颜色转换、预测/变换/量化/重建及CAVLC，不复用预计算结果；分别记录和测量总耗时，码流与GPU路径逐字节比较。CPU校验与文件IO均在编码计时外。

## 第四阶段验收结果（2026-12-01）

已完成内存编码、可选文件sink及分段计时。`main.cpp` 分开GPU timestamp、上传录制、提交/fence等待、Map/复制和CPU CAVLC；`packet-output.h` 分离packet生成/摘要/文件sink，BCrypt SHA-256验证前6帧与文件一致。新增 `--encode-sink`、`--cpu-benchmark`，兼容旧输出路径；schema 4移除混合CPU封装+写盘指标，网络未接入明确记录null。

本地 `build:dx12-compute` 通过4,347项检查；61完整Windows脚本通过45组原有GPU及4组内存/CPU用例，共5,145轮GPU逐项核验；15组错误输入与24段严格解码通过。4组内存对照各100个正式帧、5轮预热，CPU/GPU packet逐字节一致，内存前6帧SHA-256/大小与文件一致，空工作目录无媒体/参考文件。24段文件SHA-256与前版Windows/Linux严格解码通过的文件完全一致，不重复执行相同码流解码。

硬件：AMD Custom APU 0405，4核8线程，GPU AMD Custom GPU 0405，Windows 10 19044，驱动31.0.14033.2008。CPU数据为同算法C++单线程标量实现，包含每轮重新转换/量化/重建/封装的分配，不代表经过SIMD/多线程优化的通用软件编码器。两条路径串行交替测量，排除校验和文件IO。

| QP26输入 | 完整CPU p50/p95 ms | GPU计算+CPU封装路径 p50/p95 ms | CPU颜色 p50 ms | CPU预测量化重建 p50 ms | CPU整条路径中的CAVLC p50 ms |
| --- | --- | --- | --- | --- | --- |
| 1280×720 渐变 | 56.4859 / 57.9418 | 27.1533 / 30.0173 | 7.6728 | 37.0002 | 11.6837 |
| 1280×720 噪声 | 89.1514 / 92.7906 | 63.4646 / 69.4640 | 5.6135 | 35.0203 | 48.3782 |
| 1280×800 渐变 | 62.6654 / 63.8259 | 29.9425 / 33.4150 | 8.4204 | 41.1875 | 12.9872 |

| 输入 | GPU帧内核 p50 ms | GPU回读复制 p50 ms | Map/CPU复制 p50 ms | GPU路径的CPU CAVLC p50 ms | 文件模式write+flush p50 ms |
| --- | --- | --- | --- | --- | --- |
| 1280×720 渐变 | 4.7001 | 1.9716 | 3.1273 | 12.0685 | 1.8799 |
| 1280×720 噪声 | 4.7223 | 1.9721 | 2.9931 | 48.4863 | 2.2614 |
| 1280×800 渐变 | 5.5332 | 2.1915 | 3.5306 | 13.4203 | 2.1854 |

内存/CPU指标均为100个正式样本；文件写入为独立file运行的6个样本。写入使用三个ofstream的write+flush，参考字节转换在计时前，打开/头部与关闭分别报告；flush并不保证物理介质持久化。两次运行采样数和缓存/负载不同，不用文件/内存总时间差值估计IO；直接看fileWriteFlushMs。实测主要瓶颈仍在CPU CAVLC。

GPU路径总值是同一轮上传/执行/验证数据回读墙钟加CPU封装后统计分位数，不含逐项校验/SHA-256/文件/CPU对照/网络。保留旧独立变换对照和验证缓冲回读，尚不是生产编码流水线。GPU kernel/copy时长已经包含在submitFenceWaitMs内，不能重复相加；各阶段p50之和也不是总耗时p50。

报告：`artifacts/dx12-memory-61/reports/report.json`、`unchanged-bitstreams.json`；CPU身份：`artifacts/dx12-memory-61/cpu-info.json`。远端目录：`D:/msys64/tmp/aasc-dx12-memory-20261201/`。已同步分发工具、README与 `changlog.txt`，EXE SHA-256 `bbf0a020c1b74901f642c5360ae2ea63e8819edf0c3e00a24e437d5d46b27047`。二进制/视频/原始报告不入Git；生产插件和Offline状态不变。

[BCryptCreateHash官方文档](https://learn.microsoft.com/en-us/windows/win32/api/bcrypt/nf-bcrypt-bcryptcreatehash)用于确认Windows哈希对象生命周期；本工具使用非复用SHA对象，完成前6帧摘要后不再追加。

## 第五阶段：GPU CAVLC及NAL封装（已完成）

需求已确认：保持现有H.264独立宏块切片格式，在DX12完成CAVLC、NAL防竞争字节及按序合并，正常路径只回读有效压缩数据，无媒体写盘。CPU继续提交命令并提供静态SPS/PPS。新增entropy=cpu|gpu（兼容默认cpu）、verification=full|packet（默认full；packet仅GPU编码），完整校验保留系数/重建回读，packet仅对最终码流与预生成CPU参考逐字节验证。

每宏块保留4096字节有界临时区，输出长度0表示错误。GPU按256宏块分组扫描长度，再扫描少量组总长生成偏移和总长，合并按32位字归属写入，处理跨切片字节，不允许多个线程覆盖同一字。第一轮提交回读总长/错误码，CPU校验后第二轮提交只复制有效码流；记录两次同步成本，不将其隐藏在校验中。独立变换仅full模式执行。码表由唯一CPU源生成HLSL，保留CC0来源。GPU计时分离熵编码、偏移扫描/合并与码流复制。

验收：CPU/GPU码流字节一致、FFmpeg严格解码一致；覆盖QP0/12/26/40/51、静态/交替、边缘尺寸与高噪声，越界报告失败；61测720p渐变/噪声、800p渐变p50/p95，不承诺速度。仍为合成输入的计算编码原型。

容量依据：合法系数幅度≤32767，单level最坏36位；保守计入384个level、26个16位token、26个9位total_zeros、26×15个11位run_before及128位头/尾，共18,892位，向上取整2,362字节。即使按每两字节插入一个防竞争字节的上界，再加5字节NAL前缀也小于4096；运行时仍检查容量和level，不依赖估算静默截断。

API依据：[Microsoft根描述符](https://learn.microsoft.com/en-us/windows/win32/direct3d12/using-descriptors-directly-in-the-root-signature)允许StructuredBuffer/RWStructuredBuffer直接绑定GPU地址。前缀扫描仅在组内使用GroupMemoryBarrierWithGroupSync；跨调度使用D3D12 UAV屏障。

第五阶段61验收（2026-12-01，QP26，每组5预热100正式，无写盘；同机依次运行，非并发）：

| 输入 | GPU计算+CPU封装 full p50/p95 ms | GPU封装 full p50/p95 ms | GPU封装 packet p50/p95 ms | 完整CPU参考 p50/p95 ms（cpu-full组） |
|---|---|---|---|---|
| 1280×720 渐变 | 26.9066 / 30.0575 | 18.7468 / 22.0822 | 11.2809 / 13.9532 | 57.1093 / 58.3008 |
| 1280×720 噪声 | 65.8878 / 73.5387 | 28.0573 / 31.5622 | 20.1434 / 23.9991 | 91.0360 / 98.3430 |
| 1280×800 渐变 | 29.0183 / 32.9475 | 18.8253 / 23.4448 | 12.2823 / 15.3237 | 63.1412 / 64.8711 |

full保留原系数/像素回读，packet跳过验证回读及独立变换；新旧完整路径差异同时包含GPU熵编码和移除验证开销，不将全部收益归给CAVLC迁移。packet正式帧回读字节p50/p95分别105331/105892、773917/774780、116924/117357，另有8字节状态/长度及诊断时间戳。

CPU基准为本原型相同算法的单线程标量实现。GPU packet组中串行交替测得的完整CPU参考p50/p95分别57.8644/60.2392、124.3015/126.1472、64.1048/65.7413ms；GPU full组为57.5974/59.3241、123.8744/125.5361、63.3460/65.2366ms。噪声场景相邻GPU负载不同，CPU计时变化明显；未测量实时频率，不将该差异归因为CPU算法或时钟变化，不据单组数字承诺稳定帧率。

52组文件码流每组105轮CPU字节比较、52段6帧严格解码通过；9组内存完整CPU对照和1026×4088（65个前缀扫描组）边界内存105轮通过。首帧容量限制8字节的临时着色器返回GPU packet bounds，未输出截断成功码流；原始源码未受注入影响。报告见artifacts/dx12-packet-61/reports/report.json。GPU细分timestamp为诊断用途（部分样本异常低，原因待定位），表中完整耗时来自steady_clock并涵盖两次fence等待。
