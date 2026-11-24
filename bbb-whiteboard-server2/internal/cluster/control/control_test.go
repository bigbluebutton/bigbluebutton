package control_test

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net"
	"os"
	"syscall"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/cluster/control"
	"bbb-whiteboard-server2/internal/cluster/wire"
)

// pair is both ends of a real socket pair as net.Conns.
func pair(t *testing.T) (net.Conn, net.Conn) {
	t.Helper()
	a, f, err := control.Pair()
	if err != nil {
		t.Fatal(err)
	}
	b, err := net.FileConn(f)
	_ = f.Close()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = a.Close(); _ = b.Close() })
	return a, b
}

func TestLinkRequestAnswerAndMessages(t *testing.T) {
	a, b := pair(t)
	got := make(chan wire.Msg, 4)
	primary := control.NewLink(a, 0, func(m wire.Msg) { got <- m })
	var child *control.Link
	child = control.NewLink(b, 0, func(m wire.Msg) {
		switch m.Type {
		case control.HealthReq:
			id, _, _ := control.SplitID(m.Body)
			child.Reply(control.Health, id, []byte(`{"meetings":2}`))
		case control.PersistedReq:
			id, rest, _ := control.SplitID(m.Body)
			child.Reply(control.Persisted, id, []byte{byte(len(rest))})
		}
	})
	go primary.Run()
	go child.Run()

	child.Send(control.Ready, []byte{0, 0, 0, 7})
	select {
	case m := <-got:
		if m.Type != control.Ready || !bytes.Equal(m.Body, []byte{0, 0, 0, 7}) {
			t.Fatalf("got %v", m)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no ready")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	// Concurrent requests get their own answers.
	type res struct {
		body []byte
		err  error
	}
	r1, r2 := make(chan res, 1), make(chan res, 1)
	go func() { b, err := primary.Request(ctx, control.HealthReq, nil); r1 <- res{b, err} }()
	go func() { b, err := primary.Request(ctx, control.PersistedReq, []byte("abc")); r2 <- res{b, err} }()
	if r := <-r1; r.err != nil || string(r.body) != `{"meetings":2}` {
		t.Fatalf("health %q %v", r.body, r.err)
	}
	if r := <-r2; r.err != nil || !bytes.Equal(r.body, []byte{3}) {
		t.Fatalf("persisted %v %v", r.body, r.err)
	}

	// No answer: the context ends the wait.
	short, cancel2 := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel2()
	if _, err := primary.Request(short, control.MetricsReq, nil); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("unanswered request: %v", err)
	}

	// The other end gone: Run returns, Done is closed, a waiting request fails.
	waiting := make(chan error, 1)
	go func() { _, err := primary.Request(context.Background(), control.MetricsReq, nil); waiting <- err }()
	time.Sleep(20 * time.Millisecond)
	_ = child.Close()
	select {
	case <-primary.Done():
	case <-time.After(5 * time.Second):
		t.Fatal("the link did not end")
	}
	if err := <-waiting; !errors.Is(err, control.ErrClosed) {
		t.Fatalf("waiting request: %v", err)
	}
	if primary.Send(control.Shutdown, nil) {
		t.Fatal("Send true on a closed link")
	}
}

// A passed TCP connection reaches the listener on the other end and still talks to its peer.
func TestPassConn(t *testing.T) {
	a, b := pair(t)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	cl := control.NewConnListener(b.(*net.UnixConn), ln.Addr())
	defer cl.Close()

	client, err := net.Dial("tcp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	accepted, err := ln.Accept()
	if err != nil {
		t.Fatal(err)
	}
	if err := control.PassConn(a.(*net.UnixConn), accepted.(*net.TCPConn)); err != nil {
		t.Fatal(err)
	}
	_ = accepted.Close()

	passed, err := cl.Accept()
	if err != nil {
		t.Fatal(err)
	}
	defer passed.Close()
	if passed.RemoteAddr().String() != client.LocalAddr().String() {
		t.Fatalf("remote %v, want %v", passed.RemoteAddr(), client.LocalAddr())
	}
	if _, err := client.Write([]byte("ping")); err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 4)
	if _, err := io.ReadFull(passed, buf); err != nil || string(buf) != "ping" {
		t.Fatalf("read %q %v", buf, err)
	}

	// Close ends Accept.
	done := make(chan error, 1)
	go func() { _, err := cl.Accept(); done <- err }()
	_ = cl.Close()
	select {
	case err := <-done:
		if !errors.Is(err, net.ErrClosed) {
			t.Fatalf("Accept after Close: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Accept did not return")
	}
}

func TestInheritedBadFD(t *testing.T) {
	f, err := os.CreateTemp(t.TempDir(), "x")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	fd, err := syscall.Dup(int(f.Fd()))
	if err != nil {
		t.Fatal(err)
	}
	// A regular file is not a socket (Inherited closes fd).
	if _, err := control.Inherited(fd); err == nil {
		t.Fatal("Inherited of a regular file succeeded")
	}
}

// PeekHello reads the edge index of a channel's Hello and leaves the bytes for the channel.
func TestPeekHello(t *testing.T) {
	a, b := pair(t)
	msg := wire.Append(nil, wire.Hello, wire.AppendHello(nil, 3, 4242))
	want := append(append([]byte(nil), msg...), 'x')
	rest := append([]byte(nil), want[4:]...)
	// In two pieces: PeekHello waits for the whole Hello.
	if _, err := a.Write(msg[:4]); err != nil {
		t.Fatal(err)
	}
	go func() {
		time.Sleep(20 * time.Millisecond)
		_, _ = a.Write(rest)
	}()
	edge, err := control.PeekHello(b.(*net.UnixConn), time.Now().Add(5*time.Second))
	if err != nil || edge != 3 {
		t.Fatalf("PeekHello %d %v", edge, err)
	}
	got := make([]byte, len(want))
	if _, err := io.ReadFull(b, got); err != nil || !bytes.Equal(got, want) {
		t.Fatalf("after the peek the channel reads %v %v", got, err)
	}

	// Not a Hello.
	c, d := pair(t)
	if _, err := c.Write(wire.Append(nil, wire.Open, make([]byte, 6))); err != nil {
		t.Fatal(err)
	}
	if _, err := control.PeekHello(d.(*net.UnixConn), time.Now().Add(time.Second)); err == nil {
		t.Fatal("PeekHello accepted an open")
	}
	// Nothing comes: the deadline ends the wait.
	g, h := pair(t)
	_ = g
	if _, err := control.PeekHello(h.(*net.UnixConn), time.Now().Add(50*time.Millisecond)); !errors.Is(err, os.ErrDeadlineExceeded) {
		t.Fatalf("PeekHello without data: %v", err)
	}
	// The other end closes before a whole Hello.
	e, f := pair(t)
	_ = e.Close()
	if _, err := control.PeekHello(f.(*net.UnixConn), time.Now().Add(time.Second)); err == nil {
		t.Fatal("PeekHello of a closed channel")
	}
}
