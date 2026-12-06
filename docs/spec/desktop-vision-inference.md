# 桌面端自研 Vulkan 视觉推理（YOLO11 + RapidOCR）实现规范（伪代码）

## 1. 通用 ONNX 加载与图优化（`3rd/tts-server/android-asr/vk_onnx/vision_onnx_loader.h/.cpp`）

```text
VisionOnnxModel.load(onnx_path)
  → 零依赖手写 Protobuf 解析 ModelProto → GraphProto：
      → inputs / outputs（名称与维度）
      → initializers（float32 / float16 / int64 / int32 / uint8 原始权重张量）
      → nodes（op_type, inputs, outputs, attributes: ints/floats/int/float/string）
  → 图优化 Pass：
      → 1. 将 Constant 节点提升为只读 initializer
      → 2. 消除 Identity 节点并重定向下游输入名
      → 3. BatchNormalization 折叠进前置 Conv（若存在）
      → 4. 融合 Conv → Sigmoid → Mul(conv_out, sig_out) 为 Conv(act=SiLU)
      → 5. 融合 Conv → Relu 为 Conv(act=ReLU)；Conv → Sigmoid（单消费者）为 Conv(act=Sigmoid)
      → 6. 按拓扑顺序输出静态节点列表与张量索引表
```

## 2. 通用 Vulkan Compute 视觉运行时（`3rd/tts-server/android-asr/vk_onnx/vision_vk_runtime.h/.cpp`）

```text
VisionVkRuntime.init(model)
  → 选择硬件 Vulkan GPU（拒绝 VK_PHYSICAL_DEVICE_TYPE_CPU）
  → NC4HW4-FP16 快速路径（默认在所有硬件 Vulkan GPU 启用，支持 AASC_VISION_VK_FP16=0 回退 NCHW FP32）：
      → 5 个 NC4HW4-FP16 着色器统一采用标准 Vulkan 1.0/1.1 内置 uvec2 + packHalf2x16/unpackHalf2x16（8 字节/4 通道，零扩展依赖，兼容 Adreno 540 等旧移动端 GPU 与桌面 GPU）
  → 打包全部 Conv / MatMul / Constant 权重：
      → NC4HW4-FP16 路径：
          → 普通 Conv 权重预排为 [oc4, kh, kw, ic4, 4_ic, 4_oc]（f16vec4 连续存储），DW Conv 权重预排为 [c4, kh, kw]（f16vec4），ConvTranspose 权重预排为 [oc4, kh, kw, ic4, 4_ic, 4_oc]（f16vec4），Bias 预排为 [oc4]（f16vec4）
      → NCHW FP32 回退路径：
          → Conv 权重转 FP16（packHalf2x16），激活保持 NCHW FP32
      → 上传至设备本地缓冲
  → 编译并创建核心 Compute 管线（均经 glslangValidator + spirv-val）：
      → NC4HW4-FP16 快速路径着色器（全程 uvec2 packHalf2x16 激活，vec4 FP32 累加）：
          → onnx_pack_nc4hw4.comp            : NCHW FP32 ↔ NC4HW4 uvec2 互转（仅用于模型输入/输出与非 4D 算子边界）
          → onnx_conv2d_nc4hw4_f16.comp      : NC4HW4 uvec2 大特征图卷积（oh*ow > 2048 且 oc4 > 2，单线程算 2 oc4 × 4 ow = 8 输出通道 × 4 像素，dispatch.z = ceil(oc4/2)，w0..w3 寄存器复用，含 1×1 s1p0 快路径）
          → onnx_conv2d_nc4hw4_f16_s1.comp   : NC4HW4 uvec2 小特征图低寄存器卷积（oh*ow <= 2048 或 oc4 <= 2，单线程算 1 oc4 × 4 ow，dispatch.z = oc4，保持移动端高并发 wave 数，适配 ocr_cls/ocr_rec 与深层小图）
          → onnx_conv2d_dw_nc4hw4_f16.comp   : NC4HW4 uvec2 Depthwise 卷积（groups == C，单线程算 4 像素，dispatch.x = ceil(ceil(ow/4)/8)，含 3×3 s1p1d1 6 像素滑窗快路径 + 融合激活）
          → onnx_conv_transpose_nc4hw4_f16.comp : NC4HW4 uvec2 ConvTranspose2D（OCR det 2x 上采样）
          → onnx_elem_pool_resize_nc4hw4_f16.comp : NC4HW4 uvec2 逐元素二元广播/一元激活、MaxPool/AvgPool/GlobalAvgPool、Resize(nearest/bilinear) 与 4 通道对齐 Concat/Split
      → NCHW FP32 通用/回退着色器：
          → onnx_conv2d_tiled.comp : 32x32 共享内存分块 Implicit-GEMM（local_size=(16,8)，2x4 寄存器分块，支持 1x1/3x3/5x5、stride、pad、dilation 与融合 SiLU/ReLU/Sigmoid）
          → onnx_conv2d_dw.comp    : Depthwise 卷积专用内核（groups == C）
          → onnx_matmul_tiled.comp : 32x32 共享内存分块批量 MatMul
          → onnx_pool.comp         : MaxPool / AveragePool / GlobalAveragePool
          → onnx_elementwise.comp  : 广播二元 Add/Sub/Mul/Div/Pow 与一元 Relu/Sigmoid/HardSigmoid/Clip/Erf/Sqrt
          → onnx_reduce_softmax.comp : Softmax 与 ReduceMean
          → onnx_tensor_ops.comp   : Concat / Split / Slice / Transpose / Resize(nearest/bilinear)
          → onnx_conv_transpose.comp : ConvTranspose（OCR det 2x 上采样）

VisionVkRuntime.run(input_data, input_shape, output_data, output_shape)
  → 静态/动态 shape 推导：按节点拓扑推导每个中间张量维度与布局（NCHW_F32 / NC4HW4_F16），按需扩容激活缓冲池
  → 在 NC4HW4-FP16 路径下，4D 主干算子全程以 NC4HW4 uvec2 直连；仅在输入、输出、高精度归一化/激活算子（Pow/Div/Sqrt/Erf 及 FP32 张量与标量 Add，规避 Adreno 540 FP16 FTZ 将 LayerNorm eps=1e-5 归零）或非 4D 算子（Reshape/Transpose/MatMul/Softmax/非 4 通道对齐 Concat/Split）边界自动插入 pack/unpack
  → CommandBuffer 顺序录制所有算子 + compute barrier；当输入为大图（numel >= 3*512*512）时每 16 个算子分段提交并等待 Fence（规避 Adreno KGSL / 桌面 TDR 2 秒看门狗），小图继续单次提交 → 回读输出张量
```

