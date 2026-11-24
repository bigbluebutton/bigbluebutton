package main

import (
	"bufio"
	"context"
	"encoding/binary"
	"net"
	"net/http"
	"testing"
	"time"

	"github.com/gobwas/ws"

	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/gateway"
	"bbb-whiteboard-server2/internal/meeting"
)

// waitingJoiner never opens the meeting: the socket stays open until it is closed.
type waitingJoiner struct{}

func (waitingJoiner) Join(ctx context.Context, _ meeting.Identity, _ meeting.Peer) (*meeting.Session, error) {
	<-ctx.Done()
	return nil, ctx.Err()
}

// TestCloseSocketsWhileLoopbackWaits: a loopback request that outlasts the budget must not take the
// sockets' share of it; they still get the 1012 restart close frame.
func TestCloseSocketsWhileLoopbackWaits(t *testing.T) {
	gw := gateway.NewServer(gateway.Options{MaxConnectionsPerSessionToken: 3, WriteTimeout: time.Second}, waitingJoiner{}, clock.Real{}, nil)
	release := make(chan struct{})
	defer close(release)
	entered := make(chan struct{})
	slow := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(entered)
		<-release
	})
	srv := &http.Server{Handler: gw.Handler(slow)}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go func() { _ = srv.Serve(ln) }()
	defer srv.Close()

	d := ws.Dialer{Header: ws.HandshakeHeaderHTTP(http.Header{
		"Meeting-Id": {"m-1"}, "User-Id": {"u-1"}, "User-Currently-Online": {"true"},
	})}
	nc, br, _, err := d.Dial(context.Background(), "ws://"+ln.Addr().String()+gateway.Path)
	if err != nil {
		t.Fatal(err)
	}
	defer nc.Close()
	for gw.Connections() == 0 {
		time.Sleep(time.Millisecond)
	}
	go func() { _, _ = http.Get("http://" + ln.Addr().String() + "/loopback/meetings/m-1/elements") }()
	<-entered

	closeSockets(srv, gw, 300*time.Millisecond)

	var r = bufio.NewReader(nc)
	if br != nil {
		r = br
	}
	_ = nc.SetReadDeadline(time.Now().Add(2 * time.Second))
	f, err := ws.ReadFrame(r)
	if err != nil {
		t.Fatalf("no close frame, the socket was cut: %v", err)
	}
	if f.Header.OpCode != ws.OpClose || len(f.Payload) < 2 {
		t.Fatalf("got opcode %v payload %q, want a close frame", f.Header.OpCode, f.Payload)
	}
	if f.Header.Masked {
		ws.Cipher(f.Payload, f.Header.Mask, 0)
	}
	if code := binary.BigEndian.Uint16(f.Payload); code != meeting.CloseRestart || string(f.Payload[2:]) != "restart" {
		t.Fatalf("close %d %q, want %d restart", code, f.Payload[2:], meeting.CloseRestart)
	}
}
