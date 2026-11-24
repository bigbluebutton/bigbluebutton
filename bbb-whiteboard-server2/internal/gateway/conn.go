package gateway

import (
	"bufio"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/gobwas/ws"

	"bbb-whiteboard-server2/internal/frame"
	"bbb-whiteboard-server2/internal/lifecycle"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/protocol"
	"bbb-whiteboard-server2/internal/telemetry"
	"bbb-whiteboard-server2/internal/tiers"
)

// closeTimeout is how long a socket that was sent a close frame may take to answer it before the
// TCP connection is cut (closeTimeout of ws).
const closeTimeout = 30 * time.Second

// inputQueue is how many decoded messages wait for the meeting's load; beyond it the reader stops
// reading (TCP backpressure).
const inputQueue = 16

// writeSampleMask: one write in 16 is timed (wb_socket_write_seconds).
const writeSampleMask = 15

type itemKind uint8

const (
	itemFrame itemKind = iota
	itemPage
	itemPing
	itemPong
	itemClose
	itemTick
)

type item struct {
	kind  itemKind
	frame []byte
	page  *meeting.PageAnswer
	tick  []meeting.TickMessage
	// size is what the item counts in queued until the writer took it (a page answer: its estimate,
	// its real chunks are counted while they are written; a tick item until it is written).
	size int64
	// echo: the answer to the client's close frame; the connection ends once it is written.
	echo bool
	// cut: the connection is cut once this close frame is written (a slow consumer).
	cut bool
	// at is when it was queued (writer_queue_wait), with stage timings on.
	at time.Time
}

// conn is one socket: it implements meeting.Peer and meeting.TickPeer for its meeting's actor.
type conn struct {
	srv   *Server
	nc    net.Conn
	br    io.Reader
	id    meeting.Identity
	token string

	ctx    context.Context
	cancel context.CancelFunc

	wmu sync.Mutex // one frame write at a time

	mu sync.Mutex
	// lane is everything to write, in the order it was queued (ws writes in send order): previews
	// too, so that an elements frame never overtakes a preview queued before it. SendPreview's bound
	// on queued bytes keeps the previews in it few.
	lane       []item
	queued     int64
	closing    bool // a close frame is queued (or the socket is gone): nothing else is accepted
	terminated bool
	// closeTimer cuts a socket that does not answer its close frame within closeTimeout; stopped
	// when the socket ends, so that a closed socket (and its server and meetings) is not held for it.
	closeTimer *time.Timer
	// cut: the input could not be read on (a protocol error): the connection is half closed right
	// after the close frame instead of waiting for the client's.
	cut bool
	// peerClosed: the client's close frame came; the writer stops a page answer between chunks so
	// that nothing follows the close echo.
	peerClosed bool
	wake       chan struct{}
	// life is the connection life (lifecycle.enabled), guarded by mu; nil keeps the V0 rules.
	life *lifecycle.Life
	// The close as wb_socket_closes_total counts it: the code and who sent the close first.
	closeCode   int
	closeBy     string
	byHeartbeat bool
	counted     bool

	missedPings atomic.Int32
	// pingAt is the V0 ping in flight (Unix ns, 0 for none), for wb_socket_rtt_seconds.
	pingAt atomic.Int64
	// What the socket said since the last heartbeat (wb_heartbeat_total).
	pongSince, messageSince atomic.Bool
	done                    chan struct{}
	// exits counts the goroutines still running (reader, writer, joiner); the last one out cleans up.
	exits atomic.Int32

	// What the hello granted, for the writer, /metrics and the stats merge.
	helloSeen, asked atomic.Bool
	tier             atomic.Value
	writes           atomic.Uint64

	// The input: while the meeting loads, the reader queues messages in pending and the joiner
	// goroutine handles them once it has the session; then the joiner hands the dispatcher over
	// (direct) and ends, and the reader handles each message itself. inMu orders the hand-over.
	inMu    sync.Mutex
	inCond  *sync.Cond
	pending []inbound
	direct  bool
	discard bool // the load failed or the session refused a message: the input is dropped
	d       *dispatcher

	sess atomic.Pointer[meeting.Session]
}

var _ meeting.TickPeer = (*conn)(nil)

// inbound is one text message for the dispatcher.
type inbound struct {
	msg  protocol.ClientMessage
	perr *protocol.ProtocolError
	text []byte
}

func newConn(s *Server, nc net.Conn, br io.Reader, id meeting.Identity, token string) *conn {
	ctx, cancel := context.WithCancel(context.Background())
	br = readerOf(nc, br)
	c := &conn{
		srv: s, nc: nc, br: br, id: id, token: token, ctx: ctx, cancel: cancel,
		wake: make(chan struct{}, 1), done: make(chan struct{}),
	}
	if s.opts.Protocol.Lifecycle.Enabled {
		c.life = lifecycle.NewLife(s.opts.Protocol.Lifecycle.Limits, s.clk.Now())
	}
	c.tier.Store(tiers.Viewer)
	c.inCond = sync.NewCond(&c.inMu)
	return c
}

