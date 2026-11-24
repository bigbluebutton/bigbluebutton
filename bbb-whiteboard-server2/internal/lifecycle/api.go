// Package lifecycle is the connection life of the output protocol and the capability negotiation
// (M0M1-SPEC sections 2 and 3; src/ws/lifecycle.ts, src/ws/features.ts, the StatsGate of
// src/client-stats.ts, retryAfterFor of src/ws/connection.ts). Pure: the clock is passed in, nothing
// here touches a socket, a metric or the config at run time, so every rule is unit tested alone.
//
// The gateway owns one Life per connection (lifecycle.enabled), one Admission for the upgrades, and
// calls ByeFrame before every server close; the meeting actor calls GrantFeatures through the
// gateway's hello (see INTERFACES.md).
package lifecycle

import (
	"slices"
	"strconv"
	"time"

	"bbb-whiteboard-server2/internal/config"
	"bbb-whiteboard-server2/internal/model"
)

// State is the queue state of one socket; its text is the metric label value.
type State string

// The socket states (M0M1-SPEC section 3).
const (
	OK        State = "ok"
	Congested State = "congested"
	Dead      State = "dead"
)

// Limits are the thresholds of SocketLife (LifeLimits of lifecycle.ts). Byte counts compare with the
// connection's queued bytes (what Node calls bufferedAmount).
type Limits struct {
	IdleTimeout    time.Duration
	CongestedBytes int64
	RecoveredBytes int64
	DeadBytes      int64
	CongestedDead  time.Duration
}

// HeartbeatAction is what one heartbeat decides; its text is the Node value.
type HeartbeatAction string

// The heartbeat outcomes, in the order Heartbeat checks them.
const (
	DeadClose   HeartbeatAction = "dead_close"
	SkipBacklog HeartbeatAction = "skip_backlog"
	IdleClose   HeartbeatAction = "idle_close"
	Ping        HeartbeatAction = "ping"
)

// Transition is a state change caused by OnBuffered or Heartbeat.
type Transition struct {
	From, To State
}

// Life is SocketLife: when the socket last said anything, the ping in flight, its queue state. Not
// safe for concurrent use; the gateway guards it with the connection's mutex.
type Life struct {
	limits      Limits
	state       State
	inboundAt   time.Time
	congestedAt time.Time
	pingAt      time.Time
	pinged      bool
}

// NewLife starts in state ok with the last inbound at now and no ping outstanding.
func NewLife(l Limits, now time.Time) *Life { return &Life{limits: l, state: OK, inboundAt: now} }

// State is the current state.
func (l *Life) State() State { return l.state }

// LastInboundAt is the time of the last inbound frame (or of NewLife).
func (l *Life) LastInboundAt() time.Time { return l.inboundAt }

// CongestedSince is when the socket became congested; false when it is not congested.
func (l *Life) CongestedSince() (time.Time, bool) {
	if l.state != Congested {
		return time.Time{}, false
	}
	return l.congestedAt, true
}

// OnInbound records any frame from the client, valid or not, and a pong.
func (l *Life) OnInbound(now time.Time) { l.inboundAt = now }

// OnPong records a pong (it also counts as inbound): the round trip since the outstanding ping, and
// true; false when no ping was outstanding (the ping is then cleared either way).
func (l *Life) OnPong(now time.Time) (time.Duration, bool) {
	l.OnInbound(now)
	if !l.pinged {
		return 0, false
	}
	l.pinged = false
	return now.Sub(l.pingAt), true
}

// Heartbeat is one heartbeat, the rules in this order: dead, or congested for at least
// CongestedDead (the state becomes dead): DeadClose; buffered > 0: SkipBacklog (no ping, nothing
// charged); now - LastInboundAt >= IdleTimeout: IdleClose; otherwise Ping (the ping time is recorded
// for OnPong).
func (l *Life) Heartbeat(now time.Time, buffered int64) HeartbeatAction {
	if l.state == Dead {
		return DeadClose
	}
	if l.state == Congested && now.Sub(l.congestedAt) >= l.limits.CongestedDead {
		l.state = Dead
		return DeadClose
	}
	if buffered > 0 {
		return SkipBacklog
	}
	if now.Sub(l.inboundAt) >= l.limits.IdleTimeout {
		return IdleClose
	}
	l.pingAt, l.pinged = now, true
	return Ping
}

