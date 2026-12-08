#!/bin/sh
# 所有生成物保存在实验缓存中；没有对应 npm script，因此直接调用本机构建工具。
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
BUNDLE="$ROOT/.cache/vocoder-vk"
mkdir -p "$BUNDLE"
for name in element conv gru_project gru_recur; do
    glslc --target-env=vulkan1.1 -O -Werror "$ROOT/shaders/vocoder_$name.comp" -o "$BUNDLE/$name.spv"
    glslc --target-env=vulkan1.1 -O -Werror -DFP16_WEIGHTS=1 "$ROOT/shaders/vocoder_$name.comp" -o "$BUNDLE/${name}_fp16.spv"
done
g++ -std=c++17 -O3 -Wall -Wextra -Wpedantic -Werror "$ROOT/vulkan_vocoder_bench.cpp" -lvulkan -o "$BUNDLE/vulkan_vocoder_bench"
printf '%s\n' "Built: $BUNDLE/vulkan_vocoder_bench"
