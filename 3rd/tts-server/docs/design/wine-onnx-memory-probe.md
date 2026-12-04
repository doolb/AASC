# Wine TTS 的 ONNX 内存加载诊断

目标是检测微软离线 TTS 是否将完整模型从内存交给 ONNX Runtime，并验证 GPU 推理的前提。实验使用隔离工作目录和原有 worker，不更改正式服务。结果不等于 Vulkan 推理已经可用。

当前状态：诊断工具已实现，真实 Wine 合成成功并捕获 3 个 ONNX 数据；Vulkan 推理尚未实现。诊断以符号链接搭建临时目录，代理原运行库，仅在运行实验时导出模型。

本机 Intel HD Graphics 610 和 Mesa Vulkan 可以枚举。三个模型分别有 210、50、277 个节点；第一个可以用系统 ONNX Runtime CPU 创建会话，后两个包含 `test.customop` 流式算子，普通 ONNX Runtime 因缺少对应定义无法加载。原始 SDK 通过自己的运行库注册所需算子。独立项目 `3rd/microsoft-tts-vulkan-test/` 已对编码器真实输入完成 GPU/CPU 对比；未接回 Wine，完整 TTS GPU 推理仍待解决自定义算子。
