# 离线语音识别（SenseVoiceSmall）与声纹识别（ERes2Net-base）全平台性能与内存评测报告

> **更新日期**：2026-12-03  
> **覆盖模型**：
> 1. **离线 ASR**：`SenseVoiceSmall INT8`（`model.int8.onnx`，229 MB，50 层 SANM Encoder + 20 层 TP Encoder + 25,055 CTC 词表，基准负载 `T_raw = 50` ≈ **3.0 秒** 16 kHz 音频）
> 2. **离线声纹识别**：`3D-Speaker ERes2Net-base`（`3dspeaker_speech_eres2net_base_sv_zh-cn_3dspeaker_16k.onnx`，38 MB FP32，96 层 Conv2D + AFF 注意力融合 + Temporal Stats Pooling + `seg_1` GEMM，总计 **10.12 GFLOPs**，基准负载 `T = 300` ≈ **3.0 秒** 16 kHz 音频，输出 512 维声纹向量）

---

## 1. 测试平台概览

| 平台 | CPU 规格 | GPU 规格 | 推理引擎 |
| :--- | :--- | :--- | :--- |
| **Android · 骁龙 835**（SM_N9500） | 4× 大核 2.36 GHz + 4× 小核 1.90 GHz（无 `SDOT`） | Adreno 540（Android 9 Vulkan 1.1，无 `shaderFloat16` / 无 `VK_KHR_shader_integer_dot_product` / 无 `VK_EXT_global_priority`；支持 `EGL_IMG_context_priority` 与 OpenGL ES 3.2 `mediump` 原生 FP16） | 自研 `libvk_asr.so`（Vulkan / OpenGL ES）+ `sherpa-onnx` (ORT) |
| **Android · 骁龙 778G** | 4× Cortex-A78 大核（含 `SDOT`）+ 4× Cortex-A55 小核 | Adreno 642L（支持 `shaderFloat16`、`16bit_storage` 与低优上下文，无 `VK_KHR_shader_integer_dot_product`） | 同上 |
| **本机 Linux (x86_64)** | Intel Celeron 3865U @ 1.80 GHz（2 核 2 线程，无 AVX2/VNNI） | Intel HD Graphics 610（Kaby Lake-U GT1，12 EU · Mesa 驱动，支持 `shaderFloat16`、Vulkan & EGL 硬件 `LOW` 低优） | 自研原生 x86_64 Vulkan / OpenGL ES + ONNX Runtime 1.29.0 |

---

## 第一部分：SenseVoiceSmall INT8 离线 ASR 评测

### 2. ASR 全平台 GPU 推理耗时总览（空载，3.0s 音频 `T=50`）

| GPU 后端模式 | Android 骁龙 778G (Adreno 642L) | Android 骁龙 835 (Adreno 540) | 本机 Linux (Intel HD 610) | 说明 |
| :--- | :---: | :---: | :---: | :--- |
| **OpenGL MRT4 (FP16)** | **`~210 ms`**（最快） | `304.5 ms`（冷机） | `605.3 ms`（min `601.0 ms`） | 778G 原生最快；天生小批提交不易卡前台 |
| **OpenGL MRT4 (FP32)** | 支持（实机略慢于 FP16） | — | `734.4 ms`（min `727.7 ms`） | 兼容无 FP16 纹理渲染的老 GPU |
| **Vulkan MRT4 (FP16)** | `220 ms` | **`232.0 ms`**（最快） | `615.2 ms`（min `613.6 ms`） | 835 原生最快；预录制 CommandBuffer，零 Draw Call CPU 开销 |
| **Vulkan Compute (INT8-Dot)** | 不支持（驱动无扩展） | 不支持（驱动无扩展） | 不支持（驱动无硬件加速） | 仅支持 `VK_KHR_shader_integer_dot_product` 硬件加速的新旗舰（如骁龙 8 Gen2+）自动启用 |
| **Vulkan Compute (FP16)** | `300 ms` | 不支持（无 `shaderFloat16`） | `653.6 ms`（min `652.8 ms`） | 经典 SSBO 计算着色器路线 |
| **Vulkan Compute (FP32)** | 支持 | `424.0 ms` | **`414.8 ms`**（本机最快） | Intel Gen9 核显原生 32 位 SIMT 吞吐高于 FP16 拆包 |
| **WebGL2 MRT4 + FP16（网页）** | **`~200 ms`** | `315 ms` | — | 浏览器内运行，含共享 Cache Storage（二次加载 1.88s） |

