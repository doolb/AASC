#!/bin/sh
set -eu
# 开发机已有独立 Android workload 时复用它，其他机器使用显式指定或 PATH 中的 SDK。
dotnet_tool=${VD_ANDROID_DOTNET:-dotnet}
if [ -z "${VD_ANDROID_DOTNET:-}" ] && [ -x ../../.cache/vd-client-dotnet/dotnet ]; then dotnet_tool=../../.cache/vd-client-dotnet/dotnet; fi
npm run build:phone-gateway
# 只有显式选择发布任务才切换到既有 Release 出包参数。保留普通 Debug 和验证包命令。
if [ "${1:-}" = "--release" ]; then
    shift
    exec "$dotnet_tool" publish android/Client.Android.csproj -c Release -p:RunAOTCompilation=false -p:AndroidPackageFormats=apk "$@"
fi
exec "$dotnet_tool" build android/Client.Android.csproj -c Debug "$@"
