#!/bin/sh
set -eu
# 广播验收仅在独立命名空间的模拟网卡内执行，不改开发机网卡或接触真实局域网。
npm --prefix ../virtual-desktop-streamer run build:browser-media
exec unshare --user --map-root-user --net --pid --fork --kill-child --mount-proc sh -ec '
  ip link set lo up
  ip link add vdwoltest type dummy
  ip link set vdwoltest address 02:00:00:00:00:01
  ip addr add 192.168.6.41/24 broadcast + dev vdwoltest
  ip link set vdwoltest up
  ip route add default via 192.168.6.1
  VD_WAKE_LAB=1 node --test --test-name-pattern=唤醒互通 tests/rendezvous.test.cjs
'
