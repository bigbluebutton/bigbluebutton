package remote

import (
	"io"
	"net"
	"net/netip"
	"os"
	"sync"
	"time"

	"bbb-whiteboard-server2/internal/cluster/wire"
)

// Conn is one socket of an edge, as the processor's gateway sees it: a net.Conn with CloseWrite.
//
// Read returns the bytes the client sent, in order, then io.EOF once the edge ended the socket or
// the channel is lost. Write queues the bytes on the channel (data, or a ref to an interned frame)
// and returns len(p); it blocks while SocketWindow bytes are unconfirmed. Close and CloseWrite ask
// the edge to close (or half close) the socket after what is queued. Blocked calls return
// os.ErrDeadlineExceeded at their deadline and net.ErrClosed at Close.
type Conn struct {
	e      *Edge
	id     uint32
	remote net.Addr

	rmu, wmu sync.Mutex // one Read and one Write at a time

	mu        sync.Mutex
	in        [][]byte
	inLen     int
	read      uint64 // bytes Read returned
	confirmed uint64 // the last consumed total sent
	sent      uint64 // bytes Write accepted
	written   uint64 // the edge's written total
	gone      bool   // ended, or the channel lost
	closed    bool
	wshut     bool

	readable, writable chan struct{}
	goneCh, closedCh   chan struct{}
	rd, wd             deadline
}

var _ net.Conn = (*Conn)(nil)

func newConn(e *Edge, id uint32, remote string) *Conn {
	return &Conn{
		e: e, id: id, remote: parseAddr(remote),
		readable: make(chan struct{}, 1), writable: make(chan struct{}, 1),
		goneCh: make(chan struct{}), closedCh: make(chan struct{}),
		rd: makeDeadline(), wd: makeDeadline(),
	}
}

func signal(ch chan struct{}) {
	select {
	case ch <- struct{}{}:
	default:
	}
}

// push is a data message of the socket.
func (c *Conn) push(p []byte) {
	if len(p) == 0 {
		return
	}
	c.mu.Lock()
	if c.gone || c.closed {
		c.mu.Unlock()
		return
	}
	c.in = append(c.in, p)
	c.inLen += len(p)
	c.mu.Unlock()
	signal(c.readable)
}

// setWritten is the edge's written total.
func (c *Conn) setWritten(total uint64) {
	c.mu.Lock()
	if total > c.written {
		c.written = total
	}
	c.mu.Unlock()
	signal(c.writable)
}

// lose ends the socket: ended, or the channel lost.
func (c *Conn) lose() {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.gone {
		return
	}
	c.gone = true
	close(c.goneCh)
}

func (c *Conn) ID() uint32 { return c.id }

func (c *Conn) Read(p []byte) (int, error) {
	c.rmu.Lock()
	defer c.rmu.Unlock()
	for {
		c.mu.Lock()
		if c.closed {
			c.mu.Unlock()
			return 0, net.ErrClosed
		}
		if expired(c.rd.wait()) {
			c.mu.Unlock()
			return 0, os.ErrDeadlineExceeded
		}
		if len(p) == 0 {
			c.mu.Unlock()
			return 0, nil
		}
		if c.inLen > 0 {
			n := 0
			for n < len(p) && len(c.in) > 0 {
				k := copy(p[n:], c.in[0])
				n += k
				if k == len(c.in[0]) {
					c.in[0] = nil
					c.in = c.in[1:]
				} else {
					c.in[0] = c.in[0][k:]
				}
			}
			c.inLen -= n
			c.read += uint64(n)
			var confirm uint64
			if !c.gone && (c.read-c.confirmed >= ConsumedEvery || c.inLen == 0) {
				c.confirmed = c.read
				confirm = c.read
			}
			c.mu.Unlock()
			if confirm > 0 {
				c.e.l.send(encode(wire.Consumed, func(b []byte) []byte { return wire.AppendTotal(b, c.id, confirm) }))
			}
			return n, nil
		}
		if c.gone {
			c.mu.Unlock()
			return 0, io.EOF
		}
		c.mu.Unlock()
		select {
		case <-c.readable:
		case <-c.rd.wait():
		case <-c.closedCh:
		case <-c.goneCh:
		}
	}
}

