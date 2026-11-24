package gateway_test

// The wiring of M3 to M5 at the gateway (test/connection-wiring.test.ts and the M3 to M5 blocks of
// test/tick-fanout.test.ts over real sockets; INTERFACES.md section 3.1): the grant of preview-delta,
// view and deflate in the welcome; view, unsubscribe and previewResync accepted or unknown-message
// by the capability; the stream forms of preview through the decoder and their drop counters; the
// prefixed binary frames (0x01 from minBytes, 0x00 below) only to deflate sockets, personal
// messages as text, page answers cached per (page, seq, class, from).

import (
	"bytes"
	"compress/flate"
	"encoding/json"
	"fmt"
	"io"
	"reflect"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	dto "github.com/prometheus/client_model/go"

	"bbb-whiteboard-server2/internal/compress"
	"bbb-whiteboard-server2/internal/frame"
	"bbb-whiteboard-server2/internal/gateway"
	"bbb-whiteboard-server2/internal/lifecycle"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/meeting/meetingtest"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/preview"
	"bbb-whiteboard-server2/internal/tick"
	"bbb-whiteboard-server2/internal/tiers"
)

const b4sTickMs = 50

// allOn is every capability offered with the tick, the tiers and shared compression on.
func b4sAllOn() meeting.ProtocolOptions {
	return meeting.ProtocolOptions{
		Offered:   []string{"batch", "preview-delta", "view", "deflate"},
		Lifecycle: lifecycle.Settings{Enabled: false},
		Tick:      tick.Settings{Enabled: true, MinMs: b4sTickMs, MaxMs: 250, TargetLoad: 0.5, InitialFrameUs: 60, SliceSockets: 100},
		Preview:   preview.Settings{MaxBytesPerStreamPerSecond: 4096, TimeoutMs: 2000, ResyncMinIntervalMs: 1000},
		Tiers:     tiers.Settings{Enabled: true, KEditor: 16, KViewer: 8, ViewerPreviewEvery: 4, WriterCapacity: 25},
		Compress:  compress.Settings{Mode: compress.Shared, MinBytes: 1024, Level: 1, OffThreadBytes: 65536, CacheEntries: 64},
	}
}

// protoEnv is an env whose gateway and registry both read the protocol options.
func b4sEnv(t *testing.T, proto meeting.ProtocolOptions, mods ...func(*gateway.Options, *meeting.Options)) *env {
	t.Helper()
	return newEnv(t, func(o *gateway.Options) {
		o.Protocol = proto
		for _, m := range mods {
			m(o, nil)
		}
	}, func(o *meeting.Options) {
		o.Protocol = proto
		for _, m := range mods {
			m(nil, o)
		}
	})
}

// wmsg is one message as the client got it: text or binary with its prefix.
type b4sMsg struct {
	binary bool
	data   []byte
}

func (m b4sMsg) prefix() byte {
	if m.binary && len(m.data) > 0 {
		return m.data[0]
	}
	return 0xff
}

// text is the JSON text of the message (a binary one decoded through its prefix).
func (m b4sMsg) text(t *testing.T) []byte {
	t.Helper()
	if !m.binary {
		return m.data
	}
	if len(m.data) == 0 {
		t.Fatalf("a binary frame without a prefix")
	}
	switch m.data[0] {
	case frame.PrefixJSON:
		return m.data[1:]
	case frame.PrefixDeflate:
		out, err := io.ReadAll(flate.NewReader(bytes.NewReader(m.data[1:])))
		if err != nil {
			t.Fatalf("a 0x01 frame does not inflate: %v", err)
		}
		return out
	}
	t.Fatalf("a binary frame with the reserved prefix %#x", m.data[0])
	return nil
}

func (m b4sMsg) form() string {
	switch {
	case m.binary:
		return fmt.Sprintf("bin(0x%02x)", m.prefix())
	case bytes.HasPrefix(m.data, []byte(`{"t":"batch","ts":`)):
		return "env"
	default:
		return "text"
	}
}

// wire reads both text and binary messages of a wsClient (whose tryNext refuses binary frames).
type b4sWire struct{ *wsClient }

func (w b4sWire) tryNextMsg(wait time.Duration) (b4sMsg, bool) {
	timer := time.NewTimer(wait)
	defer timer.Stop()
	for {
		w.mu.Lock()
		if w.cursor < len(w.msgs) {
			m := b4sMsg{binary: w.binary[w.cursor], data: w.msgs[w.cursor]}
			w.cursor++
			w.mu.Unlock()
			return m, true
		}
		ch := w.change
		closed := w.closed
		w.mu.Unlock()
		if closed {
			return b4sMsg{}, false
		}
		select {
		case <-ch:
		case <-timer.C:
			return b4sMsg{}, false
		}
	}
}

func (w b4sWire) nextMsg() b4sMsg {
	w.t.Helper()
	m, ok := w.tryNextMsg(meetingtest.Wait)
	if !ok {
		w.t.Fatalf("%s: no message within %v", w.user, meetingtest.Wait)
	}
	return m
}

// drain collects the messages that arrive until none comes for Quiet.
func (w b4sWire) drain() []b4sMsg {
	var out []b4sMsg
	for {
		m, ok := w.tryNextMsg(meetingtest.Quiet)
		if !ok {
			return out
		}
		out = append(out, m)
	}
}

