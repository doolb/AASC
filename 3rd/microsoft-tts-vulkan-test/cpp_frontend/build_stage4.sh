#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
OUT_DIR="$ROOT_DIR/.cache/cpp_frontend"
mkdir -p "$OUT_DIR"

CXX="${CXX:-g++}"
FLAGS="-std=c++17 -O2 -Wall -Wextra -Wpedantic -Wno-unused-function"

echo "[build_stage4] 编译 release 版 test_stage4..."
$CXX $FLAGS -o "$OUT_DIR/test_stage4" "$SCRIPT_DIR/test_stage4.cpp"

if [[ "${WITH_ASAN:-0}" == "1" ]]; then
    echo "[build_stage4] 编译 ASan/UBSan 版 test_stage4_asan..."
    $CXX -std=c++17 -O1 -g -fsanitize=address,undefined -fno-omit-frame-pointer \
        -Wall -Wextra -Wpedantic -Wno-unused-function \
        -o "$OUT_DIR/test_stage4_asan" "$SCRIPT_DIR/test_stage4.cpp"
fi

if [[ "${WITH_ANDROID:-0}" == "1" ]]; then
    NDK_BIN="${ANDROID_NDK_BIN:-/opt/android-sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin}"
    ANDROID_CXX="$NDK_BIN/aarch64-linux-android24-clang++"
    if [[ ! -x "$ANDROID_CXX" ]]; then
        echo "[build_stage4] 找不到 Android NDK 编译器: $ANDROID_CXX" >&2
        exit 1
    fi
    echo "[build_stage4] 交叉编译 Android ARM64 (API 24) test_stage4_android..."
    "$ANDROID_CXX" $FLAGS -static-libstdc++ -o "$OUT_DIR/test_stage4_android" "$SCRIPT_DIR/test_stage4.cpp"
    file "$OUT_DIR/test_stage4_android"
fi

echo "[build_stage4] 完成。"
