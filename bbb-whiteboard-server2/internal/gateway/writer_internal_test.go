package gateway

import (
	"bytes"
	"context"
	"io"
	"log/slog"
	"net"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gobwas/ws"
	"github.com/prometheus/client_golang/prometheus"
	dto "github.com/prometheus/client_model/go"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/compress"
	"bbb-whiteboard-server2/internal/lifecycle"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/meeting/meetingtest"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/protocol"
)

// pageAnswers subscribes n times to an empty page with the tick off and returns the page answers the
// meeting queued (the writer of c is not started, so they stay in the lane).
func pageAnswers(t *testing.T, n int) []*meeting.PageAnswer {
	t.Helper()
	st := meetingtest.NewStore()
	st.Seed("m-1", 0)
	reg := meeting.NewRegistry(meeting.Options{
		Limits: model.Limits{MaxElementsPerPage: 300, MaxElementBytes: 262144}, MaxChangesPerCommit: 500,
		PageChunkSize: 500, MaxBufferedBytes: 1 << 25, BatchElements: true, MemoryEnabled: true,
		PageIdle: 10 * time.Minute, MaxResidentElements: 30000, TombstoneHorizon: 30 * time.Minute,
		TombstoneHorizonFactor: 2, SnapshotEntries: 256,
	}, meeting.Deps{
		Store: st, Snapshots: meetingtest.NewSnapshots(akka.Snapshot{WhiteboardEngine: "excalidraw",
			Users: []akka.SnapshotUser{{UserID: "writer", Role: model.Viewer, WhiteboardWriteAccess: true}}}),
		Publisher: meetingtest.NewPublisher(), Clock: clock.NewFake(time.Now()),
		Log: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	st.SetListener(reg)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	go func() { _ = reg.Run(ctx) }()
	c := idleConn(t, Options{MaxQueuedBytes: 1 << 20, PreviewMaxBufferedBytes: 1 << 20})
	jctx, jcancel := context.WithTimeout(ctx, meetingtest.Wait)
	defer jcancel()
	sess, err := reg.Join(jctx, meeting.Identity{MeetingID: "m-1", UserID: "writer"}, c)
	if err != nil {
		t.Fatal(err)
	}
	post := func(text string) {
		m, perr := protocol.DecodeClientMessage([]byte(text), protocol.Limits{MaxChangesPerCommit: 500})
		if perr != nil {
			t.Fatal(perr)
		}
		if err := sess.Post(jctx, meeting.Inbound{Msg: m}); err != nil {
			t.Fatal(err)
		}
	}
	post(`{"t":"hello","protocol":1,"clientId":"c-1"}`)
	for i := 0; i < n; i++ {
		post(`{"t":"subscribe","pageId":"slide-1/1"}`)
	}
	var out []*meeting.PageAnswer
	meetingtest.Eventually(t, "the page answers queued", func() bool {
		for {
			it, ok := c.next()
			if !ok {
				break
			}
			if it.kind == itemPage {
				out = append(out, it.page)
			}
		}
		return len(out) >= n
	})
	return out
}

// TestTickWriteFailureEndsItsPageAnswers: a tick item whose write fails before its page answer, or
// whose socket closes while the writer waits for a unit, still ends the answer (Board.AnswerEnded):
// otherwise the page stays busy and is never unloaded while the meeting lives.
func TestTickWriteFailureEndsItsPageAnswers(t *testing.T) {
	pages := pageAnswers(t, 3)

	// The client is gone: the shared text before the answer fails to flush.
	gone := idleConn(t, Options{})
	_ = gone.nc.Close()
	err := gone.writeTick([]meeting.TickMessage{
		{Text: []byte(`{"t":"elements"}`)},
		{Page: pages[0]},
		{Envelope: &meeting.TickEnvelope{TS: 1, Parts: []meeting.TickPart{{Page: pages[1]}}}},
	})
	if err == nil {
		t.Fatalf("a write to a closed socket succeeded")
	}
	if !pages[0].Ended() || !pages[1].Ended() {
		t.Fatalf("a failed tick write left its page answers in progress: page %v, envelope %v", pages[0].Ended(), pages[1].Ended())
	}

	// The socket closes while the writer waits for a deflate unit: the answer behind it ends.
	closing := idleConn(t, Options{})
	unit := compress.NewPlan().Unit("e:1", compress.KindShared, []byte(`{"t":"batch","ts":1,"items":[]}`), "")
	closing.terminate()
	if err := closing.writeTick([]meeting.TickMessage{{Unit: unit}, {Page: pages[2]}}); err == nil {
		t.Fatalf("a closed socket waited for its unit")
	}
	if !pages[2].Ended() {
		t.Fatalf("a socket closed while waiting for a unit left the answer behind it in progress")
	}
}

// TestTickWriteDeadlinePerProgress: a large tick item to a slow but reading client goes through
// (WriteTimeout bounds each piece of writePiece bytes, as for one large frame); a client that stops
// reading is still cut.
func TestTickWriteDeadlinePerProgress(t *testing.T) {
	server, client := net.Pipe()
	defer client.Close()
	defer server.Close()
	c := newConn(NewServer(Options{WriteTimeout: 100 * time.Millisecond}, nil, nil, nil), server, nil, meeting.Identity{MeetingID: "m-1", UserID: "u-1"}, "u-1")
	payload := bytes.Repeat([]byte("x"), 1<<20)
	read := make(chan int, 1)
	go func() {
		buf := make([]byte, 64<<10)
		total := 0
		for total < len(payload)+10 {
			n, err := client.Read(buf)
			total += n
			if err != nil {
				break
			}
			// Slow on the bulk only: net.Pipe hands each buffer of a writev over in its own read.
			if n >= 32<<10 {
				time.Sleep(40 * time.Millisecond)
			}
		}
		read <- total
	}()
	if err := c.writeTick([]meeting.TickMessage{{Text: []byte(`{"t":"elements"}`)}, {Text: payload}}); err != nil {
		t.Fatalf("a slow but reading client was cut: %v", err)
	}
	if n := <-read; n < len(payload) {
		t.Fatalf("client read %d bytes", n)
	}
	if err := c.writeTick([]meeting.TickMessage{{Text: []byte("next")}}); err == nil {
		t.Fatalf("a client that stopped reading was not cut")
	}
}

// TestProtocolFailureSendsNoBye: with the connection life on, a frame the reader cannot accept
// (1002, 1007, 1009) closes the socket without an application bye: ws closes these itself in Node.
func TestProtocolFailureSendsNoBye(t *testing.T) {
	life := lifecycle.Settings{Enabled: true, Limits: lifecycle.Limits{IdleTimeout: time.Minute, CongestedBytes: 1 << 18, RecoveredBytes: 1 << 16, DeadBytes: 1 << 23, CongestedDead: 30 * time.Second}}
	server, client := net.Pipe()
	defer client.Close()
	c := newConn(NewServer(Options{WriteTimeout: time.Second, Protocol: meeting.ProtocolOptions{Lifecycle: life}}, nil, nil, nil), server, nil, meeting.Identity{MeetingID: "m-1", UserID: "u-1"}, "u-1")
	go c.writeLoop()
	go c.readLoop()
	// An unmasked client frame: a protocol error.
	go func() { _ = ws.WriteFrame(client, ws.NewTextFrame([]byte(`{"t":"hb"}`))) }()
	_ = client.SetReadDeadline(time.Now().Add(meetingtest.Wait))
	f, err := ws.ReadFrame(client)
	if err != nil {
		t.Fatalf("no frame: %v", err)
	}
	if f.Header.OpCode != ws.OpClose {
		t.Fatalf("a bye or data frame before the close: %q", f.Payload)
	}
	code, _ := ws.ParseCloseFrameData(f.Payload)
	if code != ws.StatusProtocolError {
		t.Fatalf("close %d, want 1002", code)
	}
	c.terminate()
}

// TestDrainSpreadsOverOpenSockets: the drain delays are spread over the sockets that are not
// already closing (drainSockets filters !c.closing).
func TestDrainSpreadsOverOpenSockets(t *testing.T) {
	life := lifecycle.Settings{Enabled: true, DrainWindowMs: 1000, Limits: lifecycle.Limits{IdleTimeout: time.Minute, CongestedBytes: 1 << 18, RecoveredBytes: 1 << 16, DeadBytes: 1 << 23, CongestedDead: 30 * time.Second}}
	s := NewServer(Options{Protocol: meeting.ProtocolOptions{Lifecycle: life}}, nil, nil, slog.New(slog.NewTextHandler(io.Discard, nil)))
	var open []*conn
	for i := 0; i < 3; i++ {
		a, b := net.Pipe()
		t.Cleanup(func() { _ = a.Close(); _ = b.Close() })
		c := newConn(s, a, nil, meeting.Identity{MeetingID: "m-1", UserID: "u"}, "u")
		s.conns[c] = struct{}{}
		if i == 0 {
			c.closing = true
			continue
		}
		open = append(open, c)
	}
	ctx, cancel := context.WithCancel(context.Background())
	stopped := make(chan struct{})
	go func() { defer close(stopped); _ = s.Shutdown(ctx, meeting.CloseRestart, "restart") }()
	// The sockets never go (no writer): the byes are read from their lanes, then the wait ends.
	var got []string
	meetingtest.Eventually(t, "the byes queued", func() bool {
		got = nil
		for _, c := range open {
			c.mu.Lock()
			for _, it := range c.lane {
				if it.kind == itemFrame && strings.HasPrefix(string(it.frame), `{"t":"bye"`) {
					got = append(got, string(it.frame))
				}
			}
			c.mu.Unlock()
		}
		return len(got) == len(open)
	})
	cancel()
	<-stopped
	sort.Strings(got)
	want := []string{
		string(lifecycle.ByeFrame(1012, "restart", 0)),
		string(lifecycle.ByeFrame(1012, "restart", 500)),
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("drain byes\n  %s\nwant\n  %s", strings.Join(got, "\n  "), strings.Join(want, "\n  "))
	}
}

// TestEmptyTickMessageIsLogged: a tick message with nothing set is a wiring gap; the writer says so.
func TestEmptyTickMessageIsLogged(t *testing.T) {
	var mu sync.Mutex
	var buf bytes.Buffer
	log := slog.New(slog.NewTextHandler(writerFunc(func(p []byte) (int, error) {
		mu.Lock()
		defer mu.Unlock()
		return buf.Write(p)
	}), nil))
	a, b := net.Pipe()
	defer a.Close()
	defer b.Close()
	go func() { _, _ = io.Copy(io.Discard, b) }()
	c := newConn(NewServer(Options{}, nil, nil, log), a, nil, meeting.Identity{MeetingID: "m-1", UserID: "u-1"}, "u-1")
	if err := c.writeTick([]meeting.TickMessage{{}, {Text: []byte(`{"t":"elements"}`)}}); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if !strings.Contains(buf.String(), "an empty tick message") {
		t.Fatalf("an empty tick message went unnoticed: %q", buf.String())
	}
}

type writerFunc func(p []byte) (int, error)

func (f writerFunc) Write(p []byte) (int, error) { return f(p) }

// stageCount is the sample count of wb_stage_seconds{stage}.
func stageCount(t *testing.T, stage string) uint64 {
	t.Helper()
	m, ok := metrics.StageSeconds.With(stage, "").(prometheus.Metric)
	if !ok {
		t.Fatalf("not a metric")
	}
	var d dto.Metric
	if err := m.Write(&d); err != nil {
		t.Fatal(err)
	}
	return d.GetHistogram().GetSampleCount()
}

// TestGatewayStages: the reader times the parse of a text message (stage parse) and the writer the
// wait of an item in the lane (writer_queue_wait), INTERFACES 3.1.
func TestGatewayStages(t *testing.T) {
	server, client := net.Pipe()
	defer client.Close()
	c := newConn(NewServer(Options{WriteTimeout: time.Second}, nil, nil, nil), server, nil, meeting.Identity{MeetingID: "m-1", UserID: "u-1"}, "u-1")
	defer c.terminate()
	parse, wait := stageCount(t, "parse"), stageCount(t, "writer_queue_wait")
	go c.readLoop()
	go c.writeLoop()
	go func() { _, _ = io.Copy(io.Discard, client) }()
	if err := ws.WriteFrame(client, ws.MaskFrame(ws.NewTextFrame([]byte(`{"t":"subscribe","pageId":"slide-1/1"}`)))); err != nil {
		t.Fatal(err)
	}
	if !c.Send(meeting.Outbound{Frame: []byte(`{"t":"elements"}`)}) {
		t.Fatalf("Send refused")
	}
	meetingtest.Eventually(t, "the gateway stages", func() bool {
		return stageCount(t, "parse") > parse && stageCount(t, "writer_queue_wait") > wait
	})
}
