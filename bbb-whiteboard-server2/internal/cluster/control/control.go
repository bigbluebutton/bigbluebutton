// Package control is the link between the primary of a cluster and each child (B6-SPEC section 1
// item 5): a unix socket pair inherited by the child as file descriptor 3, framed as the channels
// are (internal/cluster/wire), with the control types below; and, for an edge in listenMode
// cluster, a second pair as file descriptor 4 over which the primary passes the accepted TCP
// connections (SCM_RIGHTS).
package control

import (
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"os"
	"sync"
	"syscall"
	"time"

	"bbb-whiteboard-server2/internal/cluster/wire"
)

// The control messages, from 64 up (below are the channel messages of wire). A request carries an
// id (u32) first; its answer carries the same id first.
const (
	// Ready (child): pid u32. Sent once the child serves (a processor listens, an edge listens).
	Ready wire.Type = 64
	// Akka (primary to a processor): one raw message of the akka channel, as Redis delivered it.
	Akka wire.Type = 65
	// MetricsReq (primary): id. Metrics (child): id, then the child's families in the Prometheus
	// delimited protobuf format.
	MetricsReq wire.Type = 66
	Metrics    wire.Type = 67
	// HealthReq (primary): id. Health (child): id, then a HealthReport in JSON.
	HealthReq wire.Type = 68
	Health    wire.Type = 69
	// PersistedReq (primary to a processor): id, then the meeting id. Persisted: id, then 1 when the
	// meeting's writes up to its lastSeq are committed (or it is not loaded), 0 when not in time.
	PersistedReq wire.Type = 70
	Persisted    wire.Type = 71
	// ProcessorUp (primary to an edge): processor index u16; the edge connects its channel at once.
	ProcessorUp wire.Type = 72
	// Shutdown (primary): drain and exit (B6-SPEC section 5).
	Shutdown wire.Type = 73
)

// The file descriptors a child inherits.
const (
	ControlFD = 3
	ConnsFD   = 4
)

// HealthReport is a child's answer to HealthReq. Channels are the indexes of the other ends a child
// has a channel to: the processors of an edge, the edges of a processor.
type HealthReport struct {
	Meetings    int   `json:"meetings"`
	Connections int   `json:"connections"`
	Channels    []int `json:"channels"`
	Storage     bool  `json:"storage"`
	Redis       bool  `json:"redis"`
}

// isAnswer says the type answers a request (its id goes to the waiting Request).
func isAnswer(t wire.Type) bool { return t == Metrics || t == Health || t == Persisted }

// WithID is body prefixed with id.
func WithID(id uint32, body []byte) []byte {
	out := make([]byte, 4, 4+len(body))
	binary.BigEndian.PutUint32(out, id)
	return append(out, body...)
}

// SplitID is the id and the rest of a request or answer body.
func SplitID(body []byte) (uint32, []byte, error) {
	if len(body) < 4 {
		return 0, nil, wire.ErrShort
	}
	return binary.BigEndian.Uint32(body), body[4:], nil
}

// ErrClosed: the link ended before the answer.
var ErrClosed = errors.New("control: link closed")

// queueSize bounds the messages waiting to be written: a child that does not read its control
// socket loses messages (Send false) rather than blocking the primary.
const queueSize = 4096

// Link is one end of a control socket. Send and Request are safe for concurrent use; the handler of
// the messages that are not answers runs on the reader goroutine (Run), in order.
type Link struct {
	c      net.Conn
	max    int
	handle func(wire.Msg)

	out       chan []byte
	done      chan struct{}
	closeOnce sync.Once

	mu      sync.Mutex
	next    uint32
	pending map[uint32]chan []byte
}

// NewLink serves c; handle gets every message that is not an answer (nil: dropped). max bounds a
// message (0: wire.DefaultMax). The writer starts now; Run reads.
func NewLink(c net.Conn, max int, handle func(wire.Msg)) *Link {
	l := &Link{
		c: c, max: max, handle: handle,
		out: make(chan []byte, queueSize), done: make(chan struct{}), pending: map[uint32]chan []byte{},
	}
	go l.write()
	return l
}

