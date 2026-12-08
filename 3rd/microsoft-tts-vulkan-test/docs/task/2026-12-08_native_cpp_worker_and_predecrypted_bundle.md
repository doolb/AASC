# 任务执行文档：去 Python 运行时（预解密 ONNX 模型包 + 原生 C++ 声学 Worker）

- **日期**：2026-12-08
- **状态**：已完成并通过全量宿主机验收

## 1. 任务描述

将独立 CPU TTS 的声学推理与变速层由 Python（`cpu_worker.py` + `.venv`）替换为纯原生 C++17 Worker（链接系统 `libonnxruntime.so` 1.29.0 与 `libsonic.so`），并通过一次性离线脚本预解密、预切分 ONNX 模型包至本地忽略目录 `3rd/tts-server/models/onnx-cpu/`，实现**运行时零 Python、零授权依赖**。

## 2. 受影响模块与代码

- `3rd/microsoft-tts-vulkan-test/export_onnx_cpu_bundle.py`（新增，一次性离线预解密与预切分导出）
- `3rd/microsoft-tts-vulkan-test/native_cpu_worker.cpp`、`build_native_cpu_worker.sh`（新增，纯 C++17 原生声学 worker）
- `3rd/microsoft-tts-vulkan-test/tests/test_native_cpu_worker.py`、`tests/compare_native_cpu_worker.py`（新增）
- `3rd/tts-server/tts-cpu.js`、`package.json`、`.gitignore`、`tests/tts-cpu.test.js`、`tests/tts-cpu-native.test.js`（新增）

## 3. 验证结果

- **预解密模型包与原生二进制**：`3rd/tts-server/models/onnx-cpu/` 共 103 文件 / **7.83 MiB**（含 215 KB `native_cpu_worker`），全部在 `.gitignore` 忽略目录内。
- **逐字节与 Wine 对照**：原生 C++ vs Python 两种饱和模式共 **16/16 WAV 逐字节完全一致**（float32 误差 0）；8 组 Wine SSML WAV（`win_saturate=1`）全部 **0 采样差**、相关系数 **`0.99865–1.000000`**。
- **启动与内存**：原生 C++ worker 独立就绪 **191.3 ms**；整服务启动 **0.81–0.91 s**（较 Python 1.41 s 提速 ~35%）；峰值进程树 RSS **474 MB**（较 Python 553 MB 下降 ~79 MB）。
- **全量测试**：AASC HTTP **12/12**、内置任务 **6/6**、原生 C++ worker 协议测试 **5/5**、数值内核测试 **2/2** 及 **137 次真实合成**正式服务集成回归（`.cache/service-L4bmgT`）全部通过。

## 4. 风险与说明

- 未预导出模型包或显式设置 `TTS_CPU_NATIVE_WORKER=""` 时自动回退旧 Python `cpu_worker.py`，保持完全向后兼容。
- 预解密模型与编译产物未提交 Git；若用户需要把 8.1 MB 纯模型文件提交至私库 Git，后续按用户指令调整 `.gitignore` 即可。
- Wine 继续保持默认，CPU 保持 `experimental: true`，等待用户确认切换默认。