// start runs the reader and the writer, and the joiner until the meeting is open: two goroutines
// per open socket (spec B 4.1 item 2).
func (c *conn) start() {
	c.exits.Store(3)
	exit := func() {
		if c.exits.Add(-1) != 0 {
			return
		}
		if sess := c.sess.Load(); sess != nil {
			sess.Leave()
		}
		c.recordClose(1006, "transport")
		c.srv.remove(c)
		c.srv.log.Info("disconnected", "meetingId", c.id.MeetingID, "userId", c.id.UserID)
	}
	go func() { defer exit(); c.writeLoop() }()
	go func() { defer exit(); c.readLoop() }()
	go func() { defer exit(); c.dispatch() }()
}

// recordClose counts the socket's close once (recordClose of connection.ts): the server's code
// when it closed first, else what the client sent, else 1006 by the transport.
func (c *conn) recordClose(code int, by string) {
	c.mu.Lock()
	if c.counted {
		c.mu.Unlock()
		return
	}
	c.counted = true
	if c.closeBy != "" {
		code, by = c.closeCode, c.closeBy
	}
	byHeartbeat := c.byHeartbeat
	c.mu.Unlock()
	telemetry.Default.SocketClosed(lifecycle.CodeLabel(code), by, byHeartbeat)
}

func (c *conn) isDone() bool {
	select {
	case <-c.done:
		return true
	default:
		return false
	}
}

// deliver is one decoded message from the reader: queued while the meeting loads, handled on the
// reader once the joiner handed over. False when the connection is gone.
func (c *conn) deliver(in inbound) bool {
	c.inMu.Lock()
	for !c.direct && !c.discard && len(c.pending) >= inputQueue && !c.isDone() {
		c.inCond.Wait()
	}
	if c.isDone() {
		c.inMu.Unlock()
		return false
	}
	if c.discard {
		c.inMu.Unlock()
		return true
	}
	if !c.direct {
		c.pending = append(c.pending, in)
		c.inCond.Broadcast()
		c.inMu.Unlock()
		return true
	}
	d := c.d
	c.inMu.Unlock()
	if err := d.handle(in); err != nil {
		c.dropInput()
	}
	return true
}

// dropInput drops what is queued and everything that follows.
func (c *conn) dropInput() {
	c.inMu.Lock()
	c.discard = true
	c.pending = nil
	c.inCond.Broadcast()
	c.inMu.Unlock()
}

// UserID implements meeting.Peer.
func (c *conn) UserID() string { return c.id.UserID }

func (c *conn) signal() {
	select {
	case c.wake <- struct{}{}:
	default:
	}
}

// lifeAfter applies the connection life to the queue after a write or an enqueue: the state
// transitions (wb_socket_state_transitions_total, wb_conn_state_transitions_total), and a dead
// socket is closed at once. Called without mu.
func (c *conn) lifeAfter() {
	c.mu.Lock()
	life := c.life
	if life == nil || c.closing {
		c.mu.Unlock()
		return
	}
	queued := c.queued
	if life.State() == lifecycle.OK && queued < c.srv.opts.Protocol.Lifecycle.Limits.CongestedBytes {
		c.mu.Unlock()
		return
	}
	tr, changed := life.OnBuffered(queued, c.srv.clk.Now())
	c.mu.Unlock()
	if !changed {
		return
	}
	countTransition(tr, "bytes")
	if tr.To == lifecycle.Dead {
		c.closeSlow(false)
	}
}

func countTransition(tr lifecycle.Transition, reason string) {
	metrics.StateTransitions.WithLabelValues(string(tr.From), string(tr.To)).Inc()
	metrics.ConnStateTransitions.WithLabelValues(string(tr.From), string(tr.To), reason).Inc()
}

// closeSlow closes a socket that does not read (closeSlow of meetings.ts).
func (c *conn) closeSlow(byHeartbeat bool) {
	c.mu.Lock()
	closing := c.closing
	queued := c.queued
	c.mu.Unlock()
	if closing {
		return
	}
	metrics.SlowConsumers.Inc()
	c.srv.log.Warn("closing a socket that does not read", "meetingId", c.id.MeetingID, "userId", c.id.UserID, "buffered", queued)
	c.closeWith(meeting.CloseSlowConsumer, "slow consumer", lifecycle.RetryAfter(meeting.CloseSlowConsumer, "slow consumer", 0), byHeartbeat)
}

// enqueue appends one item to the lane; false when the connection is closing.
func (c *conn) enqueue(it item) bool {
	c.mu.Lock()
	if c.closing {
		c.mu.Unlock()
		return false
	}
	if c.srv.opts.MaxQueuedBytes > 0 && c.queued+it.size > c.srv.opts.MaxQueuedBytes {
		c.mu.Unlock()
		c.srv.log.Warn("closing a socket that does not read", "meetingId", c.id.MeetingID, "userId", c.id.UserID)
		c.Close(meeting.CloseSlowConsumer, "slow consumer")
		return false
	}
	if telemetry.Default.Enabled() {
		it.at = time.Now()
	}
	c.lane = append(c.lane, it)
	c.queued += it.size
	c.mu.Unlock()
	c.signal()
	c.lifeAfter()
	return true
}

