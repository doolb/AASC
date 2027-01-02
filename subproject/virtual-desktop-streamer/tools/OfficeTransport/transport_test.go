package main

import (
	"bytes"
	"crypto/x509"
	"encoding/binary"
	"encoding/json"
	"io"
	"testing"
	"time"
)

func TestOutOfOrderPointer(t *testing.T) {
	var sink bytes.Buffer
	o := &output{dst: &sink}
	move := func(seq, epoch uint32) {
		b := make([]byte, 10)
		b[0] = pointer
		binary.BigEndian.PutUint32(b[1:], seq)
		binary.BigEndian.PutUint32(b[5:], epoch)
		b[9] = byte(seq)
		if e := o.move(b); e != nil {
			t.Fatal(e)
		}
	}
	move(2, 0)
	move(1, 0)
	move(5, 1)
	move(4, 1)
	if err := o.emit(record{fence, []byte{3}}); err != nil {
		t.Fatal(err)
	}
	move(6, 0)
	for _, v := range []byte{2, 3, 5} {
		r, e := readRecord(&sink, func(byte) bool { return true })
		if e != nil || len(r.data) != 1 || r.data[0] != v {
			t.Fatalf("顺序错误 %v", v)
		}
	}
	if sink.Len() != 0 {
		t.Fatal("迟到的坐标不能覆盖点击")
	}
}

// 用系统验证器和相同的端点身份验证手机快钟场景，过期或未生效的证书仍必须被拒绝。
func TestMobileClockSkew(t *testing.T) {
	end, err := identity()
	if err != nil {
		t.Fatal(err)
	}
	config, err := credentials(end, end.Certificate[0])
	if err != nil {
		t.Fatal(err)
	}
	leaf, err := x509.ParseCertificate(end.Certificate[0])
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	for _, delta := range []time.Duration{-104 * time.Second, 104 * time.Second, -6 * time.Minute, 25*time.Hour + time.Minute} {
		_, verifyErr := leaf.Verify(x509.VerifyOptions{Roots: config.RootCAs, DNSName: peerName, CurrentTime: now.Add(delta)})
		want := delta >= -5*time.Minute && delta <= 25*time.Hour
		if (verifyErr == nil) != want {
			t.Fatalf("证书时间偏差 %v 的校验结果不符，%v", delta, verifyErr)
		}
	}
}

func TestLimitsAndIdentity(t *testing.T) {
	for _, h := range [][]byte{{9, 0, 0, 0, 1, 0}, {control, 255, 255, 255, 255}, {control, 0, 0, 0, 0}, {display, 0, 0, 1, 1, 0}} {
		if _, e := readRecord(bytes.NewReader(h), func(byte) bool { return true }); e == nil {
			t.Fatal("越界帧")
		}
	}
	if allowed(display, false) || allowed(audio, false) || allowed(pointer, true) || allowed(fence, true) {
		t.Fatal("反向通道")
	}
	x, e := identity()
	if e != nil {
		t.Fatal(e)
	}
	if _, e = credentials(x, []byte("bad")); e == nil {
		t.Fatal("非法证书")
	}
	if _, e = newICE(settings{Relay: true, URL: "stun:127.0.0.1:3478"}); e == nil {
		t.Fatal("拒绝用 STUN 伪装 TURN")
	}
}

// 用系统真实 UDP 套接字和两个独立的 ICE Agent，禁止以管道代替网络路径。
type localEnd struct {
	in        *io.PipeWriter
	out       *io.PipeReader
	runResult chan string
}

