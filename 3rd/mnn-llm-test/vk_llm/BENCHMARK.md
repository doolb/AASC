# Qwen3.5-0.8B 自研 GPU 推理引擎（Vulkan Compute / OpenGL ES MRT4-FP16）实测报告

- **测试日期**：2026-12-03
- **目标模型**：`Qwen3.5-0.8B-Claude-4.6-Opus-Reasoning-Distilled-MNN`（`llm.mnn.weight` 449 MB，24 层：`18 × Gated DeltaNet + 6 × Full GQA`，187 个 Linear 全为 MNN INT4 Asymmetric Group-64，词表 248,320）
- **自研代码目录**：`3rd/mnn-llm-test/vk_llm/`（零外部推理框架依赖，独立于现有 `com.aasc.mnntest` APK）

---

## 1. 手机端：三星 SM_N9500（骁龙 835 / Adreno 540 / Android 9）

| 后端方案 | Logit 余弦相似度 (vs CPU FP32) | 精确 Token 匹配 | Prefill 64 tok | Decode 32 tok | 单 Token 延迟 | 峰值内存 (VmHWM / RSS) | 初始化与权重上传 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **自研 Vulkan Compute (`uvec4` 16×4)** | **0.999990 ~ 0.999998** | **6 / 6** | 8.55 tok/s (`7481 ms`) | **6.61 tok/s** (`4839 ms`) | **151.2 ms/tok** | 1016.9 MB / 493.3 MB | 1430 ms |
| *自研 Vulkan Compute (初版 `uint32` 64×1)* | *0.999991 ~ 0.999998* | *6 / 6* | *8.52 tok/s (`7514 ms`)* | *3.02 tok/s (`10593 ms`)* | *331.0 ms/tok* | — | *1508 ms* |
| **自研 OpenGL MRT4-FP16 (Split-K=8 + mediump)** | **0.999861 ~ 0.999967** | **6 / 6** | **13.53 tok/s** (`4730 ms`) | **4.08 ~ 4.15 tok/s** (`7838 ms`) | **241.2 ~ 244.9 ms/tok** | 1123.5 MB / 1008.5 MB | 3077 ms |
| *自研 OpenGL MRT4-FP16 (初版 FP32 ALU)* | *0.999941 ~ 0.999981* | *6 / 6* | *4.31 tok/s (`14860 ms`)* | *1.96 tok/s (`16355 ms`)* | *511.1 ms/tok* | *1123.5 MB / 1008.5 MB* | *3063 ms* |
| *参考：MNN CPU `big1` (1 大核 `cpu4`, 1T)* | — | — | 14.78 tok/s | 4.62 tok/s | 216.5 ms/tok | — | — |
| *参考：MNN CPU `big2` (2 大核 `cpu4-5`, 2T)* | — | — | 29.68 ~ 30.19 tok/s | 10.02 ~ 11.10 tok/s | 90.1 ~ 99.8 ms/tok | — | — |
| *参考：MNN CPU `big4` (4 大核 `cpu4-7`, 4T)* | — | — | 48.81 tok/s | 10.88 tok/s | 91.9 ms/tok | — | — |

### 骁龙 835 CPU 核数扩展规律与瓶颈分析（1 / 2 / 4 大核）

- **`1 大核 -> 2 大核`（线性翻倍以上）**：Prefill 从 `14.78 -> 29.68~30.19 tok/s`（**2.01×**），Decode 从 `4.62 -> 10.02~11.10 tok/s`（**2.17×**）。单个 Kryo 280 大核既吃不满 LPDDR4X 带宽，INT4 解包也受单核吞吐限制，其 Decode 甚至慢于自研 Adreno 540 Vulkan Compute（`6.61 tok/s`，快 43%）。
- **`2 大核 -> 4 大核`（Decode 撞上内存带宽墙）**：每生成一个 token 需将约 **403 MB** INT4+scale 权重（其中 `lm_head` 占 121 MB ≈ 30%）完整读取一遍且仅复用 1 次（纯 GEMV 访存受限）。2 个大核已打满 835 大核簇共享 2 MB L2 与内存总线的有效读带宽，继续增至 4 大核时 Prefill 仍可继续提升 +64.5%（计算密集，权重被 64 token 复用），但 Decode 仅微增 +8.6%（`10.02 -> 10.88 tok/s`）。
- **结论**：骁龙 835 上运行 0.8B LLM 的 CPU 最佳甜点配置为 **`2 大核`（`big2`）**——Decode 基本追平 4 大核，同时释放 2 个大核给系统 / ASR / TTS 并显著降低发热与功耗。