// OnBuffered is called after a write and when the queue drains: ok to congested at >= CongestedBytes,
// congested to ok at <= RecoveredBytes, any to dead at >= DeadBytes or when congested for at least
// CongestedDead. Dead is final (no transition from it). False when nothing changed.
func (l *Life) OnBuffered(buffered int64, now time.Time) (Transition, bool) {
	from := l.state
	if from == Dead {
		return Transition{}, false
	}
	if buffered >= l.limits.DeadBytes || (from == Congested && now.Sub(l.congestedAt) >= l.limits.CongestedDead) {
		l.state = Dead
		return Transition{From: from, To: Dead}, true
	}
	if from == OK {
		if buffered < l.limits.CongestedBytes {
			return Transition{}, false
		}
		l.state, l.congestedAt = Congested, now
		return Transition{From: OK, To: Congested}, true
	}
	if buffered > l.limits.RecoveredBytes {
		return Transition{}, false
	}
	l.state, l.congestedAt = OK, time.Time{}
	return Transition{From: Congested, To: OK}, true
}

// Admission is AdmissionLimiter: a token bucket of new sockets, capacity perSecond, refilled at
// perSecond per second, kept in thousandths of a token over whole milliseconds (now.UnixMilli) so
// partial refills add up exactly as in Node. Not safe for concurrent use.
type Admission struct {
	perSecond   int64
	milliTokens int64
	at          int64
}

// NewAdmission is a full bucket at now.
func NewAdmission(perSecond int, now time.Time) *Admission {
	return &Admission{perSecond: int64(perSecond), milliTokens: int64(perSecond) * 1000, at: now.UnixMilli()}
}

// Take refills to now and takes one token; false when less than one token is left.
func (a *Admission) Take(now time.Time) bool {
	if ms := now.UnixMilli(); ms > a.at {
		a.milliTokens = min(a.perSecond*1000, a.milliTokens+(ms-a.at)*a.perSecond)
		a.at = ms
	}
	if a.milliTokens < 1000 {
		return false
	}
	a.milliTokens -= 1000
	return true
}

// ByeFrame is {"t":"bye","code":C,"reason":R,"retryAfterMs":N} (JSON.stringify order and escaping).
func ByeFrame(code int, reason string, retryAfterMs int64) []byte {
	b := append(make([]byte, 0, 64+len(reason)), `{"t":"bye","code":`...)
	b = strconv.AppendInt(b, int64(code), 10)
	b = append(b, `,"reason":`...)
	b = model.AppendJSON(b, reason)
	b = append(b, `,"retryAfterMs":`...)
	b = strconv.AppendInt(b, retryAfterMs, 10)
	return append(b, '}')
}

// DrainDelays are the retryAfterMs of the n sockets of a drain: floor(i * windowMs / n), i = 0..n-1.
func DrainDelays(n int, windowMs int64) []int64 {
	out := make([]int64, n)
	for i := range out {
		out[i] = int64(i) * windowMs / int64(n)
	}
	return out
}

// IsFinal reports the codes after which the client must not reconnect (FINAL_CODES: 4002, 4003,
// 4004, 4005); their bye says retryAfterMs 0.
func IsFinal(code int) bool { return code >= 4002 && code <= 4005 }

// CodeLabel is the metric label of a close code: the code as text for 1000, 1001, 1006, 1012, 1013
// and 4001 to 4009, otherwise "other".
func CodeLabel(code int) string {
	switch {
	case code == 1000, code == 1001, code == 1006, code == 1012, code == 1013, code >= 4001 && code <= 4009:
		return strconv.Itoa(code)
	}
	return "other"
}

// TooManyRetryAfterMs is the wait asked of a socket refused with 4008 for too many connections.
const TooManyRetryAfterMs = 30000

// RetryAfter is retryAfterFor of connection.ts: 0 for a final code, admissionRetryAfterMs for 1013,
// TooManyRetryAfterMs for 4008 unless the reason is "superseded", otherwise 0. A drain passes its own
// delay instead.
func RetryAfter(code int, reason string, admissionRetryAfterMs int64) int64 {
	switch {
	case IsFinal(code):
		return 0
	case code == 1013:
		return admissionRetryAfterMs
	case code == 4008 && reason != "superseded":
		return TooManyRetryAfterMs
	}
	return 0
}

// Settings are the lifecycle section as the gateway uses it.
type Settings struct {
	Enabled               bool
	Limits                Limits
	OutputBudgetBytes     int64
	AdmissionPerSecond    int
	AdmissionRetryAfterMs int64
	DrainWindowMs         int64
	ReconnectBaseMs       int64
	ReconnectMaxMs        int64
	// IdleTimeoutMs is Limits.IdleTimeout in ms, as the welcome hint writes it.
	IdleTimeoutMs int64
}