// Send implements meeting.Peer.
func (c *conn) Send(out meeting.Outbound) bool {
	it := item{kind: itemFrame, frame: out.Frame, size: int64(len(out.Frame))}
	if out.Page != nil {
		it = item{kind: itemPage, page: out.Page, size: out.Page.EstimatedBytes()}
	}
	return c.enqueue(it)
}

// SendTick implements meeting.TickPeer: the messages of one tick, one lane item.
func (c *conn) SendTick(msgs []meeting.TickMessage) bool {
	var size int64
	for _, m := range msgs {
		size += tickMessageSize(m)
	}
	return c.enqueue(item{kind: itemTick, tick: msgs, size: size})
}

func tickMessageSize(m meeting.TickMessage) int64 {
	switch {
	case m.Shared != nil:
		return int64(m.Shared.PayloadLen())
	case m.Unit != nil:
		return int64(len(m.Unit.Text()))
	case m.Text != nil:
		return int64(len(m.Text))
	case m.Page != nil:
		return m.Page.EstimatedBytes()
	case m.Envelope != nil:
		n := int64(32)
		for _, p := range m.Envelope.Parts {
			if p.Page != nil {
				n += p.Page.EstimatedBytes()
			} else {
				n += int64(len(p.Text)) + 1
			}
		}
		return n
	}
	return 0
}

// SkipsPreviews implements meeting.TickPeer (skipsPreviews of batch.ts).
func (c *conn) SkipsPreviews() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.life != nil {
		return c.life.State() != lifecycle.OK
	}
	return c.queued > c.srv.opts.PreviewMaxBufferedBytes
}

// SetTier implements meeting.TickPeer.
func (c *conn) SetTier(t tiers.Tier) { c.tier.Store(t) }

func (c *conn) tierOf() tiers.Tier {
	if t, ok := c.tier.Load().(tiers.Tier); ok {
		return t
	}
	return tiers.Viewer
}

// reply queues a frame of the connection itself (no slow consumer rule: these are small).
func (c *conn) reply(frame []byte) {
	c.mu.Lock()
	if c.closing {
		c.mu.Unlock()
		return
	}
	c.lane = append(c.lane, item{kind: itemFrame, frame: frame})
	c.queued += int64(len(frame))
	c.mu.Unlock()
	c.signal()
}

// control queues a ping or a pong behind what the lane holds (ws sends them in order too).
func (c *conn) control(kind itemKind, payload []byte) {
	c.mu.Lock()
	if c.closing {
		c.mu.Unlock()
		return
	}
	c.lane = append(c.lane, item{kind: kind, frame: payload})
	c.mu.Unlock()
	c.signal()
}

// SendPreview implements meeting.Peer.
func (c *conn) SendPreview(frame []byte) bool {
	c.mu.Lock()
	if c.closing || c.queued > c.srv.opts.PreviewMaxBufferedBytes || (c.life != nil && c.life.State() != lifecycle.OK) {
		c.mu.Unlock()
		return false
	}
	c.queued += int64(len(frame))
	c.lane = append(c.lane, item{kind: itemFrame, frame: frame, size: int64(len(frame))})
	c.mu.Unlock()
	c.signal()
	c.lifeAfter()
	return true
}

// QueuedBytes implements meeting.Peer.
func (c *conn) QueuedBytes() int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.queued
}

// Close implements meeting.Peer: with the connection life on a bye with retryAfterMs of the close
// code table goes first; the close frame goes behind what is queued, as ws.close sends it; a socket
// that does not answer it within closeTimeout is cut.
func (c *conn) Close(code int, reason string) {
	c.closeWith(code, reason, lifecycle.RetryAfter(code, reason, c.srv.opts.Protocol.Lifecycle.AdmissionRetryAfterMs), false)
}

// closeWith is close(code, reason, retryAfterMs) of connection.ts. A slow consumer is cut once its
// close frame is written: it does not read, so it would not answer either.
func (c *conn) closeWith(code int, reason string, retryAfterMs int64, byHeartbeat bool) {
	c.closeFrame(code, reason, retryAfterMs, byHeartbeat, true)
}

