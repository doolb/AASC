# DX12 Compute 编码原型

状态：2026-12-01 计算内核、共享纹理与H.264 I_PCM码流基线已验证；预测/量化/CAVLC压缩尚未实现。

用户希望继续无 AMF 的 GPU 编码路线。现有 61 探测表明普通 D3D12 设备可创建，但 D3D12 Video Encode 与 Vulkan Video 在当前系统/驱动不可用。采用 DX12 Compute 的第一阶段验证颜色转换和整数变换；它是自研编码的计算基础，不代表专用编码器可用或已生成 H.264。

第一阶段使用独立命令行原型，输入确定性 BGRA 测试帧，输出 YUV420 平面、4×4 整数变换系数和 JSON 报告。颜色转换固定 BT.709 limited-range，明确整数系数、舍入、裁剪及 2×2 色度采样规则；平面存储先便于逐项校验，编码接入时再选择 NV12 或 I420。整数变换使用独立有符号残差向量，不把颜色转换的直接输出冒充预测残差。CPU 独立参考与已知答案向量作为正确性基线。

已新增 tools/Dx12ComputeProbe/main.cpp、reference.h、shaders/color-convert.hlsl、shaders/transform.hlsl；main 负责真实硬件适配器选择、资源与描述符、提交、fence、回读和结构化报告。拒绝把软件适配器或 CPU 回退记录成 GPU 成功。使用 RAII 释放 COM、事件及资源；错误记录阶段与 HRESULT，等待有界。编译选用本地已有 MinGW 与目标机系统 shader 编译器，cs_5_0 已在61实测通过。

新增 scripts/build-dx12-compute.cjs 和 scripts/test-dx12-compute-windows.ps1，package.json 暴露 build:dx12-compute 与 test:dx12-compute:windows。通过 SSH 在 61 临时目录运行，保留原 Streamer、插件和驱动。只有实际交付可运行原型时才更新分发 changlog.txt。

验收：黑白/原色/渐变/棋盘/固定种子噪声、不同块边界，CPU/GPU 逐项完全一致；非法或奇数尺寸在分配前明确拒绝；变换覆盖正负残差及极值。测试 1280×720、1280×800，预热后至少 100 次采样，分别记录 GPU timestamp（若支持）和包含上传/同步/回读的墙钟 p50/p95。不把该结果标成编码帧率或端到端串流延迟。

后续阶段：验证 D3D11/D3D12 共享纹理及同步；实现 H.264 I 帧预测、量化、CAVLC 和 SPS/PPS/NAL，严格解码验收；再评估 P 帧、码率控制和游戏并行运行性能。每阶段依据实测决定扩展范围。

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
