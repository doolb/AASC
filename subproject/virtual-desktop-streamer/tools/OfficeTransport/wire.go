package main

import (
	"context"
	"encoding/binary"
	"github.com/quic-go/quic-go"
	"io"
	"sync"
	"time"
)

// 管道和可靠流都使用五字节头。校验方向、逻辑流和长度后才分配内存。
const (
	initKind   byte = 1
	candidates byte = 2
	ready      byte = 3
	failure    byte = 4
	control    byte = 10
	display    byte = 11
	bulkJSON   byte = 12
	bulkBytes  byte = 13
	fence      byte = 14
	audio      byte = 20
	pointer    byte = 21
)

type record struct {
	kind byte
	data []byte
}

func limit(kind byte) int {
	switch kind {
	case initKind, candidates, ready, failure:
		return 32 * 1024
	case control:
		return 256 * 1024
	case display:
		return 96*1024 + 1
	case bulkBytes, bulkJSON:
		return 10 * 1024 * 1024
	case fence:
		return 2 * 1024
	case audio, pointer:
		return 1100
	default:
		return 0
	}
}
func lane(kind byte) byte {
	switch kind {
	case fence:
		return control
	case bulkBytes:
		return bulkJSON
	default:
		return kind
	}
}
func allowed(kind byte, fromServer bool) bool {
	switch kind {
	case audio, display:
		return fromServer
	case pointer, fence:
		return !fromServer
	case control, bulkBytes, bulkJSON:
		return true
	default:
		return false
	}
}
func readRecord(r io.Reader, valid func(byte) bool) (record, error) {
	var head [5]byte
	if _, err := io.ReadFull(r, head[:]); err != nil {
		return record{}, err
	}
	k := head[0]
	n := binary.BigEndian.Uint32(head[1:])
	if n == 0 || n > uint32(limit(k)) || !valid(k) {
		return record{}, errInvalid
	}
	buf := make([]byte, int(n))
	_, err := io.ReadFull(r, buf)
	return record{k, buf}, err
}
func writeRecord(w io.Writer, r record) error {
	var head [5]byte
	head[0] = r.kind
	binary.BigEndian.PutUint32(head[1:], uint32(len(r.data)))
	if _, err := w.Write(head[:]); err != nil {
		return err
	}
	_, err := w.Write(r.data)
	return err
}

// 鼠标位置可以合并，按下、松开和相对移动不能丢。
// 每个可靠指针事件推进一个代次。迟到的数据报不能把光标拉回点击前的位置，
// 抢先到达的下一代移动暂存一条，直到按键已交给 Windows。
type output struct {
	sync.Mutex
	dst             io.Writer
	epoch, position uint32
	pending         []byte
}

func (o *output) emit(r record) error {
	o.Lock()
	defer o.Unlock()
	if err := writeRecord(o.dst, r); err != nil {
		return err
	}
	if r.kind == fence {
		o.epoch++
		if o.pending != nil && binary.BigEndian.Uint32(o.pending[5:]) == o.epoch {
			d := o.pending
			o.pending = nil
			return o.move(d)
		}
	}
	return nil
}
func (o *output) move(d []byte) error {
	seq, epoch := binary.BigEndian.Uint32(d[1:]), binary.BigEndian.Uint32(d[5:])
	if epoch < o.epoch || seq <= o.position {
		return nil
	}
	if epoch > o.epoch {
		if epoch-o.epoch > 512 {
			return errInvalid
		}
		if o.pending == nil || seq > binary.BigEndian.Uint32(o.pending[1:]) {
			o.pending = append([]byte(nil), d...)
		}
		return nil
	}
	o.position = seq
	return writeRecord(o.dst, record{pointer, d[9:]})
}

func (o *output) datagrams(ctx context.Context, c *quic.Conn, server bool) error {
	for {
		d, e := c.ReceiveDatagram(ctx)
		if e != nil {
			return e
		}
		if len(d) < 10 || len(d) > 1109 {
			return errInvalid
		}
		switch {
		case d[0] == pointer && server:
			o.Lock()
			e = o.move(d)
			o.Unlock()
		case d[0] == audio && !server:
			// 音频序号交给接收端处理乱序和 Opus 丢包补偿。
			copy(d[5:9], d[1:5])
			e = o.emit(record{audio, d[5:]})
		default:
			return errInvalid
		}
		if e != nil {
			return e
		}
	}
}

func (o *output) accept(ctx context.Context, c *quic.Conn, server bool, fail func(error)) error {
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
		if opened[id] || (id != control && id != bulkJSON && id != display) || !allowed(id, !server) {
			return errInvalid
		}
		opened[id] = true
		go func() {
			for {
				r, e := readRecord(stream, func(k byte) bool { return lane(k) == id && allowed(k, !server) })
				if e == nil {
					e = o.emit(r)
				}
				if e != nil {
					fail(e)
					return
				}
			}
		}()
	}
}
func sendLane(ctx context.Context, c *quic.Conn, id byte, q <-chan record) error {
	var stream *quic.SendStream
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case r := <-q:
			if stream == nil {
				var err error
				stream, err = c.OpenUniStreamSync(ctx)
				if err != nil {
					return err
				}
				if _, err = stream.Write([]byte{id}); err != nil {
					return err
				}
			}
			_ = stream.SetWriteDeadline(time.Now().Add(25 * time.Second))
			if err := writeRecord(stream, r); err != nil {
				return err
			}
		}
	}
}

func transmit(ctx context.Context, c *quic.Conn, src io.Reader, server bool, queues map[byte]chan record) error {
	var seq, epoch uint32
	for {
		r, e := readRecord(src, func(k byte) bool { return allowed(k, server) })
		if e != nil {
			return e
		}
		if r.kind == pointer || r.kind == audio {
			seq++
			packet := make([]byte, 9+len(r.data))
			packet[0] = r.kind
			binary.BigEndian.PutUint32(packet[1:], seq)
			binary.BigEndian.PutUint32(packet[5:], epoch)
			copy(packet[9:], r.data)
			if err := c.SendDatagram(packet); err != nil {
				return err
			}
			continue
		}
		if r.kind == fence {
			epoch++
		}
		select {
		case queues[lane(r.kind)] <- r:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}

func pump(c *quic.Conn, src io.Reader, out *output, server bool) error {
	ctx, cancel := context.WithCancel(c.Context())
	defer cancel()
	failures := make(chan error, 1)
	fail := func(e error) {
		select {
		case failures <- e:
		default:
		}
	}
	queues := map[byte]chan record{control: make(chan record, 32), bulkJSON: make(chan record, 1), display: make(chan record, 8)}
	for id, queue := range queues {
		go func() { fail(sendLane(ctx, c, id, queue)) }()
	}
	go func() { fail(transmit(ctx, c, src, server, queues)) }()
	go func() { fail(out.accept(ctx, c, server, fail)) }()
	go func() { fail(out.datagrams(ctx, c, server)) }()
	select {
	case e := <-failures:
		return e
	case <-ctx.Done():
		return ctx.Err()
	}
}
