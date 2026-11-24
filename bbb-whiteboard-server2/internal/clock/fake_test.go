// The manual clock every other package's tests drive: time moves only on Advance, timers and tickers
// fire in time order when it passes their due time, and a ticker never bursts for a slow reader (as
// time.Ticker drops ticks). Waiters tells a test when the code under test armed its timer.
package clock_test

import (
	"sync"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/clock"
)

var start = time.Date(2023, 11, 14, 22, 13, 20, 0, time.UTC)

// fired says whether a channel holds a value now.
func fired(c <-chan time.Time) bool {
	select {
	case <-c:
		return true
	default:
		return false
	}
}

func TestFakeNowMovesOnlyOnAdvance(t *testing.T) {
	f := clock.NewFake(start)
	if got := f.Now(); !got.Equal(start) {
		t.Fatalf("Now %v, want %v", got, start)
	}
	time.Sleep(5 * time.Millisecond)
	if got := f.Now(); !got.Equal(start) {
		t.Fatalf("Now moved without Advance: %v", got)
	}
	f.Advance(20 * time.Millisecond)
	if got, want := f.Now(), start.Add(20*time.Millisecond); !got.Equal(want) {
		t.Fatalf("Now after Advance %v, want %v", got, want)
	}
	if got := clock.Millis(f); got != start.Add(20*time.Millisecond).UnixMilli() {
		t.Fatalf("Millis %d, want %d", got, start.Add(20*time.Millisecond).UnixMilli())
	}
	if f.Waiters() != 0 {
		t.Fatalf("Waiters %d with nothing armed", f.Waiters())
	}
}

func TestFakeTimer(t *testing.T) {
	f := clock.NewFake(start)
	tm := f.NewTimer(100 * time.Millisecond)
	if f.Waiters() != 1 {
		t.Fatalf("Waiters %d after NewTimer, want 1", f.Waiters())
	}
	f.Advance(99 * time.Millisecond)
	if fired(tm.C()) {
		t.Fatalf("timer fired 1 ms early")
	}
	f.Advance(1 * time.Millisecond)
	select {
	case at := <-tm.C():
		if want := start.Add(100 * time.Millisecond); !at.Equal(want) {
			t.Errorf("timer value %v, want its due time %v", at, want)
		}
	default:
		t.Fatalf("timer did not fire at its due time")
	}
	if f.Waiters() != 0 {
		t.Errorf("Waiters %d after the timer fired, want 0", f.Waiters())
	}
	f.Advance(time.Second)
	if fired(tm.C()) {
		t.Fatalf("a timer fires once")
	}
	if tm.Stop() {
		t.Errorf("Stop of a fired timer returns false")
	}
}

func TestFakeTimerStopAndReset(t *testing.T) {
	f := clock.NewFake(start)
	tm := f.NewTimer(50 * time.Millisecond)
	if !tm.Stop() {
		t.Fatalf("Stop of an armed timer returns true")
	}
	if f.Waiters() != 0 {
		t.Fatalf("Waiters %d after Stop, want 0", f.Waiters())
	}
	f.Advance(time.Second)
	if fired(tm.C()) {
		t.Fatalf("a stopped timer fired")
	}
	// Reset re-arms from now (Go 1.23 semantics: no stale value in C).
	if tm.Reset(30 * time.Millisecond) {
		t.Errorf("Reset of a stopped timer returns false")
	}
	if f.Waiters() != 1 {
		t.Fatalf("Waiters %d after Reset, want 1", f.Waiters())
	}
	f.Advance(29 * time.Millisecond)
	if fired(tm.C()) {
		t.Fatalf("reset timer fired early")
	}
	f.Advance(1 * time.Millisecond)
	if !fired(tm.C()) {
		t.Fatalf("reset timer did not fire")
	}
	// Reset of an armed timer moves its due time; the old one never fires.
	tm.Reset(10 * time.Millisecond)
	if !tm.Reset(100 * time.Millisecond) {
		t.Errorf("Reset of an armed timer returns true")
	}
	f.Advance(50 * time.Millisecond)
	if fired(tm.C()) {
		t.Fatalf("the old due time fired after Reset")
	}
	f.Advance(50 * time.Millisecond)
	if !fired(tm.C()) {
		t.Fatalf("the new due time did not fire")
	}
}

