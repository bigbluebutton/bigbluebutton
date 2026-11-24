package meeting_test

// M5 (M5-SPEC section 1 and 6, the M5 block of test/tick-fanout.test.ts) at the meeting actor:
// shared compression over the same wiring, with compress.mode shared. A socket granted deflate gets
// the shared texts of a tick as one compress.Unit (0x01 and the text deflated raw from minBytes, 0x00
// below), its personal messages as text; each shared text is one unit per tick for every socket that
// shares it (compressed once); a text over offThreadBytes is deflated on its own goroutine and the
// writer waits for it; sockets without deflate get text only; mode legacy keeps M4.

import (
	"bytes"
	"encoding/json"
	"fmt"
	"testing"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/compress"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/meeting/meetingtest"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/tiers"
)

func m5Harness(t *testing.T, mods ...func(*meeting.Options)) *harness {
	t.Helper()
	return newHarness(t, append([]func(*meeting.Options){func(o *meeting.Options) {
		o.Protocol = stProtocol("batch", "preview-delta", "view", "deflate")
		o.Protocol.Compress = stCompressShared()
	}}, mods...)...)
}

func stDeflateCaps() *meeting.Caps { return stCaps("batch", "preview-delta", "deflate") }

// big is a commit of ten rectangles: its elements frame is well over minBytes.
var stBig = []string{"b1", "b2", "b3", "b4", "b5", "b6", "b7", "b8", "b9", "b10"}

func stOutcome(kind, result string) float64 {
	return stCounterWith(metrics.CompressFrames, kind, result)
}

func stCompressions(t *testing.T, kind string) uint64 {
	t.Helper()
	n, _ := stHist(t, metrics.CompressSeconds, kind)
	return n
}

// unitOf is the unit of the one binary message of a tick item, checked for its prefix.
func stUnitOf(t *testing.T, name string, tk stTick, n int, prefix byte) *compress.Unit {
	t.Helper()
	if n >= len(tk.msgs) {
		t.Fatalf("%s: message %d of %d: %s", name, n, len(tk.msgs), stMsgShape([]stTick{tk}))
	}
	m := tk.msgs[n]
	if !m.binary || m.unit == nil {
		t.Fatalf("%s: message %d is not a unit: %s", name, n, stMsgShape([]stTick{tk}))
	}
	if len(m.data) == 0 || m.data[0] != prefix {
		t.Fatalf("%s: prefix %#x, want %#x", name, m.data[:1], prefix)
	}
	return m.unit
}

func stTextOf(t *testing.T, name string, m stMsg) []byte {
	t.Helper()
	if !m.binary {
		return m.data
	}
	text, err := stDecodeBinary(m.data)
	if err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	return text
}

