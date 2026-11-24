package store

import (
	"context"
	"sync"
	"time"

	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/config"
	"bbb-whiteboard-server2/internal/metrics"
)

// FlushTimeout bounds one flush, so a connection that hangs without an error (no RST) counts as a
// failure and the retry rule takes over instead of holding the queue forever.
const FlushTimeout = 30 * time.Second

// FlusherConfigFrom reads the persistence section.
func FlusherConfigFrom(c *config.Config) FlusherConfig {
	p := c.Persistence
	return FlusherConfig{
		FlushInterval: time.Duration(p.FlushIntervalMs) * time.Millisecond,
		FlushMaxRows:  p.FlushMaxRows,
		RetryDelay:    time.Duration(p.RetryDelayMs) * time.Millisecond,
		MaxQueuedRows: p.MaxQueuedRows,
	}
}

// Flusher is the group commit of store.ts with the rules of spec B 6.2: its own ticker, at most
// FlushMaxRows rows per flush, never rescheduled with zero delay.
//
// Rules (unit tests use a fake executor and clock.Fake):
//   - A flush takes whole writes from the head of the queue, in queue order, while the rows taken
//     stay at most FlushMaxRows; at least one write (a write larger than FlushMaxRows goes alone).
//   - A flush starts on a tick of the ticker with a non-empty queue, or when a Write brings the
//     queued rows to FlushMaxRows or more while no flush runs and the store is not failing. It never
//     starts right after a flush ends: what is left waits for the next tick (or the next Write that
//     reaches FlushMaxRows).
//   - In a flush the latest row per (meeting, element) wins (one statement may not update a row
//     twice); last_seq is the largest Seq per meeting among the writes taken.
//   - Success: Tracker.MarkPersisted and Listener.Persisted for each meeting of the flush, the
//     outage is over (Healthy true).
//   - Failure: the writes go back to the head of the queue in their order, Healthy is false,
//     Listener.StorageFailed for the meetings with writes queued (the failed batch and the writes
//     behind it) not told in this outage, and the next attempt is a single retry after RetryDelay
//     (ticks do not flush while failing).
//   - A flush ends (Drain may return) after its MarkPersisted and Persisted calls.
//   - One flush at a time; the executor gets a context cancelled by Run's context.
//
// The writes of a flush in progress stay at the head of the queue (taken counts them), so a failure
// leaves them where they were and later writes queue behind them.
type Flusher struct {
	exec    FlushExecutor
	tracker *Tracker
	cfg     FlusherConfig
	clk     clock.Clock

	listener Listener

	// kick wakes Run for a Write that reached FlushMaxRows or for Drain (capacity 1, coalesced).
	kick chan struct{}

	mu       sync.Mutex
	queue    []PendingWrite
	queuedAt []time.Time // when each write of queue was queued (wb_persist_wait_seconds, the oldest age)
	rows     int         // rows in queue, a flush in progress included
	taken    int         // writes at the head of queue held by the flush in progress
	flushing bool        // a flush is in progress
	failing  bool
	closed   bool
	// kickPending: a Write asked for a flush since the last one started (a stale kick that
	// arrives after a flush must not start another one at once).
	kickPending bool
	draining    int
	// notified are the meetings told in the current outage.
	notified map[string]bool
	// flushed is closed and replaced at the end of every flush (Drain waits on it).
	flushed chan struct{}
}

// NewFlusher is a flusher writing through exec. The tracker is told of every committed seq.
func NewFlusher(exec FlushExecutor, tracker *Tracker, cfg FlusherConfig, clk clock.Clock) *Flusher {
	if cfg.FlushMaxRows < 1 {
		cfg.FlushMaxRows = 1
	}
	return &Flusher{
		exec:     exec,
		tracker:  tracker,
		cfg:      cfg,
		clk:      clk,
		kick:     make(chan struct{}, 1),
		notified: map[string]bool{},
		flushed:  make(chan struct{}),
	}
}

// SetListener sets who hears the flushes; call before Run.
func (f *Flusher) SetListener(l Listener) { f.listener = l }

