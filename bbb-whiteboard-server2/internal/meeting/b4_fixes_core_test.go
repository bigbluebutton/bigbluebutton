package meeting_test

// Fixes of the core review: the preview hub is not held while a tick is queued, a supersede skips a
// socket already closing, and the tick off families
// (wb_broadcast_recipients, wb_broadcast_batch_commits, wb_preview_batch_size, wb_stage_seconds).

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	dto "github.com/prometheus/client_model/go"

	"bbb-whiteboard-server2/internal/lifecycle"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/meeting/meetingtest"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/preview"
)

// blockingPeer is a tick peer whose next SendTick blocks until release (a socket whose enqueue is
// slow, or many sockets to queue).
type blockingPeer struct {
	*stPeer
	armed   atomic.Bool
	entered chan struct{}
	release chan struct{}
}

func (p *blockingPeer) SendTick(msgs []meeting.TickMessage) bool {
	if p.armed.CompareAndSwap(true, false) {
		close(p.entered)
		<-p.release
	}
	return p.stPeer.SendTick(msgs)
}

// TestTickEmissionDoesNotHoldPreviews: the hub's mutex covers the drain and the plan, not the
// queueing of the tick to every socket: a writer's preview is taken while a SendTick is in progress
// (spec B 3.4, previews never wait).
func TestTickEmissionDoesNotHoldPreviews(t *testing.T) {
	h := m3Harness(t)
	writer := h.stConnect("writer", stDeltaCaps())
	bp := &blockingPeer{stPeer: newStPeer(t, "viewer"), entered: make(chan struct{}), release: make(chan struct{})}
	released := false
	defer func() {
		if !released {
			close(bp.release)
		}
	}()
	ctx, cancel := context.WithTimeout(h.ctx, meetingtest.Wait)
	defer cancel()
	sess, err := h.reg.Join(ctx, identity("viewer"), bp)
	if err != nil {
		t.Fatal(err)
	}
	reader := &stClient{t: t, h: h, user: "viewer", peer: bp.stPeer, sess: sess, caps: stDeltaCaps()}
	reader.hello()
	reader.subscribed(page1)
	h.advance()
	h.settle()
	reader.forget()
	writer.canPreview(page1)

	bp.armed.Store(true)
	writer.keyframe("f1", stBase)
	h.advance()
	select {
	case <-bp.entered:
	case <-time.After(meetingtest.Wait):
		t.Fatalf("the tick never reached the reader")
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		el, _ := preview.ParseElement([]byte(stFreedrawJSON("f2", stBase)))
		writer.sess.PreviewKeyframe(page1, el)
	}()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatalf("a preview waited for the tick's queueing")
	}
	close(bp.release)
	released = true
}

// TestSupersedeSkipsAClosingPeer: a third hello of the same clientId supersedes the second socket
// only; the first, already closed by the second hello, is not counted again (supersede skips
// peer.closing).
func TestSupersedeSkipsAClosingPeer(t *testing.T) {
	h := newHarness(t, func(o *meeting.Options) {
		o.Protocol = stProtocol()
		o.Protocol.Lifecycle = lifecycle.Settings{Enabled: true, IdleTimeoutMs: 60000, ReconnectBaseMs: 1000, ReconnectMaxMs: 30000,
			Limits: lifecycle.Limits{IdleTimeout: time.Minute, CongestedBytes: 1 << 18, RecoveredBytes: 1 << 16, DeadBytes: 1 << 23, CongestedDead: 30 * time.Second}}
	})
	before := stCounterWith(metrics.Superseded, "4008")
	var clients []*stClient
	for i := 0; i < 3; i++ {
		c := h.stJoin("writer", nil)
		c.hello()
		clients = append(clients, c)
	}
	h.settle()
	if got := stCounterWith(metrics.Superseded, "4008") - before; got != 2 {
		t.Fatalf("wb_connection_superseded_total moved by %v, want 2", got)
	}
	for i, c := range clients[:2] {
		if code, reason, closed := c.peer.Closed(); !closed || code != 4008 || reason != "superseded" {
			t.Fatalf("socket %d: closed %v %d %q", i, closed, code, reason)
		}
	}
	if _, _, closed := clients[2].peer.Closed(); closed {
		t.Fatalf("the newest socket was closed")
	}
}

// histogram reads the count and sum of one histogram (a series of a vector or a plain one).
func histogram(t *testing.T, o any) (uint64, float64) {
	t.Helper()
	m, ok := o.(prometheus.Metric)
	if !ok {
		t.Fatalf("not a metric: %T", o)
	}
	var d dto.Metric
	if err := m.Write(&d); err != nil {
		t.Fatal(err)
	}
	return d.GetHistogram().GetSampleCount(), d.GetHistogram().GetSampleSum()
}

