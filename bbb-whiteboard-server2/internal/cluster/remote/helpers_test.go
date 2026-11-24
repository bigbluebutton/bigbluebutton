package remote

import (
	"context"
	"errors"
	"net"
	"os"
	"sync"
	"syscall"
	"testing"
	"time"

	dto "github.com/prometheus/client_model/go"

	"bbb-whiteboard-server2/internal/cluster/wire"
	"bbb-whiteboard-server2/internal/metrics"
)

// socketPair is a connected pair of unix stream sockets (the channel of a cluster).
func socketPair(t testing.TB) (net.Conn, net.Conn) {
	t.Helper()
	fds, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_STREAM|syscall.SOCK_CLOEXEC, 0)
	if err != nil {
		t.Fatal(err)
	}
	conn := func(fd int) net.Conn {
		f := os.NewFile(uintptr(fd), "channel")
		defer f.Close()
		c, err := net.FileConn(f)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	a, b := conn(fds[0]), conn(fds[1])
	t.Cleanup(func() { a.Close(); b.Close() })
	return a, b
}

// tcpPair is a connected pair of loopback TCP sockets: server (accepted) and client.
func tcpPair(t testing.TB) (net.Conn, net.Conn) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	accepted := make(chan net.Conn, 1)
	go func() {
		c, err := ln.Accept()
		if err != nil {
			accepted <- nil
			return
		}
		accepted <- c
	}()
	client, err := net.Dial("tcp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	server := <-accepted
	if server == nil {
		t.Fatal("accept failed")
	}
	t.Cleanup(func() { server.Close(); client.Close() })
	return server, client
}

// peer is the far end of a channel in a test: it speaks wire and records what it receives.
type peer struct {
	t    testing.TB
	nc   net.Conn
	msgs chan wire.Msg
	wmu  sync.Mutex
}

func newPeer(t testing.TB, nc net.Conn) *peer {
	p := &peer{t: t, nc: nc, msgs: make(chan wire.Msg, 1<<16)}
	go func() {
		defer close(p.msgs)
		var d wire.Decoder
		buf := make([]byte, 64<<10)
		for {
			n, err := nc.Read(buf)
			if n > 0 {
				ms, derr := d.Push(buf[:n])
				for _, m := range ms {
					p.msgs <- m
				}
				if derr != nil {
					return
				}
			}
			if err != nil {
				return
			}
		}
	}()
	return p
}

func (p *peer) send(typ wire.Type, body []byte) {
	p.wmu.Lock()
	defer p.wmu.Unlock()
	if _, err := p.nc.Write(wire.Append(nil, typ, body)); err != nil {
		p.t.Errorf("peer write: %v", err)
	}
}

// next is the next message, failing after timeout.
func (p *peer) next(timeout time.Duration) wire.Msg {
	p.t.Helper()
	select {
	case m, ok := <-p.msgs:
		if !ok {
			p.t.Fatal("channel ended")
		}
		return m
	case <-time.After(timeout):
		p.t.Fatal("no message in time")
	}
	return wire.Msg{}
}

// expect is the next message, which must be of type typ.
func (p *peer) expect(typ wire.Type) wire.Msg {
	p.t.Helper()
	m := p.next(5 * time.Second)
	if m.Type != typ {
		p.t.Fatalf("message type %d, want %d", m.Type, typ)
	}
	return m
}

// until skips messages until one of type typ.
func (p *peer) until(typ wire.Type) wire.Msg {
	p.t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if m := p.next(time.Until(deadline)); m.Type == typ {
			return m
		}
	}
	p.t.Fatalf("no message of type %d", typ)
	return wire.Msg{}
}

// none fails when a message of type typ comes within d (others are skipped).
func (p *peer) none(typ wire.Type, d time.Duration) {
	p.t.Helper()
	deadline := time.After(d)
	for {
		select {
		case m, ok := <-p.msgs:
			if !ok {
				return
			}
			if m.Type == typ {
				p.t.Fatalf("unexpected message of type %d", typ)
			}
		case <-deadline:
			return
		}
	}
}

// ended waits for the far end to end the channel.
func (p *peer) ended(timeout time.Duration) {
	p.t.Helper()
	deadline := time.After(timeout)
	for {
		select {
		case _, ok := <-p.msgs:
			if !ok {
				return
			}
		case <-deadline:
			p.t.Fatal("channel did not end")
		}
	}
}

func isTimeout(err error) bool {
	var ne net.Error
	return errors.Is(err, os.ErrDeadlineExceeded) && errors.As(err, &ne) && ne.Timeout()
}

// eventually polls cond until it holds or the timeout passes.
func eventually(t testing.TB, timeout time.Duration, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func testOptions(from, to string) Options {
	return Options{
		InternMinBytes: 1024,
		InternIdle:     time.Minute,
		HighWaterBytes: 8 << 20,
		MaxFrameBytes:  wire.DefaultMax,
		From:           from,
		To:             to,
	}
}

func lagCount(t testing.TB, hop string) uint64 {
	t.Helper()
	var m dto.Metric
	if err := metrics.IPCLagSeconds.WithLabelValues(hop).(interface{ Write(*dto.Metric) error }).Write(&m); err != nil {
		t.Fatal(err)
	}
	return m.GetHistogram().GetSampleCount()
}

func counterValue(t testing.TB, c interface{ Write(*dto.Metric) error }) float64 {
	t.Helper()
	var m dto.Metric
	if err := c.Write(&m); err != nil {
		t.Fatal(err)
	}
	if m.Counter != nil {
		return m.GetCounter().GetValue()
	}
	return m.GetGauge().GetValue()
}

func runCtx(t testing.TB) context.Context {
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	return ctx
}