> **跨架构差异原因**：
> - **骁龙 778G**：A78 CPU 强、提交 GLES Draw Call 几乎无开销，且 Adreno 6xx GLES 驱动 GMEM 合并成熟，`OpenGL MRT4` 比 `Vulkan MRT4` 快 ~10 ms。
> - **骁龙 835**：老平台 CPU 弱、GLES 提交开销大，`Vulkan MRT4` 预录制 5 个 CommandBuffer 复用，比 `OpenGL MRT4` 快 ~74 ms。
> - **本机 Intel HD 610**：桌面核显非移动端 TBR（Tile-Based）架构，MRT4 纹理路线约 `605~615 ms`，反而是 `Vulkan Compute (FP32)` 跑出 **`414.8 ms`**（RTF `0.138`，7.2× 实时）。

---

### 3. ASR GPU「防卡顿」模式对比（低优先级队列 + 细粒度提交）

#### 3.1 空载耗时影响（`T=50`）

| 平台 & 后端 | 防卡顿：关 | 防卡顿：开 | 硬件低优状态 | 空载耗时变化 |
| :--- | :---: | :---: | :---: | :--- |
| **Android 835 · Vulkan MRT4 (FP16)** | `237.5 ms`（avg `270.1 ms`） | `435.3 ms`（avg `467.1 ms`） | `防卡顿·小块`（无 VK 低优扩展） | +73%（老驱动 Fence 唤醒开销高） |
| **Android 835 · OpenGL MRT4 (FP16)** | `473.1 ms`（热机，冷机 `305 ms`） | `798.4 ms`（min） | `防卡顿·低优`（`EGL_LOW` 生效） | +69%（老 CPU 频繁 `glFlush` 开销） |
| **本机 Linux · Vulkan MRT4 (FP16)** | `615.2 ms`（min `613.6 ms`） | **`614.6 ms`**（min `610.6 ms`） | `防卡顿·低优`（`VK_LOW` 生效） | **-0.1%（零损耗）** |
| **本机 Linux · OpenGL MRT4 (FP16)** | `605.3 ms`（min `601.0 ms`） | **`599.4 ms`**（min `596.6 ms`） | `防卡顿·低优`（`EGL_LOW` 生效） | **-1.0%（零损耗）** |
| **本机 Linux · Vulkan Compute (FP16)** | `653.6 ms`（min `652.8 ms`） | **`655.0 ms`**（min `654.1 ms`） | `防卡顿·低优`（`VK_LOW` 生效） | **+0.2%（零损耗）** |

#### 3.2 前台 60fps 模拟（30% GPU 占用）防掉帧效果（SM_N9500 · 骁龙 835）

| 模式 | 前台帧平均耗时 | 前台帧 p95 | 前台帧 max | ASR 耗时 (`T=50`) | 改善结论 |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **Vulkan MRT4（防卡顿：关）** | `43.1 ms` | **`210.4 ms`** | `222.0 ms` | `237–267 ms` | 5 大块提交，单次堵死前台 ~0.22s |
| **Vulkan MRT4（防卡顿：开）** | **`17.1 ms`** | **`54.8 ms`** | **`72.9 ms`** | `389–431 ms` | **前台 p95 降低 74%** |
| **OpenGL MRT4（防卡顿：关）** | **`15.2 ms`** | **`58.9 ms`** | `72.1 ms` | `431–467 ms` | 天生分批提交，不开已接近 Vulkan 防卡顿水平 |
| **OpenGL MRT4（防卡顿：开）** | **`11.5 ms`** | **`29.0 ms`** | **`58.4 ms`** | `663–1115 ms` | **前台 p95 再降 51%，均值稳压 <16.7ms 红线** |

#### 3.3 不同 GPU 后台占用率下的推理耗时（SM_N9500 · 骁龙 835，防卡顿：关）

