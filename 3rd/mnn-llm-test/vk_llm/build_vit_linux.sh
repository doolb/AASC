#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
AASC_ROOT="$(cd "$DIR/../../.." && pwd)"
NDK="${ANDROID_NDK_HOME:-/opt/android-sdk/ndk/28.2.13676358}"
SPIRV_VAL="$NDK/shader-tools/linux-x86_64/spirv-val"

mkdir -p "$DIR/build"

SHADERS=(
    vit_resize_patchify
    vit_q4_gemm_v2
    vit_pos_embed
    vit_layernorm
    vit_rope2d
    vit_attn
)

for s in "${SHADERS[@]}"; do
    TARGET_ENV="vulkan1.1"
    glslangValidator -V --target-env "$TARGET_ENV" "$DIR/shaders/${s}.comp" -o "$DIR/build/${s}.spv" >/dev/null
    "$SPIRV_VAL" --target-env "$TARGET_ENV" "$DIR/build/${s}.spv"
done

python3 - "$DIR/build" "${SHADERS[@]}" << 'PYEOF'
import sys, os, struct
build_dir = sys.argv[1]
shaders = sys.argv[2:]
out = os.path.join(build_dir, "vit_shaders_spv.h")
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

g++ -O3 -std=c++17 -pthread \
    -I"$DIR" -I"$DIR/build" \
    -I"$AASC_ROOT/build/third_party/MNN/schema/current" \
    -I"$AASC_ROOT/build/third_party/MNN/3rd_party/flatbuffers/include" \
    "$DIR/qwen35_vit_loader.cpp" "$DIR/qwen35_vit_vk.cpp" "$DIR/vk_vit_main.cpp" \
    -lvulkan -o "$DIR/build/vk_vit_bench"

echo "Built: $DIR/build/vk_vit_bench ($(ls -lh "$DIR/build/vk_vit_bench" | awk '{print $5}'))"
