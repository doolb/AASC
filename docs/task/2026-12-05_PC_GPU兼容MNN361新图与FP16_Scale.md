# 2026-12-05 PC GPU 兼容 MNN 3.6.1 新图与 FP16/FP32 Scale

## 任务描述
修复桌面自研 Vulkan Qwen3.5 推理引擎（`aasc-llm-worker` / `3rd/mnn-llm-test/vk_llm`）加载 MNN 3.6.1（`d407447`）新导出模型时的兼容性问题，使其既可无退化加载原工程旧图 FP32 scale 模型（`qwen3.5-0.8b-claude-opus-distilled-mnn`），也能正确加载并推理新导出的 MNN 3.6.1 模型（`qwen35-0.8b-claude-heretic-mnn`，FP32 scale，同时兼容 FP16 scale 与 `tokenizer.mtok`）。

## Design 需求
- 见 [desktop-gpu-inference.md](../design/desktop-gpu-inference.md)「PC GPU 兼容 MNN 3.6.1 新图结构与 FP16/FP32 Scale（2026-12-05）」章节。
- 保留当前已导出的 FP32 scale 模型 `res/models/llm/qwen35-0.8b-claude-heretic-mnn/`，不重新导出模型权重。

## Spec 设计
- 见 [desktop-gpu-inference.md](../spec/desktop-gpu-inference.md) 对应伪代码章节。

## 受影响的功能模块和代码
- `3rd/mnn-llm-test/vk_llm/qwen35_loader.h`
- `3rd/mnn-llm-test/vk_llm/qwen35_loader.cpp`
- `3rd/mnn-llm-test/vk_llm/qwen35_vk.cpp`
- `3rd/mnn-llm-test/vk_llm/qwen35_cpu.cpp`
- `3rd/mnn-llm-test/vk_llm/qwen35_gles.cpp`
- `src/native/gpu-inference/llm-worker.cpp`
- `tests/gpu-inference-runtime.test.js`（源码契约回归）

## 自测用例
1. `npm run test:gpu-inference` 全部通过（含新增 MNN 3.6.1 `FusedRoPE` / `q_gate_proj` / FP16 scale / tokenizer 回退契约用例）。
2. 正式 `aasc-llm-worker`（Intel HD 610 Vulkan `v2-intel-subgroup`）加载新模型 `res/models/llm/qwen35-0.8b-claude-heretic-mnn/config.json`，分别以 `thinking: false` 与 `thinking: true` 提问 `1+1等于几？只回答一个数字。`，输出准确且无乱码。
3. 正式 `aasc-llm-worker` 回归加载旧模型 `res/models/llm/qwen3.5-0.8b-claude-opus-distilled-mnn/config.json`，验证 `1+1等于几？只回答一个数字。` 输出正常无退化。

## 兼容性测试
- 旧图 + FP32 scale + `tokenizer.txt`（`qwen3.5-0.8b-claude-opus-distilled-mnn`）。
- MNN 3.6.1 新图（`FusedRoPE` + `q_proj/q_gate_proj` 拆分）+ FP32 scale + `tokenizer.mtok`（`qwen35-0.8b-claude-heretic-mnn`）。
- 加载器同步兼容 FP16 scale（4 字节/group）与 `tokenizer.txt`/`tokenizer.mtok` 互退。

## 性能测试
- 交错合并在 `Qwen35Model::load()` 阶段完成，推理期 0 额外 GPU dispatch、0 shader 变更，确认新旧模型在 Intel HD 610 上 Decode 速度保持同等水平（~14–16 tok/s）。

## 风险评估
- 交错拼接 `q_proj` + `q_gate_proj` 时必须保证 8 个 head 中每 256 行 Q 接 256 行 Gate，行字节与 group alpha 步长对齐，避免错位导致输出异常；通过真实问答与旧模型对照直接验收。
- `fused_qg_storage_` 仅占用 6 层 × (2 MB Q4 + 0.5 MB alpha) ≈ 15 MB 宿主机内存，上传 GPU 后 `Qwen35Model` 生命周期内指针保持稳定，无悬空风险。

## 预计工时
- 0.5 小时

## 实际验收结果（2026-12-05）
- 构建：`npm run prepare:gpu-inference`（`src/native/gpu-inference/runtime/linux-x64` 更新）与 `bash 3rd/mnn-llm-test/vk_llm/build_linux.sh`（`vk_llm_bench` 371K）均一次编译通过。
- 单测：`npm run test:gpu-inference` 27/27 全部通过。
- 真机 Intel HD Graphics 610（`qwen-vulkan+vision-vulkan` / `v2-intel-subgroup`）实测：
  - 新模型 `res/models/llm/qwen35-0.8b-claude-heretic-mnn/`（MNN 3.6.1 新图 + FP32 scale + `tokenizer.mtok`）：`thinking: false` 数学题 `1+1=2`（Prefill 1059ms / Decode 340ms / 14.72 tok/s）、`thinking: true` 思维链正常（14.85 tok/s）、中文问答正常（46 tokens / 14.79 tok/s）。
  - 旧模型 `res/models/llm/qwen3.5-0.8b-claude-opus-distilled-mnn/`（旧图 + FP32 scale + `tokenizer.txt`）：数学题 `1+1=2`（Prefill 1059ms / Decode 331ms / 15.13 tok/s），兼容无退化。

