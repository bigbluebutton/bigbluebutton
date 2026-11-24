package meeting

import (
	"math"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/tick"
)

// The cost the tick clock is fed: the actors emit their meetings' ticks in parallel, so a round
// costs the wall time during which some actor was emitting, not the sum of their busy times. One
// actor alone is the Node formula (its own emission time).
func TestTickLoopTakesTheWallTimeOfTheRound(t *testing.T) {
	t0 := time.Unix(1_800_000_000, 0)
	at := func(ms float64) time.Time { return t0.Add(time.Duration(ms * float64(time.Millisecond))) }
	type span struct {
		from, to float64
		frames   int
	}
	cases := []struct {
		name   string
		actors []span
		ms     float64
		frames int64
	}{
		{"one actor (Node)", []span{{0, 30, 100}}, 30, 100},
		{"parallel actors", []span{{0, 40, 100}, {5, 45, 100}, {10, 50, 100}}, 50, 300},
		{"twenty meetings at once", func() []span {
			out := make([]span, 20)
			for i := range out {
				out[i] = span{float64(i) * 0.1, 20 + float64(i)*0.1, 25}
			}
			return out
		}(), 21.9, 500},
		{"one after the other", []span{{0, 10, 10}, {20, 30, 10}}, 20, 20},
		{"reported out of order", []span{{20, 30, 1}, {0, 10, 1}, {5, 25, 1}}, 30, 3},
		{"a socketless round", []span{{0, 2, 0}}, 2, 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			l := &tickLoop{}
			for _, s := range tc.actors {
				l.report(at(s.from), at(s.to), s.frames)
			}
			ms, frames, ok := l.take()
			if !ok {
				t.Fatalf("nothing taken")
			}
			if math.Abs(ms-tc.ms) > 1e-6 || frames != tc.frames {
				t.Fatalf("took %v ms and %d frames, want %v ms and %d", ms, frames, tc.ms, tc.frames)
			}
			if _, _, ok := l.take(); ok {
				t.Fatalf("a second take found the same round")
			}
		})
	}
}

// With 20 meetings of 25 sockets each emitting 20 ms in parallel, the clock stays at its first step
// (500 sockets x 40 us / 0.5 = 40 ms); fed the sum (400 ms) it climbs to the top.
func TestTickClockWithParallelMeetings(t *testing.T) {
	s := tick.Settings{Enabled: true, MinMs: 50, MaxMs: 250, TargetLoad: 0.5, InitialFrameUs: 60}
	now := time.Unix(1_800_000_000, 0)
	clk := tick.NewClock(s, now)
	l := &tickLoop{clock: clk}
	for round := 0; round < 100; round++ {
		start := now
		for m := 0; m < 20; m++ {
			l.report(start, start.Add(20*time.Millisecond), 25)
		}
		ms, frames, _ := l.take()
		clk.Observe(ms, int(frames))
		now = now.Add(50 * time.Millisecond)
		clk.Update(500, now)
	}
	if got := clk.TickMs(); got != 50 {
		t.Fatalf("tick %d ms with 20 parallel meetings, want 50 (cost %v us per frame)", got, clk.FrameUs())
	}
}
