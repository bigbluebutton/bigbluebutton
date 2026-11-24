package lifecycle_test

import (
	"encoding/json"
	"strconv"
	"strings"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/config"
	"bbb-whiteboard-server2/internal/lifecycle"
)

// The rules of the connection life (M0M1-SPEC section 3), ported from test/lifecycle.test.ts:
// every rule and boundary of Life, the admission bucket, the bye frame, the drain delays, the
// final codes, the code labels, retryAfterMs and the settings validation.

// limits are the defaults of config/default.yml (M0M1-SPEC section 1).
var limits = lifecycle.Limits{
	IdleTimeout:    60 * time.Second,
	CongestedBytes: 262144,
	RecoveredBytes: 65536,
	DeadBytes:      8388608,
	CongestedDead:  30 * time.Second,
}

const (
	idleMs = 60000
	deadMs = 30000
)

var t0 = time.UnixMilli(1700000000000)

func at(ms int64) time.Time { return t0.Add(time.Duration(ms) * time.Millisecond) }

func wantMove(t *testing.T, what string, tr lifecycle.Transition, ok bool, from, to lifecycle.State) {
	t.Helper()
	if !ok || tr.From != from || tr.To != to {
		t.Fatalf("%s: transition %+v (%v), want %s -> %s", what, tr, ok, from, to)
	}
}

// wantNoMove calls OnBuffered and fails on any transition.
func wantNoMove(t *testing.T, what string, l *lifecycle.Life, buffered int64, now time.Time) {
	t.Helper()
	if tr, ok := l.OnBuffered(buffered, now); ok {
		t.Fatalf("%s: transition %+v, want none", what, tr)
	}
}

func wantAction(t *testing.T, what string, got, want lifecycle.HeartbeatAction) {
	t.Helper()
	if got != want {
		t.Fatalf("%s: heartbeat %q, want %q", what, got, want)
	}
}

func wantState(t *testing.T, what string, l *lifecycle.Life, want lifecycle.State) {
	t.Helper()
	if got := l.State(); got != want {
		t.Fatalf("%s: state %q, want %q", what, got, want)
	}
}

func wantPong(t *testing.T, what string, rtt time.Duration, ok bool, wantMs int64) {
	t.Helper()
	if wantMs < 0 {
		if ok {
			t.Fatalf("%s: pong gave %v, want no round trip", what, rtt)
		}
		return
	}
	if !ok || rtt != time.Duration(wantMs)*time.Millisecond {
		t.Fatalf("%s: pong gave %v (%v), want %d ms", what, rtt, ok, wantMs)
	}
}

// congestedAt is a life already congested at now (one write at congestedBytes).
func congestedAt(t *testing.T, now time.Time) *lifecycle.Life {
	t.Helper()
	l := lifecycle.NewLife(limits, now)
	tr, ok := l.OnBuffered(limits.CongestedBytes, now)
	wantMove(t, "congestedAt", tr, ok, lifecycle.OK, lifecycle.Congested)
	return l
}

// --- construction ---

func TestNewLife(t *testing.T) {
	l := lifecycle.NewLife(limits, t0)
	wantState(t, "new", l, lifecycle.OK)
	if !l.LastInboundAt().Equal(t0) {
		t.Fatalf("lastInboundAt %v, want the constructor time %v", l.LastInboundAt(), t0)
	}
	if since, ok := l.CongestedSince(); ok {
		t.Fatalf("congestedSince %v, want none", since)
	}
}

// --- heartbeat rule 1: dead and long congestion first ---

func TestHeartbeatDeadFirst(t *testing.T) {
	cases := []struct {
		name     string
		now      time.Time
		buffered int64
	}{
		{"dead with an empty queue and recent traffic", at(2), 0},
		{"dead wins over a backlog (rule 1 before rule 2)", at(1), 1000},
		{"dead wins over idle silence (rule 1 before rule 3)", at(idleMs * 2), 0},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			l := lifecycle.NewLife(limits, t0)
			tr, ok := l.OnBuffered(limits.DeadBytes, t0)
			wantMove(t, "deadBytes", tr, ok, lifecycle.OK, lifecycle.Dead)
			l.OnInbound(at(1))
			wantAction(t, c.name, l.Heartbeat(c.now, c.buffered), lifecycle.DeadClose)
		})
	}
}

func TestHeartbeatCongestedDeadBoundary(t *testing.T) {
	l := congestedAt(t, t0)
	l.OnInbound(at(deadMs - 1))
	wantAction(t, "one ms before congestedDeadMs", l.Heartbeat(at(deadMs-1), 1000), lifecycle.SkipBacklog)
	wantAction(t, "exactly congestedDeadMs", l.Heartbeat(at(deadMs), 1000), lifecycle.DeadClose)
}

