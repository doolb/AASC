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
    llm_q4_gemv_v2
    llm_q4_gemm_v2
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
    # v2 subgroup 着色器需 Vulkan 1.1 (SPIR-V 1.3)；其余通用着色器维持 Vulkan 1.0 兼容旧驱动
    if [[ "$s" == *_v2 ]]; then
        TARGET_ENV="vulkan1.1"
    else
        TARGET_ENV="vulkan1.0"
    fi
    glslangValidator -V --target-env "$TARGET_ENV" "$DIR/shaders/${s}.comp" -o "$DIR/build/${s}.spv" >/dev/null
    "$SPIRV_VAL" --target-env "$TARGET_ENV" "$DIR/build/${s}.spv"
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
