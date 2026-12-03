#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$DIR/.." && pwd)"
NDK="${ANDROID_NDK_HOME:-/opt/android-sdk/ndk/28.2.13676358}"
GLSLC="$NDK/shader-tools/linux-x86_64/glslc"
SPIRV_VAL="$NDK/shader-tools/linux-x86_64/spirv-val"
CXX="$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android26-clang++"

mkdir -p "$DIR/build"
mkdir -p "$ROOT/app/src/main/jniLibs/arm64-v8a"

COMP_SHADERS=(embed_pe layernorm quantize_row qlinear qlinear_fp16 qlinear_int8 mha_qk mha_softmax mha_pv fsmn_conv)
VP_COMP_SHADERS=(vp_conv1x1 vp_conv3x3 vp_conv1x1_fp16 vp_conv3x3_fp16 vp_stats_pool)
GFX_FRAG_SHADERS=(gfx_embed_pe gfx_ln_stats gfx_ln_apply gfx_qlinear gfx_mha_qk gfx_sm_stats gfx_mha_pv gfx_fsmn gfx_copy gfx_ctc_argmax)
ALL_SPV=()

for s in "${COMP_SHADERS[@]}"; do
    "$GLSLC" -O --target-env=vulkan1.1 "$DIR/shaders/${s}.comp" -o "$DIR/build/${s}.spv"
    "$SPIRV_VAL" --target-env vulkan1.1 "$DIR/build/${s}.spv"
    ALL_SPV+=("$s")
done

for s in "${VP_COMP_SHADERS[@]}"; do
    "$GLSLC" -O --target-env=vulkan1.1 "$DIR/shaders/${s}.comp" -o "$DIR/build/${s}.spv"
    "$SPIRV_VAL" --target-env vulkan1.1 "$DIR/build/${s}.spv"
done

"$GLSLC" -O --target-env=vulkan1.1 "$DIR/shaders/gfx_fullscreen.vert" -o "$DIR/build/gfx_fullscreen_vert.spv"
"$SPIRV_VAL" --target-env vulkan1.1 "$DIR/build/gfx_fullscreen_vert.spv"
ALL_SPV+=(gfx_fullscreen_vert)

for s in "${GFX_FRAG_SHADERS[@]}"; do
    "$GLSLC" -O --target-env=vulkan1.1 "$DIR/shaders/${s}.frag" -o "$DIR/build/${s}.spv"
    "$SPIRV_VAL" --target-env vulkan1.1 "$DIR/build/${s}.spv"
    ALL_SPV+=("$s")
done

gen_spv_header() {
    local out_file="$1"; shift
    python3 - "$DIR/build" "$out_file" "$@" << 'PYEOF'
import sys, os, struct
build_dir = sys.argv[1]
out = os.path.join(build_dir, sys.argv[2])
shaders = sys.argv[3:]
with open(out, "w") as f:
    f.write("#pragma once\n#include <cstdint>\n\n")
    for s in shaders:
        data = open(os.path.join(build_dir, f"{s}.spv"), "rb").read()
        words = struct.unpack(f"<{len(data)//4}I", data)
        f.write(f"static const uint32_t spv_{s}[{len(words)}] = {{\n")
        for i in range(0, len(words), 8):
            f.write("    " + ", ".join(f"0x{w:08x}u" for w in words[i:i+8]) + ",\n")
        f.write("};\n\n")
print("Generated", out)
PYEOF
}

gen_spv_header "shaders_spv.h" "${ALL_SPV[@]}"
gen_spv_header "vp_shaders_spv.h" "${VP_COMP_SHADERS[@]}"

# 1. Build standalone ADB CLI benchmark & WAV test binaries
"$CXX" -O3 -std=c++17 -static-libstdc++ \
    -I"$DIR" -I"$DIR/build" \
    "$DIR/onnx_loader.cpp" "$DIR/vk_runtime.cpp" "$DIR/vk_gfx_runtime.cpp" "$DIR/gles_runtime.cpp" "$DIR/fbank.cpp" "$DIR/main.cpp" \
    -lvulkan -lEGL -lGLESv3 -o "$DIR/build/vk_onnx_bench"

"$CXX" -O3 -std=c++17 -static-libstdc++ \
    -I"$DIR" -I"$DIR/build" \
    "$DIR/vp_onnx_loader.cpp" "$DIR/vp_vk_runtime.cpp" "$DIR/vp_gles_runtime.cpp" "$DIR/vp_main.cpp" \
    -lvulkan -lEGL -lGLESv3 -o "$DIR/build/vp_bench"

# 2. Build Android JNI shared library (arm64-v8a, minSdk 26+, ASR + Voiceprint GPU)
"$CXX" -O3 -std=c++17 -shared -fPIC -fvisibility=hidden -static-libstdc++ \
    -Wl,-z,max-page-size=16384 \
    -I"$DIR" -I"$DIR/build" \
    "$DIR/onnx_loader.cpp" "$DIR/vk_runtime.cpp" "$DIR/vk_gfx_runtime.cpp" "$DIR/gles_runtime.cpp" \
    "$DIR/vp_onnx_loader.cpp" "$DIR/vp_vk_runtime.cpp" "$DIR/vp_gles_runtime.cpp" \
    "$DIR/fbank.cpp" "$DIR/jni_bridge.cpp" \
    -lvulkan -lEGL -lGLESv3 -llog -o "$ROOT/app/src/main/jniLibs/arm64-v8a/libvk_asr.so"

"$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-strip" --strip-unneeded \
    "$ROOT/app/src/main/jniLibs/arm64-v8a/libvk_asr.so"

echo "Built CLI: $DIR/build/vk_onnx_bench ($(ls -lh "$DIR/build/vk_onnx_bench" | awk '{print $5}'))"
echo "Built JNI: $ROOT/app/src/main/jniLibs/arm64-v8a/libvk_asr.so ($(ls -lh "$ROOT/app/src/main/jniLibs/arm64-v8a/libvk_asr.so" | awk '{print $5}'))"