// quietWire fails when a message arrives within Quiet.
func (w b4sWire) quietWire(why string) {
	w.t.Helper()
	if m, ok := w.tryNextMsg(meetingtest.Quiet); ok {
		w.t.Fatalf("%s: %s got %s %.120s", why, w.user, m.form(), m.text(w.t))
	}
}

// helloWith sends a hello asking for features (an empty list asks for none; nil is a legacy hello).
func (w b4sWire) helloWith(features []string) map[string]any {
	w.t.Helper()
	msg := map[string]any{"t": "hello", "protocol": 1, "clientId": "client-" + w.user}
	if features != nil {
		msg["features"] = features
	}
	b, _ := json.Marshal(msg)
	w.send(string(b))
	m := w.nextMsg()
	f := decode(w.t, m.text(w.t))
	if f["t"] != "welcome" {
		w.t.Fatalf("%s: expected welcome, got %v", w.user, f)
	}
	return f
}

// wpart is a v1 message of the wire, envelopes flattened.
type b4sPart struct {
	m      map[string]any
	msg    int
	binary bool
	env    bool
	prefix byte
}

func (p b4sPart) t() string { s, _ := p.m["t"].(string); return s }

func b4sParts(t *testing.T, msgs []b4sMsg) []b4sPart {
	t.Helper()
	var out []b4sPart
	for i, m := range msgs {
		items, err := frame.DecodeServerFrame(m.data, m.binary)
		if err != nil {
			t.Fatalf("message %d does not decode (%v): %.120q", i, err, m.data)
		}
		env := bytes.HasPrefix(m.text(t), []byte(`{"t":"batch","ts":`))
		for _, it := range items {
			out = append(out, b4sPart{m: it, msg: i, binary: m.binary, env: env, prefix: m.prefix()})
		}
	}
	return out
}

func b4sOfType(parts []b4sPart, kind string) []b4sPart {
	var out []b4sPart
	for _, p := range parts {
		if p.t() == kind {
			out = append(out, p)
		}
	}
	return out
}

func b4sTypes(parts []b4sPart) []string {
	out := make([]string, len(parts))
	for i, p := range parts {
		out[i] = p.t()
	}
	return out
}

func b4sElementIDs(parts []b4sPart) []string {
	var out []string
	for _, p := range parts {
		list, _ := p.m["elements"].([]any)
		for _, e := range list {
			m, _ := e.(map[string]any)
			id, _ := m["id"].(string)
			out = append(out, id)
		}
	}
	return out
}

func b4sPreviewItems(parts []b4sPart) []map[string]any {
	var out []map[string]any
	for _, p := range b4sOfType(parts, "previews") {
		list, _ := p.m["previews"].([]any)
		for _, it := range list {
			m, _ := it.(map[string]any)
			out = append(out, m)
		}
	}
	return out
}

func b4sForms(msgs []b4sMsg) string {
	out := make([]string, len(msgs))
	for i, m := range msgs {
		out[i] = m.form()
	}
	return strings.Join(out, ",")
}

// advance moves the meetings' clock one tick and lets the actors run.
func (e *env) b4sAdvance() {
	e.mclk.Advance(b4sTickMs * time.Millisecond)
	time.Sleep(2 * time.Millisecond)
}