func TestHeartbeatLongCongestionWithEmptyQueue(t *testing.T) {
	l := congestedAt(t, t0)
	l.OnInbound(at(deadMs))
	wantAction(t, "queue just emptied, traffic recent", l.Heartbeat(at(deadMs), 0), lifecycle.DeadClose)
}

func TestHeartbeatCongestedBelowDeadIsPinged(t *testing.T) {
	l := congestedAt(t, t0)
	wantAction(t, "congested, empty queue", l.Heartbeat(at(1000), 0), lifecycle.Ping)
}

func TestHeartbeatDeadCloseRepeats(t *testing.T) {
	l := lifecycle.NewLife(limits, t0)
	l.OnBuffered(limits.DeadBytes, t0)
	wantAction(t, "first", l.Heartbeat(at(1), 0), lifecycle.DeadClose)
	wantAction(t, "second", l.Heartbeat(at(2), 0), lifecycle.DeadClose)
	wantState(t, "after", l, lifecycle.Dead)
}

// --- heartbeat rule 2: skip_backlog never charges ---

func TestHeartbeatSkipBacklog(t *testing.T) {
	t.Run("any backlog skips the ping, even one byte", func(t *testing.T) {
		l := lifecycle.NewLife(limits, t0)
		wantAction(t, "one byte", l.Heartbeat(at(1000), 1), lifecycle.SkipBacklog)
	})
	t.Run("a backlog skips even past idleTimeoutMs (rule 2 before rule 3)", func(t *testing.T) {
		l := lifecycle.NewLife(limits, t0)
		wantAction(t, "at idle", l.Heartbeat(at(idleMs), 1000), lifecycle.SkipBacklog)
		wantAction(t, "far past idle", l.Heartbeat(at(idleMs*10), 1000), lifecycle.SkipBacklog)
	})
	t.Run("skip_backlog charges nothing", func(t *testing.T) {
		l := lifecycle.NewLife(limits, t0)
		l.Heartbeat(at(1000), 1000)
		wantState(t, "state", l, lifecycle.OK)
		if !l.LastInboundAt().Equal(t0) {
			t.Fatalf("lastInboundAt moved to %v", l.LastInboundAt())
		}
		if _, ok := l.CongestedSince(); ok {
			t.Fatalf("congestedSince set by a skip")
		}
	})
	t.Run("skip_backlog records no ping, so a pong after it is not a round trip", func(t *testing.T) {
		l := lifecycle.NewLife(limits, t0)
		wantAction(t, "skip", l.Heartbeat(at(1000), 1000), lifecycle.SkipBacklog)
		rtt, ok := l.OnPong(at(1050))
		wantPong(t, "pong after a skip", rtt, ok, -1)
	})
	t.Run("skip_backlog does not consume an outstanding ping", func(t *testing.T) {
		l := lifecycle.NewLife(limits, t0)
		wantAction(t, "ping", l.Heartbeat(at(1000), 0), lifecycle.Ping)
		wantAction(t, "skip", l.Heartbeat(at(2000), 500), lifecycle.SkipBacklog)
		rtt, ok := l.OnPong(at(2100))
		wantPong(t, "pong of the earlier ping", rtt, ok, 1100)
	})
	t.Run("a backlog skipped many times never leads to an idle close by itself", func(t *testing.T) {
		l := lifecycle.NewLife(limits, t0)
		for i := int64(1); i <= 10; i++ {
			wantAction(t, "skip", l.Heartbeat(at(i*idleMs), 10), lifecycle.SkipBacklog)
		}
	})
}

// --- heartbeat rule 3: idle_close exactly at idleTimeoutMs ---

func TestHeartbeatIdle(t *testing.T) {
	t.Run("idleTimeoutMs - 1 is a ping, idleTimeoutMs is idle_close", func(t *testing.T) {
		l := lifecycle.NewLife(limits, t0)
		wantAction(t, "one ms before", l.Heartbeat(at(idleMs-1), 0), lifecycle.Ping)
		wantAction(t, "exactly", l.Heartbeat(at(idleMs), 0), lifecycle.IdleClose)
	})
	t.Run("well past idleTimeoutMs", func(t *testing.T) {
		l := lifecycle.NewLife(limits, t0)
		wantAction(t, "3x", l.Heartbeat(at(idleMs*3), 0), lifecycle.IdleClose)
	})
	t.Run("silence is measured from the last inbound, not from the last ping", func(t *testing.T) {
		l := lifecycle.NewLife(limits, t0)
		wantAction(t, "ping at 30 s", l.Heartbeat(at(30000), 0), lifecycle.Ping)
		wantAction(t, "idle at 60 s after the last inbound", l.Heartbeat(at(idleMs), 0), lifecycle.IdleClose)
	})
	t.Run("a congested socket silent for idleTimeoutMs with an empty queue is idle_close", func(t *testing.T) {
		l := congestedAt(t, t0)
		tr, ok := l.OnBuffered(limits.RecoveredBytes, at(1))
		wantMove(t, "recovered", tr, ok, lifecycle.Congested, lifecycle.OK)
		wantAction(t, "idle", l.Heartbeat(at(idleMs), 0), lifecycle.IdleClose)
	})
}