// Write queues the rows of one commit; Persisted reports them once committed. A write with no rows
// is not queued. Never blocks and never refuses while Run runs (the admission check is Overloaded,
// asked before the merge, as storageOverloaded of connection.ts); ErrClosed after Run returned.
// Writes of one meeting must be queued in seq order (one actor per meeting does so).
func (f *Flusher) Write(w PendingWrite) error {
	f.mu.Lock()
	if f.closed {
		f.mu.Unlock()
		return ErrClosed
	}
	if len(w.Rows) == 0 {
		f.mu.Unlock()
		return nil
	}
	f.queue = append(f.queue, w)
	f.queuedAt = append(f.queuedAt, f.clk.Now())
	f.rows += len(w.Rows)
	wake := f.rows >= f.cfg.FlushMaxRows && !f.flushing && !f.failing
	if wake {
		f.kickPending = true
	}
	f.mu.Unlock()
	if wake {
		f.wake()
	}
	return nil
}

func (f *Flusher) wake() {
	select {
	case f.kick <- struct{}{}:
	default:
	}
}

// Overloaded is store.queuedRows > persistence.maxQueuedRows: a new commit is refused with
// error storage-unavailable and the socket closed with 4006. Unlike store.ts, the rows of a flush in
// progress count (Node empties its queue when a flush starts, so it accepts commits while a retry is
// in flight); Go refuses a little earlier at the limit, never later.
func (f *Flusher) Overloaded() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.rows > f.cfg.MaxQueuedRows
}

// QueuedRows is the element rows waiting (including those of a flush in progress).
func (f *Flusher) QueuedRows() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.rows
}

// Healthy is false from a failed flush to the next successful one.
func (f *Flusher) Healthy() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	return !f.failing
}

// census is the queued rows, the health and the age of the oldest queued write, for /metrics.
func (f *Flusher) census() (rows int, healthy bool, oldest time.Duration) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.queuedAt) > 0 {
		oldest = max(0, f.clk.Now().Sub(f.queuedAt[0]))
	}
	return f.rows, !f.failing, oldest
}

// Drain flushes everything queued (shutdown), ignoring the ticker, and returns true when the queue
// is empty, false when ctx ends first. Safe to call while Run runs. While the store fails, only the
// retries flush (as store.ts drain does not schedule while failing).
func (f *Flusher) Drain(ctx context.Context) bool {
	f.mu.Lock()
	f.draining++
	f.mu.Unlock()
	defer func() {
		f.mu.Lock()
		f.draining--
		f.mu.Unlock()
	}()
	for {
		f.mu.Lock()
		if len(f.queue) == 0 && !f.flushing {
			f.mu.Unlock()
			return true
		}
		flushed := f.flushed
		f.mu.Unlock()
		f.wake()
		select {
		case <-flushed:
		case <-ctx.Done():
			f.mu.Lock()
			empty := len(f.queue) == 0 && !f.flushing
			f.mu.Unlock()
			return empty
		}
	}
}

// Run flushes until ctx is done, then returns ctx.Err() (a flush in progress is cancelled; use
// Drain first to write what is queued).
func (f *Flusher) Run(ctx context.Context) error {
	ticker := f.clk.NewTicker(f.cfg.FlushInterval)
	defer ticker.Stop()
	var retry clock.Timer
	var retryC <-chan time.Time
	stopRetry := func() {
		if retry != nil {
			retry.Stop()
			retry, retryC = nil, nil
		}
	}
	defer func() {
		stopRetry()
		f.mu.Lock()
		f.closed = true
		f.mu.Unlock()
	}()
	for {
		var start bool
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C():
			f.mu.Lock()
			start = !f.failing && len(f.queue) > 0
			f.mu.Unlock()
		case <-retryC:
			retry, retryC = nil, nil
			start = true
		case <-f.kick:
			f.mu.Lock()
			start = !f.failing && len(f.queue) > 0 &&
				((f.kickPending && f.rows >= f.cfg.FlushMaxRows) || f.draining > 0)
			f.mu.Unlock()
		}
		if !start {
			continue
		}
		ok := f.flush(ctx)
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if ok {
			stopRetry()
		} else {
			stopRetry()
			retry = f.clk.NewTimer(f.cfg.RetryDelay)
			retryC = retry.C()
		}
		// A tick that came during the flush is not the next tick.
		select {
		case <-ticker.C():
		default:
		}
		f.mu.Lock()
		again := ok && f.draining > 0 && len(f.queue) > 0
		f.mu.Unlock()
		if again {
			f.wake()
		}
	}
}

