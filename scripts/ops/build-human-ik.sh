#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
out=src/apps/web-mediacenter/ui/public/js/vendor/human-ik
mkdir -p "$out"
obj=$(mktemp)
trap 'rm -f "$obj"' EXIT
# 独立编译，不链接 libc。允许构建机选择系统或 Android NDK 自带的链接器。
"${CXX:-clang++}" --target=wasm32 -O3 -msimd128 -ffreestanding -fno-exceptions -fno-rtti -c src/native/human-ik/solver.cpp -o "$obj"
linker=("${WASM_LD:-wasm-ld}")
if ! command -v "${linker[0]}" >/dev/null; then
    linker=("${ANDROID_NDK_HOME:-/opt/android-sdk/ndk/28.2.13676358}/toolchains/llvm/prebuilt/linux-x86_64/bin/lld" -flavor wasm)
fi
"${linker[@]}" --no-entry --strip-all --export=buffer --export=capacity --export=init --export=step --export-memory \
    --initial-memory=131072 --max-memory=131072 "$obj" -o "$out/human-ik-simd.wasm"

chmod 644 "$out/human-ik-simd.wasm"