// --- heartbeat rule 4: ping and the round trip ---

func TestHeartbeatPingAndPong(t *testing.T) {
	t.Run("an alive socket with an empty queue is pinged", func(t *testing.T) {
		l := lifecycle.NewLife(limits, t0)
		wantAction(t, "alive", l.Heartbeat(at(1000), 0), lifecycle.Ping)
	})
	t.Run("OnPong returns the round trip of the last ping, once", func(t *testing.T) {
		l := lifecycle.NewLife(limits, t0)
		wantAction(t, "ping", l.Heartbeat(at(1000), 0), lifecycle.Ping)
		rtt, ok := l.OnPong(at(1250))
		wantPong(t, "first pong", rtt, ok, 250)
		rtt, ok = l.OnPong(at(1300))
		wantPong(t, "second pong has no ping outstanding", rtt, ok, -1)
	})
	t.Run("OnPong with no ping ever sent", func(t *testing.T) {
		l := lifecycle.NewLife(limits, t0)
		rtt, ok := l.OnPong(at(10))
		wantPong(t, "no ping", rtt, ok, -1)
	})
	t.Run("OnPong measures from the most recent ping when two went out", func(t *testing.T) {
		l := lifecycle.NewLife(limits, t0)
		wantAction(t, "ping 1", l.Heartbeat(at(1000), 0), lifecycle.Ping)
		wantAction(t, "ping 2", l.Heartbeat(at(2000), 0), lifecycle.Ping)
		rtt, ok := l.OnPong(at(2100))
		wantPong(t, "most recent", rtt, ok, 100)
	})
	t.Run("OnPong counts as inbound and resets the silence", func(t *testing.T) {
		l := lifecycle.NewLife(limits, t0)
		wantAction(t, "ping", l.Heartbeat(at(1000), 0), lifecycle.Ping)
		l.OnPong(at(1200))
		if !l.LastInboundAt().Equal(at(1200)) {
			t.Fatalf("lastInboundAt %v, want %v", l.LastInboundAt(), at(1200))
		}
		wantAction(t, "still alive", l.Heartbeat(at(1200+idleMs-1), 0), lifecycle.Ping)
	})
	t.Run("a pong at the ping time is a zero round trip, not none", func(t *testing.T) {
		l := lifecycle.NewLife(limits, t0)
		l.Heartbeat(at(1000), 0)
		rtt, ok := l.OnPong(at(1000))
		wantPong(t, "zero", rtt, ok, 0)
	})
}

// --- OnInbound ---

func TestOnInbound(t *testing.T) {
	t.Run("resets the silence so the idle deadline moves", func(t *testing.T) {
		l := lifecycle.NewLife(limits, t0)
		l.OnInbound(at(50000))
		if !l.LastInboundAt().Equal(at(50000)) {
			t.Fatalf("lastInboundAt %v", l.LastInboundAt())
		}
		wantAction(t, "at the old deadline", l.Heartbeat(at(idleMs), 0), lifecycle.Ping)
		wantAction(t, "one ms before the new one", l.Heartbeat(at(50000+idleMs-1), 0), lifecycle.Ping)
		wantAction(t, "at the new one", l.Heartbeat(at(50000+idleMs), 0), lifecycle.IdleClose)
	})
	t.Run("does not change the state", func(t *testing.T) {
		l := congestedAt(t, t0)
		l.OnInbound(at(10))
		wantState(t, "after inbound", l, lifecycle.Congested)
		if since, ok := l.CongestedSince(); !ok || !since.Equal(t0) {
			t.Fatalf("congestedSince %v (%v), want %v", since, ok, t0)
		}
	})
}

// --- OnBuffered: transitions with hysteresis ---

