#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
NDK="${ANDROID_NDK_HOME:-/opt/android-sdk/ndk/28.2.13676358}"
GLSLC="$NDK/shader-tools/linux-x86_64/glslc"
SPIRV_VAL="$NDK/shader-tools/linux-x86_64/spirv-val"

mkdir -p "$DIR/build"

SHADERS=(
    llm_q4_gemv
    llm_q4_gemm
    llm_rmsnorm
    llm_deltanet_conv
    llm_deltanet_recur
    llm_qk_rope
    llm_gqa_attn
    llm_swiglu
    llm_argmax
    llm_deepstack
)

for s in "${SHADERS[@]}"; do
    # Use SPIR-V 1.0 without aggressive NDK28 spirv-opt transforms (Adreno 540 Android 9 driver miscompiles glslc -O SPIR-V 1.3!)
    glslangValidator -V --target-env vulkan1.0 "$DIR/shaders/${s}.comp" -o "$DIR/build/${s}.spv" >/dev/null
    "$SPIRV_VAL" --target-env vulkan1.0 "$DIR/build/${s}.spv"
done

python3 - "$DIR/build" "${SHADERS[@]}" << 'PYEOF'
import sys, os, struct
build_dir = sys.argv[1]
shaders = sys.argv[2:]
out = os.path.join(build_dir, "llm_shaders_spv.h")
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

g++ -O3 -std=c++17 -pthread -DENABLE_GLES -I"$DIR" -I"$DIR/build" \
    "$DIR/qwen35_loader.cpp" "$DIR/qwen35_cpu.cpp" "$DIR/qwen35_vk.cpp" "$DIR/qwen35_gles.cpp" "$DIR/vk_llm_main.cpp" \
    -lvulkan -lEGL -lGLESv2 -o "$DIR/build/vk_llm_bench"

echo "Built: $DIR/build/vk_llm_bench ($(ls -lh "$DIR/build/vk_llm_bench" | awk '{print $5}'))"