// closeFrame queues the close frame, after a bye when withBye and the life is on. The reader's
// protocol failures (1002, 1007, 1009) go without one: ws closes those itself in Node, no
// application bye before them.
func (c *conn) closeFrame(code int, reason string, retryAfterMs int64, byHeartbeat, withBye bool) {
	c.mu.Lock()
	if c.closing {
		c.mu.Unlock()
		return
	}
	c.closing = true
	c.closeCode, c.closeBy, c.byHeartbeat = code, "server", byHeartbeat
	if c.life != nil && withBye {
		bye := lifecycle.ByeFrame(code, reason, retryAfterMs)
		c.lane = append(c.lane, item{kind: itemFrame, frame: bye, size: int64(len(bye))})
		c.queued += int64(len(bye))
		metrics.ByeSent.WithLabelValues(lifecycle.CodeLabel(code)).Inc()
	}
	c.lane = append(c.lane, item{kind: itemClose, frame: ws.NewCloseFrameBody(ws.StatusCode(code), reason), cut: code == meeting.CloseSlowConsumer})
	c.closeTimer = time.AfterFunc(closeTimeout, c.terminate)
	c.mu.Unlock()
	// Counted when the server decides it (the socket may take a while to go).
	c.recordClose(code, "server")
	c.signal()
}

// terminate cuts the TCP connection without a close frame (ws.terminate).
func (c *conn) terminate() {
	c.mu.Lock()
	if c.terminated {
		c.mu.Unlock()
		return
	}
	c.terminated = true
	c.closing = true
	lane := c.lane
	c.lane = nil
	c.queued = 0
	if c.closeTimer != nil {
		c.closeTimer.Stop()
	}
	c.mu.Unlock()
	for _, it := range lane {
		dropped(it)
	}
	c.cancel()
	_ = c.nc.Close()
	close(c.done)
	// A reader waiting for room in the load queue wakes up and sees the end.
	c.inMu.Lock()
	c.inCond.Broadcast()
	c.inMu.Unlock()
}

// dropped ends an item that will never be written (wb_frames_dropped_total): its page answers end.
func dropped(it item) {
	switch it.kind {
	case itemPage:
		it.page.Done()
		metrics.FramesDropped.WithLabelValues("page", "closed").Inc()
	case itemFrame:
		metrics.FramesDropped.WithLabelValues(telemetry.FrameKind(it.frame), "closed").Inc()
	case itemTick:
		metrics.FramesDropped.WithLabelValues("tick", "closed").Inc()
		endPages(it.tick)
	}
}

// endPages ends every page answer of a tick item (Done is idempotent): written, dropped, or cut
// short by a failed write, the page is no longer busy for the residency rules.
func endPages(msgs []meeting.TickMessage) {
	for _, m := range msgs {
		if m.Page != nil {
			m.Page.Done()
		}
		if m.Envelope != nil {
			for _, p := range m.Envelope.Parts {
				if p.Page != nil {
					p.Page.Done()
				}
			}
		}
	}
}

// heartbeat is the heartbeat of one socket (connection.ts heartbeat): the V0 rule with the life
// off, the rules of lifecycle.Life with it on.
func (c *conn) heartbeat(now time.Time) {
	c.mu.Lock()
	if c.closing {
		c.mu.Unlock()
		return
	}
	queued := c.queued
	depth := len(c.lane)
	life := c.life
	c.mu.Unlock()
	metrics.OutboundQueuedBytes.Observe(float64(queued))
	metrics.WriterQueueDepth.Observe(float64(depth))
	pong, message := c.pongSince.Swap(false), c.messageSince.Swap(false)
	if life == nil {
		if c.missedPings.Load() >= 2 {
			telemetry.Default.Heartbeat("terminated")
			c.mu.Lock()
			c.byHeartbeat = true
			c.mu.Unlock()
			c.terminate()
			return
		}
		if pong {
			telemetry.Default.Heartbeat("pong")
		}
		c.missedPings.Add(1)
		c.pingAt.Store(now.UnixNano())
		c.control(itemPing, nil)
		return
	}
	c.mu.Lock()
	// A congested socket whose queue drained without a write since gets its state from the queue
	// here, before the rules, so it does not die congested with an empty queue.
	if life.State() == lifecycle.Congested {
		if tr, ok := life.OnBuffered(queued, now); ok {
			countTransition(tr, "bytes")
		}
	}
	before := life.State()
	action := life.Heartbeat(now, queued)
	after := life.State()
	c.mu.Unlock()
	if after != before {
		countTransition(lifecycle.Transition{From: before, To: after}, "deadline")
	}
	switch action {
	case lifecycle.SkipBacklog:
		// The pong would wait behind the queue: nothing is sent and nothing is charged.
		telemetry.Default.Heartbeat("skipped_backlog")
	case lifecycle.IdleClose:
		telemetry.Default.Heartbeat("terminated")
		c.closeWith(meeting.CloseIdle, "idle", lifecycle.RetryAfter(meeting.CloseIdle, "idle", 0), true)
	case lifecycle.DeadClose:
		telemetry.Default.Heartbeat("terminated")
		c.closeSlow(true)
	default:
		if pong {
			telemetry.Default.Heartbeat("pong")
		} else if message {
			telemetry.Default.Heartbeat("alive_by_message")
		}
		c.control(itemPing, nil)
	}
}

