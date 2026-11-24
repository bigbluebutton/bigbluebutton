package meeting_test

// The harness of the M3 to M5 tick tests (b4_m3_previews_test.go, b4_m4_tiers_test.go,
// b4_m5_compress_test.go): a peer that implements meeting.TickPeer and records every tick item as
// the wire messages a connection's writer would write (INTERFACES.md section 3.1, "Writer
// goroutine"), the capability hello (Inbound.Caps, as the gateway's dispatcher sets it), the tick
// driven through the fake clock, and the metric readers the Node tests use.

import (
	"bytes"
	"compress/flate"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gobwas/ws"
	"github.com/prometheus/client_golang/prometheus"
	dto "github.com/prometheus/client_model/go"

	"bbb-whiteboard-server2/internal/compress"
	"bbb-whiteboard-server2/internal/frame"
	"bbb-whiteboard-server2/internal/lifecycle"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/meeting/meetingtest"
	"bbb-whiteboard-server2/internal/preview"
	"bbb-whiteboard-server2/internal/tick"
	"bbb-whiteboard-server2/internal/tiers"
)

// The settings of test/tick-fanout.test.ts (TICK, PREVIEW, TIERS_ON, COMPRESS_SHARED).
const stTickMs = 50

func stTickSettings() tick.Settings {
	return tick.Settings{Enabled: true, MinMs: stTickMs, MaxMs: 250, TargetLoad: 0.5, InitialFrameUs: 60, SliceSockets: 100}
}

func stPreviewSettings() preview.Settings {
	return preview.Settings{MaxBytesPerStreamPerSecond: 4096, TimeoutMs: 2000, ResyncMinIntervalMs: 1000}
}

func stTiersOn() tiers.Settings {
	return tiers.Settings{Enabled: true, KEditor: 16, KViewer: 8, ViewerPreviewEvery: 4, WriterCapacity: 25}
}

func stTiersOff() tiers.Settings {
	s := stTiersOn()
	s.Enabled = false
	return s
}

func stCompressShared() compress.Settings {
	return compress.Settings{Mode: compress.Shared, MinBytes: 1024, Level: 1, OffThreadBytes: 65536, CacheEntries: 64}
}

func stCompressLegacy() compress.Settings {
	s := stCompressShared()
	s.Mode = compress.Legacy
	return s
}

// stProtocol is the tick on with these capabilities offered, the tiers off, compression legacy.
func stProtocol(offered ...string) meeting.ProtocolOptions {
	return meeting.ProtocolOptions{
		Offered:   offered,
		Lifecycle: lifecycle.Settings{Enabled: false},
		Tick:      stTickSettings(),
		Preview:   stPreviewSettings(),
		Tiers:     stTiersOff(),
		Compress:  stCompressLegacy(),
	}
}

// stCaps is what the gateway grants a hello that asked for these features (all of them offered).
func stCaps(granted ...string) *meeting.Caps {
	c := meeting.CapsOf(granted, true, false)
	return &c
}

// ---------------------------------------------------------------------------------------------
// The tick peer.

// stMsg is one websocket message of a tick item as the writer would frame it.
type stMsg struct {
	binary bool
	// data is the payload: the text, or the 0x00 / 0x01 prefixed bytes of a binary frame.
	data []byte
	// unit is set when the message came as a compress.Unit.
	unit *compress.Unit
	// page is set for a bare page chunk (TickMessage.Page), envelope for a TickEnvelope.
	page, envelope bool
}

// stTick is one SendTick call.
type stTick struct {
	msgs []stMsg
	// raw keeps the messages as queued, before they are materialized (held ticks).
	raw []meeting.TickMessage
}

// stPeer is a meeting.TickPeer: the B3 lane of meetingtest.Peer (welcome, errors) plus the tick
// items, each turned into its wire messages the way the gateway's writer does.
type stPeer struct {
	*meetingtest.Peer
	t       *testing.T
	mu      sync.Mutex
	changed chan struct{}
	ticks   []stTick
	cursor  int
	skips   atomic.Bool
	tier    atomic.Value
	hold    bool
	held    []stTick
}

