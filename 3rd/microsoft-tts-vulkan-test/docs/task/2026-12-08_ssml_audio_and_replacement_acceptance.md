# 任务执行文档：SSML 音频层补齐与最终替换验收（CPU vs Wine）

- **日期**：2026-12-08
- **状态**：已完成并通过全量验收（等待用户确认是否切换 `tts.server` 默认引擎为 CPU）

## 1. 任务描述

1. **SSML 音频层静音插入与段级语速联动**：将 `<break strength/time>` 静音位置（基于编码器第 2 输出 `durations` 精确帧边界）与 `<prosody rate>` 段级倍率透传至 `cpu_engine.py`、`native_rate.py`、`cpu_worker.py` 及 `tts-cpu.js`，并对齐原 DLL Sonic 前 PCM 截断转换与段首尾 300 采样清零。
2. **最终替换验收**：执行同机 CPU vs Wine 基准（`npm run benchmark:tts-cpu`）、8 组 SSML + 10 组高密度多场景真实 WAV 逐采样与波形相关度对照、全量单测与 137 次真实合成服务回归。

## 2. 受影响模块与代码

- `3rd/microsoft-tts-vulkan-test/cpu_engine.py`、`native_rate.py`、`cpu_worker.py`
- `3rd/microsoft-tts-vulkan-test/native_mixed_context_encoder.mjs`、`native_ssml_request_encoder.mjs`、`native_han_frontend_worker.mjs`、`native_han_frontend_client.mjs`、`text_frontend.mjs`
- `3rd/tts-server/tts-cpu.js`、`3rd/tts-server/tests/tts-cpu.test.js`
- `3rd/microsoft-tts-vulkan-test/tests/test_ssml_audio.py`（新增）、`tests/test_native_ssml_request_encoder.mjs`

## 3. 验收结果汇总

- **全量单元测试**：Python **50/50**、Node **499/499**、AASC HTTP **12/12**、内置任务 **6/6** 全部通过。
- **8 组真实 Wine SSML WAV 对照**：**8/8 全部 `0` 采样差**，波形相关系数 **`0.99865–0.9999999998`**（含 `break-strengths` 159900、`break-time` 81000、`prosody-rate` 30232、`mixed-ssml` 121200 等）。
- **10 组多场景高密度真实文本 WAV 对照（最长达 29.125s / 699,000 采样）**：**10/10 全部 `0` 采样差**，波形相关系数 **`0.9772–0.99999997`**。
- **同机 CPU（`win_saturate=True`）vs Wine 基准（`npm run benchmark:tts-cpu`）**：
  - 服务就绪：CPU **1.41s** vs Wine **12.14s**（**快 8.6 倍**）
  - 2.7875s 音频热态：CPU **416–480ms（均 454ms）** vs Wine **646–692ms（均 666ms）**（**快 32%**）
  - 2.6375s 音频热态：CPU **399–415ms（均 406ms）** vs Wine **625–732ms（均 662ms）**（**快 39%**）
- **正式服务集成（`npm run test:tts-cpu:real`）**：**137 次真实合成**（`.cache/service-bYwioy`，含全 21 档语速、12 并发 5.51s、6 英文并发 2.33s、74.5s 长音频 11.24s、活跃断连/强杀自愈与原客户端）全部通过。

## 4. 风险与切换建议

- 独立 CPU 引擎在精度（8/8 SSML 与 10/10 多场景 WAV 均 0 采样差）、启动速度（快 8.6 倍）和热态合成延迟（快 32%–39%）上已全面达到替换 Wine 的条件；当前保持 Wine 默认、CPU `experimental: true`，待用户明确确认后可切换默认并保留 `engine: 'wine'` 回退。