// congestedFor is how long the socket has been congested at now; 0 when it is not (or closing).
func (c *conn) congestedFor(now time.Time) (time.Duration, int64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.life == nil || c.closing {
		return 0, c.queued
	}
	since, ok := c.life.CongestedSince()
	if !ok {
		return 0, c.queued
	}
	return now.Sub(since), c.queued
}

// next takes the next thing to write, in lane order.
func (c *conn) next() (item, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.terminated {
		return item{}, false
	}
	if len(c.lane) > 0 {
		it := c.lane[0]
		c.lane[0] = item{}
		c.lane = c.lane[1:]
		return it, true
	}
	return item{}, false
}

// written takes n bytes off the queue once they were written.
func (c *conn) written(n int) { c.writtenN(int64(n)) }

func (c *conn) writtenN(n int64) {
	c.mu.Lock()
	c.queued -= n
	if c.queued < 0 {
		c.queued = 0
	}
	c.mu.Unlock()
}

// writeTimeout bounds one socket write: WriteTimeout, or with the connection life on long enough
// for its own rules (a socket congested for congestedDeadMs is closed with 4009, ws has no write
// timeout): a client that pauses its reading for a while is not cut by the deadline first.
func (c *conn) writeTimeout() time.Duration {
	t := c.srv.opts.WriteTimeout
	if c.life != nil {
		l := c.srv.opts.Protocol.Lifecycle.Limits
		t = max(t, l.CongestedDead+l.IdleTimeout)
	}
	return t
}

// writePiece is how much of a frame one write deadline covers.
const writePiece = 64 << 10

// timed runs one socket write: its deadline, wb_socket_write_seconds one in 16, the time a writer
// was blocked.
func (c *conn) timed(compressed bool, write func() error) error {
	start := time.Now()
	err := write()
	d := time.Since(start)
	if c.writes.Add(1)&writeSampleMask == 0 {
		label := "false"
		if compressed {
			label = "true"
		}
		metrics.SocketWriteSeconds.WithLabelValues(label).Observe(d.Seconds())
		telemetry.Default.Stage("socket_write", "", d, telemetry.StageContext{MeetingID: c.id.MeetingID})
	}
	if d >= time.Millisecond {
		metrics.WriterBlocked.Add(d.Seconds())
	}
	return err
}

// write writes one frame. WriteTimeout bounds each piece of writePiece bytes, so a socket is cut
// when it stops taking data, not when a large frame is slow to a slow client.
func (c *conn) write(f ws.Frame) error {
	c.wmu.Lock()
	defer c.wmu.Unlock()
	return c.timed(false, func() error {
		_ = c.nc.SetWriteDeadline(time.Now().Add(c.writeTimeout()))
		if len(f.Payload) <= writePiece {
			return ws.WriteFrame(c.nc, f)
		}
		if err := ws.WriteHeader(c.nc, f.Header); err != nil {
			return err
		}
		for p := f.Payload; len(p) > 0; {
			n := min(len(p), writePiece)
			_ = c.nc.SetWriteDeadline(time.Now().Add(c.writeTimeout()))
			if _, err := c.nc.Write(p[:n]); err != nil {
				return err
			}
			p = p[n:]
		}
		return nil
	})
}

// writeText writes one text message and counts it (wb_frames_out_total, wb_bytes_wire_total).
func (c *conn) writeText(text []byte, kind string) error {
	err := c.write(ws.NewTextFrame(text))
	if err == nil {
		c.countOut(text, kind, false, false)
	}
	return err
}

// countOut counts one data message written: its JSON text by kind, its bytes on the wire by tier
// and compressed (a 0x01 frame; the Go server never negotiates permessage-deflate).
func (c *conn) countOut(payload []byte, kind string, binary, compressed bool) {
	if !binary {
		if kind == "" {
			kind = telemetry.FrameKind(payload)
		}
		telemetry.Default.FrameOut(kind, len(payload))
	}
	label := "false"
	if compressed {
		label = "true"
	}
	metrics.BytesWire.WithLabelValues(string(c.tierOf()), label).Add(float64(len(payload)))
}

func (c *conn) writeLoop() {
	defer c.terminate()
	for {
		it, ok := c.next()
		if !ok {
			select {
			case <-c.wake:
				continue
			case <-c.done:
				return
			}
		}
		if !it.at.IsZero() {
			telemetry.Default.Stage("writer_queue_wait", "", time.Since(it.at), telemetry.StageContext{MeetingID: c.id.MeetingID})
		}
		var err error
		switch it.kind {
		case itemFrame:
			err = c.writeText(it.frame, "")
			c.written(len(it.frame))
			c.lifeAfter()
		case itemPage:
			err = c.writePage(it.page, it.size)
			it.page.Done()
			c.lifeAfter()
		case itemTick:
			err = c.writeTick(it.tick)
			c.writtenN(it.size)
			c.lifeAfter()
		case itemPing:
			err = c.write(ws.NewPingFrame(it.frame))
		case itemPong:
			err = c.write(ws.NewPongFrame(it.frame))
		case itemClose:
			err = c.write(ws.NewCloseFrame(it.frame))
			if it.echo {
				return
			}
			if err == nil {
				if it.cut {
					return
				}
				c.mu.Lock()
				cut := c.cut
				c.mu.Unlock()
				if cut {
					if hc, ok := c.nc.(interface{ CloseWrite() error }); ok {
						_ = hc.CloseWrite()
					} else {
						c.terminate()
					}
				}
				// The reader ends the connection when the client's close frame (or its end) comes.
				<-c.done
				return
			}
		}
		if err != nil {
			return
		}
	}
}

