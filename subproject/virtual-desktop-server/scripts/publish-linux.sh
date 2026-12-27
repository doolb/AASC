#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
project=src/Server/VirtualDesktop.Server.csproj
if [ "$#" -eq 0 ]; then set -- linux-x64 linux-arm64; fi
mkdir -p artifacts
work=$(mktemp -d "$PWD/artifacts/.publish-XXXXXXXX")
# 仅清理由本次 mktemp 创建的目录，不扫描历史发布文件。
trap 'rm -rf -- "$work"' EXIT
for rid in "$@"; do
    case "$rid" in
        linux-x64|linux-arm64) ;;
        *) echo "不支持的 Linux 架构 $rid" >&2; exit 2 ;;
    esac
    name=vd-server-$rid
    out=$work/$name
    lock=$work/$rid.lock.json
    cp src/Server/packages.lock.json "$lock"
    dotnet publish "$project" --configuration Release --runtime "$rid" --self-contained true \
        -p:PublishTrimmed=false -p:DebugType=None -p:DebugSymbols=false \
        -p:NuGetLockFilePath="$lock" --output "$out"
    node scripts/verify-publish.cjs "$rid" "$out" "$lock"
    cp scripts/virtual-desktop-server.service scripts/virtual-desktop-server-x11.service \
        docs/usage/linux-server.md docs/usage/standalone-desktop.md "$out/"
    tar -czf "$work/$name.tar.gz" -C "$work" "$name"
    tar -tzf "$work/$name.tar.gz" >/dev/null
    (cd "$work" && sha256sum "$name.tar.gz" > "$name.tar.gz.sha256")
    mv "$work/$name.tar.gz" "$work/$name.tar.gz.sha256" artifacts/
    (cd artifacts && sha256sum -c "$name.tar.gz.sha256")
done
