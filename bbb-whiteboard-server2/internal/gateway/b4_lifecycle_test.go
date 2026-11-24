package gateway_test

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/gateway"
	"bbb-whiteboard-server2/internal/lifecycle"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/meeting/meetingtest"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/tick"
)

// The capabilities and the connection life over real sockets (M0M1-SPEC sections 2 and 3, B4B5-SPEC
// section 1 item 1), the wiring of test/connection-wiring.test.ts and the conformance cases 25 and
// 31 to 37: welcome features and hints, capability messages without the grant, hb, ping and pong,
// stats outcomes, liveness by any frame, idle 4007 with its bye, no termination for missed pongs,
// the socket states, bye with retryAfterMs before every server close, admission 1013, superseded
// 4008, drain 1012, the output budget and skipped heartbeats, the legacy census.

const (
	hints      = `,"idleTimeoutMs":60000,"reconnect":{"baseMs":1000,"maxMs":30000}`
	validStats = `{"t":"stats","apply":{"elements":{"counts":[1,0,0,0,0,0,0,0,0,0,0,0],"sum":0.01}},"longtasks":0,"reconnects":0,"previews":{"applied":0,"dropped":0}}`
)

func lifeEnv(t *testing.T, offered []string, gmod func(*gateway.Options)) *b4env {
	t.Helper()
	return newB4Env(t, protocolOf(offered, lifeOn(), tick.Settings{}), gmod, nil)
}

func bye(code int, reason string, retryAfterMs int64) string {
	return fmt.Sprintf(`{"t":"bye","code":%d,"reason":%q,"retryAfterMs":%d}`, code, reason, retryAfterMs)
}

// TestWelcomeFeaturesAndHints: welcome.features is the intersection with protocol.offered in its
// order, absent for a legacy hello, [] for a hello that asked for nothing granted; the hints are
// there with the life on; telemetry carries sampled and intervalS; batch needs the tick.
func TestWelcomeFeaturesAndHints(t *testing.T) {
	writer := meeting.EncodeWelcome("writer", 0, model.Permissions{CanWrite: true})
	viewer := meeting.EncodeWelcome("viewer", 0, model.Permissions{})
	t.Run("life on, telemetry and hb offered, every socket sampled", func(t *testing.T) {
		proto := protocolOf([]string{"telemetry", "hb"}, lifeOn(), tick.Settings{})
		proto.TelemetrySampleRate = 1
		e := newB4Env(t, proto, nil, nil)
		cases := []struct {
			user, features, want string
		}{
			{"writer", `["hb","telemetry"]`, welcomeText(writer, `,"features":["telemetry","hb"]`+hints+`,"telemetry":{"sampled":true,"intervalS":30}`)},
			{"writer", `["hb"]`, welcomeText(writer, `,"features":["hb"]`+hints)},
			{"viewer", `["hb"]`, welcomeText(viewer, `,"features":["hb"]`+hints)},
			{"writer", `[]`, welcomeText(writer, `,"features":[]`+hints)},
			{"writer", `["batch","foo","HB"]`, welcomeText(writer, `,"features":[]`+hints)},
			{"writer", "", welcomeText(writer, hints)},
		}
		for i, c := range cases {
			// One session token per socket: they all stay open (maxConnectionsPerSessionToken 3).
			w := e.dial(c.user, fmt.Sprintf("?sessionToken=t%d", i))
			id := fmt.Sprintf("client-%d", i)
			if c.features == "" {
				w.send(fmt.Sprintf(`{"t":"hello","protocol":1,"clientId":%q}`, id))
			} else {
				w.send(fmt.Sprintf(`{"t":"hello","protocol":1,"clientId":%q,"features":%s}`, id, c.features))
			}
			w.expect(c.want)
		}
	})
	t.Run("life on, telemetry sampled at 0", func(t *testing.T) {
		proto := protocolOf([]string{"telemetry"}, lifeOn(), tick.Settings{})
		proto.TelemetrySampleRate = 0
		e := newB4Env(t, proto, nil, nil)
		w := e.dial("writer", "")
		w.send(`{"t":"hello","protocol":1,"clientId":"c","features":["telemetry"]}`)
		w.expect(welcomeText(writer, `,"features":["telemetry"]`+hints+`,"telemetry":{"sampled":false,"intervalS":30}`))
	})
	t.Run("life off, hb offered: features without hints; a legacy hello gets the v1 welcome", func(t *testing.T) {
		e := newB4Env(t, protocolOf([]string{"hb"}, lifecycle.Settings{}, tick.Settings{}), nil, nil)
		w := e.dial("writer", "")
		w.send(`{"t":"hello","protocol":1,"clientId":"c","features":["hb","telemetry"]}`)
		w.expect(welcomeText(writer, `,"features":["hb"]`))
		l := e.dial("writer", "")
		l.send(`{"t":"hello","protocol":1,"clientId":"d"}`)
		l.expect(string(writer))
	})
	t.Run("life on, nothing offered: the hints alone, features [] for a hello that asked", func(t *testing.T) {
		e := newB4Env(t, protocolOf(nil, lifeOn(), tick.Settings{}), nil, nil)
		w := e.dial("writer", "")
		w.send(`{"t":"hello","protocol":1,"clientId":"c","features":["hb"]}`)
		w.expect(welcomeText(writer, `,"features":[]`+hints))
		l := e.dial("writer", "")
		l.send(`{"t":"hello","protocol":1,"clientId":"d"}`)
		l.expect(welcomeText(writer, hints))
	})
}

