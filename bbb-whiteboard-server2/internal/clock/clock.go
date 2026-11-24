// Package clock is the time source of every package that waits: the flusher's ticker, the snapshot
// timeout, the residency sweep, the preview interval, the heartbeat and the token buckets. Tests drive
// a Fake instead of sleeping.
package clock

import "time"

// Clock gives the time and the timers. Safe for concurrent use.
type Clock interface {
	Now() time.Time
	// NewTicker fires every d (d > 0), like time.NewTicker: a slow reader misses ticks, never
	// gets a burst.
	NewTicker(d time.Duration) Ticker
	// NewTimer fires once after d, like time.NewTimer.
	NewTimer(d time.Duration) Timer
}

// Ticker is a time.Ticker behind an interface.
type Ticker interface {
	C() <-chan time.Time
	Stop()
}

// Timer is a time.Timer behind an interface (Go 1.23 semantics: Stop and Reset leave no stale
// value in C).
type Timer interface {
	C() <-chan time.Time
	Stop() bool
	Reset(d time.Duration) bool
}

// Millis is the time in ms since the epoch, Date.now() of the Node server (model.Board's clock).
func Millis(c Clock) int64 { return c.Now().UnixMilli() }

// Real is the wall clock.
type Real struct{}

// Now is time.Now.
func (Real) Now() time.Time { return time.Now() }

// NewTicker is time.NewTicker.
func (Real) NewTicker(d time.Duration) Ticker { return realTicker{time.NewTicker(d)} }

// NewTimer is time.NewTimer.
func (Real) NewTimer(d time.Duration) Timer { return realTimer{time.NewTimer(d)} }

type realTicker struct{ t *time.Ticker }

func (r realTicker) C() <-chan time.Time { return r.t.C }
func (r realTicker) Stop()               { r.t.Stop() }

type realTimer struct{ t *time.Timer }

func (r realTimer) C() <-chan time.Time        { return r.t.C }
func (r realTimer) Stop() bool                 { return r.t.Stop() }
func (r realTimer) Reset(d time.Duration) bool { return r.t.Reset(d) }
