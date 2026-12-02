# Compute编解码与NVENC/NVDEC兼容联合修复

状态：用户已确认的编码、解码互通修复与分发已完成；真实DXGI首帧问题单列待办。

需求：用户在101对四段NVENC码流实测失败后要求“修复”。本次目标是既有三段Main/CABAC及一段Baseline/CAVLC全I码流真正通过DX12 Compute解码，与独立软件参考一致，然后进行同码流性能对照。

设计：[DX12 Compute设计](../design/dx12-compute-encoder.md)的NVENC全I兼容方案；伪代码：[实现约束](../spec/dx12-compute-encoder.md)中的已实现L4数据流。按AGENTS要求先写设计/spec，再经用户确认修改代码。

## 需求分析

采用analyze-requirement-level默认enterprise模式；上下文已明确输入、目标设备和预期输出，无需重新询问故障复现。主等级L6（模块输入输出/兼容契约），次等级L5（解码阶段顺序），必须拆为可执行L4变量数据流。

证据：①四段具体NVENC输入及SPS拒绝日志（L6强，权重3）；②GPU完整解码与逐像素输出契约（L6强，3）；③同码流/同输出位置的验收契约（L6强，3）；④解析、熵解码、重建和去块的执行顺序（L5弱，1）。置信度=(9/10)×0.90=0.81。评分：层级清晰度24/25、证据充分度19/20、实现完备度16/20、风险暴露度19/20、L4可落地性14/15，总分92/100。结论：可开发，直接开发风险高；代码修改仍遵守用户要求的方案确认。

主要断点：固定参数集检查与外部语义参数不兼容；GPU核仅接受独立宏块CAVLC/DC子集，与真实CABAC单slice及去块不兼容。对应行动：建立语义参数/访问单元契约；分阶段实现GPU熵状态、预测/变换/去块并逐像素验收。头追踪不揭示所有宏块模式，实施阶段继续核验实际语法。

已有声明、新增定义和操作流程见spec；不自动调用代码翻译或伪代码同步的额外技能，用户当前目标是兼容修复，是否选用这些技能不作为实施门槛。

## 实际实现与受影响模块

1. 编码：Dx12ComputeProbe的intra-core.h/intra.hlsl、intra-reference.h、cavlc.h、packet.hlsl、gpu-packet.h、packet-output.h及main.cpp统一多宏块切片/跨宏块预测；原生会话复用GpuProbe，不改变C ABI。
2. 解码：bit-reader.h/parameters.h/stream.h解析语义参数与切片；picture-core/storage、entropy-cabac、intra-predict、deblock及码表在CPU参考和GPU共享；原CAVLC核保留并优化查表。main.cpp分段提交、支持采样数和GPU负例，dxc-shader.h在内存编译。
3. 构建与自测：prepare-dxc.cjs固定版本/哈希，build-dx12-compute/decode扩充条带输入、90组CPU参考及依赖打包，reference-test.cpp覆盖算术边界，新增test-dx12-nvenc-decode-windows.ps1；package.json补npm入口，保留原GPU编码/插件生命周期测试。
4. 更新design/spec/self-test/usage/ref/changelog；从todo删除完成项，保留真实性能/捕获和通用语法扩展；分发同步工具、许可、匹配CSO和插件ZIP、changlog.txt。

## 风险与工时

初估3–5人日为实现预估，不作为实际工时记录。主要风险为单slice上下文依赖、驱动TDR、跨宏块预测/滤波顺序及错误缓存；已用8宏块分段、每8次提交、GPU持久状态、UAV屏障、边界检查和全依赖指纹控制。DXC COM接口置于全局命名空间，避免MinGW错误去虚拟化。第三方码表按固定OpenH264提交保留BSD许可，DXC保留微软/LLVM许可。

未决项：长时间游戏并发、实际功耗、其他驱动/GPU、CABAC I_PCM与P/B/High扩展、真实DXGI首帧；不影响本轮限定输入两条互通链路结论，也不扩大为生产级通用H264支持。

## 2026-12-02 联合修复验收结果

编码、解码互通修复完成；测试机192.168.1.101，RTX2080Ti/驱动591.86，Ryzen5 5500，Win10 19045。GPU封装修复条件表达式潜在越界读取；最多16个连续宏块行条带保留压缩CAVLC，使用同slice左/上预测及nC。解码器按字段解析参数集，在GPU执行熵解码、预测、逆变换、去块和NV12封装；CPU只解析头部与提交调度，不做像素或熵解码回退。

