#!/bin/sh
set -eu

# 每次导出写入独立目录，避免覆盖已有实验结果和用户提供的原程序。
if [ "$#" -ne 2 ]; then
  echo '用法：export.sh <Streamer EXE 路径> <新输出目录>' >&2
  exit 2
fi
input_path=$(realpath "$1")
output_path=$(realpath -m "$2")
if [ ! -f "$input_path" ]; then echo '输入 EXE 不存在' >&2; exit 1; fi
if [ -e "$output_path" ]; then echo '输出目录已存在，请指定新目录' >&2; exit 1; fi
decompiler=${ILSPYCMD:-ilspycmd}
references=${VD_NET471_REFERENCES:-"$HOME/.nuget/packages/microsoft.netframework.referenceassemblies.net471/1.0.3/build/.NETFramework/v4.7.1"}
dependencies=${VD_STREAMER_DEPENDENCIES:-"$(dirname "$input_path")"}
if [ ! -d "$references" ]; then echo "缺少 .NET Framework 4.7.1 引用：$references" >&2; exit 1; fi
if [ ! -d "$dependencies" ]; then echo "缺少 Streamer 依赖目录：$dependencies" >&2; exit 1; fi
if ! command -v "$decompiler" >/dev/null 2>&1; then echo "找不到反编译器：$decompiler" >&2; exit 1; fi

# 将 Streamer 同目录及框架引用同时传给反编译器，降低错误的 ref 表达式。
DOTNET_ROLL_FORWARD=Major "$decompiler" --disable-updatecheck -p -o "$output_path" \
  -r "$dependencies" -r "$references" "$input_path"
