#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
OUT_X64="$DIR/out/x64"
OUT_X86="$DIR/out/x86"
mkdir -p "$OUT_X64" "$OUT_X86"

echo "[1/3] Running portable C pack/ABI unit test..."
TMP_TEST="$(mktemp /tmp/test_wintab_pack.XXXXXX)"
trap 'rm -f "$TMP_TEST"' EXIT
gcc -std=c11 -O2 -Wall -Wextra -Werror "$DIR/test_wintab_pack.c" -lm -o "$TMP_TEST"
"$TMP_TEST"

echo "[2/3] Cross-compiling x64/wintab32.dll..."
x86_64-w64-mingw32-gcc -std=c11 -O2 -Wall -Wextra -Werror -shared \
    "$DIR/wintab32.c" "$DIR/wintab32.def" \
    -static-libgcc -luser32 -lkernel32 -lm \
    -o "$OUT_X64/wintab32.dll"

echo "[3/3] Cross-compiling x86/wintab32.dll..."
i686-w64-mingw32-gcc -std=c11 -O2 -Wall -Wextra -Werror -shared \
    "$DIR/wintab32.c" "$DIR/wintab32.def" \
    -static-libgcc -Wl,--kill-at -luser32 -lkernel32 -lm \
    -o "$OUT_X86/wintab32.dll"

echo "Built artifacts:"
ls -lh "$OUT_X64/wintab32.dll" "$OUT_X86/wintab32.dll"
