package primary

import (
	"io"
	"net"
	"sync"
	"syscall"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/cluster/control"
)

// edgeEnd is a fake edge with a real conns socket pair: what the primary passes arrives on ln.
func edgeEnd(t *testing.T, pid int) (*fakeChild, *control.ConnListener) {
	t.Helper()
	parent, f, err := control.Pair()
	if err != nil {
		t.Fatal(err)
	}
	child, err := net.FileConn(f)
	_ = f.Close()
	if err != nil {
		t.Fatal(err)
	}
	ln := control.NewConnListener(child.(*net.UnixConn), nil)
	t.Cleanup(func() { _ = parent.Close(); _ = ln.Close() })
	c := &fakeChild{pid: pid, exited: make(chan struct{})}
	c.pass = func(conn syscall.Conn) error { return control.PassConn(parent.(*net.UnixConn), conn) }
	return c, ln
}

func TestBalancerRoundRobin(t *testing.T) {
	e0, ln0 := edgeEnd(t, 1)
	e1, ln1 := edgeEnd(t, 2)
	var mu sync.Mutex
	up := []Child{e0, e1}
	b := NewBalancer(func() []Child {
		mu.Lock()
		defer mu.Unlock()
		return append([]Child(nil), up...)
	}, discard())

	tcp, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	served := make(chan error, 1)
	go func() { served <- b.Serve(tcp) }()

	// accepted reads one passed conn of ln and the byte its client sent.
	accepted := func(ln *control.ConnListener) byte {
		t.Helper()
		got := make(chan byte, 1)
		go func() {
			c, err := ln.Accept()
			if err != nil {
				close(got)
				return
			}
			defer c.Close()
			var one [1]byte
			_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
			if _, err := io.ReadFull(c, one[:]); err != nil {
				close(got)
				return
			}
			got <- one[0]
		}()
		select {
		case v, ok := <-got:
			if !ok {
				t.Fatal("accept failed")
			}
			return v
		case <-time.After(5 * time.Second):
			t.Fatal("nothing passed")
			return 0
		}
	}
	dial := func(v byte) net.Conn {
		t.Helper()
		c, err := net.Dial("tcp", tcp.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = c.Close() })
		if _, err := c.Write([]byte{v}); err != nil {
			t.Fatal(err)
		}
		return c
	}

	// Alternating over the two edges, in order.
	for i, ln := range []*control.ConnListener{ln0, ln1, ln0, ln1} {
		dial(byte(i))
		if v := accepted(ln); v != byte(i) {
			t.Fatalf("conn %d reached its edge as %d", i, v)
		}
	}

	// e1 down: everything goes to e0.
	mu.Lock()
	up = []Child{e0}
	mu.Unlock()
	for i := 10; i < 12; i++ {
		dial(byte(i))
		if v := accepted(ln0); v != byte(i) {
			t.Fatalf("conn %d reached e0 as %d", i, v)
		}
	}

	// No edge: the connection is closed.
	mu.Lock()
	up = nil
	mu.Unlock()
	c := dial(99)
	_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
	var one [1]byte
	if _, err := c.Read(one[:]); err == nil {
		t.Fatal("a connection without an edge was not closed")
	} else if ne, ok := err.(net.Error); ok && ne.Timeout() {
		t.Fatal("a connection without an edge stays open")
	}

	_ = tcp.Close()
	if err := <-served; err != nil {
		t.Fatalf("Serve: %v", err)
	}
}

// An edge whose socket fails is skipped for the next one.
func TestBalancerSkipsAFailingEdge(t *testing.T) {
	bad := &fakeChild{pid: 1, exited: make(chan struct{})} // no conns socket: PassConn fails
	good, ln := edgeEnd(t, 2)
	b := NewBalancer(func() []Child { return []Child{bad, good} }, discard())
	a, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	client, err := net.Dial("tcp", a.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	server, err := a.Accept()
	if err != nil {
		t.Fatal(err)
	}
	if !b.Pass(server.(*net.TCPConn)) {
		t.Fatal("Pass false with one good edge")
	}
	_ = server.Close()
	c, err := ln.Accept()
	if err != nil {
		t.Fatal(err)
	}
	_ = c.Close()
}
