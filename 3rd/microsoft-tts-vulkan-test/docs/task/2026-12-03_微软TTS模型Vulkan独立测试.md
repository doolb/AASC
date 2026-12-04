# 微软 TTS 模型 Vulkan 独立测试

- 目标：在独立目录验证真实模型和输入的 Vulkan GPU 推理，不接回 Wine。
- 设计：`docs/design/vulkan-tts-test.md`；伪代码：`docs/spec/vulkan-tts-test.md`。
- 影响：独立 Python 测试脚本与项目文档；不修改主工程服务。
- 自测：真实编码器输入对比 CPU/GPU 形状、误差、节点分配及耗时。
- 兼容：Linux、Vulkan 驱动、ONNX Runtime WebGPU 插件；无 GPU 时明确失败。
- 性能：预热后分开记录 CPU 和 GPU 耗时，不将 GPU 可用等同于更快。
- 风险：微软自定义流式算子、运行时版本、模型来源及设备差异。
- 预计工时：独立编码器测试 2–4 小时，完整链路视自定义算子支持而定。
- 待确认：解码器、声码器自定义算子能否独立实现并保持语音一致性。

## 已验证

- 真实输入宽度为 54；GPU 和 CPU 编码器输出形状相同，最大绝对误差均为 0。
- WebGPU/Vulkan 处理部分节点，其他节点回退 CPU；预热加三次执行的 profiling 分别记录 GPU 656 个、CPU 176 个节点事件。
- 最近一次 3 次热态 CPU/GPU 中位数分别为 13.498/75.460 ms；仅为当前机器和负载结果。
- 3 项输入边界和输出比较自测通过。完整 TTS 与独立解码尚待实现。
- Linux 微软 TTS 运行库可见流式算子名称，但未发现公开导出的 `RegisterCustomOps`；仍需查找可用注册途径或独立实现并验证算子。
