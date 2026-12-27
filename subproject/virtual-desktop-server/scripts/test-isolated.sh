#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
# 先在正常环境还原依赖。测试命名空间只有回环和一张无默认路由的私网卡。
export VD_TEST_CONFIGURATION=${VD_TEST_CONFIGURATION:-Release}
case "$VD_TEST_CONFIGURATION" in
    Release|Debug) ;;
    *) echo "自测配置仅支持 Release 或 Debug" >&2; exit 2 ;;
esac
if [ "${VD_TEST_SKIP_BUILD:-0}" != 1 ]; then
    dotnet build tests/ServerTests/ServerTests.csproj -c "$VD_TEST_CONFIGURATION"
fi
exec unshare --user --map-root-user --net sh -eu -c '
    ip link set lo up
    ip link add testvd type dummy
    ip addr add 192.168.98.2/24 dev testvd
    ip link set testvd up
    unset DISPLAY WAYLAND_DISPLAY
    export VD_TEST_LAN=192.168.98.2
    if [ "$#" -eq 0 ]; then set -- --lan; fi
    case "$1" in
        --ipv6)
            ip -6 addr add fd12:3456:789a::a/64 dev testvd nodad
            export VD_TEST_LAN=fd12:3456:789a::a
            shift ;;
        --desktop-turn-fallback)
            export VD_TEST_TURN_TCP=1 VD_TEST_FALLBACK=1 VD_TEST_SKIP_BUILD=1
            exec sh scripts/test-desktop.sh --relay-only ;;
        --turn-tcp|--turn-fallback)
            export VD_TEST_TURN_TCP=1
            if [ "$1" = "--turn-fallback" ]; then export VD_TEST_FALLBACK=1; fi
            set -- --relay ;;
    esac
    exec dotnet "tests/ServerTests/bin/$VD_TEST_CONFIGURATION/net10.0/ServerTests.dll" "$@"
' -- "$@"
