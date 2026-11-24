package remote

import (
	"bufio"
	"bytes"
	"context"
	"io"
	"log/slog"
	"net"
	"os"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gobwas/ws"

	"bbb-whiteboard-server2/internal/cluster/wire"
	"bbb-whiteboard-server2/internal/lifecycle"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/telemetry"
)

// Pump is the edge's end of the channel to one processor.
type Pump struct {
	l         *link
	opts      Options
	log       *slog.Logger
	processor int

	mu     sync.Mutex
	socks  map[uint32]*socket
	lastID uint32
	up     bool
	lostCh chan struct{}
	flush  time.Duration // closeFlush when the pump was made

	// frames is the processor's interned frames, used only by Run's goroutine.
	frames map[uint32][]byte
}

// NewPump starts the channel c to processor `processor` and sends Hello{edge, pid}. Run reads it.
func NewPump(c net.Conn, edge, processor int, opts Options) *Pump {
	p := &Pump{
		l:         newLink(c, opts),
		opts:      opts,
		log:       opts.logger(),
		processor: processor,
		socks:     map[uint32]*socket{},
		up:        true,
		lostCh:    make(chan struct{}),
		flush:     closeFlush,
		frames:    map[uint32][]byte{},
	}
	p.l.send(encode(wire.Hello, func(b []byte) []byte { return wire.AppendHello(b, uint16(edge), uint32(os.Getpid())) }))
	return p
}

// Run reads the channel until it ends or ctx is done, then answers every socket of it as B6-SPEC
// 2.3 says for a lost processor, and returns.
func (p *Pump) Run(ctx context.Context) error {
	stop := context.AfterFunc(ctx, func() { p.l.close(ctx.Err()) })
	defer stop()
	err := p.l.readLoop(p.opts.MaxFrameBytes, p.handle)
	p.l.close(err)
	p.lose()
	p.frames = nil
	if r := p.l.reason(); r != nil {
		err = r
	}
	return err
}

func (p *Pump) handle(m wire.Msg) error {
	switch m.Type {
	case wire.Out:
		conn, at, b, err := wire.DecodeData(m.Body)
		if err != nil {
			return err
		}
		lagProcToEdge().Observe(lag(at))
		if s := p.sock(conn); s != nil && len(b) > 0 {
			s.push(op{kind: opData, b: b})
		}
	case wire.Frame:
		id, b, err := wire.DecodeFrame(m.Body)
		if err != nil {
			return err
		}
		p.frames[id] = b
	case wire.Ref:
		conn, at, id, err := wire.DecodeRef(m.Body)
		if err != nil {
			return err
		}
		lagProcToEdge().Observe(lag(at))
		s := p.sock(conn)
		if s == nil {
			break
		}
		b, ok := p.frames[id]
		if !ok {
			// A bug: the socket's stream is wrong from here (perhaps in the middle of a frame). It is
			// cut; the client resumes with sinceSeq.
			p.log.Error("a reference to an unknown frame, closing the socket", "processor", p.processor, "conn", conn, "frame", id)
			s.closeNow()
			break
		}
		if len(b) > 0 {
			s.push(op{kind: opData, b: b})
		}
	case wire.Drop:
		ids, err := wire.DecodeDrop(m.Body)
		if err != nil {
			return err
		}
		for _, id := range ids {
			delete(p.frames, id)
		}
	case wire.Consumed:
		conn, total, err := wire.DecodeTotal(m.Body)
		if err != nil {
			return err
		}
		if s := p.sock(conn); s != nil {
			if total > s.consumed.Load() {
				s.consumed.Store(total)
			}
			signal(s.rwake)
		}
	case wire.CloseWrite, wire.Close:
		conn, err := wire.DecodeConn(m.Body)
		if err != nil {
			return err
		}
		if s := p.sock(conn); s != nil {
			kind := opClose
			if m.Type == wire.CloseWrite {
				kind = opCloseWrite
			}
			s.push(op{kind: kind})
		}
	default:
		p.log.Warn("unexpected message from a processor", "type", int(m.Type), "processor", p.processor)
	}
	return nil
}

func (p *Pump) sock(id uint32) *socket {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.socks[id]
}

func (p *Pump) isLost() bool { return expired(p.lostCh) }

// lose answers every socket for a lost processor: after its queue, bye and close 4006 at a frame
// boundary, cut in the middle of one (socket.answerLost).
func (p *Pump) lose() {
	p.mu.Lock()
	if !p.up {
		p.mu.Unlock()
		return
	}
	p.up = false
	close(p.lostCh)
	socks := make([]*socket, 0, len(p.socks))
	for _, s := range p.socks {
		socks = append(socks, s)
	}
	p.mu.Unlock()
	slices.SortFunc(socks, func(a, b *socket) int { return int(int64(a.id) - int64(b.id)) })
	if len(socks) > 0 {
		p.log.Warn("channel to a processor lost", "processor", p.processor, "sockets", len(socks), "error", errString(p.l.reason()))
	}
	delays := lifecycle.DrainDelays(len(socks), p.opts.DrainWindowMs)
	for i, s := range socks {
		s.push(op{kind: opLost, delay: delays[i]})
	}
}

