package tick_test

import (
	"math"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/config"
	"bbb-whiteboard-server2/internal/tick"
)

// The fan-out clock (M2-SPEC sections 2 and 3), ported from test/tick-scheduler.test.ts: it starts
// at minMs, moves only through the steps, one step per second at most, with hysteresis up (the
// target above the next step) and down (the target below the previous step by 10%), clamped to
// minMs and maxMs; the frame cost is an EWMA (alpha 0.2) of emission time per frame in
// microseconds, and the target is S x c / U.

var opts = tick.Settings{Enabled: true, MinMs: 50, MaxMs: 250, TargetLoad: 0.5, InitialFrameUs: 60}

var t0 = time.UnixMilli(1700000000000)

const second = 1000

// many is far above any step: the clock wants to go up at every chance.
const many = 1000000

func at(ms int64) time.Time { return t0.Add(time.Duration(ms) * time.Millisecond) }

// targetMs is S x c / U in ms.
func targetMs(sockets int, frameUs, load float64) float64 {
	return float64(sockets) * frameUs / load / 1000
}

func near(t *testing.T, what string, actual, expected float64) {
	t.Helper()
	if math.Abs(actual-expected) >= 1e-9 {
		t.Fatalf("%s: %v is not %v", what, actual, expected)
	}
}

func wantTick(t *testing.T, what string, got, want int) {
	t.Helper()
	if got != want {
		t.Fatalf("%s: tick %d, want %d", what, got, want)
	}
}

// driveTo moves a clock to tickMs by one step per second with a far target; returns the time of
// the last step in ms since t0.
func driveTo(t *testing.T, c *tick.Clock, tickMs int, from int64) int64 {
	t.Helper()
	now := from
	// One step per second: the farthest step is reached within len(Steps) seconds.
	for i := 0; c.TickMs() < tickMs && i < len(tick.Steps); i++ {
		now += second
		c.Update(many, at(now))
	}
	wantTick(t, "driveTo", c.TickMs(), tickMs)
	return now
}

func TestSteps(t *testing.T) {
	want := []int{50, 60, 75, 100, 120, 150, 200, 250}
	if len(tick.Steps) != len(want) {
		t.Fatalf("Steps %v, want %v", tick.Steps, want)
	}
	for i := range want {
		if tick.Steps[i] != want[i] {
			t.Fatalf("Steps %v, want %v", tick.Steps, want)
		}
	}
}

func TestStartsAtMin(t *testing.T) {
	c := tick.NewClock(opts, t0)
	wantTick(t, "start", c.TickMs(), 50)
	near(t, "initial frame cost", c.FrameUs(), 60)
	if c.AtMax() {
		t.Fatalf("atMax at the start")
	}
	// 10 sockets: 10 x 60 / 0.5 = 1.2 ms, far under the floor.
	wantTick(t, "after 1 s", c.Update(10, at(second)), 50)
	wantTick(t, "after 10 s", c.Update(10, at(10*second)), 50)
	wantTick(t, "tickMs", c.TickMs(), 50)
	if c.AtMax() {
		t.Fatalf("atMax with a small target")
	}
}

func TestClimbsToMax(t *testing.T) {
	c := tick.NewClock(opts, t0)
	for i := 1; i < len(tick.Steps); i++ {
		returned := c.Update(many, at(int64(i)*second))
		wantTick(t, "step", returned, tick.Steps[i])
		wantTick(t, "update returns the current tickMs", c.TickMs(), returned)
		if c.AtMax() != (tick.Steps[i] == opts.MaxMs) {
			t.Fatalf("atMax %v after step %d (%d)", c.AtMax(), i, tick.Steps[i])
		}
	}
	wantTick(t, "at max", c.TickMs(), 250)
	if !c.AtMax() {
		t.Fatalf("not atMax at 250")
	}
	wantTick(t, "nothing above maxMs", c.Update(many, at(20*second)), 250)
	if !c.AtMax() {
		t.Fatalf("left atMax")
	}
}

func TestOneStepPerSecond(t *testing.T) {
	c := tick.NewClock(opts, t0)
	wantTick(t, "1 s", c.Update(many, at(second)), 60)
	wantTick(t, "1 s + 1 ms", c.Update(many, at(second+1)), 60)
	wantTick(t, "1.5 s", c.Update(many, at(second+500)), 60)
	wantTick(t, "2 s - 1 ms", c.Update(many, at(2*second-1)), 60)
	wantTick(t, "2 s", c.Update(many, at(2*second)), 75)
	// Many updates inside one second, as a busy server does: still one step.
	for ms := int64(1); ms < second; ms += 50 {
		wantTick(t, "within the second", c.Update(many, at(2*second+ms)), 75)
	}
	wantTick(t, "3 s", c.Update(many, at(3*second)), 100)
}