func TestOnBufferedTransitions(t *testing.T) {
	t.Run("ok stays ok below congestedBytes", func(t *testing.T) {
		l := lifecycle.NewLife(limits, t0)
		wantNoMove(t, "0", l, 0, t0)
		wantNoMove(t, "congestedBytes - 1", l, limits.CongestedBytes-1, t0)
		wantState(t, "state", l, lifecycle.OK)
		if _, ok := l.CongestedSince(); ok {
			t.Fatalf("congestedSince set")
		}
	})
	t.Run("ok -> congested exactly at congestedBytes and records congestedSince", func(t *testing.T) {
		l := lifecycle.NewLife(limits, t0)
		tr, ok := l.OnBuffered(limits.CongestedBytes, at(5))
		wantMove(t, "at congestedBytes", tr, ok, lifecycle.OK, lifecycle.Congested)
		wantState(t, "state", l, lifecycle.Congested)
		if since, ok := l.CongestedSince(); !ok || !since.Equal(at(5)) {
			t.Fatalf("congestedSince %v (%v), want %v", since, ok, at(5))
		}
	})
	t.Run("staying congested returns nothing and keeps the original congestedSince", func(t *testing.T) {
		l := congestedAt(t, t0)
		wantNoMove(t, "2x", l, limits.CongestedBytes*2, at(100))
		wantNoMove(t, "1x", l, limits.CongestedBytes, at(200))
		if since, _ := l.CongestedSince(); !since.Equal(t0) {
			t.Fatalf("congestedSince %v, want %v", since, t0)
		}
	})
	t.Run("hysteresis: congested stays congested between recoveredBytes and congestedBytes", func(t *testing.T) {
		l := congestedAt(t, t0)
		wantNoMove(t, "congestedBytes - 1", l, limits.CongestedBytes-1, at(1))
		wantNoMove(t, "recoveredBytes + 1", l, limits.RecoveredBytes+1, at(2))
		wantState(t, "state", l, lifecycle.Congested)
	})
	t.Run("congested -> ok exactly at recoveredBytes and clears congestedSince", func(t *testing.T) {
		l := congestedAt(t, t0)
		tr, ok := l.OnBuffered(limits.RecoveredBytes, at(10))
		wantMove(t, "at recoveredBytes", tr, ok, lifecycle.Congested, lifecycle.OK)
		wantState(t, "state", l, lifecycle.OK)
		if _, ok := l.CongestedSince(); ok {
			t.Fatalf("congestedSince still set")
		}
	})
	t.Run("congested -> ok on a drain to zero", func(t *testing.T) {
		l := congestedAt(t, t0)
		tr, ok := l.OnBuffered(0, at(10))
		wantMove(t, "drained", tr, ok, lifecycle.Congested, lifecycle.OK)
	})
	t.Run("hysteresis: ok stays ok at recoveredBytes + 1", func(t *testing.T) {
		l := lifecycle.NewLife(limits, t0)
		wantNoMove(t, "recoveredBytes + 1", l, limits.RecoveredBytes+1, t0)
		wantState(t, "state", l, lifecycle.OK)
	})
	t.Run("a full cycle restarts congestedSince", func(t *testing.T) {
		l := congestedAt(t, t0)
		tr, ok := l.OnBuffered(0, at(1000))
		wantMove(t, "drained", tr, ok, lifecycle.Congested, lifecycle.OK)
		tr, ok = l.OnBuffered(limits.CongestedBytes, at(2000))
		wantMove(t, "again", tr, ok, lifecycle.OK, lifecycle.Congested)
		if since, _ := l.CongestedSince(); !since.Equal(at(2000)) {
			t.Fatalf("congestedSince %v, want %v", since, at(2000))
		}
		// The earlier congestion does not count toward congestedDeadMs.
		wantNoMove(t, "old congestion forgotten", l, limits.CongestedBytes, at(deadMs+1000))
		wantState(t, "state", l, lifecycle.Congested)
	})
	t.Run("ok -> dead straight at deadBytes, skipping congested", func(t *testing.T) {
		l := lifecycle.NewLife(limits, t0)
		tr, ok := l.OnBuffered(limits.DeadBytes, t0)
		wantMove(t, "deadBytes", tr, ok, lifecycle.OK, lifecycle.Dead)
		wantState(t, "state", l, lifecycle.Dead)
	})
	t.Run("ok at deadBytes - 1 is congested, not dead", func(t *testing.T) {
		l := lifecycle.NewLife(limits, t0)
		tr, ok := l.OnBuffered(limits.DeadBytes-1, t0)
		wantMove(t, "deadBytes - 1", tr, ok, lifecycle.OK, lifecycle.Congested)
	})
	t.Run("congested -> dead at deadBytes", func(t *testing.T) {
		l := congestedAt(t, t0)
		tr, ok := l.OnBuffered(limits.DeadBytes, at(1))
		wantMove(t, "deadBytes", tr, ok, lifecycle.Congested, lifecycle.Dead)
	})
	t.Run("congested -> dead by time at exactly congestedDeadMs while still congested", func(t *testing.T) {
		l := congestedAt(t, t0)
		wantNoMove(t, "one ms before", l, limits.CongestedBytes, at(deadMs-1))
		tr, ok := l.OnBuffered(limits.CongestedBytes, at(deadMs))
		wantMove(t, "exactly", tr, ok, lifecycle.Congested, lifecycle.Dead)
		wantState(t, "state", l, lifecycle.Dead)
	})
	t.Run("congested -> dead by time with a queue inside the hysteresis band", func(t *testing.T) {
		l := congestedAt(t, t0)
		tr, ok := l.OnBuffered(limits.RecoveredBytes+1, at(deadMs))
		wantMove(t, "band", tr, ok, lifecycle.Congested, lifecycle.Dead)
	})
	t.Run("dead is final", func(t *testing.T) {
		l := lifecycle.NewLife(limits, t0)
		l.OnBuffered(limits.DeadBytes, t0)
		wantNoMove(t, "0", l, 0, at(1))
		wantNoMove(t, "recoveredBytes", l, limits.RecoveredBytes, at(2))
		wantNoMove(t, "2x deadBytes", l, limits.DeadBytes*2, at(3))
		wantState(t, "state", l, lifecycle.Dead)
		wantAction(t, "heartbeat", l.Heartbeat(at(4), 0), lifecycle.DeadClose)
	})
	t.Run("a heartbeat dead_close by time cannot be revived by OnBuffered", func(t *testing.T) {
		l := congestedAt(t, t0)
		wantAction(t, "dead by time", l.Heartbeat(at(deadMs), 0), lifecycle.DeadClose)
		l.OnBuffered(0, at(deadMs+1))
		wantAction(t, "still dead", l.Heartbeat(at(deadMs+2), 0), lifecycle.DeadClose)
	})
}