// TestTickOffBroadcastFamilies: with the tick off, a released batch observes
// wb_broadcast_recipients{kind=elements} (the sockets that got elements), wb_broadcast_batch_commits
// and the stages persist_wait, broadcast, publish and actor_queue_wait (Batcher.sendPage,
// connection.ts deliver and report).
func TestTickOffBroadcastFamilies(t *testing.T) {
	h := newHarness(t)
	w := h.connect("writer")
	r1 := h.connect("viewer")
	r2 := h.connect("mod")
	for _, c := range []*client{w, r1, r2} {
		c.subscribed(page1)
	}
	stage := func(name string) uint64 { n, _ := histogram(t, metrics.StageSeconds.With(name, "")); return n }
	recN, recSum := histogram(t, metrics.Recipients.WithLabelValues("elements"))
	bcN, bcSum := histogram(t, metrics.BatchCommits)
	stages := map[string]uint64{}
	for _, s := range []string{"persist_wait", "broadcast", "publish", "actor_queue_wait"} {
		stages[s] = stage(s)
	}
	w.send(commitText("tx-1", page1, createChange("e1", "a1")))
	w.quiet("before the flush")
	h.st.PersistAll()
	for _, c := range []*client{r1, r2} {
		if f := c.next(); f["t"] != "elements" {
			t.Fatalf("%s: expected elements, got %v", c.user, f)
		}
	}
	if f := w.next(); f["t"] != "ack" {
		t.Fatalf("expected the ack, got %v", f)
	}
	h.pub.WaitNamed(t, "WhiteboardElementsCommittedEvtMsg", 1)
	n, sum := histogram(t, metrics.Recipients.WithLabelValues("elements"))
	if n-recN != 1 || sum-recSum != 2 {
		t.Fatalf("wb_broadcast_recipients{elements}: %d samples summing %v, want 1 of 2", n-recN, sum-recSum)
	}
	n, sum = histogram(t, metrics.BatchCommits)
	if n-bcN != 1 || sum-bcSum != 1 {
		t.Fatalf("wb_broadcast_batch_commits: %d samples summing %v, want 1 of 1", n-bcN, sum-bcSum)
	}
	for s, before := range stages {
		if stage(s) <= before {
			t.Errorf("wb_stage_seconds{stage=%q} not observed", s)
		}
	}
}

// TestTickOffPreviewFamilies: a relayed previews frame observes wb_preview_batch_size,
// wb_broadcast_recipients{kind=preview} and the preview_relay stage (flushPreviews).
func TestTickOffPreviewFamilies(t *testing.T) {
	h := newHarness(t)
	w := h.connect("writer")
	r := h.connect("mod")
	v := h.connect("viewer")
	for _, c := range []*client{w, r, v} {
		c.subscribed(page1)
	}
	meetingtest.Eventually(t, "writer may preview", func() bool { return w.sess.CanPreview(page1) })
	pbN, pbSum := histogram(t, metrics.PreviewBatch)
	recN, recSum := histogram(t, metrics.Recipients.WithLabelValues("preview"))
	relayN, _ := histogram(t, metrics.StageSeconds.With("preview_relay", ""))
	w.sess.Preview(page1, "p1", []byte(`{"id":"p1"}`))
	w.sess.Preview(page1, "p2", []byte(`{"id":"p2"}`))
	h.tick(t, r)
	if f, ok := v.peer.TryNextPreview(meetingtest.Wait); !ok {
		t.Fatalf("the viewer got no previews")
	} else if len(f) == 0 {
		t.Fatalf("an empty previews frame")
	}
	meetingtest.Eventually(t, "the preview families", func() bool {
		n, _ := histogram(t, metrics.PreviewBatch)
		return n > pbN
	})
	n, sum := histogram(t, metrics.PreviewBatch)
	if n-pbN != 1 || sum-pbSum != 2 {
		t.Fatalf("wb_preview_batch_size: %d samples summing %v, want 1 of 2", n-pbN, sum-pbSum)
	}
	n, sum = histogram(t, metrics.Recipients.WithLabelValues("preview"))
	if n-recN != 1 || sum-recSum != 2 {
		t.Fatalf("wb_broadcast_recipients{preview}: %d samples summing %v, want 1 of 2", n-recN, sum-recSum)
	}
	if n, _ := histogram(t, metrics.StageSeconds.With("preview_relay", "")); n <= relayN {
		t.Fatalf("wb_stage_seconds{stage=preview_relay} not observed")
	}
}