func TestTargetAtNextStepDoesNotStepUp(t *testing.T) {
	c := tick.NewClock(opts, t0)
	now := driveTo(t, c, 100, 0)
	// 1000 sockets x 60 us / 0.5 = 120 ms: exactly the next step, not above it.
	near(t, "the arithmetic of this case", targetMs(1000, 60, 0.5), 120)
	for i := int64(1); i <= 5; i++ {
		wantTick(t, "holds", c.Update(1000, at(now+i*second)), 100)
	}
	// The target also sits between 100 and 120: no move either way.
	wantTick(t, "between steps", c.Update(900, at(now+6*second)), 100)
}

func TestHysteresisUp(t *testing.T) {
	c := tick.NewClock(opts, t0)
	now := driveTo(t, c, 100, 0)
	// 1001 sockets: 120.12 ms, above 120.
	wantTick(t, "1001 sockets", c.Update(1001, at(now+second)), 120)
	// At 120 the next step is 150; 120.12 is not above it.
	wantTick(t, "holds at 120", c.Update(1001, at(now+2*second)), 120)
	wantTick(t, "holds at 120 again", c.Update(1001, at(now+3*second)), 120)
	// 1251 sockets: 150.12 ms.
	wantTick(t, "1251 sockets", c.Update(1251, at(now+4*second)), 150)
	wantTick(t, "holds at 150", c.Update(1251, at(now+5*second)), 150)
}

func TestHysteresisDown(t *testing.T) {
	c := tick.NewClock(opts, t0)
	now := driveTo(t, c, 100, 0)
	// Previous step 75; the threshold is 67.5 ms. 563 sockets: 67.56 ms (not below); 562: 67.44 ms (below).
	near(t, "the threshold of this case", 0.9*75, 67.5)
	wantTick(t, "a target of 80 ms, under the current step, holds it", c.Update(667, at(now+second)), 100)
	wantTick(t, "67.56 ms is not below 67.5", c.Update(563, at(now+2*second)), 100)
	wantTick(t, "67.44 ms is below 67.5", c.Update(562, at(now+3*second)), 75)
	// From 75 the previous step is 60; the threshold is 54 ms. 451 sockets: 54.12 (not below); 449: 53.88.
	wantTick(t, "54.12 holds", c.Update(451, at(now+4*second)), 75)
	wantTick(t, "53.88 steps down", c.Update(449, at(now+5*second)), 60)
	wantTick(t, "53.88 ms is not below 45 (90% of 50)", c.Update(449, at(now+6*second)), 60)
	wantTick(t, "one socket", c.Update(1, at(now+7*second)), 50)
	wantTick(t, "nothing below minMs", c.Update(1, at(now+8*second)), 50)
}

func TestStepDownWaitsASecond(t *testing.T) {
	c := tick.NewClock(opts, t0)
	now := driveTo(t, c, 120, 0)
	wantTick(t, "500 ms after the last step", c.Update(1, at(now+500)), 120)
	wantTick(t, "1 s", c.Update(1, at(now+second)), 100)
	wantTick(t, "1.999 s", c.Update(1, at(now+second+999)), 100)
	wantTick(t, "2 s", c.Update(1, at(now+2*second)), 75)
}

func TestClamps(t *testing.T) {
	clamped := opts
	clamped.MinMs, clamped.MaxMs = 75, 150
	c := tick.NewClock(clamped, t0)
	wantTick(t, "start", c.TickMs(), 75)
	if c.AtMax() {
		t.Fatalf("atMax at the start")
	}
	wantTick(t, "1 s", c.Update(many, at(second)), 100)
	wantTick(t, "2 s", c.Update(many, at(2*second)), 120)
	wantTick(t, "3 s", c.Update(many, at(3*second)), 150)
	if !c.AtMax() {
		t.Fatalf("not atMax at 150")
	}
	wantTick(t, "4 s", c.Update(many, at(4*second)), 150)
	wantTick(t, "5 s", c.Update(many, at(5*second)), 150)
	if !c.AtMax() {
		t.Fatalf("left atMax")
	}
	wantTick(t, "6 s", c.Update(1, at(6*second)), 120)
	if c.AtMax() {
		t.Fatalf("atMax at 120")
	}
	wantTick(t, "7 s", c.Update(1, at(7*second)), 100)
	wantTick(t, "8 s", c.Update(1, at(8*second)), 75)
	wantTick(t, "9 s", c.Update(1, at(9*second)), 75)
	wantTick(t, "10 s", c.Update(1, at(10*second)), 75)
}

func TestMinEqualsMax(t *testing.T) {
	fixed := opts
	fixed.MinMs, fixed.MaxMs = 100, 100
	c := tick.NewClock(fixed, t0)
	wantTick(t, "start", c.TickMs(), 100)
	if c.AtMax() {
		t.Fatalf("atMax with a single step (steps.length > 1 is required)")
	}
	wantTick(t, "up", c.Update(many, at(second)), 100)
	wantTick(t, "down", c.Update(1, at(2*second)), 100)
}

