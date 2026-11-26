#!/bin/sh
set -eu

if [ "$#" -ne 1 ] || [ ! -f "$1" ]; then
  echo '用法：build-export.sh <导出的 csproj 路径>' >&2
  exit 2
fi
# 反编译器显式列出资源，关闭 SDK 的默认资源收集，避免重复。
exec dotnet build "$1" -p:EnableWindowsTargeting=true -p:EnableDefaultEmbeddedResourceItems=false -p:UseSharedCompilation=false