var _ meeting.TickPeer = (*stPeer)(nil)

func newStPeer(t *testing.T, user string) *stPeer {
	return &stPeer{Peer: meetingtest.NewPeer(user), t: t, changed: make(chan struct{})}
}

func (p *stPeer) SkipsPreviews() bool { return p.skips.Load() }

// SetSkips makes the peer skip previews (a congested socket).
func (p *stPeer) SetSkips(v bool) { p.skips.Store(v) }

func (p *stPeer) SetTier(t tiers.Tier) { p.tier.Store(t) }

// Tier is the tier the actor last published on this peer.
func (p *stPeer) Tier() tiers.Tier {
	v, _ := p.tier.Load().(tiers.Tier)
	return v
}

func (p *stPeer) notify() {
	close(p.changed)
	p.changed = make(chan struct{})
}

// SendTick implements meeting.TickPeer: the messages are materialized at once (a page answer
// written and Done), unless the peer holds its ticks.
func (p *stPeer) SendTick(msgs []meeting.TickMessage) bool {
	if _, _, closed := p.Closed(); closed {
		return false
	}
	raw := append([]meeting.TickMessage(nil), msgs...)
	p.mu.Lock()
	if p.hold {
		p.held = append(p.held, stTick{raw: raw})
		p.mu.Unlock()
		return true
	}
	p.mu.Unlock()
	p.materialize(raw)
	return true
}

// HoldTicks keeps the tick items unwritten (a page answer in them stays in progress) until ReleaseTicks.
func (p *stPeer) HoldTicks(v bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.hold = v
}

// ReleaseTicks writes the held tick items in order.
func (p *stPeer) ReleaseTicks() {
	p.mu.Lock()
	held := p.held
	p.held = nil
	p.hold = false
	p.mu.Unlock()
	for _, tk := range held {
		p.materialize(tk.raw)
	}
}

func (p *stPeer) materialize(raw []meeting.TickMessage) {
	var tk stTick
	for _, m := range raw {
		tk.msgs = append(tk.msgs, p.wire(m)...)
	}
	p.mu.Lock()
	p.ticks = append(p.ticks, tk)
	p.notify()
	p.mu.Unlock()
}

// wire is what the writer writes for one TickMessage (INTERFACES.md section 3.1), as messages.
func (p *stPeer) wire(m meeting.TickMessage) []stMsg {
	switch {
	case m.Shared != nil:
		return []stMsg{decodeCompiled(p.t, m.Shared)}
	case m.Unit != nil:
		select {
		case <-m.Unit.Done():
		case <-time.After(meetingtest.Wait):
			p.t.Errorf("peer %s: a unit never finished", p.UserID())
			return []stMsg{{binary: true, unit: m.Unit}}
		}
		msg := decodeCompiled(p.t, m.Unit.Compiled())
		msg.unit = m.Unit
		if !bytes.Equal(msg.data, m.Unit.Frame()) {
			p.t.Errorf("peer %s: the unit's compiled frame does not carry Unit.Frame", p.UserID())
		}
		return []stMsg{msg}
	case m.Text != nil:
		return []stMsg{{data: append([]byte(nil), m.Text...)}}
	case m.Page != nil:
		var out []stMsg
		for f := range m.Page.Frames() {
			out = append(out, stMsg{data: append([]byte(nil), f...), page: true})
		}
		m.Page.Done()
		return out
	case m.Envelope != nil:
		var items [][]byte
		for _, part := range m.Envelope.Parts {
			switch {
			case part.Page != nil:
				for f := range part.Page.Frames() {
					items = append(items, append([]byte(nil), f...))
				}
				part.Page.Done()
			case part.Text != nil:
				items = append(items, part.Text)
			default:
				p.t.Errorf("peer %s: an empty envelope part", p.UserID())
			}
		}
		return []stMsg{{data: frame.BatchEnvelope(items, m.Envelope.TS), envelope: true}}
	}
	p.t.Errorf("peer %s: an empty TickMessage", p.UserID())
	return nil
}

