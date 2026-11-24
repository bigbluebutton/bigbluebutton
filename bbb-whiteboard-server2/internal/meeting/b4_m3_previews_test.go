package meeting_test

// M3 (M3-SPEC section 1, the M3 block of test/tick-fanout.test.ts) at the meeting actor: the
// incremental preview over the tick. The writer feeds the hub (Session.PreviewKeyframe, PreviewDelta,
// PreviewSet, PreviewEnd), a reader with preview-delta gets stream items with a handle in the tick's
// previews item, a legacy reader the v1 {by, element}; keyframes for a late subscriber, on
// previewResync and for a skipped reader go in the personal message; a commit or an end ends the
// stream; dropped deltas never reach a reader.

import (
	"bytes"
	"encoding/json"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/meeting/meetingtest"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/preview"
)

func m3Harness(t *testing.T, mods ...func(*meeting.Options)) *harness {
	t.Helper()
	return newHarness(t, append([]func(*meeting.Options){func(o *meeting.Options) {
		o.Protocol = stProtocol("batch", "preview-delta")
	}}, mods...)...)
}

func stDeltaCaps() *meeting.Caps { return stCaps("batch", "preview-delta") }

func TestM3WelcomeOfADeltaReader(t *testing.T) {
	h := m3Harness(t)
	c := h.stJoin("writer", stDeltaCaps())
	w := c.hello()
	if !reflect.DeepEqual(w["features"], []any{"batch", "preview-delta"}) {
		t.Fatalf("features %v", w["features"])
	}
	if w["tickMs"] != json.Number("50") {
		t.Fatalf("tickMs %v, want the current tick (minMs at start)", w["tickMs"])
	}
	// welcome.previewIntervalMs is the tick, at least 50 ms (M3-SPEC section 1 item 7).
	if w["previewIntervalMs"] != json.Number("50") {
		t.Fatalf("previewIntervalMs %v, want 50", w["previewIntervalMs"])
	}
	raw := string(c.peer.AllFrames()[0])
	for _, pair := range [][2]string{{`"t"`, `"userId"`}, {`"userId"`, `"seq"`}, {`"seq"`, `"permissions"`}, {`"permissions"`, `"features"`}, {`"features"`, `"tickMs"`}, {`"tickMs"`, `"previewIntervalMs"`}} {
		if strings.Index(raw, pair[0]) > strings.Index(raw, pair[1]) {
			t.Fatalf("welcome key order (%s before %s): %s", pair[0], pair[1], raw)
		}
	}
	// batch only: tickMs but no cadence hint; a legacy hello: no features, still the tick.
	b := h.stJoin("writer2", stCaps("batch"))
	wb := b.hello()
	if _, has := wb["previewIntervalMs"]; has || wb["tickMs"] != json.Number("50") {
		t.Fatalf("batch only: %v", wb)
	}
	l := h.stJoin("viewer", nil)
	wl := l.hello()
	if _, has := wl["features"]; has {
		t.Fatalf("a legacy welcome carries no features: %v", wl)
	}
	if _, has := wl["previewIntervalMs"]; has {
		t.Fatalf("a legacy welcome carries no previewIntervalMs: %v", wl)
	}
	if wl["tickMs"] != json.Number("50") {
		t.Fatalf("a legacy welcome still tells the tick: %v", wl)
	}
}