## 2.1 OpenGL ES 3.0/3.2 MRT4-FP16 视觉运行时（`vision_gles_runtime.h/.cpp` + `vision_gles_shaders.h`）

```text
VisionGlesContext (Linux EGL_PLATFORM=surfaceless / Android EGL)
  → 离屏 EGLContext（GL ES 3.0+），探测 EXT_color_buffer_half_float / EXT_color_buffer_float
  → 每次执行保存/恢复原线程 EGLDisplay/Surface/Context，不干扰 WebView/ASR/声纹
  → 共享 GLSL ES 3.00 片元程序：
      → Conv_MRT4 (1x1 / KxK，单 Pass 写 4 个 RGBA16F 附件 = 16 输出通道，fy/fx/fz 零除法直卷 + 融合激活)
      → ConvDW_MRT4 (Depthwise 卷积)
      → ConvTranspose_MRT4 (2x 上采样转置卷积)
      → Pool (MaxPool / AveragePool / GlobalAveragePool)
      → Elem (4D 广播 Add/Sub/Mul/Div/Pow 与 Relu/Sigmoid/HardSigmoid/Clip/Erf/Sqrt)
      → Resize (nearest / bilinear)
      → CopySlice (Concat / Split / Slice)

VisionGlesSession.load(ctx, onnx_path)
  → 直接复用 VisionOnnxModel（零转换加载原始 .onnx）
  → 所有激活张量以 GL_TEXTURE_2D_ARRAY(W, H, ceil(C/4)) 的 RGBA16F 存储（天然 NC4HW4-FP16）
  → Conv 权重打包为 RGBA16F 2D 纹理 [ic4 * 4 * kh * kw, oc4]，bias 打包为 [oc4, 1]
  → 支持动态 Shape 推导与纹理池生命周期复用；非 4D 轻量尾部算子（如 C2PSA MatMul / DFL / SVTR）无缝衔接
```