func TestM5DeflateSocketGetsBinarySharedAndTextPersonal(t *testing.T) {
	h := m5Harness(t)
	writer := h.stConnect("writer", stDeflateCaps())
	reader := h.stConnect("viewer", stDeflateCaps())
	plain := h.stConnect("mod", stDeltaCaps())
	writer.canPreview(page1)
	before := struct {
		compressed float64
		timed      uint64
		rcount     uint64
		rsum       float64
	}{stOutcome("shared", "compressed"), stCompressions(t, "shared"), 0, 0}
	before.rcount, before.rsum = stHist(t, metrics.SharedFrameReceivers, "shared")
	writer.commitMany("big-1", stBig...)
	writer.keyframe("f1", stBase)
	h.st.WaitWrites(t, 1)
	h.flush()
	h.advance()
	// The plain socket: the shared envelope as text, nothing else.
	pt := plain.nextTick()
	if len(pt.msgs) != 1 || pt.msgs[0].binary {
		t.Fatalf("plain: one text message: %s", stMsgShape([]stTick{pt}))
	}
	sharedText := pt.msgs[0].data
	if len(sharedText) < stCompressShared().MinBytes {
		t.Fatalf("the fixture is over minBytes (%d bytes)", len(sharedText))
	}
	if !stEqualStrings(stTypesOf(stPartsOf(t, []stTick{pt})), []string{"elements", "previews"}) {
		t.Fatalf("plain parts %v", stTypesOf(stPartsOf(t, []stTick{pt})))
	}
	// The deflate reader: the same text, deflated, as one binary unit.
	rt := reader.nextTick()
	if len(rt.msgs) != 1 {
		t.Fatalf("reader: one message: %s", stMsgShape([]stTick{rt}))
	}
	ru := stUnitOf(t, "reader", rt, 0, 0x01)
	if !bytes.Equal(stTextOf(t, "reader", rt.msgs[0]), sharedText) {
		t.Fatalf("the reader decodes the very text the plain socket got")
	}
	if len(rt.msgs[0].data) >= 1+len(sharedText) {
		t.Fatalf("smaller on the wire: %d vs %d", len(rt.msgs[0].data), len(sharedText))
	}
	if ru.Result() != compress.Compressed || ru.Kind() != compress.KindShared || ru.Receivers() != 2 {
		t.Fatalf("unit: %q %q receivers %d (the writer and the reader)", ru.Result(), ru.Kind(), ru.Receivers())
	}
	stAssertEnvelopes(t, "reader", h, []stTick{rt})
	// The author: the same unit first, then its personal message as text, large as it is.
	wt := writer.nextTick()
	if len(wt.msgs) != 2 {
		t.Fatalf("writer: shared then personal: %s", stMsgShape([]stTick{wt}))
	}
	if wu := stUnitOf(t, "writer", wt, 0, 0x01); wu != ru || !bytes.Equal(wt.msgs[0].data, rt.msgs[0].data) {
		t.Fatalf("one compression, the same unit for every socket of the page")
	}
	if wt.msgs[1].binary {
		t.Fatalf("the personal message is a text frame: %s", stMsgShape([]stTick{wt}))
	}
	if len(wt.msgs[1].data) < stCompressShared().MinBytes {
		t.Fatalf("the personal message is over minBytes (%d) and still text", len(wt.msgs[1].data))
	}
	wparts := stPartsOf(t, []stTick{wt})
	if !stEqualStrings(stTypesOf(wparts), []string{"elements", "previews", "ack"}) || stOfType(wparts, "ack")[0].m["txId"] != "big-1" {
		t.Fatalf("I1 across a binary and a text frame: %v", stTypesOf(wparts))
	}
	stAssertEnvelopes(t, "writer", h, []stTick{wt})
	if stOutcome("shared", "compressed")-before.compressed != 1 {
		t.Fatalf("wb_compress_frames_total{kind=shared,result=compressed} moved by %v", stOutcome("shared", "compressed")-before.compressed)
	}
	if stCompressions(t, "shared")-before.timed != 1 {
		t.Fatalf("wb_compress_seconds{kind=shared} observed once")
	}
	if rcount, rsum := stHist(t, metrics.SharedFrameReceivers, "shared"); rcount-before.rcount != 1 || rsum-before.rsum != 2 {
		t.Fatalf("wb_shared_frame_receivers{kind=shared}: %d observations, %v receivers", rcount-before.rcount, rsum-before.rsum)
	}

	// A small shared text: a 0x00 binary frame holding the plain UTF-8 text, counted as skipped_small.
	smallBefore := struct{ small, compressed float64 }{stOutcome("shared", "skipped_small"), stOutcome("shared", "compressed")}
	writer.commit("small-1", "s")
	h.st.WaitWrites(t, 2)
	h.flush()
	h.advance()
	smallText := plain.nextTick().msgs[0].data
	if len(smallText) >= stCompressShared().MinBytes {
		t.Fatalf("the fixture is under minBytes: %d", len(smallText))
	}
	st := reader.nextTick()
	su := stUnitOf(t, "reader small", st, 0, 0x00)
	if !bytes.Equal(st.msgs[0].data[1:], smallText) || len(st.msgs) != 1 {
		t.Fatalf("the payload is the plain UTF-8 text")
	}
	if su.Result() != compress.SkippedSmall || su.Took() != 0 {
		t.Fatalf("small unit: %q took %v", su.Result(), su.Took())
	}
	wst := writer.nextTick()
	stUnitOf(t, "writer small", wst, 0, 0x00)
	if len(wst.msgs) != 2 || wst.msgs[1].binary {
		t.Fatalf("the ack as text: %s", stMsgShape([]stTick{wst}))
	}
	if stOutcome("shared", "skipped_small")-smallBefore.small != 1 || stOutcome("shared", "compressed") != smallBefore.compressed {
		t.Fatalf("skipped_small once per text, nothing compressed under minBytes")
	}
	// An idle tick writes nothing to a deflate socket either.
	h.advance()
	reader.noTick("an idle tick")
}

