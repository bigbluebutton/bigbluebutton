package remote

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/gobwas/ws"
	"github.com/gobwas/ws/wsutil"

	"bbb-whiteboard-server2/internal/cluster/wire"
	"bbb-whiteboard-server2/internal/lifecycle"
	"bbb-whiteboard-server2/internal/metrics"
)

// edgeSide is a Pump (the edge's end) and a fake processor peer on the other end of its channel.
type edgeSide struct {
	p      *Pump
	proc   *peer
	runErr chan error
}

func newEdgeSide(t *testing.T, opts Options) *edgeSide {
	t.Helper()
	a, b := socketPair(t)
	s := &edgeSide{runErr: make(chan error, 1)}
	s.p = NewPump(a, 2, 1, opts)
	s.proc = newPeer(t, b)
	ctx := runCtx(t)
	go func() { s.runErr <- s.p.Run(ctx) }()
	t.Cleanup(func() { s.p.Close() })
	m := s.proc.expect(wire.Hello)
	if edge, pid, err := wire.DecodeHello(m.Body); err != nil || edge != 2 || pid == 0 {
		t.Fatalf("hello %d %d %v", edge, pid, err)
	}
	return s
}

// open hands a new loopback socket to the pump; returns the client end and the conn id.
func (s *edgeSide) open(t *testing.T, br io.Reader) (net.Conn, uint32) {
	t.Helper()
	server, client := tcpPair(t)
	if !s.p.Open(server, br, wire.Identity{Remote: client.LocalAddr().String(), MeetingID: "m", UserID: "u"}) {
		t.Fatal("Open refused")
	}
	m := s.proc.until(wire.Open)
	conn, id, err := wire.DecodeOpen(m.Body)
	if err != nil || conn == 0 || id.MeetingID != "m" {
		t.Fatalf("open %d %+v %v", conn, id, err)
	}
	return client, conn
}

func (s *edgeSide) out(conn uint32, p []byte) {
	s.proc.send(wire.Out, wire.AppendData(nil, conn, time.Now().UnixMicro(), p))
}

func readN(t *testing.T, c net.Conn, n int) []byte {
	t.Helper()
	_ = c.SetReadDeadline(time.Now().Add(10 * time.Second))
	b := make([]byte, n)
	if _, err := io.ReadFull(c, b); err != nil {
		t.Fatalf("client read: %v", err)
	}
	return b
}

func TestPumpInboundAndHandshakeBytes(t *testing.T) {
	s := newEdgeSide(t, testOptions("e2", "p1"))
	// Bytes read past the handshake come first.
	server, client := tcpPair(t)
	br := bufio.NewReader(strings.NewReader("early"))
	if _, err := br.Peek(5); err != nil {
		t.Fatal(err)
	}
	if !s.p.Open(server, br, wire.Identity{MeetingID: "m"}) {
		t.Fatal("Open refused")
	}
	m := s.proc.until(wire.Open)
	conn, _, _ := wire.DecodeOpen(m.Body)
	if _, err := client.Write([]byte("late")); err != nil {
		t.Fatal(err)
	}
	var got []byte
	for len(got) < len("earlylate") {
		m := s.proc.until(wire.Data)
		c, at, p, err := wire.DecodeData(m.Body)
		if err != nil || c != conn || at == 0 {
			t.Fatalf("data %d %d %v", c, at, err)
		}
		got = append(got, p...)
	}
	if string(got) != "earlylate" {
		t.Fatalf("inbound %q", got)
	}
	if s.p.Sockets() != 1 || !s.p.Up() {
		t.Fatalf("Sockets %d Up %v", s.p.Sockets(), s.p.Up())
	}
	// The client ends: ended, and the socket goes.
	client.Close()
	m = s.proc.until(wire.Ended)
	if c, _ := wire.DecodeConn(m.Body); c != conn {
		t.Fatalf("ended %d", c)
	}
	eventually(t, 2*time.Second, "socket removed", func() bool { return s.p.Sockets() == 0 })
}