// writePage writes a page answer's chunks one frame each, counting each while it is written: text
// frames, or for a socket granted deflate the binary frames of shared compression. A client's close
// frame stops it between chunks. estimate is what the queue holds for the answer (its
// EstimatedBytes, 0 when the caller holds it): each chunk's bytes take the place of as much of it
// when the chunk is built, the rest goes once the answer is written, so the queue never shows empty
// while the chunks are encoded (a heartbeat then would ping and leave the socket out of the budget).
func (c *conn) writePage(page *meeting.PageAnswer, estimate int64) error {
	frames := page.Frames()
	binaryFrames := page.Deflate()
	if binaryFrames {
		frames = page.BinaryFrames()
	}
	left := estimate
	defer func() { c.writtenN(left) }()
	var err error
	for f := range frames {
		c.mu.Lock()
		stop := c.peerClosed
		release := min(left, int64(len(f)))
		left -= release
		c.queued += int64(len(f)) - release
		c.mu.Unlock()
		if stop {
			c.written(len(f))
			break
		}
		if err == nil {
			if binaryFrames {
				err = c.writeBinary(f)
			} else {
				err = c.writeText(f, "page")
			}
		}
		c.written(len(f))
		if err != nil {
			break
		}
	}
	return err
}

// writeBinary writes a prefixed binary frame (0x00 or 0x01) and counts it.
func (c *conn) writeBinary(payload []byte) error {
	compressed := len(payload) > 0 && payload[0] == frame.PrefixDeflate
	err := c.wmuWrite(compressed, func() error { return ws.WriteFrame(c.nc, ws.NewBinaryFrame(payload)) })
	if err == nil {
		c.countOut(payload, "", true, compressed)
		telemetry.Default.FrameOut("page", len(payload))
	}
	return err
}

func (c *conn) wmuWrite(compressed bool, write func() error) error {
	c.wmu.Lock()
	defer c.wmu.Unlock()
	return c.timed(compressed, func() error {
		_ = c.nc.SetWriteDeadline(time.Now().Add(c.writeTimeout()))
		return write()
	})
}

// writeTick writes the messages of one tick in order: the compiled shared frames as they are, the
// units once their deflate is done, the personal texts framed here. Consecutive messages go out in
// one writev; a page answer is written chunk by chunk.
func (c *conn) writeTick(msgs []meeting.TickMessage) error {
	// A write that fails or a socket that closes while a unit is deflated returns early: the page
	// answers after that point still end.
	defer endPages(msgs)
	var bufs net.Buffers
	var size int
	var counts []func()
	flush := func() error {
		if len(bufs) == 0 {
			return nil
		}
		b := bufs
		bufs, size = nil, 0
		pending := counts
		counts = nil
		err := c.wmuWrite(false, func() error { return c.writeBuffers(b) })
		if err == nil {
			for _, f := range pending {
				f()
			}
		}
		return err
	}
	add := func(wire []byte, count func()) error {
		bufs = append(bufs, wire)
		size += len(wire)
		counts = append(counts, count)
		if size >= writePiece {
			return flush()
		}
		return nil
	}
	text := func(payload []byte, kind string) error {
		var h [ws.MaxHeaderSize]byte
		n := headerTo(h[:], ws.OpText, len(payload))
		if err := add(append([]byte(nil), h[:n]...), func() {}); err != nil {
			return err
		}
		return add(payload, func() { c.countOut(payload, kind, false, false) })
	}
	for _, m := range msgs {
		var err error
		switch {
		case m.Shared != nil:
			wire := m.Shared.Wire()
			payload := wire[len(wire)-m.Shared.PayloadLen():]
			err = add(wire, func() { c.countOut(payload, "", false, false) })
		case m.Unit != nil:
			if err = flush(); err != nil {
				return err
			}
			select {
			case <-m.Unit.Done():
			case <-c.done:
				return errClosed
			}
			cf := m.Unit.Compiled()
			f := m.Unit.Frame()
			compressed := len(f) > 0 && f[0] == frame.PrefixDeflate
			text := m.Unit.Text()
			err = add(cf.Wire(), func() {
				c.countOut(f, "", true, compressed)
				telemetry.Default.FrameOut(telemetry.FrameKind(text), len(text))
			})
		case m.Text != nil:
			err = text(m.Text, "")
		case m.Envelope != nil:
			err = text(c.envelope(m.Envelope), "batch")
		case m.Page != nil:
			if err = flush(); err != nil {
				return err
			}
			err = c.writePage(m.Page, 0)
			m.Page.Done()
		default:
			c.srv.log.Error("an empty tick message", "meetingId", c.id.MeetingID, "userId", c.id.UserID)
		}
		if err != nil {
			return err
		}
	}
	return flush()
}