// The boundary at minBytes: a shared text of exactly minBytes is deflated, one byte less is not.
// The settings are read at the registry's start, so each threshold runs on its own registry with
// the same deterministic traffic (the nonces and the clock are the harness's).
func TestM5MinBytesBoundary(t *testing.T) {
	round := func(minBytes int) (text []byte, msg stMsg) {
		t.Helper()
		h := m5Harness(t, func(o *meeting.Options) { o.Protocol.Compress.MinBytes = minBytes })
		writer := h.stConnect("writer", stDeflateCaps())
		reader := h.stConnect("viewer", stDeflateCaps())
		plain := h.stConnect("mod", stDeltaCaps())
		writer.commit("t-1", "e1")
		h.st.WaitWrites(t, 1)
		h.flush()
		h.advance()
		text = plain.nextTick().msgs[0].data
		rt := reader.nextTick()
		if len(rt.msgs) != 1 || !rt.msgs[0].binary {
			t.Fatalf("minBytes %d: one binary message: %s", minBytes, stMsgShape([]stTick{rt}))
		}
		if !bytes.Equal(stTextOf(t, "reader", rt.msgs[0]), text) {
			t.Fatalf("minBytes %d: the reader decodes the plain socket's text", minBytes)
		}
		return text, rt.msgs[0]
	}
	first, msg := round(1 << 20)
	length := len(first)
	if msg.data[0] != 0x00 {
		t.Fatalf("under a huge minBytes: prefix %#x", msg.data[0])
	}
	exactText, exact := round(length)
	if len(exactText) != length {
		t.Fatalf("the fixture is not deterministic: %d then %d bytes", length, len(exactText))
	}
	if exact.data[0] != 0x01 {
		t.Fatalf("exactly minBytes: prefix %#x, want 0x01", exact.data[0])
	}
	_, under := round(length + 1)
	if under.data[0] != 0x00 {
		t.Fatalf("one byte under minBytes: prefix %#x, want 0x00", under.data[0])
	}
}