// decodeCompiled reads a compiled frame back as ws.ReadFrame would on the wire.
func decodeCompiled(t *testing.T, c *frame.Compiled) stMsg {
	t.Helper()
	if c == nil {
		t.Errorf("a nil compiled frame")
		return stMsg{}
	}
	f, err := ws.ReadFrame(bytes.NewReader(c.Wire()))
	if err != nil {
		t.Errorf("a compiled frame does not read back: %v", err)
		return stMsg{}
	}
	if !f.Header.Fin || f.Header.Masked {
		t.Errorf("a compiled frame is not a final unmasked frame: %+v", f.Header)
	}
	if int(f.Header.Length) != c.PayloadLen() || (f.Header.OpCode == ws.OpBinary) != c.Binary() {
		t.Errorf("Compiled: PayloadLen %d Binary %v, the frame says %d %v", c.PayloadLen(), c.Binary(), f.Header.Length, f.Header.OpCode)
	}
	return stMsg{binary: f.Header.OpCode == ws.OpBinary, data: append([]byte(nil), f.Payload...)}
}

// NextTick waits for the next tick item.
func (p *stPeer) NextTick(t *testing.T) stTick {
	t.Helper()
	tk, ok := p.TryNextTick(meetingtest.Wait)
	if !ok {
		t.Fatalf("peer %s: no tick item within %v", p.UserID(), meetingtest.Wait)
	}
	return tk
}

// TryNextTick is NextTick without failing.
func (p *stPeer) TryNextTick(wait time.Duration) (stTick, bool) {
	timer := time.NewTimer(wait)
	defer timer.Stop()
	for {
		p.mu.Lock()
		if p.cursor < len(p.ticks) {
			tk := p.ticks[p.cursor]
			p.cursor++
			p.mu.Unlock()
			return tk, true
		}
		ch := p.changed
		p.mu.Unlock()
		select {
		case <-ch:
		case <-timer.C:
			return stTick{}, false
		}
	}
}

// Ticks is every tick item received so far.
func (p *stPeer) Ticks() []stTick {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]stTick(nil), p.ticks...)
}

// Mark is how many tick items were received so far (a cursor for TicksSince).
func (p *stPeer) Mark() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return len(p.ticks)
}

// TicksSince is the tick items from mark on.
func (p *stPeer) TicksSince(mark int) []stTick {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]stTick(nil), p.ticks[mark:]...)
}

// ---------------------------------------------------------------------------------------------
// Parts: the v1 messages of tick items, envelopes flattened (parts() of tick-fanout.test.ts).

type stPart struct {
	m map[string]any
	// msg is the index of the message within its tick, binary and envelope its form.
	msg      int
	binary   bool
	envelope bool
}

func (p stPart) t() string { s, _ := p.m["t"].(string); return s }

func (p stPart) seq() int64 { return stNumOf(p.m, "seq") }

func stNumOf(m map[string]any, key string) int64 {
	n, ok := m[key].(json.Number)
	if !ok {
		return -1
	}
	v, err := n.Int64()
	if err != nil {
		return -1
	}
	return v
}

func stPartsOf(t *testing.T, ticks []stTick) []stPart {
	t.Helper()
	var out []stPart
	for _, tk := range ticks {
		for i, m := range tk.msgs {
			msgs, err := frame.DecodeServerFrame(m.data, m.binary)
			if err != nil {
				t.Fatalf("message %d of a tick does not decode (%v): %q", i, err, m.data)
			}
			for _, v := range msgs {
				out = append(out, stPart{m: v, msg: i, binary: m.binary, envelope: m.envelope || stIsEnvelope(m.data)})
			}
		}
	}
	return out
}

func stIsEnvelope(data []byte) bool {
	return bytes.HasPrefix(data, []byte(`{"t":"batch","ts":`))
}

func stOfType(parts []stPart, kind string) []stPart {
	var out []stPart
	for _, p := range parts {
		if p.t() == kind {
			out = append(out, p)
		}
	}
	return out
}