func TestM3DeltaReaderKeyframeThenDeltas(t *testing.T) {
	h := m3Harness(t)
	writer := h.stConnect("writer", stDeltaCaps())
	reader := h.stConnect("viewer", stDeltaCaps())
	reader2 := h.stConnect("mod", stDeltaCaps())
	writer.canPreview(page1)
	before := struct{ keyframe, delta, start float64 }{
		stCounterWith(metrics.PreviewItemsOut, "keyframe", "json"),
		stCounterWith(metrics.PreviewItemsOut, "delta", "json"),
		stCounterWith(metrics.PreviewKeyframes, "start"),
	}
	el := writer.keyframe("f1", stBase)
	h.settle()
	reader.noTick("a keyframe waits for the tick")
	ticks := h.tickAll(reader, reader2, writer)
	if ticks[0] == nil || ticks[1] == nil {
		t.Fatalf("the readers get the tick: %v %v", ticks[0], ticks[1])
	}
	first := stPreviewItems(stPartsOf(t, []stTick{*ticks[0]}))
	if len(first) != 1 {
		t.Fatalf("one item for the new stream: %s", stMsgShape([]stTick{*ticks[0]}))
	}
	kf := first[0]
	s := stHandle(kf)
	if s < 1 || !stIsKF(kf) || kf["id"] != "f1" || kf["by"] != "writer" || kf["q"] != json.Number("10") {
		t.Fatalf("keyframe %s", stItemJSON(kf))
	}
	wantEl := map[string]any{}
	jd := json.NewDecoder(bytes.NewReader(el.Text))
	jd.UseNumber()
	_ = jd.Decode(&wantEl)
	if !reflect.DeepEqual(kf["element"], wantEl) {
		t.Fatalf("the keyframe element as the writer sent it: %v", kf["element"])
	}
	if !bytes.Equal(ticks[0].msgs[0].data, ticks[1].msgs[0].data) {
		t.Fatalf("every delta reader of the page got the same keyframe text")
	}
	if len(ticks[0].msgs) != 1 || !ticks[0].msgs[0].envelope && !stIsEnvelope(ticks[0].msgs[0].data) {
		t.Fatalf("one shared envelope: %s", stMsgShape([]stTick{*ticks[0]}))
	}
	stAssertEnvelopes(t, "reader", h, []stTick{*ticks[0]})
	if stCounterWith(metrics.PreviewItemsOut, "keyframe", "json") <= before.keyframe {
		t.Fatalf("wb_preview_items_out_total{kind=keyframe} did not move")
	}
	if stCounterWith(metrics.PreviewKeyframes, "start") <= before.start {
		t.Fatalf("wb_preview_keyframes_total{reason=start} did not move")
	}

	// Two deltas in one tick: one item, the deltas concatenated, the from of the first.
	d1 := stEnc(stCat(stBase, stMore), 3)
	d2 := stEnc(stAll, 5)
	if r := writer.deltas("f1", 3, d1); r != preview.DeltaOK {
		t.Fatalf("d1: %s", r)
	}
	if r := writer.deltas("f1", 5, d2); r != preview.DeltaOK {
		t.Fatalf("d2: %s", r)
	}
	h.settle()
	reader.noTick("deltas wait for the tick")
	ticks = h.tickAll(reader, reader2)
	if ticks[0] == nil || ticks[1] == nil {
		t.Fatalf("the deltas reach both readers")
	}
	next := stPreviewItems(stPartsOf(t, []stTick{*ticks[0]}))
	if len(next) != 1 || stItemJSON(next[0]) != stDeltaItem(s, 3, append(append([]int64(nil), d1...), d2...)) {
		t.Fatalf("one delta item: %s", stShape(next))
	}
	stAssertClose(t, stDec(stBase, stPtsOf(next[0])), stAll, "the reader reconstructs every point from the keyframe and the deltas")
	if len(ticks[0].msgs) != 1 {
		t.Fatalf("one shared message: %s", stMsgShape([]stTick{*ticks[0]}))
	}
	if !bytes.Equal(ticks[0].msgs[0].data, ticks[1].msgs[0].data) {
		t.Fatalf("the delta form is one text for the delta readers")
	}
	if stCounterWith(metrics.PreviewItemsOut, "delta", "json") <= before.delta {
		t.Fatalf("wb_preview_items_out_total{kind=delta} did not move")
	}
	// A later tick: still the same handle, only the new points.
	if r := writer.deltas("f1", 6, []int64{10, 10}); r != preview.DeltaOK {
		t.Fatalf("later: %s", r)
	}
	h.advance()
	if got := reader.items(); len(got) != 1 || stItemJSON(got[0]) != stDeltaItem(s, 6, []int64{10, 10}) {
		t.Fatalf("later tick: %s", stShape(got))
	}
	// An idle tick writes nothing.
	h.advance()
	reader.noTick("an idle tick")
	// Previews never carry a seq (I7).
	for _, p := range stOfType(stPartsOf(t, reader.peer.Ticks()), "previews") {
		if _, has := p.m["seq"]; has {
			t.Fatalf("a previews part with a seq: %v", p.m)
		}
	}
}