func TestObserveEWMA(t *testing.T) {
	c := tick.NewClock(opts, t0)
	// 1 ms over 10 frames: 100 us per frame. 0.8 x 60 + 0.2 x 100 = 68.
	c.Observe(1, 10)
	near(t, "after one sample of 100 us", c.FrameUs(), 68)
	// An instant tick of 5 frames: 0 us per frame. 0.8 x 68 = 54.4.
	c.Observe(0, 5)
	near(t, "after a sample of 0 us", c.FrameUs(), 54.4)
	// A tick that wrote nothing has no cost per frame: c does not move (and no division by zero).
	c.Observe(7, 0)
	near(t, "after a tick without frames", c.FrameUs(), 54.4)
	c.Observe(7, -1)
	near(t, "after a negative frame count", c.FrameUs(), 54.4)
	c.Observe(math.NaN(), 3)
	near(t, "after a NaN emission time", c.FrameUs(), 54.4)
	c.Observe(math.Inf(1), 3)
	near(t, "after an infinite emission time", c.FrameUs(), 54.4)
	// 2 ms over 4 frames: 500 us per frame. 0.8 x 54.4 + 0.2 x 500 = 143.52.
	c.Observe(2, 4)
	near(t, "after a sample of 500 us", c.FrameUs(), 143.52)
	wantTick(t, "observe alone never moves the tick", c.TickMs(), 50)
}

func TestTargetIsSxCoverU(t *testing.T) {
	// U = 1 and c = 100 us: 1000 sockets want 100 ms. From 75 the next step is 100, not above: stops at 75.
	relaxedOpts := opts
	relaxedOpts.TargetLoad, relaxedOpts.InitialFrameUs = 1, 100
	relaxed := tick.NewClock(relaxedOpts, t0)
	near(t, "the arithmetic of this case", targetMs(1000, 100, 1), 100)
	wantTick(t, "relaxed 1 s", relaxed.Update(1000, at(second)), 60)
	wantTick(t, "relaxed 2 s", relaxed.Update(1000, at(2*second)), 75)
	wantTick(t, "relaxed 3 s", relaxed.Update(1000, at(3*second)), 75)
	wantTick(t, "relaxed 4 s", relaxed.Update(1000, at(4*second)), 75)

	// U = 0.25 and c = 100 us: 1000 sockets want 400 ms, above every step: the climb reaches 250.
	strictOpts := opts
	strictOpts.TargetLoad, strictOpts.InitialFrameUs = 0.25, 100
	strict := tick.NewClock(strictOpts, t0)
	now := int64(0)
	for i := 1; i < len(tick.Steps); i++ {
		now += second
		wantTick(t, "strict climb", strict.Update(1000, at(now)), tick.Steps[i])
	}
	if !strict.AtMax() {
		t.Fatalf("strict not atMax")
	}

	// The measured cost replaces the initial one: 10 ms over 100 frames, 100 us per frame, observed
	// until the EWMA has converged. 1100 sockets x 100 us / 0.5 = 220 ms: above 200, not above 250.
	measured := tick.NewClock(opts, t0)
	for i := 0; i < 60; i++ {
		measured.Observe(10, 100)
	}
	if math.Abs(measured.FrameUs()-100) >= 0.01 {
		t.Fatalf("frame cost did not converge: %v", measured.FrameUs())
	}
	now = 0
	for _, expected := range []int{60, 75, 100, 120, 150, 200, 200, 200} {
		now += second
		wantTick(t, "measured climb", measured.Update(1100, at(now)), expected)
	}
	if measured.AtMax() {
		t.Fatalf("measured atMax at 200")
	}
}

func TestFrameCostUnitIsMicroseconds(t *testing.T) {
	// 50 x 60 / 0.5 = 6 ms. A clock that forgot the unit would read 6000 ms and climb to maxMs.
	c := tick.NewClock(opts, t0)
	for i := int64(1); i <= 8; i++ {
		wantTick(t, "50 sockets", c.Update(50, at(i*second)), 50)
	}
	// 500 sockets: 60 ms, above 50, not above 60: one step, then holds.
	wantTick(t, "60 ms is not above the next step, 60", c.Update(500, at(9*second)), 50)
	wantTick(t, "60.12 ms is above 60", c.Update(501, at(10*second)), 60)
	wantTick(t, "holds at 60", c.Update(501, at(11*second)), 60)
}

func TestSettingsFrom(t *testing.T) {
	got := tick.SettingsFrom(config.Tick{Enabled: true, MinMs: 50, MaxMs: 250, TargetLoad: 0.5, InitialFrameUs: 60, SliceSockets: 100})
	want := tick.Settings{Enabled: true, MinMs: 50, MaxMs: 250, TargetLoad: 0.5, InitialFrameUs: 60, SliceSockets: 100}
	if got != want {
		t.Fatalf("SettingsFrom = %+v, want %+v", got, want)
	}
	if off := tick.SettingsFrom(config.Tick{MinMs: 50, MaxMs: 250}); off.Enabled {
		t.Fatalf("enabled false in the config gives an enabled tick")
	}
}