func stTypesOf(parts []stPart) []string {
	out := make([]string, len(parts))
	for i, p := range parts {
		out[i] = p.t()
	}
	return out
}

func stElementIDs(p stPart) []string {
	list, _ := p.m["elements"].([]any)
	out := make([]string, 0, len(list))
	for _, e := range list {
		m, _ := e.(map[string]any)
		id, _ := m["id"].(string)
		out = append(out, id)
	}
	return out
}

func stElementIDsOf(parts []stPart) []string {
	var out []string
	for _, p := range parts {
		out = append(out, stElementIDs(p)...)
	}
	return out
}

// previewItems is every item of the previews parts, in order.
func stPreviewItems(parts []stPart) []map[string]any {
	var out []map[string]any
	for _, p := range stOfType(parts, "previews") {
		list, _ := p.m["previews"].([]any)
		for _, it := range list {
			m, _ := it.(map[string]any)
			out = append(out, m)
		}
	}
	return out
}

func stIsKF(i map[string]any) bool  { return i["k"] == json.Number("1") }
func stIsEnd(i map[string]any) bool { return i["end"] == json.Number("1") }
func stHasPts(i map[string]any) bool {
	_, ok := i["pts"]
	return ok
}

func stHandle(i map[string]any) int { return int(stNumOf(i, "s")) }

func stPtsOf(i map[string]any) []int64 {
	raw, _ := i["pts"].([]any)
	out := make([]int64, len(raw))
	for n, v := range raw {
		num, _ := v.(json.Number)
		out[n], _ = num.Int64()
	}
	return out
}

func stPointsOf(t *testing.T, i map[string]any) []preview.Point {
	t.Helper()
	el, _ := i["element"].(map[string]any)
	raw, _ := el["points"].([]any)
	out := make([]preview.Point, 0, len(raw))
	for _, p := range raw {
		pair, _ := p.([]any)
		if len(pair) < 2 {
			t.Fatalf("not a point: %v", p)
		}
		x, _ := pair[0].(json.Number)
		y, _ := pair[1].(json.Number)
		fx, _ := x.Float64()
		fy, _ := y.Float64()
		out = append(out, preview.Point{fx, fy})
	}
	return out
}

// shape names the items: k, d, set, end.
func stShape(items []map[string]any) string {
	parts := make([]string, len(items))
	for n, i := range items {
		switch {
		case stIsKF(i):
			parts[n] = fmt.Sprintf("%d:k", stHandle(i))
		case stIsEnd(i):
			parts[n] = fmt.Sprintf("%d:end", stHandle(i))
		case stHasPts(i):
			parts[n] = fmt.Sprintf("%d:d", stHandle(i))
		default:
			parts[n] = fmt.Sprintf("%d:?", stHandle(i))
		}
	}
	return strings.Join(parts, ",")
}

// msgShape is the form of each message of the ticks: text, env, page, bin(0x00), bin(0x01).
func stMsgShape(ticks []stTick) string {
	var out []string
	for _, tk := range ticks {
		var forms []string
		for _, m := range tk.msgs {
			switch {
			case m.binary && len(m.data) > 0:
				forms = append(forms, fmt.Sprintf("bin(0x%02x)", m.data[0]))
			case m.binary:
				forms = append(forms, "bin(empty)")
			case m.page:
				forms = append(forms, "page")
			case m.envelope || stIsEnvelope(m.data):
				forms = append(forms, "env")
			default:
				forms = append(forms, "text")
			}
		}
		out = append(out, "["+strings.Join(forms, ",")+"]")
	}
	return strings.Join(out, " ")
}

