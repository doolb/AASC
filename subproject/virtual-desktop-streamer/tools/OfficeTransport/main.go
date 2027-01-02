// OfficeTransport 承载一条认证后的办公连接。进程之间不共享 ICE、TLS 身份或监听端口。
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"github.com/quic-go/quic-go"
	"io"
	"os"
	"time"
)

func configRecord(src io.Reader, kind byte, v any) error {
	r, err := readRecord(src, func(k byte) bool { return k == kind })
	if err != nil {
		return err
	}
	return json.Unmarshal(r.data, v)
}

func run(parent context.Context, src io.Reader, out *output) string {
	var s settings
	if configRecord(src, initKind, &s) != nil {
		return "invalid_config"
	}
	if s.Mode != "" && s.Mode != "office" && s.Mode != "tunnel" {
		return "invalid_config"
	}
	tunnelMode := s.Mode == "tunnel"
	cert, e := identity()
	if e != nil {
		return "identity_failed"
	}
	agent, e := newICE(s)
	if e != nil {
		return "ice_config"
	}
	defer agent.Close()
	ctx, cancel := context.WithTimeout(parent, 8*time.Second)
	local, mapped, e := gather(ctx, agent, cert)
	cancel()
	if e != nil {
		return "ice_gather"
	}
	jsonOffer, e := json.Marshal(local)
	if e != nil || len(jsonOffer) > limit(candidates) || out.emit(record{candidates, jsonOffer}) != nil {
		return "ice_gather"
	}
	var remote description
	if configRecord(src, candidates, &remote) != nil || addCandidates(agent, remote, s.Relay) != nil {
		return "peer_description"
	}
	tc, e := credentials(cert, remote.Certificate)
	if e != nil {
		return "peer_certificate"
	}
	ctx, cancel = context.WithTimeout(parent, 8*time.Second)
	socket, e := dialICE(ctx, agent, remote, s.Server)
	cancel()
	if e != nil {
		return "ice_unreachable"
	}
	pair, e := selected(agent, mapped, s.Relay)
	if e != nil {
		return "ice_path"
	}
	path := packetPath{socket, socket.RemoteAddr()}
	if path.peer == nil {
		return "ice_path"
	}
	transport := &quic.Transport{Conn: path}
	defer transport.Close()
	ctx, cancel = context.WithTimeout(parent, 7*time.Second)
	c, e := establish(ctx, transport, path, tc, s.Server, tunnelMode)
	cancel()
	if e != nil {
		return "quic_handshake"
	}
	defer c.CloseWithError(0, "")
	if !tunnelMode && !c.ConnectionState().SupportsDatagrams.Remote {
		return "no_datagrams"
	}
	if out.emit(record{ready, pair}) != nil {
		return ""
	}
	if tunnelMode {
		_ = pumpTunnel(c, src, out)
	} else {
		_ = pump(c, src, out, s.Server)
	}
	return ""
}

func main() {
	// 仅向父进程返回可分类的错误码，绝不打印候选地址、临时凭据、证书或媒体。
	out := &output{dst: os.Stdout}
	if code := run(context.Background(), bufio.NewReaderSize(os.Stdin, 32768), out); code != "" {
		_ = out.emit(record{failure, []byte(code)})
		os.Exit(1)
	}
}