func TestPumpOutboundWrittenAndRefs(t *testing.T) {
	before := lagCount(t, "proc->edge")
	s := newEdgeSide(t, testOptions("e2", "p1"))
	client, conn := s.open(t, nil)
	s.out(conn, []byte("one,"))
	s.proc.send(wire.Frame, wire.AppendFrame(nil, 77, []byte("shared,")))
	s.proc.send(wire.Ref, wire.AppendRef(nil, conn, time.Now().UnixMicro(), 77))
	s.out(conn, []byte("two"))
	if got := string(readN(t, client, len("one,shared,two"))); got != "one,shared,two" {
		t.Fatalf("client read %q", got)
	}
	var total uint64
	for total < uint64(len("one,shared,two")) {
		m := s.proc.until(wire.Written)
		c, n, err := wire.DecodeTotal(m.Body)
		if err != nil || c != conn || n < total {
			t.Fatalf("written %d %d %v", c, n, err)
		}
		total = n
	}
	if total != uint64(len("one,shared,two")) {
		t.Fatalf("written total %d", total)
	}
	if got := lagCount(t, "proc->edge") - before; got < 3 {
		t.Fatalf("proc->edge lag observed %d times", got)
	}
	// Dropped: a ref to it is a broken stream, the socket is closed.
	s.proc.send(wire.Drop, wire.AppendDrop(nil, []uint32{77}))
	s.proc.send(wire.Ref, wire.AppendRef(nil, conn, time.Now().UnixMicro(), 77))
	_ = client.SetReadDeadline(time.Now().Add(5 * time.Second))
	if n, err := client.Read(make([]byte, 10)); err == nil {
		t.Fatalf("read %d after a ref to a dropped frame", n)
	}
	s.proc.until(wire.Ended)
}

func TestPumpCloseAfterQueue(t *testing.T) {
	s := newEdgeSide(t, testOptions("e2", "p1"))
	client, conn := s.open(t, nil)
	big := bytes.Repeat([]byte("z"), 3<<20)
	s.out(conn, big)
	s.proc.send(wire.Close, wire.AppendConn(nil, conn))
	got, err := io.ReadAll(client)
	if err != nil || !bytes.Equal(got, big) {
		t.Fatalf("read %d bytes %v, want %d then EOF", len(got), err, len(big))
	}
	s.proc.until(wire.Ended)
	eventually(t, 2*time.Second, "socket removed", func() bool { return s.p.Sockets() == 0 })
}

func TestPumpCloseWriteAfterQueue(t *testing.T) {
	s := newEdgeSide(t, testOptions("e2", "p1"))
	client, conn := s.open(t, nil)
	s.out(conn, []byte("last words"))
	s.proc.send(wire.CloseWrite, wire.AppendConn(nil, conn))
	got, err := io.ReadAll(client)
	if err != nil || string(got) != "last words" {
		t.Fatalf("read %q %v", got, err)
	}
	// Half closed: the client can still send.
	if _, err := client.Write([]byte("bye")); err != nil {
		t.Fatal(err)
	}
	m := s.proc.until(wire.Data)
	if _, _, p, _ := wire.DecodeData(m.Body); string(p) != "bye" {
		t.Fatalf("data %q", p)
	}
}

func TestPumpCloseBoundedByFlush(t *testing.T) {
	old := closeFlush
	closeFlush = 200 * time.Millisecond
	defer func() { closeFlush = old }()
	s := newEdgeSide(t, testOptions("e2", "p1"))
	client, conn := s.open(t, nil)
	_ = client.(*net.TCPConn).SetReadBuffer(4096)
	// The client never reads: more than the kernel buffers hold, then close.
	for range 64 {
		s.out(conn, make([]byte, 1<<20))
	}
	s.proc.send(wire.Close, wire.AppendConn(nil, conn))
	start := time.Now()
	s.proc.until(wire.Ended)
	if d := time.Since(start); d > 5*time.Second {
		t.Fatalf("closed after %v", d)
	}
	eventually(t, 2*time.Second, "socket removed", func() bool { return s.p.Sockets() == 0 })
}

