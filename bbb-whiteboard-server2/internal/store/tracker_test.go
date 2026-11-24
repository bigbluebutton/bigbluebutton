// persistedSeq / whenPersisted / forget of src/db/store.ts: the highest committed seq per meeting, who
// waits for one, and the release on commit or forget.
package store_test

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/store"
)

// waitResult is one WhenPersisted call on its own goroutine.
type waitResult struct {
	done chan error
}

func waitFor(ctx context.Context, tr *store.Tracker, meeting string, seq int64) waitResult {
	w := waitResult{done: make(chan error, 1)}
	go func() { w.done <- tr.WhenPersisted(ctx, meeting, seq) }()
	return w
}

func (w waitResult) returned(t testing.TB, within time.Duration) (error, bool) {
	t.Helper()
	select {
	case err := <-w.done:
		return err, true
	case <-time.After(within):
		return nil, false
	}
}

func TestTrackerPersistedSeq(t *testing.T) {
	tr := store.NewTracker()
	if seq, ok := tr.PersistedSeq("m"); ok || seq != 0 {
		t.Fatalf("unknown meeting: (%d, %v), want (0, false)", seq, ok)
	}
	tr.SetPersisted("m", 7)
	if seq, ok := tr.PersistedSeq("m"); !ok || seq != 7 {
		t.Fatalf("after SetPersisted: (%d, %v), want (7, true)", seq, ok)
	}
	tr.MarkPersisted("m", 9)
	if seq, _ := tr.PersistedSeq("m"); seq != 9 {
		t.Fatalf("after MarkPersisted(9): %d", seq)
	}
	tr.MarkPersisted("m", 4)
	if seq, _ := tr.PersistedSeq("m"); seq != 9 {
		t.Fatalf("MarkPersisted never lowers: %d, want 9", seq)
	}
	// MarkPersisted on an unknown meeting starts it (Node: max(0, seq)).
	tr.MarkPersisted("n", 3)
	if seq, ok := tr.PersistedSeq("n"); !ok || seq != 3 {
		t.Fatalf("MarkPersisted on an unknown meeting: (%d, %v), want (3, true)", seq, ok)
	}
	// SetPersisted is a reset (a reload), not a max.
	tr.SetPersisted("m", 2)
	if seq, _ := tr.PersistedSeq("m"); seq != 2 {
		t.Fatalf("SetPersisted(2) after 9: %d, want 2", seq)
	}
	// Meetings are independent.
	if seq, _ := tr.PersistedSeq("n"); seq != 3 {
		t.Fatalf("meeting n changed: %d", seq)
	}
}

func TestTrackerWhenPersistedReturnsAtOnceWhenCommitted(t *testing.T) {
	tr := store.NewTracker()
	tr.SetPersisted("m", 5)
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	for _, seq := range []int64{0, 1, 5} {
		if err := tr.WhenPersisted(ctx, "m", seq); err != nil {
			t.Errorf("WhenPersisted(%d) with 5 committed: %v", seq, err)
		}
	}
	// An unknown meeting with seq <= 0 has nothing to wait for.
	if err := tr.WhenPersisted(ctx, "unknown", 0); err != nil {
		t.Errorf("WhenPersisted(unknown, 0): %v", err)
	}
	if err := tr.WhenPersisted(ctx, "unknown", -1); err != nil {
		t.Errorf("WhenPersisted(unknown, -1): %v", err)
	}
}

func TestTrackerWhenPersistedWaitsForTheSeq(t *testing.T) {
	tr := store.NewTracker()
	tr.SetPersisted("m", 2)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	w3 := waitFor(ctx, tr, "m", 3)
	w5 := waitFor(ctx, tr, "m", 5)
	if _, ok := w3.returned(t, 50*time.Millisecond); ok {
		t.Fatalf("WhenPersisted(3) returned with 2 committed")
	}
	tr.MarkPersisted("m", 4)
	if err, ok := w3.returned(t, time.Second); !ok || err != nil {
		t.Fatalf("WhenPersisted(3) after MarkPersisted(4): returned %v, err %v", ok, err)
	}
	if _, ok := w5.returned(t, 50*time.Millisecond); ok {
		t.Fatalf("WhenPersisted(5) returned with 4 committed")
	}
	tr.MarkPersisted("m", 5)
	if err, ok := w5.returned(t, time.Second); !ok || err != nil {
		t.Fatalf("WhenPersisted(5) after MarkPersisted(5): returned %v, err %v", ok, err)
	}
	// An unknown meeting and a positive seq waits until the meeting is marked.
	wu := waitFor(ctx, tr, "later", 1)
	if _, ok := wu.returned(t, 50*time.Millisecond); ok {
		t.Fatalf("WhenPersisted(later, 1) returned before any commit")
	}
	tr.MarkPersisted("later", 1)
	if err, ok := wu.returned(t, time.Second); !ok || err != nil {
		t.Fatalf("WhenPersisted(later, 1): returned %v, err %v", ok, err)
	}
	// A lower mark releases nobody.
	w9 := waitFor(ctx, tr, "m", 9)
	tr.MarkPersisted("m", 8)
	if _, ok := w9.returned(t, 50*time.Millisecond); ok {
		t.Fatalf("WhenPersisted(9) returned at 8")
	}
	tr.MarkPersisted("m", 9)
	if err, ok := w9.returned(t, time.Second); !ok || err != nil {
		t.Fatalf("WhenPersisted(9): returned %v, err %v", ok, err)
	}
}

