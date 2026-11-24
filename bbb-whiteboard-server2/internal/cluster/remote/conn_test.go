package remote

import (
	"bytes"
	"errors"
	"io"
	"net"
	"sync"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/cluster/wire"
)

// procSide is an Edge (the processor's end) and a fake edge peer on the other end of its channel.
type procSide struct {
	e       *Edge
	edge    *peer
	adopted chan adoptedConn
	runErr  chan error
}

type adoptedConn struct {
	c  *Conn
	id wire.Identity
}

func newProcSide(t *testing.T, opts Options) *procSide {
	t.Helper()
	a, b := socketPair(t)
	s := &procSide{adopted: make(chan adoptedConn, 256), runErr: make(chan error, 1)}
	s.e = NewEdge(a, opts, func(c *Conn, id wire.Identity) { s.adopted <- adoptedConn{c, id} })
	s.edge = newPeer(t, b)
	ctx := runCtx(t)
	go func() { s.runErr <- s.e.Run(ctx) }()
	t.Cleanup(func() { s.e.Close() })
	s.edge.send(wire.Hello, wire.AppendHello(nil, 3, 4242))
	return s
}

// open opens socket conn on the fake edge and returns the Conn the processor adopted.
func (s *procSide) open(t *testing.T, conn uint32) *Conn {
	t.Helper()
	s.edge.send(wire.Open, wire.AppendOpen(nil, conn, wire.Identity{Remote: "10.1.2.3:4567", MeetingID: "m1", UserID: "u1"}))
	select {
	case a := <-s.adopted:
		if a.c.ID() != conn {
			t.Fatalf("adopted conn %d, want %d", a.c.ID(), conn)
		}
		return a.c
	case <-time.After(5 * time.Second):
		t.Fatal("not adopted")
	}
	return nil
}

func (s *procSide) data(conn uint32, p []byte) {
	s.edge.send(wire.Data, wire.AppendData(nil, conn, time.Now().UnixMicro(), p))
}

func TestEdgeHelloAndOpen(t *testing.T) {
	s := newProcSide(t, testOptions("p0", "e3"))
	c := s.open(t, 7)
	if got := s.e.EdgeIndex(); got != 3 {
		t.Fatalf("EdgeIndex %d, want 3", got)
	}
	if got := s.e.Conns(); got != 1 {
		t.Fatalf("Conns %d, want 1", got)
	}
	if got := c.RemoteAddr().String(); got != "10.1.2.3:4567" {
		t.Fatalf("RemoteAddr %q", got)
	}
	if c.LocalAddr() == nil {
		t.Fatal("LocalAddr nil")
	}
}

func TestEdgeIndexBeforeHello(t *testing.T) {
	a, b := socketPair(t)
	e := NewEdge(a, testOptions("p0", "e0"), func(*Conn, wire.Identity) {})
	defer e.Close()
	if e.EdgeIndex() != -1 {
		t.Fatalf("EdgeIndex before hello %d", e.EdgeIndex())
	}
	// A channel that does not start with hello is refused.
	errc := make(chan error, 1)
	go func() { errc <- e.Run(runCtx(t)) }()
	if _, err := b.Write(wire.Append(nil, wire.Open, wire.AppendOpen(nil, 1, wire.Identity{}))); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-errc:
		if err == nil {
			t.Fatal("Run accepted a channel without hello")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Run did not end")
	}
}

func TestConnReadsInOrderThenEOF(t *testing.T) {
	s := newProcSide(t, testOptions("p0", "e3"))
	c := s.open(t, 1)
	var want []byte
	for i := range 20 {
		p := bytes.Repeat([]byte{byte('a' + i)}, 1000+i)
		want = append(want, p...)
		s.data(1, p)
	}
	s.edge.send(wire.Ended, wire.AppendConn(nil, 1))
	got, err := io.ReadAll(c)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) {
		t.Fatalf("read %d bytes, want %d in order", len(got), len(want))
	}
	if _, err := c.Write([]byte("x")); !errors.Is(err, net.ErrClosed) {
		t.Fatalf("Write after ended: %v", err)
	}
	eventually(t, 2*time.Second, "conn removed", func() bool { return s.e.Conns() == 0 })
	// Close after ended sends nothing to the edge.
	_ = c.Close()
	s.edge.none(wire.Close, 100*time.Millisecond)
}

func TestConnWriteSendsData(t *testing.T) {
	s := newProcSide(t, testOptions("p0", "e3"))
	c := s.open(t, 5)
	if n, err := c.Write([]byte("hello")); n != 5 || err != nil {
		t.Fatalf("Write %d %v", n, err)
	}
	m := s.edge.until(wire.Out)
	conn, at, p, err := wire.DecodeData(m.Body)
	if err != nil || conn != 5 || string(p) != "hello" {
		t.Fatalf("out %d %q %v", conn, p, err)
	}
	if d := time.Since(time.UnixMicro(at)); d < 0 || d > 5*time.Second {
		t.Fatalf("at is %v ago", d)
	}
	if n, err := c.Write(nil); n != 0 || err != nil {
		t.Fatalf("empty Write %d %v", n, err)
	}
}

