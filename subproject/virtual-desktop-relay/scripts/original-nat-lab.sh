#!/bin/sh
# 仅允许在测试脚本新建的用户、PID 和网络命名空间运行，绝不操作开发机网卡。
set -eu
[ "$$" = 1 ] && [ "$(id -u)" = 0 ] && [ -n "$(ip -o link show lo)" ] || exit 2
[ "$(ip -o link | wc -l)" = 1 ] || exit 2
assembly=$1
worker=$2
temp=$3
admin=$4
seconds=$(cat "$temp/duration")
hold=$((seconds+110))
if [ -f "$temp/retry-mode" ]; then hold=180; fi
ulimit -c 0
ip link set lo up
ip link add middle type bridge
ip address add 10.254.0.1/24 dev middle
ip link set middle up

# 每一侧使用独立路由器和独立终端。外侧只允许去中间网段，内侧只接收已建立的返回流。
create_side() {
  side=$1
  external=$((side + 1))
  unshare -n sh -c 'ip link set lo up; touch "$1"; exec sleep "$2"' -- "$temp/r$side" "$hold" &
  router=$!
  unshare -n sh -c 'ip link set lo up; touch "$1"; exec sleep "$2"' -- "$temp/e$side" "$hold" &
  endpoint=$!
  while [ ! -e "$temp/r$side" ] || [ ! -e "$temp/e$side" ]; do sleep 0.05; done
  ip link add "wan$side" type veth peer name outer netns "$router"
  ip link set "wan$side" master middle
  ip link set "wan$side" up
  ip link add inner netns "$router" type veth peer name eth0 netns "$endpoint"
  nsenter -t "$router" -n sh -eu -c '
    ip address add "10.254.0.$2/24" dev outer
    ip address add "10.$1.0.1/24" dev inner
    ip link set outer up
    ip link set inner up
    echo 1 > /proc/sys/net/ipv4/ip_forward
    nft add table ip lab
    nft add chain ip lab forward "{ type filter hook forward priority filter; policy drop; }"
    # 没有映射的入站包应被路由器丢弃，不能交给路由器本机 UDP 栈生成 ICMP 或反向连接跟踪。
    nft add chain ip lab input "{ type filter hook input priority filter; policy drop; }"
    nft add rule ip lab input iifname outer udp sport 1-65535 counter drop
    nft add chain ip lab nat "{ type nat hook postrouting priority srcnat; }"
    nft add rule ip lab nat oifname outer masquerade
    nft add rule ip lab forward iifname inner ip daddr 10.254.0.0/24 udp dport 3478 counter accept
    nft add rule ip lab forward iifname inner ip daddr "10.254.0.$((5 - $2))" udp dport 1-65535 counter accept
    nft add rule ip lab forward iifname inner ip daddr 10.254.0.0/24 counter accept
    nft add rule ip lab forward iifname outer ip saddr "10.254.0.$((5 - $2))" udp sport 1-65535 ct state established counter accept
    nft add rule ip lab forward iifname outer ip saddr 10.254.0.1 ct state established counter accept
  ' -- "$side" "$external"
  nsenter -t "$endpoint" -n sh -eu -c '
    ip address add "10.$1.0.2/24" dev eth0
    ip link set eth0 up
    ip route add default via "10.$1.0.1"
  ' -- "$side"
}
create_side 1
host=$endpoint
host_router=$router
create_side 2
client=$endpoint
client_router=$router
set --
mode=direct
if [ -f "$temp/turn-mode" ]; then
  mode=$(cat "$temp/turn-mode")
  # UDP 中转时只允许到达中间服务；TCP 中转额外禁止终端向外发送任何 UDP。
  for r in "$client_router" "$host_router"; do
    nsenter -t "$r" -n nft add chain ip lab cut "{ type filter hook forward priority -10; policy accept; }"
    if [ ! -f "$temp/manual" ]; then
      nsenter -t "$r" -n nft add rule ip lab cut iifname inner ip daddr != 10.254.0.1 counter drop
    fi
    nsenter -t "$r" -n nft insert rule ip lab forward iifname inner ip daddr 10.254.0.1 "$mode" dport 3479 counter accept
    if [ "$mode" = tcp ]; then
      nsenter -t "$r" -n nft insert rule ip lab forward iifname inner ip protocol udp counter drop
    fi
  done
  "${AASC_TURNSERVER:-turnserver}" -c "$temp/turn.conf" > "$temp/turn.log" 2>&1 &
  turn=$!
  sleep 0.5
  if ! kill -0 "$turn"; then echo "测试 coturn 未就绪，请检查 AASC_TURNSERVER"; exit 1; fi
  set -- --turn-url "turn:10.254.0.1:3479?transport=udp" --turn-secret-file "$temp/turn.key"
  if [ "$mode" = tcp ]; then set -- "$@" --turn-tcp-fallback enabled; fi