func TestM3LegacyReaderGetsTheV1Item(t *testing.T) {
	h := m3Harness(t)
	writer := h.stConnect("writer", stDeltaCaps())
	old := h.stConnect("viewer", nil)
	// The page answer of stConnect is not a preview: the check below is about what follows it.
	mark := old.peer.Mark()
	writer.canPreview(page1)
	el := writer.keyframe("f1", stBase)
	h.advance()
	tk := old.nextTick()
	if len(tk.msgs) != 1 || tk.msgs[0].binary || tk.msgs[0].envelope || stIsEnvelope(tk.msgs[0].data) {
		t.Fatalf("a legacy socket gets the v1 text: %s", stMsgShape([]stTick{tk}))
	}
	want := preview.ItemsFrame(page1, [][]byte{preview.LegacyText("writer", el.Text)})
	if !bytes.Equal(tk.msgs[0].data, want) {
		t.Fatalf("legacy previews frame\n  %s\nwant\n  %s", tk.msgs[0].data, want)
	}
	if r := writer.deltas("f1", 3, stEnc(stCat(stBase, stMore), 3)); r != preview.DeltaOK {
		t.Fatalf("delta: %s", r)
	}
	h.advance()
	second := old.items()
	if len(second) != 1 {
		t.Fatalf("the whole element again: %d items", len(second))
	}
	if len(second[0]) != 2 || second[0]["by"] != "writer" {
		t.Fatalf("exactly the v1 item, no handle: %s", stItemJSON(second[0]))
	}
	elm, _ := second[0]["element"].(map[string]any)
	if elm["id"] != "f1" || elm["type"] != "freedraw" || elm["strokeColor"] != "#1e1e1e" {
		t.Fatalf("the base fields: %v", elm)
	}
	points := stPointsOf(t, second[0])
	stAssertClose(t, points, stCat(stBase, stMore), "base plus all points")
	if !reflect.DeepEqual(points[:3], stBase) {
		t.Fatalf("the keyframe points are kept as floats: %v", points[:3])
	}
	if r := writer.deltas("f1", 5, stEnc(stAll, 5)); r != preview.DeltaOK {
		t.Fatalf("delta 2: %s", r)
	}
	h.advance()
	third := old.items()
	if len(third) != 1 {
		t.Fatalf("third: %d items", len(third))
	}
	stAssertClose(t, stPointsOf(t, third[0]), stAll, "every point so far, again")
	h.advance()
	old.noTick("an idle tick sends the legacy reader nothing")
	for _, p := range stPartsOf(t, old.peer.TicksSince(mark)) {
		if p.t() != "previews" || p.envelope {
			t.Fatalf("v1 frames only: %s in an envelope %v", p.t(), p.envelope)
		}
	}
}