// TestFeaturesGrantedCounted: wb_features_granted_total counts each grant by feature.
func TestFeaturesGrantedCounted(t *testing.T) {
	e := lifeEnv(t, []string{"telemetry", "hb"}, nil)
	hbBefore := counterValue(metrics.FeaturesGranted.WithLabelValues("hb"))
	telBefore := counterValue(metrics.FeaturesGranted.WithLabelValues("telemetry"))
	e.dial("writer", "").helloWith(`["hb"]`, "c1")
	e.dial("writer", "").helloWith(`["hb","telemetry"]`, "c2")
	e.dial("writer", "").helloWith("", "c3")
	wantDelta(t, "hb granted", hbBefore, counterValue(metrics.FeaturesGranted.WithLabelValues("hb")), 2)
	wantDelta(t, "telemetry granted", telBefore, counterValue(metrics.FeaturesGranted.WithLabelValues("telemetry")), 1)
}

// TestCapabilityMessagesNeedTheGrant: a message of a capability the socket was not granted is
// unknown-message, even while the server offers it; hb is life and gets no answer.
func TestCapabilityMessagesNeedTheGrant(t *testing.T) {
	e := lifeEnv(t, []string{"telemetry", "hb"}, nil)
	hbOnly := e.dial("writer", "")
	hbOnly.helloWith(`["hb"]`, "a")
	hbOnly.send(`{"t":"ping","id":"1","ts":5}`)
	hbOnly.expect(`{"t":"error","code":"unknown-message","message":"unknown message type ping"}`)
	hbOnly.send(validStats)
	hbOnly.expect(`{"t":"error","code":"unknown-message","message":"unknown message type stats"}`)
	hbOnly.send(`{"t":"hb"}`)
	hbOnly.quiet("hb is not answered")

	telOnly := e.dial("writer", "")
	telOnly.helloWith(`["telemetry"]`, "b")
	telOnly.send(`{"t":"hb"}`)
	telOnly.expect(`{"t":"error","code":"unknown-message","message":"unknown message type hb"}`)
	telOnly.send(`{"t":"ping","id":"1","ts":5}`)
	telOnly.expect(`{"t":"pong","id":"1","ts":5}`)

	legacy := e.dial("writer", "")
	legacy.helloWith("", "c")
	for _, msg := range []string{`{"t":"hb"}`, `{"t":"ping","id":"1","ts":5}`, `{"t":"stats"}`} {
		legacy.send(msg)
		f := legacy.next()
		if f["code"] != "unknown-message" {
			t.Fatalf("legacy socket: %s answered with %v", msg, f)
		}
	}
}

