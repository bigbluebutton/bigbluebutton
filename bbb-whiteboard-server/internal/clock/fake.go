package clock

import (
	"sync"
	"time"
)

// Fake is a manual clock for tests: time moves only on Advance. Safe for concurrent use.
type Fake struct {
	mu      sync.Mutex
	now     time.Time
	waiters map[*fakeWaiter]struct{}
}

// fakeWaiter is one armed timer or ticker.
type fakeWaiter struct {
	f      *Fake
	c      chan time.Time
	due    time.Time
	period time.Duration // 0 for a timer
	armed  bool
}

// NewFake is a fake clock at start.
func NewFake(start time.Time) *Fake {
	return &Fake{now: start, waiters: map[*fakeWaiter]struct{}{}}
}

// Now is the fake time.
func (f *Fake) Now() time.Time {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.now
}

// NewTicker is a ticker that fires when Advance passes its next time (one value per Advance at
// most, as a real ticker drops ticks for a slow reader).
func (f *Fake) NewTicker(d time.Duration) Ticker {
	if d <= 0 {
		panic("clock: non-positive interval for NewTicker")
	}
	return tickerOf{f.arm(d, d)}
}

// NewTimer is a timer that fires when Advance passes its time.
func (f *Fake) NewTimer(d time.Duration) Timer { return f.arm(d, 0) }

func (f *Fake) arm(d, period time.Duration) *fakeWaiter {
	f.mu.Lock()
	defer f.mu.Unlock()
	w := &fakeWaiter{f: f, c: make(chan time.Time, 1), due: f.now.Add(d), period: period, armed: true}
	f.waiters[w] = struct{}{}
	return w
}

// Advance moves the time by d and fires, in time order, every ticker and timer due; it returns after
// the values are sent (buffered, as time's channels are), not after their readers ran.
func (f *Fake) Advance(d time.Duration) {
	f.mu.Lock()
	defer f.mu.Unlock()
	target := f.now.Add(d)
	for {
		var next *fakeWaiter
		for w := range f.waiters {
			if !w.due.After(target) && (next == nil || w.due.Before(next.due)) {
				next = w
			}
		}
		if next == nil {
			break
		}
		f.now = next.due
		select {
		case next.c <- next.due:
		default: // a value is still unread: dropped, as time.Ticker does
		}
		if next.period == 0 {
			next.armed = false
			delete(f.waiters, next)
			continue
		}
		// The next tick after this one; ticks that would fall inside this Advance are skipped at
		// once, since the buffer of one already holds a value.
		next.due = next.due.Add(next.period)
		if !next.due.After(target) {
			skip := target.Sub(next.due)/next.period + 1
			next.due = next.due.Add(skip * next.period)
		}
	}
	f.now = target
}

// Waiters is the number of timers and tickers not stopped, so a test can wait until the code under
// test armed its timer before it advances.
func (f *Fake) Waiters() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.waiters)
}

func (w *fakeWaiter) C() <-chan time.Time { return w.c }

// Stop disarms; it reports whether the timer was armed. No stale value stays in C.
func (w *fakeWaiter) Stop() bool {
	w.f.mu.Lock()
	defer w.f.mu.Unlock()
	was := w.armed
	w.armed = false
	delete(w.f.waiters, w)
	w.drain()
	return was
}

// Reset re-arms the timer d from now; it reports whether it was armed.
func (w *fakeWaiter) Reset(d time.Duration) bool {
	w.f.mu.Lock()
	defer w.f.mu.Unlock()
	was := w.armed
	w.drain()
	w.due = w.f.now.Add(d)
	w.armed = true
	w.f.waiters[w] = struct{}{}
	return was
}

func (w *fakeWaiter) drain() {
	select {
	case <-w.c:
	default:
	}
}

var (
	_ Timer  = (*fakeWaiter)(nil)
	_ Ticker = tickerOf{}
)

// tickerOf is a periodic waiter behind the Ticker interface (Stop without a result, no Reset).
type tickerOf struct{ w *fakeWaiter }

func (t tickerOf) C() <-chan time.Time { return t.w.c }
func (t tickerOf) Stop()               { t.w.Stop() }