func TestM3LateSubscriberGetsKeyframes(t *testing.T) {
	h := m3Harness(t)
	writer := h.stConnect("writer", stDeltaCaps())
	presenter := h.stConnect("presenter", stDeltaCaps())
	reader := h.stConnect("viewer", stDeltaCaps())
	writer.canPreview(page1)
	presenter.canPreview(page1)
	writer.keyframe("f1", stBase)
	presenter.keyframe("g1", []preview.Point{{0, 0}})
	h.advance()
	handles := map[string]int{}
	for _, i := range reader.items() {
		if stIsKF(i) {
			handles[i["id"].(string)] = stHandle(i)
		}
	}
	if len(handles) != 2 {
		t.Fatalf("handles %v", handles)
	}
	if r := writer.deltas("f1", 3, stEnc(stCat(stBase, stMore), 3)); r != preview.DeltaOK {
		t.Fatalf("delta: %s", r)
	}
	h.advance()
	reader.nextTick()

	before := stCounterWith(metrics.PreviewKeyframes, "subscribe")
	late := h.stJoin("mod", stDeltaCaps())
	late.hello()
	mark := reader.peer.Mark()
	late.send(`{"t":"subscribe","pageId":"slide-1/1"}`)
	// The answer and the keyframes: in the tick of the answer or the next.
	var got []stPart
	for i := 0; i < 4 && len(stPreviewItems(got)) < 2; i++ {
		h.advance()
		h.settle()
		got = stPartsOf(t, late.peer.TicksSince(0))
	}
	var kfs []map[string]any
	for _, i := range stPreviewItems(got) {
		if stIsKF(i) {
			kfs = append(kfs, i)
		}
	}
	if len(kfs) != 2 {
		t.Fatalf("a keyframe per live stream: %v / %s", stTypesOf(got), stShape(stPreviewItems(got)))
	}
	byID := map[string]map[string]any{}
	for _, k := range kfs {
		byID[k["id"].(string)] = k
	}
	if stHandle(byID["f1"]) != handles["f1"] || stHandle(byID["g1"]) != handles["g1"] {
		t.Fatalf("the handles the earlier readers have: %v vs %v", byID, handles)
	}
	if byID["f1"]["by"] != "writer" || byID["g1"]["by"] != "presenter" || byID["f1"]["q"] != json.Number("10") {
		t.Fatalf("keyframes %v", byID)
	}
	stAssertClose(t, stPointsOf(t, byID["f1"]), stCat(stBase, stMore), "the points so far, the deltas included")
	// Personal: a reader already subscribed gets no keyframe in these ticks (nothing was shared).
	for _, i := range stPreviewItems(stPartsOf(t, reader.peer.TicksSince(mark))) {
		if stIsKF(i) {
			t.Fatalf("the existing reader got a keyframe: %s", stItemJSON(i))
		}
	}
	// In an envelope, after the page answer (I1: previews last).
	lastPage, firstKf := -1, -1
	for n, p := range got {
		if p.t() == "page" {
			lastPage = n
		}
		if p.t() == "previews" && firstKf < 0 {
			for _, i := range stPreviewItems([]stPart{p}) {
				if stIsKF(i) {
					firstKf = n
				}
			}
		}
	}
	if lastPage < 0 || firstKf < lastPage {
		t.Fatalf("keyframes after the page answer: %v", stTypesOf(got))
	}
	if !got[firstKf].envelope {
		t.Fatalf("the keyframes go in the personal envelope")
	}
	if stCounterWith(metrics.PreviewKeyframes, "subscribe")-before != 2 {
		t.Fatalf("wb_preview_keyframes_total{reason=subscribe} moved by %v, want 2", stCounterWith(metrics.PreviewKeyframes, "subscribe")-before)
	}
	// From now on the late reader follows the shared deltas like everyone.
	late.forget()
	if r := writer.deltas("f1", 5, stEnc(stAll, 5)); r != preview.DeltaOK {
		t.Fatalf("delta: %s", r)
	}
	ticks := h.tickAll(late, reader)
	if ticks[0] == nil || ticks[1] == nil || !bytes.Equal(ticks[0].msgs[0].data, ticks[1].msgs[0].data) {
		t.Fatalf("the late reader gets the same shared text")
	}
	if got := stPreviewItems(stPartsOf(t, []stTick{*ticks[0]})); len(got) != 1 || stItemJSON(got[0]) != stDeltaItem(handles["f1"], 5, stEnc(stAll, 5)) {
		t.Fatalf("late: %s", stShape(got))
	}
}