// assertEnvelopes checks every message of the ticks is a batch envelope with a numeric ts near the
// clock (envelopes() of tick-fanout.test.ts); binary ones are decoded first.
func stAssertEnvelopes(t *testing.T, name string, h *harness, ticks []stTick) {
	t.Helper()
	for _, tk := range ticks {
		for _, m := range tk.msgs {
			data := m.data
			if m.binary {
				text, err := stDecodeBinary(data)
				if err != nil {
					t.Fatalf("%s: %v", name, err)
				}
				data = text
			}
			var env struct {
				T  string      `json:"t"`
				TS json.Number `json:"ts"`
			}
			if err := json.Unmarshal(data, &env); err != nil || env.T != "batch" {
				t.Fatalf("%s: a level 1 socket gets envelopes only, got %.80s", name, data)
			}
			ts, err := env.TS.Int64()
			if err != nil {
				t.Fatalf("%s: ts %q is not a number", name, env.TS)
			}
			if d := ts - h.clk.Now().UnixMilli(); d < -60_000 || d > 60_000 {
				t.Fatalf("%s: ts %d is not the server time of the tick (%d)", name, ts, h.clk.Now().UnixMilli())
			}
		}
	}
}

// decodeBinary is the client side of M5-SPEC section 1 item 2.
func stDecodeBinary(data []byte) ([]byte, error) {
	if len(data) == 0 {
		return nil, fmt.Errorf("a binary frame without a prefix")
	}
	switch data[0] {
	case frame.PrefixJSON:
		return data[1:], nil
	case frame.PrefixDeflate:
		text, err := io.ReadAll(flate.NewReader(bytes.NewReader(data[1:])))
		if err != nil {
			return nil, fmt.Errorf("a 0x01 frame does not inflate: %w", err)
		}
		return text, nil
	}
	return nil, fmt.Errorf("a binary frame with the reserved prefix %#x", data[0])
}

// ---------------------------------------------------------------------------------------------
// The client.

type stClient struct {
	t    *testing.T
	h    *harness
	user string
	peer *stPeer
	sess *meeting.Session
	caps *meeting.Caps
}

// stJoin attaches a tick peer of user; caps nil is a legacy hello.
func (h *harness) stJoin(user string, caps *meeting.Caps) *stClient {
	h.t.Helper()
	peer := newStPeer(h.t, user)
	ctx, cancel := context.WithTimeout(h.ctx, meetingtest.Wait)
	defer cancel()
	sess, err := h.reg.Join(ctx, identity(user), peer)
	if err != nil {
		h.t.Fatalf("Join(%s): %v", user, err)
	}
	return &stClient{t: h.t, h: h, user: user, peer: peer, sess: sess, caps: caps}
}

func (c *stClient) post(in meeting.Inbound) {
	c.t.Helper()
	ctx, cancel := context.WithTimeout(c.h.ctx, meetingtest.Wait)
	defer cancel()
	if err := c.sess.Post(ctx, in); err != nil {
		c.t.Fatalf("Post by %s: %v", c.user, err)
	}
}

func (c *stClient) decode(text string) meeting.Inbound {
	c.t.Helper()
	cl := &client{t: c.t, h: c.h, user: c.user}
	return meeting.Inbound{Msg: cl.decode(text)}
}

func (c *stClient) send(text string) { c.t.Helper(); c.post(c.decode(text)) }

// hello posts the hello with the caps the gateway granted and returns the welcome.
func (c *stClient) hello() map[string]any {
	c.t.Helper()
	in := c.decode(fmt.Sprintf(`{"t":"hello","protocol":1,"clientId":"client-%s"}`, c.user))
	in.Caps = c.caps
	c.post(in)
	f := decodeFrame(c.t, c.peer.Next(c.t))
	if f["t"] != "welcome" {
		c.t.Fatalf("%s: expected welcome, got %v", c.user, f)
	}
	return f
}

// stConnect is join, hello, subscribe to page1 (the page answer read from the tick), and the first
// layer of a view socket consumed; everything received so far is forgotten.
func (h *harness) stConnect(user string, caps *meeting.Caps) *stClient {
	h.t.Helper()
	c := h.stJoin(user, caps)
	c.hello()
	c.subscribed(page1)
	// A view socket's first layer, and whatever else an idle tick or two let out.
	h.advance()
	h.settle()
	c.forget()
	return c
}