func TestM5EachSharedTextIsCompressedOncePerTick(t *testing.T) {
	h := m5Harness(t)
	users := []string{"viewer", "viewer2", "viewer3", "viewer4", "viewer5", "viewer6"}
	stWithViewers(h, users[1:]...)
	writer := h.stConnect("writer", stDeflateCaps())
	var readers []*stClient
	for _, u := range users {
		readers = append(readers, h.stConnect(u, stDeflateCaps()))
	}
	writer.canPreview(page1)
	all := append([]*stClient{writer}, readers...)
	before := struct {
		compressed, total float64
		timed             uint64
		rcount            uint64
		rsum              float64
	}{stOutcome("shared", "compressed"), stCounterTotal(t, metrics.CompressFrames), stCompressions(t, "shared"), 0, 0}
	before.rcount, before.rsum = stHist(t, metrics.SharedFrameReceivers, "shared")
	writer.commitMany("big-1", stBig...)
	h.st.WaitWrites(t, 1)
	h.flush()
	h.advance()
	first := readers[0].nextTick()
	fu := stUnitOf(t, users[0], first, 0, 0x01)
	for i, r := range readers[1:] {
		tk := r.nextTick()
		if len(tk.msgs) != 1 {
			t.Fatalf("%s: one message: %s", users[i+1], stMsgShape([]stTick{tk}))
		}
		if u := stUnitOf(t, users[i+1], tk, 0, 0x01); u != fu || !bytes.Equal(tk.msgs[0].data, first.msgs[0].data) {
			t.Fatalf("%s: the same unit and bytes", users[i+1])
		}
	}
	wt := writer.nextTick()
	if u := stUnitOf(t, "writer", wt, 0, 0x01); u != fu {
		t.Fatalf("the author too")
	}
	if got := stElementIDsOf(stOfType(stPartsOf(t, []stTick{first}), "elements")); !stEqualStrings(got, stBig) {
		t.Fatalf("elements %v", got)
	}
	if fu.Receivers() != len(all) {
		t.Fatalf("Receivers %d, want %d", fu.Receivers(), len(all))
	}
	if stOutcome("shared", "compressed")-before.compressed != 1 {
		t.Fatalf("one compression for seven sockets")
	}
	if stCounterTotal(t, metrics.CompressFrames)-before.total != 1 {
		t.Fatalf("and no other outcome (no per socket work)")
	}
	if stCompressions(t, "shared")-before.timed != 1 {
		t.Fatalf("timed once")
	}
	if rcount, rsum := stHist(t, metrics.SharedFrameReceivers, "shared"); rcount-before.rcount != 1 || rsum-before.rsum != float64(len(all)) {
		t.Fatalf("wb_shared_frame_receivers{kind=shared}: %d observations, %v receivers, want 1 and %d", rcount-before.rcount, rsum-before.rsum, len(all))
	}
	// Previews only (a long stroke), the next tick: again one compression, the same bytes for everyone.
	b2 := struct {
		compressed float64
		timed      uint64
	}{stOutcome("shared", "compressed"), stCompressions(t, "shared")}
	writer.keyframe("f1", stManyPoints(150))
	h.advance()
	kt := readers[0].nextTick()
	ku := stUnitOf(t, users[0]+" previews", kt, 0, 0x01)
	for i, c := range all {
		tk := kt
		if i > 0 || c != readers[0] {
			if c == readers[0] {
				continue
			}
			tk = c.nextTick()
		}
		if len(tk.msgs) != 1 {
			t.Fatalf("socket %d: one message: %s", i, stMsgShape([]stTick{tk}))
		}
		if u := stUnitOf(t, fmt.Sprintf("socket %d", i), tk, 0, 0x01); u != ku {
			t.Fatalf("socket %d: the same unit", i)
		}
	}
	var kfs int
	for _, it := range stPreviewItems(stPartsOf(t, []stTick{kt})) {
		if stIsKF(it) {
			kfs++
		}
	}
	if kfs != 1 {
		t.Fatalf("the keyframe item")
	}
	if stOutcome("shared", "compressed")-b2.compressed != 1 || stCompressions(t, "shared")-b2.timed != 1 {
		t.Fatalf("one compression for the previews text")
	}
}

