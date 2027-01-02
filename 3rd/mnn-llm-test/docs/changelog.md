### 正式GPU集成共享内核

- ✅ [2027-01-02] 移除旧版 Adreno 540 `v3-uvec4` 着色器（`llm_q4_gemv.comp` / `llm_q4_gemm.comp`），保留 `v2-intel-subgroup`，新增 NVIDIA 专用 `v3-nvidia-warp`（Pascal 32-lane Warp 紧凑寄存器 GEMV、32×16×32 Shared Memory 2D 分块 Q4 GEMM、单次写回 DeltaNet Recurrence、2-Warp GQA、向量化 Warp RMSNorm/QK-RoPE），并实现 `DEVICE_LOCAL` logits + GPU Penalty + 三阶段 GPU Top-K（`HOST_CACHED` 回读 ≤1 KiB）与 Vulkan Timestamp Query 详细性能分析。
  - Intel HD 610 回归：`v2-intel-subgroup` vs CPU FP32 `logit cos = 0.9999999~1.0000000`，6/6 token 匹配，GPU Penalty+Top-20 与 CPU `20/20` 精确一致；64 Prefill `22.78 tok/s`、Decode `14.51~14.75 tok/s`。
  - Windows NVIDIA P106-100（PCIe Gen1.1 x16）实机：`v3-nvidia-warp` Prefill `652~687 tok/s`（1.74× vs v2）、Decode `230.1~231.7 tok/s`（64 tok）/ `221.1~221.9 tok/s`（128 tok，较 v222 `4.87 tok/s` 提速 ~46×，较 v2 +21%~24%），输出与 v2 100% SHA-256 字节一致。

- ✅ [2026-12-05] `Qwen35VkRuntime`（`qwen35_vk.h/.cpp`）新增动态按需 KV Cache 扩容（`ensure_kv_capacity`，按 2 倍增长至理论上限 262,144，Decode 跨边界时 6 层 GPU `vkCmdCopyBuffer` 无损迁移并更新描述符集）与 `reset_state()` 自动回缩至基础容量，零 shader 改动；Intel HD 610 实测 4223-token 长上下文动态扩容正常通过。

- ✅ [2026-12-05] 扩展 `vk_llm`（`qwen35_loader.h/.cpp`、`qwen35_vk.cpp`、`qwen35_cpu.cpp`、`qwen35_gles.cpp`）兼容 MNN 3.6.1 新图结构（`FusedRoPE` 内联 `q_norm`/`k_norm` 与拆分 `q_proj`+`q_gate_proj` 交错合并）及 FP16/FP32 scale 读取，零 shader 改动。
  - `build_linux.sh` 编出 `vk_llm_bench`（371K）无误；正式 `aasc-llm-worker` 在 Intel HD 610（`v2-intel-subgroup`）实测新模型 `qwen35-0.8b-claude-heretic-mnn`（FP32 scale）Decode `14.72~14.85 tok/s` 输出正常，旧模型 `qwen3.5-0.8b-claude-opus-distilled-mnn` 回归 `15.13 tok/s` 无退化。

- ✅ [2026-12-03] 扩展vk_llm的外部embedding、模型位置角度与可选deepstack输入，原CLI默认文本调用保持；当前固定Qwen3.5无deepstack，不启用该可选分支。
  - 修改qwen35_vk.cpp/.h、llm_qk_rope.comp，新增llm_deepstack.comp并纳入Linux构建。位置数据复用既有缓冲，保持旧Adreno SSBO限制。
  - 独立APK的CMake显式关闭正式GPU音频编译；共享JNI固定CPU语言/视觉并提供实际配置查询。Node测试6/6通过，主工程正式GPU文本/图片验收通过；原CLI回归结果见主工程本轮task。

### 独立 MNN 测试 APK

- ✅ [2026-12-03] 完成独立Qwen3.5 0.8B蒸馏版Android测试APK，包名com.aasc.mnntest，支持文本/图片、本地核数配置、流式生成/停止/释放和进程内存/阶段耗时统计。本版固定开启思考，关闭模式按用户明确要求留到后续；没有网页版。
  - 新增`3rd/mnn-llm-test`工程及固定9文件模型清单；复用三个主工程Kotlin文件与正式CMake/JNI，本地测试JNI负责无会话时清池、直接绑定并核对实际参与的MNN worker。可信模型文件内置且逐文件SHA校验，APK/模型/中间产物不提交Git。
  - `package.json`新增`build:apk:mnn-test`和`test:mnn-test`。Node6/6、JVM8/8通过，APK包名/arm64-v8a/签名/包内9文件摘要验证通过。2大、4大、1大1小、1小的线程数/亲和性及原生生成、图片链路、取消/再运行已验收；该原生流程记录不作为关闭思考或总体准确率证明。
  - 最终APK版本1.0.0/code1，产物`3rd/mnn-llm-test/output/aasc-mnn-qwen35-test.apk`，544,890,120字节（519.65MiB），SHA-256 `bedc28901fe15f9e27bbc81f8d0e2bb943b21191948088e97180467ab2fff6bd`；构建HEAD92857b21、gitDirty=true。
  - ADB192.168.1.6:5555独立安装，最终base.apk摘要与本地一致，显示屏2启动。最终包通过真实界面默认开启思考、16token短生成、CPU/内存/耗时显示及释放按钮验收：模型准备 51ms · 最近加载 1314ms；首可见输出 2213ms · 本次生成 6023ms；本进程PSS 628.7 MiB · native heap 158.6 MiB；工作线程允许CPU 4-5。这是单次短样本，不是性能均值/峰值或准确率。
  - 对应design/spec/task/usage/self-test同步，完成的APK事项从todo移除；仅保留明确延后的关闭模式。生产Android源码未修改，Offline出包状态保持原值。