func TestOnBufferedEveryResultIsARealTransition(t *testing.T) {
	l := lifecycle.NewLife(limits, t0)
	steps := []struct {
		buffered int64
		dt       int64
	}{
		{0, 0}, {100000, 1}, {limits.CongestedBytes, 2}, {limits.CongestedBytes + 1, 3}, {100000, 4},
		{limits.RecoveredBytes, 5}, {limits.RecoveredBytes, 6}, {limits.CongestedBytes, 7}, {limits.DeadBytes, 8}, {0, 9},
	}
	previous := l.State()
	transitions := 0
	for _, s := range steps {
		tr, ok := l.OnBuffered(s.buffered, at(s.dt))
		if !ok {
			if l.State() != previous {
				t.Fatalf("no transition at %d but the state moved from %s to %s", s.buffered, previous, l.State())
			}
		} else {
			transitions++
			if tr.From == tr.To {
				t.Fatalf("transition %+v from a state to itself", tr)
			}
			if tr.From != previous || tr.To != l.State() {
				t.Fatalf("transition %+v, state before %s, after %s", tr, previous, l.State())
			}
		}
		previous = l.State()
	}
	if transitions != 4 {
		t.Fatalf("%d transitions, want 4 (ok->congested, congested->ok, ok->congested, congested->dead)", transitions)
	}
}

func TestLimitsFromArgument(t *testing.T) {
	small := lifecycle.Limits{
		IdleTimeout: 100 * time.Millisecond, CongestedBytes: 20, RecoveredBytes: 10, DeadBytes: 50, CongestedDead: 30 * time.Millisecond,
	}
	l := lifecycle.NewLife(small, t0)
	wantNoMove(t, "19", l, 19, t0)
	tr, ok := l.OnBuffered(20, t0)
	wantMove(t, "20", tr, ok, lifecycle.OK, lifecycle.Congested)
	wantNoMove(t, "11", l, 11, at(1))
	tr, ok = l.OnBuffered(10, at(2))
	wantMove(t, "10", tr, ok, lifecycle.Congested, lifecycle.OK)
	wantAction(t, "99 ms", l.Heartbeat(at(99), 0), lifecycle.Ping)
	wantAction(t, "100 ms", l.Heartbeat(at(100), 0), lifecycle.IdleClose)
	tr, ok = l.OnBuffered(50, at(101))
	wantMove(t, "50", tr, ok, lifecycle.OK, lifecycle.Dead)
}

// --- Admission ---

func takeN(a *lifecycle.Admission, now time.Time, n int) int {
	granted := 0
	for i := 0; i < n; i++ {
		if a.Take(now) {
			granted++
		}
	}
	return granted
}

func TestAdmissionStartsFull(t *testing.T) {
	a := lifecycle.NewAdmission(100, t0)
	for i := 0; i < 100; i++ {
		if !a.Take(t0) {
			t.Fatalf("token %d refused", i+1)
		}
	}
	if a.Take(t0) {
		t.Fatalf("token 101 in the same instant granted")
	}
	if a.Take(t0) {
		t.Fatalf("still granted after the refusal")
	}
}

func TestAdmissionRefills(t *testing.T) {
	a := lifecycle.NewAdmission(100, t0)
	takeN(a, t0, 100)
	if a.Take(at(1)) {
		t.Fatalf("1 ms at 100/s is a tenth of a token")
	}
	// 10 ms at 100/s is exactly one token.
	if !a.Take(at(10)) {
		t.Fatalf("one token due at 10 ms")
	}
	if a.Take(at(10)) {
		t.Fatalf("a second token at 10 ms")
	}
	if got := takeN(a, at(1010), 101); got != 100 {
		t.Fatalf("a full second later: %d tokens, want 100", got)
	}
}

