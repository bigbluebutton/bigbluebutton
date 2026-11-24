package gateway_test

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/gobwas/ws"
	"github.com/prometheus/client_golang/prometheus"
	dto "github.com/prometheus/client_model/go"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/gateway"
	"bbb-whiteboard-server2/internal/lifecycle"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/meeting/meetingtest"
	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/tick"
)

// Helpers of the B4 tests (the output protocol over real sockets): the protocol options of the
// Node defaults, a tick driven by the meetings' fake clock, hellos with features, envelopes
// flattened into their v1 parts, the I1 checker of test/tick-fanout.test.ts and counter deltas.

const tickMs = 50

// lifeOn is the lifecycle section of config/default.yml with enabled true.
func lifeOn() lifecycle.Settings {
	return lifecycle.Settings{
		Enabled: true,
		Limits: lifecycle.Limits{
			IdleTimeout: 60 * time.Second, CongestedBytes: 262144, RecoveredBytes: 65536, DeadBytes: 8388608, CongestedDead: 30 * time.Second,
		},
		OutputBudgetBytes: 536870912, AdmissionPerSecond: 100, AdmissionRetryAfterMs: 2000, DrainWindowMs: 10000,
		ReconnectBaseMs: 1000, ReconnectMaxMs: 30000, IdleTimeoutMs: 60000,
	}
}

// tickOn is the tick section of config/default.yml with enabled true.
func tickOn() tick.Settings {
	return tick.Settings{Enabled: true, MinMs: tickMs, MaxMs: 250, TargetLoad: 0.5, InitialFrameUs: 60, SliceSockets: 100}
}

// protocolOf is the protocol section: what is offered, with the given life and tick.
func protocolOf(offered []string, life lifecycle.Settings, tk tick.Settings) meeting.ProtocolOptions {
	return meeting.ProtocolOptions{Offered: offered, TelemetrySampleRate: 0.1, TelemetryIntervalS: 30, Lifecycle: life, Tick: tk}
}

// b4env is an env with the protocol options set on both the gateway and the registry.
type b4env struct {
	*env
	proto meeting.ProtocolOptions
	// tickWaiters is how many timers the meetings' clock had armed once the tick loop started.
	tickWaiters int
}

func newB4Env(t *testing.T, proto meeting.ProtocolOptions, gmod func(*gateway.Options), mmod func(*meeting.Options)) *b4env {
	t.Helper()
	e := &b4env{proto: proto}
	e.env = newEnv(t, func(o *gateway.Options) {
		o.Protocol = proto
		if gmod != nil {
			gmod(o)
		}
	}, func(o *meeting.Options) {
		o.Protocol = proto
		if mmod != nil {
			mmod(o)
		}
	})
	if proto.Tick.Enabled {
		meetingtest.Eventually(t, "the tick timer", func() bool { return e.mclk.Waiters() > 0 })
		time.Sleep(meetingtest.Quiet)
		e.tickWaiters = e.mclk.Waiters()
	}
	return e
}

// tick moves the meetings' clock by one tick (the registry's tick loop fires once).
func (e *b4env) tick() {
	e.t.Helper()
	meetingtest.Eventually(e.t, "the tick timer armed", func() bool { return e.mclk.Waiters() >= e.tickWaiters })
	e.mclk.Advance(tickMs * time.Millisecond)
	// The loop reads its timer on its own goroutine; give it the chance before the next Advance.
	time.Sleep(10 * time.Millisecond)
}

// flush is the group commit: the actor's writes so far are persisted and released. The barrier
// makes sure the actor handled everything c sent before (the write is queued on the actor).
func (e *b4env) flush(c *wsClient) {
	e.t.Helper()
	c.quiet("before the flush")
	e.st.PersistAll()
}

// flushKeep is flush for a socket that may still hold the output of an earlier tick: the frames
// that came before the barrier are returned instead of failing.
func (e *b4env) flushKeep(c *wsClient) [][]byte {
	e.t.Helper()
	before := c.sync()
	e.st.PersistAll()
	return before
}

