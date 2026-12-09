# 任务执行文档：全自研零外部依赖纯 C++17 声学引擎（PC x86-64 + Android ARM64）

- **日期**：2026-12-09
- **状态**：已完成并通过全量回归与真机架构编译验证

## 1. 任务描述

彻底移除独立 CPU TTS 声学引擎对 `libonnxruntime.so` 与 `libsonic.so` 的外部库依赖，使用纯 C++17 标准库完整实现 Encoder（含参数化 Windows 16 位饱和量化乘加与精确 MLAS 多项式门激活）、StreamingDecoder、Vocoder 与内联 Sonic 变速，支持 x86-64（SSSE3/SSE2）、ARM64（NEON）与标量回退，为后续接入 Android NDK 做好准备。

## 2. 受影响模块与代码

- `3rd/microsoft-tts-vulkan-test/export_pure_cpp_weights.py`（新增，从已预解密模型导出单一 `weights.bin` + `manifest.json`）
- `3rd/microsoft-tts-vulkan-test/aasc_tts_engine.hpp`、`aasc_tts_worker.cpp`、`build_aasc_tts_worker.sh`（新增，纯 C++17 零第三方库依赖）
- `3rd/tts-server/tts-cpu.js`（优先启动 `models/pure-cpp/aasc_tts_worker`，未就绪时回退 ORT `native_cpu_worker` / Python）
- `3rd/tts-server/.gitignore`、`3rd/tts-server/tests/tts-cpu-native.test.js`、`3rd/tts-server/tests/tts-cpu.integration.js`

## 3. 验证结果

- **零外部库依赖**：`ldd` 仅依赖系统 `libc / libstdc++ / libm / libgcc_s`（无 `libonnxruntime`、无 `libsonic`）；通过 Android ARM64 NDK 交叉编译验证与标量回退编译验证。
- **体积与启动**：`weights.bin` **5.08 MiB**（5,330,800 字节），`aasc_tts_worker` **350 KB**（358,984 字节）；独立启动 **49.1 ms**（比 ORT 303.5 ms 快 6.2 倍）。
- **精度与对齐**：8 组 Wine SSML WAV 与 3 组短/中/长真实 WAV 全部 **0 采样差**；内联纯 C++ Sonic 与 `libsonic` **68/68 字节一致**；27,324 项整数核自检通过。
- **性能与内存**：纯声学短/中/长句 **388.8 / 1408.8 / 4067.4 ms**（快于 ORT 444.4 / 1648.0 / 4530.5 ms）；HTTP 端到端热态短句 **346–414 ms**（较 Wine 快 ~45%），峰值 RSS 降至 **432 MB**（较 Python 553 MB 下降 121 MB）。
- **全量服务测试**：AASC HTTP **12/12**、内置任务 **6/6**、原生协议 **5/5** 及 138 次真实合成集成回归全部通过。