func TestAdmissionFractionalRefill(t *testing.T) {
	a := lifecycle.NewAdmission(100, t0)
	takeN(a, t0, 100)
	if a.Take(at(5)) {
		t.Fatalf("half a token is not a token")
	}
	if a.Take(at(9)) {
		t.Fatalf("0.9 token is not a token")
	}
	if !a.Take(at(10)) {
		t.Fatalf("one token at 10 ms")
	}
}

func TestAdmissionNoBurstAfterIdle(t *testing.T) {
	a := lifecycle.NewAdmission(10, t0)
	if got := takeN(a, at(3600000), 1000); got != 10 {
		t.Fatalf("after an hour: %d tokens, want the capacity 10", got)
	}
}

func TestAdmissionPartialRefillsAccumulate(t *testing.T) {
	a := lifecycle.NewAdmission(100, t0)
	takeN(a, t0, 100)
	if a.Take(at(5)) {
		t.Fatalf("half a token granted")
	}
	if !a.Take(at(10)) {
		t.Fatalf("the two halves add up to one token")
	}
}

func TestAdmissionLowRate(t *testing.T) {
	a := lifecycle.NewAdmission(1, t0)
	if !a.Take(t0) {
		t.Fatalf("the first token")
	}
	if a.Take(at(999)) {
		t.Fatalf("granted at 999 ms")
	}
	if !a.Take(at(1000)) {
		t.Fatalf("refused at 1000 ms")
	}
	if a.Take(at(1000)) {
		t.Fatalf("a second token at 1000 ms")
	}
	if !a.Take(at(5000)) {
		t.Fatalf("refused after a long idle")
	}
	if a.Take(at(5000)) {
		t.Fatalf("capacity 1: a long idle gives one token, not four")
	}
}

func TestAdmissionRefusalConsumesNothing(t *testing.T) {
	a := lifecycle.NewAdmission(2, t0)
	a.Take(t0)
	a.Take(t0)
	takeN(a, at(100), 50)
	// 100 ms at 2/s is 0.2 token; the refusals must not have eaten it. At 600 ms 1.2 tokens are due.
	if !a.Take(at(600)) {
		t.Fatalf("refused at 600 ms")
	}
	if a.Take(at(600)) {
		t.Fatalf("a second token at 600 ms")
	}
}

// --- ByeFrame ---

func TestByeFrameText(t *testing.T) {
	got := string(lifecycle.ByeFrame(1013, "busy", 2000))
	want := `{"t":"bye","code":1013,"reason":"busy","retryAfterMs":2000}`
	if got != want {
		t.Fatalf("bye %s, want %s", got, want)
	}
}

func TestByeFrameParses(t *testing.T) {
	var frame map[string]any
	raw := lifecycle.ByeFrame(4009, "slow consumer", 0)
	if err := json.Unmarshal(raw, &frame); err != nil {
		t.Fatalf("bye %s is not JSON: %v", raw, err)
	}
	if len(frame) != 4 || frame["t"] != "bye" || frame["code"] != float64(4009) || frame["reason"] != "slow consumer" || frame["retryAfterMs"] != float64(0) {
		t.Fatalf("bye parsed to %v", frame)
	}
	escaped := lifecycle.ByeFrame(4005, `bad "quote" \ slash`, 0)
	if err := json.Unmarshal(escaped, &frame); err != nil {
		t.Fatalf("escaped bye %s is not JSON: %v", escaped, err)
	}
	if frame["reason"] != `bad "quote" \ slash` {
		t.Fatalf("reason %q after escaping", frame["reason"])
	}
	numbers := lifecycle.ByeFrame(1012, "restart", 7500)
	if !strings.Contains(string(numbers), `"code":1012,`) || !strings.HasSuffix(string(numbers), `"retryAfterMs":7500}`) {
		t.Fatalf("numbers are not written as numbers: %s", numbers)
	}
}

// --- DrainDelays ---