// connect dials, says hello with features and subscribes to page1; the page answer (a tick item)
// and the first layer are read and dropped.
func (e *env) b4sConnect(user string, features []string) (b4sWire, map[string]any) {
	e.t.Helper()
	w := b4sWire{e.dial(user, "")}
	welcome := w.helloWith(features)
	w.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q}`, page1))
	deadline := time.Now().Add(meetingtest.Wait)
	for time.Now().Before(deadline) {
		e.b4sAdvance()
		for _, p := range b4sParts(e.t, w.drain()) {
			if p.t() == "page" && p.m["complete"] == true {
				e.b4sAdvance()
				w.drain()
				return w, welcome
			}
		}
	}
	e.t.Fatalf("%s: no complete page answer", user)
	return w, welcome
}

func (e *env) b4sCommit(w b4sWire, txID string, ids ...string) {
	e.t.Helper()
	changes := make([]string, len(ids))
	for i, id := range ids {
		changes[i] = createChange(id, "a"+id)
	}
	// Counted before the send: the write may land before the send returns.
	writes := len(e.st.Writes())
	w.send(commitText(txID, page1, changes...))
	e.st.WaitWrites(e.t, writes+1)
	e.st.PersistAll()
	time.Sleep(meetingtest.Quiet / 2)
}

func b4sCounter(c prometheus.Counter) float64 {
	var d dto.Metric
	if err := c.Write(&d); err != nil {
		return -1
	}
	return d.GetCounter().GetValue()
}

func b4sCounterVec(v *prometheus.CounterVec, labels ...string) float64 {
	return b4sCounter(v.WithLabelValues(labels...))
}

var b4sBase = []preview.Point{{0, 0}, {1.26, 2.34}, {2.5, 3.5}}

func b4sFreedrawJSON(id string, points []preview.Point) string {
	parts := make([]string, len(points))
	for i, p := range points {
		parts[i] = fmt.Sprintf("[%v,%v]", p[0], p[1])
	}
	return fmt.Sprintf(`{"id":%q,"type":"freedraw","x":100,"y":200,"width":10,"height":10,"angle":0,"strokeColor":"#1e1e1e","opacity":100,"version":1,"versionNonce":1,"isDeleted":false,"index":"a1","points":[%s],"pressures":[],"simulatePressure":true}`, id, strings.Join(parts, ","))
}

func b4sKeyframeText(id string, points []preview.Point) string {
	return fmt.Sprintf(`{"t":"preview","pageId":%q,"element":%s}`, page1, b4sFreedrawJSON(id, points))
}

func b4sDeltaText(id string, from int, pts []int64) string {
	parts := make([]string, len(pts))
	for i, n := range pts {
		parts[i] = fmt.Sprint(n)
	}
	return fmt.Sprintf(`{"t":"preview","pageId":%q,"id":%q,"from":%d,"pts":[%s]}`, page1, id, from, strings.Join(parts, ","))
}

func b4sUnknownMessage(t *testing.T, w b4sWire, kind string) {
	t.Helper()
	m := w.nextMsg()
	want := fmt.Sprintf(`{"t":"error","code":"unknown-message","message":"unknown message type %s"}`, kind)
	if m.binary || string(m.data) != want {
		t.Fatalf("%s: got %s %s, want %s", w.user, m.form(), m.data, want)
	}
}

// ---------------------------------------------------------------------------------------------

func TestB4WelcomeFeatures(t *testing.T) {
	asked := []string{"deflate", "view", "preview-delta", "batch", "nope"}
	cases := []struct {
		name  string
		proto func() meeting.ProtocolOptions
		want  []any
		hints bool
	}{
		{"all on: the intersection, in the order of offered", b4sAllOn, []any{"batch", "preview-delta", "view", "deflate"}, true},
		{"tiers off: no view", func() meeting.ProtocolOptions { p := b4sAllOn(); p.Tiers.Enabled = false; return p }, []any{"batch", "preview-delta", "deflate"}, true},
		{"mode legacy: no deflate", func() meeting.ProtocolOptions { p := b4sAllOn(); p.Compress.Mode = compress.Legacy; return p }, []any{"batch", "preview-delta", "view"}, true},
		{"not offered: nothing of it", func() meeting.ProtocolOptions { p := b4sAllOn(); p.Offered = []string{"batch"}; return p }, []any{"batch"}, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := b4sEnv(t, c.proto())
			before := b4sCounterVec(metrics.FeaturesGranted, "deflate")
			w := b4sWire{e.dial("writer", "")}
			welcome := w.helloWith(asked)
			if !reflect.DeepEqual(welcome["features"], c.want) {
				t.Fatalf("features %v, want %v", welcome["features"], c.want)
			}
			if welcome["tickMs"] != json.Number("50") {
				t.Fatalf("tickMs %v", welcome["tickMs"])
			}
			_, hasInterval := welcome["previewIntervalMs"]
			if hasInterval != c.hints {
				t.Fatalf("previewIntervalMs present %v, want %v (%v)", hasInterval, c.hints, welcome)
			}
			grantedDeflate := 0.0
			for _, f := range c.want {
				if f == "deflate" {
					grantedDeflate = 1
				}
			}
			if b4sCounterVec(metrics.FeaturesGranted, "deflate")-before != grantedDeflate {
				t.Fatalf("wb_features_granted_total{feature=deflate} moved by %v", b4sCounterVec(metrics.FeaturesGranted, "deflate")-before)
			}
			// Asked without a capability: not granted (the intersection, M0).
			p := b4sWire{e.dial("writer2", "")}
			if got := p.helloWith([]string{"batch"})["features"]; !reflect.DeepEqual(got, []any{"batch"}) && len(c.want) > 0 {
				t.Fatalf("batch only: %v", got)
			}
			// A legacy hello: a welcome without features; a hello with an empty list: features [].
			l := b4sWire{e.dial("viewer", "")}
			if _, has := l.helloWith(nil)["features"]; has {
				t.Fatalf("a legacy welcome carries features")
			}
			n := b4sWire{e.dial("mod", "")}
			if got := n.helloWith([]string{})["features"]; got == nil || len(got.([]any)) != 0 {
				t.Fatalf("an empty features list: %v", got)
			}
		})
	}
	// The tick off: none of batch, preview-delta, view, deflate; with nothing offered and the life
	// off, the welcome is V0's exactly.
	t.Run("tick off", func(t *testing.T) {
		p := b4sAllOn()
		p.Tick.Enabled = false
		e := b4sEnv(t, p)
		w := b4sWire{e.dial("writer", "")}
		welcome := w.helloWith(asked)
		if got, _ := welcome["features"].([]any); len(got) != 0 {
			t.Fatalf("nothing without the tick: %v", got)
		}
		if _, has := welcome["tickMs"]; has {
			t.Fatalf("tickMs without the tick")
		}
	})
	t.Run("all flags off", func(t *testing.T) {
		p := b4sAllOn()
		p.Offered = nil
		p.Tick.Enabled = false
		p.Tiers.Enabled = false
		p.Compress.Mode = compress.Legacy
		e := b4sEnv(t, p)
		w := b4sWire{e.dial("writer", "")}
		w.send(`{"t":"hello","protocol":1,"clientId":"client-writer","features":["batch","view"]}`)
		m := w.nextMsg()
		want := `{"t":"welcome","userId":"writer","seq":0,"permissions":{"canWrite":true,"canEditOthers":false,"hideOthers":false}}`
		if m.binary || string(m.data) != want {
			t.Fatalf("the V0 welcome:\n  %s\nwant\n  %s", m.data, want)
		}
		w.send(fmt.Sprintf(`{"t":"view","pageId":%q,"visible":false}`, page1))
		b4sUnknownMessage(t, w, "view")
	})
}

func TestB4ViewLayerSeqAndUnknown(t *testing.T) {
	e := b4sEnv(t, b4sAllOn())
	viewFeatures := []string{"batch", "preview-delta", "view"}
	writer := b4sWire{e.dial("writer", "")}
	writer.helloWith(viewFeatures)
	writer.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q}`, page1))
	// The layer after the welcome, in a batch envelope of the next tick, after the page answer.
	var got []b4sPart
	deadline := time.Now().Add(meetingtest.Wait)
	for time.Now().Before(deadline) && len(b4sOfType(got, "layer")) == 0 {
		e.b4sAdvance()
		got = append(got, b4sParts(t, writer.drain())...)
	}
	layers := b4sOfType(got, "layer")
	if len(layers) != 1 || !layers[0].env || layers[0].binary {
		t.Fatalf("one layer in a text envelope: %v", b4sTypes(got))
	}
	if layers[0].m["layer"] != "editor" || layers[0].m["reason"] != "write-access" || layers[0].m["previewStreams"] != json.Number("16") || layers[0].m["tickMs"] != json.Number("50") || layers[0].m["previewIntervalMs"] != json.Number("50") {
		t.Fatalf("layer %v", layers[0].m)
	}
	viewer, _ := e.b4sConnect("viewer", viewFeatures)
	// Hidden: the layer passive in the next tick; a commit brings a seq item only.
	viewer.send(fmt.Sprintf(`{"t":"view","pageId":%q,"visible":false}`, page1))
	time.Sleep(meetingtest.Quiet / 2)
	viewer.quietWire("the layer waits for the tick")
	e.b4sAdvance()
	hidden := b4sParts(t, viewer.drain())
	if !reflect.DeepEqual(b4sTypes(hidden), []string{"layer"}) || hidden[0].m["layer"] != "passive" || hidden[0].m["reason"] != "hidden" {
		t.Fatalf("the layer passive: %v", b4sTypes(hidden))
	}
	e.b4sCommit(writer, "c-1", "e1")
	e.b4sAdvance()
	seq := b4sParts(t, viewer.drain())
	if !reflect.DeepEqual(b4sTypes(seq), []string{"seq"}) || seq[0].m["pageId"] != page1 || len(seq[0].m) != 3 {
		t.Fatalf("a seq item only: %v", b4sTypes(seq))
	}
	ack := b4sOfType(b4sParts(t, writer.drain()), "ack")
	if len(ack) != 1 || ack[0].m["seq"] != seq[0].m["seq"] {
		t.Fatalf("the seq of the page after the commit: %v vs %v", seq[0].m, ack)
	}
	// From a socket without the capability: unknown-message, and it stays a reader of elements.
	plain, _ := e.b4sConnect("writer2", []string{"batch", "preview-delta"})
	plain.send(fmt.Sprintf(`{"t":"view","pageId":%q,"visible":false}`, page1))
	b4sUnknownMessage(t, plain, "view")
	old := b4sWire{e.dial("mod", "")}
	old.helloWith(nil)
	old.send(fmt.Sprintf(`{"t":"view","pageId":%q,"visible":false}`, page1))
	b4sUnknownMessage(t, old, "view")
	e.b4sCommit(writer, "c-2", "e2")
	e.b4sAdvance()
	if got := b4sElementIDs(b4sOfType(b4sParts(t, plain.drain()), "elements")); !reflect.DeepEqual(got, []string{"e2"}) {
		t.Fatalf("the socket without view is not passive: %v", got)
	}
	// A malformed view from a view socket: ignored without an answer, as onView of connection.ts
	// ignores a view without a boolean visible (not unknown-message either).
	viewer.send(fmt.Sprintf(`{"t":"view","pageId":%q}`, page1))
	for _, m := range viewer.drain() {
		if !m.binary && bytes.Contains(m.data, []byte(`"t":"error"`)) {
			t.Fatalf("a malformed view: %s", m.data)
		}
	}
}