func TestM3PreviewResyncBringsAPersonalKeyframe(t *testing.T) {
	h := m3Harness(t)
	writer := h.stConnect("writer", stDeltaCaps())
	reader := h.stConnect("viewer", stDeltaCaps())
	reader2 := h.stConnect("mod", stDeltaCaps())
	writer.canPreview(page1)
	writer.keyframe("f1", stBase)
	h.advance()
	s := stHandle(reader.items()[0])
	reader2.nextTick()
	if r := writer.deltas("f1", 3, stEnc(stCat(stBase, stMore), 3)); r != preview.DeltaOK {
		t.Fatalf("delta: %s", r)
	}
	h.advance()
	reader.nextTick()
	reader2.nextTick()
	before := stCounterWith(metrics.PreviewKeyframes, "resync")
	if !reader.sess.PreviewResync(page1, s) {
		t.Fatalf("PreviewResync of a live stream refused")
	}
	h.settle()
	reader.noTick("the keyframe waits for the tick")
	h.advance()
	items := reader.items()
	if len(items) != 1 || !stIsKF(items[0]) || stHandle(items[0]) != s || items[0]["id"] != "f1" || items[0]["by"] != "writer" || items[0]["q"] != json.Number("10") {
		t.Fatalf("one keyframe: %s", stShape(items))
	}
	stAssertClose(t, stPointsOf(t, items[0]), stCat(stBase, stMore), "the points so far")
	reader2.noTick("personal: the other reader gets nothing")
	if stCounterWith(metrics.PreviewKeyframes, "resync")-before != 1 {
		t.Fatalf("wb_preview_keyframes_total{reason=resync}")
	}
	// A handle nobody has: refused, nothing in the next tick.
	if reader.sess.PreviewResync(page1, 999) {
		t.Fatalf("an unknown handle accepted")
	}
	h.advance()
	reader.noTick("an unknown handle brings nothing")
	// A page the socket is not subscribed to: refused.
	if reader.sess.PreviewResync(page2, s) {
		t.Fatalf("a resync on a page not subscribed accepted")
	}
}

func TestM3CommitAndEndEndTheStream(t *testing.T) {
	h := m3Harness(t)
	writer := h.stConnect("writer", stDeltaCaps())
	reader := h.stConnect("viewer", stDeltaCaps())
	old := h.stConnect("mod", nil)
	writer.canPreview(page1)
	writer.keyframe("f1", stBase)
	writer.keyframe("f2", stBase)
	h.advance()
	handles := map[string]int{}
	for _, i := range reader.items() {
		handles[i["id"].(string)] = stHandle(i)
	}
	old.nextTick()
	if len(handles) != 2 {
		t.Fatalf("handles %v", handles)
	}
	writer.commit("c-1", "f1")
	h.st.WaitWrites(t, 1)
	h.flush()
	h.advance()
	got := reader.parts()
	if !stEqualStrings(stTypesOf(got), []string{"elements", "previews"}) {
		t.Fatalf("the element, then the end of its stream: %v", stTypesOf(got))
	}
	if !stEqualStrings(stElementIDs(got[0]), []string{"f1"}) {
		t.Fatalf("elements %v", stElementIDs(got[0]))
	}
	if items := stPreviewItems(got[1:]); len(items) != 1 || stItemJSON(items[0]) != stCanon(`{"s":`+stItoa(handles["f1"])+`,"end":1}`) {
		t.Fatalf("the end: %s", stShape(items))
	}
	// The legacy reader gets the element; v1 has no end, so no preview of a committed element.
	oldParts := old.parts()
	if !stEqualStrings(stElementIDsOf(stOfType(oldParts, "elements")), []string{"f1"}) {
		t.Fatalf("legacy elements %v", stTypesOf(oldParts))
	}
	for _, i := range stPreviewItems(oldParts) {
		if el, _ := i["element"].(map[string]any); el["id"] == "f1" {
			t.Fatalf("a preview of a committed element for the legacy reader")
		}
	}
	// Deltas of the ended stream reach nobody.
	if r := writer.deltas("f1", 3, stEnc(stCat(stBase, stMore), 3)); r != preview.DeltaUnknown {
		t.Fatalf("a delta of an ended stream: %s", r)
	}
	h.advance()
	reader.noTick("a delta of an ended stream goes nowhere")
	// f2 goes on until the writer ends it.
	d := stEnc(stCat(stBase, stMore), 3)
	if r := writer.deltas("f2", 3, d); r != preview.DeltaOK {
		t.Fatalf("f2: %s", r)
	}
	h.advance()
	if items := reader.items(); len(items) != 1 || stItemJSON(items[0]) != stDeltaItem(handles["f2"], 3, d) {
		t.Fatalf("f2 goes on: %s", stShape(items))
	}
	before := stCounterWith(metrics.PreviewItemsOut, "end", "json")
	writer.sess.PreviewEnd(page1, "f2")
	h.advance()
	if items := reader.items(); len(items) != 1 || stItemJSON(items[0]) != stCanon(`{"s":`+stItoa(handles["f2"])+`,"end":1}`) {
		t.Fatalf("end:true: %s", stShape(items))
	}
	if stCounterWith(metrics.PreviewItemsOut, "end", "json") <= before {
		t.Fatalf("wb_preview_items_out_total{kind=end} did not move")
	}
	// A new keyframe of f1 opens a new stream with a handle never used on this page.
	writer.keyframe("f1", []preview.Point{{0, 0}})
	h.advance()
	reopened := reader.items()
	if len(reopened) != 1 || !stIsKF(reopened[0]) {
		t.Fatalf("reopened: %s", stShape(reopened))
	}
	for _, s := range handles {
		if stHandle(reopened[0]) == s {
			t.Fatalf("a handle reused: %d", s)
		}
	}
}