---

## 2. 本机 Linux：Intel Celeron 3865U + Intel HD Graphics 610 (Mesa)

| 后端方案 | Logit 余弦相似度 (vs CPU FP32) | 精确 Token 匹配 | Prefill 64 tok | Decode 32 tok | 单 Token 延迟 | 峰值内存 (VmHWM / RSS) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **自研 Vulkan Compute (v2 4-row `uint32` + subgroup，自动选核)** | **0.999991 ~ 0.999998** | **6 / 6** | **22.83 ~ 22.88 tok/s** | **15.11 ~ 15.25 tok/s** | **65.6 ~ 66.2 ms/tok** | 911.3 MB |
| **正式 `aasc-llm-worker` (v2 自动选核 + GPU Top-K，2027-01-02 回归)** | **0.9999999 ~ 1.0000000** | **6 / 6 (Top-20 20/20)** | **22.78 tok/s** | **14.51 ~ 14.75 tok/s** | **67.8 ~ 68.9 ms/tok** | 926.3 MB |
| *自研 Vulkan Compute (旧版 `v3-uvec4` 16×4，已于 2027-01-02 移除)* | *0.999991 ~ 0.999998* | *6 / 6* | *17.94 ~ 17.98 tok/s* | *5.89 ~ 6.01 tok/s* | *166.4 ~ 169.9 ms/tok* | *911.2 MB* |

---

## 2.2 Windows 桌面独显：NVIDIA P106-100（Pascal GP106, 6144 MiB GDDR5, PCIe Gen1.1 x16, Driver 536.67, 2027-01-02）

- **测试条件**：相同 `Qwen3.5-0.8B` 蒸馏模型、固定中文长问答 Prompt（42 / 75 tok）、固定 `seed=20270102`、`temperature=0.6, topK=20, topP=0.95, penalty=1.1, presence=1.0, frequency=0.15, thinking=false`、预热 1 轮后多轮实测。

| 后端 / 内核版本 | Prefill (42 / 75 tok) | Decode 64 tok (原始/分析) | Decode 128 tok (原始/分析) | 单 Token GPU 耗时拆分 (128 tok) | 输出 SHA-256 一致性 |
| :--- | :---: | :---: | :---: | :---: | :---: |
| *优化前 v222 · 旧版 `v3-uvec4`（已移除）* | *205.4 ~ 236.2 tok/s* | *4.87 tok/s (205.2 ms/tok)* | *4.93 tok/s (202.9 ms/tok)* | *PCIe Gen1.1 BAR1 未缓存回读 970 KiB/tok 卡顿* | — |
| *优化前 v222 · `v2-intel-subgroup`* | *328.4 tok/s* | *3.71 tok/s (269.4 ms/tok)* | *5.04 tok/s (198.2 ms/tok)* | *同上（BAR1 未缓存回读占 ~190 ms/tok）* | — |
| **优化后 · `v2-intel-subgroup` + GPU Top-K** | **375.9 / 401.2 tok/s** | **185.7 ~ 188.9 tok/s** | **182.4 ~ 183.6 tok/s** (`5.45 ms/tok`) | `gpu=5.19ms` (`gemv 2.16 / lmHead 0.84 / recur 1.03 / gqa 0.43 / rms 0.38 / sample 0.18`) | `4c5573461cbf` / `9394839c5a9a` |
| **优化后 · `v3-nvidia-warp`（NVIDIA 默认）** | **652.2 / 686.9 tok/s** (**1.74× vs v2**) | **230.1 ~ 231.7 tok/s** (**47× vs v222**) | **221.1 ~ 221.9 tok/s** (`4.44 ms/tok`, **+21% vs v2**) | `gpu=4.22ms` (`gemv 2.21 / lmHead 0.85 / recur 0.37 / gqa 0.28 / rms 0.16 / sample 0.18`, `readback=0.000ms`, `cpuSample=0.002ms`) | **与 v2 100% 字节一致** (`4c5573461cbf` / `9394839c5a9a`) |
| **自研 OpenGL MRT4-FP16 (Split-K=8)** | **0.999941 ~ 0.999982** | **6 / 6** | 11.79 tok/s (27tok: **23.09 tok/s**) | 1.66 ~ 1.95 tok/s | 511.9 ~ 602.9 ms/tok | 545.8 ~ 662.9 MB |
| **自研 CPU FP32 (2 线程)** | 1.000000 | 基线 | 1.57 tok/s | 1.10 tok/s | 909.1 ms/tok | — |

