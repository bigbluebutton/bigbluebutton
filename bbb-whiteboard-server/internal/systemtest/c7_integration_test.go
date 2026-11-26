//go:build integration

// C7 through the whole server (B2B3-SPEC 2 items 3 and 4, 4 "Integration"): real websocket clients
// commit to the Go server, wired as the main command wires it, whose store reaches Postgres through
// a TCP proxy of this test. In the middle the proxy refuses and cuts connections for 10 s (the shared
// Postgres is never stopped). Every ack, elements frame, page answer and published commit is checked,
// when it arrives, against Postgres on a direct connection.
package systemtest

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

const c7Outage = 10 * time.Second

func TestIntegrationC7FullStack(t *testing.T) {
	t.Run("outage", testC7Outage)
	t.Run("overloaded", testC7Overloaded)
}

// c7SteadyWriter commits every `every`: a new element each time and a patch of its own hot element.
type c7SteadyWriter struct {
	c    *c7Client
	idx  *c7Indices
	hot  string
	mu   sync.Mutex
	sent []c7Sent
	err  error
}

func (w *c7SteadyWriter) run(ctx context.Context, every time.Duration) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	for n := 0; ; n++ {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		// The first c7Created commits create an element each; later ones patch them in turn, so the
		// page stays below maxElementsPerPage (300) with two writers.
		id := fmt.Sprintf("%s-e%d", w.c.user, n%c7Created)
		var changes []string
		if n < c7Created {
			changes = append(changes, c7Create(id, w.idx.next()))
		} else {
			changes = append(changes, c7Patch(id, w.base(id), n))
		}
		if n == 0 {
			changes = append(changes, c7Create(w.hot, w.idx.next()))
		} else {
			changes = append(changes, c7Patch(w.hot, w.base(w.hot), n))
		}
		ids := []string{id, w.hot}
		s := c7Sent{txID: fmt.Sprintf("%s-tx%d", w.c.user, n), at: time.Now(), ids: ids}
		s.text = c7Commit(s.txID, changes)
		w.mu.Lock()
		w.sent = append(w.sent, s)
		w.mu.Unlock()
		if err := w.c.send(s.text); err != nil {
			w.mu.Lock()
			w.err = err
			w.mu.Unlock()
			return
		}
	}
}

// c7Created is how many elements each steady writer creates.
const c7Created = 100

// base is the last version this socket heard of id (1, the created version, before its first ack).
func (w *c7SteadyWriter) base(id string) int64 {
	if v, ok := w.c.version(id); ok {
		return v
	}
	return 1
}

func (w *c7SteadyWriter) commits() ([]c7Sent, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return append([]c7Sent(nil), w.sent...), w.err
}

