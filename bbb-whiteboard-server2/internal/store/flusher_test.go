// The group commit (store.ts flush with the rules of spec B 6.2 and 6.9) against a fake executor and
// a fake clock: a flush on a tick or when a Write reaches flushMaxRows, whole writes, at most
// flushMaxRows rows, never a zero-delay re-flush, the latest row per element, last_seq as the max, a
// failure that keeps the rows at the head and retries once after retryDelayMs, StorageFailed once per
// meeting per outage, Overloaded above maxQueuedRows, Persisted in order after the tracker moved.
package store_test

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/config"
	"bbb-whiteboard-server2/internal/store"
)

var t0 = time.Date(2023, 11, 14, 22, 13, 20, 0, time.UTC)

type flushCall struct {
	rows     []store.FlushRow
	meetings []store.MeetingSeq
	ctx      context.Context
	err      error
}

// fakeExecutor records every Flush; it can fail the next calls and hold a call until released.
type fakeExecutor struct {
	calls       chan flushCall
	failures    atomic.Int32 // calls left to fail (-1: every call)
	held        atomic.Bool
	release     chan struct{}
	inFlight    atomic.Int32
	maxInFlight atomic.Int32
	mu          sync.Mutex
	all         []flushCall
}

func newFakeExecutor() *fakeExecutor {
	return &fakeExecutor{calls: make(chan flushCall, 1000), release: make(chan struct{})}
}

func (e *fakeExecutor) Flush(ctx context.Context, rows []store.FlushRow, meetings []store.MeetingSeq) error {
	n := e.inFlight.Add(1)
	defer e.inFlight.Add(-1)
	for {
		m := e.maxInFlight.Load()
		if n <= m || e.maxInFlight.CompareAndSwap(m, n) {
			break
		}
	}
	call := flushCall{rows: append([]store.FlushRow(nil), rows...), meetings: append([]store.MeetingSeq(nil), meetings...), ctx: ctx}
	if e.held.Load() {
		// A held call is recorded when it starts, so the test sees it while it is in progress.
		e.record(call)
		select {
		case <-e.release:
		case <-ctx.Done():
			return ctx.Err()
		}
		if left := e.failures.Load(); left != 0 {
			if left > 0 {
				e.failures.Add(-1)
			}
			return errors.New("flush failed: connection refused")
		}
		return nil
	}
	for {
		left := e.failures.Load()
		if left == 0 {
			break
		}
		if left < 0 || e.failures.CompareAndSwap(left, left-1) {
			call.err = errors.New("flush failed: connection refused")
			e.record(call)
			return call.err
		}
	}
	e.record(call)
	return nil
}

func (e *fakeExecutor) record(call flushCall) {
	e.mu.Lock()
	e.all = append(e.all, call)
	e.mu.Unlock()
	e.calls <- call
}

func (e *fakeExecutor) count() int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return len(e.all)
}

type persistedEvent struct {
	meeting string
	seq     int64
	// trackerSeq is what the tracker said at the moment of the call (MarkPersisted comes first).
	trackerSeq int64
	trackerOK  bool
}

type fakeListener struct {
	tracker   *store.Tracker
	mu        sync.Mutex
	persisted []persistedEvent
	failed    [][]string
	// slow delays Persisted: the end of a flush takes that long after its rows left the queue.
	slow atomic.Int64
}

func (l *fakeListener) Persisted(meeting string, seq int64) {
	time.Sleep(time.Duration(l.slow.Load()))
	trackerSeq, ok := l.tracker.PersistedSeq(meeting)
	l.mu.Lock()
	defer l.mu.Unlock()
	l.persisted = append(l.persisted, persistedEvent{meeting: meeting, seq: seq, trackerSeq: trackerSeq, trackerOK: ok})
}

func (l *fakeListener) StorageFailed(meetings []string) {
	sorted := append([]string(nil), meetings...)
	sort.Strings(sorted)
	l.mu.Lock()
	defer l.mu.Unlock()
	l.failed = append(l.failed, sorted)
}