| GPU 后台占用场景 | Vulkan MRT4 (FP16) | 增幅 | OpenGL MRT4 (FP16) | 增幅 | 现象说明 |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **0%（空载基准）** | **`232.0 ms`** | — | **`304.5 ms`** | — | 基准 |
| **25% 占用**（~5ms 算 / 16ms 休） | `233.7 ms` | +0.7% | `314.1 ms` | +3.2% | 日常 UI / 轻度动画几乎无影响 |
| **50% 占用**（~5ms 算 / 5ms 休） | `233.6 ms` | +0.7% | `315.7 ms` | +3.7% | 中度渲染 |
| **75% 占用**（~6ms 算 / 2ms 休） | `233.9 ms` | +0.8% | `320.1 ms` | +5.1% | 较高负载 60fps 渲染 |
| **100% 占用**（单流 5ms 连续满载） | `237.0 ms` | +2.2% | `316.0–330.8 ms` | +3.8%~8.6% | 小帧后台被 ASR 挤压延迟 |
| **2×100% 占用**（双流 5ms 连续满载） | `236.8 ms` | +2.1% | `353.3 ms` | +16.0% | 后台单帧被拉长至 42.8ms |
| **2× 重度大块并发**（双路 `--gfx`） | **`463.7 ms`** | **+99.9% (2.00×)** | — | — | 同等重度负载严格 50/50 平分 GPU 时间 |

---

### 4. ASR CPU 推理耗时对比（3.0s 音频 `T=50`）

#### 4.1 Android 骁龙 835（SM_N9500 · `sherpa-onnx` / ORT）

| 核心配置 | 绑核掩码 | 平均耗时 (`T=50`) | 最快耗时 | RTF | 相对本机 GPU (`232 ms`) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **1 大核** (`cpu4`) | `0x10` | **`1753.1 ms`** | `1740.7 ms` | `0.580` | 慢 7.5× |
| **2 大核** (`cpu4–5`) | `0x30` | **`990.0 ms`** | `984.6 ms` | `0.328` | 慢 4.3× |
| **4 大核** (`cpu4–7`) | `0xf0` | **`594.1 ms`** | `592.6 ms` | `0.198` | 慢 2.6× |
| **1 小核** (`cpu0`) | `0x01` | **`3567.8 ms`** | `3541.8 ms` | `1.181` | 慢 15.4×（慢于实时） |
| **2 小核** (`cpu0–1`) | `0x03` | **`2030.6 ms`** | `1946.5 ms` | `0.649` | 慢 8.8× |
| **4 小核** (`cpu0–3`) | `0x0f` | **`1802.3 ms`** | `1664.4 ms` | `0.555` | 慢 7.8× |

#### 4.2 Android 骁龙 778G（Cortex-A78 带 `SDOT` + Cortex-A55）

| 核心配置 | 实测耗时 (~3.0s) | 说明 |
| :--- | :---: | :--- |
| **1 大核**（Cortex-A78） | **`~200 ms`** | 受益于 ARMv8.2 `SDOT` INT8 硬件点积，单大核即追平 GPU |
| **1 小核**（Cortex-A55） | **`~900 ms`** | 约为大核的 4.5 倍耗时 |
| **1 大 1 小混跑（不推荐）** | 理论慢于单大核（>450 ms） | ORT 均分任务同步等待，木桶效应导致大核干等小核 |

#### 4.3 本机 Linux CPU（Intel Celeron 3865U @ 1.80 GHz · ORT 1.29.0）

| 核心数 (`intra_op_num_threads`) | 模型加载 | 平均耗时 (`T=50`) | 最快耗时 | RTF | 说明 |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **1 核** | `5931 ms` | **`1796.7 ms`** | **`1600.2 ms`** | `0.533` | 本机 CPU 最稳档（无 AVX2/VNNI） |
| **2 核** | `7236 ms` | `3675.9 ms` | `3039.3 ms` | `1.013` | 仅 2 物理核且与系统争抢，2 线程自旋同步反降速 |

---

### 5. ASR 内存占用对比

#### 5.1 Android 真实常驻内存（SM_N9500 `dumpsys meminfo com.aasc.asr`）

| 推理模式 | Native Heap | Graphics (显存/纹理) | **总常驻内存 (TOTAL PSS)** | 相对 CPU 节省 |
| :--- | :---: | :---: | :---: | :---: |
| **Vulkan MRT4 (FP16)** | `249 MB` | `37 MB` | **`320 MB`**（最省） | **省 ~297 MB（-48%）** |
| **OpenGL MRT4 (FP16)** | `27 MB` | `308 MB` | **`371 MB`** | **省 ~246 MB（-40%）** |
| **CPU · 1 大核** (`sherpa-onnx`) | `534 MB` | `~34 MB` | **`620 MB`** | 基准 |
| **CPU · 2 大核** (`sherpa-onnx`) | `538 MB` | `~34 MB` | **`624 MB`** | 同上（差值 < 10 MB） |
| **CPU · 4 大核** (`sherpa-onnx`) | `532 MB` | `34 MB` | **`617 MB`** | 同上 |
| **CPU · 2 小核** (`sherpa-onnx`) | `518 MB` | `~34 MB` | **`604 MB`** | 同上 |

