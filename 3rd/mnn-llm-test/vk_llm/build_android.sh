#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
NDK="${ANDROID_NDK_HOME:-/opt/android-sdk/ndk/28.2.13676358}"
CXX_AND="$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android26-clang++"

mkdir -p "$DIR/build_android"

"$CXX_AND" -O3 -std=c++17 -march=armv8-a -pthread -static-libstdc++ \
    -I"$DIR" -I"$DIR/build" \
    "$DIR/qwen35_loader.cpp" "$DIR/qwen35_cpu.cpp" "$DIR/qwen35_vk.cpp" "$DIR/qwen35_gles.cpp" "$DIR/vk_llm_main.cpp" \
    -o "$DIR/build_android/vk_llm_bench" -lvulkan -lEGL -lGLESv3 -lm -ldl

echo "Built: $DIR/build_android/vk_llm_bench ($(ls -lh "$DIR/build_android/vk_llm_bench" | awk '{print $5}'))"
