#!/usr/bin/env bash
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
OUT_TEST="$DIR/../web-dist/js/vendor/wasm-pgs"
OUT_PROD="$DIR/../../../src/apps/web-mediacenter/ui/public/js/vendor/wasm-pgs"
mkdir -p "$OUT_TEST" "$OUT_PROD"
NDK_BIN="/opt/android-sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin"

build_wasm() {
    local out_file="$1"
    shift
    local tmp_obj="$DIR/tmp_$(basename "$out_file").o"
    clang++ --target=wasm32 -O3 -ffast-math -fno-exceptions -fno-rtti -nostdlib "$@" \
        -c "$DIR/ammo_pgs_simd.cpp" -o "$tmp_obj"
    "$NDK_BIN/lld" -flavor wasm --no-entry --export-all --initial-memory=4194304 --max-memory=8388608 \
        "$tmp_obj" -o "$out_file"
    rm -f "$tmp_obj"
}

# 测试端（含 PGS + XPBD 对比模式）
build_wasm "$OUT_TEST/ammo-pgs-simd.wasm" -msimd128
build_wasm "$OUT_TEST/ammo-pgs-scalar.wasm" -mno-simd128

# 正式显示端（纯 PGS 极简版，-DPGS_ONLY）
build_wasm "$OUT_PROD/ammo-pgs-simd.wasm" -msimd128 -DPGS_ONLY
build_wasm "$OUT_PROD/ammo-pgs-scalar.wasm" -mno-simd128 -DPGS_ONLY

ls -lh "$OUT_TEST/ammo-pgs-simd.wasm" "$OUT_TEST/ammo-pgs-scalar.wasm" "$OUT_PROD/ammo-pgs-simd.wasm" "$OUT_PROD/ammo-pgs-scalar.wasm"