- CPU原4354项、90组解码参考（旧45+条带45，各6帧及4种截断）、4段实际NVENC参考通过；90组也经独立FFmpeg严格解码逐像素核验。反量化乘法前边界负例通过；CABAC level另有32767上限保护。
- 101编码52组文件用例，各105轮GPU/CPU码流比较及6帧软件严格解码；9组内存对照各105轮GPU、100轮CPU；1026×4088边界及容量溢出拒绝通过，无DEVICE_HUNG。共享纹理用例为合成上传，不是DXGI桌面。
- 自研压缩720p渐变/噪声与800p渐变各6帧，显式h264_cuvid/NVDEC输出与独立软件及重建参考完全一致。
- 四段真实NVENC（Main三段、Baseline一段）各6帧，Compute驻留/回读各5次预热+6次正式，共88次有效解码及4个GPU截断负例通过；NVDEC也与同一软件参考逐像素一致。最终带算术保护构建再次跑完四段。
- GPU旧45组首次Samples=6通过，条带45组首次Samples=1通过；最后带保护版本两套各Samples=1复测通过，每套540次有效解码及45个GPU截断负例。Samples=1仅验证正确性，不用于性能结论。
- 插件生命周期6项通过。最终显式编译编码8个、解码3个CSO并按源码指纹收集；正常编解码仅使用缓存或内存编译，计时循环不写媒体文件。

| 输入 | 自研CPU全编码 p50/p95 ms | GPU压缩封装完整路径 p50/p95 ms |
|---|---:|---:|
| 1280×720渐变 | 18.2330 / 18.6284 | 35.2646 / 35.8481 |
| 1280×720噪声 | 43.7571 / 46.3040 | 85.6096 / 85.8608 |
| 1280×800渐变 | 20.2278 / 20.8907 | 46.4918 / 47.3243 |

CPU为同算法单线程标量参考；GPU表取gpu-packet完整路径（包含同步和码流回读），每组100正式样本、5预热，CPU对照串行交替执行，不写媒体文件。少量slice引入串行依赖，101上目前慢于CPU。

| NVENC输入 | Compute驻留 p50/p95 ms | Compute回读 p50/p95 ms |
|---|---:|---:|
| nvenc-gradient-720p | 2121.44 / 2121.89 | 2121.20 / 2122.30 |
| nvenc-noise-720p | 4041.69 / 4042.21 | 4042.31 / 4042.36 |
| nvenc-gradient-800p | 2356.50 / 2370.21 | 2356.81 / 2370.65 |
| nvenc-baseline-gradient-720p | 2095.93 / 2096.83 | 2096.37 / 2097.22 |

Compute每模式仅6正式样本，p95不代表长期尾延迟；表含每帧CPU解析、上传、提交及同步。驻留组像素核验回读在计时外，回读组含NV12回读。GetProcessTimes粒度较粗，不从其少量样本推断功耗。此前同机NVENC三组600帧批量进程摊销约0.9073/4.6308/0.9814ms，NVDEC驻留约0.8195/5.1729/0.8861ms；这是吞吐/启动摊销，不能与逐帧p50当作严格同口径比值。当前Compute解码约2–4秒/帧，不适合实时串流。

兼容范围为8位420逐行、Baseline/CAVLC及Main/CABAC的IDR I切片；支持I4x4/I16x16、色度预测和全I去块，CAVLC I_PCM仍兼容。P/B、High/8×8变换、交错、高位深、FMO、CABAC I_PCM和播放器接入未实现。有限样本逐像素通过不等于任意H264码流兼容。

101原生DXGI补测未获得首帧：SSH会话报告无主桌面；切到交互用户并创建动态验证窗后仍连续AcquireNextFrame等待超时（0x887a0027），5秒后明确失败。没有以GDI替代，也未将合成共享纹理通过写成真实桌面通过。临时窗口已关闭、计划任务已注销；原生DLL使用相同修复编码核，C ABI不变，真实DXGI→NVDEC及原厂会话新版复测保留待办。

交付：分发目录`/mnt/VirtualDesktop_1.34.19.0_dwgx/withplugin/`的两套工具、DXC运行库/许可证、插件包及`changlog.txt`；包`gpu-encoder-1.0.0-7d24b81380b3.zip`，4947096字节，SHA-256 `b735562cb56174b54405a767e0a3208661d33f1af8b3f1862a171ee6d5527a08`。清单含当前源码与8/3个匹配CSO，复制后逐文件大小/SHA256核验。仅更新分发产物，未切换61/101正在运行的插件包或原厂会话。

原始报告位于`artifacts/codec-101/joint-repair/`（不入Git）：`packet-matrix.json`、`encoder-nvdec.json`、`nvenc-compute-final.json`、`legacy-final.json`、`bands-final.json`及`native-dxgi.json`。