func TestM5LargeTextsAreDeflatedOffTheActor(t *testing.T) {
	h := m5Harness(t, func(o *meeting.Options) { o.Protocol.Compress.OffThreadBytes = 256 })
	writer := h.stConnect("writer", stDeflateCaps())
	reader := h.stConnect("viewer", stDeflateCaps())
	plain := h.stConnect("mod", stDeltaCaps())
	writer.canPreview(page1)
	before := struct {
		timed      uint64
		compressed float64
	}{stCompressions(t, "shared"), stOutcome("shared", "compressed")}
	writer.commitMany("big-1", stBig...)
	h.st.WaitWrites(t, 1)
	h.flush()
	h.advance()
	// Input between the start of the tick and its writes: it must not overtake the elements.
	writer.keyframe("f1", stBase)
	rt := reader.nextTick()
	ru := stUnitOf(t, "reader", rt, 0, 0x01)
	if ru.Result() != compress.Compressed || ru.Took() <= 0 {
		t.Fatalf("the off goroutine compression: %q took %v", ru.Result(), ru.Took())
	}
	rparts := stPartsOf(t, []stTick{rt})
	if rparts[0].t() != "elements" || !stEqualStrings(stElementIDsOf(stOfType(rparts, "elements")), stBig) {
		t.Fatalf("elements first: %v", stTypesOf(rparts))
	}
	pt := plain.nextTick()
	if len(pt.msgs) != 1 || pt.msgs[0].binary || !bytes.Equal(stTextOf(t, "reader", rt.msgs[0]), pt.msgs[0].data) {
		t.Fatalf("the same text, off thread or not: %s", stMsgShape([]stTick{pt}))
	}
	wt := writer.nextTick()
	if len(wt.msgs) != 2 || stUnitOf(t, "writer", wt, 0, 0x01) != ru || wt.msgs[1].binary {
		t.Fatalf("the author: shared first, personal after: %s", stMsgShape([]stTick{wt}))
	}
	if stOfType(stPartsOf(t, []stTick{wt}), "ack")[0].m["txId"] != "big-1" {
		t.Fatalf("the ack")
	}
	if stCompressions(t, "shared")-before.timed != 1 || stOutcome("shared", "compressed")-before.compressed != 1 {
		t.Fatalf("the off goroutine compression is timed and counted too")
	}
	// The stroke that arrived meanwhile: after the elements, in this tick or a later one.
	h.advance()
	h.settle()
	got := stPartsOf(t, reader.peer.Ticks())
	elements, kf := -1, -1
	for n, p := range got {
		if p.t() == "elements" && elements < 0 {
			elements = n
		}
		for _, it := range stPreviewItems([]stPart{p}) {
			if stIsKF(it) && it["id"] == "f1" && kf < 0 {
				kf = n
			}
		}
	}
	if kf < 0 || kf <= elements {
		t.Fatalf("the keyframe arrives after the elements it was sent behind: %v", stTypesOf(got))
	}
	// Under offThreadBytes the next shared text is made inline.
	reader.forget()
	writer.commit("small-1", "s")
	h.st.WaitWrites(t, 2)
	h.flush()
	h.advance()
	st := reader.nextTick()
	if su := stUnitOf(t, "small", st, 0, 0x00); su.Result() != compress.SkippedSmall {
		t.Fatalf("small: %q", su.Result())
	}
}

