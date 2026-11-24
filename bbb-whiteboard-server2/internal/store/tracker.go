package store

import (
	"context"
	"sync"
)

// Tracker is persistedSeq / whenPersisted of store.ts: the highest committed seq per meeting and who
// waits for one. Safe for concurrent use (a mutex on its own map, not on any board).
type Tracker struct {
	mu        sync.Mutex
	persisted map[string]int64
	waiters   map[string][]*seqWaiter
}

type seqWaiter struct {
	seq  int64
	done chan struct{}
}

// NewTracker is an empty tracker.
func NewTracker() *Tracker {
	return &Tracker{persisted: map[string]int64{}, waiters: map[string][]*seqWaiter{}}
}

// SetPersisted records that everything a just loaded meeting holds is committed (setPersisted).
func (t *Tracker) SetPersisted(meetingID string, seq int64) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.persisted[meetingID] = seq
	t.releaseLocked(meetingID, seq)
}

// MarkPersisted raises the meeting's committed seq to seq (never lowers it) and releases the waiters
// at or below it.
func (t *Tracker) MarkPersisted(meetingID string, seq int64) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if seq < 0 {
		seq = 0
	}
	if cur, ok := t.persisted[meetingID]; !ok || seq > cur {
		t.persisted[meetingID] = seq
	}
	t.releaseLocked(meetingID, t.persisted[meetingID])
}

func (t *Tracker) releaseLocked(meetingID string, seq int64) {
	list := t.waiters[meetingID]
	if len(list) == 0 {
		return
	}
	kept := list[:0]
	for _, w := range list {
		if w.seq <= seq {
			close(w.done)
		} else {
			kept = append(kept, w)
		}
	}
	if len(kept) == 0 {
		delete(t.waiters, meetingID)
		return
	}
	clear(list[len(kept):])
	t.waiters[meetingID] = kept
}

// PersistedSeq is the meeting's committed seq; ok false for a meeting the tracker does not know
// (Node answers Infinity there; the Go actors always SetPersisted on load).
func (t *Tracker) PersistedSeq(meetingID string) (seq int64, ok bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	seq, ok = t.persisted[meetingID]
	return seq, ok
}

// WhenPersisted returns when the meeting's committed seq is at least seq (at once when it is, or the
// meeting is unknown and seq <= 0), when Forget releases it (nil), or with ctx.Err().
func (t *Tracker) WhenPersisted(ctx context.Context, meetingID string, seq int64) error {
	t.mu.Lock()
	if t.persisted[meetingID] >= seq {
		t.mu.Unlock()
		return nil
	}
	w := &seqWaiter{seq: seq, done: make(chan struct{})}
	t.waiters[meetingID] = append(t.waiters[meetingID], w)
	t.mu.Unlock()
	select {
	case <-w.done:
		return nil
	case <-ctx.Done():
		t.remove(meetingID, w)
		// Released at the same moment: the commit wins.
		select {
		case <-w.done:
			return nil
		default:
		}
		return ctx.Err()
	}
}

func (t *Tracker) remove(meetingID string, w *seqWaiter) {
	t.mu.Lock()
	defer t.mu.Unlock()
	list := t.waiters[meetingID]
	for i, x := range list {
		if x == w {
			list = append(list[:i], list[i+1:]...)
			break
		}
	}
	if len(list) == 0 {
		delete(t.waiters, meetingID)
	} else {
		t.waiters[meetingID] = list
	}
}

// Forget drops the meeting and releases its waiters (forget).
func (t *Tracker) Forget(meetingID string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	delete(t.persisted, meetingID)
	for _, w := range t.waiters[meetingID] {
		close(w.done)
	}
	delete(t.waiters, meetingID)
}
