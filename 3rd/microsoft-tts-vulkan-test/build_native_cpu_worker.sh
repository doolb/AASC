#!/bin/sh
# 只依赖系统 ORT/Sonic；产物写入已被忽略的预解密模型目录。
set -eu
src_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
out=${1:-"$src_dir/../tts-server/models/onnx-cpu/native_cpu_worker"}
mkdir -p -- "$(dirname -- "$out")"
arch_flags=""
if [ "$(uname -m)" = "x86_64" ]; then arch_flags="-mssse3"; fi
g++ -std=c++17 -O3 $arch_flags -I/usr/include/onnxruntime "$src_dir/native_cpu_worker.cpp" -lonnxruntime -lsonic -o "$out"