func TestB4ViewAndUnsubscribeWithTheTiersOff(t *testing.T) {
	p := b4sAllOn()
	p.Tiers.Enabled = false
	e := b4sEnv(t, p)
	viewer, welcome := e.b4sConnect("viewer", []string{"batch", "preview-delta", "view"})
	if !reflect.DeepEqual(welcome["features"], []any{"batch", "preview-delta"}) {
		t.Fatalf("features %v", welcome["features"])
	}
	viewer.send(fmt.Sprintf(`{"t":"view","pageId":%q,"visible":false}`, page1))
	b4sUnknownMessage(t, viewer, "view")
	// unsubscribe: unknown without the tiers, even with features; the page stays.
	viewer.send(fmt.Sprintf(`{"t":"unsubscribe","pageId":%q}`, page1))
	b4sUnknownMessage(t, viewer, "unsubscribe")
	writer, _ := e.b4sConnect("writer", []string{"batch"})
	e.b4sCommit(writer, "c-1", "a")
	e.b4sAdvance()
	if got := b4sElementIDs(b4sOfType(b4sParts(t, viewer.drain()), "elements")); !reflect.DeepEqual(got, []string{"a"}) {
		t.Fatalf("still subscribed: %v", got)
	}
}

func TestB4Unsubscribe(t *testing.T) {
	e := b4sEnv(t, b4sAllOn())
	writer, _ := e.b4sConnect("writer", []string{"batch", "preview-delta", "view"})
	batchOnly, welcome := e.b4sConnect("viewer", []string{"batch"})
	if !reflect.DeepEqual(welcome["features"], []any{"batch"}) {
		t.Fatalf("features, without view: %v", welcome["features"])
	}
	old := b4sWire{e.dial("mod", "")}
	old.helloWith(nil)
	old.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q}`, page1))
	for i := 0; i < 3; i++ {
		e.b4sAdvance()
	}
	old.drain()
	// Accepted from any socket whose welcome carried features while the tiers are on.
	batchOnly.send(fmt.Sprintf(`{"t":"unsubscribe","pageId":%q}`, page1))
	e.b4sAdvance()
	batchOnly.quietWire("no error for an unsubscribe with features")
	// A legacy socket: error unknown-message, and it stays subscribed.
	old.send(fmt.Sprintf(`{"t":"unsubscribe","pageId":%q}`, page1))
	b4sUnknownMessage(t, old, "unsubscribe")
	e.b4sCommit(writer, "c-1", "a")
	e.b4sAdvance()
	batchOnly.quietWire("nothing for an unsubscribed page")
	if got := b4sElementIDs(b4sOfType(b4sParts(t, old.drain()), "elements")); !reflect.DeepEqual(got, []string{"a"}) {
		t.Fatalf("the legacy socket stays subscribed: %v", got)
	}
	// Subscribing again restores the page.
	batchOnly.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q}`, page1))
	var pages []b4sPart
	for i := 0; i < 4 && len(pages) == 0; i++ {
		e.b4sAdvance()
		pages = b4sOfType(b4sParts(t, batchOnly.drain()), "page")
	}
	if !reflect.DeepEqual(b4sElementIDs(pages), []string{"a"}) {
		t.Fatalf("the page answer: %v", b4sElementIDs(pages))
	}
}