// TestPingPong: a telemetry ping is answered at once with the client's id and ts, at most once per
// second per socket; extra pings are dropped without an answer.
func TestPingPong(t *testing.T) {
	e := lifeEnv(t, []string{"telemetry"}, nil)
	c := e.dial("writer", "")
	c.helloWith(`["telemetry"]`, "")
	c.send(`{"t":"ping","id":"1","ts":5}`)
	c.expect(`{"t":"pong","id":"1","ts":5}`)
	c.send(`{"t":"ping","id":"2","ts":6}`)
	c.quiet("the second ping within a second is dropped")
	e.gclk.Advance(lifecycle.ClientPingInterval)
	c.send(`{"t":"ping","id":3,"ts":1700000000000}`)
	c.expect(`{"t":"pong","id":3,"ts":1700000000000}`)
	// Malformed pings are dropped silently (not unknown-message: the capability is granted).
	e.gclk.Advance(lifecycle.ClientPingInterval)
	c.send(`{"t":"ping"}`)
	c.quiet("a ping without id and ts")
	// Another socket has its own interval.
	d := e.dial("viewer", "")
	d.helloWith(`["telemetry"]`, "")
	d.send(`{"t":"ping","id":"x","ts":1}`)
	d.expect(`{"t":"pong","id":"x","ts":1}`)
}

// TestStatsOutcomes: a sampled socket's valid report is accepted, a second one within intervalS / 2
// is rate-limited, a malformed one is invalid; a socket not sampled reports invalid; nothing is
// answered (wb_client_stats_total counts).
func TestStatsOutcomes(t *testing.T) {
	proto := protocolOf([]string{"telemetry"}, lifeOn(), tick.Settings{})
	proto.TelemetrySampleRate = 1
	e := newB4Env(t, proto, nil, nil)
	accepted := func() float64 { return counterValue(metrics.ClientStats.WithLabelValues("accepted")) }
	limited := func() float64 { return counterValue(metrics.ClientStats.WithLabelValues("rate-limited")) }
	invalid := func() float64 { return counterValue(metrics.ClientStats.WithLabelValues("invalid")) }
	a0, l0, i0 := accepted(), limited(), invalid()

	c := e.dial("writer", "")
	if w := c.helloWith(`["telemetry"]`, ""); w["telemetry"] == nil {
		t.Fatalf("welcome without telemetry: %v", w)
	}
	c.send(validStats)
	c.quiet("stats are not answered")
	wantDelta(t, "accepted", a0, accepted(), 1)
	c.send(validStats)
	c.quiet("stats are not answered")
	wantDelta(t, "rate-limited within intervalS / 2", l0, limited(), 1)
	c.send(`{"t":"stats","apply":{"bogus":{"counts":[],"sum":0}}}`)
	c.quiet("an invalid report is not answered")
	wantDelta(t, "invalid", i0, invalid(), 1)
	e.gclk.Advance(15 * time.Second)
	c.send(validStats)
	c.quiet("stats are not answered")
	wantDelta(t, "accepted after intervalS / 2", a0, accepted(), 2)

	// Not sampled: every report is invalid.
	proto.TelemetrySampleRate = 0
	f := newB4Env(t, proto, nil, nil)
	i1 := invalid()
	d := f.dial("writer", "")
	d.helloWith(`["telemetry"]`, "")
	d.send(validStats)
	d.quiet("stats are not answered")
	wantDelta(t, "invalid when not sampled", i1, invalid(), 1)
}

// TestIdleClose: with the life on a socket is closed with bye 4007 "idle" and close 4007 after
// idleTimeoutMs without any inbound frame, and only then: two missed pongs terminate nothing
// (the V0 rule is not used).
func TestIdleClose(t *testing.T) {
	e := lifeEnv(t, []string{"hb"}, nil)
	c := e.dial("writer", "")
	c.helloWith(`["hb"]`, "")
	c.mu.Lock()
	c.pong = false
	c.mu.Unlock()
	terminated := counterValue(metrics.Heartbeats.WithLabelValues("terminated"))
	byes := counterValue(metrics.ByeSent.WithLabelValues("4007"))
	closes := counterValue(metrics.Closes.WithLabelValues("4007", "server"))
	// 15, 30 and 45 s: pinged, never terminated for the missed pongs.
	for i := 1; i <= 3; i++ {
		e.beat()
		if c.isClosed() {
			t.Fatalf("closed after %d heartbeats without a pong", i)
		}
	}
	if n := c.pingCount(); n != 3 {
		t.Fatalf("%d pings after three heartbeats, want 3", n)
	}
	// 60 s since the hello: idle.
	e.beat()
	c.expect(bye(4007, "idle", 0))
	c.expectClose(4007, "idle")
	wantDelta(t, "heartbeat terminated", terminated, counterValue(metrics.Heartbeats.WithLabelValues("terminated")), 1)
	wantDelta(t, "bye 4007", byes, counterValue(metrics.ByeSent.WithLabelValues("4007")), 1)
	wantDelta(t, "close 4007 by the server", closes, counterValue(metrics.Closes.WithLabelValues("4007", "server")), 1)
}