#### 5.2 本机 Linux 进程内存（`/proc/<pid>/status` 实测）

| 推理模式 | 进程常驻 `VmRSS` | 加载期峰值 `VmHWM` | 显存/GEM 备注 |
| :--- | :---: | :---: | :--- |
| **Linux · Vulkan MRT4 (FP16)（关/开防卡顿）** | `18.6–20.4 MB` | `466.5–466.8 MB` | 权重上传至 i915 GEM 显存对象（约 +245 MB 内核共享内存）；总占用约 **~265 MB** |
| **Linux · OpenGL MRT4 (FP16 / FP32)** | `79.5–80.2 MB` | `466.6–466.8 MB` | Mesa 驱动缓存 + i915 GEM 纹理对象；总占用约 **~320–350 MB** |
| **Linux · Vulkan Compute (FP16 / FP32)** | `18.8–27.0 MB` | `466.7 MB` | 同 Vulkan，总占用约 **~265 MB** |
| **Linux · CPU (ORT 1.29.0 · 1 核 / 2 核)** | **`460.4–460.6 MB`** | `465.1–465.3 MB` | 全量常驻用户态进程内存 |

---

## 第二部分：3D-Speaker ERes2Net-base 离线声纹识别评测

> **模型特点**：96 个 Conv2D 合计仅 4.62M 参数（FP16 仅 **9.2 MB**），但空间特征图计算量达 **10.12 GFLOPs**（`3×3 Conv` 占 61.6%，`1×1 Conv` 占 38.3%）；最后 `seg_1` 全连接层（`[512, 10240]`，21 MB FP32）仅占 0.1% 计算量，在宿主 CPU 上只需 ~2 ms。  
> **4 层折叠 MRT4 布局**：ERes2Net 四个 Stage 的输出通道均为 16 的倍数（64/128/256/512），高度 `H*(C/16)` 恒为 `320`（`80×4 = 40×8 = 20×16 = 10×32 = 320`），因此 **全部 96 层卷积均可 1 次 MRT4 Draw Call 完成**，并配合每个渲染目标独立预绑定 FBO。

### 6. 声纹识别全平台 GPU vs CPU 推理耗时与精度对比（3.0s 音频 `T=300`）

#### 6.1 Android 骁龙 835（SM_N9500 / Adreno 540）

| 推理后端 | 计算/存储精度 | 平均耗时 | 最快耗时 | 相对默认 CPU 加速 | 与 ORT FP32 余弦相似度 | 峰值内存 (`VmHWM`) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| **OpenGL ES MRT4-FP16** *(4层折叠+独立FBO)* | **原生 FP16 (`mediump` ALU) + `RGBA16F`** | **296.6 ms** | **254.2 ms** | **3.9× ~ 4.5×** | **0.999833** | ~100 MB |
| **Vulkan Compute** *(2w×4oc4，自动回退)* | FP32 ALU + FP16 打包激活/权重 | 762.4 ms | 747.9 ms | 1.5× | 0.999782 | ~97 MB |
| **CPU ORT（1 大核，原 App 默认）** | FP32 | 1145.8 ms | 1133.2 ms | 1.0× | 1.000000 | — |
| **CPU ORT（2 大核）** | FP32 | 656.1 ms | 648.5 ms | 1.7× | 1.000000 | — |
| **CPU ORT（4 大核）** | FP32 | 405.5 ms | 385.4 ms | 2.8× | 1.000000 | — |
| **CPU ORT（1 小核）** | FP32 | 2661.8 ms | 2580.8 ms | 0.43× | 1.000000 | — |

#### 6.2 本机 Linux（Intel Celeron 3865U / Intel HD Graphics 610）

