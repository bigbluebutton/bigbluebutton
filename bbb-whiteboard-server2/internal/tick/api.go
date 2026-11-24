// Package tick is the pure part of the server's own fan-out clock (M2-SPEC sections 2 and 3;
// src/tick/scheduler.ts and src/tick/packet.ts): the tick length that follows the cost of the
// fan-out, the order I1 of the v1 messages one socket gets in one tick, and the per socket guard that
// counts any break of it. The batch envelope itself is frame.BatchEnvelope.
//
// Nothing here runs a timer or writes a socket: the registry's tick loop owns the Clock, each meeting
// actor owns a Guard per socket and orders its personal items with OrderItems (see INTERFACES.md).
package tick

import (
	"cmp"
	"math"
	"slices"
	"time"

	"bbb-whiteboard-server2/internal/config"
)

// Steps are the tick lengths in ms the clock moves through (TICK_STEPS).
var Steps = []int{50, 60, 75, 100, 120, 150, 200, 250}

// Settings are the tick section.
type Settings struct {
	Enabled        bool
	MinMs          int
	MaxMs          int
	TargetLoad     float64
	InitialFrameUs float64
	// SliceSockets is parsed for compatibility; the Go server does not slice a tick (each meeting's
	// tick runs on its own actor, nothing waits behind it on one thread).
	SliceSockets int
}

// SettingsFrom reads config.Tick.
func SettingsFrom(c config.Tick) Settings {
	return Settings{
		Enabled: c.Enabled, MinMs: c.MinMs, MaxMs: c.MaxMs, TargetLoad: c.TargetLoad,
		InitialFrameUs: float64(c.InitialFrameUs), SliceSockets: c.SliceSockets,
	}
}

// Clock is TickClock. Not safe for concurrent use (the registry's tick loop owns it).
type Clock struct {
	opts       Settings
	steps      []int
	index      int
	lastStepAt time.Time
	cost       float64
}

const (
	stepInterval = time.Second
	ewmaAlpha    = 0.2
	downFactor   = 0.9
)

// NewClock starts at the first step (MinMs) with the cost InitialFrameUs. The steps are Steps inside
// (MinMs, MaxMs) plus MinMs and max(MinMs, MaxMs) themselves, deduplicated, ascending.
func NewClock(s Settings, now time.Time) *Clock {
	steps := []int{s.MinMs}
	for _, st := range Steps {
		if st > s.MinMs && st < s.MaxMs {
			steps = append(steps, st)
		}
	}
	if top := max(s.MinMs, s.MaxMs); !slices.Contains(steps, top) {
		steps = append(steps, top)
	}
	return &Clock{opts: s, steps: steps, lastStepAt: now, cost: s.InitialFrameUs}
}

// TickMs is the current tick length (welcome.tickMs).
func (c *Clock) TickMs() int { return c.steps[c.index] }

// FrameUs is the EWMA of the emission time per frame, in microseconds.
func (c *Clock) FrameUs() float64 { return c.cost }

// AtMax is true when there is more than one step and the clock is at the last one.
func (c *Clock) AtMax() bool { return len(c.steps) > 1 && c.index == len(c.steps)-1 }

// Observe records one tick: its emission time in ms and the frames it wrote. EWMA alpha 0.2 of
// emitMs*1000/frames; frames <= 0 or a non finite emitMs changes nothing.
func (c *Clock) Observe(emitMs float64, frames int) {
	if frames <= 0 || math.IsNaN(emitMs) || math.IsInf(emitMs, 0) {
		return
	}
	c.cost = (1-ewmaAlpha)*c.cost + ewmaAlpha*(emitMs*1000/float64(frames))
}

// Update re-evaluates with sockets open at now and returns the (possibly new) TickMs: at most one
// step per second; target = sockets * FrameUs / TargetLoad / 1000; one step up when target is above
// the next step, one step down when target is below 0.9 times the previous step.
func (c *Clock) Update(sockets int, now time.Time) int {
	if now.Sub(c.lastStepAt) < stepInterval {
		return c.TickMs()
	}
	target := float64(sockets) * c.cost / c.opts.TargetLoad / 1000
	if c.index < len(c.steps)-1 && target > float64(c.steps[c.index+1]) {
		c.index++
		c.lastStepAt = now
	} else if c.index > 0 && target < downFactor*float64(c.steps[c.index-1]) {
		c.index--
		c.lastStepAt = now
	}
	return c.TickMs()
}

// Kind is the kind of a tick item; its String is the part label (wb_frame_parts_total{part}).
type Kind uint8