func TestM5SocketsWithoutDeflateGetTextOnly(t *testing.T) {
	h := m5Harness(t)
	stWithViewers(h, "viewer2")
	writer := h.stConnect("writer", stDeflateCaps())
	batchOnly := h.stConnect("viewer", stDeltaCaps())
	old := h.stConnect("viewer2", nil)
	writer.canPreview(page1)
	writer.commitMany("big-1", stBig...)
	writer.keyframe("f1", stManyPoints(150))
	h.st.WaitWrites(t, 1)
	h.flush()
	h.advance()
	bt := batchOnly.nextTick()
	if len(bt.msgs) != 1 || bt.msgs[0].binary || !stIsEnvelope(bt.msgs[0].data) {
		t.Fatalf("batchOnly: one envelope, as in M4: %s", stMsgShape([]stTick{bt}))
	}
	if !stEqualStrings(stTypesOf(stPartsOf(t, []stTick{bt})), []string{"elements", "previews"}) {
		t.Fatalf("batchOnly parts %v", stTypesOf(stPartsOf(t, []stTick{bt})))
	}
	ot := old.nextTick()
	if len(ot.msgs) != 2 || ot.msgs[0].binary || ot.msgs[1].binary {
		t.Fatalf("legacy: the v1 frames of the tick as one item: %s", stMsgShape([]stTick{ot}))
	}
	if !stEqualStrings(stTypesOf(stPartsOf(t, []stTick{ot})), []string{"elements", "previews"}) {
		t.Fatalf("legacy parts %v", stTypesOf(stPartsOf(t, []stTick{ot})))
	}
	for _, m := range ot.msgs {
		if stIsEnvelope(m.data) {
			t.Fatalf("a legacy socket never gets an envelope")
		}
	}
	// The deflate author decodes the batch socket's text from its 0x01 frame.
	wt := writer.nextTick()
	stUnitOf(t, "writer", wt, 0, 0x01)
	if !bytes.Equal(stTextOf(t, "writer", wt.msgs[0]), bt.msgs[0].data) {
		t.Fatalf("the batch socket's text")
	}
	// Under minBytes too: text, never a 0x00 binary frame, for a socket without deflate.
	writer.commit("small-1", "s")
	h.st.WaitWrites(t, 2)
	h.flush()
	h.advance()
	for _, c := range []*stClient{batchOnly, old} {
		tk := c.nextTick()
		for _, m := range tk.msgs {
			if m.binary {
				t.Fatalf("%s: a binary frame for a socket without deflate", c.user)
			}
		}
		if got := stElementIDsOf(stOfType(stPartsOf(t, []stTick{tk}), "elements")); !stEqualStrings(got, []string{"s"}) {
			t.Fatalf("%s: elements %v", c.user, got)
		}
	}
}

// deflate is granted without batch too: a level 0 deflate socket gets the bare v1 text as a unit of
// its own, the batch socket its envelope, whichever socket comes first.
func TestM5DeflateWithAndWithoutBatch(t *testing.T) {
	for _, level0First := range []bool{false, true} {
		t.Run(fmt.Sprintf("level0First=%v", level0First), func(t *testing.T) {
			h := m5Harness(t)
			var lvl0, writer *stClient
			if level0First {
				lvl0 = h.stConnect("viewer", stCaps("deflate"))
				writer = h.stConnect("writer", stDeflateCaps())
			} else {
				writer = h.stConnect("writer", stDeflateCaps())
				lvl0 = h.stConnect("viewer", stCaps("deflate"))
			}
			for n, c := range []struct {
				txID string
				ids  []string
			}{{"big-1", stBig}, {"small-1", []string{"s"}}} {
				writer.commitMany(c.txID, c.ids...)
				h.st.WaitWrites(t, n+1)
				h.flush()
				h.advance()
				prefix := byte(0x01)
				if len(c.ids) == 1 {
					prefix = 0x00
				}
				lt := lvl0.nextTick()
				if len(lt.msgs) != 1 {
					t.Fatalf("%s: level 0 gets one frame: %s", c.txID, stMsgShape([]stTick{lt}))
				}
				lu := stUnitOf(t, c.txID+" level 0", lt, 0, prefix)
				v1 := stTextOf(t, "level 0", lt.msgs[0])
				if stIsEnvelope(v1) {
					t.Fatalf("%s: level 0 gets the bare v1 text, got an envelope", c.txID)
				}
				var m map[string]any
				_ = json.Unmarshal(v1, &m)
				if m["t"] != "elements" {
					t.Fatalf("%s: level 0 gets the bare v1 elements, got %v", c.txID, m["t"])
				}
				if got := stElementIDsOf(stPartsOf(t, []stTick{lt})); !stEqualStrings(got, c.ids) {
					t.Fatalf("%s: level 0 elements %v", c.txID, got)
				}
				wt := writer.nextTick()
				wu := stUnitOf(t, c.txID+" writer", wt, 0, prefix)
				if wu == lu {
					t.Fatalf("%s: the envelope and the bare text are two units", c.txID)
				}
				env := stTextOf(t, "writer", wt.msgs[0])
				if !stIsEnvelope(env) {
					t.Fatalf("%s: the writer's shared message is an envelope", c.txID)
				}
				if !bytes.Contains(env, v1) {
					t.Fatalf("%s: the same v1 message inside the envelope", c.txID)
				}
				if got := stElementIDsOf(stOfType(stPartsOf(t, []stTick{wt}), "elements")); !stEqualStrings(got, c.ids) {
					t.Fatalf("%s: the writer's envelope carries the elements: %v", c.txID, got)
				}
			}
		})
	}
}