func TestM3DroppedDeltasAndBytesRate(t *testing.T) {
	h := m3Harness(t, func(o *meeting.Options) { o.Protocol.Preview.MaxBytesPerStreamPerSecond = 64 })
	writer := h.stConnect("writer", stDeltaCaps())
	reader := h.stConnect("viewer", stDeltaCaps())
	writer.canPreview(page1)
	writer.keyframe("f1", stBase)
	h.advance()
	s := stHandle(reader.items()[0])
	// A gap: the stream has 3 points. The gateway counts the result; the hub refuses it.
	if r := writer.deltas("f1", 5, []int64{10, 10}); r != preview.DeltaOutOfOrder {
		t.Fatalf("a gap: %s", r)
	}
	h.advance()
	reader.noTick("a dropped delta reaches nobody")
	// In order and small: relayed.
	if r := writer.deltas("f1", 3, []int64{10, 10}); r != preview.DeltaOK {
		t.Fatalf("in order: %s", r)
	}
	h.advance()
	if items := reader.items(); len(items) != 1 || stItemJSON(items[0]) != stDeltaItem(s, 3, []int64{10, 10}) {
		t.Fatalf("relayed: %s", stShape(items))
	}
	// A burst past 64 bytes within the second: the stream ends.
	burst := make([]int64, 40)
	for i := range burst {
		burst[i] = 10
	}
	if r := writer.deltas("f1", 4, burst); r != preview.DeltaBytesRate {
		t.Fatalf("burst: %s", r)
	}
	h.advance()
	if items := reader.items(); len(items) != 1 || stItemJSON(items[0]) != stCanon(`{"s":`+stItoa(s)+`,"end":1}`) {
		t.Fatalf("the stream ends: %s", stShape(items))
	}
	if r := writer.deltas("f1", 24, []int64{10, 10}); r != preview.DeltaUnknown {
		t.Fatalf("ignored until a new keyframe: %s", r)
	}
	h.advance()
	reader.noTick("ignored until a new keyframe")
	// An unknown page or a page the writer may not write: unknown.
	if r := writer.sess.PreviewDelta(page2, "f1", 0, []int64{0, 0}, 5); r != preview.DeltaUnknown {
		t.Fatalf("another page: %s", r)
	}
	if r := reader.sess.PreviewDelta(page1, "f1", 0, []int64{0, 0}, 5); r != preview.DeltaUnknown {
		t.Fatalf("a viewer without write access: %s", r)
	}
}

