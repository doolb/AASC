# 2027-01-02 NVIDIA 桌面 LLM v3-nvidia-warp 内核优化、详细性能分析与一键性能测试

## 任务描述

优化 AASC Windows/Linux 桌面服务端本地 Qwen3.5-0.8B 蒸馏模型的 NVIDIA GPU（主测设备：Windows NVIDIA P106-100，6144 MiB GDDR5，Pascal GP106，PCIe Gen1.1 x16）Vulkan Compute 推理性能，解决当前约 3.6 tok/s 的严重性能瓶颈，同时保留 Intel HD 610 的 `v2-intel-subgroup` 性能与精度，彻底移除旧 Adreno 540 专用的 `v3-uvec4` 内核，新增 NVIDIA 专用 `v3-nvidia-warp` 内核、Vulkan Timestamp Query 详细性能分析、控制端内核选择/分析开关与一键对比性能测试功能。本次完全不修改 Android 原生代码或重新打包 APK。

## 实机硬件基线与瓶颈定位

- **测试机硬件（P106-100）**：Xeon E3-1275 v3 (4C/8T)、NVIDIA P106-100 (Driver 536.67, Vulkan 1.3.242, PCIe Gen1.1 x16, subgroupSize=32, maxComputeSharedMemorySize=48 KiB, timestampPeriod=1 ns)。
- **关键瓶颈**：
  1. `buf_logits_`（248,320 × 4B ≈ 970 KiB）原通过 `mk_host` 请求 `pref = DEVICE_LOCAL` 落入 `memoryTypes[10]`（214 MiB BAR1 未缓存 WC 显存），且 `llm-worker.cpp` 每 token 丢弃 GPU Argmax 并在 CPU 循环逐 float 读 248,320 次 BAR1 内存 + 248,320 次 `unordered_map::find`，在 PCIe Gen1.1 上造成百毫秒级单 token 阻塞。
  2. NVIDIA 在 `auto` 模式下原回退至为 Adreno 540 设计的旧 `v3-uvec4` 内核；而 `v2-intel-subgroup` 在 Pascal 上存在单 Warp/WG（50% Occupancy 上限）和每 Group-64 重复 8 次 `Wzs` 解包开销。
  3. `llm_deltanet_recur.comp`（18 层）对 RNN 状态 `S` 执行双遍全局读写、`llm_gqa_attn.comp` 内循环每 token 6 次 `barrier()`、Prefill 每 4 层强制 flush（Adreno Watchdog 遗留）。

## Design 需求与 Spec 设计

详见：
- [desktop-gpu-inference.md](../design/desktop-gpu-inference.md) 与 [spec/desktop-gpu-inference.md](../spec/desktop-gpu-inference.md)
- [server-llm-media-search.md](../design/server-llm-media-search.md) 与 [spec/server-llm-media-search.md](../spec/server-llm-media-search.md)

## 受影响的功能模块与代码

1. **原生 Vulkan 引擎与着色器**：
   - 删除：`3rd/mnn-llm-test/vk_llm/shaders/llm_q4_gemv.comp`、`llm_q4_gemm.comp`
   - 新增：`llm_q4_gemv_v3_nv.comp`、`llm_q4_gemm_v3_nv.comp`、`llm_deltanet_recur_v3_nv.comp`、`llm_gqa_attn_v3_nv.comp`、`llm_rmsnorm_v3_nv.comp`、`llm_qk_rope_v3_nv.comp`、`llm_logit_penalty.comp`、`llm_topk.comp`
   - 修改：`3rd/mnn-llm-test/vk_llm/qwen35_vk.h`、`qwen35_vk.cpp`、`vk_llm_main.cpp`、`build_linux.sh`、`src/native/gpu-inference/llm-worker.cpp`、`windows-llm.cmake`
2. **构建与运行时清单**：
   - `scripts/ops/prepare-gpu-inference.js`
3. **服务端配置、路由与一键性能测试**：
   - `src/external/gpu/desktop-gpu-client.js`
   - `src/apps/server/modules/llm/desktop-llm-executor.js`
   - `src/apps/server/modules/llm/llm-router.js`
   - `src/apps/server/modules/llm/server-llm-benchmark.js`（新增）
   - `src/apps/server/modules/config/config-app-service.js`
   - `src/apps/server/modules/config/server-llm-config.js`
   - `src/apps/server/boot/server-app.js`
4. **控制端设置界面**：
   - `src/apps/web-mediacenter/ui/public/upload.html`
   - `src/apps/web-mediacenter/ui/public/js/server-llm-settings.js`
   - `src/apps/web-mediacenter/ui/public/js/websocket.js`

## 自测用例、兼容性与性能测试计划

1. **数值正确性**：Linux `vk_llm_bench --verify` 对比 CPU FP32 vs GPU（`v2-intel-subgroup` 与 `v3-nvidia-warp`），校验 `logit cos > 0.9999` 与 6/6 token 精确匹配；验证 GPU Penalty+TopK 与原 CPU 采样器在相同 seed 下完全一致。
2. **Linux Intel HD 610 回归**：确认 `auto` 选中 `v2-intel-subgroup`、64+32 速度维持 ~15 tok/s、`npm run test:gpu-inference:host -- --llm-only` 全部图文/多图/WebP 用例通过。
3. **单元测试与服务回归**：`npm run test:gpu-inference`、`npm run test:server-llm-control`、`npm run test:chat-streaming` 与新增 `tests/server-llm-benchmark.test.js` 全通过。
4. **Windows P106-100 实机性能测试**：记录优化前旧 `v3-uvec4`、`v2-intel-subgroup` 基线与优化后 `v2-intel-subgroup`、`v3-nvidia-warp` 在 64 / 128 输出 Token 的多轮均值/中位数、Vulkan Timestamp 模块耗时拆分与输出一致性。
5. **发布核验**：交叉编译 Windows `aasc-llm-worker.exe` 与 Linux worker，核对 runtime `manifest.json`、Offline 更新包内 EXE 与签名清单 SHA-256、LAN/WAN 发布校验。

