# 变更日志

### 微软 TTS Vulkan 独立测试

- ✅ [2026-12-04] 增加独立 Vulkan/CPU 混合语音生成和 CPU 同口径对照。
  - 新增 `vulkan_backend.py`、`vulkan_stream.py`、`tests/test_vulkan_backend.py`，调整解码器、卷积会话注入及 npm 命令；两个样本 GPU/CPU 波形最大误差为 8.58e-6 / 1.94e-6，各阶段均有实际 GPU 节点；17 项自测与 Wine 解码器参考对照通过。
  - Intel HD Graphics 610 上 GPU 中位数 624 / 530 毫秒、CPU 257 / 247 毫秒；不支持节点与流式辅助操作回退 CPU，当前硬件未加速。
  - 无 Vulkan 驱动模拟测试正确识别纯 CPU 回退并拒绝生成 WAV；恢复驱动后的完整链路复测通过。

- ✅ [2026-12-04] 测量 Wine worker 与 Android 独立测试 APK 的相同中文合成耗时。
  - Wine 在 Celeron 3865U 上首段首次 1554 毫秒、后续 648–679 毫秒；Android 9 的 SM-N9500 首次 0.58 秒、后续 0.30–0.31 秒。计时范围和硬件不同，第二段及详细限制记录在设计、伪代码文档中。

- ✅ [2026-12-04] 测量独立 CPU 的模型推理耗时，暂不实施 Wine 饱和兼容。
  - Intel Celeron 3865U 单线程配置下，两段 2.79 秒和 2.21 秒捕获音频各运行三次，推理分别耗时 259.6–269.9 毫秒和 205.3–207.7 毫秒；计时范围及限制见设计和伪代码文档。

- ✅ [2026-12-04] 检查 Android ARM64 的量化运算与 Wine 差异。
  - 在 Android 9 设备上使用 Android SDK 自带的 ONNX Runtime 1.23.2 运行同一模型及输入；受控矩阵结果与独立 CPU 一致，和 Wine 有 1 项相差 567，完整编码器时长预测一致、浮点输出最大绝对差 0.018173456。未进行 Android 应用端到端音频验证。

- ✅ [2026-12-04] 定位独立 CPU 与 Wine 的首个量化 LSTM 差异。
  - 微软专用 DLL 与官方 Windows ONNX Runtime 1.15.1 的编码器输出一致；受控循环矩阵样例显示 Windows 对相邻乘积之和进行 16 位饱和，独立 CPU 计算未饱和，整数结果相差 567。兼容实现和完整样本验证仍待进行。

- ✅ [2026-12-03] 通过 Wine 原始 DLL 的单算子图反推流式算子并实现独立 CPU 研究版本。
  - 文件：`operator-probe.c`、`operator-probe.py`、`streaming_ops.py`、`streaming_decoder.py`、`decoder-compare.py`、`cpu-stream.py`、对应自测和文档。
  - 验证：14 个一维算子场景与微软 DLL 一致；单元测试 15/15 通过；两个文本的独立流式解码器按参考和自传递状态逐段通过 1e-4 容差。参考编码器输入的后半链路原始波形均通过 1e-4 容差。
  - 限制：独立 CPU 编码器在首个双向量化 LSTM 之后仍有差异，尚不支持任意文本前处理；研究实现保留历史、重复计算，不适合作为生产版本。

- ✅ [2026-12-03] 增加 Wine 版模型的独立 CPU 试跑和逐级参考对照。
  - 文件：`reference-proxy.c`、`capture-reference.js`、`cpu-replay.py`、`tests/test_cpu_replay.py`、依赖、npm 命令及相关设计、伪代码和任务文档。
  - 验证：隔离参考采集生成 3 个模型和 97 个张量；CPU 输出 66900 采样点，SenseVoice 对实验和参考音频均识别出固定测试文本；自测 7/7 通过。
  - 限制：编码器与解码器仍有数值差异，完整波形未通过容差、存在截幅，不支持任意文本；退出码 2 明确报告不等价。

- ✅ [2026-12-03] 新增独立编码器 GPU 对比测试。
  - 文件：`benchmark.py`、`tests/test_benchmark.py`、`package.json`、`requirements.txt`、README 及 design/spec/task。
  - 验证：真实输入在 Intel HD Graphics 610 / Mesa 上通过 WebGPU/Vulkan 运行，CPU 和 GPU 输出最大绝对误差为 0；预热与 3 次重复的 profiling 共记录 GPU 节点事件 656 次、CPU 节点事件 176 次。最近一次 3 次热态中位数分别为 CPU 13.498 ms、GPU 75.460 ms，仅代表当时负载。
  - 限制：解码器和声码器的自定义流式算子及完整 TTS 未完成。