func testC7Outage(t *testing.T) {
	s := newC7Stack(t, map[string]any{"maxQueuedRows": 50000})
	watcher := s.dial("watcher")
	watcher.helloAndSubscribe()
	idx := &c7Indices{}
	writers := []*c7SteadyWriter{
		{c: s.dial("writer-a"), idx: idx, hot: "writer-a-hot"},
		{c: s.dial("writer-b"), idx: idx, hot: "writer-b-hot"},
	}
	for _, w := range writers {
		w.c.helloAndSubscribe()
	}
	clients := []*c7Client{watcher, writers[0].c, writers[1].c}

	// 12.5 commits per second per writer, below maxCommitsPerSecond (20).
	const every = 80 * time.Millisecond
	wctx, stopWriters := context.WithCancel(context.Background())
	var wwg sync.WaitGroup
	for _, w := range writers {
		wwg.Add(1)
		go func() { defer wwg.Done(); w.run(wctx, every) }()
	}
	defer func() { stopWriters(); wwg.Wait() }()

	time.Sleep(3 * time.Second)
	acksBefore := 0
	for _, w := range writers {
		sent, _ := w.commits()
		for _, c := range sent {
			if _, ok := w.c.ack(c.txID); ok {
				acksBefore++
			}
		}
	}
	if acksBefore == 0 {
		t.Fatalf("no commit acked in the 3 s before the outage")
	}

	outageStart := time.Now()
	s.proxy.outage()
	var unhealthy bool
	maxQueued := 0
	for time.Since(outageStart) < c7Outage {
		time.Sleep(100 * time.Millisecond)
		if !s.flusher.Healthy() {
			unhealthy = true
		}
		maxQueued = max(maxQueued, s.flusher.QueuedRows())
	}
	queuedAtEnd := s.flusher.QueuedRows()
	s.proxy.recover()
	outageEnd := time.Now()

	time.Sleep(4 * time.Second)
	stopWriters()
	wwg.Wait()
	writersStopped := time.Now()

	// (d) Every commit is acked again, the queue drains.
	var missing []string
	allAckedAt := time.Time{}
	deadline := time.Now().Add(30 * time.Second)
	for {
		missing = missing[:0]
		for _, w := range writers {
			sent, _ := w.commits()
			for _, c := range sent {
				if _, ok := w.c.ack(c.txID); !ok {
					missing = append(missing, c.txID)
				}
			}
		}
		if len(missing) == 0 {
			allAckedAt = time.Now()
			break
		}
		if time.Now().After(deadline) {
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if len(missing) > 0 {
		t.Errorf("(d) %d commits never acked within 30 s of the writers stopping, first %v (queued rows %d, healthy %v)",
			len(missing), missing[:min(5, len(missing))], s.flusher.QueuedRows(), s.flusher.Healthy())
	}
	drainDeadline := time.Now().Add(10 * time.Second)
	for (s.flusher.QueuedRows() != 0 || !s.flusher.Healthy()) && time.Now().Before(drainDeadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if s.flusher.QueuedRows() != 0 || !s.flusher.Healthy() {
		t.Errorf("(d) the queue did not drain: %d rows, healthy %v", s.flusher.QueuedRows(), s.flusher.Healthy())
	}

	// The outage happened at the store.
	if !unhealthy {
		t.Errorf("the flusher never reported a failure during the outage")
	}
	if maxQueued == 0 || queuedAtEnd == 0 {
		t.Errorf("no rows queued during the outage (max %d, at its end %d)", maxQueued, queuedAtEnd)
	}
	if s.proxy.refused.Load() == 0 {
		t.Errorf("the proxy refused no connection: the store never tried to reconnect")
	}

	// (a) Nothing announced before its COMMIT (the checks ran on arrival).
	for _, v := range s.viol.all() {
		t.Errorf("(a) %s", v)
	}
	// ... and so nothing acked while the proxy refused (a flush in flight may finish within 500 ms).
	var acksDuring, acksTotal, ackedElements int
	var firstAckAfter time.Time
	for _, w := range writers {
		for _, f := range w.c.snapshot() {
			if f.m["t"] != "ack" {
				continue
			}
			acksTotal++
			if f.at.After(outageStart.Add(500*time.Millisecond)) && f.at.Before(outageEnd) {
				acksDuring++
			}
			if f.at.After(outageEnd) && (firstAckAfter.IsZero() || f.at.Before(firstAckAfter)) {
				firstAckAfter = f.at
			}
		}
	}
	if acksDuring > 0 {
		t.Errorf("(a) %d acks arrived while Postgres was unreachable", acksDuring)
	}

	// (b) Every acked element is in Postgres at its acked version; nothing was rejected.
	dbVersions := c7DBVersions(t, s.direct, s.meeting)
	rejected := 0
	for _, w := range writers {
		acked := map[string]int64{}
		sent, werr := w.commits()
		if werr != nil {
			t.Errorf("%s: send failed: %v", w.c.user, werr)
		}
		for _, c := range sent {
			f, ok := w.c.ack(c.txID)
			if !ok {
				continue
			}
			results, _ := f.m["results"].([]any)
			if len(results) != len(c.ids) {
				t.Errorf("(b) %s: ack of %s has %d results for %d changes: %s", w.c.user, c.txID, len(results), len(c.ids), f.raw)
			}
			for _, r := range results {
				rm, _ := r.(map[string]any)
				status, _ := rm["status"].(string)
				if status != "accepted" && status != "merged" {
					rejected++
					if rejected <= 5 {
						t.Errorf("(b) %s: %s rejected: %s", w.c.user, c.txID, f.raw)
					}
					continue
				}
				el, _ := rm["element"].(map[string]any)
				ev := c7Version(el)
				ackedElements++
				if ev.version > acked[ev.id] {
					acked[ev.id] = ev.version
				}
			}
		}
		for id, v := range acked {
			got, ok := dbVersions[id]
			if !ok {
				t.Errorf("(b) %s: %s acked at v%d is not in Postgres", w.c.user, id, v)
			} else if got != v {
				t.Errorf("(b) %s: %s acked at v%d (its latest ack), Postgres has v%d", w.c.user, id, v, got)
			}
		}
	}

	if rejected > 5 {
		t.Errorf("(b) %d changes rejected in all (the first 5 above)", rejected)
	}

	// (c) Each socket got error storage-unavailable exactly once, during the outage.
	for _, c := range clients {
		frames := c.snapshot()
		n, at := c7CountRaw(frames, c7StorageFailedFrame)
		if n != 1 {
			t.Errorf("(c) %s got %d storage-unavailable frames over one outage, want 1 (at %v)", c.user, n, at)
		} else if at[0].Before(outageStart) || at[0].After(outageEnd) {
			t.Errorf("(c) %s got storage-unavailable at %v, outside the outage", c.user, at[0].Sub(outageStart))
		}
		var others []string
		for _, f := range frames {
			if f.m["t"] == "error" && f.raw != c7StorageFailedFrame {
				others = append(others, f.raw)
			}
		}
		if len(others) > 0 {
			t.Errorf("%s got other errors: %v", c.user, others)
		}
		if closed, frame, code, reason := c.closeState(); closed {
			t.Errorf("%s was closed (frame %v, %d %q)", c.user, frame, code, reason)
		}
	}

	// (d) Commits sent after the recovery were acked, and the watcher converges to Postgres.
	ackedAfter := 0
	for _, w := range writers {
		sent, _ := w.commits()
		for _, c := range sent {
			if c.at.After(outageEnd) {
				if _, ok := w.c.ack(c.txID); ok {
					ackedAfter++
				}
			}
		}
	}
	if ackedAfter == 0 {
		t.Errorf("(d) no commit sent after the recovery was acked")
	}
	var diff []string
	convDeadline := time.Now().Add(10 * time.Second)
	for {
		dbVersions = c7DBVersions(t, s.direct, s.meeting)
		diff = c7Diff(watcher.versionMap(), dbVersions)
		if len(diff) == 0 || time.Now().After(convDeadline) {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if len(diff) > 0 {
		t.Errorf("(d) the watcher's {id -> version} differs from Postgres: %v", diff)
	}
	lastSeq := c7LastSeq(t, s.direct, s.meeting)
	var pubLast int64
	var pubCount int
	pubDeadline := time.Now().Add(5 * time.Second)
	for {
		pubLast, pubCount = s.akka.published(s.meeting)
		if pubLast >= lastSeq || time.Now().After(pubDeadline) {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if pubLast != lastSeq {
		t.Errorf("(d) the last commit published to akka-apps has seq %d, Postgres last_seq %d", pubLast, lastSeq)
	}

	sentTotal := 0
	for _, w := range writers {
		sent, _ := w.commits()
		sentTotal += len(sent)
	}
	recovery := time.Duration(0)
	if !firstAckAfter.IsZero() {
		recovery = firstAckAfter.Sub(outageEnd)
	}
	t.Logf("outage %v: %d commits sent by 2 writers (%d acked before it), %d acks with %d acked elements, %d elements in Postgres, last_seq %d; "+
		"queued rows max %d, at the end %d; first ack %v after the recovery; all acked %v after the writers stopped; "+
		"%d commits published to akka-apps; %d checks against Postgres; proxy accepted %d, refused %d, cut %d",
		c7Outage, sentTotal, acksBefore, acksTotal, ackedElements, len(dbVersions), lastSeq, maxQueued, queuedAtEnd, recovery,
		durationSince(writersStopped, allAckedAt), pubCount, s.checks(clients), s.proxy.accepted.Load(), s.proxy.refused.Load(), s.proxy.cut.Load())
}

func durationSince(from, to time.Time) time.Duration {
	if to.IsZero() {
		return -1
	}
	return to.Sub(from)
}

func (s *c7Stack) checks(clients []*c7Client) int64 {
	n := s.akka.checker.checks.Load()
	for _, c := range clients {
		n += c.checker.checks.Load()
	}
	return n
}

// c7BarrierWriter sends one commit of five new elements at a time, each followed by a barrier: the
// barrier is answered through the meeting's mailbox after the commit, so the commit is admitted when
// the barrier is answered, and refused when the overload error and the close come instead.
type c7BarrierWriter struct {
	c        *c7Client
	idx      *c7Indices
	mu       sync.Mutex
	admitted []c7Sent
	refused  *c7Sent
	// refusal: the frames between the refused commit and the close.
	refusal []string
	err     error
}

func (w *c7BarrierWriter) run(ctx context.Context, every time.Duration) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	for n := 0; ; n++ {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		s := c7Sent{txID: fmt.Sprintf("%s-tx%d", w.c.user, n), at: time.Now()}
		var changes []string
		for i := 0; i < 5; i++ {
			id := fmt.Sprintf("%s-o%d-%d", w.c.user, n, i)
			s.ids = append(s.ids, id)
			changes = append(changes, c7Create(id, w.idx.next()))
		}
		s.text = c7Commit(s.txID, changes)
		from := w.c.count()
		if err := w.c.send(s.text); err != nil {
			w.fail(fmt.Errorf("send %s: %w", s.txID, err))
			return
		}
		if err := w.c.send(`{"t":"sync-barrier"}`); err != nil {
			w.fail(fmt.Errorf("send barrier after %s: %w", s.txID, err))
			return
		}
		i := w.c.waitFrame(from, c7Wait, func(f c7Frame) bool { return f.raw == c7BarrierAnswer })
		if i >= 0 {
			w.mu.Lock()
			w.admitted = append(w.admitted, s)
			w.mu.Unlock()
			continue
		}
		closed, _, _, _ := w.c.closeState()
		if !closed {
			w.fail(fmt.Errorf("%s: neither the barrier answer nor a close within %v", s.txID, c7Wait))
			return
		}
		var after []string
		for _, f := range w.c.snapshot()[from:] {
			after = append(after, f.raw)
		}
		w.mu.Lock()
		w.refused = &s
		w.refusal = after
		w.mu.Unlock()
		return
	}
}

func (w *c7BarrierWriter) fail(err error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.err = err
}

func (w *c7BarrierWriter) state() (admitted []c7Sent, refused *c7Sent, refusal []string, err error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return append([]c7Sent(nil), w.admitted...), w.refused, append([]string(nil), w.refusal...), w.err
}

func testC7Overloaded(t *testing.T) {
	const maxQueuedRows = 20
	s := newC7Stack(t, map[string]any{"maxQueuedRows": maxQueuedRows})
	watcher := s.dial("watcher")
	watcher.helloAndSubscribe()
	idx := &c7Indices{}
	writers := []*c7BarrierWriter{{c: s.dial("writer-a"), idx: idx}, {c: s.dial("writer-b"), idx: idx}}
	for _, w := range writers {
		w.c.helloAndSubscribe()
	}

	wctx, stopWriters := context.WithCancel(context.Background())
	var wwg sync.WaitGroup
	for _, w := range writers {
		wwg.Add(1)
		go func() { defer wwg.Done(); w.run(wctx, 100*time.Millisecond) }()
	}
	defer func() { stopWriters(); wwg.Wait() }()

	time.Sleep(1500 * time.Millisecond)
	outageStart := time.Now()
	s.proxy.outage()
	// Both writers are refused once the queue passes maxQueuedRows; the outage lasts its 10 s anyway.
	bothRefusedAt := time.Time{}
	for time.Since(outageStart) < c7Outage {
		time.Sleep(50 * time.Millisecond)
		if bothRefusedAt.IsZero() {
			_, r0, _, _ := writers[0].state()
			_, r1, _, _ := writers[1].state()
			if r0 != nil && r1 != nil {
				bothRefusedAt = time.Now()
			}
		}
	}
	queuedAtEnd := s.flusher.QueuedRows()
	stopWriters()
	wwg.Wait()
	s.proxy.recover()
	outageEnd := time.Now()
	drainDeadline := time.Now().Add(20 * time.Second)
	for (s.flusher.QueuedRows() != 0 || !s.flusher.Healthy()) && time.Now().Before(drainDeadline) {
		time.Sleep(20 * time.Millisecond)
	}
	drained := time.Now()
	if s.flusher.QueuedRows() != 0 || !s.flusher.Healthy() {
		t.Fatalf("(d) the queue did not drain after the recovery: %d rows, healthy %v", s.flusher.QueuedRows(), s.flusher.Healthy())
	}
	if bothRefusedAt.IsZero() {
		t.Errorf("(e) not both writers were refused during the outage")
	}

	dbVersions := c7DBVersions(t, s.direct, s.meeting)
	var refusedSent []c7Sent
	admittedTotal := 0
	for _, w := range writers {
		admitted, refused, refusal, err := w.state()
		admittedTotal += len(admitted)
		if err != nil {
			t.Errorf("%s: %v", w.c.user, err)
		}
		if refused == nil {
			continue
		}
		refusedSent = append(refusedSent, *refused)
		if refused.at.Before(outageStart) {
			t.Errorf("(e) %s: %s refused before the outage", w.c.user, refused.txID)
		}
		// (e) The Node answer: error storage-unavailable, then close 4006 "storage unavailable"; no ack.
		var overload int
		for _, raw := range refusal {
			if raw == c7OverloadedFrame {
				overload++
			}
			if strings.Contains(raw, `"txId":"`+refused.txID+`"`) {
				t.Errorf("(e) %s: the refused %s was answered: %s", w.c.user, refused.txID, raw)
			}
		}
		if overload != 1 {
			t.Errorf("(e) %s: after the refused %s got %v, want %s once", w.c.user, refused.txID, refusal, c7OverloadedFrame)
		}
		_, frame, code, reason := w.c.closeState()
		if !frame || code != 4006 || reason != "storage unavailable" {
			t.Errorf("(e) %s: closed with frame %v code %d %q, want 4006 \"storage unavailable\"", w.c.user, frame, code, reason)
		}
		if _, ok := w.c.ack(refused.txID); ok {
			t.Errorf("(e) %s: the refused %s was acked", w.c.user, refused.txID)
		}
		// (e) Nothing refused is persisted, nor shown to the watcher.
		for _, id := range refused.ids {
			if v, ok := dbVersions[id]; ok {
				t.Errorf("(e) %s: %s of the refused %s is in Postgres at v%d", w.c.user, id, refused.txID, v)
			}
			if v, ok := watcher.version(id); ok {
				t.Errorf("(e) %s: the watcher got %s of the refused %s at v%d", w.c.user, id, refused.txID, v)
			}
		}
		// Nothing admitted is lost, acked or not (the socket closed before the acks of the outage).
		for _, a := range admitted {
			for _, id := range a.ids {
				if _, ok := dbVersions[id]; !ok {
					t.Errorf("(b) %s: %s of the admitted %s is not in Postgres", w.c.user, id, a.txID)
				}
			}
			if f, ok := w.c.ack(a.txID); ok && f.at.After(outageStart.Add(500*time.Millisecond)) {
				t.Errorf("(a) %s: %s acked during the outage", w.c.user, a.txID)
			}
		}
	}

	// (c) storage-unavailable once per socket for the outage (the writers' refusal answer aside).
	for _, c := range []*c7Client{watcher, writers[0].c, writers[1].c} {
		if n, at := c7CountRaw(c.snapshot(), c7StorageFailedFrame); n != 1 {
			t.Errorf("(c) %s got %d storage-unavailable frames over one outage, want 1 (at %v)", c.user, n, at)
		}
	}
	if closed, frame, code, reason := watcher.closeState(); closed {
		t.Errorf("the watcher was closed (frame %v, %d %q)", frame, code, reason)
	}

	// The clients re-send what was refused, as connection.ts tells them to; now it is acked.
	resent := 0
	for _, r := range refusedSent {
		user := strings.SplitN(r.txID, "-tx", 2)[0]
		c := s.dial(user)
		c.helloAndSubscribe()
		from := c.count()
		if err := c.send(r.text); err != nil {
			t.Fatalf("%s: re-send %s: %v", user, r.txID, err)
		}
		i := c.waitFrame(from, c7Wait, func(f c7Frame) bool { return f.m["t"] == "ack" && f.m["txId"] == r.txID })
		if i < 0 {
			t.Errorf("(d) %s: the re-sent %s was not acked", user, r.txID)
			continue
		}
		f := c.snapshot()[i]
		results, _ := f.m["results"].([]any)
		for _, res := range results {
			if rm, _ := res.(map[string]any); rm["status"] != "accepted" {
				t.Errorf("(d) %s: the re-sent %s: %s", user, r.txID, f.raw)
				break
			}
		}
		resent++
	}

	for _, v := range s.viol.all() {
		t.Errorf("(a) %s", v)
	}
	var diff []string
	convDeadline := time.Now().Add(10 * time.Second)
	for {
		dbVersions = c7DBVersions(t, s.direct, s.meeting)
		diff = c7Diff(watcher.versionMap(), dbVersions)
		if len(diff) == 0 || time.Now().After(convDeadline) {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if len(diff) > 0 {
		t.Errorf("(d) the watcher's {id -> version} differs from Postgres: %v", diff)
	}
	for _, r := range refusedSent {
		for _, id := range r.ids {
			if _, ok := dbVersions[id]; !ok {
				t.Errorf("(d) %s of the re-sent %s is not in Postgres", id, r.txID)
			}
		}
	}

	refusedIDs := make([]string, 0, len(refusedSent))
	for _, r := range refusedSent {
		refusedIDs = append(refusedIDs, r.txID)
	}
	sort.Strings(refusedIDs)
	t.Logf("maxQueuedRows %d: %d commits admitted, refused %v (both %v after the outage began), queued rows at its end %d, "+
		"drained %v after the recovery, %d re-sent and acked, %d elements in Postgres",
		maxQueuedRows, admittedTotal, refusedIDs, durationSince(outageStart, bothRefusedAt), queuedAtEnd,
		drained.Sub(outageEnd), resent, len(dbVersions))
}