### 方案阶段记录

### 独立 MNN 测试工程

- ✅ [2026-12-03] 完成Qwen3.5 0.8B蒸馏版独立测试APK的代码依赖、模型文件和构建入口核查，并写入design/spec/task草案。
  - 方案待用户确认，代码、package.json及APK尚未生成或修改；默认直接引用现有MNN引擎/JNI，内置固定9份模型文件。

### Token速度观察

- ✅ [2026-12-03] 按用户指示结束本轮token测速，结束本轮测速进程并恢复显示屏2测试界面。
  - 复用既有MNN原生工具和相同模型/运行库；已有自然提示词预跑原生计数为32token、decode约10.67tok/s。该值是原生引擎单次观察，不是APK端到端吞吐或长稳结论。日志保留在tmp/mnn-token-speed-20261203；不新增继续测速事项。

### 自研 GPU 推理实验（Vulkan Compute / OpenGL ES MRT4-FP16）

- ✅ [2026-12-04] 恢复原始 Vulkan Compute v2 着色器（`llm_q4_gemv_v2.comp` 与 `llm_q4_gemm_v2.comp`）并与 v3 共存，按 Intel 设备与 Vulkan Compute Subgroup 能力自动切换、支持 `AASC_LLM_KERNEL=v2|v3|auto` 覆盖，并接入正式服务端 `aasc-llm-worker`。
  - 本机 Intel HD 610 独立 CLI 复测 `logit cos = 0.9999905 ~ 0.9999976`（6/6 匹配），Prefill `22.83 tok/s`、Decode `15.25 tok/s`；正式 `aasc-llm-worker` 64-token 同输入 A/B 实测 v2 Decode `15.50 tok/s` vs v3 `6.01 tok/s`（2.58×），多模态图文 Decode `14.33~14.80 tok/s`。

- ✅ [2026-12-03] 在 `3rd/mnn-llm-test/vk_llm/` 下实现零依赖的 Qwen3.5-0.8B（18 层 Gated DeltaNet + 6 层 Full GQA + INT4 Group-64 + 248,320 词表）自研 Vulkan Compute 与 OpenGL ES 3.2 MRT4-FP16 推理引擎（不修改原测试 APK 源码），完成 SM_N9500（骁龙 835 / Adreno 540）与本机 Linux（Intel HD Graphics 610）实测并归档至 `3rd/mnn-llm-test/vk_llm/BENCHMARK.md`。
  - 精度验证（vs CPU FP32）：骁龙 835 Vulkan Compute `logit cos = 0.999990 ~ 0.999998`（6/6 精确匹配）、OpenGL MRT4-FP16 `logit cos = 0.999861 ~ 0.999967`（6/6 精确匹配）；Intel HD 610 双后端均 6/6 精确匹配。
  - 64 Prefill + 32 Decode 实测：骁龙 835 上 Vulkan Compute (`uvec4`) 达 Prefill `8.55 tok/s` / Decode `6.61 tok/s`（`151.2 ms/tok`，VmHWM `1016.9 MB`），OpenGL MRT4-FP16（Split-K=8 + `mediump`）达 Prefill `13.53 tok/s` / Decode `4.08~4.15 tok/s`（`241.2 ms/tok`，VmHWM `1123.5 MB`）；本机 Linux Intel HD 610 上 Vulkan Compute 最高达 Prefill `22.88 tok/s` / Decode `15.11 tok/s`（较 Celeron 3865U CPU 提速 13.7×）。
  - 同步补测 835 MNN CPU 核数扩展：`big1`（1 大核 `14.78 / 4.62 tok/s`）-> `big2`（2 大核 `29.68~30.19 / 10.02~11.10 tok/s`，Prefill 2.01× / Decode 2.17×）-> `big4`（4 大核 `48.81 / 10.88 tok/s`，Prefill +64.5% 但 Decode 因 403 MB/token 权重带宽墙仅 +8.6%），确认 `2 大核` 为 835 甜点档，且自研 Vulkan Compute Decode（`6.61 tok/s`）快于单大核 +43%。

### Qwen Vulkan

- ✅ [2027-01-01] qwen-device.h、qwen-weights.h 统一图文选卡及跨平台只读映射。Windows x64 交叉构建、Linux 原生构建及模拟多卡排序通过，未重打测试 APK。
