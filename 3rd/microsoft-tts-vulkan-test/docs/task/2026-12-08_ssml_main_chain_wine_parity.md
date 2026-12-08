# 任务执行文档：SSML 主链打通与 Wine 真实 SSML 对照验收

- **日期**：2026-12-08
- **状态**：已完成并通过全量回归与 Wine 真实 SSML 8/8 对照

## 1. 任务描述

将已独立实现的 `native_ssml_parser.mjs` 与 `native_ssml_prosody.mjs` 接入独立 CPU TTS 主链，支持共享工作线程 `prepareSsml` 与 HTTP `POST /api/tts` 的显式 `ssml` 字段（与 `text` 互斥、保留原 plain 契约），并采集真实 Wine SSML 参考完成逐段编码器对照验收。

## 2. 受影响模块与代码

- `3rd/microsoft-tts-vulkan-test/build_sentence_reference_worker.cjs`、`capture-reference.js`（新增离线隔离 `--raw-ssml` 采集模式，不改生产 `worker_tts_windows.cpp`）
- `3rd/microsoft-tts-vulkan-test/native_ssml_request_encoder.mjs`、`native_ssml_context.mjs`（新增）
- `3rd/microsoft-tts-vulkan-test/native_default_prosody.mjs`、`native_kind_request.mjs`、`native_mixed_context_encoder.mjs`
- `3rd/microsoft-tts-vulkan-test/native_han_frontend_worker.mjs`、`native_han_frontend_client.mjs`、`text_frontend.mjs`
- `3rd/tts-server/tts-cpu.js`、`3rd/tts-server/tests/tts-cpu.test.js`
- `3rd/microsoft-tts-vulkan-test/tests/test_native_ssml_request_encoder.mjs`（新增）

## 3. 验证结果

- **Wine 真实 SSML 对照（`.cache/ssml-refs-manifest.json`）**：8/8 组、11/11 段（`break-strengths`、`break-time`、`p-s-segments`、`prosody-rate`、`style-default`、`style-cheerful`、`say-as-chars`、`mixed-ssml`）音素 ID 与速度张量 100% 一致。
- **单元测试**：Python **45/45**、Node **498/498**、AASC HTTP **11/11**、内置任务 **6/6** 全部通过。
- **Wine 既有前端回归**：188 基线 **188/188**、6 组英文 **6/6**、5 组首停顿 **5/5** 全部通过。
- **真实 HTTP `/api/tts` SSML 合成冒烟**：`{ ssml, speed: 0 }` 返回有效 24kHz WAV（153,046 字节 / 3.188s）；`{ text: '<speak>你好</speak>' }` 保持返回 422。

## 4. 风险评估

- 无破坏性变更：`text` 字段路径与 plain 规则 100% 保持原行为；SSML 仅通过显式 `ssml` 字段触发。
- Wine 继续作为生产默认引擎，CPU 保持 `experimental: true`。