### 2.1 Qwen3.5 视觉编码器（`visual.mnn`，12 层 ViT + PatchMerger，63.1 MB）本机实测（2026-12-05）

- 测试输入：`416×416` → `26×26` 网格（`676` patches → `169` merged tokens，输出 `169 × 1024 = 173,056` floats）；另测 `4000×3000`（4K）原图经 GPU 双线性缩放直入 ViT（无 JPEG 重编码）。

| 后端方案 | 余弦相似度 (vs MNN CPU) | 最大绝对误差 | `416×416` 稳态耗时 | 加速比 (vs MNN Vulkan / CPU) |
| :--- | :---: | :---: | :---: | :---: |
| **自研 Vulkan ViT（32×32 共享内存分块 GEMM + 零屏障 SIMD8 FlashAttention + GPU 缩放）** | **0.99996694** | **0.041157** | **3,642 ~ 3,656 ms** | **2.66× / 3.05×** |
| *自研 Vulkan ViT（初版 1×8 GEMV + 64 线程双屏障 Attention）* | *0.9726* | *1.348* | *8,990 ms* | *1.08× / 1.24×* |
| *自研 Vulkan ViT（4×4 vec4 16 累加器，HD 610 寄存器溢出）* | *0.99996693* | *0.041208* | *4,616 ms* | *2.10× / 2.41×* |
| **官方 MNN Vulkan（当前正式 `vision-encoder.cpp`，FP32 + Session_Debug）** | 0.9999+ | — | 9,709 ms | 1.00× / 1.14× |
| **官方 MNN CPU（Celeron 3865U 2 核）** | 1.00000000 | 基线 | 11,116 ms | 0.87× / 1.00× |

- **4K 原图直缩实测**：将 `4000×3000`（48 MB RGBA）直接上传并由 `vit_resize_patchify.comp` 在 GPU 上双线性缩放到 `26×26` 网格，总耗时较 `416×416` 仅增加 **~12 ms**（零 CPU 缩放、零 JPEG 重编码）。
- **构建与复现**：
  ```bash
  bash 3rd/mnn-llm-test/vk_llm/build_vit_linux.sh
  3rd/mnn-llm-test/vk_llm/build/vk_vit_bench res/models/llm/qwen3.5-0.8b-claude-opus-distilled-mnn "" 416 416 26 26 5
  ```

---

## 3. 核心架构与工程经验总结