// subscribed subscribes and reads the page answer out of the tick items (with the tick on the
// answer is a personal tick item).
func (c *stClient) subscribed(pageID string) []stPart {
	c.t.Helper()
	c.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q}`, pageID))
	return c.pageAnswer()
}

// pageAnswer ticks until a complete page answer arrived; returns its parts.
func (c *stClient) pageAnswer() []stPart {
	c.t.Helper()
	deadline := time.Now().Add(meetingtest.Wait)
	var pages []stPart
	for time.Now().Before(deadline) {
		c.h.advance()
		if tk, ok := c.peer.TryNextTick(20 * time.Millisecond); ok {
			for _, p := range stOfType(stPartsOf(c.t, []stTick{tk}), "page") {
				pages = append(pages, p)
				if p.m["complete"] == true {
					return pages
				}
			}
		}
	}
	c.t.Fatalf("%s: no complete page answer of %d chunks within %v", c.user, len(pages), meetingtest.Wait)
	return nil
}

// forget drops the tick items received so far.
func (c *stClient) forget() {
	c.peer.mu.Lock()
	c.peer.cursor = len(c.peer.ticks)
	c.peer.mu.Unlock()
	c.peer.Unread()
}

// nextTick is the next tick item.
func (c *stClient) nextTick() stTick { c.t.Helper(); return c.peer.NextTick(c.t) }

// noTick fails when a tick item arrives within Quiet.
func (c *stClient) noTick(why string) {
	c.t.Helper()
	if tk, ok := c.peer.TryNextTick(meetingtest.Quiet); ok {
		c.t.Fatalf("%s: %s got a tick item %s: %v", why, c.user, stMsgShape([]stTick{tk}), stTypesOf(stPartsOf(c.t, []stTick{tk})))
	}
}

// parts is the parts of the next tick item.
func (c *stClient) parts() []stPart { c.t.Helper(); return stPartsOf(c.t, []stTick{c.nextTick()}) }

// items is the preview items of the next tick item.
func (c *stClient) items() []map[string]any { c.t.Helper(); return stPreviewItems(c.parts()) }

// canPreview waits until the view the actor publishes lets this peer preview on the page.
func (c *stClient) canPreview(pageID string) {
	c.t.Helper()
	meetingtest.Eventually(c.t, c.user+" may preview on "+pageID, func() bool { return c.sess.CanPreview(pageID) })
}

// keyframe is a whole in-progress element (the v1 preview form) through the hub.
func (c *stClient) keyframe(id string, points []preview.Point) preview.Element {
	c.t.Helper()
	el, ok := preview.ParseElement([]byte(stFreedrawJSON(id, points)))
	if !ok {
		c.t.Fatalf("freedraw %s does not parse", id)
	}
	c.sess.PreviewKeyframe(page1, el)
	return el
}

// deltas is a delta preview of the writer's stream; bytes as the gateway counts them.
func (c *stClient) deltas(id string, from int, pts []int64) preview.DeltaResult {
	c.t.Helper()
	return c.sess.PreviewDelta(page1, id, from, pts, len(stJoinInts(pts))+2)
}

func (c *stClient) commit(txID, id string) {
	c.t.Helper()
	c.send(commitText(txID, page1, createChange(id, "a"+id)))
}

func (c *stClient) commitMany(txID string, ids ...string) {
	c.t.Helper()
	changes := make([]string, len(ids))
	for i, id := range ids {
		changes[i] = createChange(id, "a"+id)
	}
	c.send(commitText(txID, page1, changes...))
}

// flush persists every pending write (the group commit) and lets the release reach the actor.
func (h *harness) flush() {
	h.st.PersistAll()
	h.settle()
}

// advance moves the fake clock one tick.
func (h *harness) advance() {
	period := h.reg.TickMs()
	if period <= 0 {
		period = stTickMs
	}
	h.clk.Advance(time.Duration(period) * time.Millisecond)
	// The actors run their tick on their own goroutines; give them the turn.
	time.Sleep(2 * time.Millisecond)
}

// settle lets what was posted reach the actors.
func (h *harness) settle() { time.Sleep(meetingtest.Quiet / 2) }

// tickAll ticks and collects the next tick item of every client that gets one (nil for the others).
func (h *harness) tickAll(clients ...*stClient) []*stTick {
	h.t.Helper()
	h.advance()
	out := make([]*stTick, len(clients))
	// Those that get something come quickly; the others are waited for Quiet.
	for i, c := range clients {
		if tk, ok := c.peer.TryNextTick(meetingtest.Quiet); ok {
			out[i] = &tk
		}
	}
	return out
}

// ---------------------------------------------------------------------------------------------
// The codec rule of M3-SPEC section 1 item 2, written out here so this file judges the wiring on its
// own (preview/codec_test.go judges the package).

func stQ10(v float64) int64 {
	r := v * 10
	f := float64(int64(r))
	if r-f >= 0.5 {
		return int64(f) + 1
	}
	if r-f < -0.5 {
		return int64(f) - 1
	}
	if r < 0 && r-f == -0.5 {
		return int64(f)
	}
	return int64(f)
}

func stEnc(points []preview.Point, from int) []int64 {
	var out []int64
	var px, py int64
	if from > 0 {
		px, py = stQ10(points[from-1][0]), stQ10(points[from-1][1])
	}
	for i := from; i < len(points); i++ {
		x, y := stQ10(points[i][0]), stQ10(points[i][1])
		out = append(out, x-px, y-py)
		px, py = x, y
	}
	return out
}

func stDec(base []preview.Point, pts []int64) []preview.Point {
	out := append([]preview.Point(nil), base...)
	var x, y int64
	if len(out) > 0 {
		x, y = stQ10(out[len(out)-1][0]), stQ10(out[len(out)-1][1])
	}
	for i := 0; i+1 < len(pts); i += 2 {
		x += pts[i]
		y += pts[i+1]
		out = append(out, preview.Point{float64(x) / 10, float64(y) / 10})
	}
	return out
}

var (
	stBase     = []preview.Point{{0, 0}, {1.26, 2.34}, {2.5, 3.5}}
	stMore     = []preview.Point{{3.04, 4.96}, {4.4, 5.5}}
	stEvenMore = []preview.Point{{5.55, 6.66}}
	stAll      = append(append(append([]preview.Point(nil), stBase...), stMore...), stEvenMore...)
)

func stCat(lists ...[]preview.Point) []preview.Point {
	var out []preview.Point
	for _, l := range lists {
		out = append(out, l...)
	}
	return out
}

func stJoinInts(v []int64) string {
	parts := make([]string, len(v))
	for i, n := range v {
		parts[i] = strconv.FormatInt(n, 10)
	}
	return strings.Join(parts, ",")
}

func stPointsJSON(points []preview.Point) string {
	parts := make([]string, len(points))
	for i, p := range points {
		parts[i] = "[" + strconv.FormatFloat(p[0], 'f', -1, 64) + "," + strconv.FormatFloat(p[1], 'f', -1, 64) + "]"
	}
	return "[" + strings.Join(parts, ",") + "]"
}

// freedrawJSON is a freedraw as Excalidraw builds it while drawing (freedraw() of the Node test).
func stFreedrawJSON(id string, points []preview.Point) string {
	return fmt.Sprintf(`{"id":%q,"type":"freedraw","x":100,"y":200,"width":10,"height":10,"angle":0,"strokeColor":"#1e1e1e","opacity":100,"version":1,"versionNonce":1,"isDeleted":false,"index":"a1","points":%s,"pressures":[],"simulatePressure":true}`, id, stPointsJSON(points))
}

// manyPoints is a stroke of n points: its keyframe item is over minBytes from about 90 points on.
func stManyPoints(n int) []preview.Point {
	out := make([]preview.Point, n)
	for i := range out {
		out[i] = preview.Point{float64(i) * 1.5, float64(i%7) * 2.25}
	}
	return out
}

func stAssertClose(t *testing.T, got, want []preview.Point, where string) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("%s: %d points, want %d (%v vs %v)", where, len(got), len(want), got, want)
	}
	for i := range want {
		dx, dy := got[i][0]-want[i][0], got[i][1]-want[i][1]
		if dx > 0.05+1e-9 || dx < -0.05-1e-9 || dy > 0.05+1e-9 || dy < -0.05-1e-9 {
			t.Fatalf("%s: point %d: %v vs %v", where, i, got[i], want[i])
		}
	}
}

func stEqualInts(a, b []int64) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func stEqualStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func stSortedStrings(in []string) []string {
	out := append([]string(nil), in...)
	sort.Strings(out)
	return out
}

// deltaItem is {s, from, pts} as stItemJSON writes a decoded item (json.Marshal of the map: the
// keys sorted), so the two compare as text.
func stDeltaItem(s, from int, pts []int64) string {
	list := make([]any, len(pts))
	for i, n := range pts {
		list[i] = json.Number(strconv.FormatInt(n, 10))
	}
	return stItemJSON(map[string]any{"s": json.Number(strconv.Itoa(s)), "from": json.Number(strconv.Itoa(from)), "pts": list})
}

func stItemJSON(i map[string]any) string {
	b, _ := json.Marshal(i)
	return string(b)
}

// stCanon is a JSON text as stItemJSON writes it once decoded (the keys sorted).
func stCanon(text string) string {
	var m map[string]any
	d := json.NewDecoder(strings.NewReader(text))
	d.UseNumber()
	if err := d.Decode(&m); err != nil {
		return text
	}
	return stItemJSON(m)
}

// strictReader is a delta reader as M3-SPEC describes the client: a keyframe sets the stream, a
// delta must start at the local count (else out of order: counted), an end releases the handle.
type stStrictReader struct {
	table      map[int][]preview.Point
	outOfOrder int
}

func newStStrictReader() *stStrictReader { return &stStrictReader{table: map[int][]preview.Point{}} }

func (r *stStrictReader) apply(t *testing.T, items []map[string]any) {
	t.Helper()
	for _, i := range items {
		s := stHandle(i)
		switch {
		case stIsKF(i):
			r.table[s] = stPointsOf(t, i)
		case stIsEnd(i):
			delete(r.table, s)
		case stHasPts(i):
			have, ok := r.table[s]
			if !ok {
				continue
			}
			if int(stNumOf(i, "from")) != len(have) {
				r.outOfOrder++
				delete(r.table, s)
			} else {
				r.table[s] = stDec(have, stPtsOf(i))
			}
		}
	}
}

// ---------------------------------------------------------------------------------------------
// Metrics (the families of src/metrics.ts the Node tests read).

func stCounter(c prometheus.Counter) float64 {
	var d dto.Metric
	if err := c.Write(&d); err != nil {
		return -1
	}
	return d.GetCounter().GetValue()
}

func stCounterWith(v *prometheus.CounterVec, labels ...string) float64 {
	return stCounter(v.WithLabelValues(labels...))
}

// histWith is the count and sum of one series of a histogram vector.
func stHist(t *testing.T, v *prometheus.HistogramVec, labels ...string) (count uint64, sum float64) {
	t.Helper()
	m, ok := v.WithLabelValues(labels...).(prometheus.Metric)
	if !ok {
		t.Fatalf("not a metric")
	}
	var d dto.Metric
	if err := m.Write(&d); err != nil {
		t.Fatalf("histogram: %v", err)
	}
	return d.GetHistogram().GetSampleCount(), d.GetHistogram().GetSampleSum()
}

// counterTotal sums every series of a counter vector.
func stCounterTotal(t *testing.T, v *prometheus.CounterVec) float64 {
	t.Helper()
	ch := make(chan prometheus.Metric, 1024)
	v.Collect(ch)
	close(ch)
	var total float64
	for m := range ch {
		var d dto.Metric
		if err := m.Write(&d); err != nil {
			t.Fatalf("counter: %v", err)
		}
		total += d.GetCounter().GetValue()
	}
	return total
}
