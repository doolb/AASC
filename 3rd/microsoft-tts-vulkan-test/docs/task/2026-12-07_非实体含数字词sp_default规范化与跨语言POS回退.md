# 2026-12-07 非实体含数字词 sp:default 规范化与跨语言 POS 回退

## 任务描述

修复高密度真实场景探针 `reference-9BjCUr`（`On Dec. 7th, 2026, Mr. O'Connor's state-of-the-art AI/ML system ran at 99.9% uptime (v2.1.0-beta).`）暴露的两处原 DLL 差异：
1. 非 NE 实体的含数字词（如 `2.`、`.0`）在原 DLL 中走 `sp:default` 规范化并赋 `attribute='sp:default'`；
2. 混语原始词中主 ZhCN 词典无候选的非汉字词（如 `/`）在原 DLL 中回退至 EnUS 跨语言 POS 映射（`/` → `80:SYM`）。

## Design 需求与 Spec 设计

- 详见 `docs/design/dll-frontend-replica.md`「非实体含数字词 `sp:default` 规范化与非汉字无候选跨语言 POS 回退」
- 详见 `docs/spec/dll-frontend-replica.md`「非实体含数字词 `sp:default` 规范化与跨语言 POS 回退伪代码」

## 受影响的功能模块和代码

- `3rd/microsoft-tts-vulkan-test/native_post_pipeline.mjs`：对 `!word.hasAttribute && containsNativeNormalizerDigit(word.text)` 调用 `normalizeNativeEntity(network, word.text, 'sp:default')`
- `3rd/microsoft-tts-vulkan-test/native_normalized_origins.mjs`：消费非实体词对应的 `sp:default` 规范化结果并投影 `attribute='sp:default'`
- `3rd/microsoft-tts-vulkan-test/native_kind_request.mjs`：混语原始词主词典无候选且不含汉字时回退 EnUS 跨语言 POS 候选

## 自测用例

1. `compare:plain-request-encoder -- .cache/reference-9BjCUr` 全链严格通过（含 `Dec. 7th`、`O'Connor's`、`state-of-the-art`、`AI/ML`、`99.9%`、`v2.1.0-beta`）。
2. 既有 188 基线、6 组英文、新探针 `reference-EfxONF` / `reference-9q0NGF`、超 1024 字符 `reference-9xoCs0` 与全量单测零回归。
3. 预计工时：0.5 小时。
