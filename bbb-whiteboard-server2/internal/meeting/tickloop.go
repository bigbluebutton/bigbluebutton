package meeting

import (
	"context"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/tick"
)

// tickLoop is the registry's half of the tick (Ticker.onTimer of src/tick/ticker.ts): one clock for
// the process; every period it updates the tick length from the open sockets and the measured cost
// per frame, and signals every actor, which emits its meeting's tick on its own goroutine. The
// emissions and the frames the actors report feed the clock and the tick gauges of the next period.
type tickLoop struct {
	clock *tick.Clock
	// spans and frames are what the actors reported for the ticks since the last period.
	mu     sync.Mutex
	spans  []tickSpan
	frames int64
	// firstRelease is the first release (Unix ns) since the last tick, 0 for none.
	firstRelease atomic.Int64
}

// noteRelease records the first release of a group commit since the last tick.
func (r *Registry) noteRelease(now time.Time) {
	if r.loop == nil {
		return
	}
	r.loop.firstRelease.CompareAndSwap(0, now.UnixNano())
}

type tickSpan struct{ from, to time.Time }

// reportTick adds one actor's tick (when it emitted and the messages it queued).
func (r *Registry) reportTick(from, to time.Time, frames int) {
	if r.loop == nil {
		return
	}
	r.loop.report(from, to, frames)
}

func (l *tickLoop) report(from, to time.Time, frames int) {
	l.mu.Lock()
	l.spans = append(l.spans, tickSpan{from, to})
	l.frames += int64(frames)
	l.mu.Unlock()
}

// take is the emission of the ticks reported since the last call: the wall time during which at
// least one actor was emitting (the union of their spans) and the frames; false for none. The actors
// run in parallel, so the sum of their times would charge a round of 20 meetings 20 times; with one
// meeting it is that actor's emission time, Node's busyMs.
func (l *tickLoop) take() (ms float64, frames int64, ok bool) {
	l.mu.Lock()
	spans, frames := l.spans, l.frames
	l.spans, l.frames = nil, 0
	l.mu.Unlock()
	if len(spans) == 0 {
		return 0, frames, frames > 0
	}
	slices.SortFunc(spans, func(a, b tickSpan) int { return a.from.Compare(b.from) })
	var total time.Duration
	cur := spans[0]
	for _, s := range spans[1:] {
		if s.from.After(cur.to) {
			total += cur.to.Sub(cur.from)
			cur = s
		} else if s.to.After(cur.to) {
			cur.to = s.to
		}
	}
	total += cur.to.Sub(cur.from)
	return float64(total) / 1e6, frames, true
}

// runTicks runs the tick loop until ctx is done.
func (r *Registry) runTicks(ctx context.Context) {
	l := r.loop
	period := l.clock.TickMs()
	t := r.deps.Clock.NewTicker(time.Duration(period) * time.Millisecond)
	defer func() { t.Stop() }()
	var last time.Time
	var tickNo uint64
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C():
		}
		now := r.deps.Clock.Now()
		// The previous period's emission: its wall time, the actors overlap.
		if ms, frames, ok := l.take(); ok {
			l.clock.Observe(ms, int(frames))
			metrics.TickDurationSeconds.Observe(ms / 1000)
			metrics.TickBudgetRatio.Set(ms / float64(l.clock.TickMs()))
		} else {
			metrics.TickBudgetRatio.Set(0)
		}
		ms := l.clock.Update(r.Peers(), now)
		r.tickMs.Store(int64(ms))
		if l.clock.AtMax() {
			metrics.TickIntervalAtMax.Set(1)
		} else {
			metrics.TickIntervalAtMax.Set(0)
		}
		if !last.IsZero() {
			metrics.TickIntervalSeconds.Observe(now.Sub(last).Seconds())
		}
		last = now
		if first := l.firstRelease.Swap(0); first != 0 {
			metrics.FlushTickOffsetMs.Observe(float64(now.UnixNano()-first) / 1e6)
		}
		tickNo++
		r.tickNo.Store(tickNo)
		for _, a := range r.allActors() {
			select {
			case a.tickSig <- struct{}{}:
			default:
				// Its previous tick is still being emitted: this one is coalesced into the next.
				metrics.TickOverruns.Inc()
			}
		}
		if ms != period {
			period = ms
			t.Stop()
			t = r.deps.Clock.NewTicker(time.Duration(period) * time.Millisecond)
		}
	}
}

// dueTickNo is the tick an actor runs when the signals of the ticks (last, now] were coalesced into
// one (an overrun): the latest viewer due tick among them, else now. Node does not count a tick it
// overran, so its next tick is the due one; without this a coalesced due tick would be skipped and
// the viewers would wait a whole cadence more.
func dueTickNo(last, now uint64, viewerEvery int) uint64 {
	if viewerEvery <= 1 || last == 0 || now <= last {
		return now
	}
	if due := now - now%uint64(viewerEvery); due > last {
		return due
	}
	return now
}