// A personal keyframe (a resync) in the tick of shared deltas of the same stream: the reader applies
// the keyframe and the next tick's deltas in order, and nothing of that stream precedes the keyframe
// in its personal message.
func TestM3PersonalKeyframeAndSharedDeltasApplyInOrder(t *testing.T) {
	h := m3Harness(t)
	writer := h.stConnect("writer", stDeltaCaps())
	reader := h.stConnect("viewer", stDeltaCaps())
	late := h.stConnect("mod", stDeltaCaps())
	writer.canPreview(page1)
	writer.keyframe("f1", stBase)
	h.advance()
	s := stHandle(late.items()[0])
	reader.nextTick()
	if r := writer.deltas("f1", 3, stEnc(stCat(stBase, stMore), 3)); r != preview.DeltaOK {
		t.Fatalf("delta: %s", r)
	}
	if !late.sess.PreviewResync(page1, s) {
		t.Fatalf("resync refused")
	}
	h.settle()
	h.advance()
	first := late.parts()
	if r := writer.deltas("f1", 5, stEnc(stAll, 5)); r != preview.DeltaOK {
		t.Fatalf("delta 2: %s", r)
	}
	h.advance()
	got := append(first, late.parts()...)
	items := stPreviewItems(got)
	var kfs []int
	for n, i := range items {
		if stIsKF(i) {
			kfs = append(kfs, n)
		}
	}
	if len(kfs) != 1 {
		t.Fatalf("one keyframe: %s", stShape(items))
	}
	for n, i := range items {
		if n < kfs[0] && stHandle(i) == s && stHasPts(i) {
			// A shared delta before the personal keyframe is fine only if it continues what the reader has.
			if int(stNumOf(i, "from")) != 3 {
				t.Fatalf("a shared delta of that stream the reader cannot place before its keyframe: %s", stShape(items))
			}
		}
	}
	r := newStStrictReader()
	r.apply(t, items)
	if r.outOfOrder != 0 {
		t.Fatalf("the reader applies everything in order: %s", stShape(items))
	}
	stAssertClose(t, r.table[s], stAll, "every point after the next tick")
	other := newStStrictReader()
	other.apply(t, stPreviewItems(stPartsOf(t, reader.peer.Ticks())))
	if other.outOfOrder != 0 {
		t.Fatalf("the reader without a keyframe follows too")
	}
	stAssertClose(t, other.table[s], stAll, "the other reader")
}

func TestM3SkippedReaderRecoversWithOneKeyframe(t *testing.T) {
	h := m3Harness(t)
	writer := h.stConnect("writer", stDeltaCaps())
	reader := h.stConnect("viewer", stDeltaCaps())
	writer.canPreview(page1)
	writer.keyframe("f1", stBase)
	h.advance()
	s := stHandle(reader.items()[0])
	before := stCounterWith(metrics.PreviewKeyframes, "skipped")
	reader.peer.SetSkips(true)
	if r := writer.deltas("f1", 3, stEnc(stCat(stBase, stMore), 3)); r != preview.DeltaOK {
		t.Fatalf("delta: %s", r)
	}
	h.advance()
	if tk, ok := reader.peer.TryNextTick(meetingtest.Quiet); ok && len(stPreviewItems(stPartsOf(t, []stTick{tk}))) > 0 {
		t.Fatalf("congested: skipped, got %s", stShape(stPreviewItems(stPartsOf(t, []stTick{tk}))))
	}
	reader.peer.SetSkips(false)
	if r := writer.deltas("f1", 5, stEnc(stAll, 5)); r != preview.DeltaOK {
		t.Fatalf("delta 2: %s", r)
	}
	h.advance()
	got := reader.items()
	if stShape(got) != stItoa(s)+":k" {
		t.Fatalf("only the keyframe: %s", stShape(got))
	}
	stAssertClose(t, stPointsOf(t, got[0]), stAll, "every point so far")
	if stCounterWith(metrics.PreviewKeyframes, "skipped")-before != 1 {
		t.Fatalf("wb_preview_keyframes_total{reason=skipped}")
	}
	// The next tick's delta continues the keyframe.
	if r := writer.deltas("f1", 6, []int64{10, 10}); r != preview.DeltaOK {
		t.Fatalf("delta 3: %s", r)
	}
	h.advance()
	if items := reader.items(); len(items) != 1 || stItemJSON(items[0]) != stDeltaItem(s, 6, []int64{10, 10}) {
		t.Fatalf("the next tick: %s", stShape(items))
	}
}

