#!/bin/sh
# 运行时零第三方库；支持 x86-64、ARM64 及标准 C++17 标量构建。
set -eu
src_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
out=${1:-"$src_dir/../tts-server/models/pure-cpp/aasc_tts_worker"}
mkdir -p -- "$(dirname -- "$out")"
arch_flags=""
if [ "$(uname -m)" = "x86_64" ]; then arch_flags="-mssse3"; fi
g++ -std=c++17 -O2 -ftree-vectorize $arch_flags "$src_dir/aasc_tts_worker.cpp" -o "$out"