func TestDrainDelays(t *testing.T) {
	cases := []struct {
		n      int
		window int64
		want   []int64
	}{
		{0, 10000, []int64{}},
		{1, 10000, []int64{0}},
		{4, 10000, []int64{0, 2500, 5000, 7500}},
		{5, 10000, []int64{0, 2000, 4000, 6000, 8000}},
	}
	for _, c := range cases {
		got := lifecycle.DrainDelays(c.n, c.window)
		if len(got) != len(c.want) {
			t.Fatalf("DrainDelays(%d, %d) = %v, want %v", c.n, c.window, got, c.want)
		}
		for i := range got {
			if got[i] != c.want[i] {
				t.Fatalf("DrainDelays(%d, %d) = %v, want %v", c.n, c.window, got, c.want)
			}
		}
	}
	for _, n := range []int{1, 2, 3, 7, 10, 11, 13, 999, 1000, 1001} {
		d := lifecycle.DrainDelays(n, 10000)
		if len(d) != n || d[0] != 0 || d[n-1] >= 10000 {
			t.Fatalf("n=%d: %d delays, first %d, last %d", n, len(d), d[0], d[n-1])
		}
		for i := 1; i < n; i++ {
			if d[i] < d[i-1] {
				t.Fatalf("n=%d: not monotonic at %d", n, i)
			}
		}
	}
	for _, d := range lifecycle.DrainDelays(50, 10) {
		if d < 0 || d >= 10 {
			t.Fatalf("more sockets than milliseconds: delay %d outside [0, 10)", d)
		}
	}
	for _, c := range []struct{ n, window int64 }{{8, 10000}, {3, 10000}, {7, 1000}} {
		d := lifecycle.DrainDelays(int(c.n), c.window)
		for i := int64(0); i < c.n; i++ {
			exact := float64(i*c.window) / float64(c.n)
			if diff := float64(d[i]) - exact; diff >= 1 || diff <= -1 {
				t.Fatalf("delay %d of %d is %d, want floor of %v", i, c.n, d[i], exact)
			}
		}
	}
}

// --- IsFinal and CodeLabel ---

func TestIsFinal(t *testing.T) {
	for _, code := range []int{4002, 4003, 4004, 4005} {
		if !lifecycle.IsFinal(code) {
			t.Fatalf("%d is final", code)
		}
	}
	for _, code := range []int{1000, 1001, 1006, 1012, 1013, 4001, 4006, 4007, 4008, 4009, 0, 4010} {
		if lifecycle.IsFinal(code) {
			t.Fatalf("%d reconnects", code)
		}
	}
}

func TestCodeLabel(t *testing.T) {
	for _, code := range []int{1000, 1001, 1006, 1012, 1013, 4001, 4002, 4003, 4004, 4005, 4006, 4007, 4008, 4009} {
		if got, want := lifecycle.CodeLabel(code), strconv.Itoa(code); got != want {
			t.Fatalf("CodeLabel(%d) = %q, want %q", code, got, want)
		}
	}
	for _, code := range []int{1002, 1005, 1011, 4000, 4010, 0, -1} {
		if got := lifecycle.CodeLabel(code); got != "other" {
			t.Fatalf("CodeLabel(%d) = %q, want other", code, got)
		}
	}
}

// --- RetryAfter (retryAfterFor of connection.ts, the close code table of protocol 5.8) ---

func TestRetryAfter(t *testing.T) {
	if lifecycle.TooManyRetryAfterMs != 30000 {
		t.Fatalf("TooManyRetryAfterMs %d, want 30000", lifecycle.TooManyRetryAfterMs)
	}
	cases := []struct {
		code   int
		reason string
		want   int64
	}{
		{4002, "user left", 0},
		{4003, "meeting ended", 0},
		{4004, "wrongEngine", 0},
		{4005, "protocol", 0},
		{1013, "busy", 2000},
		{4008, "too many connections", 30000},
		{4008, "", 30000},
		{4008, "superseded", 0},
		{4007, "idle", 0},
		{4009, "slow consumer", 0},
		{4001, "unauthorized", 0},
		{4006, "unavailable", 0},
		{1000, "", 0},
		{1012, "restart", 0},
	}
	for _, c := range cases {
		if got := lifecycle.RetryAfter(c.code, c.reason, 2000); got != c.want {
			t.Fatalf("RetryAfter(%d, %q) = %d, want %d", c.code, c.reason, got, c.want)
		}
	}
	if got := lifecycle.RetryAfter(1013, "busy", 750); got != 750 {
		t.Fatalf("1013 waits the admissionRetryAfterMs given: %d, want 750", got)
	}
}

// --- settings validation (an override typo must not refuse every socket) ---

func defaultLifecycle() config.Lifecycle {
	return config.Lifecycle{
		Enabled: true, IdleTimeoutMs: 60000, CongestedBytes: 262144, RecoveredBytes: 65536, DeadBytes: 8388608,
		CongestedDeadMs: 30000, OutputBudgetBytes: 536870912, AdmissionPerSecond: 100, AdmissionRetryAfterMs: 2000,
		DrainWindowMs: 10000, Reconnect: config.Reconnect{BaseMs: 1000, MaxMs: 30000},
	}
}

func hasProblem(problems []string, text string) bool {
	for _, p := range problems {
		if strings.Contains(p, text) {
			return true
		}
	}
	return false
}