func TestPumpInboundWindow(t *testing.T) {
	s := newEdgeSide(t, testOptions("e2", "p1"))
	client, conn := s.open(t, nil)
	const total = 4 << 20
	go func() {
		_, _ = client.Write(make([]byte, total))
	}()
	received := 0
	recv := func(until int, wait time.Duration) {
		deadline := time.After(wait)
		for received < until {
			select {
			case m := <-s.proc.msgs:
				if m.Type == wire.Data {
					_, _, p, _ := wire.DecodeData(m.Body)
					received += len(p)
				}
			case <-deadline:
				return
			}
		}
	}
	recv(total, 300*time.Millisecond)
	if received < InboundWindow || received >= InboundWindow+ReadChunk+1 {
		t.Fatalf("received %d without consumed, window %d", received, InboundWindow)
	}
	first := received
	s.proc.send(wire.Consumed, wire.AppendTotal(nil, conn, uint64(first)))
	recv(total, 300*time.Millisecond)
	if received < first+InboundWindow || received >= first+InboundWindow+ReadChunk {
		t.Fatalf("received %d after consumed %d", received, first)
	}
	for received < total {
		s.proc.send(wire.Consumed, wire.AppendTotal(nil, conn, uint64(received)))
		before := received
		recv(total, time.Second)
		if received == before {
			t.Fatal("no progress after consumed")
		}
	}
}

func TestPumpHighWater(t *testing.T) {
	opts := testOptions("e2", "p1")
	opts.HighWaterBytes = 64 << 10
	a, b := socketPair(t)
	_ = b // the processor never reads
	p := NewPump(a, 0, 0, opts)
	go func() { _ = p.Run(runCtx(t)) }()
	defer p.Close()
	clients := make([]net.Conn, 4)
	for i := range clients {
		server, client := tcpPair(t)
		if !p.Open(server, nil, wire.Identity{}) {
			t.Fatal("Open refused")
		}
		clients[i] = client
		go func() { _, _ = client.Write(make([]byte, 8<<20)) }()
	}
	// The kernel buffer of the channel fills first, then the queue grows to the high water mark
	// plus at most one read per socket.
	limit := int64(opts.HighWaterBytes + len(clients)*(ReadChunk+64))
	eventually(t, 5*time.Second, "queue above zero", func() bool { return p.QueuedBytes() > 0 })
	for range 20 {
		if q := p.QueuedBytes(); q > limit {
			t.Fatalf("queued %d, limit %d", q, limit)
		}
		time.Sleep(10 * time.Millisecond)
	}
	if g := counterValue(t, metrics.IPCQueueBytes.WithLabelValues("e2", "p1")); g <= 0 || int64(g) > limit {
		t.Fatalf("wb_ipc_queue_bytes %v", g)
	}
	eventually(t, 2*time.Second, "backlog ticks", func() bool {
		return counterValue(t, metrics.IPCBacklogTicks.WithLabelValues("e2", "p1")) >= 2
	})
}

// readFrames reads server frames from the client until the connection ends.
func readFrames(t *testing.T, c net.Conn) (frames []ws.Frame, err error) {
	t.Helper()
	_ = c.SetReadDeadline(time.Now().Add(10 * time.Second))
	for {
		f, err := ws.ReadFrame(c)
		if err != nil {
			return frames, err
		}
		frames = append(frames, f)
	}
}

type byeMsg struct {
	T            string `json:"t"`
	Code         int    `json:"code"`
	Reason       string `json:"reason"`
	RetryAfterMs int64  `json:"retryAfterMs"`
}