func errString(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

// Open hands an upgraded socket to the processor: br holds what was read past the handshake. False
// when the channel is down (the caller refuses the socket with 4006).
func (p *Pump) Open(nc net.Conn, br io.Reader, id wire.Identity) bool {
	p.mu.Lock()
	if !p.up || p.l.isClosed() {
		p.mu.Unlock()
		return false
	}
	cid := p.lastID
	for {
		cid = wire.NextID(cid)
		if _, used := p.socks[cid]; !used {
			break
		}
	}
	if !p.l.send(encode(wire.Open, func(b []byte) []byte { return wire.AppendOpen(b, cid, id) })) {
		p.mu.Unlock()
		return false
	}
	p.lastID = cid
	s := &socket{
		p: p, id: cid, nc: nc, br: br,
		rwake: make(chan struct{}, 1), wake: make(chan struct{}, 1),
		dead: make(chan struct{}), readerDone: make(chan struct{}), clientClosed: make(chan struct{}),
	}
	s.exits.Store(2)
	p.socks[cid] = s
	p.mu.Unlock()
	go s.readLoop()
	go s.writeLoop()
	return true
}

// Sockets is the open sockets of this channel.
func (p *Pump) Sockets() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return len(p.socks)
}

// Up: the channel is open.
func (p *Pump) Up() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.up && !p.l.isClosed()
}

// QueuedBytes is what waits to be written on the channel.
func (p *Pump) QueuedBytes() int64 { return p.l.queued.Load() }

// Close closes the channel (its sockets are then answered as for a lost processor).
func (p *Pump) Close() error {
	p.l.close(errClosedLocally)
	p.lose()
	return nil
}

type opKind uint8

const (
	opData opKind = iota
	opCloseWrite
	opClose
	opLost
)

// op is one thing for a socket's writer, in channel order.
type op struct {
	kind  opKind
	b     []byte
	delay int64 // opLost: the bye's retryAfterMs
}

// socket is one client socket of the edge: a reader that sends what the client writes, a writer
// that writes what the processor sends.
type socket struct {
	p  *Pump
	id uint32
	nc net.Conn
	br io.Reader

	// in is the bytes sent as data, consumed the processor's confirmation of them.
	in, consumed atomic.Uint64
	rwake        chan struct{}

	mu       sync.Mutex
	ops      []op
	finished bool
	force    *time.Timer
	wake     chan struct{}

	dead       chan struct{} // the socket is closed
	readerDone chan struct{}
	// clientClosed is closed once the client's close frame came (inb follows the client's frames).
	clientClosed chan struct{}
	inb          Boundary
	exits        atomic.Int32

	// The writer's own.
	bnd   Boundary
	total uint64
	wshut bool
}

func (s *socket) push(o op) {
	s.mu.Lock()
	if s.finished {
		s.mu.Unlock()
		return
	}
	s.ops = append(s.ops, o)
	if (o.kind == opClose || o.kind == opLost) && s.force == nil {
		// The queue before a close gets closeFlush at most.
		s.force = time.AfterFunc(s.p.flush, s.closeNow)
	}
	s.mu.Unlock()
	signal(s.wake)
	if o.kind == opLost {
		signal(s.rwake)
	}
}

// closeNow closes the socket at once; what is queued is dropped.
func (s *socket) closeNow() {
	s.mu.Lock()
	if s.finished {
		s.mu.Unlock()
		return
	}
	s.finished = true
	s.ops = nil
	if s.force != nil {
		s.force.Stop()
	}
	s.mu.Unlock()
	close(s.dead)
	_ = s.nc.Close()
}

// exit: the last of the reader and the writer removes the socket.
func (s *socket) exit() {
	if s.exits.Add(-1) != 0 {
		return
	}
	s.closeNow()
	s.p.mu.Lock()
	if s.p.socks[s.id] == s {
		delete(s.p.socks, s.id)
	}
	s.p.mu.Unlock()
}

