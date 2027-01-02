#!/usr/bin/env bash
# 只在新建的命名空间中使用两个不同的私网地址。没有物理接口，也不访问任何已连接的手机。
set -euo pipefail
ulimit -c 0
cd "$(dirname "$0")/.."
mkdir -p ../../tmp/ai
work="$(mktemp -d "$PWD/../../tmp/ai/vd-phone-lan-XXXXXXXX")"
trap 'rm -rf -- "$work"' EXIT
export TMPDIR="$work" DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1
dotnet build tests/NativeDesktopSmoke -p:NuGetAudit=false -o "$work/bin"
unshare --user --map-root-user --net -- bash -ceu '
    ip link set dev lo up
    ip address add 192.168.226.10/32 dev lo
    ip address add 192.168.226.11/32 dev lo
    ip route replace local 192.168.226.10/32 dev lo table local src 192.168.226.11
    ip route get 192.168.226.10 | grep -F "src 192.168.226.11"
    dotnet "$TMPDIR/bin/NativeDesktopSmoke.dll" phone-lan
'
echo "PASS 两个隔离私网地址，手机网关身份、设备档案、选屏和切换"