// beat advances the gateway clock by one heartbeat.
func (e *b4env) beat() {
	e.t.Helper()
	meetingtest.Eventually(e.t, "the heartbeat ticker", func() bool { return e.gclk.Waiters() > 0 })
	e.gclk.Advance(e.gopts.HeartbeatInterval)
	time.Sleep(10 * time.Millisecond)
}

// helloWith sends a hello with features (a JSON array text, "" for a legacy hello) and clientID
// ("" for the default) and returns the welcome.
func (c *wsClient) helloWith(features, clientID string) map[string]any {
	c.t.Helper()
	if clientID == "" {
		clientID = "client-" + c.user
	}
	if features == "" {
		c.send(fmt.Sprintf(`{"t":"hello","protocol":1,"clientId":%q}`, clientID))
	} else {
		c.send(fmt.Sprintf(`{"t":"hello","protocol":1,"clientId":%q,"features":%s}`, clientID, features))
	}
	f := c.next()
	if f["t"] != "welcome" {
		c.t.Fatalf("%s: expected welcome, got %v", c.user, f)
	}
	return f
}

// discard forgets the unread messages.
func (c *wsClient) discard() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.cursor = len(c.msgs)
}

// messages collects what arrives: the first within first, the rest within Quiet of each other.
func (c *wsClient) messages(first time.Duration) [][]byte {
	var out [][]byte
	wait := first
	for {
		m, ok := c.tryNext(wait)
		if !ok {
			return out
		}
		out = append(out, m)
		wait = meetingtest.Quiet
	}
}

// unread is messages without waiting for a first one.
func (c *wsClient) unread() [][]byte { return c.messages(meetingtest.Quiet) }

// welcomeText is the v1 welcome of user with extra fields appended inside the object.
func welcomeText(v1 []byte, extra string) string {
	s := string(v1)
	return s[:len(s)-1] + extra + "}"
}

// part is one v1 message as the client sees it: raw, or an item of an envelope (env is the index
// of the message it came in, batch says it was inside one).
type part struct {
	m     map[string]any
	env   int
	batch bool
}

func (p part) t() string { s, _ := p.m["t"].(string); return s }

// flatten lists the v1 parts of msgs in order, envelopes flattened.
func flatten(t testing.TB, msgs [][]byte) []part {
	t.Helper()
	var out []part
	for i, raw := range msgs {
		m := decode(t, raw)
		if m["t"] == "batch" {
			items, ok := m["items"].([]any)
			if !ok {
				t.Fatalf("a batch envelope without items: %s", raw)
			}
			for _, it := range items {
				im, ok := it.(map[string]any)
				if !ok {
					t.Fatalf("an item that is not an object in %s", raw)
				}
				out = append(out, part{m: im, env: i, batch: true})
			}
			continue
		}
		out = append(out, part{m: m, env: i})
	}
	return out
}

func ofType(parts []part, t string) []part {
	var out []part
	for _, p := range parts {
		if p.t() == t {
			out = append(out, p)
		}
	}
	return out
}

func typesOf(parts []part) []string {
	out := make([]string, len(parts))
	for i, p := range parts {
		out[i] = p.t()
	}
	return out
}

func elementList(v any) []map[string]any {
	list, _ := v.([]any)
	out := make([]map[string]any, 0, len(list))
	for _, e := range list {
		if m, ok := e.(map[string]any); ok {
			out = append(out, m)
		}
	}
	return out
}

func elementIDs(p part) []string {
	var out []string
	for _, e := range elementList(p.m["elements"]) {
		id, _ := e["id"].(string)
		out = append(out, id)
	}
	return out
}

func previewIDs(p part) []string {
	var out []string
	for _, pv := range elementList(p.m["previews"]) {
		el, _ := pv["element"].(map[string]any)
		id, _ := el["id"].(string)
		out = append(out, id)
	}
	return out
}

// ackElements are the elements an ack's results carry.
func ackElements(p part) []map[string]any {
	var out []map[string]any
	for _, r := range elementList(p.m["results"]) {
		if el, ok := r["element"].(map[string]any); ok {
			out = append(out, el)
		}
	}
	return out
}