// writeBuffers writes b in writevs of at most writePiece bytes, the deadline refreshed before each
// (as write does for one large frame): a large tick item to a slow reader is cut when the socket
// stops taking data, not because the whole item takes longer than one deadline.
func (c *conn) writeBuffers(b net.Buffers) error {
	for len(b) > 0 {
		var piece net.Buffers
		piece, b = nextPiece(b, writePiece)
		_ = c.nc.SetWriteDeadline(time.Now().Add(c.writeTimeout()))
		if _, err := piece.WriteTo(c.nc); err != nil {
			return err
		}
	}
	return nil
}

// nextPiece takes the buffers of the next write of at most limit bytes off b. A buffer that does not
// fit what is left of the piece starts the next piece whole; only a buffer larger than limit is cut,
// at multiples of limit from its own start. So a frame shared by many sockets is cut at the same
// offsets for each of them, whatever precedes it: a cluster's channel then carries each of its
// pieces once (B6-SPEC 2.4: interning keys on the slice).
func nextPiece(b net.Buffers, limit int) (piece, rest net.Buffers) {
	n := 0
	for len(b) > 0 {
		e := b[0]
		if n+len(e) <= limit {
			piece = append(piece, e)
			n += len(e)
			b = b[1:]
			continue
		}
		if n == 0 {
			piece = append(piece, e[:limit])
			b[0] = e[limit:]
		}
		break
	}
	return piece, b
}

// envelope assembles a personal batch envelope, its page answers expanded into their chunk texts.
func (c *conn) envelope(env *meeting.TickEnvelope) []byte {
	var items [][]byte
	for _, p := range env.Parts {
		if p.Page != nil {
			for f := range p.Page.Frames() {
				items = append(items, f)
			}
			p.Page.Done()
			continue
		}
		items = append(items, p.Text)
	}
	return frame.BatchEnvelope(items, env.TS)
}

// headerTo writes the header of a final unmasked frame of op and length n into b; returns its size.
func headerTo(b []byte, op ws.OpCode, n int) int {
	b[0] = 0x80 | byte(op)
	switch {
	case n < 126:
		b[1] = byte(n)
		return 2
	case n <= 0xffff:
		b[1] = 126
		binary.BigEndian.PutUint16(b[2:], uint16(n))
		return 4
	}
	b[1] = 127
	binary.BigEndian.PutUint64(b[2:], uint64(n))
	return 10
}

var (
	errTooBig      = errors.New("gateway: message too big")
	errProtocol    = errors.New("gateway: protocol error")
	errInvalidText = errors.New("gateway: invalid UTF-8")
)

// inboundFrame is any frame from the client: life (spec-protocolo-saida.md 5.8 item 1).
func (c *conn) inboundFrame() {
	c.messageSince.Store(true)
	c.mu.Lock()
	if c.life != nil {
		c.life.OnInbound(c.srv.clk.Now())
	}
	c.mu.Unlock()
}

// onPong is a pong: the round trip of the ping in flight (wb_socket_rtt_seconds).
func (c *conn) onPong() {
	c.missedPings.Store(0)
	c.pongSince.Store(true)
	now := c.srv.clk.Now()
	var rtt time.Duration
	var ok bool
	c.mu.Lock()
	if c.life != nil {
		rtt, ok = c.life.OnPong(now)
	}
	c.mu.Unlock()
	if c.life == nil {
		if at := c.pingAt.Swap(0); at != 0 {
			rtt, ok = now.Sub(time.Unix(0, at)), true
		}
	}
	if ok {
		metrics.SocketRTTSeconds.WithLabelValues(string(c.tierOf())).Observe(max(0, rtt.Seconds()))
	}
}