func (s *socket) writeLoop() {
	defer s.exit()
	var bufs net.Buffers
	for {
		s.mu.Lock()
		for len(s.ops) == 0 && !s.finished {
			s.mu.Unlock()
			select {
			case <-s.wake:
			case <-s.dead:
			}
			s.mu.Lock()
		}
		if s.finished {
			s.mu.Unlock()
			return
		}
		i := 0
		for i < len(s.ops) && s.ops[i].kind == opData {
			bufs = append(bufs, s.ops[i].b)
			i++
		}
		ctl := op{kind: opData}
		if i == 0 {
			ctl = s.ops[0]
			i = 1
		}
		clear(s.ops[:i])
		s.ops = s.ops[i:]
		s.mu.Unlock()

		if len(bufs) > 0 {
			for _, b := range bufs {
				s.bnd.Feed(b)
			}
			w := bufs
			n, err := w.WriteTo(s.nc)
			clear(bufs)
			bufs = bufs[:0]
			s.total += uint64(n)
			s.p.l.send(encode(wire.Written, func(b []byte) []byte { return wire.AppendTotal(b, s.id, s.total) }))
			if err != nil {
				s.closeNow()
				return
			}
		}
		switch ctl.kind {
		case opCloseWrite:
			cw, ok := s.nc.(interface{ CloseWrite() error })
			if !ok {
				s.closeNow()
				return
			}
			_ = cw.CloseWrite()
			s.wshut = true
		case opClose:
			s.closeNow()
			return
		case opLost:
			s.answerLost(ctl.delay)
			return
		}
	}
}

// answerLost is the answer of a socket whose processor is lost, once its queue is written: at a
// frame boundary bye 4006 (connection life on) and close 4006, then the socket is closed once the
// client's close frame or its end came (at most closeFlush after the loss), as refuseSocket does;
// in the middle of a frame it is cut at once. Counted as the single process counts a server close. A socket the processor half closed
// already sent its own close frame (and counted it): it is just closed.
func (s *socket) answerLost(delay int64) {
	defer s.closeNow()
	if s.wshut {
		return
	}
	code := meeting.CloseUnavailable
	telemetry.Default.SocketClosed(lifecycle.CodeLabel(code), "server", false)
	if !s.bnd.AtBoundary() {
		return
	}
	var b bytes.Buffer
	if s.p.opts.Lifecycle {
		metrics.ByeSent.WithLabelValues(lifecycle.CodeLabel(code)).Inc()
		_ = ws.WriteFrame(&b, ws.NewTextFrame(lifecycle.ByeFrame(code, "unavailable", delay)))
	}
	_ = ws.WriteFrame(&b, ws.NewCloseFrame(ws.NewCloseFrameBody(ws.StatusCode(code), "unavailable")))
	if _, err := s.nc.Write(b.Bytes()); err != nil {
		return
	}
	if cw, ok := s.nc.(interface{ CloseWrite() error }); ok {
		_ = cw.CloseWrite()
	}
	select {
	case <-s.clientClosed:
	case <-s.readerDone:
	case <-s.dead:
	}
}

func (s *socket) readLoop() {
	defer s.exit()
	defer close(s.readerDone)
	var r io.Reader = s.nc
	switch br := s.br.(type) {
	case nil:
	case *bufio.Reader:
		// What the server's reader holds past the handshake goes first; then the socket itself.
		if n := br.Buffered(); n > 0 {
			b, _ := br.Peek(n)
			s.forward(b)
			_, _ = br.Discard(n)
		}
	default:
		r = br
	}
	buf := make([]byte, ReadChunk)
	for s.waitRoom() {
		n, err := r.Read(buf)
		if n > 0 {
			s.forward(buf[:n])
		}
		if err != nil {
			break
		}
	}
	if !s.p.isLost() {
		s.p.l.send(encode(wire.Ended, func(b []byte) []byte { return wire.AppendConn(b, s.id) }))
	}
	// Whatever ended the reading, the socket closes after its queue.
	s.push(op{kind: opClose})
}

// forward sends what the client wrote (nothing once the processor is lost: the reader then only
// waits for the client's close frame or its end).
func (s *socket) forward(b []byte) {
	if s.inb.closes == 0 {
		s.inb.Feed(b)
		if s.inb.closes > 0 {
			close(s.clientClosed)
		}
	}
	if s.p.isLost() {
		return
	}
	s.in.Add(uint64(len(b)))
	s.p.l.send(encode(wire.Data, func(d []byte) []byte { return wire.AppendData(d, s.id, nowUs(), b) }))
}

// waitRoom waits while the socket's unconfirmed bytes are at the window or the channel's queue is
// above the high water mark; false once the socket is closed.
func (s *socket) waitRoom() bool {
	p := s.p
	hw := int64(p.opts.HighWaterBytes)
	for {
		if p.isLost() || p.l.isClosed() {
			return !expired(s.dead)
		}
		over := hw > 0 && p.l.queued.Load() > hw
		if !over && s.in.Load()-s.consumed.Load() < InboundWindow {
			return true
		}
		var room <-chan struct{}
		if over {
			room = p.l.room()
		}
		select {
		case <-s.rwake:
		case <-room:
		case <-p.lostCh:
		case <-p.l.done:
		case <-s.dead:
			return false
		}
	}
}
