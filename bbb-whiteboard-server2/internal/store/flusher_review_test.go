// Rules of the flusher found by review: StorageFailed covers every queued meeting, not only the head
// batch (a flush holds at most flushMaxRows, so writes behind it would never be told); Drain returns
// only after the last flush's MarkPersisted and Persisted ran; a flushed write is not kept reachable
// by the queue.
package store_test

import (
	"context"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
	"weak"

	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/store"
)

func TestFlusherStorageFailedNamesEveryQueuedMeeting(t *testing.T) {
	cfg := defaultCfg()
	cfg.FlushMaxRows = 2
	h := newHarness(t, cfg)
	h.exec.failures.Store(-1)
	// Three meetings; the head batch holds only a and b.
	h.write(t, "a", 1, "a1")
	h.write(t, "b", 1, "b1")
	h.write(t, "c", 1, "c1")
	h.tick()
	if c := h.nextFlush(t); rowIDs(c) != "a:a1@1,b:b1@1" {
		t.Fatalf("first flush %s, want the head batch a, b", rowIDs(c))
	}
	eventually(t, time.Second, "StorageFailed", func() bool { return len(h.lis.failures()) == 1 })
	if got := strings.Join(h.lis.failures()[0], ","); got != "a,b,c" {
		t.Errorf("StorageFailed %s, want a,b,c (c waits behind the head batch and is affected too)", got)
	}
	// Every retry takes the same head; nobody is told twice, a meeting new to the queue is told.
	h.write(t, "d", 1, "d1")
	for i := 0; i < 3; i++ {
		h.waitWaiters(t, 2)
		h.clk.Advance(cfg.RetryDelay)
		h.nextFlush(t)
	}
	eventually(t, time.Second, "StorageFailed for d", func() bool { return len(h.lis.failures()) == 2 })
	time.Sleep(50 * time.Millisecond)
	f := h.lis.failures()
	if len(f) != 2 || strings.Join(f[1], ",") != "d" {
		t.Errorf("StorageFailed calls %v, want [[a b c] [d]]", f)
	}
	h.exec.failures.Store(0)
	h.waitWaiters(t, 2)
	h.clk.Advance(cfg.RetryDelay)
	eventually(t, 5*time.Second, "an empty queue", func() bool {
		h.tick()
		return h.f.QueuedRows() == 0
	})
	for len(h.exec.calls) > 0 {
		<-h.exec.calls
	}
}

// slowListener takes a while in Persisted, so a Drain that returns before it ran is seen.
type slowListener struct {
	mu        sync.Mutex
	persisted map[string]int64
}

func (l *slowListener) Persisted(meeting string, seq int64) {
	time.Sleep(100 * time.Millisecond)
	l.mu.Lock()
	defer l.mu.Unlock()
	l.persisted[meeting] = seq
}

func (l *slowListener) StorageFailed([]string) {}

func (l *slowListener) seq(meeting string) int64 {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.persisted[meeting]
}

func runFlusher(t *testing.T, exec store.FlushExecutor, tr *store.Tracker, l store.Listener) *store.Flusher {
	t.Helper()
	clk := clock.NewFake(t0)
	f := store.NewFlusher(exec, tr, defaultCfg(), clk)
	f.SetListener(l)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- f.Run(ctx) }()
	t.Cleanup(func() {
		cancel()
		<-done
	})
	return f
}

func TestFlusherDrainReturnsAfterPersisted(t *testing.T) {
	tr := store.NewTracker()
	lis := &slowListener{persisted: map[string]int64{}}
	exec := newFakeExecutor()
	f := runFlusher(t, exec, tr, lis)
	if err := f.Write(pending("m", 3, "a", "b", "c")); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if !f.Drain(ctx) {
		t.Fatalf("Drain returned false")
	}
	if seq, _ := tr.PersistedSeq("m"); seq != 3 {
		t.Errorf("tracker at %d right after Drain, want 3", seq)
	}
	if got := lis.seq("m"); got != 3 {
		t.Errorf("Persisted at %d right after Drain, want 3 (Drain returned before the actors were told)", got)
	}
}

type nopExecutor struct{}

func (nopExecutor) Flush(context.Context, []store.FlushRow, []store.MeetingSeq) error { return nil }

type nopListener struct{}

func (nopListener) Persisted(string, int64) {}
func (nopListener) StorageFailed([]string)  {}

func TestFlusherDoesNotKeepFlushedWrites(t *testing.T) {
	f := runFlusher(t, nopExecutor{}, store.NewTracker(), nopListener{})
	body := make([]byte, 1<<20)
	ref := weak.Make(&body[0])
	w := pending("m", 1, "a")
	w.Rows[0].JSON = body
	if err := f.Write(w); err != nil {
		t.Fatal(err)
	}
	w, body = store.PendingWrite{}, nil
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if !f.Drain(ctx) {
		t.Fatalf("Drain returned false")
	}
	for i := 0; i < 3; i++ {
		runtime.GC()
	}
	if ref.Value() != nil {
		t.Errorf("the rows of a flushed write are still reachable from the flusher")
	}
	_ = w
}