func start(t *testing.T, server bool) *localEnd {
	r, w := io.Pipe()
	src, dst := io.Pipe()
	a := &localEnd{w, src, make(chan string, 1)}
	go func() { defer dst.Close(); defer r.Close(); a.runResult <- run(t.Context(), r, &output{dst: dst}) }()
	t.Cleanup(func() { w.Close(); src.Close() })
	data, _ := json.Marshal(settings{Server: server})
	a.write(t, initKind, data)
	return a
}
func (a *localEnd) write(t *testing.T, k byte, b []byte) {
	t.Helper()
	if err := writeRecord(a.in, record{k, b}); err != nil {
		t.Fatal(err)
	}
}
func (a *localEnd) read(t *testing.T, k byte) []byte {
	t.Helper()
	r, e := readRecord(a.out, func(byte) bool { return true })
	if e != nil {
		select {
		case result := <-a.runResult:
			t.Fatalf("进程状态 %s", result)
		default:
			t.Fatal(e)
		}
	}
	if r.kind != k {
		t.Fatalf("收到类型 %d，预期 %d", r.kind, k)
	}
	return r.data
}
func TestRealPeer(t *testing.T) {
	a, b := start(t, false), start(t, true)
	offer, answer := a.read(t, candidates), b.read(t, candidates)
	a.write(t, candidates, answer)
	b.write(t, candidates, offer)
	for _, end := range []*localEnd{a, b} {
		var r route
		if e := json.Unmarshal(end.read(t, ready), &r); e != nil || r.Relayed || r.Local != "host" {
			t.Fatal("实际路径有误", r)
		}
		t.Log(r)
	}
	for _, c := range []struct {
		k        byte
		n        int
		src, dst *localEnd
	}{
		{control, 88, a, b}, {display, 98305, b, a}, {bulkJSON, 72000, a, b}, {bulkBytes, 128000, b, a},
		{audio, 320, b, a}, {pointer, 320, a, b}, {fence, 275, a, b}, {pointer, 135, a, b}, {control, 64, b, a},
	} {
		packet := bytes.Repeat([]byte{c.k}, c.n)
		c.src.write(t, c.k, packet)
		received := c.dst.read(t, c.k)
		if c.k == audio {
			received = received[4:]
		}
		if !bytes.Equal(packet, received) {
			t.Fatalf("通道 %d 数据损坏", c.k)
		}
	}
	a.in.Close()
	b.in.Close()
	for _, end := range []*localEnd{a, b} {
		select {
		case <-end.runResult:
		case <-time.After(5 * time.Second):
			t.Fatal("进程未释放")
		}
	}
}

func startWithMode(t *testing.T, server bool, mode string) *localEnd {
	r, w := io.Pipe()
	src, dst := io.Pipe()
	a := &localEnd{w, src, make(chan string, 1)}
	go func() { defer dst.Close(); defer r.Close(); a.runResult <- run(t.Context(), r, &output{dst: dst}) }()
	t.Cleanup(func() { w.Close(); src.Close() })
	data, _ := json.Marshal(settings{Server: server, Mode: mode})
	a.write(t, initKind, data)
	return a
}

func TestRealTunnelPeer(t *testing.T) {
	a, b := startWithMode(t, false, "tunnel"), startWithMode(t, true, "tunnel")
	offer, answer := a.read(t, candidates), b.read(t, candidates)
	a.write(t, candidates, answer)
	b.write(t, candidates, offer)
	for _, end := range []*localEnd{a, b} {
		var r route
		if e := json.Unmarshal(end.read(t, ready), &r); e != nil || r.Relayed || r.Local != "host" {
			t.Fatal("实际路径有误", r)
		}
	}
	for _, c := range []struct {
		k        byte
		n        int
		src, dst *localEnd
	}{
		{tunnelMessaging, 128, a, b},
		{tunnelInput, 512, b, a},
		{tunnelVideo, 16385, b, a},
		{tunnelAudio, 1924, b, a},
		{tunnelDiscovery, 9, a, b},
		{tunnelPlugin, 4096, a, b},
		{tunnelForwardTcp, 16384, a, b},
		{tunnelForwardTcp, 16384, b, a},
		{tunnelForwardUdp, 1400, a, b},
		{tunnelForwardUdp, 8192, b, a},
	} {
		packet := bytes.Repeat([]byte{c.k}, c.n)
		c.src.write(t, c.k, packet)
		r, e := readTunnelRecord(c.dst.out, func(k byte) bool { return k == c.k })
		if e != nil || !bytes.Equal(packet, r.data) {
			t.Fatalf("隧道通道 %d 数据损坏: %v", c.k, e)
		}
	}
	a.in.Close()
	b.in.Close()
	for _, end := range []*localEnd{a, b} {
		select {
		case <-end.runResult:
		case <-time.After(5 * time.Second):
			t.Fatal("进程未释放")
		}
	}
}