| 推理后端 | 计算/存储精度 | 平均耗时 | 最快耗时 | 相对 Linux CPU 加速 | 与 ORT FP32 余弦相似度 | 峰值内存 (`RSS`) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: |
| **Vulkan Compute (FP32 ALU+FP16 IO)** | FP32 ALU + FP16 打包激活/权重 | **155.9 ms** | **153.6 ms** | **18.5×** | **0.999831** | **90.2 MB** |
| **Vulkan Compute (Native FP16)** | **原生 `float16_t` ALU + `f16vec4` SSBO** | 171.4 ms | 169.6 ms | 16.7× | 0.999807 | 90.5 MB |
| **OpenGL MRT4-FP16** | `mediump` ALU + `RGBA16F` | 258.9 ms | 258.0 ms | 11.0× | 0.999816 | 130.3 MB |
| **OpenGL MRT4-FP32** *(数值基准)* | 全 FP32 | 266.8 ms | 264.2 ms | 10.7× | **0.9999999** (`max_err=4e-6`) | 132.9 MB |
| **CPU ORT（1 核）** | FP32 | 2839.8 ms | 2469.1 ms | 1.0× | 1.000000 | — |
| **CPU ORT（2 核）** | FP32 | 3727.5 ms | — | 0.76× | 1.000000 | — |

#### 6.3 端到端真实语音 WAV 跨后端一致性验证（`test_zh_16k.wav`，6.21s，835 真机）

- 自研 `VoiceprintFrontend`（80 维 Kaldi Fbank · Povey 窗 · `snip_edges=false` · `low_freq=20 Hz` · `high_freq=7600 Hz` · `global-mean` CMN）+ **OpenGL MRT4-FP16** vs **`sherpa-onnx` CPU `SpeakerEmbeddingExtractor`**：
  - **端到端余弦相似度 = `0.99826`**（声纹匹配阈值通常 `0.50`，CPU 注册的声纹库可直接用 GPU 无缝匹配，反之亦然）。

> **为什么 835 上声纹 OpenGL MRT4 比 Vulkan Compute 快近 3 倍，而本机 Intel HD 610 反而是 Vulkan Compute 最快？**
> - **骁龙 835（Adreno 540）**：Android 9 Vulkan 1.1 驱动缺少 `VK_KHR_shader_float16_int8`（且 Compute 中 `RelaxedPrecision` 存在驱动错误），被迫走 FP32 ALU + 频繁 `unpackHalf2x16`；而 OpenGL ES 3.2 `mediump` 走原生双发射 FP16 ALU + 硬件 `RGBA16F` 纹理缓存（零解包指令），因此 OpenGL MRT4-FP16 跑出 **`254.2 ms`**，快于 Vulkan Compute（`747.9 ms`）近 3×，也快于 4 大核 CPU（`405.5 ms`）。
> - **Intel HD 610（桌面核显）**：非移动端 TBR 架构，SSBO 合并访存（`2w × 4oc4`、`local_size=8×4×2`）直接跑满 12 EU 算力（66 GFLOP/s，达峰值 38%），因此 Vulkan Compute 仅 **`153.6 ms`**，比 Linux CPU 快 **18.5×**。
> - **骁龙 778G（Adreno 642L）**：同时具备成熟 OpenGL ES MRT4-FP16 与 `VK_KHR_shader_float16_int8` + `VK_KHR_16bit_storage` 原生 FP16 Vulkan Compute，App 默认启用 OpenGL MRT4-FP16（并在 UI 中提供 Vulkan Compute 与 CPU 一键切换对比）。

---

## 7. 场景化选型推荐汇总

| 模块 | 使用场景 | 推荐配置 | 理由 |
| :--- | :--- | :--- | :--- |
| **ASR** | 骁龙 778G / 中高端安卓日常 | **OpenGL MRT4 (FP16) + 防卡顿：关** | ~210 ms 最快、~371 MB 低内存、天生小批提交不易卡前台 |
| **ASR** | 骁龙 778G 边玩高帧率游戏 | **OpenGL MRT4 (FP16) + 防卡顿：开** 或 **CPU 大核 (2 核)** | 低优让出 GPU 或彻底走大核避免争抢 |
| **ASR** | 骁龙 835 / 老安卓机 | **Vulkan MRT4 (FP16)** | 232 ms 最快、320 MB 最省内存，比 4 大核 CPU 快 2.6× |
| **ASR** | 本机 Linux (Intel HD 610) | **Vulkan Compute (FP32)** 或 **OpenGL MRT4 (FP16 + 防卡顿)** | 414.8 ms（比 CPU 快 4×）；桌面低优零损耗 |
| **声纹识别** | Android（835 / 778G 通用） | **GPU 自动（OpenGL MRT4-FP16）** | 835 上最快 254 ms（比默认 CPU 快 4.5×，比 4 大核快 1.6×），且不加载重复 CPU 权重省内存 |
| **声纹识别** | 本机 Linux (Intel HD 610) | **Vulkan Compute** | 153.6 ms（比 Linux CPU 快 18.5×），`cos = 0.99983` |