## 风险评估与预计工时

- **风险**：
  - Pascal 寄存器压力过大导致 Occupancy 反而下降：通过 Vulkan Timestamp 实测分模块耗时迭代调整 workgroup 尺寸、tile 与共享内存大小。
  - `llm_logit_penalty` 重复执行或原地修改破坏验证模式完整 logits：在 `--verify` 请求完整 logits 时先回读未惩罚 logits 或保持分离，采样仅在推理时施加。
  - 切换内核或基准测试竞态导致双进程占满显存或残留配置：统一通过代次计数与 `finally` 恢复机制保障单执行器与配置回滚。
- **预计工时**：1 个工作日（含 P106-100 多轮实机剖析与迭代优化）。

## 验证记录

### 1. NVIDIA P106-100 实机优化前后对照（Windows x64, Driver 536.67, Vulkan 1.3.242, PCIe Gen1.1 x16）
- **优化前（v222 实机基线）**：
  - 旧版 `v3-uvec4`：Prefill `205.4~236.2 tok/s`，Decode 64 tok `4.87 tok/s`（`205.2 ms/tok`），119 tok `4.93 tok/s`（`202.9 ms/tok`）。
  - `v2-intel-subgroup`：Prefill `328.4 tok/s`，Decode 64 tok `3.71 tok/s`（`269.4 ms/tok`），119 tok `5.04 tok/s`（`198.2 ms/tok`）。
  - 根因证实：`buf_logits_` 落入 `Heap2 (214 MiB BAR1/WC)`，每 token CPU 读取 248,320 个 float（970 KiB）触发 ~190+ ms PCIe Gen1.1 未缓存读阻塞。
- **优化后（R5 终版，固定 `seed=20270102`，3 轮多目标实机测试）**：
  - `v2-intel-subgroup` + GPU Top-K：Prefill 42/75 tok `375.9 / 401.2 tok/s`，Decode 64 tok `185.7~188.9 tok/s`，128 tok `182.4~183.6 tok/s`（`5.45 ms/tok`），GPU 单步 `5.19 ms`（`gemv 2.16 / lmHead 0.84 / recur 1.03 / gqa 0.43 / rms 0.38 / sampleGpu 0.18`）。
  - `v3-nvidia-warp`（`auto` 自动加载，显存占用 `537 MiB`，模型加载 `1817.5 ms`）：
    - Prefill：42 tok `651.8~652.8 tok/s`（`64.1 ms`）、75 tok `686.9 tok/s`（`109.2 ms`，**较 v2 提速 1.71×~1.81×**）
    - Decode 64 tok（原始无分析）：**`230.14 ~ 231.70 tok/s`**（`4.34 ms/tok`，**较 v222 提速 47×，较 v2 +24%**）
    - Decode 128 tok（原始无分析）：**`221.10 ~ 221.85 tok/s`**（`4.44 ms/tok`，**较 v222 提速 45×，较 v2 +21%**）
    - Vulkan Timestamp 单步拆分（128 tok）：`gpuCompute=4.219 ms`、`fenceWait=4.306 ms`、`queueSubmit=0.054 ms`、`readback=0.000 ms`、`cpuSample=0.002 ms`；模块耗时：`gemv=2.216 ms | lmHead=0.845 ms | deltanetRecur=0.373 ms (2.75× vs v2) | gqaAttn=0.284 ms (1.51× vs v2) | sampleGpu=0.180 ms | rmsnorm=0.161 ms (2.37× vs v2) | deltanetConv=0.078 ms | swiglu=0.059 ms | qkRope=0.020 ms | transfer=0.005 ms`。
    - 一致性校验：64 tok (`4c5573461cbf`)、128 tok (`9394839c5a9a`)、75 tok 长输入 (`213585a24e60`) 在 `v2`、`v3`、`auto` 及全部轮次下输出 **100% SHA-256 字节一致**。

### 2. Linux Intel HD Graphics 610 精度与回归测试
- `vk_llm_bench --verify`（`v2-intel-subgroup` vs CPU FP32）：`logit cos = 0.9999999 ~ 1.0000000`，**`6 / 6` 精确 token 匹配**，**`GPU Penalty+Top20 exact match vs CPU: 20 / 20`**。
- `vk_llm_bench --bench64`：Prefill 64 tok `22.78 tok/s`，Decode 32 tok `14.51 tok/s`，Decode 63 tok `14.75 tok/s`（无退化）。
- Intel HD 610 强制指定 `kernel="v3"`：返回明确错误提示（`v3-nvidia-warp 为 NVIDIA GPU 专用内核，当前设备非 NVIDIA GPU`），不回退旧 `v3-uvec4`，不回退 CPU。
- 单元测试：`npm run test:gpu-inference`、`npm run test:server-llm-control`、`tests/server-llm-benchmark.test.js`、`npm run test:chat-streaming`（75/75）全部通过。

### 3. 构建、打包与发布核验
（发布完成后补齐 `code-v*.zip` 与 `aasc-llm-worker.exe` SHA-256 核对结果）
