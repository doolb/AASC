#!/bin/sh
# 使用与 server 回归一致的无 TCP Xvnc。不能在发起测试的用户桌面上设置显示器和剪贴板。
set -eu
cd "$(dirname "$0")/.."
for tool in Xvnc xauth xdpyinfo xrandr xclip openssl ffmpeg; do
    command -v "$tool" > /dev/null || { echo "缺少 $tool" >&2; exit 1; }
done
umask 077
root=$(mktemp -d /tmp/vd-isolated.XXXXXXXX)
xpid=''
cleanup() {
    if [ -n "$xpid" ]; then
        kill "$xpid" 2>/dev/null || :
        wait "$xpid" 2>/dev/null || :
    fi
    rm -f -- "$root/auth" "$root/rfb" "$root/x.log"
    rmdir "$root"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
n=$((100 + $$ % 8000))
while [ -e "/tmp/.X11-unix/X$n" ] || [ -e "/tmp/.X$n-lock" ]; do n=$((n + 1)); done
export DISPLAY=":$n" XAUTHORITY="$root/auth" PULSE_SERVER="unix:$root/no-audio"
touch "$XAUTHORITY"
xauth -f "$XAUTHORITY" add "$DISPLAY" . "$(openssl rand -hex 16)"
Xvnc "$DISPLAY" -geometry 800x600 -depth 24 -auth "$XAUTHORITY" -noreset -nolisten tcp \
    -rfbport -1 -localhost -rfbunixpath "$root/rfb" -rfbunixmode 0600 -SecurityTypes None >"$root/x.log" 2>&1 &
xpid=$!
export VD_ISOLATED_X_PID="$xpid"
for i in $(seq 1 400); do
    kill -0 "$xpid" 2>/dev/null || { cat "$root/x.log" >&2;exit 1; }
    if [ -S "$root/rfb" ] && xdpyinfo >/dev/null 2>&1; then break; fi
    sleep 0.05
done
[ -S "$root/rfb" ] && xdpyinfo >/dev/null || { cat "$root/x.log" >&2;exit 1; }
if [ "${1:-}" = "--fusion" ]; then
    for tool in openbox xprop xset python3; do
        command -v "$tool" > /dev/null || { echo "缺少 $tool" >&2; exit 1; }
    done
    python3 scripts/test-linux-fusion.py
    exit 0
fi
xrandr --setmonitor vdLeft 400/80x600/120+0+0 VNC-0
xrandr --setmonitor vdRight 400/80x600/120+400+0 none
xrandr --listactivemonitors
npm run test:unified -- --live --isolated