func TestFakeTickerFiresEveryPeriodAndNeverBursts(t *testing.T) {
	f := clock.NewFake(start)
	tk := f.NewTicker(20 * time.Millisecond)
	if f.Waiters() != 1 {
		t.Fatalf("Waiters %d after NewTicker, want 1", f.Waiters())
	}
	f.Advance(19 * time.Millisecond)
	if fired(tk.C()) {
		t.Fatalf("ticker fired before its period")
	}
	f.Advance(1 * time.Millisecond)
	if !fired(tk.C()) {
		t.Fatalf("ticker did not fire at its period")
	}
	f.Advance(20 * time.Millisecond)
	if !fired(tk.C()) {
		t.Fatalf("ticker did not fire at its second period")
	}
	// A slow reader: five periods pass, one value waits (time.Ticker's buffer of one).
	f.Advance(100 * time.Millisecond)
	if !fired(tk.C()) {
		t.Fatalf("ticker did not fire after five periods")
	}
	if fired(tk.C()) {
		t.Fatalf("ticker burst: a second value after one Advance")
	}
	// One Advance over several periods gives at most one value.
	f.Advance(45 * time.Millisecond)
	n := 0
	for fired(tk.C()) {
		n++
	}
	if n != 1 {
		t.Fatalf("one Advance over two periods gave %d values, want 1", n)
	}
	tk.Stop()
	if f.Waiters() != 0 {
		t.Errorf("Waiters %d after Stop, want 0", f.Waiters())
	}
	f.Advance(time.Second)
	if fired(tk.C()) {
		t.Fatalf("a stopped ticker fired")
	}
}

func TestFakeTickerValueIsTheTickTime(t *testing.T) {
	f := clock.NewFake(start)
	tk := f.NewTicker(10 * time.Millisecond)
	f.Advance(25 * time.Millisecond)
	select {
	case at := <-tk.C():
		// The value is a tick time, not past the clock.
		if at.After(f.Now()) || at.Before(start.Add(10*time.Millisecond)) {
			t.Errorf("tick value %v outside [%v, %v]", at, start.Add(10*time.Millisecond), f.Now())
		}
	default:
		t.Fatalf("no tick after 25 ms with a 10 ms period")
	}
}

func TestFakeSeveralWaitersDueInOneAdvance(t *testing.T) {
	f := clock.NewFake(start)
	a := f.NewTimer(10 * time.Millisecond)
	b := f.NewTimer(30 * time.Millisecond)
	c := f.NewTimer(50 * time.Millisecond)
	tk := f.NewTicker(25 * time.Millisecond)
	if f.Waiters() != 4 {
		t.Fatalf("Waiters %d, want 4", f.Waiters())
	}
	f.Advance(40 * time.Millisecond)
	if !fired(a.C()) || !fired(b.C()) {
		t.Fatalf("timers due inside the advance did not fire")
	}
	if fired(c.C()) {
		t.Fatalf("a timer due after the advance fired")
	}
	if !fired(tk.C()) {
		t.Fatalf("the ticker due inside the advance did not fire")
	}
	if f.Waiters() != 2 {
		t.Errorf("Waiters %d after two timers fired, want 2 (one timer, one ticker)", f.Waiters())
	}
}

// TestFakeAdvanceReturnsWithoutReaders: Advance sends buffered values and returns even when nobody
// reads them (a test may advance before the code under test blocks on the channel).
func TestFakeAdvanceReturnsWithoutReaders(t *testing.T) {
	f := clock.NewFake(start)
	tm := f.NewTimer(time.Millisecond)
	tk := f.NewTicker(time.Millisecond)
	done := make(chan struct{})
	go func() {
		f.Advance(time.Second)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatalf("Advance blocked on unread channels")
	}
	if !fired(tm.C()) || !fired(tk.C()) {
		t.Fatalf("values were not buffered")
	}
}

// TestFakeConcurrentUse: arming timers from other goroutines while Advance runs is safe (the flusher
// arms its retry timer on its own goroutine while the test advances).
func TestFakeConcurrentUse(t *testing.T) {
	f := clock.NewFake(start)
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < 50; j++ {
				tm := f.NewTimer(time.Duration(j) * time.Millisecond)
				_ = f.Now()
				tm.Stop()
				tk := f.NewTicker(time.Millisecond)
				tk.Stop()
			}
		}()
	}
	for i := 0; i < 50; i++ {
		f.Advance(time.Millisecond)
		_ = f.Waiters()
	}
	wg.Wait()
	if f.Waiters() != 0 {
		t.Errorf("Waiters %d after every timer and ticker stopped, want 0", f.Waiters())
	}
}

// TestRealClock: the wall clock behind the same interface (trivial, so a typo does not reach production).
func TestRealClock(t *testing.T) {
	var c clock.Clock = clock.Real{}
	before := time.Now()
	if c.Now().Before(before) {
		t.Fatalf("Real.Now went backwards")
	}
	tm := c.NewTimer(time.Millisecond)
	select {
	case <-tm.C():
	case <-time.After(time.Second):
		t.Fatalf("Real timer did not fire")
	}
	tk := c.NewTicker(time.Millisecond)
	select {
	case <-tk.C():
	case <-time.After(time.Second):
		t.Fatalf("Real ticker did not fire")
	}
	tk.Stop()
}
