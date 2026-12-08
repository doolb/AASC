# 任务执行文档：参数化 Windows 16 位饱和量化乘加、SSML 韵律桥接与全 BMP 折叠 / FCS 剩余属性补齐

- **日期**：2026-12-08
- **状态**：已完成并通过全量回归验收

## 1. 任务描述与授权变更

按用户新授权，使用本地 Codex（`gpt-6.1-sol` / `high` 推理档）并行完成原 Wine DLL 剩余三块未还原项，并将此前排除的 Windows 16 位饱和量化乘加改为可参数控制且默认开启以还原原版声学输出：
1. **参数化 Windows 16 位饱和量化乘加（`win_sat_encoder.py`）**：通过 `CpuEngine(..., win_saturate=None)` 与 `TTS_CPU_WIN_SATURATE` 控制，默认开启（`True`），还原 `am_v5_encoder.bin` 中 `DynamicQuantizeLSTM` / int8 权重 `MatMulInteger` 的逐对 int16 饱和语义。
2. **SSML / XML 解析与 `0dcd40`/`0ddcc8`/`0fb704` 韵律桥接**：新增 `native_ssml_parser.mjs` 与 `native_ssml_prosody.mjs`。
3. **冷门前端补齐**：全 65,535 非零 BMP 码元 `0x053f30` 词典折叠（补齐全部 71 处差异）与 `0x18019b720` 剩余 FCS 属性 `9, 14–16, 21–24`。

## 2. 受影响模块与代码

- `3rd/microsoft-tts-vulkan-test/win_sat_encoder.py`（新增）
- `3rd/microsoft-tts-vulkan-test/cpu_engine.py`、`cpu_worker.py`
- `3rd/microsoft-tts-vulkan-test/tests/test_win_sat_encoder.py`（新增）
- `3rd/microsoft-tts-vulkan-test/native_ssml_parser.mjs`、`native_ssml_prosody.mjs`、`tests/test_native_ssml.mjs`（新增）
- `3rd/microsoft-tts-vulkan-test/native_lexicon.mjs`、`native_pronunciation_rules.mjs`、`tests/test_native_pronunciation_rules.mjs`、`tests/test_native_lexicon_bmp_fold.mjs`（新增）
- `3rd/tts-server/tts-cpu.js`（新增 `winSaturate` 运行参数与状态透传）

## 3. 自测、兼容性与性能验证

- **Python 单测**：**45/45** 通过（原 32）；8 个 Wine 缓存编码器样本最大绝对误差 **`2.38418579e-7`**，时长差异 **`0`**，单次编码器推理 **19.5–130.4 ms**。
- **Node 单测**：**483/483** 通过（原 459，含 15 项 SSML 与 4 项全 BMP 折叠及 FCS 9/14–16/21–24 用例）。
- **Wine 前端严格对照**：188 基线 **188/188**、6 组英文 **6/6**、5 组首停顿 **5/5** 全部通过。
- **全语速 `-10..10`（21 档）端到端对比（`.cache/rate-e2e-UitFES`）**：开启 `win_saturate=True` 后两段原声采样数与 Wine 完全一致（`[63300, 75000]`，消除此前 `+300` 采样 / `+1` 帧偏差）；`speed=0` 采样差 `0`、波形相关系数 **`1.000000`**、平均绝对 PCM 误差 **`0.68`**；`speed=-5`、`speed=+10` 同样 `0` 采样差；全 21 档相对时长差由 `+0.09%..+0.26%` 收敛至 **`-0.062%..+0.033%`**。
- **AASC 服务与正式模型集成**：HTTP **10/10**、内置任务 **6/6**、`npm run test:tts-cpu:real` **137 次真实合成**（`.cache/service-PCxeI5`，含 12 并发 4.78s、6 英文并发 2.39s、74.5s 长文 11.39s、断连/强杀恢复与原客户端）全部通过。

## 4. 风险评估

- 开启 `win_saturate=True` 后模型初始化耗时由 ~158ms 增至 ~385ms，两段总合成耗时由 ~548ms 增至 ~813ms，但在 137 次真实服务并发压力下仍稳定通过且完全消除编码器时长帧偏差；需要更高吞吐时可通过 `TTS_CPU_WIN_SATURATE=0` 关闭。
- `native_ssml_parser.mjs` 与 `native_ssml_prosody.mjs` 暂作为独立模块完成单测验证，HTTP `/api/tts` 入口继续维持 plain 文本契约（拒绝 `<speak>` 以兼容既有服务单测），待后续用户明确需要 SSML HTTP 入口时再统一接入。
- Wine 继续保持生产默认，CPU 保持 `experimental: true`。
