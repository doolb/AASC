#!/usr/bin/env bash
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
OUT="$DIR/../web-dist/js/vendor/wasm-pgs"
mkdir -p "$OUT"
NDK_BIN="/opt/android-sdk/ndk/28.2.13676358/toolchains/llvm/prebuilt/linux-x86_64/bin"

clang++ --target=wasm32 -msimd128 -O3 -ffast-math -fno-exceptions -fno-rtti -nostdlib \
    -c "$DIR/ammo_pgs_simd.cpp" -o "$DIR/ammo_pgs_simd.o"

"$NDK_BIN/lld" -flavor wasm --no-entry --export-all --initial-memory=4194304 --max-memory=8388608 \
    "$DIR/ammo_pgs_simd.o" -o "$OUT/ammo-pgs-simd.wasm"

rm -f "$DIR/ammo_pgs_simd.o"
ls -lh "$OUT/ammo-pgs-simd.wasm"