func TestM3CommitReleasedAfterANewKeyframeKeepsTheStream(t *testing.T) {
	h := m3Harness(t)
	writer := h.stConnect("writer", stDeltaCaps())
	reader := h.stConnect("viewer", stDeltaCaps())
	writer.canPreview(page1)
	writer.keyframe("f1", stBase)
	h.advance()
	s := stHandle(reader.items()[0])
	writer.commit("c-1", "f1")
	h.st.WaitWrites(t, 1)
	// A second drag of f1 starts before the flush releases the first commit.
	writer.keyframe("f1", []preview.Point{{0, 0}})
	h.settle()
	h.flush()
	h.advance()
	got := reader.parts()
	if !stEqualStrings(stElementIDsOf(stOfType(got, "elements")), []string{"f1"}) {
		t.Fatalf("the committed element: %v", stTypesOf(got))
	}
	items := stPreviewItems(got)
	for _, i := range items {
		if stIsEnd(i) {
			t.Fatalf("the new stream goes on: %s", stShape(items))
		}
	}
	var restart bool
	for _, i := range items {
		if stHandle(i) == s && stIsKF(i) {
			restart = true
		}
	}
	if !restart {
		t.Fatalf("its keyframe (restart, same handle): %s", stShape(items))
	}
	if r := writer.deltas("f1", 1, []int64{10, 10}); r != preview.DeltaOK {
		t.Fatalf("delta: %s", r)
	}
	h.advance()
	if items := reader.items(); len(items) != 1 || stItemJSON(items[0]) != stDeltaItem(s, 1, []int64{10, 10}) {
		t.Fatalf("its deltas are relayed: %s", stShape(items))
	}
}

// A set reaches the delta readers as {s, set} and the legacy readers inside the whole element.
func TestM3SetReachesBothForms(t *testing.T) {
	h := m3Harness(t)
	writer := h.stConnect("writer", stDeltaCaps())
	reader := h.stConnect("viewer", stDeltaCaps())
	old := h.stConnect("mod", nil)
	writer.canPreview(page1)
	writer.keyframe("f1", stBase)
	h.advance()
	s := stHandle(reader.items()[0])
	old.nextTick()
	fields, _ := preview.ParseMembers([]byte(`{"strokeColor":"#00ff00","x":7}`))
	if r := writer.sess.PreviewSet(page1, "f1", fields); r != preview.SetOK {
		t.Fatalf("set: %s", r)
	}
	bad, _ := preview.ParseMembers([]byte(`{"points":[]}`))
	if r := writer.sess.PreviewSet(page1, "f1", bad); r != preview.SetRejected {
		t.Fatalf("a rejected set: %s", r)
	}
	if r := writer.sess.PreviewSet(page1, "zz", fields); r != preview.SetUnknown {
		t.Fatalf("an unknown id: %s", r)
	}
	h.advance()
	if items := reader.items(); len(items) != 1 || stItemJSON(items[0]) != stCanon(`{"s":`+stItoa(s)+`,"set":{"strokeColor":"#00ff00","x":7}}`) {
		t.Fatalf("the set item: %s", stShape(items))
	}
	legacy := old.items()
	if len(legacy) != 1 {
		t.Fatalf("legacy: %d items", len(legacy))
	}
	el, _ := legacy[0]["element"].(map[string]any)
	if el["strokeColor"] != "#00ff00" || el["x"] != json.Number("7") {
		t.Fatalf("the legacy element with the set applied: %v", el)
	}
}

func stItoa(n int) string { return strconv.Itoa(n) }