func TestB4PreviewResync(t *testing.T) {
	// The readers are viewers: with the cadence of the default tiers their previews would come every
	// fourth tick; this test is about the forms, not the cadence (M4).
	p := b4sAllOn()
	p.Tiers.ViewerPreviewEvery = 1
	e := b4sEnv(t, p)
	deltaFeatures := []string{"batch", "preview-delta"}
	writer, _ := e.b4sConnect("writer", deltaFeatures)
	reader, _ := e.b4sConnect("viewer", deltaFeatures)
	reader2, _ := e.b4sConnect("mod", deltaFeatures)
	writer.send(b4sKeyframeText("f1", b4sBase))
	time.Sleep(meetingtest.Quiet / 2)
	e.b4sAdvance()
	items := b4sPreviewItems(b4sParts(t, reader.drain()))
	if len(items) != 1 || items[0]["k"] != json.Number("1") {
		t.Fatalf("the keyframe: %v", items)
	}
	s, _ := items[0]["s"].(json.Number)
	reader2.drain()
	writer.drain()
	before := struct{ resync, kf float64 }{b4sCounter(metrics.PreviewResync), b4sCounterVec(metrics.PreviewKeyframes, "resync")}
	reader.send(fmt.Sprintf(`{"t":"previewResync","pageId":%q,"s":%s}`, page1, s))
	time.Sleep(meetingtest.Quiet / 2)
	reader.quietWire("the keyframe waits for the tick")
	e.b4sAdvance()
	got := b4sPreviewItems(b4sParts(t, reader.drain()))
	if len(got) != 1 || got[0]["k"] != json.Number("1") || got[0]["s"] != s || got[0]["id"] != "f1" {
		t.Fatalf("one keyframe: %v", got)
	}
	reader2.quietWire("personal: the other reader gets nothing")
	if b4sCounter(metrics.PreviewResync)-before.resync != 1 {
		t.Fatalf("wb_preview_resync_total counts the ask")
	}
	if b4sCounterVec(metrics.PreviewKeyframes, "resync")-before.kf != 1 {
		t.Fatalf("wb_preview_keyframes_total{reason=resync}")
	}
	// A second ask for the same stream within the second: counted, no second keyframe.
	reader.send(fmt.Sprintf(`{"t":"previewResync","pageId":%q,"s":%s}`, page1, s))
	time.Sleep(meetingtest.Quiet / 2)
	e.b4sAdvance()
	reader.quietWire("throttled: at most one per stream per second per socket")
	if b4sCounter(metrics.PreviewResync)-before.resync != 2 {
		t.Fatalf("every previewResync is counted")
	}
	// A second later: answered again.
	e.gclk.Advance(1001 * time.Millisecond)
	reader.send(fmt.Sprintf(`{"t":"previewResync","pageId":%q,"s":%s}`, page1, s))
	time.Sleep(meetingtest.Quiet / 2)
	e.b4sAdvance()
	if got := b4sPreviewItems(b4sParts(t, reader.drain())); len(got) != 1 || got[0]["k"] != json.Number("1") {
		t.Fatalf("after resyncMinIntervalMs: a keyframe again: %v", got)
	}
	// A handle nobody has: ignored (still counted).
	reader.send(fmt.Sprintf(`{"t":"previewResync","pageId":%q,"s":999}`, page1))
	time.Sleep(meetingtest.Quiet / 2)
	e.b4sAdvance()
	reader.quietWire("an unknown handle brings nothing")
	if b4sCounter(metrics.PreviewResync)-before.resync != 4 {
		t.Fatalf("counted: %v", b4sCounter(metrics.PreviewResync)-before.resync)
	}
	// From a socket without preview-delta: unknown-message.
	plain, _ := e.b4sConnect("writer2", []string{"batch"})
	plain.send(fmt.Sprintf(`{"t":"previewResync","pageId":%q,"s":%s}`, page1, s))
	b4sUnknownMessage(t, plain, "previewResync")
}