// TestLifeByAnyFrame: any inbound frame keeps the socket alive past idleTimeoutMs: an hb, a pong,
// an invalid JSON text, an unknown message.
func TestLifeByAnyFrame(t *testing.T) {
	cases := []struct {
		name string
		msg  string
		pong bool
	}{
		{"hb", `{"t":"hb"}`, false},
		{"pong", "", true},
		{"invalid JSON", `{`, false},
		{"unknown message", `{"t":"bogus"}`, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := lifeEnv(t, []string{"hb"}, nil)
			s := e.dial("writer", "")
			s.helloWith(`["hb"]`, "")
			s.mu.Lock()
			s.pong = c.pong
			s.mu.Unlock()
			for i := 1; i <= 6; i++ {
				if c.msg != "" {
					s.send(c.msg)
					if c.msg == `{` {
						s.expect(`{"t":"error","code":"protocol","message":"invalid JSON"}`)
					} else if c.name == "unknown message" {
						s.expect(`{"t":"error","code":"unknown-message","message":"unknown message type bogus"}`)
					}
				}
				e.beat()
			}
			if s.isClosed() {
				t.Fatalf("closed after 90 s with a %s every 15 s", c.name)
			}
			s.quiet("still served, no bye")
		})
	}
}

// TestSocketStates: the queue state follows the bytes queued with hysteresis, counted in
// wb_socket_state_transitions_total; a queue at deadBytes closes the socket with bye 4009 "slow
// consumer" at once (wb_slow_consumer_closes_total). The limits are small so that one page answer
// (its estimated bytes, counted until it is written) crosses them.
func TestSocketStates(t *testing.T) {
	life := lifeOn()
	life.Limits.CongestedBytes, life.Limits.RecoveredBytes, life.Limits.DeadBytes = 4096, 1024, 16384
	proto := protocolOf([]string{"hb"}, life, tick.Settings{})
	e := newB4Env(t, proto, nil, nil)
	// Both pages are in the store before the meeting loads (its directory is read once): page1
	// with 30 elements, page2 with 100.
	const page2 = "slide-1/2"
	rows := func(n int, pageID, prefix string, first int64) []model.Stored {
		out := make([]model.Stored, n)
		for i := range out {
			id := fmt.Sprintf("%s%d", prefix, i)
			out[i] = storedRect(id, pageID, "writer", first+int64(i), fmt.Sprintf("a0%d", i), false)
		}
		return out
	}
	e.st.Seed(mID, 130, append(rows(30, page1, "e", 1), rows(100, page2, "f", 31)...)...)
	toCongested := func() float64 { return counterValue(metrics.StateTransitions.WithLabelValues("ok", "congested")) }
	toOK := func() float64 { return counterValue(metrics.StateTransitions.WithLabelValues("congested", "ok")) }
	byBytes := func() float64 {
		return counterValue(metrics.ConnStateTransitions.WithLabelValues("ok", "congested", "bytes")) +
			counterValue(metrics.ConnStateTransitions.WithLabelValues("congested", "ok", "bytes"))
	}
	slow := counterValue(metrics.SlowConsumers)

	// 30 elements: 30 x 256 + 64 bytes estimated, over congestedBytes and under deadBytes.
	c0, o0, b0 := toCongested(), toOK(), byBytes()
	c := e.dial("writer", "")
	c.helloWith(`["hb"]`, "")
	c.subscribe(page1)
	c.quiet("still served")
	wantDelta(t, "ok -> congested", c0, toCongested(), 1)
	wantDelta(t, "congested -> ok once written", o0, toOK(), 1)
	wantDelta(t, "conn state transitions by bytes", b0, byBytes(), 2)
	if c.isClosed() {
		t.Fatalf("a congested socket was closed")
	}

	// 100 elements: 100 x 256 + 64 bytes estimated, over deadBytes: dead on the enqueue.
	d := e.dial("viewer", "")
	d.helloWith(`["hb"]`, "")
	d.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q}`, page2))
	for {
		m := d.nextRaw()
		if strings.HasPrefix(string(m), `{"t":"bye"`) {
			if string(m) != bye(4009, "slow consumer", 0) {
				t.Fatalf("bye %s", m)
			}
			break
		}
	}
	d.expectClose(4009, "slow consumer")
	wantDelta(t, "slow consumer closes", slow, counterValue(metrics.SlowConsumers), 1)
}

// TestByeBeforeServerClose: every server close is announced by a bye with the retryAfterMs of the
// close code table, before the close frame: 4005 (final: 0), 4008 too many connections (30000),
// 4002 user left (final: 0), 4003 meeting ended (final: 0). wb_bye_sent_total counts by code.
func TestByeBeforeServerClose(t *testing.T) {
	e := lifeEnv(t, []string{"hb"}, func(o *gateway.Options) { o.MaxConnectionsPerSessionToken = 1 })
	byes := func(code string) float64 { return counterValue(metrics.ByeSent.WithLabelValues(code)) }
	b4005, b4008, b4002, b4003 := byes("4005"), byes("4008"), byes("4002"), byes("4003")

	p := e.dial("writer", "")
	p.send(`{"t":"hello","protocol":2,"clientId":"c"}`)
	p.expect(`{"t":"error","code":"protocol","message":"protocol 1 required"}`)
	p.expect(bye(4005, "protocol", 0))
	p.expectClose(4005, "protocol")

	a := e.dial("writer2", "?sessionToken=tok")
	a.helloWith("", "")
	b := e.dial("viewer", "?sessionToken=tok")
	b.expect(bye(4008, "too many connections", lifecycle.TooManyRetryAfterMs))
	b.expectClose(4008, "too many connections")

	m := e.dial("mod", "")
	m.helloWith("", "")
	e.route(akka.UserLeft, map[string]any{"intId": "mod"})
	m.expect(bye(4002, "user left", 0))
	m.expectClose(4002, "user left")

	e.route(akka.MeetingDestroyed, map[string]any{})
	a.expect(bye(4003, "meeting ended", 0))
	a.expectClose(4003, "meeting ended")

	wantDelta(t, "bye 4005", b4005, byes("4005"), 1)
	wantDelta(t, "bye 4008", b4008, byes("4008"), 1)
	wantDelta(t, "bye 4002", b4002, byes("4002"), 1)
	wantDelta(t, "bye 4003", b4003, byes("4003"), 1)
}

// TestNoByeWithTheLifeOff: with lifecycle.enabled false a server close carries no bye (V0).
func TestNoByeWithTheLifeOff(t *testing.T) {
	e := newB4Env(t, protocolOf([]string{"hb"}, lifecycle.Settings{}, tick.Settings{}), nil, nil)
	p := e.dial("writer", "")
	p.send(`{"t":"hello","protocol":2,"clientId":"c"}`)
	p.expect(`{"t":"error","code":"protocol","message":"protocol 1 required"}`)
	p.expectClose(4005, "protocol")
	if got := p.unread(); len(got) != 0 {
		t.Fatalf("frames after the error with the life off: %s", joinBytes(got))
	}
}

// TestClientCloseStaysTheClients: a close the client sends first gets no bye and is counted as the
// client's.
func TestClientCloseStaysTheClients(t *testing.T) {
	e := lifeEnv(t, []string{"hb"}, nil)
	byClient := counterValue(metrics.Closes.WithLabelValues("1000", "client"))
	c := e.dial("writer", "")
	c.helloWith(`["hb"]`, "")
	// The server answers the client's close frame with its code and reason (TestCloseEcho), no bye.
	c.closeFrom(1000, "done")
	c.expectClose(1000, "done")
	if got := c.unread(); len(got) != 0 {
		t.Fatalf("frames after the client's close: %s", joinBytes(got))
	}
	e.waitGone(0)
	wantDelta(t, "close 1000 by the client", byClient, counterValue(metrics.Closes.WithLabelValues("1000", "client")), 1)
}

// TestAdmission: past admissionPerSecond new sockets in one second the socket is accepted, gets
// bye 1013 "busy" with admissionRetryAfterMs and close 1013; a second later sockets are admitted
// again. wb_upgrade_total{result} counts accepted and busy.
func TestAdmission(t *testing.T) {
	life := lifeOn()
	life.AdmissionPerSecond = 2
	e := newB4Env(t, protocolOf([]string{"hb"}, life, tick.Settings{}), nil, nil)
	accepted := counterValue(metrics.Upgrades.WithLabelValues("accepted"))
	busy := counterValue(metrics.Upgrades.WithLabelValues("busy"))
	rejected := counterValue(metrics.AdmissionRejected.WithLabelValues("global", "rate"))

	a := e.dial("writer", "")
	b := e.dial("writer2", "")
	a.helloWith("", "")
	b.helloWith("", "")
	c := e.dial("viewer", "")
	c.expect(bye(1013, "busy", 2000))
	c.expectClose(1013, "busy")
	wantDelta(t, "upgrades busy", busy, counterValue(metrics.Upgrades.WithLabelValues("busy")), 1)
	wantDelta(t, "admission rejected", rejected, counterValue(metrics.AdmissionRejected.WithLabelValues("global", "rate")), 1)
	e.gclk.Advance(time.Second)
	d := e.dial("mod", "")
	d.helloWith("", "")
	wantDelta(t, "upgrades accepted", accepted, counterValue(metrics.Upgrades.WithLabelValues("accepted")), 3)
	// The identity rules still answer 401 before admission.
	resp, _ := e.rawUpgrade(gateway.Path, nil, true)
	if resp.StatusCode != 401 {
		t.Fatalf("no identity: %d, want 401", resp.StatusCode)
	}
}

// TestSuperseded: a hello whose clientId another open socket of the same user holds closes that
// socket with bye 4008 "superseded" (retryAfterMs 0) and close 4008; the new socket works. Another
// clientId, or another user, supersedes nothing.
func TestSuperseded(t *testing.T) {
	e := lifeEnv(t, []string{"hb"}, nil)
	superseded := counterValue(metrics.Superseded.WithLabelValues("4008"))
	a := e.dial("writer", "")
	a.helloWith("", "same")
	a.subscribe(page1)
	other := e.dial("writer", "")
	other.helloWith("", "different")
	a.quiet("another clientId supersedes nothing")
	viewer := e.dial("viewer", "")
	viewer.helloWith("", "same")
	a.quiet("another user with the same clientId supersedes nothing")

	b := e.dial("writer", "")
	b.helloWith("", "same")
	a.expect(bye(4008, "superseded", 0))
	a.expectClose(4008, "superseded")
	b.subscribe(page1)
	other.quiet("the other socket of the user stays")
	viewer.quiet("the viewer stays")
	wantDelta(t, "superseded 4008", superseded, counterValue(metrics.Superseded.WithLabelValues("4008")), 1)
	e.waitGone(3)
}

// TestDrain: Shutdown with the life on gives every socket bye 1012 "restart" with the retryAfterMs
// of drainDelays(n, drainWindowMs), each delay once, then close 1012.
func TestDrain(t *testing.T) {
	life := lifeOn()
	life.DrainWindowMs = 10000
	e := newB4Env(t, protocolOf([]string{"hb"}, life, tick.Settings{}), nil, nil)
	users := []string{"writer", "writer2", "viewer", "mod"}
	clients := make([]*wsClient, len(users))
	for i, u := range users {
		clients[i] = e.dial(u, "")
		clients[i].helloWith("", "")
	}
	if err := e.srv.Shutdown(e.ctx, meeting.CloseRestart, "restart"); err != nil {
		t.Fatalf("Shutdown: %v", err)
	}
	seen := map[int64]int{}
	for _, c := range clients {
		f := c.next()
		if f["t"] != "bye" || f["code"] != json.Number("1012") || f["reason"] != "restart" {
			t.Fatalf("%s: %v, want bye 1012 restart", c.user, f)
		}
		delay, ok := numberOf(f["retryAfterMs"])
		if !ok {
			t.Fatalf("%s: retryAfterMs %v", c.user, f["retryAfterMs"])
		}
		seen[delay]++
		c.expectClose(1012, "restart")
	}
	for _, want := range lifecycle.DrainDelays(len(users), 10000) {
		if seen[want] != 1 {
			t.Fatalf("delay %d given %d times; delays %v", want, seen[want], seen)
		}
	}
}

// TestOutputBudgetAndSkippedHeartbeat: a socket whose client does not read keeps its queue; at the
// heartbeat it is neither pinged nor charged (skipped_backlog), and when the queues of all sockets
// exceed outputBudgetBytes the longest congested one is closed with 4009 (wb_close_total{4009,
// server}); a healthy socket of the same meeting is untouched.
func TestOutputBudgetAndSkippedHeartbeat(t *testing.T) {
	life := lifeOn()
	life.Limits.CongestedBytes, life.Limits.RecoveredBytes, life.Limits.DeadBytes = 4096, 1024, 1<<30
	life.OutputBudgetBytes = 8192
	e := newB4Env(t, protocolOf([]string{"hb"}, life, tick.Settings{}), nil, nil)
	// 60 elements of 250 KB: 15 MB on the wire, far past what the kernel buffers for a reader that
	// stopped; 60 x 256 + 64 bytes estimated while queued, over congestedBytes and the budget.
	pad := strings.Repeat("x", 250*1024)
	rows := make([]model.Stored, 60)
	for i := range rows {
		id := fmt.Sprintf("big%d", i)
		rows[i] = storedRect(id, page1, "writer", int64(i+1), fmt.Sprintf("a0%d", i), false)
		rows[i].Element["pad"] = pad
	}
	e.st.Seed(mID, 60, rows...)
	skipped := counterValue(metrics.Heartbeats.WithLabelValues("skipped_backlog"))
	closed := counterValue(metrics.CloseTotal.WithLabelValues("4009", "server"))

	healthy := e.dial("mod", "")
	healthy.helloWith(`["hb"]`, "")
	stalled := e.dialStalled("writer")
	stalled.send(`{"t":"hello","protocol":1,"clientId":"stalled","features":["hb"]}`)
	if w := stalled.readText(); !strings.HasPrefix(w, `{"t":"welcome"`) {
		t.Fatalf("stalled: %s", w)
	}
	stalled.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q}`, page1))
	// The heartbeat must see the answer queued: wait until the stalled socket's queue holds it, over
	// the budget (a few bytes of the welcome may still count until its write returns), and the
	// socket congested (the state follows the queue right after it grew, at the clock's time then).
	meetingtest.Eventually(t, "the page answer queued", func() bool {
		return e.srv.MaxQueued() > life.OutputBudgetBytes && e.srv.States()["congested"] == 1
	})
	// The page answer is queued and the writer blocks on the socket. One heartbeat: the stalled
	// socket is skipped, then closed for the budget (the budget runs after the round's heartbeats).
	e.beat()
	meetingtest.Eventually(t, "the heartbeat round's budget", func() bool {
		return counterValue(metrics.CloseTotal.WithLabelValues("4009", "server")) > closed
	})
	wantDelta(t, "skipped_backlog", skipped, counterValue(metrics.Heartbeats.WithLabelValues("skipped_backlog")), 1)
	wantDelta(t, "closed for the output budget", closed, counterValue(metrics.CloseTotal.WithLabelValues("4009", "server")), 1)
	if _, frame := stalled.ended(); frame {
		// A close frame may or may not get through behind the blocked write; either way it ended.
		t.Log("the stalled socket got its close frame")
	}
	e.waitGone(1)
	healthy.quiet("the healthy socket is untouched")
	if healthy.isClosed() {
		t.Fatalf("the healthy socket was closed")
	}
}