// flush runs one flush of the head of the queue; true when it committed (or had nothing to do).
func (f *Flusher) flush(ctx context.Context) bool {
	f.mu.Lock()
	if len(f.queue) == 0 {
		f.mu.Unlock()
		return true
	}
	n, rows := 0, 0
	for n < len(f.queue) {
		size := len(f.queue[n].Rows)
		if n > 0 && rows+size > f.cfg.FlushMaxRows {
			break
		}
		n++
		rows += size
	}
	batch := f.queue[:n:n]
	f.taken = n
	f.flushing = true
	f.kickPending = false
	f.mu.Unlock()

	flushRows, meetings := collect(batch, rows)
	started := f.clk.Now()
	fctx, cancel := context.WithTimeout(ctx, FlushTimeout)
	err := f.exec.Flush(fctx, flushRows, meetings)
	cancel()
	ended := f.clk.Now()

	f.mu.Lock()
	f.taken = 0
	var tell []string
	if err == nil {
		metrics.FlushSeconds.Observe(ended.Sub(started).Seconds())
		metrics.FlushRows.Add(float64(len(flushRows)))
		metrics.FlushBatchRows.Observe(float64(len(flushRows)))
		metrics.FlushBatchCommits.Observe(float64(n))
		for _, at := range f.queuedAt[:n] {
			metrics.PersistWaitSeconds.Observe(ended.Sub(at).Seconds())
		}
		// Drop the flushed writes from the backing array too, or their rows stay reachable until an
		// append reallocates it.
		clear(f.queue[:n])
		f.queue = f.queue[n:]
		f.queuedAt = f.queuedAt[n:]
		if len(f.queue) == 0 {
			f.queue = nil
			f.queuedAt = nil
		}
		f.rows -= rows
		f.failing = false
		clear(f.notified)
	} else if ctx.Err() == nil {
		metrics.StorageErrors.Inc()
		f.failing = true
		// Every meeting with writes queued is affected, not only those of the head batch: while the
		// store fails every retry takes the same head, so the writes behind it would never be told
		// (store.ts fail() tells the whole queue because its batch is the whole queue).
		for _, w := range f.queue {
			if !f.notified[w.MeetingID] {
				f.notified[w.MeetingID] = true
				tell = append(tell, w.MeetingID)
			}
		}
	}
	l := f.listener
	f.mu.Unlock()

	if err != nil {
		if len(tell) > 0 && l != nil {
			l.StorageFailed(tell)
		}
	} else {
		for _, m := range meetings {
			f.tracker.MarkPersisted(m.MeetingID, m.Seq)
			if l != nil {
				l.Persisted(m.MeetingID, m.Seq)
			}
		}
	}

	// The flush ends only now, so Drain returns after the tracker and the actors heard of it.
	f.mu.Lock()
	f.flushing = false
	close(f.flushed)
	f.flushed = make(chan struct{})
	f.mu.Unlock()
	return err == nil
}

// collect is the rows of a flush, the latest per (meeting, element) at the place of its first
// appearance (a JavaScript Map set on an existing key), and the largest seq per meeting in the
// order meetings first appear.
func collect(batch []PendingWrite, rows int) ([]FlushRow, []MeetingSeq) {
	type key struct{ meeting, element string }
	out := make([]FlushRow, 0, rows)
	at := make(map[key]int, rows)
	var meetings []MeetingSeq
	seqAt := map[string]int{}
	for _, w := range batch {
		for _, r := range w.Rows {
			k := key{w.MeetingID, r.ElementID}
			if i, ok := at[k]; ok {
				out[i].Row = r
				continue
			}
			at[k] = len(out)
			out = append(out, FlushRow{MeetingID: w.MeetingID, Row: r})
		}
		if i, ok := seqAt[w.MeetingID]; ok {
			meetings[i].Seq = max(meetings[i].Seq, w.Seq)
		} else {
			seqAt[w.MeetingID] = len(meetings)
			meetings = append(meetings, MeetingSeq{MeetingID: w.MeetingID, Seq: w.Seq})
		}
	}
	return out, meetings
}