func TestProblems(t *testing.T) {
	if p := lifecycle.Problems(defaultLifecycle()); len(p) != 0 {
		t.Fatalf("the defaults have problems: %v", p)
	}
	cases := []struct {
		name string
		mod  func(*config.Lifecycle)
		want string
	}{
		{"admissionPerSecond 0", func(c *config.Lifecycle) { c.AdmissionPerSecond = 0 }, "admissionPerSecond must be a number >= 1"},
		{"admissionPerSecond negative", func(c *config.Lifecycle) { c.AdmissionPerSecond = -5 }, "admissionPerSecond must be a number >= 1"},
		{"idleTimeoutMs 0", func(c *config.Lifecycle) { c.IdleTimeoutMs = 0 }, "idleTimeoutMs must be a number >= 1"},
		{"congestedDeadMs 0", func(c *config.Lifecycle) { c.CongestedDeadMs = 0 }, "congestedDeadMs must be a number >= 1"},
		{"outputBudgetBytes 0", func(c *config.Lifecycle) { c.OutputBudgetBytes = 0 }, "outputBudgetBytes must be a number >= 1"},
		{"admissionRetryAfterMs negative", func(c *config.Lifecycle) { c.AdmissionRetryAfterMs = -1 }, "admissionRetryAfterMs must be a number >= 0"},
		{"drainWindowMs negative", func(c *config.Lifecycle) { c.DrainWindowMs = -1 }, "drainWindowMs must be a number >= 0"},
		{"recoveredBytes negative", func(c *config.Lifecycle) { c.RecoveredBytes = -1 }, "recoveredBytes must be a number >= 0"},
		{"congestedBytes 0", func(c *config.Lifecycle) { c.CongestedBytes = 0 }, "congestedBytes must be a number >= 1"},
		{"deadBytes 0", func(c *config.Lifecycle) { c.DeadBytes = 0 }, "deadBytes must be a number >= 1"},
		{"reconnect.baseMs 0", func(c *config.Lifecycle) { c.Reconnect.BaseMs = 0 }, "reconnect.baseMs must be a number >= 1"},
		{"reconnect.maxMs 0", func(c *config.Lifecycle) { c.Reconnect.MaxMs = 0 }, "reconnect.maxMs must be a number >= 1"},
		{"recoveredBytes at congestedBytes", func(c *config.Lifecycle) { c.RecoveredBytes = c.CongestedBytes }, "recoveredBytes < congestedBytes < deadBytes is required"},
		{"deadBytes at congestedBytes", func(c *config.Lifecycle) { c.DeadBytes = c.CongestedBytes }, "recoveredBytes < congestedBytes < deadBytes is required"},
		{"reconnect inverted", func(c *config.Lifecycle) { c.Reconnect = config.Reconnect{BaseMs: 5000, MaxMs: 1000} }, "reconnect.baseMs <= reconnect.maxMs is required"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			cfg := defaultLifecycle()
			c.mod(&cfg)
			p := lifecycle.Problems(cfg)
			if !hasProblem(p, c.want) {
				t.Fatalf("problems %v, want one containing %q", p, c.want)
			}
		})
	}
	t.Run("drainWindowMs 0 and admissionRetryAfterMs 0 are allowed", func(t *testing.T) {
		cfg := defaultLifecycle()
		cfg.DrainWindowMs, cfg.AdmissionRetryAfterMs, cfg.RecoveredBytes = 0, 0, 0
		if p := lifecycle.Problems(cfg); len(p) != 0 {
			t.Fatalf("problems %v, want none", p)
		}
	})
}

func TestSettingsFrom(t *testing.T) {
	s, problems := lifecycle.SettingsFrom(defaultLifecycle())
	if len(problems) != 0 {
		t.Fatalf("problems %v for the defaults", problems)
	}
	want := lifecycle.Settings{
		Enabled: true, Limits: limits, OutputBudgetBytes: 536870912, AdmissionPerSecond: 100, AdmissionRetryAfterMs: 2000,
		DrainWindowMs: 10000, ReconnectBaseMs: 1000, ReconnectMaxMs: 30000, IdleTimeoutMs: 60000,
	}
	if s != want {
		t.Fatalf("SettingsFrom(defaults) = %+v, want %+v", s, want)
	}

	bad := defaultLifecycle()
	bad.AdmissionPerSecond = 0
	s, problems = lifecycle.SettingsFrom(bad)
	if s.Enabled {
		t.Fatalf("the life is on with a problem: %v", problems)
	}
	if !hasProblem(problems, "admissionPerSecond") {
		t.Fatalf("problems %v, want the admissionPerSecond one", problems)
	}

	off := defaultLifecycle()
	off.Enabled = false
	if s, _ := lifecycle.SettingsFrom(off); s.Enabled {
		t.Fatalf("enabled false in the config gives an enabled life")
	}
}
