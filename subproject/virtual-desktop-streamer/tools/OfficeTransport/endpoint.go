package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"math/big"
	"net"
	"strings"
	"time"

	"github.com/pion/ice/v4"
	"github.com/pion/stun/v4"
	"github.com/quic-go/quic-go"
)

// ICE 只在本进程打开 UDP 套接字。短期 TURN 密钥经私有管道给本端，永不装入信令。
type settings struct {
	Server     bool
	Relay      bool
	URL        string
	Username   string
	Credential string
	Mode       string
}

type description struct {
	Ufrag       string   `json:"ufrag"`
	Password    string   `json:"password"`
	Certificate []byte   `json:"certificate"`
	Candidates  []string `json:"candidates"`
}

type route struct {
	Local    string `json:"local"`
	Remote   string `json:"remote"`
	IPv6     bool   `json:"ipv6"`
	Relayed  bool   `json:"relayed"`
	SameHost bool   `json:"sameHost"`
	Mapped   int    `json:"mapped"`
}

var errInvalid = errors.New("invalid office transport input")

const peerName = "office.aasc.invalid"

// 一次 ICE 协商只接受该次双向 TLS 信令提供的证书，拒绝系统信任的其他同名证书。
// 证书密钥不出本进程。两端均要求证书并核对协商得到的叶证书。
func identity() (tls.Certificate, error) {
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return tls.Certificate{}, err
	}
	now := time.Now()
	// 手机可能比电脑快一两分钟。仅将这次临时证书的起始时刻提前，不改到期时刻、
	// 双向校验或信令固定的对端身份。目录设备证书和权限仍按原规则检查。
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1), NotBefore: now.Add(-5 * time.Minute), NotAfter: now.Add(25 * time.Hour),
		DNSNames: []string{peerName}, KeyUsage: x509.KeyUsageDigitalSignature,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth, x509.ExtKeyUsageClientAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, pub, key)
	if err != nil {
		return tls.Certificate{}, err
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, nil
}

func credentials(local tls.Certificate, remote []byte) (*tls.Config, error) {
	if len(remote) > 1024 {
		return nil, errInvalid
	}
	leaf, err := x509.ParseCertificate(remote)
	if err != nil || leaf.IsCA || leaf.PublicKeyAlgorithm != x509.Ed25519 {
		return nil, errInvalid
	}
	roots := x509.NewCertPool()
	roots.AddCert(leaf)
	return &tls.Config{
		MinVersion: tls.VersionTLS13, ServerName: peerName, NextProtos: []string{"aasc-office/1"},
		RootCAs: roots, ClientCAs: roots, ClientAuth: tls.RequireAndVerifyClientCert,
		Certificates: []tls.Certificate{local}, SessionTicketsDisabled: true,
		VerifyConnection: func(s tls.ConnectionState) error {
			if len(s.PeerCertificates) != 1 || !s.PeerCertificates[0].Equal(leaf) || s.NegotiatedProtocol != "aasc-office/1" {
				return errInvalid
			}
			return nil
		},
	}, nil
}

func usable(ip net.IP) bool {
	// 禁止对未验证的主机名、广播、多播、链路本地地址和通配地址进行探测。
	return ip != nil && ip.IsGlobalUnicast() && !ip.IsLoopback() && !ip.IsLinkLocalUnicast()
}

func newICE(s settings) (*ice.Agent, error) {
	opts := []ice.AgentOption{
		ice.WithNetworkTypes([]ice.NetworkType{ice.NetworkTypeUDP4, ice.NetworkTypeUDP6}),
		ice.WithIPFilter(usable), ice.WithRemoteIPFilter(usable),
		ice.WithMulticastDNSMode(ice.MulticastDNSModeDisabled),
		ice.WithKeepaliveInterval(2 * time.Second), ice.WithDisconnectedTimeout(8 * time.Second),
		ice.WithFailedTimeout(6 * time.Second), ice.WithSTUNGatherTimeout(1800 * time.Millisecond),
	}
	types := []ice.CandidateType{ice.CandidateTypeHost}
	if s.URL != "" {
		u, err := stun.ParseURI(s.URL)
		if err != nil || u.Host == "" || u.Port < 1 || u.Port > 65535 {
			return nil, errInvalid
		}
		if s.Relay {
			if u.Scheme != stun.SchemeTypeTURN || s.Username == "" || s.Credential == "" {
				return nil, errInvalid
			}
			u.Username = s.Username
			u.Password = s.Credential
			types = []ice.CandidateType{ice.CandidateTypeRelay}
		} else {
			if u.Scheme != stun.SchemeTypeSTUN || u.Proto != stun.ProtoTypeUDP {
				return nil, errInvalid
			}
			types = append(types, ice.CandidateTypeServerReflexive)
		}
		opts = append(opts, ice.WithUrls([]*stun.URI{u}))
	} else if s.Relay {
		return nil, errInvalid
	}
	return ice.NewAgentWithOptions(append(opts, ice.WithCandidateTypes(types))...)
}

