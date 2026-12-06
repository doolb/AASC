# 桌面端自研 Vulkan 视觉推理（YOLO11 + RapidOCR）设计文档

## 背景与目标

当前 `/api/vision/ocr` 与 `/api/vision/yolo` 仅通过 WebSocket 转发至 Android 显示端执行（ONNX Runtime CPU）。在无手机在线或需要低延迟批量视觉推理时，服务端本机（`server-gpu`，如 Intel HD Graphics 610）具备直接执行视觉推理的条件。

本设计在既有 ASR/声纹自研 GPU 库（`3rd/tts-server/android-asr/vk_onnx/` + `src/native/gpu-inference/`）基础上，新增**零 MNN、零 ONNXRuntime 依赖的自研通用 ONNX → Vulkan Compute 视觉推理引擎**，直接加载原始 `res/models/yolo11/*.onnx` 与 `res/models/rapidocr/*.onnx`，无需转换 `.mnn` 模型格式，并无缝接入现有 `/api/vision/yolo`、`/api/vision/ocr` 与 `/api/vision/status` 协议。

## 核心架构

1. **共库与零回归**：
   - 在 `3rd/tts-server/android-asr/vk_onnx/` 并列新增 `vision_onnx_loader.h/.cpp`、`vision_vk_runtime.h/.cpp` 与 `shaders/onnx_*.comp`，不改动既有 `SenseVoiceModel` / `VkSenseVoiceRuntime` / 声纹代码；
   - 由 `scripts/ops/prepare-gpu-inference.js` 统一编译校验着色器，由 `src/native/gpu-inference/CMakeLists.txt` 构建 `aasc-vision-worker` 并纳入桌面运行时清单。
2. **高性能 Intel HD 610 Vulkan 内核**：
   - 加载期自动融合 `Conv + BatchNormalization`、`Conv + SiLU`、`Conv + ReLU`，消除冗余中间读写；
   - 卷积主内核采用 32×32 共享内存分块 Implicit-GEMM（`local_size=(16,8)` 低寄存器压力）+ FP16 打包权重 + FP32 累加，兼顾带宽效率与数值精度；
   - 支持动态 Shape 推导与显存池复用，同时覆盖固定 640×640 的 YOLO11 全系列（`n/s/m/l/x`）和动态尺寸的 RapidOCR（`det`/`cls`/`rec`）。
3. **两阶段交付**：
   - **第一阶段**：完成通用 `onnx-vk` 底座、YOLO11 全系列接入、`aasc-vision-worker`、`desktop-vision-executor.js` 与 `/api/vision/yolo` 路由，实测数值精度（vs ONNX Runtime CPU 余弦 ≥ 0.999）与速度；
   - **第二阶段**：在同一底座补齐 `ConvTranspose`/DB 后处理/透视裁剪/`cls`/`rec` CTC 解码并接入 `/api/vision/ocr`。
4. **协议兼容与路由策略**：
   - 返回 JSON 结构与 Android 端 `VisionJson.kt` 完全对齐；
   - 未指定 `displayId` 或显式指定 `server-gpu` 且本机就绪时优先使用 `server-gpu`，本机不可用或显式指定手机端时自动走原有显示端链路，不破坏任何既有客户端。

## 实机验收结果（Intel HD Graphics 610）