func TestPumpProcessorLost(t *testing.T) {
	opts := testOptions("e2", "p1")
	opts.Lifecycle = true
	opts.DrainWindowMs = 3000
	byes := metrics.ByeSent.WithLabelValues(lifecycle.CodeLabel(4006))
	closes := metrics.Closes.WithLabelValues("4006", "server")
	byesBefore, closesBefore := counterValue(t, byes), counterValue(t, closes)
	s := newEdgeSide(t, opts)
	// Three sockets at a frame boundary, one in the middle of a frame, one the processor half closed.
	var clients []net.Conn
	var conns []uint32
	for range 5 {
		c, id := s.open(t, nil)
		clients = append(clients, c)
		conns = append(conns, id)
	}
	whole := frameBytes(t, ws.NewTextFrame([]byte("whole")))
	for i := range 3 {
		s.out(conns[i], whole)
	}
	partial := frameBytes(t, ws.NewTextFrame(bytes.Repeat([]byte("p"), 300)))
	s.out(conns[3], partial[:100])
	s.out(conns[4], frameBytes(t, ws.NewCloseFrame(ws.NewCloseFrameBody(1000, ""))))
	s.proc.send(wire.CloseWrite, wire.AppendConn(nil, conns[4]))
	for range 5 {
		s.proc.until(wire.Written)
	}
	time.Sleep(20 * time.Millisecond)
	// The processor goes.
	s.proc.nc.Close()
	select {
	case <-s.runErr:
	case <-time.After(5 * time.Second):
		t.Fatal("Run did not end")
	}
	if s.p.Up() {
		t.Fatal("Up after the loss")
	}
	if s.p.Open(nil, nil, wire.Identity{}) {
		t.Fatal("Open accepted after the loss")
	}
	var delays []int64
	for i := range 3 {
		frames, _ := readFrames(t, clients[i])
		if len(frames) != 3 {
			t.Fatalf("socket %d: %d frames", i, len(frames))
		}
		if string(frames[0].Payload) != "whole" {
			t.Fatalf("socket %d: first frame %q", i, frames[0].Payload)
		}
		var bye byeMsg
		if frames[1].Header.OpCode != ws.OpText || json.Unmarshal(frames[1].Payload, &bye) != nil {
			t.Fatalf("socket %d: no bye: %q", i, frames[1].Payload)
		}
		if bye.T != "bye" || bye.Code != 4006 || bye.Reason != "unavailable" {
			t.Fatalf("socket %d: bye %+v", i, bye)
		}
		delays = append(delays, bye.RetryAfterMs)
		code, reason := ws.ParseCloseFrameData(frames[2].Payload)
		if frames[2].Header.OpCode != ws.OpClose || code != 4006 || reason != "unavailable" {
			t.Fatalf("socket %d: close %v %d %q", i, frames[2].Header.OpCode, code, reason)
		}
		clients[i].Close()
	}
	// Spread over the window: floor(i * 3000 / 5) by conn order.
	want := lifecycle.DrainDelays(5, 3000)
	for i, d := range delays {
		if d != want[i] {
			t.Fatalf("retryAfterMs %v, want %v", delays, want[:3])
		}
	}
	// In the middle of a frame: the bytes so far, then the end without a close frame.
	_ = clients[3].SetReadDeadline(time.Now().Add(5 * time.Second))
	got, err := io.ReadAll(clients[3])
	if !bytes.Equal(got, partial[:100]) {
		t.Fatalf("mid-frame socket read %d bytes %v", len(got), err)
	}
	// Half closed by the processor: its own close frame only.
	frames, _ := readFrames(t, clients[4])
	if len(frames) != 1 || frames[0].Header.OpCode != ws.OpClose {
		t.Fatalf("half closed socket got %d frames", len(frames))
	}
	eventually(t, 5*time.Second, "sockets closed", func() bool { return s.p.Sockets() == 0 })
	if got := counterValue(t, byes) - byesBefore; got != 3 {
		t.Fatalf("wb_bye_sent_total{4006} +%v, want 3", got)
	}
	if got := counterValue(t, closes) - closesBefore; got != 4 {
		t.Fatalf("wb_socket_closes_total{4006,server} +%v, want 4", got)
	}
}

func TestPumpProcessorLostLifecycleOff(t *testing.T) {
	s := newEdgeSide(t, testOptions("e2", "p1"))
	client, _ := s.open(t, nil)
	s.p.Close()
	frames, err := readFrames(t, client)
	if len(frames) != 1 || frames[0].Header.OpCode != ws.OpClose {
		t.Fatalf("frames %d %v", len(frames), err)
	}
	if code, _ := ws.ParseCloseFrameData(frames[0].Payload); code != 4006 {
		t.Fatalf("close code %d", code)
	}
	if err := wsutil.WriteClientMessage(client, ws.OpClose, ws.NewCloseFrameBody(4006, "")); err != nil && !errors.Is(err, net.ErrClosed) {
		t.Logf("client close: %v", err)
	}
	// The client's close frame ends the socket (well before closeFlush), the client's TCP still open.
	eventually(t, 2*time.Second, "socket closed", func() bool { return s.p.Sockets() == 0 })
}
