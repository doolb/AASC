# 2026-12-05 PC 端自研 Vulkan 视觉推理（YOLO11 + RapidOCR）接入任务

## 任务描述
在既有 `3rd/tts-server/android-asr/vk_onnx/` 与 `src/native/gpu-inference/` 基础上，构建零 MNN、零 ONNXRuntime 依赖的自研通用 ONNX → Vulkan Compute 视觉推理引擎，直接加载原始 `.onnx` 模型为服务端提供本机 `server-gpu` 的 YOLO11（`n/s/m/l/x`）与 RapidOCR（PP-OCRv6 `det/cls/rec`）加速，并接入 `/api/vision/yolo`、`/api/vision/ocr` 与 `/api/vision/status`。

## Design 与 Spec
- 设计文档：`docs/design/desktop-vision-inference.md`
- 伪代码规范：`docs/spec/desktop-vision-inference.md`

## 受影响模块与文件
- `3rd/tts-server/android-asr/vk_onnx/vision_onnx_loader.h/.cpp`（新增）
- `3rd/tts-server/android-asr/vk_onnx/vision_vk_runtime.h/.cpp`（新增）
- `3rd/tts-server/android-asr/vk_onnx/shaders/onnx_*.comp`（新增）
- `src/native/gpu-inference/vision-worker.cpp`（新增）、`CMakeLists.txt`、`scripts/ops/prepare-gpu-inference.js`
- `src/apps/server/modules/vision/desktop-vision-executor.js`（新增）
- `src/apps/server/boot/server-app.js`
- `tests/desktop-vision-executor.test.js`（新增）

## 自测与验收用例
1. 数值对齐：在 `192.168.1.39`（Intel HD 610）对比自研 Vulkan 与 ONNX Runtime CPU 的 `yolo11n/s` 原始输出张量，余弦相似度 ≥ 0.999；
2. 端到端检测：输入真实目标图验证 YOLO11 检测框、类别名、置信度与耗时；
3. 端到端 OCR：输入真实中英文文字图验证 RapidOCR `det/cls/rec` 文本与框坐标；
4. 服务端路由与单测：验证默认优先 `server-gpu`、显式 `displayId` 定向路由、本机不可用时回退 Android 显示端、错误隔离与临时文件清理。

## 风险评估
- ONNX 不同导出器可能包含特殊属性（如 `Resize` 的 `scales` vs `sizes`、`coordinate_transformation_mode`、`Split` 的 `num_outputs` vs `split` 输入）；需通过真机 ONNX Runtime 数值对照逐一验证；
- 仅在硬 Vulkan 设备就绪时提供 `server-gpu` 能力，不引入软件 Vulkan 兜底。
