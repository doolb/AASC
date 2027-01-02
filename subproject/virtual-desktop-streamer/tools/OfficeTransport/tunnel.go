package main

import (
	"context"
	"encoding/binary"
	"github.com/quic-go/quic-go"
	"io"
	"time"
)

// 通用多路隧道通道号（30..37），复用与办公模式完全相同的 5 字节帧头与 pion/ice/v4 IPv4+IPv6 双栈握手。
const (
	tunnelMessaging  byte = 30
	tunnelInput      byte = 31
	tunnelVideo      byte = 32
	tunnelAudio      byte = 33
	tunnelDiscovery  byte = 34
	tunnelPlugin     byte = 35
	tunnelForwardTcp byte = 36
	tunnelForwardUdp byte = 37
)

const tunnelMaxFrame = 32 * 1024

func isTunnelKind(k byte) bool {
	return k >= tunnelMessaging && k <= tunnelForwardUdp
}

func readTunnelRecord(r io.Reader, valid func(byte) bool) (record, error) {
	var head [5]byte
	if _, err := io.ReadFull(r, head[:]); err != nil {
		return record{}, err
	}
	k := head[0]
	n := binary.BigEndian.Uint32(head[1:])
	if n == 0 || n > tunnelMaxFrame || !valid(k) {
		return record{}, errInvalid
	}
	buf := make([]byte, int(n))
	_, err := io.ReadFull(r, buf)
	return record{k, buf}, err
}

func (o *output) acceptTunnel(ctx context.Context, c *quic.Conn, fail func(error)) error {
	opened := map[byte]bool{}
	for {
		stream, e := c.AcceptUniStream(ctx)
		if e != nil {
			return e
		}
		var h [1]byte
		_ = stream.SetReadDeadline(time.Now().Add(8 * time.Second))
		if _, e = io.ReadFull(stream, h[:]); e != nil {
			return e
		}
		_ = stream.SetReadDeadline(time.Time{})
		id := h[0]
		if opened[id] || !isTunnelKind(id) {
			return errInvalid
		}
		opened[id] = true
		go func(channelId byte, s *quic.ReceiveStream) {
			for {
				r, err := readTunnelRecord(s, func(k byte) bool { return k == channelId })
				if err == nil {
					err = o.emit(r)
				}
				if err != nil {
					fail(err)
					return
				}
			}
		}(id, stream)
	}
}

func transmitTunnel(ctx context.Context, src io.Reader, queues map[byte]chan record) error {
	for {
		r, e := readTunnelRecord(src, isTunnelKind)
		if e != nil {
			return e
		}
		q := queues[r.kind]
		// ForwardUdp 队列满时直接丢弃新包，防止阻塞控制/音视频/TCP 转发。
		if r.kind == tunnelForwardUdp {
			select {
			case q <- r:
			default:
			}
			continue
		}
		select {
		case q <- r:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}

func pumpTunnel(c *quic.Conn, src io.Reader, out *output) error {
	ctx, cancel := context.WithCancel(c.Context())
	defer cancel()
	failures := make(chan error, 1)
	fail := func(e error) {
		select {
		case failures <- e:
		default:
		}
	}
	queues := map[byte]chan record{
		tunnelMessaging:  make(chan record, 64),
		tunnelInput:      make(chan record, 64),
		tunnelVideo:      make(chan record, 64),
		tunnelAudio:      make(chan record, 32),
		tunnelDiscovery:  make(chan record, 32),
		tunnelPlugin:     make(chan record, 64),
		tunnelForwardTcp: make(chan record, 64),
		tunnelForwardUdp: make(chan record, 32),
	}
	for id, queue := range queues {
		go func(channelId byte, q chan record) { fail(sendLane(ctx, c, channelId, q)) }(id, queue)
	}
	go func() { fail(transmitTunnel(ctx, src, queues)) }()
	go func() { fail(out.acceptTunnel(ctx, c, fail)) }()
	select {
	case e := <-failures:
		return e
	case <-ctx.Done():
		return ctx.Err()
	}
}
