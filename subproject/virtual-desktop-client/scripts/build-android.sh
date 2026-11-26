#!/bin/sh
set -eu
# 开发机已有独立 Android workload 时复用它，其他机器使用显式指定或 PATH 中的 SDK。
dotnet_tool=${VD_ANDROID_DOTNET:-dotnet}
if [ -z "${VD_ANDROID_DOTNET:-}" ] && [ -x ../../.cache/vd-client-dotnet/dotnet ]; then dotnet_tool=../../.cache/vd-client-dotnet/dotnet; fi
exec "$dotnet_tool" build android/Client.Android.csproj -c Debug "$@"