## 3. 常驻 Worker 与服务端路由

```text
aasc-vision-worker (src/native/gpu-inference/vision-worker.cpp)
  → 启动后按行读 stdin JSON，逐行输出 stdout JSON：
      → {"type":"init","rapidocrDir":"...","yoloDir":"..."} → 校验硬件 Vulkan 就绪，输出 {"type":"ready","device":"...","ocrAvailable":bool,"yoloModels":[...]}
      → {"type":"yolo","id":"...","imagePath":"...","model":"yolo11n"}
          → 懒加载并缓存指定 YOLO11 .onnx 的 VisionVkRuntime + *.classes.json
          → 解码图片 → 640x640 letterbox → GPU 推理 → conf>=0.25 + IoU=0.45 分类别 NMS → 返回与 VisionJson.yoloResult 一致的 JSON
      → {"type":"ocr","id":"...","imagePath":"...","shortSide":0}
          → 懒加载并缓存 det/cls/rec .onnx 的 VisionVkRuntime + ppocrv6_dict.txt
          → det 对齐 Android OcrImageScale + detectorScale（shortSide=0 时短边 < 736 放大至 736、否则保持原图 32 对齐；shortSide>0 时按短边上限缩小再 32 对齐）
          → DB 后处理：prob>0.3 二值化 → 2×2 形态学膨胀 → 8-连通域提取 → 凸包 + 最小外接旋转矩形（minAreaRect）→ 旋转四边形内原始概率均值>=0.5 过滤 → 中心等比 1.6× 外扩并还原原图 4 点坐标（完全对齐 Android DbPostProcessor）
          → 4 点透视裁剪拉正（对齐 Android PerspectiveCropper）→ cls 48×192 0/180 方向分类 → rec 按 ceil(48*cw/ch) 分为 4 档宽度（96 / 160 / 256 / 320）并按档位连续分组推理（整页最多切 3 次输入尺寸，结果按原阅读顺序写回，对齐 Android RapidOcrEngine）+ CTC 解码 → 返回与 VisionJson.ocrResult 一致的 JSON

DesktopVisionExecutor (src/apps/server/modules/vision/desktop-vision-executor.js)
  → 管理 aasc-vision-worker 常驻进程（懒启动、串行队列、超时/崩溃重建、临时图片自动清理）
  → server-app.js :: handleVisionRoute(kind, req, res)
      → 若未指定 displayId 或 displayId === 'server-gpu' 且 desktopVisionExecutor.isAvailable(kind, modelId)：
          优先路由至本机 server-gpu，返回 displayId: 'server-gpu'
      → 否则保持原有 Android 显示端 WebSocket 转发链路
  → GET /api/vision/status
      → serverInference 反映本机就绪状态，displays 列出 server-gpu 能力条目

## 4. Android 显示端 Vulkan 视觉 JNI 接入

```text
libaasc_gpu_jni.so (src/native/gpu-inference/CMakeLists.txt + android-jni.cpp)
  → 复用同一套 vision_onnx_loader.cpp + vision_vk_runtime.cpp（零扩展 uvec2 NC4HW4-FP16 着色器）
  → 进程级共享 VisionVkContext + 互斥保护，暴露 JNI：
      → VisionVulkanNative.nativeCreateSession(modelPath) -> SessionHandle
      → VisionVulkanNative.nativeRunSession(ptr, input, dims, shapeOut) -> FloatArray
      → VisionVulkanNative.nativeDeviceName() -> String
      → VisionVulkanNative.nativeReleaseSession(ptr)

Yolo11nDetector / RapidOcrEngine (Kotlin)
  → 加载时优先尝试 VisionVulkanNative.openSession(...)，成功则标记 affinityStatus = "Vulkan GPU (<device>)"
  → 前后处理（YoloPreprocessor/YoloPostprocessor、DbPostProcessor/PerspectiveCropper/CtcDecoder）保持原逻辑不变
  → 若设备无硬件 Vulkan 或加载失败，自动无缝回退既有单小核 ONNX Runtime CPU
```