func numberOf(v any) (int64, bool) {
	n, ok := v.(json.Number)
	if !ok {
		return 0, false
	}
	i, err := n.Int64()
	return i, err == nil
}

// envelopes checks that every message is a batch envelope with a numeric, non-decreasing ts no
// older than the meetings' clock at the start, and returns them.
func (e *b4env) envelopes(name string, msgs [][]byte) []map[string]any {
	e.t.Helper()
	var out []map[string]any
	last := int64(-1)
	for _, raw := range msgs {
		m := decode(e.t, raw)
		if m["t"] != "batch" {
			e.t.Fatalf("%s: a level 1 socket gets envelopes only, got %s", name, raw)
		}
		ts, ok := numberOf(m["ts"])
		if !ok {
			e.t.Fatalf("%s: ts is not a number: %s", name, raw)
		}
		if ts < t0.UnixMilli() || ts > time.Now().Add(time.Minute).UnixMilli() {
			e.t.Fatalf("%s: ts %d is not the server time of the write", name, ts)
		}
		if ts < last {
			e.t.Fatalf("%s: ts %d after %d", name, ts, last)
		}
		last = ts
		out = append(out, m)
	}
	return out
}

// assertOrdered is the I1 checker of test/tick-fanout.test.ts over the flattened parts of one
// socket: a part announcing seq S (elements or ack) arrives only when the socket has every element
// of page1 with a lower or equal seq (from elements, from a page answer, or from its own acks), or
// gets it in that part; acks come after the elements of the same message; acks ascend; no element
// goes back a version. The element log is what the store received (every write, with its seq);
// since: a socket that caught up from a seq never had the elements at or below it.
func (e *b4env) assertOrdered(name string, msgs [][]byte, since int64) {
	e.t.Helper()
	log := map[string]int64{}
	for _, w := range e.st.Writes() {
		for _, r := range w.Rows {
			if r.PageID == page1 && r.Seq > since && r.Seq > log[r.ElementID] {
				log[r.ElementID] = r.Seq
			}
		}
	}
	have := map[string]bool{}
	versions := map[string]int64{}
	lastAck, lastAckEnv := int64(-1), -1
	for _, p := range flatten(e.t, msgs) {
		var got []map[string]any
		switch p.t() {
		case "elements", "page":
			got = elementList(p.m["elements"])
		case "ack":
			got = ackElements(p)
		}
		for _, el := range got {
			id, _ := el["id"].(string)
			have[id] = true
			if v, ok := numberOf(el["version"]); ok {
				if known, seen := versions[id]; seen && v < known {
					e.t.Fatalf("%s: a %s carries %s v%d after v%d", name, p.t(), id, v, known)
				}
				versions[id] = v
			}
		}
		if p.t() == "ack" {
			seq, _ := numberOf(p.m["seq"])
			if seq < lastAck {
				e.t.Fatalf("%s: ack seq %d after ack seq %d", name, seq, lastAck)
			}
			lastAck, lastAckEnv = seq, p.env
		}
		if p.t() == "elements" && lastAckEnv == p.env {
			e.t.Fatalf("%s: elements in the same message after an ack (I1: elements, then acks)", name)
		}
		seq, ok := numberOf(p.m["seq"])
		if !ok || p.t() == "page" {
			continue
		}
		for id, s := range log {
			if s <= seq && !have[id] {
				e.t.Fatalf("%s: a %s with seq %d arrived before element %s (seq %d)", name, p.t(), seq, id, s)
			}
		}
	}
}

// storedVersion is the version of id's row in the store (what a base version must name).
func (e *b4env) storedVersion(id string) int64 {
	e.t.Helper()
	row, ok := e.st.Row(mID, id)
	if !ok {
		e.t.Fatalf("no row for %s in the store", id)
	}
	v, ok := numberOf(row.Element["version"])
	if !ok {
		e.t.Fatalf("row %s has no version: %v", id, row.Element)
	}
	return v
}