func TestTrackerWhenPersistedContextCancelled(t *testing.T) {
	tr := store.NewTracker()
	ctx, cancel := context.WithCancel(context.Background())
	w := waitFor(ctx, tr, "m", 1)
	if _, ok := w.returned(t, 50*time.Millisecond); ok {
		t.Fatalf("returned before cancel")
	}
	cancel()
	err, ok := w.returned(t, time.Second)
	if !ok {
		t.Fatalf("WhenPersisted did not return after cancel")
	}
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("err %v, want context.Canceled", err)
	}
	// A deadline the same way; and a later mark does not panic on the gone waiter.
	dctx, dcancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer dcancel()
	if err := tr.WhenPersisted(dctx, "m", 1); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("err %v, want DeadlineExceeded", err)
	}
	tr.MarkPersisted("m", 1)
}

func TestTrackerForgetReleasesWaitersAndDropsTheMeeting(t *testing.T) {
	tr := store.NewTracker()
	tr.SetPersisted("m", 1)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	w := waitFor(ctx, tr, "m", 10)
	other := waitFor(ctx, tr, "o", 10)
	// Both waiters are registered before Forget (a WhenPersisted after Forget waits, as in Node).
	if _, ok := w.returned(t, 50*time.Millisecond); ok {
		t.Fatalf("WhenPersisted(m, 10) returned with 1 committed")
	}
	tr.Forget("m")
	if err, ok := w.returned(t, time.Second); !ok || err != nil {
		t.Fatalf("Forget: the waiter returned %v with %v, want nil at once", ok, err)
	}
	if _, ok := other.returned(t, 50*time.Millisecond); ok {
		t.Fatalf("Forget of m released a waiter of o")
	}
	if _, ok := tr.PersistedSeq("m"); ok {
		t.Fatalf("the meeting is still known after Forget")
	}
	// Forget of an unknown meeting is fine; after Forget the meeting starts again from a load.
	tr.Forget("never")
	tr.SetPersisted("m", 3)
	if seq, ok := tr.PersistedSeq("m"); !ok || seq != 3 {
		t.Fatalf("after Forget and SetPersisted: (%d, %v)", seq, ok)
	}
	tr.MarkPersisted("o", 10)
	if err, ok := other.returned(t, time.Second); !ok || err != nil {
		t.Fatalf("o's waiter: %v %v", ok, err)
	}
}

// TestTrackerConcurrent: many waiters and markers at once (run with -race).
func TestTrackerConcurrent(t *testing.T) {
	tr := store.NewTracker()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	const meetings = 4
	const seqs = 200
	var released atomic.Int64
	var wg sync.WaitGroup
	for m := 0; m < meetings; m++ {
		meeting := string(rune('a' + m))
		for seq := int64(1); seq <= seqs; seq++ {
			wg.Add(1)
			go func(seq int64) {
				defer wg.Done()
				if err := tr.WhenPersisted(ctx, meeting, seq); err != nil {
					t.Errorf("WhenPersisted(%s, %d): %v", meeting, seq, err)
					return
				}
				if got, _ := tr.PersistedSeq(meeting); got < seq {
					t.Errorf("released at %d with %d committed", seq, got)
				}
				released.Add(1)
			}(seq)
		}
	}
	for m := 0; m < meetings; m++ {
		meeting := string(rune('a' + m))
		wg.Add(1)
		go func() {
			defer wg.Done()
			for seq := int64(1); seq <= seqs; seq++ {
				tr.MarkPersisted(meeting, seq)
				_, _ = tr.PersistedSeq(meeting)
			}
		}()
	}
	wg.Wait()
	if released.Load() != meetings*seqs {
		t.Fatalf("released %d waiters, want %d", released.Load(), meetings*seqs)
	}
}
