# 2026-12-05 PC GPU 采样器防复读与 `</think>` 标签修复

## 任务描述
修复新替换的 Qwen3.5-0.8B Heretic 模型在桌面 GPU（`aasc-llm-worker`）开启思考模式（`thinking: true`）时出现复读循环且缺少 `</think>` 结束标签的问题。

## Design 需求
- 见 [desktop-gpu-inference.md](../design/desktop-gpu-inference.md)「PC GPU 轻量采样器防复读与 `</think>` 修复（2026-12-05）」章节。

## Spec 设计
- 见 [desktop-gpu-inference.md](../spec/desktop-gpu-inference.md) 对应伪代码章节。

## 受影响的功能模块和代码
- `3rd/mnn-llm-test/vk_llm/qwen35_vk.h`
- `src/native/gpu-inference/llm-worker.cpp`
- `res/models/llm/qwen3.5-0.8b-claude-opus-distilled-mnn/config.json` 及 `.manifest.json`
- `res/models/llm/manifest.json`
- `src/apps/server/modules/model-distribution/llm-model-definitions.json`
- `src/apps/server/modules/model-distribution/offline-model-catalog.json`
- `tests/gpu-inference-runtime.test.js`、`tests/llm-local-routing.test.js`、`tests/offline-model-catalog.test.js`

## 自测用例
1. `npm run test:gpu-inference` 与 `tests/llm-local-routing.test.js` 全通过。
2. 真机 Intel HD 610 运行 `aasc-llm-worker` 测试 `thinking: true` 问答，确认完整输出 `<think>...</think>` 与最终答案且无复读死循环；同时回归 `thinking: false` 正常。

## 风险评估
- 采样器单趟扫描 248,320 个 float 仅维护 Top-K（20）候选，无全词表排序与堆内存分配，单步耗时 < 1 ms，不影响 Decode 速度。

## 预计工时
- 0.3 小时
