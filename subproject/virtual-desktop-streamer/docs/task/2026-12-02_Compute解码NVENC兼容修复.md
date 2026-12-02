# Compute解码NVENC兼容修复

状态：方案已形成并提交用户确认，尚未修改代码。

需求：用户在101对四段NVENC码流实测失败后要求“修复”。本次目标是既有三段Main/CABAC及一段Baseline/CAVLC全I码流真正通过DX12 Compute解码，与独立软件参考一致，然后进行同码流性能对照。

设计：[DX12 Compute设计](../design/dx12-compute-encoder.md)的NVENC全I兼容方案；伪代码：[实现约束](../spec/dx12-compute-encoder.md)中的待实施L4草案。按AGENTS要求先写设计/spec，再经用户确认修改代码。

## 需求分析

采用analyze-requirement-level默认enterprise模式；上下文已明确输入、目标设备和预期输出，无需重新询问故障复现。主等级L6（模块输入输出/兼容契约），次等级L5（解码阶段顺序），必须拆为可执行L4变量数据流。

证据：①四段具体NVENC输入及SPS拒绝日志（L6强，权重3）；②GPU完整解码与逐像素输出契约（L6强，3）；③同码流/同输出位置的验收契约（L6强，3）；④解析、熵解码、重建和去块的执行顺序（L5弱，1）。置信度=(9/10)×0.90=0.81。评分：层级清晰度24/25、证据充分度19/20、实现完备度16/20、风险暴露度19/20、L4可落地性14/15，总分92/100。结论：可开发，直接开发风险高；代码修改仍遵守用户要求的方案确认。

主要断点：固定参数集检查与外部语义参数不兼容；GPU核仅接受独立宏块CAVLC/DC子集，与真实CABAC单slice及去块不兼容。对应行动：建立语义参数/访问单元契约；分阶段实现GPU熵状态、预测/变换/去块并逐像素验收。头追踪不揭示所有宏块模式，实施阶段继续核验实际语法。

已有声明、新增定义和操作流程见spec；不自动调用代码翻译或伪代码同步的额外技能，用户当前目标是兼容修复，是否选用这些技能不作为实施门槛。

## 文件与执行步骤

1. 更新stream.h并新增parameters.h、bit-reader.h，解析SPS/PPS/slice和辅助NAL，保存原始参数集，限制输入/内存/位边界。
2. 修改main.cpp及decode.hlsl/decode-core.h，新增entropy-cavlc.h、entropy-cabac.h、intra-predict.h、deblock.h，按slice和空间依赖安排GPU解码；不以CPU/NVDEC输出替代Compute结果。
3. 扩展reference-test.cpp、build-dx12-decode.cjs、test-dx12-decode-windows.ps1，新增test-dx12-nvenc-decode-windows.ps1及必要npm入口，更新shader依赖指纹。
4. 先实现/验证Baseline阶段，再实现/验证Main阶段，四段原始样本和旧45组全部通过才完成本轮修复。阶段通过不冒充整个需求完成。
5. 在101分别测试同码流的Compute/NVDEC驻留和回读；成功后同步分发工具/清单/changlog.txt，更新self-test/design/spec/changelog并移除完成待办。

## 验收与约束

- 自测：SPS/PPS字段、不同NAL/切片边界、损坏/截断、上下文更新、预测/变换及去块；独立FFmpeg对照每一帧像素，保留原45组子集回归。失效输入必须有界失败，不能只验证头部接受。
- 兼容性：101 Win10/RTX2080Ti/591.86为本轮主验收设备；现有自研格式继续通过。明确支持8位420逐行全I语法，不将有限样本通过扩大为所有H264输入支持。
- 性能：先正确性后优化；记录完整CPU解析/提交/同步、输出位置和GPU实际后端；性能循环不写媒体文件，进程批量吞吐不冒充逐帧p50/p95。
- 风险：单slice熵上下文顺序依赖、相邻预测/滤波数据竞争、GPU过长调度与设备超时、缓存使用旧shader、码表或第三方来源许可。使用有界状态、明确同步和完整依赖指纹；来源需核对许可，不盲目拷贝实现。
- 预计工时：完整语法/Compute适配初估3–5人日，按Baseline和Main阶段测试结果校准；不承诺比NVDEC更快。
- 不确定项：实际宏块类型分布、长slice的分段调度成本、可达到的吞吐和功耗；不能用这些未知项免除正确性验收。

本轮已完成：读取真实源码、下载四段NVENC输入并用FFmpeg trace_headers核对Main的CABAC、Baseline的CAVLC、IDR I-slice和开启去块；已发送具体文件改动与验收方案确认问题。尚未修改程序、运行新的修复构建或同步分发。