fi
node scripts/create-turn-lab-account.cjs "$temp"
node src/server.cjs --auth-accounts "$temp/lab-accounts.json" "$@" --listen 10.254.0.1 --port 38970 --cert "$temp/server.crt" --key "$temp/server.key" \
  --admin "$admin" --data "$temp/relay-state.json" --grant-key "$temp/grant.key" --rendezvous enabled \
  --stun-listen 10.254.0.1 --stun-port 3478 > "$temp/relay.log" &
relay=$!
while ! grep -q '设备目录已启动' "$temp/relay.log"; do kill -0 "$relay"; sleep 0.1; done
if [ -f "$temp/host-failed" ]; then
  # 仅替换本次实验的宿主入口。使用 exec 保留真实工作进程的 PID、标准输入和生命周期。
  # 只转接指定轮次的标准输出，既不落盘信令，也不改客户端、网关或线上工作进程。
  export VD_LAB_MEDIA="$worker"
  worker="$temp/BrowserMedia"
  cat > "$worker" <<'LAB_MEDIA'
#!/bin/bash
set -eu
dir=$(dirname "$0")
if [ "${1:-}" != --original-tunnel ]; then exec "$VD_LAB_MEDIA" "$@"; fi
count=$(<"$dir/host-failed")
for ((i=1; i<=count; i++)); do
  mkdir "$dir/failed-$i" 2>/dev/null || continue
  exec "$VD_LAB_MEDIA" "$@" > >(
    while IFS= read -r line; do
      printf '%s\n' "$line"
      if [[ $line == '{"type":"rtc.answer",'* ]]; then
        sleep 0.5
        printf '%s\n' '{"type":"rtc.error","data":null,"error":"original_ice_disconnected"}'
      fi
    done
  )
done
exec "$VD_LAB_MEDIA" "$@"
LAB_MEDIA
  chmod 700 "$worker"
fi
nsenter -t "$host" -n dotnet "$assembly" --nat-host "$worker" "$temp" &
host_process=$!
while [ ! -e "$temp/ready" ]; do kill -0 "$host_process"; sleep 0.1; done
if [ -f "$temp/retry-mode" ]; then
  # 只在两台实验路由器上丢弃彼此的 UDP。保留 STUN 和目录，确保测到的是 ICE 未通。
  for r in "$client_router" "$host_router"; do
    nsenter -t "$r" -n nft add chain ip lab retry "{ type filter hook forward priority -10; policy accept; }"
    nsenter -t "$r" -n nft add rule ip lab retry iifname inner ip daddr != 10.254.0.1 meta l4proto udp counter drop
  done
  (
    while [ ! -f "$temp/retry-ready" ]; do sleep 0.05; done
    for r in "$client_router" "$host_router"; do
      nsenter -t "$r" -n nft list chain ip lab retry >> "$temp/retry-counts"
      if [ "$(cat "$temp/retry-mode")" = restore ]; then
        nsenter -t "$r" -n nft flush chain ip lab retry
      fi
    done
    grep -E 'counter packets [1-9][0-9]* bytes .* drop' "$temp/retry-counts"
  ) &
  check_retry=$!