// TestLegacyCensus: wb_legacy_sockets counts the open sockets whose hello had no features, whatever
// is offered and with the life off too.
func TestLegacyCensus(t *testing.T) {
	e := newB4Env(t, protocolOf(nil, lifecycle.Settings{}, tick.Settings{}), nil, nil)
	asking := e.dial("writer", "")
	asking.helloWith(`["telemetry"]`, "")
	legacy := e.dial("viewer", "")
	legacy.helloWith("", "")
	e.waitGone(2)
	if c := e.srv.Census(); c.Open != 2 || c.Legacy != 1 {
		t.Fatalf("census %+v, want 2 open, 1 legacy", c)
	}
	legacy.closeFrom(1000, "")
	e.waitGone(1)
	if c := e.srv.Census(); c.Open != 1 || c.Legacy != 0 {
		t.Fatalf("census %+v after the legacy socket left, want 1 open, 0 legacy", c)
	}
}

// closeFrom sends the client's close frame.
func (c *wsClient) closeFrom(code int, reason string) {
	c.t.Helper()
	if err := c.write(wsCloseFrame(code, reason)); err != nil {
		c.t.Fatalf("%s: close: %v", c.user, err)
	}
}

// waitGone waits until n sockets are open.
func (e *b4env) waitGone(n int) {
	e.t.Helper()
	waitConnections(e.t, e.env, n)
}