- **2026-12-06 Vulkan `NC4HW4-FP16` 升级与 OpenGL ES MRT4-FP16 后端**：
  - **自研 Vulkan `NC4HW4-FP16`**（硬件探测 `VK_KHR_shader_float16_int8` + `VK_KHR_16bit_storage`，支持则默认启用，否则自动回退 NCHW FP32；同步补齐 ONNX `auto_pad="SAME_UPPER"/"SAME_LOWER"`）：
    - `yolo11n 640`：**`218.0 ms`**（vs NCHW Vulkan `353.7 ms` 提速 **1.62×**，vs ORT CPU `372.5 ms` 提速 **1.71×**，`cosine = 1.000000`）；
    - `yolo11s 640`：**`767.5 ms`**（vs NCHW Vulkan `975.9 ms` 提速 **1.27×**，vs ORT CPU `1,033 ms` 提速 **1.35×**，`cosine = 1.000000`）；
    - `ocr_det 640`：**`393.9 ms`**（vs NCHW Vulkan `829.8 ms` 提速 **2.11×**，vs ORT CPU `570.6 ms` 提速 **1.45×**，`cosine = 0.999950`，`maxd = 0.0053`）；
    - `ocr_cls 48×192`：**`5.4 ms`**（提速 **2.16×**，`cosine = 0.999995`）；
    - `ocr_rec 48×320`：**`84.9 ms`**（提速 **1.90×**，`cosine = 1.000000`）。
  - **自研 OpenGL ES 3.0/3.2 MRT4-FP16**（`backend: "opengl-mrt4-fp16"`，供 PC 及后续移动端复用）：
    - `yolo11n 640` `357.6 ms`（`cos = 0.999999`）、`yolo11s 640` `821.3 ms`、`ocr_det 640` `470.7 ms`（`cos = 0.998077`）、`ocr_cls` `18.8 ms`、`ocr_rec 320` `250.7 ms`；端到端准确识别 `"Hello AASC 2026\nOpenGL MRT4 OCR Test"`。
  - **2026-12-06 零扩展 `uvec2` `NC4HW4-FP16` 与 Android 显示端 APK 接入（SM-N9500 / Adreno 540）**：
    - 将 5 个 `NC4HW4-FP16` 着色器改为标准 Vulkan 1.0/1.1 `uvec2 + packHalf2x16/unpackHalf2x16`（零 `VK_KHR_16bit_storage` 扩展依赖），并修复 Adreno 驱动 `pow(负数, 2.0)` 返回 `NaN` 的问题；
    - **PC Intel HD 610** 进一步提速：`yolo11n 640` **`209.9 ms`**（`cos=1.000000`）、`ocr_det 640` **`365.4 ms`**（`cos=0.999950`）、`ocr_cls` **`5.4 ms`**、`ocr_rec 320` **`85.1 ms`**；
    - **Android SM-N9500（Adreno 540）**：`yolo11n 640` **`360.0 ms`**（vs NCHW Vulkan `716.8 ms` 提速 **2.0×**，vs GLES `1,459.8 ms` 提速 **4.05×**）、`ocr_det 640` **`546.9 ms`**、`ocr_cls` **`9.2 ms`**（提速 **5.2×**）、`ocr_rec 320` **`157.9 ms`**（提速 **2.27×**）；
    - 已接入 `libaasc_gpu_jni.so` 与 Android 端 `VisionVulkanNative.kt` / `YoloDetector.kt` / `RapidOcrEngine.kt`（不支持时自动回退 ONNX Runtime CPU）；编译 `withserver` APK 并安装至 `192.168.1.6:5555` 实机验收：`display-umwo5k6l` 命中 `Vulkan GPU (Adreno (TM) 540)`，YOLO11n 端到端 **`398 ms`**（推理 `370 ms`），RapidOCR（35 框长图）正常识别。
  - **2026-12-06 OCR 前后处理对齐 Android 显示端**：`vision-worker.cpp` 对齐 `OcrImageScale`/`detectorScale`（大图不强压 960）、`2×2` 膨胀 + 8-连通域 DB 后处理与固定 `48×320` `rec` 输入；实测 `1080×2220` 云游戏历史长截图（38 个文本框），完整精准识别 `"删除"`、`"按游玩时长"`、`"异环-1.2版本"`、`"云手机"`、`"无限暖暖PC（高配)"`、`"原神-至冬开放"` 及全部 `"上次打开：..."` 时间行。
- **2026-12-05 初版 NCHW Vulkan 验收**：
  - `yolo11n.onnx` `349.5 ms`（`cosine = 0.99999993`）、`yolo11s.onnx` `963.8 ms`；RapidOCR 真实文字图端到端精准识别 `"Hello AASC 2026\nVulkan GPU OCR Test"`（稳态 `708 ms`）。
- **回归测试**：`tests/desktop-vision-executor.test.js`（1/1）与 `npm run test:gpu-inference`（28/28）全通过。
- **自研卷积内核自适应分流优化（大图双通道块 + 小图低寄存器 + Depthwise 4 像素分块）**：
  - `onnx_conv2d_nc4hw4_f16.comp`（`2 oc4 × 4 ow`，`oh*ow > 2048 && oc4 > 2` 大特征图省一半输入访存）与 `onnx_conv2d_nc4hw4_f16_s1.comp`（`1 oc4 × 4 ow`，`oh*ow <= 2048 || oc4 <= 2` 小/扁特征图保持移动端并发 wave 数）按层自适应分流；`onnx_conv2d_dw_nc4hw4_f16.comp` 升级为 `4 ow` 水平分块 + `3×3 s1p1d1` 6 像素滑窗。
  - **PC Intel HD 610 实测（3 次稳态均值）**：`yolo11n 640` `209.9 → 154.6 ms`（**-26.3%**，`cos=1.000000`）、`ocr_det 640` `365.4 → 303.3 ms`（**-17.0%**，`cos=0.999990`）、`ocr_cls 48×192` `6.1 ms`（`cos=1.000000`）、`ocr_rec 48×320` `85.1 → 78.0 ms`（**-8.3%**，`cos=0.999999`）。
  - **OCR `rec` 4 档分组推理（`96 / 160 / 256 / 320`）**：PC `vision-worker.cpp` 与 Android `RapidOcrEngine.kt` 均按 `ceil(48*cw/ch)` 将文本框分为 `96 / 160 / 256 / 320` 四个宽度档位并按档位连续分组执行，结果按原阅读顺序还原。
  - **高精度归一化/激活保 FP32**：`vision_vk_runtime.cpp` 将 `Pow / Div / Sqrt / Erf` 及 FP32 链路上的标量 `Add(eps)` 保持 NCHW-FP32 执行，避免 Adreno 540 的 FP16 FTZ 将 `LayerNorm` `eps=1e-5` 归零。
  - **实图端到端实测（`infinity_nikki_loading_check.png`，`1080×2220`，`shortSide=736`，35 个文本框）**：
    - PC `aasc-vision-worker`：YOLO11n 热态 `266 ms`（推理 `247 ms`），RapidOCR 热态由 `4,723 ms` 降至 **`4,378 ms`**（35 框）；
    - Android `SM-N9500`（Adreno 540，`display-umwo5k6l`）：YOLO11n 推理 `369 ms`（端到端 `735 ms`），RapidOCR（`shortSide=736`）端到端热态 `8,466 ms`（35 框）；原分辨率（`1088×2208`，无 `--short-side`）通过大图每 16 算子分段提交规避 KGSL 2 秒看门狗后热态 `10,112 ms`（34 框，零 `VK_ERROR_DEVICE_LOST`）。