func TestM5PassiveDeflateSocketGetsASmallSeqFrame(t *testing.T) {
	h := m5Harness(t, func(o *meeting.Options) { o.Protocol.Tiers = stTiersOn() })
	caps := stCaps("batch", "preview-delta", "view", "deflate")
	writer, w := h.stConnectKeep("writer", caps)
	if got, _ := json.Marshal(w["features"]); string(got) != `["batch","preview-delta","view","deflate"]` {
		t.Fatalf("features %s", got)
	}
	hidden, _ := h.stConnectKeep("viewer", caps)
	// The layer (personal) is text.
	for _, tk := range hidden.peer.Ticks() {
		for _, m := range tk.msgs {
			if m.binary {
				t.Fatalf("a personal message as a binary frame: %s", stMsgShape([]stTick{tk}))
			}
		}
	}
	hidden.forget()
	writer.forget()
	hidden.send(`{"t":"view","pageId":"slide-1/1","visible":false}`)
	h.settle()
	h.advance()
	lt := hidden.nextTick()
	if len(lt.msgs) != 1 || lt.msgs[0].binary {
		t.Fatalf("the layer: %s", stMsgShape([]stTick{lt}))
	}
	stAssertLayer(t, "hidden", stLayersOf(stPartsOf(t, []stTick{lt}))[0], tiers.Passive, tiers.Hidden, 0)
	before := stOutcome("shared", "skipped_small")
	writer.commitMany("big-1", stBig...)
	h.st.WaitWrites(t, 1)
	h.flush()
	h.advance()
	st := hidden.nextTick()
	got := stPartsOf(t, []stTick{st})
	if !stEqualStrings(stTypesOf(got), []string{"seq"}) || len(st.msgs) != 1 {
		t.Fatalf("a seq item only: %v %s", stTypesOf(got), stMsgShape([]stTick{st}))
	}
	if su := stUnitOf(t, "seq", st, 0, 0x00); su.Result() != compress.SkippedSmall {
		t.Fatalf("the seq text was too small to compress: %q", su.Result())
	}
	if stOutcome("shared", "skipped_small")-before < 1 {
		t.Fatalf("skipped_small counted")
	}
	wt := writer.nextTick()
	stUnitOf(t, "writer", wt, 0, 0x01)
	if !stEqualStrings(stElementIDsOf(stOfType(stPartsOf(t, []stTick{wt}), "elements")), stBig) || len(wt.msgs) != 2 || wt.msgs[1].binary {
		t.Fatalf("the editor gets the 0x01 elements and its ack as text: %s", stMsgShape([]stTick{wt}))
	}
}