// highestSeq is the highest seq the store received for the meeting.
func (e *b4env) highestSeq() int64 {
	var high int64
	for _, w := range e.st.Writes() {
		if w.Seq > high {
			high = w.Seq
		}
	}
	return high
}

// subscribeTicked subscribes and reads the page answer, which the tick carries; returns every
// message read until the answer completed.
func (e *b4env) subscribeTicked(c *wsClient, pageID string) [][]byte {
	e.t.Helper()
	c.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q}`, pageID))
	var got [][]byte
	for i := 0; i < 4; i++ {
		if m, ok := c.tryNext(meetingtest.Quiet); ok {
			got = append(got, m)
			for _, p := range flatten(e.t, [][]byte{m}) {
				if p.t() == "page" && p.m["complete"] == true {
					return got
				}
			}
			continue
		}
		e.tick()
	}
	e.t.Fatalf("%s: no complete page answer for %s after four ticks: %d messages", c.user, pageID, len(got))
	return nil
}

// connect is connect of tick-fanout.test.ts: dial, hello (features: a JSON array text, "" for a
// legacy socket), subscribe to page1 when asked, two ticks to let everything out, then forget what
// was written so far.
func (e *b4env) connect(user, features string, subscribe bool) *wsClient {
	e.t.Helper()
	c := e.dial(user, "")
	c.helloWith(features, "")
	if subscribe {
		e.subscribeTicked(c, page1)
	}
	e.tick()
	e.tick()
	c.discard()
	return c
}

func (e *b4env) level1(user string) *wsClient { return e.connect(user, `["batch"]`, true) }

func (e *b4env) legacy(user string) *wsClient { return e.connect(user, "", true) }

// commit creates id on page1 by c.
func (e *b4env) commit(c *wsClient, txID, id string) {
	e.t.Helper()
	c.send(commitText(txID, page1, createChange(id, "a0"+id)))
}

// update sends a new copy of id (version, x) based on base.
func (e *b4env) update(c *wsClient, txID, id string, base, version int64, x int) {
	e.t.Helper()
	el := fmt.Sprintf(`{"id":%q,"type":"rectangle","x":%d,"y":0,"version":%d,"versionNonce":1,"isDeleted":false,"index":%q}`, id, x, version, "a0"+id)
	c.send(fmt.Sprintf(`{"t":"commit","txId":%q,"pageId":%q,"changes":[{"id":%q,"baseVersion":%d,"element":%s}]}`, txID, page1, id, base, el))
}

// preview sends the in-progress element id at version on page1.
func (e *b4env) preview(c *wsClient, id string, version int) {
	e.t.Helper()
	c.send(fmt.Sprintf(`{"t":"preview","pageId":%q,"element":{"id":%q,"type":"rectangle","x":0,"y":0,"version":%d,"versionNonce":1,"isDeleted":false}}`, page1, id, version))
}

// poll draws a poll result on page1 (the akka event of a presenter).
func (e *b4env) poll() {
	e.route(akka.PollResult, map[string]any{
		"pageId": page1, "requesterId": "presenter", "pollId": "poll-1", "questionText": "Ready?", "questionType": "YN",
		"answers": []any{
			map[string]any{"id": json.Number("0"), "key": "Yes", "numVotes": json.Number("3"), "isCorrectAnswer": false},
			map[string]any{"id": json.Number("1"), "key": "No", "numVotes": json.Number("1"), "isCorrectAnswer": false},
		},
		"numRespondents": json.Number("4"), "numResponders": json.Number("4"),
		"x": json.Number("10"), "y": json.Number("20"), "width": json.Number("300"), "height": json.Number("200"),
	})
}

// route hands an akka event of the meeting to the registry, as the subscriber does.
func (e *b4env) route(name string, body map[string]any) {
	e.reg.Route(akka.Message{Name: name, MeetingID: mID, Body: body})
}

// counterValue reads one counter child (a delta is the difference of two reads).
func counterValue(c prometheus.Counter) float64 {
	var m dto.Metric
	if err := c.Write(&m); err != nil {
		panic(err)
	}
	return m.GetCounter().GetValue()
}

func wantDelta(t testing.TB, what string, before, after, want float64) {
	t.Helper()
	if after-before != want {
		t.Fatalf("%s: counted %v, want %v", what, after-before, want)
	}
}

// stalledClient is a socket whose client never reads after its hello: the server's writes to it
// stay queued (what Node sees as a growing bufferedAmount).
type stalledClient struct {
	t    *testing.T
	conn net.Conn
	r    *bufio.Reader
}

func (e *b4env) dialStalled(user string) *stalledClient {
	e.t.Helper()
	d := ws.Dialer{Header: ws.HandshakeHeaderHTTP(identityHeaders(user)), Timeout: meetingtest.Wait}
	conn, br, _, err := d.Dial(context.Background(), e.url(""))
	if err != nil {
		e.t.Fatalf("dial %s: %v", user, err)
	}
	e.t.Cleanup(func() { _ = conn.Close() })
	var r io.Reader = conn
	if br != nil {
		r = io.MultiReader(br, conn)
	}
	return &stalledClient{t: e.t, conn: conn, r: bufio.NewReader(r)}
}

func (s *stalledClient) send(text string) {
	s.t.Helper()
	if err := ws.WriteFrame(s.conn, ws.MaskFrame(ws.NewTextFrame([]byte(text)))); err != nil {
		s.t.Fatalf("stalled send: %v", err)
	}
}

// readText reads the next text frame (pings are answered).
func (s *stalledClient) readText() string {
	s.t.Helper()
	_ = s.conn.SetReadDeadline(time.Now().Add(meetingtest.Wait))
	for {
		f, err := ws.ReadFrame(s.r)
		if err != nil {
			s.t.Fatalf("stalled read: %v", err)
		}
		switch f.Header.OpCode {
		case ws.OpText:
			return string(f.Payload)
		case ws.OpPing:
			_ = ws.WriteFrame(s.conn, ws.MaskFrame(ws.NewPongFrame(f.Payload)))
		case ws.OpClose:
			s.t.Fatalf("stalled: closed while reading")
		}
	}
}

// ended drains the socket until it ends (a close frame or the connection cut); returns the close
// code when a close frame came.
func (s *stalledClient) ended() (code int, frame bool) {
	s.t.Helper()
	_ = s.conn.SetReadDeadline(time.Now().Add(meetingtest.Wait))
	for {
		f, err := ws.ReadFrame(s.r)
		if err != nil {
			return 0, false
		}
		if f.Header.OpCode == ws.OpClose {
			c, _ := ws.ParseCloseFrameData(f.Payload)
			return int(c), true
		}
	}
}

func joinBytes(msgs [][]byte) string {
	parts := make([]string, len(msgs))
	for i, m := range msgs {
		parts[i] = string(m)
	}
	return strings.Join(parts, " | ")
}

// storedRect is a row an earlier run left in Postgres (the meeting harness has the same).
func storedRect(id, pageID, owner string, seq int64, index string, deleted bool) model.Stored {
	el := map[string]any{
		"id": id, "type": "rectangle", "x": json.Number("0"), "y": json.Number("0"),
		"version": json.Number("1"), "versionNonce": json.Number("7"), "isDeleted": deleted, "index": index,
		"updated":    json.Number("1700000000000"),
		"customData": map[string]any{"bbb": map[string]any{"createdBy": owner, "pageId": pageID}},
	}
	return model.Stored{Element: el, PageID: pageID, Seq: seq, CreatedBy: owner, UpdatedBy: owner}
}

// wsCloseFrame is a close frame with code and reason.
func wsCloseFrame(code int, reason string) ws.Frame {
	return ws.NewCloseFrame(ws.NewCloseFrameBody(ws.StatusCode(code), reason))
}

// waitConnections waits until the gateway has n open sockets.
func waitConnections(t *testing.T, e *env, n int) {
	t.Helper()
	meetingtest.Eventually(t, fmt.Sprintf("%d open sockets", n), func() bool { return e.srv.Connections() == n })
}