func (c *Conn) Write(p []byte) (int, error) {
	c.wmu.Lock()
	defer c.wmu.Unlock()
	for {
		c.mu.Lock()
		if c.closed || c.gone || c.wshut {
			c.mu.Unlock()
			return 0, net.ErrClosed
		}
		if expired(c.wd.wait()) {
			c.mu.Unlock()
			return 0, os.ErrDeadlineExceeded
		}
		if len(p) == 0 {
			c.mu.Unlock()
			return 0, nil
		}
		if c.sent-c.written < SocketWindow {
			c.sent += uint64(len(p))
			c.mu.Unlock()
			break
		}
		c.mu.Unlock()
		select {
		case <-c.writable:
		case <-c.wd.wait():
		case <-c.closedCh:
		case <-c.goneCh:
		}
	}
	if !c.e.out(c.id, p) {
		return 0, net.ErrClosed
	}
	return len(p), nil
}

// Close asks the edge to close the socket after what is queued (at most CloseFlush); blocked Read
// and Write return net.ErrClosed. A second Close returns net.ErrClosed, as a TCP connection's does.
func (c *Conn) Close() error {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return net.ErrClosed
	}
	c.closed = true
	close(c.closedCh)
	notify := !c.gone
	c.in, c.inLen = nil, 0
	c.mu.Unlock()
	if notify {
		c.e.l.send(encode(wire.Close, func(b []byte) []byte { return wire.AppendConn(b, c.id) }))
	}
	return nil
}

// CloseWrite asks the edge to shut the socket's write side after what is queued; Write then fails.
func (c *Conn) CloseWrite() error {
	c.mu.Lock()
	if c.closed || c.gone {
		c.mu.Unlock()
		return net.ErrClosed
	}
	if c.wshut {
		c.mu.Unlock()
		return nil
	}
	c.wshut = true
	c.mu.Unlock()
	signal(c.writable)
	c.e.l.send(encode(wire.CloseWrite, func(b []byte) []byte { return wire.AppendConn(b, c.id) }))
	return nil
}

func (c *Conn) LocalAddr() net.Addr  { return addr{"unix", "edge"} }
func (c *Conn) RemoteAddr() net.Addr { return c.remote }

func (c *Conn) SetDeadline(t time.Time) error {
	c.rd.set(t)
	c.wd.set(t)
	return nil
}

func (c *Conn) SetReadDeadline(t time.Time) error {
	c.rd.set(t)
	return nil
}

func (c *Conn) SetWriteDeadline(t time.Time) error {
	c.wd.set(t)
	return nil
}

// addr is a net.Addr of a string.
type addr struct{ network, s string }

func (a addr) Network() string { return a.network }
func (a addr) String() string  { return a.s }

// parseAddr is the client's address of an open: a TCP address when it parses as host:port.
func parseAddr(s string) net.Addr {
	if ap, err := netip.ParseAddrPort(s); err == nil {
		return net.TCPAddrFromAddrPort(ap)
	}
	return addr{"tcp", s}
}

// deadline is a read or write deadline as net.Pipe keeps it: a channel closed when it passes.
type deadline struct {
	mu     sync.Mutex
	timer  *time.Timer
	cancel chan struct{}
}

func makeDeadline() deadline { return deadline{cancel: make(chan struct{})} }

func expired(ch <-chan struct{}) bool {
	select {
	case <-ch:
		return true
	default:
		return false
	}
}

// set moves the deadline; the zero time removes it.
func (d *deadline) set(t time.Time) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.timer != nil && !d.timer.Stop() {
		<-d.cancel // the timer fired: wait for its close
	}
	d.timer = nil
	closed := expired(d.cancel)
	if t.IsZero() {
		if closed {
			d.cancel = make(chan struct{})
		}
		return
	}
	if dur := time.Until(t); dur > 0 {
		if closed {
			d.cancel = make(chan struct{})
		}
		cancel := d.cancel
		d.timer = time.AfterFunc(dur, func() { close(cancel) })
		return
	}
	if !closed {
		close(d.cancel)
	}
}

func (d *deadline) wait() chan struct{} {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.cancel
}