fi
if [ -f "$temp/recover" ] || [ -f "$temp/lost" ]; then
  # 只隔断本次实验两侧路由器的媒体流。保留网关和目录 TCP，避免把信令断开误当成 ICE 状态。
  (
    while [ ! -f "$temp/interrupt" ]; do sleep 0.05; done
    for r in "$client_router" "$host_router"; do
      nsenter -t "$r" -n nft add chain ip lab pause "{ type filter hook forward priority -20; policy accept; }"
      nsenter -t "$r" -n nft add rule ip lab pause meta l4proto udp counter drop
    done
    if [ -f "$temp/recover" ]; then
      sleep 10.5
      for r in "$client_router" "$host_router"; do nsenter -t "$r" -n nft flush chain ip lab pause; done
      touch "$temp/resumed"
    fi
  ) &
fi
if [ -f "$temp/switch" ]; then
  # 只触及本次新建且与开发机隔离的测试客户端。断掉旧反向路由，开放经过两侧 NAT 的直达路径。
  (
    while [ ! -e "$temp/switch-ready" ]; do sleep 0.1; done
    for r in "$client_router" "$host_router"; do nsenter -t "$r" -n nft flush chain ip lab cut; done
    nsenter -t "$client" -n ss -K dst 10.254.0.1 dport = 38970 > /dev/null
  ) &
fi
if ! nsenter -t "$client" -n dotnet "$assembly" --nat-client "$worker" "$temp"; then
  for r in "$client_router" "$host_router"; do
    nsenter -t "$r" -n nft list table ip lab
  done
  if [ -f "$temp/turn.log" ]; then
    # 失败只汇总 TURN 操作与错误号，不输出用户名或凭证。
    grep -Eio '(allocate|refresh|create_permission|createpermission|channel_bind|channelbind) processed[^,]*|error [0-9]{3}' "$temp/turn.log" | cut -c1-55 | sort | uniq -c || true
  fi
  exit 1
fi
if [ -f "$temp/quota" ]; then
  grep -Eqi 'error 486|allocation quota reached' "$temp/turn.log" || { echo '未观察到 TURN 分配配额耗尽'; exit 1; }
  echo "受控 TURN 配额耗尽时拒绝新通道通过"
  exit 0
fi
wait "$host_process"
if [ -f "$temp/retry-mode" ]; then
  test -f "$temp/retry-ready"
  wait "$check_retry"
  if [ "$(cat "$temp/retry-mode")" != restore ]; then exit 0; fi
fi
if [ "$seconds" -gt 0 ] && [ -f "$temp/turn.log" ]; then
  echo "TURN 长测统计，仅输出白名单状态的计数"
  grep -Eio '(allocate|refresh|create_permission|createpermission|channel_bind|channelbind) processed, success|error 438: stale nonce' "$temp/turn.log" | sort | uniq -c || true
  grep -Eio '(allocate|refresh|create_permission|createpermission|channel_bind|channelbind) processed[^,]*|error [0-9]{3}' "$temp/turn.log" | cut -c1-55 | sort | uniq -c || true
fi
pattern='udp sport .*counter packets [1-9][0-9]* bytes'
if [ "$mode" != direct ]; then pattern="$mode dport 3479 counter packets [1-9][0-9]* bytes"; fi
for r in "$client_router" "$host_router"; do
  nsenter -t "$r" -n nft list chain ip lab forward | grep -E "$pattern"
  if [ -f "$temp/switch" ] || [ -f "$temp/manual" ]; then
    nsenter -t "$r" -n nft list chain ip lab forward | grep -E 'udp sport .*counter packets [1-9][0-9]* bytes'
  fi
done
# 外层独立 PID 命名空间的 init 退出时连同所有测试进程一起释放。
echo "双 NAT 五通道与双向路由计数验收通过，模式 $mode"