func (l *Link) write() {
	for {
		select {
		case <-l.done:
			return
		case b := <-l.out:
			// Several queued messages leave in one write.
			for more := true; more && len(b) < 1<<20; {
				select {
				case next := <-l.out:
					b = append(b, next...)
				default:
					more = false
				}
			}
			if _, err := l.c.Write(b); err != nil {
				l.Close()
				return
			}
		}
	}
}

// Run reads until the socket ends (the other process is gone) or Close; then every Request waiting
// fails with ErrClosed and Done is closed.
func (l *Link) Run() error {
	defer l.Close()
	dec := wire.Decoder{Max: l.max}
	buf := make([]byte, 64<<10)
	for {
		n, err := l.c.Read(buf)
		if n > 0 {
			msgs, derr := dec.Push(buf[:n])
			for _, m := range msgs {
				l.dispatch(m)
			}
			if derr != nil {
				return derr
			}
		}
		if err != nil {
			return err
		}
	}
}

func (l *Link) dispatch(m wire.Msg) {
	if isAnswer(m.Type) {
		id, rest, err := SplitID(m.Body)
		if err != nil {
			return
		}
		l.mu.Lock()
		ch := l.pending[id]
		delete(l.pending, id)
		l.mu.Unlock()
		if ch != nil {
			ch <- rest
		}
		return
	}
	if l.handle != nil {
		l.handle(m)
	}
}

// Send queues one message; false when the link is closed or its queue is full.
func (l *Link) Send(t wire.Type, body []byte) bool {
	b := wire.Append(make([]byte, 0, wire.HeaderSize+len(body)), t, body)
	select {
	case <-l.done:
		return false
	default:
	}
	select {
	case l.out <- b:
		return true
	default:
		return false
	}
}

// Reply answers request id with t.
func (l *Link) Reply(t wire.Type, id uint32, body []byte) bool { return l.Send(t, WithID(id, body)) }

// Request sends t with a fresh id and returns the body of its answer (after the id); ctx bounds the
// wait.
func (l *Link) Request(ctx context.Context, t wire.Type, body []byte) ([]byte, error) {
	ch := make(chan []byte, 1)
	l.mu.Lock()
	l.next++
	if l.next == 0 {
		l.next = 1
	}
	id := l.next
	l.pending[id] = ch
	l.mu.Unlock()
	forget := func() {
		l.mu.Lock()
		delete(l.pending, id)
		l.mu.Unlock()
	}
	if !l.Send(t, WithID(id, body)) {
		forget()
		return nil, ErrClosed
	}
	select {
	case b := <-ch:
		return b, nil
	case <-ctx.Done():
		forget()
		return nil, ctx.Err()
	case <-l.done:
		forget()
		return nil, ErrClosed
	}
}

// Done is closed when the link ended.
func (l *Link) Done() <-chan struct{} { return l.done }

// Close ends the link.
func (l *Link) Close() error {
	var err error
	l.closeOnce.Do(func() {
		close(l.done)
		err = l.c.Close()
	})
	return err
}

// Pair is a connected unix stream socket pair: the parent's end as a net.Conn, the child's end as a
// file for exec.Cmd.ExtraFiles (the caller closes it once the child started).
func Pair() (net.Conn, *os.File, error) {
	fds, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_STREAM|syscall.SOCK_CLOEXEC, 0)
	if err != nil {
		return nil, nil, os.NewSyscallError("socketpair", err)
	}
	parent := os.NewFile(uintptr(fds[0]), "control-parent")
	defer parent.Close()
	c, err := net.FileConn(parent)
	if err != nil {
		_ = syscall.Close(fds[1])
		return nil, nil, err
	}
	return c, os.NewFile(uintptr(fds[1]), "control-child"), nil
}

// Inherited is the net.Conn of an inherited socket descriptor (ControlFD, ConnsFD).
func Inherited(fd int) (net.Conn, error) {
	f := os.NewFile(uintptr(fd), "inherited")
	if f == nil {
		return nil, os.ErrInvalid
	}
	defer f.Close()
	return net.FileConn(f)
}

