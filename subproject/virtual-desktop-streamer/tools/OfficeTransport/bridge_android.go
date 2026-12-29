//go:build android && cgo

package main

import "C"
import (
	"bufio"
	"context"
	"net"
	"os"
	"runtime/cgo"
	"syscall"
)

// Android 只向托管层交付一个匿名双向套接字和一次性取消句柄。
// 不建立本机监听端口，也不把证书和短期凭据写到文件或命令行。
//
//export AascOfficeOpen
func AascOfficeOpen(id *C.ulonglong) C.int {
	pair, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_STREAM|syscall.SOCK_CLOEXEC, 0)
	if err != nil {
		return -1
	}
	end := os.NewFile(uintptr(pair[1]), "office")
	conn, err := net.FileConn(end)
	_ = end.Close()
	if err != nil {
		_ = syscall.Close(pair[0])
		return -1
	}
	ctx, cancel := context.WithCancel(context.Background())
	*id = C.ulonglong(cgo.NewHandle(func() { cancel(); _ = conn.Close() }))
	go func() {
		defer conn.Close()
		defer cancel()
		out := &output{dst: conn}
		if code := run(ctx, bufio.NewReaderSize(conn, 32768), out); code != "" && ctx.Err() == nil {
			_ = out.emit(record{failure, []byte(code)})
		}
	}()
	return C.int(pair[0])
}

// 托管端通过 Interlocked 保证每个句柄只归还一次。立即关闭两端，解除收发及 ICE 等待。
//
//export AascOfficeClose
func AascOfficeClose(id C.ulonglong) {
	handle := cgo.Handle(id)
	defer handle.Delete()
	handle.Value().(func())()
}