// SettingsFrom reads config.Lifecycle. When Enabled and Problems is not empty, Enabled is false
// (the connection life stays off, as server.ts does) and the problems are returned for the log.
func SettingsFrom(c config.Lifecycle) (Settings, []string) {
	ms := func(v int) time.Duration { return time.Duration(v) * time.Millisecond }
	s := Settings{
		Enabled: c.Enabled,
		Limits: Limits{
			IdleTimeout: ms(c.IdleTimeoutMs), CongestedBytes: int64(c.CongestedBytes), RecoveredBytes: int64(c.RecoveredBytes),
			DeadBytes: int64(c.DeadBytes), CongestedDead: ms(c.CongestedDeadMs),
		},
		OutputBudgetBytes: int64(c.OutputBudgetBytes), AdmissionPerSecond: c.AdmissionPerSecond,
		AdmissionRetryAfterMs: int64(c.AdmissionRetryAfterMs), DrainWindowMs: int64(c.DrainWindowMs),
		ReconnectBaseMs: int64(c.Reconnect.BaseMs), ReconnectMaxMs: int64(c.Reconnect.MaxMs), IdleTimeoutMs: int64(c.IdleTimeoutMs),
	}
	if !c.Enabled {
		return s, nil
	}
	problems := Problems(c)
	if len(problems) > 0 {
		s.Enabled = false
	}
	return s, problems
}

// Problems is lifecycleProblems of lifecycle.ts with the same texts ("admissionPerSecond must be a
// number >= 1", "recoveredBytes < congestedBytes < deadBytes is required", ...), empty when the
// settings are usable.
func Problems(c config.Lifecycle) []string {
	var problems []string
	atLeast := func(name string, v, least int) {
		if v < least {
			problems = append(problems, name+" must be a number >= "+strconv.Itoa(least))
		}
	}
	atLeast("admissionPerSecond", c.AdmissionPerSecond, 1)
	atLeast("idleTimeoutMs", c.IdleTimeoutMs, 1)
	atLeast("congestedDeadMs", c.CongestedDeadMs, 1)
	atLeast("outputBudgetBytes", c.OutputBudgetBytes, 1)
	atLeast("admissionRetryAfterMs", c.AdmissionRetryAfterMs, 0)
	atLeast("drainWindowMs", c.DrainWindowMs, 0)
	atLeast("recoveredBytes", c.RecoveredBytes, 0)
	atLeast("congestedBytes", c.CongestedBytes, 1)
	atLeast("deadBytes", c.DeadBytes, 1)
	atLeast("reconnect.baseMs", c.Reconnect.BaseMs, 1)
	atLeast("reconnect.maxMs", c.Reconnect.MaxMs, 1)
	if !(c.RecoveredBytes < c.CongestedBytes && c.CongestedBytes < c.DeadBytes) {
		problems = append(problems, "recoveredBytes < congestedBytes < deadBytes is required")
	}
	if c.Reconnect.BaseMs > c.Reconnect.MaxMs {
		problems = append(problems, "reconnect.baseMs <= reconnect.maxMs is required")
	}
	return problems
}

// Offer is the part of protocol.offered this server can grant now (onHello of connection.ts): batch,
// preview-delta, view and deflate need the tick; view needs the tiers; deflate needs compress.mode
// shared. Order and duplicates of offered are kept (GrantFeatures removes duplicates).
func Offer(offered []string, tick, tiers, sharedCompression bool) []string {
	out := make([]string, 0, len(offered))
	for _, f := range offered {
		switch {
		case !tick && (f == "batch" || f == "preview-delta" || f == "view" || f == "deflate"):
		case !tiers && f == "view":
		case !sharedCompression && f == "deflate":
		default:
			out = append(out, f)
		}
	}
	return out
}

// GrantFeatures is grantFeatures of features.ts: the entries of offered the client asked for, in the
// order of offered, once each. nil when hasFeatures is false (a legacy client: its welcome has no
// features); otherwise a non-nil slice, empty when nothing matched. The caller negotiates only when
// Offer is not empty or the connection life is on (M0M1-SPEC section 2), else passes hasFeatures false.
func GrantFeatures(asked []string, hasFeatures bool, offered []string) []string {
	if !hasFeatures {
		return nil
	}
	out := []string{}
	for i, f := range offered {
		if slices.Contains(offered[:i], f) || !slices.Contains(asked, f) {
			continue
		}
		out = append(out, f)
	}
	return out
}

// ClientPingInterval: a telemetry ping is answered at most this often per socket; extra pings are
// dropped.
const ClientPingInterval = time.Second

// StatsGate is StatsGate of client-stats.ts: at most one stats report per intervalS / 2 per socket,
// counted from the last accepted one. Not safe for concurrent use.
type StatsGate struct {
	intervalS int
	last      time.Time
	any       bool
}

// NewStatsGate allows the first report at any time.
func NewStatsGate(intervalS int) *StatsGate { return &StatsGate{intervalS: intervalS} }

// Allow accepts a report at now (and records it) or refuses it.
func (g *StatsGate) Allow(now time.Time) bool {
	if g.any && now.Sub(g.last) < time.Duration(g.intervalS)*time.Second/2 {
		return false
	}
	g.last, g.any = now, true
	return true
}
