#!/bin/sh
# 只依赖系统 ORT/Sonic；产物写入已被忽略的预解密模型目录。
set -eu
src_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
out=${1:-"$src_dir/../tts-server/models/onnx-cpu/native_cpu_worker"}
mkdir -p -- "$(dirname -- "$out")"
g++ -std=c++17 -O3 -I/usr/include/onnxruntime "$src_dir/native_cpu_worker.cpp" -lonnxruntime -lsonic -o "$out"
