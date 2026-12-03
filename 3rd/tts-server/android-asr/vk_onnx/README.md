# vk_onnx — Android Vulkan Compute Shader ONNX 运行时（SenseVoiceSmall）

零第三方依赖的 C++17 + Vulkan 1.1 Compute Shader 运行时，直接 `mmap` 读取 `models/sensevoice/model.int8.onnx` 与 `tokens.txt` 并完成端到端语音识别（Kaldi 80-dim Fbank + LFR/CMVN + 70 层 SANM Encoder + CTC 解码）。

## 跨机型多档着色器自动分派（单份 `.so` 无需重编译）

`libvk_asr.so` 编译时将多档 SPIR-V 着色器全部内嵌（仅增约 ~10 KB），运行时自动查询设备 Vulkan 扩展与特性：

- **FP16 路径（`qlinear_fp16.comp`）**：当设备支持 `VK_KHR_shader_float16_int8`（`shaderFloat16`）时自动启用（如骁龙 855/865/888/8 Gen 1~3/Elite 的 Adreno 6xx/7xx/8xx、Mali-G77+ 等）。
- **FP32 通用路径（`qlinear.comp`）**：在所有 Vulkan 1.1 设备上保底运行（如骁龙 835 / Adreno 540），利用 `unpackUnorm4x8` 实时反量化 `uint8` 权重。
- **CPU 自动回退**：Android 端 `AsrEngine` 保留原 `sherpa-onnx` 作为手动可选 CPU 后端及 Vulkan 不可用时的自动回退。

## 构建与 ADB 测试

```bash
# 1. 编译 SPIR-V 着色器、ADB 测试工具与 Android arm64 JNI 动态库
./vk_onnx/build.sh

# 2. 推送到手机并用 ADB 测速（需已推送 model.int8.onnx 与 tokens.txt）
adb push vk_onnx/build/vk_onnx_bench /data/local/tmp/asr_bench/
adb shell '/data/local/tmp/asr_bench/vk_onnx_bench --T 100 --iters 5 --profile'

# 3. 端到端识别 WAV 文件（16kHz 单声道 16-bit PCM）
adb shell '/data/local/tmp/asr_bench/vk_onnx_bench --wav /data/local/tmp/asr_bench/test.wav --lang auto'
```
