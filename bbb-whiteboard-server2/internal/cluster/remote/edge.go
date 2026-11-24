package remote

import (
	"context"
	"fmt"
	"log/slog"
	"net"
	"slices"
	"sync"
	"sync/atomic"
	"time"
	"unsafe"

	"bbb-whiteboard-server2/internal/cluster/wire"
)

// Edge is the processor's end of the channel from one edge.
type Edge struct {
	l     *link
	opts  Options
	log   *slog.Logger
	adopt func(*Conn, wire.Identity)
	index atomic.Int32

	mu    sync.Mutex
	conns map[uint32]*Conn

	table internTable
}

// NewEdge serves the channel c that an edge opened; adopt gets each new socket (Open) with its
// identity, on the channel's reader goroutine (it must not block). Run reads the channel.
func NewEdge(c net.Conn, opts Options, adopt func(*Conn, wire.Identity)) *Edge {
	e := &Edge{
		l:     newLink(c, opts),
		opts:  opts,
		log:   opts.logger(),
		adopt: adopt,
		conns: map[uint32]*Conn{},
		table: internTable{byKey: map[internKey]*internEntry{}, byID: map[uint32]*internEntry{}},
	}
	e.index.Store(-1)
	if opts.InternMinBytes > 0 {
		idle := opts.InternIdle
		if idle <= 0 {
			idle = defaultInternIdle
		}
		go e.table.sweepLoop(e.l, idle)
	}
	return e
}

// Run reads the channel until it ends or ctx is done; then every Conn of it is lost (Read returns
// io.EOF after what was received, Write fails with net.ErrClosed). Returns the reason.
func (e *Edge) Run(ctx context.Context) error {
	stop := context.AfterFunc(ctx, func() { e.l.close(ctx.Err()) })
	defer stop()
	err := e.l.readLoop(e.opts.MaxFrameBytes, e.handle)
	e.l.close(err)
	e.lost()
	if r := e.l.reason(); r != nil {
		err = r
	}
	return err
}

func (e *Edge) handle(m wire.Msg) error {
	if e.index.Load() < 0 {
		if m.Type != wire.Hello {
			return fmt.Errorf("remote: first message of type %d, want hello", m.Type)
		}
		edge, _, err := wire.DecodeHello(m.Body)
		if err != nil {
			return err
		}
		e.index.Store(int32(edge))
		return nil
	}
	switch m.Type {
	case wire.Open:
		conn, id, err := wire.DecodeOpen(m.Body)
		if err != nil {
			return err
		}
		c := newConn(e, conn, id.Remote)
		e.mu.Lock()
		if _, dup := e.conns[conn]; dup {
			e.mu.Unlock()
			return fmt.Errorf("remote: socket %d opened twice", conn)
		}
		e.conns[conn] = c
		e.mu.Unlock()
		e.adopt(c, id)
	case wire.Data:
		conn, at, p, err := wire.DecodeData(m.Body)
		if err != nil {
			return err
		}
		lagEdgeToProc().Observe(lag(at))
		if c := e.conn(conn); c != nil {
			c.push(p)
		}
	case wire.Written:
		conn, total, err := wire.DecodeTotal(m.Body)
		if err != nil {
			return err
		}
		if c := e.conn(conn); c != nil {
			c.setWritten(total)
		}
	case wire.Ended:
		conn, err := wire.DecodeConn(m.Body)
		if err != nil {
			return err
		}
		e.mu.Lock()
		c := e.conns[conn]
		delete(e.conns, conn)
		e.mu.Unlock()
		if c != nil {
			c.lose()
		}
	default:
		e.log.Warn("unexpected message from an edge", "type", int(m.Type), "edge", e.EdgeIndex())
	}
	return nil
}

func (e *Edge) conn(id uint32) *Conn {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.conns[id]
}

// lost ends every Conn of the channel.
func (e *Edge) lost() {
	e.mu.Lock()
	conns := e.conns
	e.conns = map[uint32]*Conn{}
	e.mu.Unlock()
	for _, c := range conns {
		c.lose()
	}
	e.table.reset()
}

// out queues bytes a Conn wrote: as data, or as a ref to an interned frame.
func (e *Edge) out(conn uint32, p []byte) bool {
	if e.opts.InternMinBytes > 0 && len(p) >= e.opts.InternMinBytes {
		return e.table.ref(e.l, conn, p)
	}
	return e.l.send(encode(wire.Out, func(b []byte) []byte { return wire.AppendData(b, conn, nowUs(), p) }))
}

// EdgeIndex is the edge index of the Hello; -1 before it.
func (e *Edge) EdgeIndex() int { return int(e.index.Load()) }

// Conns is the open sockets of this channel.
func (e *Edge) Conns() int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return len(e.conns)
}

// QueuedBytes is what waits to be written on the channel.
func (e *Edge) QueuedBytes() int64 { return e.l.queued.Load() }

// Close closes the channel.
func (e *Edge) Close() error {
	e.l.close(errClosedLocally)
	return nil
}

// internKey is a slice as the gateway hands it: the same compiled frame is the same memory and
// length for every socket it is written to.
type internKey struct {
	ptr *byte
	n   int
}

type internEntry struct {
	id uint32
	// buf holds the memory, so that no other slice gets the same address while the id lives.
	buf  []byte
	used time.Time
}

// internTable is the frames of one channel, shared by its Conns (B6-SPEC 2.4). The frame message
// and every ref and drop are queued while mu is held, so that on the channel a ref always follows
// its frame and never follows its drop.
type internTable struct {
	mu    sync.Mutex
	byKey map[internKey]*internEntry
	byID  map[uint32]*internEntry
	last  uint32
}

func (t *internTable) ref(l *link, conn uint32, p []byte) bool {
	k := internKey{unsafe.SliceData(p), len(p)}
	now := time.Now()
	t.mu.Lock()
	defer t.mu.Unlock()
	en := t.byKey[k]
	if en == nil {
		id := t.last
		for {
			id = wire.NextID(id)
			if _, used := t.byID[id]; !used {
				break
			}
		}
		t.last = id
		if !l.send(encode(wire.Frame, func(b []byte) []byte { return wire.AppendFrame(b, id, p) })) {
			return false
		}
		en = &internEntry{id: id, buf: p}
		t.byKey[k] = en
		t.byID[id] = en
	}
	en.used = now
	return l.send(encode(wire.Ref, func(b []byte) []byte { return wire.AppendRef(b, conn, nowUs(), en.id) }))
}

// sweep drops the frames unused for idle, with one drop message.
func (t *internTable) sweep(l *link, idle time.Duration) {
	cutoff := time.Now().Add(-idle)
	t.mu.Lock()
	defer t.mu.Unlock()
	var ids []uint32
	for k, en := range t.byKey {
		if !en.used.After(cutoff) {
			delete(t.byKey, k)
			delete(t.byID, en.id)
			ids = append(ids, en.id)
		}
	}
	if len(ids) > 0 {
		slices.Sort(ids)
		l.send(encode(wire.Drop, func(b []byte) []byte { return wire.AppendDrop(b, ids) }))
	}
}

func (t *internTable) sweepLoop(l *link, idle time.Duration) {
	tk := time.NewTicker(max(idle/4, time.Millisecond))
	defer tk.Stop()
	for {
		select {
		case <-l.done:
			t.reset()
			return
		case <-tk.C:
			t.sweep(l, idle)
		}
	}
}

// reset forgets every frame (the channel is gone: the memory goes).
func (t *internTable) reset() {
	t.mu.Lock()
	defer t.mu.Unlock()
	clear(t.byKey)
	clear(t.byID)
}
