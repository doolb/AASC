#!/bin/sh
# 只在本脚本启动的 X11 上采集、读写剪贴板和发送输入。没有测试显示器时必须失败。
set -eu
cd "$(dirname "$0")/.."
umask 077
for tool in Xvnc xauth xdpyinfo xclock xclip xsetroot xrandr ffmpeg openssl; do
    command -v "$tool" >/dev/null || { echo "桌面自测需要 $tool" >&2; exit 1; }
done
root=$(mktemp -d /tmp/vd-test-display.XXXXXXXX)
children=""
cleanup() {
    for pid in $children; do kill "$pid" 2>/dev/null || :; done
    for pid in $children; do wait "$pid" 2>/dev/null || :; done
    # 目录是本次 mktemp 的私有测试目录，不使用用户提供的路径。
    case "$root" in /tmp/vd-test-display.????????) rm -rf -- "$root";; esac
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
n=$((($$ % 8000) + 100))
while [ -e "/tmp/.X11-unix/X$n" ] || [ -e "/tmp/.X$n-lock" ]; do n=$((n+1)); done
export DISPLAY=":$n" XAUTHORITY="$root/auth" VD_TEST_ISOLATED_X11="$root"
touch "$XAUTHORITY"
xauth -f "$XAUTHORITY" add "$DISPLAY" . "$(openssl rand -hex 16)"
# RFB 禁止 TCP。Unix 套接字位于 0700 私有目录内，X11 本身也要求独立 Cookie。
Xvnc "$DISPLAY" -rfbport -1 -localhost -rfbunixpath "$root/rfb" -rfbunixmode 0600 \
    -nolisten tcp -auth "$XAUTHORITY" -geometry 800x600 -depth 24 -SecurityTypes None -noreset >"$root/x.log" 2>&1 &
xpid=$!
children="$xpid"
export VD_TEST_X_PID="$xpid"
# 共享构建机首次加载 Xvnc 或 PipeWire 可能较慢。仅等候测试依赖，产品时限保持原值。
for i in $(seq 1 600); do
    kill -0 "$xpid" 2>/dev/null || { cat "$root/x.log" >&2; exit 1; }
    if [ -S "$root/rfb" ] && xdpyinfo >/dev/null 2>&1; then break; fi
    sleep 0.05
done
[ -S "$root/rfb" ] && xdpyinfo >/dev/null || { cat "$root/x.log" >&2; exit 1; }
xsetroot -solid '#315481'
xclock -update 1 -geometry 230x230+100+100 >"$root/clock.log" 2>&1 &
children="$! $children"
# 隔离音频服务、用户配置和 D-Bus。使用只做路由的 policy profile，绝不打开系统音频设备。
export PIPEWIRE_RUNTIME_DIR="$root" XDG_RUNTIME_DIR="$root" PULSE_SERVER="unix:$root/pulse/native"
export VD_TEST_AUDIO=false VD_TEST_TYPING=false VD_TEST_DESKTOP_RELAY_ONLY=false
if [ "${1:-}" = --audio ]; then
    export XDG_CONFIG_HOME="$root/config" XDG_STATE_HOME="$root/state"
    pipewire >"$root/pw.log" 2>&1 &
    children="$! $children"
    dbus-run-session -- wireplumber -p policy >"$root/policy.log" 2>&1 &
    children="$! $children"
    pipewire-pulse >"$root/pulse.log" 2>&1 &
    children="$! $children"
    for i in $(seq 1 600); do
        if pactl info >/dev/null 2>&1; then break; fi
        sleep 0.05
    done
    pactl load-module module-null-sink sink_name=vd-test >/dev/null
    for i in $(seq 1 600); do
        if [ "$(pactl get-default-sink)" = vd-test ]; then break; fi
        pactl set-default-sink vd-test 2>/dev/null || :
        sleep 0.05
    done
    [ "$(pactl get-default-sink)" = vd-test ] || { cat "$root/policy.log" >&2; exit 1; }
    # 固定幅度的非音乐测试脉冲，只送至进程私有的空输出。
    python3 -c 'import sys
while True: sys.stdout.buffer.write((b"\x01\x01" * 48 + b"\x00" * 1824) * 16)' 2>/dev/null |
        pacat --playback --device=vd-test --rate=48000 --channels=2 --format=s16le >"$root/play.log" 2>&1 &
    children="$! $children"
    export VD_TEST_AUDIO=true
    shift
fi
if [ "${1:-}" = --typing ]; then
    python3 -c 'import gi; gi.require_version("Gtk","3.0")'
    export VD_TEST_TYPING=true
    shift
fi
if [ "${1:-}" = --relay-only ]; then
    export VD_TEST_DESKTOP_RELAY_ONLY=true
    shift
fi
if [ "$#" != 0 ]; then
    # 成品测试只使用唯一的临时 X11、回环和关闭音频的配置，禁止混用其他实验模式。
    [ "$1" = --binary ] && [ -x "${2:-}" ] && [ -f "${2:-}" ] &&
        [ "$VD_TEST_AUDIO:$VD_TEST_TYPING:$VD_TEST_DESKTOP_RELAY_ONLY" = false:false:false ] &&
        { [ "$#" = 2 ] || { [ "$#" = 3 ] && [ "$3" = --warmup ]; }; } ||
        { echo "可按顺序指定 --audio、--typing，或单独指定 --relay-only 或 --binary 文件 [--warmup]" >&2; exit 1; }
fi
if [ "${VD_TEST_SKIP_BUILD:-0}" = 1 ]; then
    # 无出口环境只调用预先构建的测试。不能用 exec 覆盖负责回收本次 Xvnc 的 shell。
    config=${VD_TEST_CONFIGURATION:-Release}
    case "$config" in Release|Debug) ;; *) echo "无效的自测配置" >&2; exit 2 ;; esac
    dotnet "tests/ServerTests/bin/$config/net10.0/ServerTests.dll" --desktop "$@"
else
    npm test -- --desktop "$@"
fi