func TestConnWriteWindowAndDeadline(t *testing.T) {
	s := newProcSide(t, testOptions("p0", "e3"))
	c := s.open(t, 1)
	chunk := make([]byte, 512) // below the intern minimum: data messages
	total := 0
	for total < SocketWindow {
		_ = c.SetWriteDeadline(time.Now().Add(time.Second))
		n, err := c.Write(chunk)
		if err != nil {
			t.Fatalf("Write within the window: %v", err)
		}
		total += n
	}
	// The window is full: the next Write blocks until its deadline.
	_ = c.SetWriteDeadline(time.Now().Add(100 * time.Millisecond))
	start := time.Now()
	n, err := c.Write(chunk)
	if n != 0 || !isTimeout(err) {
		t.Fatalf("Write past the window: %d %v", n, err)
	}
	if d := time.Since(start); d < 80*time.Millisecond {
		t.Fatalf("Write returned after %v, before its deadline", d)
	}
	// A deadline in the past fails at once.
	_ = c.SetWriteDeadline(time.Now().Add(-time.Second))
	if _, err := c.Write(chunk); !isTimeout(err) {
		t.Fatalf("Write with a past deadline: %v", err)
	}
	// written releases a blocked Write.
	_ = c.SetWriteDeadline(time.Time{})
	done := make(chan error, 1)
	go func() {
		_, err := c.Write(chunk)
		done <- err
	}()
	select {
	case err := <-done:
		t.Fatalf("Write did not block: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	s.edge.send(wire.Written, wire.AppendTotal(nil, 1, uint64(total)))
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("written did not release the Write")
	}
	// A deadline set while a Write blocks fires.
	// One write is in the window already (the one written released).
	for range SocketWindow/len(chunk) - 1 {
		if _, err := c.Write(chunk); err != nil {
			t.Fatal(err)
		}
	}
	go func() {
		_, err := c.Write(chunk)
		done <- err
	}()
	time.Sleep(20 * time.Millisecond)
	_ = c.SetDeadline(time.Now().Add(30 * time.Millisecond))
	select {
	case err := <-done:
		if !isTimeout(err) {
			t.Fatalf("Write after a later deadline: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("deadline set during a Write did not fire")
	}
}

func TestConnReadDeadline(t *testing.T) {
	s := newProcSide(t, testOptions("p0", "e3"))
	c := s.open(t, 1)
	_ = c.SetReadDeadline(time.Now().Add(50 * time.Millisecond))
	buf := make([]byte, 10)
	if _, err := c.Read(buf); !isTimeout(err) {
		t.Fatalf("Read: %v", err)
	}
	_ = c.SetReadDeadline(time.Time{})
	s.data(1, []byte("abc"))
	n, err := c.Read(buf)
	if err != nil || string(buf[:n]) != "abc" {
		t.Fatalf("Read %q %v", buf[:n], err)
	}
}

func TestConnConsumed(t *testing.T) {
	s := newProcSide(t, testOptions("p0", "e3"))
	c := s.open(t, 2)
	// 40 KiB in 1 KiB messages, read in small pieces: a consumed at least every 16 KiB, and the
	// last one equal to everything read once the inbox is empty.
	const total = 40 << 10
	for range total / 1024 {
		s.data(2, make([]byte, 1024))
	}
	buf := make([]byte, 700)
	read := 0
	for read < total {
		n, err := c.Read(buf)
		if err != nil {
			t.Fatal(err)
		}
		read += n
	}
	var last uint64
	count := 0
	for last < total {
		m := s.edge.until(wire.Consumed)
		conn, n, err := wire.DecodeTotal(m.Body)
		if err != nil || conn != 2 || n <= last {
			t.Fatalf("consumed %d %d %v after %d", conn, n, err, last)
		}
		last = n
		count++
	}
	if last != total {
		t.Fatalf("last consumed %d, want %d", last, total)
	}
	if count > total/ConsumedEvery+total/700+1 || count < 2 {
		t.Fatalf("%d consumed messages", count)
	}
}

func TestConnCloseWriteAndClose(t *testing.T) {
	s := newProcSide(t, testOptions("p0", "e3"))
	c := s.open(t, 9)
	if _, err := c.Write([]byte("before")); err != nil {
		t.Fatal(err)
	}
	if err := c.CloseWrite(); err != nil {
		t.Fatal(err)
	}
	s.edge.until(wire.Out)
	m := s.edge.expect(wire.CloseWrite)
	if conn, _ := wire.DecodeConn(m.Body); conn != 9 {
		t.Fatalf("closeWrite conn %d", conn)
	}
	if _, err := c.Write([]byte("after")); !errors.Is(err, net.ErrClosed) {
		t.Fatalf("Write after CloseWrite: %v", err)
	}
	// Reading still works.
	s.data(9, []byte("in"))
	buf := make([]byte, 8)
	if n, err := c.Read(buf); err != nil || string(buf[:n]) != "in" {
		t.Fatalf("Read after CloseWrite %q %v", buf[:n], err)
	}
	// A blocked Read is released by Close.
	done := make(chan error, 1)
	go func() {
		_, err := c.Read(buf)
		done <- err
	}()
	time.Sleep(20 * time.Millisecond)
	var wg sync.WaitGroup
	for range 3 {
		wg.Go(func() { _ = c.Close() })
	}
	wg.Wait()
	select {
	case err := <-done:
		if !errors.Is(err, net.ErrClosed) {
			t.Fatalf("blocked Read after Close: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Close did not release the Read")
	}
	m = s.edge.until(wire.Close)
	if conn, _ := wire.DecodeConn(m.Body); conn != 9 {
		t.Fatalf("close conn %d", conn)
	}
	s.edge.none(wire.Close, 100*time.Millisecond)
	if err := c.CloseWrite(); !errors.Is(err, net.ErrClosed) {
		t.Fatalf("CloseWrite after Close: %v", err)
	}
	if err := c.Close(); !errors.Is(err, net.ErrClosed) {
		t.Fatalf("second Close: %v", err)
	}
}

func TestConnCloseReleasesBlockedWrite(t *testing.T) {
	s := newProcSide(t, testOptions("p0", "e3"))
	c := s.open(t, 1)
	for range SocketWindow / 512 {
		if _, err := c.Write(make([]byte, 512)); err != nil {
			t.Fatal(err)
		}
	}
	done := make(chan error, 1)
	go func() {
		_, err := c.Write(make([]byte, 512))
		done <- err
	}()
	time.Sleep(20 * time.Millisecond)
	_ = c.Close()
	select {
	case err := <-done:
		if !errors.Is(err, net.ErrClosed) {
			t.Fatalf("blocked Write after Close: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Close did not release the Write")
	}
}

func TestConnChannelLost(t *testing.T) {
	s := newProcSide(t, testOptions("p0", "e3"))
	c1 := s.open(t, 1)
	c2 := s.open(t, 2)
	s.data(1, []byte("buffered"))
	// c2 blocks on its window.
	for range SocketWindow / 512 {
		if _, err := c2.Write(make([]byte, 512)); err != nil {
			t.Fatal(err)
		}
	}
	wdone := make(chan error, 1)
	go func() {
		_, err := c2.Write(make([]byte, 512))
		wdone <- err
	}()
	rdone := make(chan error, 1)
	go func() {
		_, err := c2.Read(make([]byte, 10))
		rdone <- err
	}()
	eventually(t, 2*time.Second, "data received", func() bool {
		c1.mu.Lock()
		defer c1.mu.Unlock()
		return c1.inLen > 0
	})
	// The edge goes away.
	s.edge.nc.Close()
	select {
	case err := <-s.runErr:
		if err == nil {
			t.Fatal("Run returned nil for a lost channel")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Run did not end")
	}
	got, err := io.ReadAll(c1)
	if err != nil || string(got) != "buffered" {
		t.Fatalf("read after the loss %q %v", got, err)
	}
	if err := <-wdone; !errors.Is(err, net.ErrClosed) {
		t.Fatalf("blocked Write after the loss: %v", err)
	}
	if err := <-rdone; err != io.EOF {
		t.Fatalf("blocked Read after the loss: %v", err)
	}
	if _, err := c1.Write([]byte("x")); !errors.Is(err, net.ErrClosed) {
		t.Fatalf("Write after the loss: %v", err)
	}
	if s.e.Conns() != 0 {
		t.Fatalf("Conns %d after the loss", s.e.Conns())
	}
}

func TestEdgeLagObserved(t *testing.T) {
	before := lagCount(t, "edge->proc")
	s := newProcSide(t, testOptions("p0", "e3"))
	c := s.open(t, 1)
	s.data(1, []byte("a"))
	s.data(1, []byte("b"))
	buf := make([]byte, 2)
	if _, err := io.ReadFull(c, buf); err != nil {
		t.Fatal(err)
	}
	if got := lagCount(t, "edge->proc") - before; got < 2 {
		t.Fatalf("edge->proc lag observed %d times", got)
	}
}