// readLoop reads frames until the socket ends; it decodes text messages for the dispatcher.
func (c *conn) readLoop() {
	max := int64(c.srv.opts.MaxMessageBytes)
	var message []byte
	var messageOp ws.OpCode
	fail := func(code ws.StatusCode) {
		c.mu.Lock()
		c.cut = true
		c.mu.Unlock()
		c.closeFrame(int(code), "", 0, false, false)
		// What follows cannot be parsed: read it away until the client ends the connection.
		_ = c.nc.SetReadDeadline(time.Now().Add(c.srv.opts.WriteTimeout))
		_, _ = io.Copy(io.Discard, c.br)
		c.terminate()
	}
	for {
		h, err := ws.ReadHeader(c.br)
		if err != nil {
			c.terminate()
			return
		}
		if !h.Masked || h.Rsv != 0 || (h.OpCode.IsControl() && (!h.Fin || h.Length > 125)) || h.OpCode.IsReserved() {
			fail(ws.StatusProtocolError)
			return
		}
		if h.OpCode.IsData() || h.OpCode == ws.OpContinuation {
			if max > 0 && int64(len(message))+h.Length > max {
				fail(ws.StatusMessageTooBig)
				return
			}
		}
		payload := make([]byte, h.Length)
		if _, err := io.ReadFull(c.br, payload); err != nil {
			c.terminate()
			return
		}
		ws.Cipher(payload, h.Mask, 0)
		switch h.OpCode {
		case ws.OpPing:
			c.control(itemPong, payload)
			continue
		case ws.OpPong:
			c.inboundFrame()
			c.onPong()
			continue
		case ws.OpClose:
			c.answerClose(payload)
			return
		case ws.OpContinuation:
			if message == nil {
				fail(ws.StatusProtocolError)
				return
			}
			message = append(message, payload...)
		default:
			if message != nil {
				fail(ws.StatusProtocolError)
				return
			}
			messageOp = h.OpCode
			message = payload
			if message == nil {
				message = []byte{}
			}
		}
		if !h.Fin {
			continue
		}
		data, op := message, messageOp
		message = nil
		c.inboundFrame()
		if op == ws.OpBinary {
			c.reply(errorFrame(protocol.ErrBinaryFrame))
			continue
		}
		if !utf8.Valid(data) {
			fail(ws.StatusInvalidFramePayloadData)
			return
		}
		parsing := time.Now()
		m, perr := protocol.DecodeClientMessage(data, protocol.Limits{MaxChangesPerCommit: c.srv.opts.MaxChangesPerCommit})
		if perr == protocol.ErrInvalidJSON {
			telemetry.Default.MessageIn("other", len(data))
			c.reply(errorFrame(perr))
			continue
		}
		telemetry.Default.Stage("parse", "", time.Since(parsing), telemetry.StageContext{MeetingID: c.id.MeetingID})
		telemetry.Default.MessageIn(m.T, len(data))
		if !c.deliver(inbound{msg: m, perr: perr, text: data}) {
			return
		}
	}
}

// answerClose is the client's close frame: echoed with its code and reason (when the server did not
// send one first), then the connection ends. The writer writes the echo, after the frame it may be
// writing and instead of anything still queued, so no data frame follows it.
func (c *conn) answerClose(payload []byte) {
	c.mu.Lock()
	if c.closing {
		c.mu.Unlock()
		c.terminate()
		return
	}
	body := []byte{}
	code := 1005
	if len(payload) >= 2 && ws.StatusCode(binary.BigEndian.Uint16(payload)) != ws.StatusNoStatusRcvd {
		body = payload
		code = int(binary.BigEndian.Uint16(payload))
	}
	c.closing = true
	c.peerClosed = true
	if c.closeBy == "" {
		c.closeCode, c.closeBy = code, "client"
	}
	lane := c.lane
	c.lane = []item{{kind: itemClose, frame: body, echo: true}}
	c.queued = 0
	c.mu.Unlock()
	for _, it := range lane {
		dropped(it)
	}
	c.signal()
	// The writer ends the connection after the echo; a writer stuck on a write is not waited for
	// longer than its deadline.
	select {
	case <-c.done:
	case <-time.After(c.srv.opts.WriteTimeout):
	}
	c.terminate()
}

func errorFrame(e *protocol.ProtocolError) []byte {
	return meeting.EncodeError(e.Code, e.Message)
}

// readerOf is br, or nc when br is nil (a nil *bufio.Reader included: an interface holding it is
// not nil).
func readerOf(nc net.Conn, br io.Reader) io.Reader {
	if b, ok := br.(*bufio.Reader); br == nil || ok && b == nil {
		return nc
	}
	return br
}

// refuseSocket closes a socket that was upgraded but not admitted (refuse() of server.ts): a bye
// first with the connection life on.
func refuseSocket(nc net.Conn, br io.Reader, code int, reason string, bye []byte, timeout time.Duration) {
	defer nc.Close()
	_ = nc.SetWriteDeadline(time.Now().Add(timeout))
	if bye != nil {
		if err := ws.WriteFrame(nc, ws.NewTextFrame(bye)); err != nil {
			return
		}
	}
	if err := ws.WriteFrame(nc, ws.NewCloseFrame(ws.NewCloseFrameBody(ws.StatusCode(code), reason))); err != nil {
		return
	}
	_ = nc.SetReadDeadline(time.Now().Add(timeout))
	r := readerOf(nc, br)
	for {
		h, err := ws.ReadHeader(r)
		if err != nil {
			return
		}
		if _, err := io.CopyN(io.Discard, r, h.Length); err != nil || h.OpCode == ws.OpClose {
			return
		}
	}
}