// PassConn sends the descriptor of c over uc (one byte with SCM_RIGHTS). The caller still owns c
// and closes it: the receiver has its own descriptor.
func PassConn(uc *net.UnixConn, c syscall.Conn) error {
	raw, err := c.SyscallConn()
	if err != nil {
		return err
	}
	var werr error
	if err := raw.Control(func(fd uintptr) {
		_, _, werr = uc.WriteMsgUnix([]byte{0}, syscall.UnixRights(int(fd)), nil)
	}); err != nil {
		return err
	}
	return werr
}

// ConnListener is a net.Listener of the connections passed over a unix socket (PassConn).
type ConnListener struct {
	uc   *net.UnixConn
	addr net.Addr
	once sync.Once
}

// NewConnListener accepts the connections passed over uc; addr is what Addr reports.
func NewConnListener(uc *net.UnixConn, addr net.Addr) *ConnListener {
	return &ConnListener{uc: uc, addr: addr}
}

// Accept is the next passed connection. Once the socket is closed (Close, or the primary gone) it
// returns net.ErrClosed.
func (l *ConnListener) Accept() (net.Conn, error) {
	oob := make([]byte, syscall.CmsgSpace(4*8))
	var one [1]byte
	for {
		n, oobn, _, _, err := l.uc.ReadMsgUnix(one[:], oob)
		if err != nil {
			return nil, net.ErrClosed
		}
		if n == 0 && oobn == 0 {
			return nil, net.ErrClosed
		}
		fds := parseRights(oob[:oobn])
		if len(fds) == 0 {
			continue
		}
		// One descriptor per message; more would be a sender bug: keep the first, close the rest.
		for _, fd := range fds[1:] {
			_ = syscall.Close(fd)
		}
		syscall.CloseOnExec(fds[0])
		f := os.NewFile(uintptr(fds[0]), "passed")
		c, err := net.FileConn(f)
		_ = f.Close()
		if err != nil {
			continue
		}
		return c, nil
	}
}

func parseRights(oob []byte) []int {
	msgs, err := syscall.ParseSocketControlMessage(oob)
	if err != nil {
		return nil
	}
	var fds []int
	for i := range msgs {
		got, err := syscall.ParseUnixRights(&msgs[i])
		if err == nil {
			fds = append(fds, got...)
		}
	}
	return fds
}

// Close stops Accept.
func (l *ConnListener) Close() error {
	var err error
	l.once.Do(func() { err = l.uc.Close() })
	return err
}

// Addr is the address given to NewConnListener.
func (l *ConnListener) Addr() net.Addr { return l.addr }

// helloSize is a whole Hello message of a channel: the header and edge u16, pid u32.
const helloSize = wire.HeaderSize + 6

// errNotHello: the first bytes of a channel are not a Hello.
var errNotHello = errors.New("control: the channel does not start with hello")

// PeekHello is the edge index of the Hello a channel starts with, read with MSG_PEEK: the bytes stay
// in the socket for the channel's own reader, and c stays the *net.UnixConn it is (its writes keep
// writev). It waits for the whole Hello until the deadline.
func PeekHello(c *net.UnixConn, deadline time.Time) (int, error) {
	raw, err := c.SyscallConn()
	if err != nil {
		return 0, err
	}
	// The deadline bounds the wait for the first bytes too (raw.Read waits for readability).
	if err := c.SetReadDeadline(deadline); err != nil {
		return 0, err
	}
	defer c.SetReadDeadline(time.Time{})
	buf := make([]byte, helloSize)
	for {
		var n int
		var rerr error
		if err := raw.Read(func(fd uintptr) bool {
			n, _, rerr = syscall.Recvfrom(int(fd), buf, syscall.MSG_PEEK)
			return rerr != syscall.EAGAIN
		}); err != nil {
			return 0, err
		}
		if rerr != nil {
			return 0, rerr
		}
		if n == 0 {
			return 0, io.EOF
		}
		if n >= helloSize {
			break
		}
		// Part of the Hello: the rest follows at once.
		if time.Now().After(deadline) {
			return 0, os.ErrDeadlineExceeded
		}
		time.Sleep(time.Millisecond)
	}
	if binary.BigEndian.Uint32(buf) != 6 || wire.Type(buf[4]) != wire.Hello {
		return 0, errNotHello
	}
	edge, _, err := wire.DecodeHello(buf[wire.HeaderSize:])
	if err != nil {
		return 0, err
	}
	return int(edge), nil
}