func TestB4PreviewFormsAndDrops(t *testing.T) {
	p := b4sAllOn()
	p.Preview.MaxBytesPerStreamPerSecond = 64
	// The reader is a viewer: every tick, the cadence is not what this test is about (M4).
	p.Tiers.ViewerPreviewEvery = 1
	e := b4sEnv(t, p, func(g *gateway.Options, m *meeting.Options) {
		if g != nil {
			g.MaxElementBytes = 600
			g.MaxPreviewsPerSecond = 1000
		}
		if m != nil {
			m.Limits.MaxElementBytes = 600
		}
	})
	deltaFeatures := []string{"batch", "preview-delta"}
	writer, _ := e.b4sConnect("writer", deltaFeatures)
	reader, _ := e.b4sConnect("viewer", deltaFeatures)
	plain, _ := e.b4sConnect("writer2", []string{"batch"})
	dropped := func(reason string) float64 { return b4sCounterVec(metrics.PreviewsDropped, reason) }
	before := map[string]float64{"out-of-order": dropped("out-of-order"), "bytes-rate": dropped("bytes-rate"), "too-large": dropped("too-large")}
	writer.send(b4sKeyframeText("f1", b4sBase))
	time.Sleep(meetingtest.Quiet / 2)
	e.b4sAdvance()
	items := b4sPreviewItems(b4sParts(t, reader.drain()))
	if len(items) != 1 || items[0]["k"] != json.Number("1") {
		t.Fatalf("the keyframe: %v", items)
	}
	s := items[0]["s"]
	plain.drain()
	writer.drain()
	// A gap: dropped and counted.
	writer.send(b4sDeltaText("f1", 5, []int64{10, 10}))
	time.Sleep(meetingtest.Quiet / 2)
	e.b4sAdvance()
	reader.quietWire("a dropped delta reaches nobody")
	if dropped("out-of-order")-before["out-of-order"] != 1 {
		t.Fatalf("wb_previews_dropped_total{reason=out-of-order}")
	}
	// In order and small: relayed as {s, from, pts}.
	writer.send(b4sDeltaText("f1", 3, []int64{10, 10}))
	time.Sleep(meetingtest.Quiet / 2)
	e.b4sAdvance()
	got := b4sPreviewItems(b4sParts(t, reader.drain()))
	if len(got) != 1 || got[0]["s"] != s || got[0]["from"] != json.Number("3") {
		t.Fatalf("relayed: %v", got)
	}
	// A set and an end.
	writer.send(fmt.Sprintf(`{"t":"preview","pageId":%q,"id":"f1","set":{"strokeColor":"#00ff00"}}`, page1))
	time.Sleep(meetingtest.Quiet / 2)
	e.b4sAdvance()
	got = b4sPreviewItems(b4sParts(t, reader.drain()))
	if len(got) != 1 || got[0]["s"] != s || !reflect.DeepEqual(got[0]["set"], map[string]any{"strokeColor": "#00ff00"}) {
		t.Fatalf("the set item: %v", got)
	}
	// A burst past 64 bytes within the second: the stream ends.
	burst := make([]int64, 40)
	for i := range burst {
		burst[i] = 10
	}
	writer.send(b4sDeltaText("f1", 4, burst))
	time.Sleep(meetingtest.Quiet / 2)
	e.b4sAdvance()
	got = b4sPreviewItems(b4sParts(t, reader.drain()))
	if len(got) != 1 || got[0]["s"] != s || got[0]["end"] != json.Number("1") {
		t.Fatalf("the stream ends: %v", got)
	}
	if dropped("bytes-rate")-before["bytes-rate"] != 1 {
		t.Fatalf("wb_previews_dropped_total{reason=bytes-rate}")
	}
	// A delta form from a socket without preview-delta: ignored silently, nothing relayed. What the
	// plain socket got of the writer's stream so far (its v1 items) is not what this checks.
	plain.drain()
	plain.send(b4sDeltaText("f1", 0, []int64{0, 0}))
	time.Sleep(meetingtest.Quiet / 2)
	plain.quietWire("no error for a delta of a socket without preview-delta")
	e.b4sAdvance()
	reader.quietWire("nothing relayed")
	// A keyframe over maxElementBytes: dropped as too-large.
	writer.send(b4sKeyframeText("f9", make([]preview.Point, 80)))
	time.Sleep(meetingtest.Quiet / 2)
	e.b4sAdvance()
	reader.quietWire("a keyframe over maxElementBytes reaches nobody")
	if dropped("too-large")-before["too-large"] != 1 {
		t.Fatalf("wb_previews_dropped_total{reason=too-large}")
	}
	// end:true of a live stream, then a new keyframe with a fresh handle.
	writer.send(b4sKeyframeText("f2", b4sBase))
	time.Sleep(meetingtest.Quiet / 2)
	e.b4sAdvance()
	got = b4sPreviewItems(b4sParts(t, reader.drain()))
	if len(got) != 1 || got[0]["k"] != json.Number("1") || got[0]["s"] == s {
		t.Fatalf("a fresh handle: %v", got)
	}
	writer.send(fmt.Sprintf(`{"t":"preview","pageId":%q,"id":"f2","end":true}`, page1))
	time.Sleep(meetingtest.Quiet / 2)
	e.b4sAdvance()
	if got = b4sPreviewItems(b4sParts(t, reader.drain())); len(got) != 1 || got[0]["end"] != json.Number("1") {
		t.Fatalf("end:true: %v", got)
	}
}