func (l *fakeListener) events() []persistedEvent {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]persistedEvent(nil), l.persisted...)
}

func (l *fakeListener) failures() [][]string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([][]string(nil), l.failed...)
}

type harness struct {
	f      *store.Flusher
	exec   *fakeExecutor
	lis    *fakeListener
	tr     *store.Tracker
	clk    *clock.Fake
	cfg    store.FlusherConfig
	cancel context.CancelFunc
	done   chan error
}

func defaultCfg() store.FlusherConfig {
	return store.FlusherConfig{FlushInterval: 20 * time.Millisecond, FlushMaxRows: 500, RetryDelay: time.Second, MaxQueuedRows: 50000}
}

func newHarness(t testing.TB, cfg store.FlusherConfig) *harness {
	t.Helper()
	h := &harness{exec: newFakeExecutor(), tr: store.NewTracker(), clk: clock.NewFake(t0), cfg: cfg, done: make(chan error, 1)}
	h.lis = &fakeListener{tracker: h.tr}
	h.f = store.NewFlusher(h.exec, h.tr, cfg, h.clk)
	h.f.SetListener(h.lis)
	ctx, cancel := context.WithCancel(context.Background())
	h.cancel = cancel
	go func() { h.done <- h.f.Run(ctx) }()
	// The ticker is armed before the test advances the clock.
	h.waitWaiters(t, 1)
	t.Cleanup(func() {
		cancel()
		select {
		case <-h.done:
		case <-time.After(5 * time.Second):
			t.Errorf("Run did not return after cancel")
		}
	})
	return h
}