func TestM5ModeLegacyKeepsM4(t *testing.T) {
	h := m5Harness(t, func(o *meeting.Options) { o.Protocol.Compress = stCompressLegacy() })
	before := struct {
		total        float64
		shared, page uint64
	}{stCounterTotal(t, metrics.CompressFrames), stCompressions(t, "shared"), stCompressions(t, "page")}
	// In mode legacy the gateway grants no deflate (lifecycle.Offer): the caps are batch and preview-delta.
	writer := h.stConnect("writer", stDeltaCaps())
	reader := h.stConnect("viewer", stDeltaCaps())
	old := h.stConnect("mod", nil)
	writer.canPreview(page1)
	writer.commitMany("big-1", stBig...)
	writer.keyframe("f1", stManyPoints(150))
	h.st.WaitWrites(t, 1)
	h.flush()
	h.advance()
	rt := reader.nextTick()
	if len(rt.msgs) != 1 || rt.msgs[0].binary || !stIsEnvelope(rt.msgs[0].data) {
		t.Fatalf("one shared envelope, as in M4: %s", stMsgShape([]stTick{rt}))
	}
	if !stEqualStrings(stTypesOf(stPartsOf(t, []stTick{rt})), []string{"elements", "previews"}) {
		t.Fatalf("reader parts %v", stTypesOf(stPartsOf(t, []stTick{rt})))
	}
	wt := writer.nextTick()
	if len(wt.msgs) > 2 {
		t.Fatalf("at most two messages: %s", stMsgShape([]stTick{wt}))
	}
	for _, m := range wt.msgs {
		if m.binary || m.unit != nil {
			t.Fatalf("a binary frame in mode legacy")
		}
	}
	if !stEqualStrings(stTypesOf(stPartsOf(t, []stTick{wt})), []string{"elements", "previews", "ack"}) {
		t.Fatalf("writer parts %v", stTypesOf(stPartsOf(t, []stTick{wt})))
	}
	ot := old.nextTick()
	for _, p := range stPartsOf(t, []stTick{ot}) {
		if p.envelope || p.binary || (p.t() != "elements" && p.t() != "previews") {
			t.Fatalf("legacy: a v1 type, got %s", p.t())
		}
	}
	if stCounterTotal(t, metrics.CompressFrames) != before.total || stCompressions(t, "shared") != before.shared || stCompressions(t, "page") != before.page {
		t.Fatalf("no compression outcome in mode legacy")
	}
}

// Previews to a restricted class (hideViewersAnnotation with a locked viewer) are a unit of their
// own: the restricted socket never shares the full class's frame.
func TestM5RestrictedClassHasItsOwnUnit(t *testing.T) {
	h := m5Harness(t)
	snap := baseSnapshot()
	snap.HideViewersAnnotation = true
	h.snaps.Set(mID, snap)
	writer := h.stConnect("writer", stDeflateCaps())
	presenter := h.stConnect("presenter", stDeflateCaps())
	viewer := h.stConnect("viewer", stDeflateCaps())
	whole := h.stConnect("mod", stDeflateCaps())
	writer.canPreview(page1)
	presenter.canPreview(page1)
	writer.commitMany("big-w", stBig...)
	own := make([]string, len(stBig))
	for i, id := range stBig {
		own[i] = "p" + id
	}
	presenter.commitMany("big-p", own...)
	h.st.WaitWrites(t, 2)
	h.flush()
	h.advance()
	wt := whole.nextTick()
	wu := stUnitOf(t, "whole", wt, 0, 0x01)
	vt := viewer.nextTick()
	vu := stUnitOf(t, "restricted", vt, 0, 0x01)
	if wu == vu || bytes.Equal(wt.msgs[0].data, vt.msgs[0].data) {
		t.Fatalf("the restricted view shares the whole view's unit")
	}
	if got := stSortedStrings(stElementIDsOf(stOfType(stPartsOf(t, []stTick{vt}), "elements"))); !stEqualStrings(got, stSortedStrings(own)) {
		t.Fatalf("the restricted view: the presenter's elements only: %v", got)
	}
	if got := stSortedStrings(stElementIDsOf(stOfType(stPartsOf(t, []stTick{wt}), "elements"))); !stEqualStrings(got, stSortedStrings(append(append([]string(nil), stBig...), own...))) {
		t.Fatalf("the whole view: %v", got)
	}
	_ = akka.Snapshot{}
	_ = model.Viewer
	_ = meetingtest.Quiet
}