// The kinds, in their I1 rank within a page.
const (
	KindPage Kind = iota
	KindElements
	KindAck
	KindPreviews
	KindSeq
)

// String is "page", "elements", "ack", "previews" or "seq".
func (k Kind) String() string {
	switch k {
	case KindPage:
		return "page"
	case KindElements:
		return "elements"
	case KindAck:
		return "ack"
	case KindPreviews:
		return "previews"
	case KindSeq:
		return "seq"
	}
	return ""
}

// Ordered is what OrderItems sorts: a tick item's kind, page and seq (0 for a kind without one).
type Ordered interface {
	OrderKey() (kind Kind, pageID string, seq int64)
}

// Item is the minimal tick item (TickItem of packet.ts); the actor's own item type may embed it.
type Item struct {
	Kind   Kind
	PageID string
	Seq    int64
	Text   []byte
}

// OrderKey implements Ordered.
func (i Item) OrderKey() (Kind, string, int64) { return i.Kind, i.PageID, i.Seq }

// OrderItems is orderItems of packet.ts, I1 per page: page chunks, elements by seq, acks by seq,
// previews, seq items; pages in the order they first appear. Stable: equal seqs, chunks and previews
// keep their input order. Returns a new slice; the input is not modified.
func OrderItems[T Ordered](items []T) []T {
	type entry struct {
		item T
		kind Kind
		seq  int64
		at   int
	}
	var order []string
	pages := map[string][]entry{}
	for at, it := range items {
		kind, pageID, seq := it.OrderKey()
		if _, ok := pages[pageID]; !ok {
			order = append(order, pageID)
		}
		pages[pageID] = append(pages[pageID], entry{item: it, kind: kind, seq: seq, at: at})
	}
	out := make([]T, 0, len(items))
	for _, pageID := range order {
		list := pages[pageID]
		slices.SortStableFunc(list, func(a, b entry) int {
			if a.kind != b.kind {
				return int(a.kind) - int(b.kind)
			}
			if a.kind == KindElements || a.kind == KindAck {
				return cmp.Compare(a.seq, b.seq)
			}
			return 0
		})
		for _, e := range list {
			out = append(out, e.item)
		}
	}
	return out
}

// Guard is OrderGuard, one per socket: the last seq announced per page; a lower one is a break of I1.
// Not safe for concurrent use (the socket's meeting actor owns it).
type Guard struct {
	onViolation func(kind string)
	last        map[string]int64
	top         map[string]int64
}

// NewGuard calls onViolation(kind) for every refused announce (the caller counts
// wb_order_violations_total{kind}); nil counts nothing.
func NewGuard(onViolation func(kind string)) *Guard {
	return &Guard{onViolation: onViolation, last: map[string]int64{}, top: map[string]int64{}}
}

// Announce is announce(pageId, seq, kind) without top: false (and onViolation) when seq is below the
// last seq announced for the page; otherwise it becomes the last one.
func (g *Guard) Announce(pageID string, seq int64, kind string) bool {
	return g.announce(pageID, seq, kind, 0, false)
}

func (g *Guard) announce(pageID string, seq int64, kind string, top int64, hasTop bool) bool {
	before, hasBefore := g.last[pageID]
	high, hasHigh := g.top[pageID]
	if (hasBefore && seq < before) || (hasTop && hasHigh && seq < high) {
		if g.onViolation != nil {
			g.onViolation(kind)
		}
		return false
	}
	g.last[pageID] = seq
	if hasTop {
		if !hasHigh || top > high {
			high = top
		}
		g.top[pageID] = high
	}
	return true
}

// AnnounceTop is announce(pageId, seq, kind, top) of an elements frame: also false when seq is below
// the highest top announced for the page (a late element); on success top raises that highest top.
func (g *Guard) AnnounceTop(pageID string, seq, top int64, kind string) bool {
	return g.announce(pageID, seq, kind, top, true)
}

// High is the highest seq announced for the page (the larger of last and top); false when none since
// the last Reset.
func (g *Guard) High(pageID string) (int64, bool) {
	last, hasLast := g.last[pageID]
	top, hasTop := g.top[pageID]
	switch {
	case !hasLast:
		return top, hasTop
	case !hasTop:
		return last, true
	}
	return max(last, top), true
}

// Reset forgets the page: a full page answer replaced what the socket had of it.
func (g *Guard) Reset(pageID string) {
	delete(g.last, pageID)
	delete(g.top, pageID)
}
