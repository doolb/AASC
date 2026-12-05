# 2026-12-05 PC GPU 动态 KV 扩容与 token 上限对齐 Android

## 任务描述
将桌面 GPU 推理引擎（`server-gpu` / `aasc-llm-worker`）的 token 预算与上下文处理策略对齐 Android 端：单次输出上限放宽至 `1 ~ 131,072`（默认 `1024`），取消 `4096` 硬上下文上限，在 `Qwen35VkRuntime` 实现按需动态 KV Cache 扩容与请求后自动回缩。

## Design 需求
- 见 [desktop-gpu-inference.md](../design/desktop-gpu-inference.md)「PC GPU 动态 KV Cache 扩容与 token 上限对齐 Android（2026-12-05）」章节。

## Spec 设计
- 见 [desktop-gpu-inference.md](../spec/desktop-gpu-inference.md) 对应伪代码章节。

## 受影响的功能模块和代码
- `3rd/mnn-llm-test/vk_llm/qwen35_vk.h`
- `3rd/mnn-llm-test/vk_llm/qwen35_vk.cpp`
- `src/native/gpu-inference/llm-worker.cpp`
- `src/apps/server/modules/llm/desktop-llm-executor.js`
- `tests/gpu-inference-runtime.test.js`

## 自测用例
1. `npm run test:gpu-inference` 全通过（含 `max_tokens: 131072`、`default 1024` 及动态 KV 扩容源码契约测试）。
2. 真机 Intel HD 610 实测：
   - 传入 `max_tokens: 131072` 的短问答：验证不预分配大显存、正常输出。
   - 传入超 4096 tokens（~4300 tokens）长上下文问答：验证 KV Cache 动态扩容至 8192 后正确生成，且下一次短请求自动回缩至 4096。

## 兼容性测试
- 不修改任何 Vulkan shader，保留 `v2-intel-subgroup` 与 `v3-uvec4` 选核与多模态图文路径。
- `vk_llm_bench` 独立 CLI 继续编译通过且行为不变。

## 性能测试
- 短上下文（≤ 4096）保持 96 MB KV Cache，0 额外内存与速度开销；超 4096 扩容仅在跨越 2 倍边界时触发一次 GPU 内部 6 层 `vkCmdCopyBuffer`。

## 风险评估
- 扩容时必须先完成新 buffer 分配与旧数据迁移，再销毁旧 buffer 并更新描述符集；若分配失败立即释放新 buffer 并保留旧 buffer，避免 worker 处于半损坏状态。

## 预计工时
- 0.5 小时

## 实际验收结果（2026-12-05）
- 构建：`npm run prepare:gpu-inference`（`src/native/gpu-inference/runtime/linux-x64` 更新）与 `bash 3rd/mnn-llm-test/vk_llm/build_linux.sh`（`vk_llm_bench` 375K）均一次通过。
- 单测：`npm run test:gpu-inference` 28/28 全部通过。
- 真机 Intel HD Graphics 610 实测：
  - 短对话传 `maxTokens: 131072`：`1+1=2`（`prompt_tokens: 23`，Prefill 1062 ms / Decode 331 ms）。
  - 4223-token 长上下文（跨越 4096 触发动态扩容）：`2+3等于**5**。`（`total_tokens: 4230`，Decode 851 ms）。
  - 长上下文后紧接短对话：`3 + 4 = 7`（Prefill 1060 ms / Decode 453 ms），状态重置正常。