func TestB4BinaryFramesOnlyToDeflateSockets(t *testing.T) {
	e := b4sEnv(t, b4sAllOn())
	deflateFeatures := []string{"batch", "preview-delta", "deflate"}
	writer, welcome := e.b4sConnect("writer", deflateFeatures)
	if !reflect.DeepEqual(welcome["features"], []any{"batch", "preview-delta", "deflate"}) {
		t.Fatalf("features %v", welcome["features"])
	}
	reader, _ := e.b4sConnect("viewer", deflateFeatures)
	plain, _ := e.b4sConnect("mod", []string{"batch", "preview-delta"})
	before := struct{ viewerTrue, viewerFalse, editorFalse, compressed float64 }{
		b4sCounterVec(metrics.BytesWire, "viewer", "true"), b4sCounterVec(metrics.BytesWire, "viewer", "false"),
		b4sCounterVec(metrics.BytesWire, "editor", "false"), b4sCounterVec(metrics.CompressFrames, "shared", "compressed"),
	}
	ids := []string{"b1", "b2", "b3", "b4", "b5", "b6", "b7", "b8", "b9", "b10"}
	e.b4sCommit(writer, "big-1", ids...)
	e.b4sAdvance()
	pm := plain.drain()
	if len(pm) != 1 || pm[0].binary {
		t.Fatalf("plain: one text message: %s", b4sForms(pm))
	}
	sharedText := pm[0].data
	if len(sharedText) < 1024 {
		t.Fatalf("the fixture is over minBytes (%d)", len(sharedText))
	}
	rm := reader.drain()
	if len(rm) != 1 || !rm[0].binary || rm[0].prefix() != 0x01 {
		t.Fatalf("reader: one 0x01 frame: %s", b4sForms(rm))
	}
	if !bytes.Equal(rm[0].text(t), sharedText) {
		t.Fatalf("the reader decodes the very text the plain socket got")
	}
	if len(rm[0].data) >= 1+len(sharedText) {
		t.Fatalf("smaller on the wire")
	}
	wm := writer.drain()
	if len(wm) != 2 || !wm[0].binary || wm[0].prefix() != 0x01 || wm[1].binary {
		t.Fatalf("writer: the shared 0x01 frame, then the personal text: %s", b4sForms(wm))
	}
	if !bytes.Equal(wm[0].data, rm[0].data) {
		t.Fatalf("the same bytes for every socket of the page")
	}
	if !reflect.DeepEqual(b4sTypes(b4sParts(t, wm)), []string{"elements", "ack"}) {
		t.Fatalf("I1 across a binary and a text frame: %v", b4sTypes(b4sParts(t, wm)))
	}
	if b4sCounterVec(metrics.BytesWire, "viewer", "true")-before.viewerTrue != float64(len(rm[0].data)) {
		t.Fatalf("wb_bytes_wire_total{tier=viewer,compressed=true}: %v, want %d", b4sCounterVec(metrics.BytesWire, "viewer", "true")-before.viewerTrue, len(rm[0].data))
	}
	if b4sCounterVec(metrics.BytesWire, "viewer", "false") != before.viewerFalse {
		t.Fatalf("nothing uncompressed went to the viewer")
	}
	if got := b4sCounterVec(metrics.BytesWire, "editor", "false") - before.editorFalse; got != float64(len(pm[0].data)+len(wm[1].data)) {
		t.Fatalf("wb_bytes_wire_total{tier=editor,compressed=false}: %v, want the plain socket's text and the author's personal message %d", got, len(pm[0].data)+len(wm[1].data))
	}
	if b4sCounterVec(metrics.CompressFrames, "shared", "compressed")-before.compressed != 1 {
		t.Fatalf("one compression")
	}
	// A small shared text: a 0x00 frame; the plain socket text, never binary.
	e.b4sCommit(writer, "small-1", "s")
	e.b4sAdvance()
	sm := reader.drain()
	if len(sm) != 1 || sm[0].prefix() != 0x00 {
		t.Fatalf("reader small: %s", b4sForms(sm))
	}
	spm := plain.drain()
	if len(spm) != 1 || spm[0].binary || !bytes.Equal(sm[0].data[1:], spm[0].data) {
		t.Fatalf("the payload is the plain text: %s", b4sForms(spm))
	}
	swm := writer.drain()
	if len(swm) != 2 || swm[0].prefix() != 0x00 || swm[1].binary {
		t.Fatalf("writer small: %s", b4sForms(swm))
	}
}

