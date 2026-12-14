#!/usr/bin/env bash
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
NDK_BIN="/opt/android-sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin"

build_wasm() {
    local out_file="$1"
    shift
    local tmp_obj="$DIR/tmp_$(basename "$out_file").o"
    clang++ --target=wasm32 -O3 -ffast-math -fno-exceptions -fno-rtti -nostdlib "$@" \
        -c "$DIR/md_cloth_simd.cpp" -o "$tmp_obj"
    "$NDK_BIN/lld" -flavor wasm --no-entry --export-all --initial-memory=8388608 --max-memory=33554432 \
        "$tmp_obj" -o "$out_file"
    rm -f "$tmp_obj"
}

build_wasm "$DIR/md-cloth-simd.wasm" -msimd128
build_wasm "$DIR/md-cloth-scalar.wasm" -mno-simd128

ls -lh "$DIR/md-cloth-simd.wasm" "$DIR/md-cloth-scalar.wasm"