func gather(ctx context.Context, a *ice.Agent, cert tls.Certificate) (description, int, error) {
	done := make(chan struct{}, 1)
	if err := a.OnCandidate(func(candidate ice.Candidate) {
		if candidate == nil {
			select {
			case done <- struct{}{}:
			default:
			}
		}
	}); err != nil {
		return description{}, 0, err
	}
	if err := a.GatherCandidates(); err != nil {
		return description{}, 0, err
	}
	select {
	case <-ctx.Done():
		return description{}, 0, ctx.Err()
	case <-done:
	}
	user, pw, err := a.GetLocalUserCredentials()
	if err != nil {
		return description{}, 0, err
	}
	candidates, err := a.GetLocalCandidates()
	if err != nil {
		return description{}, 0, err
	}
	d := description{Ufrag: user, Password: pw, Certificate: cert.Certificate[0]}
	mapped := 0
	for _, item := range candidates {
		if !usable(net.ParseIP(item.Address())) {
			continue
		}
		if item.Type() == ice.CandidateTypeServerReflexive {
			mapped++
		}
		d.Candidates = append(d.Candidates, item.Marshal())
	}
	if len(d.Candidates) == 0 || len(d.Candidates) > 48 {
		return description{}, 0, errInvalid
	}
	return d, mapped, nil
}

func addCandidates(a *ice.Agent, d description, relay bool) error {
	if len(d.Ufrag) < 4 || len(d.Ufrag) > 256 || len(d.Password) < 22 || len(d.Password) > 256 || len(d.Candidates) < 1 || len(d.Candidates) > 48 {
		return errInvalid
	}
	for _, raw := range d.Candidates {
		if len(raw) > 512 || strings.ContainsAny(raw, "\r\n\x00") {
			return errInvalid
		}
		c, err := ice.UnmarshalCandidate(raw)
		if err != nil || c.Component() != 1 || !c.NetworkType().IsUDP() || c.Port() < 1 || c.Port() > 65535 || !usable(net.ParseIP(c.Address())) {
			return errInvalid
		}
		if relay && c.Type() != ice.CandidateTypeRelay || !relay && c.Type() != ice.CandidateTypeHost && c.Type() != ice.CandidateTypeServerReflexive {
			return errInvalid
		}
		if err = a.AddRemoteCandidate(c); err != nil {
			return err
		}
	}
	return nil
}

// ICE 已为单个、已认证的对端选定路径。保留报文边界，QUIC 不再绑定另一个端口。
type packetPath struct {
	*ice.Conn
	peer net.Addr
}

func (p packetPath) ReadFrom(buf []byte) (int, net.Addr, error) {
	n, e := p.Read(buf)
	return n, p.peer, e
}
func (p packetPath) WriteTo(buf []byte, addr net.Addr) (int, error) {
	if addr == nil || addr.String() != p.peer.String() {
		return 0, errInvalid
	}
	return p.Write(buf)
}

func dialICE(ctx context.Context, a *ice.Agent, d description, server bool) (*ice.Conn, error) {
	if server {
		return a.Accept(ctx, d.Ufrag, d.Password)
	}
	return a.Dial(ctx, d.Ufrag, d.Password)
}

func selected(a *ice.Agent, mapped int, relay bool) ([]byte, error) {
	pair, e := a.GetSelectedCandidatePair()
	if e != nil || pair == nil {
		return nil, errInvalid
	}
	local, remote := pair.Local, pair.Remote
	relayed := local.Type() == ice.CandidateTypeRelay || remote.Type() == ice.CandidateTypeRelay
	if relayed != relay || !local.NetworkType().IsUDP() || !remote.NetworkType().IsUDP() {
		return nil, errInvalid
	}
	return json.Marshal(route{Local: local.Type().String(), Remote: remote.Type().String(),
		IPv6: net.ParseIP(remote.Address()).To4() == nil, Relayed: relayed,
		SameHost: local.Address() == remote.Address() && !relayed && local.Type() == ice.CandidateTypeHost && remote.Type() == ice.CandidateTypeHost, Mapped: mapped})
}

func establish(ctx context.Context, t *quic.Transport, path packetPath, tlsConf *tls.Config, server bool, tunnel bool) (*quic.Conn, error) {
	cfg := &quic.Config{
		EnableDatagrams: true, MaxIncomingStreams: -1, MaxIncomingUniStreams: 3,
		DisablePathMTUDiscovery: true, InitialPacketSize: 1200, KeepAlivePeriod: 3 * time.Second,
		MaxIdleTimeout: 15 * time.Second, HandshakeIdleTimeout: 5 * time.Second,
		InitialStreamReceiveWindow: 512 * 1024, MaxStreamReceiveWindow: 8 * 1024 * 1024,
		InitialConnectionReceiveWindow: 2 * 1024 * 1024, MaxConnectionReceiveWindow: 16 * 1024 * 1024,
	}
	if tunnel {
		// 通用多路隧道模式开放 8 条独立单向 QUIC 流，避免视频/转发/控制之间互相队头阻塞。
		cfg.MaxIncomingUniStreams = 16
		cfg.InitialStreamReceiveWindow = 1024 * 1024
		cfg.MaxStreamReceiveWindow = 16 * 1024 * 1024
		cfg.InitialConnectionReceiveWindow = 2 * 1024 * 1024
		cfg.MaxConnectionReceiveWindow = 32 * 1024 * 1024
	}
	if !server {
		return t.Dial(ctx, path.peer, tlsConf, cfg)
	}
	listener, err := t.Listen(tlsConf, cfg)
	if err != nil {
		return nil, err
	}
	// 监听器与传输同寿命。不得在握手完成后关闭其仍在使用的底层 UDP 套接字。
	return listener.Accept(ctx)
}