// eventually polls cond for up to within (real time; the fake clock does not move).
func eventually(t testing.TB, within time.Duration, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(within)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(2 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

func (h *harness) waitWaiters(t testing.TB, n int) {
	t.Helper()
	eventually(t, 2*time.Second, fmt.Sprintf("%d clock waiters", n), func() bool { return h.clk.Waiters() >= n })
}

func (h *harness) tick() { h.clk.Advance(h.cfg.FlushInterval) }

func (h *harness) nextFlush(t testing.TB) flushCall {
	t.Helper()
	select {
	case c := <-h.exec.calls:
		return c
	case <-time.After(2 * time.Second):
		t.Fatalf("no flush within 2 s")
		return flushCall{}
	}
}

func (h *harness) noFlush(t testing.TB, within time.Duration) {
	t.Helper()
	select {
	case c := <-h.exec.calls:
		t.Fatalf("unexpected flush of %d rows %v", len(c.rows), c.meetings)
	case <-time.After(within):
	}
}

// write queues rows of one meeting whose last seq is seq (one row per id, consecutive seqs).
func (h *harness) write(t testing.TB, meeting string, seq int64, ids ...string) {
	t.Helper()
	if err := h.f.Write(pending(meeting, seq, ids...)); err != nil {
		t.Fatalf("Write(%s, %d): %v", meeting, seq, err)
	}
}

func pending(meeting string, seq int64, ids ...string) store.PendingWrite {
	rows := make([]store.Row, 0, len(ids))
	first := seq - int64(len(ids)) + 1
	for i, id := range ids {
		rows = append(rows, store.Row{
			ElementID: id, PageID: "pres-1/1", Seq: first + int64(i), Version: 1, VersionNonce: 7,
			CreatedBy: "writer", UpdatedBy: "writer", JSON: []byte(`{"id":"` + id + `","seq":` + fmt.Sprint(first+int64(i)) + `}`),
		})
	}
	return store.PendingWrite{MeetingID: meeting, Seq: seq, Rows: rows}
}

func rowIDs(c flushCall) string {
	ids := make([]string, 0, len(c.rows))
	for _, r := range c.rows {
		ids = append(ids, fmt.Sprintf("%s:%s@%d", r.MeetingID, r.Row.ElementID, r.Row.Seq))
	}
	return strings.Join(ids, ",")
}

func meetingSeqs(c flushCall) map[string]int64 {
	out := map[string]int64{}
	for _, m := range c.meetings {
		if _, dup := out[m.MeetingID]; dup {
			out[m.MeetingID] = -1
			continue
		}
		out[m.MeetingID] = m.Seq
	}
	return out
}

func TestFlusherFlushesOnTickOnly(t *testing.T) {
	h := newHarness(t, defaultCfg())
	h.write(t, "m", 2, "a", "b")
	if h.f.QueuedRows() != 2 {
		t.Fatalf("QueuedRows %d, want 2", h.f.QueuedRows())
	}
	h.noFlush(t, 100*time.Millisecond)
	h.tick()
	c := h.nextFlush(t)
	if got := rowIDs(c); got != "m:a@1,m:b@2" {
		t.Errorf("rows %s, want m:a@1,m:b@2", got)
	}
	if ms := meetingSeqs(c); len(ms) != 1 || ms["m"] != 2 {
		t.Errorf("meetings %v, want m at 2", c.meetings)
	}
	eventually(t, 2*time.Second, "Persisted(m, 2)", func() bool {
		ev := h.lis.events()
		return len(ev) == 1 && ev[0].meeting == "m" && ev[0].seq == 2
	})
	ev := h.lis.events()[0]
	if !ev.trackerOK || ev.trackerSeq != 2 {
		t.Errorf("Persisted before MarkPersisted: the tracker said (%d, %v)", ev.trackerSeq, ev.trackerOK)
	}
	if seq, ok := h.tr.PersistedSeq("m"); !ok || seq != 2 {
		t.Errorf("tracker (%d, %v), want (2, true)", seq, ok)
	}
	eventually(t, time.Second, "an empty queue", func() bool { return h.f.QueuedRows() == 0 })
	if !h.f.Healthy() {
		t.Errorf("Healthy false after a successful flush")
	}
	// A tick with nothing queued runs no flush.
	h.tick()
	h.tick()
	h.noFlush(t, 100*time.Millisecond)
}

func TestFlusherStartsWhenAWriteReachesFlushMaxRows(t *testing.T) {
	cfg := defaultCfg()
	cfg.FlushMaxRows = 3
	h := newHarness(t, cfg)
	// The flush ends a while after its rows left the queue (a slow listener), as under load.
	h.lis.slow.Store(int64(100 * time.Millisecond))
	h.write(t, "m", 2, "a", "b")
	h.noFlush(t, 50*time.Millisecond)
	h.write(t, "m", 3, "c")
	c := h.nextFlush(t)
	if got := rowIDs(c); got != "m:a@1,m:b@2,m:c@3" {
		t.Errorf("rows %s, want the three rows without a tick", got)
	}
	// Over the limit in one write: that write goes alone, at once (after the first flush ended; a
	// write during a flush waits for the next tick). An empty queue is not the end of the flush.
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if !h.f.Drain(ctx) {
		t.Fatalf("the first flush did not end")
	}
	h.write(t, "m", 8, "d", "e", "f", "g", "h")
	c = h.nextFlush(t)
	if len(c.rows) != 5 || meetingSeqs(c)["m"] != 8 {
		t.Errorf("a write larger than FlushMaxRows: %d rows %v, want 5 rows at 8", len(c.rows), c.meetings)
	}
}

func TestFlusherTakesWholeWritesUpToFlushMaxRowsAndNeverReflushesAtOnce(t *testing.T) {
	cfg := defaultCfg()
	cfg.FlushMaxRows = 3
	h := newHarness(t, cfg)
	h.exec.held.Store(true)
	h.write(t, "m", 2, "a", "b")
	h.noFlush(t, 50*time.Millisecond)
	// 2 + 2 = 4 rows reach the limit: a flush starts with the whole writes that fit, the first alone.
	h.write(t, "m", 4, "c", "d")
	first := h.nextFlush(t)
	if got := rowIDs(first); got != "m:a@1,m:b@2" {
		t.Fatalf("first flush rows %s, want m:a@1,m:b@2 (the second write does not fit)", got)
	}
	if h.exec.inFlight.Load() != 1 {
		t.Fatalf("the flush is not in progress")
	}
	// Writes during a flush queue up; none starts a second flush.
	h.write(t, "m", 6, "e", "f")
	h.write(t, "n", 1, "x")
	if h.f.QueuedRows() != 7 {
		t.Errorf("QueuedRows %d during the flush, want 7 (the flush in progress counts)", h.f.QueuedRows())
	}
	if h.exec.maxInFlight.Load() != 1 {
		t.Errorf("two flushes at once")
	}
	h.exec.held.Store(false)
	h.exec.release <- struct{}{}
	eventually(t, time.Second, "the first flush to end", func() bool { return h.exec.inFlight.Load() == 0 })
	// 5 rows wait, above FlushMaxRows, and no flush starts until the next tick.
	h.noFlush(t, 150*time.Millisecond)
	if h.f.QueuedRows() != 5 {
		t.Errorf("QueuedRows %d after the first flush, want 5", h.f.QueuedRows())
	}
	h.tick()
	second := h.nextFlush(t)
	if got := rowIDs(second); got != "m:c@3,m:d@4" {
		t.Errorf("second flush rows %s, want m:c@3,m:d@4 (queue order, whole writes, at most 3 rows)", got)
	}
	h.noFlush(t, 100*time.Millisecond)
	h.tick()
	third := h.nextFlush(t)
	if got := rowIDs(third); got != "m:e@5,m:f@6,n:x@1" {
		t.Errorf("third flush rows %s, want m:e@5,m:f@6,n:x@1", got)
	}
	if ms := meetingSeqs(third); ms["m"] != 6 || ms["n"] != 1 {
		t.Errorf("third flush meetings %v", third.meetings)
	}
	eventually(t, time.Second, "an empty queue", func() bool { return h.f.QueuedRows() == 0 })
	eventually(t, time.Second, "four Persisted events", func() bool { return len(h.lis.events()) == 4 })
	if h.exec.maxInFlight.Load() != 1 {
		t.Errorf("flushes overlapped")
	}
	// Persisted for m climbs through 2, 4, 6; n gets 1.
	got := []string{}
	for _, e := range h.lis.events() {
		got = append(got, fmt.Sprintf("%s@%d", e.meeting, e.seq))
	}
	if s := strings.Join(got, ","); s != "m@2,m@4,m@6,n@1" && s != "m@2,m@4,n@1,m@6" {
		t.Errorf("Persisted events %s", s)
	}
}

func TestFlusherLatestRowWinsAndLastSeqIsTheMax(t *testing.T) {
	h := newHarness(t, defaultCfg())
	h.write(t, "m", 2, "e1", "e2")
	h.write(t, "m", 3, "e1")
	h.write(t, "n", 5, "z")
	h.tick()
	c := h.nextFlush(t)
	// One row per (meeting, element): e1 at its latest seq, e2 once, z once.
	seen := map[string]int64{}
	for _, r := range c.rows {
		key := r.MeetingID + ":" + r.Row.ElementID
		if _, dup := seen[key]; dup {
			t.Errorf("row %s twice in one flush", key)
		}
		seen[key] = r.Row.Seq
	}
	if len(c.rows) != 3 || seen["m:e1"] != 3 || seen["m:e2"] != 2 || seen["n:z"] != 5 {
		t.Errorf("rows %s, want m:e1@3, m:e2@2, n:z@5", rowIDs(c))
	}
	// The JSON of the latest version travels.
	for _, r := range c.rows {
		if r.Row.ElementID == "e1" && !strings.Contains(string(r.Row.JSON), `"seq":3`) {
			t.Errorf("e1 carries %s, want the seq 3 version", r.Row.JSON)
		}
	}
	if ms := meetingSeqs(c); len(ms) != 2 || ms["m"] != 3 || ms["n"] != 5 {
		t.Errorf("meetings %v, want m at 3 and n at 5, one entry each", c.meetings)
	}
	eventually(t, time.Second, "both Persisted", func() bool { return len(h.lis.events()) == 2 })
	if seq, _ := h.tr.PersistedSeq("m"); seq != 3 {
		t.Errorf("tracker m %d, want 3", seq)
	}
	if seq, _ := h.tr.PersistedSeq("n"); seq != 5 {
		t.Errorf("tracker n %d, want 5", seq)
	}
}

func TestFlusherFailureKeepsOrderRetriesOnceAfterRetryDelayAndTellsEachMeetingOnce(t *testing.T) {
	cfg := defaultCfg()
	h := newHarness(t, cfg)
	h.exec.failures.Store(2)
	h.write(t, "a", 1, "a1")
	h.write(t, "b", 1, "b1")
	h.tick()
	first := h.nextFlush(t)
	if first.err == nil {
		t.Fatalf("the fake did not fail")
	}
	eventually(t, time.Second, "StorageFailed", func() bool { return len(h.lis.failures()) == 1 })
	if got := h.lis.failures()[0]; strings.Join(got, ",") != "a,b" {
		t.Errorf("StorageFailed %v, want [a b]", got)
	}
	if h.f.Healthy() {
		t.Errorf("Healthy true after a failed flush")
	}
	if h.f.QueuedRows() != 2 {
		t.Errorf("QueuedRows %d after the failure, want 2 (the rows stay)", h.f.QueuedRows())
	}
	if len(h.lis.events()) != 0 {
		t.Errorf("Persisted after a failed flush: %v", h.lis.events())
	}
	// A write while failing queues behind the failed rows.
	h.write(t, "c", 1, "c1")
	// Ticks do not flush while failing; the retry timer is armed (ticker + timer).
	h.waitWaiters(t, 2)
	h.tick()
	h.tick()
	h.tick()
	h.noFlush(t, 150*time.Millisecond)
	// The single retry comes after RetryDelay, with the failed writes at the head in their order.
	h.clk.Advance(cfg.RetryDelay - 3*cfg.FlushInterval)
	second := h.nextFlush(t)
	if got := rowIDs(second); got != "a:a1@1,b:b1@1,c:c1@1" {
		t.Errorf("retry rows %s, want a:a1@1,b:b1@1,c:c1@1 (head of the queue, in order)", got)
	}
	if second.err == nil {
		t.Fatalf("the second attempt did not fail")
	}
	// a and b were told in this outage; only c is new.
	eventually(t, time.Second, "StorageFailed for c", func() bool { return len(h.lis.failures()) == 2 })
	if got := h.lis.failures()[1]; strings.Join(got, ",") != "c" {
		t.Errorf("second StorageFailed %v, want [c] only", got)
	}
	// Still exactly one retry per failure: nothing until RetryDelay passes again.
	h.waitWaiters(t, 2)
	h.clk.Advance(cfg.RetryDelay / 2)
	h.noFlush(t, 100*time.Millisecond)
	h.clk.Advance(cfg.RetryDelay / 2)
	third := h.nextFlush(t)
	if third.err != nil {
		t.Fatalf("the third attempt failed: %v", third.err)
	}
	if got := rowIDs(third); got != "a:a1@1,b:b1@1,c:c1@1" {
		t.Errorf("third rows %s", got)
	}
	eventually(t, time.Second, "Persisted for a, b, c", func() bool { return len(h.lis.events()) == 3 })
	eventually(t, time.Second, "an empty queue", func() bool { return h.f.QueuedRows() == 0 })
	if !h.f.Healthy() {
		t.Errorf("Healthy false after the recovery")
	}
	if len(h.lis.failures()) != 2 {
		t.Errorf("StorageFailed called %d times over one outage, want 2 (once per meeting)", len(h.lis.failures()))
	}
	// A new outage tells a again.
	h.exec.failures.Store(1)
	h.write(t, "a", 2, "a2")
	h.tick()
	if c := h.nextFlush(t); c.err == nil {
		t.Fatalf("the fake did not fail the new outage")
	}
	eventually(t, time.Second, "StorageFailed of the second outage", func() bool { return len(h.lis.failures()) == 3 })
	if got := h.lis.failures()[2]; strings.Join(got, ",") != "a" {
		t.Errorf("second outage StorageFailed %v, want [a]", got)
	}
	h.waitWaiters(t, 2)
	h.clk.Advance(cfg.RetryDelay)
	if c := h.nextFlush(t); c.err != nil || rowIDs(c) != "a:a2@2" {
		t.Errorf("retry of the second outage: %v %s", c.err, rowIDs(c))
	}
	eventually(t, time.Second, "Persisted(a, 2)", func() bool {
		ev := h.lis.events()
		return len(ev) == 4 && ev[3].meeting == "a" && ev[3].seq == 2
	})
}

func TestFlusherWhileFailingAWriteReachingFlushMaxRowsDoesNotFlush(t *testing.T) {
	cfg := defaultCfg()
	cfg.FlushMaxRows = 2
	h := newHarness(t, cfg)
	h.exec.failures.Store(1)
	h.write(t, "m", 2, "a", "b")
	if c := h.nextFlush(t); c.err == nil {
		t.Fatalf("the fake did not fail")
	}
	eventually(t, time.Second, "unhealthy", func() bool { return !h.f.Healthy() })
	// Four rows above the limit, but the store is failing: only the retry flushes.
	h.write(t, "m", 4, "c", "d")
	h.noFlush(t, 150*time.Millisecond)
	h.waitWaiters(t, 2)
	h.clk.Advance(cfg.RetryDelay)
	retry := h.nextFlush(t)
	if got := rowIDs(retry); got != "m:a@1,m:b@2" {
		t.Errorf("retry rows %s, want m:a@1,m:b@2 (FlushMaxRows holds on the retry too)", got)
	}
	if retry.err != nil {
		t.Fatalf("retry failed: %v", retry.err)
	}
	// What is left waits for a tick, even above FlushMaxRows: no zero-delay re-flush.
	h.noFlush(t, 150*time.Millisecond)
	h.tick()
	if got := rowIDs(h.nextFlush(t)); got != "m:c@3,m:d@4" {
		t.Errorf("after the tick %s, want m:c@3,m:d@4", got)
	}
}

func TestFlusherOverloaded(t *testing.T) {
	cfg := defaultCfg()
	cfg.MaxQueuedRows = 5
	h := newHarness(t, cfg)
	if h.f.Overloaded() {
		t.Fatalf("Overloaded with nothing queued")
	}
	h.write(t, "m", 5, "a", "b", "c", "d", "e")
	if h.f.Overloaded() {
		t.Fatalf("Overloaded at exactly maxQueuedRows (the rule is strictly above)")
	}
	h.write(t, "m", 6, "f")
	if !h.f.Overloaded() {
		t.Fatalf("not Overloaded at 6 rows with a limit of 5")
	}
	if h.f.QueuedRows() != 6 {
		t.Errorf("QueuedRows %d", h.f.QueuedRows())
	}
	// The rows of a flush in progress still count.
	h.exec.held.Store(true)
	h.tick()
	h.nextFlush(t)
	if !h.f.Overloaded() {
		t.Errorf("Overloaded false while the rows are in a flush in progress")
	}
	h.exec.held.Store(false)
	h.exec.release <- struct{}{}
	eventually(t, time.Second, "an empty queue", func() bool { return h.f.QueuedRows() == 0 && !h.f.Overloaded() })
	// Failing: the rows stay and the count climbs with each write until the retry.
	h.exec.failures.Store(1)
	h.write(t, "m", 9, "g", "h", "i")
	h.tick()
	h.nextFlush(t)
	eventually(t, time.Second, "unhealthy", func() bool { return !h.f.Healthy() })
	h.write(t, "m", 12, "j", "k", "l")
	if !h.f.Overloaded() {
		t.Errorf("not Overloaded with 6 rows queued during an outage")
	}
	h.waitWaiters(t, 2)
	h.clk.Advance(cfg.RetryDelay)
	h.nextFlush(t)
	eventually(t, time.Second, "recovered", func() bool { return h.f.QueuedRows() == 0 && !h.f.Overloaded() && h.f.Healthy() })
}

func TestFlusherPersistedInSeqOrderAfterTheTracker(t *testing.T) {
	cfg := defaultCfg()
	cfg.FlushMaxRows = 4
	h := newHarness(t, cfg)
	var seq int64
	for i := 0; i < 30; i++ {
		seq++
		h.write(t, "m", seq, fmt.Sprintf("e%d", i))
		if i%7 == 0 {
			h.tick()
		}
	}
	// Drain what is left without caring about the pace.
	eventually(t, 5*time.Second, "the queue to settle", func() bool {
		h.tick()
		return h.f.QueuedRows() == 0
	})
	eventually(t, time.Second, "the last Persisted", func() bool {
		ev := h.lis.events()
		return len(ev) > 0 && ev[len(ev)-1].seq == seq
	})
	ev := h.lis.events()
	if len(ev) == 0 {
		t.Fatalf("no Persisted events")
	}
	last := int64(0)
	for _, e := range ev {
		if e.meeting != "m" {
			t.Errorf("Persisted for %s", e.meeting)
		}
		if e.seq <= last {
			t.Errorf("Persisted %d after %d: not increasing", e.seq, last)
		}
		if !e.trackerOK || e.trackerSeq < e.seq {
			t.Errorf("Persisted(%d) before the tracker moved (%d)", e.seq, e.trackerSeq)
		}
		last = e.seq
	}
	if last != seq {
		t.Errorf("last Persisted %d, want %d", last, seq)
	}
	// Drain the executor channel so the cleanup's cancel is not confused.
	for len(h.exec.calls) > 0 {
		<-h.exec.calls
	}
}

func TestFlusherEmptyWriteIsNotQueued(t *testing.T) {
	h := newHarness(t, defaultCfg())
	if err := h.f.Write(store.PendingWrite{MeetingID: "m", Seq: 3}); err != nil {
		t.Fatalf("Write of no rows: %v", err)
	}
	if h.f.QueuedRows() != 0 {
		t.Errorf("QueuedRows %d after an empty write", h.f.QueuedRows())
	}
	h.tick()
	h.noFlush(t, 100*time.Millisecond)
	if len(h.lis.events()) != 0 {
		t.Errorf("Persisted for an empty write")
	}
}

func TestFlusherDrain(t *testing.T) {
	h := newHarness(t, defaultCfg())
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	// Nothing queued: true at once.
	if !h.f.Drain(ctx) {
		t.Fatalf("Drain of an empty queue returned false")
	}
	h.write(t, "m", 1, "a")
	h.write(t, "n", 2, "x", "y")
	// Without a tick: Drain writes everything.
	if !h.f.Drain(ctx) {
		t.Fatalf("Drain returned false")
	}
	if h.f.QueuedRows() != 0 {
		t.Errorf("QueuedRows %d after Drain", h.f.QueuedRows())
	}
	if n := h.exec.count(); n == 0 {
		t.Errorf("Drain flushed nothing")
	}
	eventually(t, time.Second, "the tracker at 2 for n", func() bool {
		seq, _ := h.tr.PersistedSeq("n")
		return seq == 2
	})
	// While failing, Drain cannot finish before its context ends.
	h.exec.failures.Store(-1)
	h.write(t, "m", 2, "b")
	short, scancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer scancel()
	if h.f.Drain(short) {
		t.Fatalf("Drain returned true with the executor failing")
	}
	if h.f.QueuedRows() == 0 {
		t.Errorf("the rows left the queue although nothing committed")
	}
	for len(h.exec.calls) > 0 {
		<-h.exec.calls
	}
}

func TestFlusherRunCancelCancelsTheExecutorAndClosesWrites(t *testing.T) {
	cfg := defaultCfg()
	cfg.FlushMaxRows = 1
	h := newHarness(t, cfg)
	h.exec.held.Store(true)
	h.write(t, "m", 1, "a")
	c := h.nextFlush(t)
	h.cancel()
	select {
	case <-c.ctx.Done():
	case <-time.After(2 * time.Second):
		t.Fatalf("the executor's context was not cancelled with Run's")
	}
	select {
	case err := <-h.done:
		if !errors.Is(err, context.Canceled) {
			t.Errorf("Run returned %v, want context.Canceled", err)
		}
		h.done <- err
	case <-time.After(2 * time.Second):
		t.Fatalf("Run did not return")
	}
	if err := h.f.Write(pending("m", 2, "b")); !errors.Is(err, store.ErrClosed) {
		t.Errorf("Write after Run returned: %v, want ErrClosed", err)
	}
	if len(h.lis.events()) != 0 {
		t.Errorf("Persisted after a cancelled flush")
	}
	for len(h.exec.calls) > 0 {
		<-h.exec.calls
	}
}

func TestFlusherConfigFrom(t *testing.T) {
	c := &config.Config{}
	c.Persistence = config.Persistence{FlushIntervalMs: 20, FlushMaxRows: 500, RetryDelayMs: 1000, MaxQueuedRows: 50000}
	got := store.FlusherConfigFrom(c)
	want := store.FlusherConfig{FlushInterval: 20 * time.Millisecond, FlushMaxRows: 500, RetryDelay: time.Second, MaxQueuedRows: 50000}
	if got != want {
		t.Errorf("FlusherConfigFrom = %+v, want %+v", got, want)
	}
	c.Persistence.FlushIntervalMs = 7
	if store.FlusherConfigFrom(c).FlushInterval != 7*time.Millisecond {
		t.Errorf("FlushInterval not from flushIntervalMs")
	}
}

// TestFlusherConcurrentWriters: writes from several goroutines (the meeting actors) while the ticker
// runs; every row is flushed once, every meeting's Persisted climbs, no two flushes overlap.
func TestFlusherConcurrentWriters(t *testing.T) {
	cfg := defaultCfg()
	cfg.FlushMaxRows = 10
	h := newHarness(t, cfg)
	const writers = 5
	const perWriter = 40
	var wg sync.WaitGroup
	for w := 0; w < writers; w++ {
		meeting := fmt.Sprintf("m%d", w)
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 1; i <= perWriter; i++ {
				if err := h.f.Write(pending(meeting, int64(i), fmt.Sprintf("e%d", i))); err != nil {
					t.Errorf("Write: %v", err)
					return
				}
			}
		}()
	}
	stop := make(chan struct{})
	go func() {
		for {
			select {
			case <-stop:
				return
			default:
				h.tick()
				time.Sleep(time.Millisecond)
			}
		}
	}()
	wg.Wait()
	eventually(t, 10*time.Second, "an empty queue", func() bool { return h.f.QueuedRows() == 0 })
	eventually(t, 2*time.Second, "every meeting's last Persisted", func() bool {
		last := map[string]int64{}
		for _, e := range h.lis.events() {
			last[e.meeting] = e.seq
		}
		for w := 0; w < writers; w++ {
			if last[fmt.Sprintf("m%d", w)] != perWriter {
				return false
			}
		}
		return true
	})
	close(stop)
	time.Sleep(10 * time.Millisecond)
	rows := 0
	for len(h.exec.calls) > 0 {
		rows += len((<-h.exec.calls).rows)
	}
	if rows != writers*perWriter {
		t.Errorf("flushed %d rows, want %d", rows, writers*perWriter)
	}
	if h.exec.maxInFlight.Load() != 1 {
		t.Errorf("flushes overlapped")
	}
	last := map[string]int64{}
	for _, e := range h.lis.events() {
		if e.seq <= last[e.meeting] {
			t.Errorf("%s: Persisted %d after %d", e.meeting, e.seq, last[e.meeting])
		}
		last[e.meeting] = e.seq
	}
	for w := 0; w < writers; w++ {
		if last[fmt.Sprintf("m%d", w)] != perWriter {
			t.Errorf("m%d last Persisted %d, want %d", w, last[fmt.Sprintf("m%d", w)], perWriter)
		}
	}
}