func TestB4PageAnswersOfDeflateSocketsAreCached(t *testing.T) {
	e := b4sEnv(t, b4sAllOn(), func(g *gateway.Options, m *meeting.Options) {
		if m != nil {
			m.PageChunkSize = 50
		}
	})
	deflateFeatures := []string{"batch", "preview-delta", "deflate"}
	writer, _ := e.b4sConnect("writer", deflateFeatures)
	ids := []string{"b1", "b2", "b3", "b4", "b5", "b6", "b7", "b8", "b9", "b10"}
	e.b4sCommit(writer, "big-1", ids...)
	e.b4sAdvance()
	writer.drain()
	before := struct {
		compressed, hit float64
	}{b4sCounterVec(metrics.CompressFrames, "page", "compressed"), b4sCounterVec(metrics.CompressFrames, "page", "cache_hit")}
	// subscriber dials, says hello and subscribes; the page answer frame is returned.
	subscriber := func(user string, features []string, sinceSeq int64) (b4sWire, b4sMsg, []b4sPart) {
		t.Helper()
		w := b4sWire{e.dial(user, "")}
		w.helloWith(features)
		if sinceSeq >= 0 {
			w.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q,"sinceSeq":%d}`, page1, sinceSeq))
		} else {
			w.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q}`, page1))
		}
		deadline := time.Now().Add(meetingtest.Wait)
		var msgs []b4sMsg
		for time.Now().Before(deadline) {
			e.b4sAdvance()
			msgs = append(msgs, w.drain()...)
			parts := b4sParts(t, msgs)
			pages := b4sOfType(parts, "page")
			if len(pages) == 1 && pages[0].m["complete"] == true {
				return w, msgs[pages[0].msg], parts
			}
			if len(pages) > 1 {
				t.Fatalf("%s: one chunk (pageChunkSize 50): %v", user, b4sTypes(parts))
			}
		}
		t.Fatalf("%s: no page answer", user)
		return w, b4sMsg{}, nil
	}
	_, fa, pa := subscriber("viewer", deflateFeatures, -1)
	if !fa.binary || fa.prefix() != 0x01 {
		t.Fatalf("a: the page chunk as a 0x01 frame: %s", fa.form())
	}
	if len(fa.text(t)) < 1024 {
		t.Fatalf("the fixture is over minBytes")
	}
	if got := b4sElementIDs(b4sOfType(pa, "page")); !reflect.DeepEqual(b4sSortedCopy(got), b4sSortedCopy(ids)) {
		t.Fatalf("the snapshot: %v", got)
	}
	// The chunk is a bare page frame, outside any envelope (M5-SPEC section 6).
	var pageMsg map[string]any
	_ = json.Unmarshal(fa.text(t), &pageMsg)
	if pageMsg["t"] != "page" {
		t.Fatalf("a bare page frame, got %v", pageMsg["t"])
	}
	// The welcome and anything personal are text.
	for _, p := range pa {
		if p.t() != "page" && p.binary {
			t.Fatalf("a personal %s as a binary frame", p.t())
		}
	}
	// viewer2 and viewer3 are not in the snapshot: they get the default record on attach (no write
	// access, not locked), the full visibility class like viewer.
	_, fb, _ := subscriber("viewer2", deflateFeatures, -1)
	if !fb.binary || !bytes.Equal(fb.data, fa.data) {
		t.Fatalf("the second socket got the cached frame: %s", fb.form())
	}
	if b4sCounterVec(metrics.CompressFrames, "page", "compressed")-before.compressed != 1 {
		t.Fatalf("wb_compress_frames_total{kind=page,result=compressed}: once")
	}
	if b4sCounterVec(metrics.CompressFrames, "page", "cache_hit")-before.hit != 1 {
		t.Fatalf("wb_compress_frames_total{kind=page,result=cache_hit}: the second socket")
	}
	// Another seq: compressed again, no hit.
	e.b4sCommit(writer, "c-z", "z")
	e.b4sAdvance()
	writer.drain()
	_, fc, pc := subscriber("viewer3", deflateFeatures, -1)
	if !fc.binary || fc.prefix() != 0x01 || bytes.Equal(fc.data, fa.data) {
		t.Fatalf("another seq, another frame: %s", fc.form())
	}
	if !b4sContains(b4sElementIDs(b4sOfType(pc, "page")), "z") {
		t.Fatalf("the newer snapshot")
	}
	if b4sCounterVec(metrics.CompressFrames, "page", "compressed")-before.compressed != 2 || b4sCounterVec(metrics.CompressFrames, "page", "cache_hit")-before.hit != 1 {
		t.Fatalf("no hit for another seq")
	}
	// A socket without deflate at that seq: a text page answer, no binary frame.
	_, fe, pe := subscriber("mod", []string{"batch"}, -1)
	if fe.binary {
		t.Fatalf("a socket without deflate got a binary page frame")
	}
	if got := b4sElementIDs(b4sOfType(pe, "page")); !reflect.DeepEqual(b4sSortedCopy(got), b4sSortedCopy(append(append([]string(nil), ids...), "z"))) {
		t.Fatalf("the text page: %v", got)
	}
}

func b4sContains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

func b4sSortedCopy(in []string) []string {
	out := append([]string(nil), in...)
	sort.Strings(out)
	return out
}