1. **Vulkan Compute 关键优化与 Adreno 540 兼容要点**
   - 权重按 3 个 `< 128 MB` Storage Buffer Bank 分组（Layer 0–11: `118.64 MB`、Layer 12–23: `118.64 MB`、`lm_head`: `121.25 MB`），兼容全部 Vulkan 1.1 设备；Group-64 的 `(zero_adj, scale)` 以 `packHalf2x16` 打包减半带宽。
   - 使用 `unpackUnorm4x8((u >> 4u) & 0x0F0F0F0Fu)` 与 `unpackUnorm4x8(u & 0x0F0F0F0Fu)` 进行 INT4 硬件解包。
   - **Adreno 540 驱动避坑**：
     1. 必须使用 `glslangValidator -V --target-env vulkan1.0` 生成干净的 SPIR-V 1.0；NDK 28 的 `glslc -O --target-env=vulkan1.1` 生成的 SPIR-V 1.3 优化变换会被 Android 9 Adreno 540 驱动误编译导致 GEMV 数值错误。
     2. 避免使用 `subgroupAdd(vec4)`（会触发 Qualcomm LLVM 编译器崩溃 `VK_ERROR_OUT_OF_POOL_MEMORY`），改用通用 `shared` 归约。
     3. Prefill (`L > 1`) 每 4 层分段 submit/flush，避免触发 Adreno 2 秒 GPU Watchdog (`VK_ERROR_DEVICE_LOST`)。
   - **Kernel 差异**：`uvec4` 128-bit 合并访存 + `(16, 4)` 工作组将 Adreno 540 Decode 从 `3.02 tok/s` 提升至 **`6.61 tok/s`**（2.19×）；而 Intel HD 610 上 4-row 共享 `X` 寄存器的 `uint32` + subgroup 方案表现最佳（**`15.11 tok/s`**，超 Celeron CPU 13.7×）。

2. **OpenGL ES 3.0/3.2 MRT4-FP16 关键设计**
   - 全 187 个 Linear 层均满足 `M % 16 == 0`，全部采用折叠 4 层 `TEXTURE_2D_ARRAY (GL_RGBA16F)` + 独立预绑定 MRT4 FBO，每次绘制输出 16 个通道；`lm_head (M=248,320)` 折叠为 `32 × 485 × 4`（权重 `4096 × 7760` `GL_RGBA8UI` + 缩放 `512 × 7760` `GL_RG16F`），全链路 GPU 驻留至最终 GPU Argmax（仅回读 512 字节）。
   - **Split-K=8 + `mediump` 内层点积**：解决 `L=1` 解码每层仅 64~384 fragment 导致 Adreno 540 占用率极低的问题，使 835 Prefill 提升 **3.14×**（`4.31 -> 13.53 tok/s`，**反超 Vulkan Compute FP32 的 `8.55 tok/s`**），Decode 提升 **2.12×**（`1.96 -> 4.15 tok/s`）。

---

## 4. 构建与复现命令

```bash
# Linux 本机构建与测试（Vulkan Compute & OpenGL MRT4）
bash 3rd/mnn-llm-test/vk_llm/build_linux.sh
3rd/mnn-llm-test/vk_llm/build/vk_llm_bench --vulkan --verify --prompt "你好"
3rd/mnn-llm-test/vk_llm/build/vk_llm_bench --vulkan --bench64 --max-tokens 64
EGL_PLATFORM=surfaceless 3rd/mnn-llm-test/vk_llm/build/vk_llm_bench --gles --bench64 --max-tokens 64

# Android arm64 构建与手机端测试
bash 3rd/mnn-llm-test/vk_llm/build_android.sh
adb push 3rd/mnn-llm-test/vk_llm/build_android/vk_llm_bench /data/local/tmp/aasc-mnn-token-20261203/vk_llm_bench
adb shell "/data/local/tmp/aasc-mnn-token-20261203/vk_llm_bench --model /data/local/tmp/aasc-mnn-token-20261203/model --vulkan --bench64 --max-tokens 64"
adb shell "/data/local/tmp/aasc-mnn-token-20261203/vk_llm_bench --model /data/local/tmp/aasc-mnn-token-20261203/model --gles --bench64 --max-tokens 64"
```
