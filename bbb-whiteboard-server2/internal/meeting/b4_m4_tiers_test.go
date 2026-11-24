package meeting_test

// M4 (M4-SPEC section 1, the M4 block of test/tick-fanout.test.ts) at the meeting actor: receiver
// tiers over the same wiring, with tiers.enabled. Per socket and page the actor decides editor
// (previews every tick, at most kEditor streams), viewer (every viewerPreviewEvery ticks, at most
// kViewer streams, the points of the ticks in between in one item) or passive (the page hidden
// through view: seq items only). The view capability brings layer (once after the welcome and on
// every tier change) and seq; unsubscribe removes a page. Legacy sockets are editor or viewer by
// permission, so the cadence and the K apply to them too. With tiers.enabled false M3 stays.

import (
	"bytes"
	"encoding/json"
	"fmt"
	"reflect"
	"sort"
	"testing"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/meeting/meetingtest"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/preview"
	"bbb-whiteboard-server2/internal/tiers"
)

const stEvery = 4

func m4Harness(t *testing.T, mods ...func(*meeting.Options)) *harness {
	t.Helper()
	return newHarness(t, append([]func(*meeting.Options){func(o *meeting.Options) {
		o.Protocol = stProtocol("batch", "preview-delta", "view")
		o.Protocol.Tiers = stTiersOn()
	}}, mods...)...)
}

func stViewCaps() *meeting.Caps { return stCaps("batch", "preview-delta", "view") }

// withViewers adds read-only users like viewer (locked, no write access) to the meeting's snapshot
// (before the meeting loads).
func stWithViewers(h *harness, users ...string) {
	snap := baseSnapshot()
	for _, u := range users {
		snap.Users = append(snap.Users, akka.SnapshotUser{UserID: u, Role: model.Viewer, Locked: true})
	}
	h.snaps.Set(mID, snap)
}

type stLayerPart struct {
	layer, reason                             string
	tickMs, previewIntervalMs, previewStreams int64
	envelope                                  bool
	keys                                      []string
}

func stLayersOf(parts []stPart) []stLayerPart {
	var out []stLayerPart
	for _, p := range stOfType(parts, "layer") {
		var keys []string
		for k := range p.m {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		l, _ := p.m["layer"].(string)
		r, _ := p.m["reason"].(string)
		out = append(out, stLayerPart{
			layer: l, reason: r, tickMs: stNumOf(p.m, "tickMs"), previewIntervalMs: stNumOf(p.m, "previewIntervalMs"),
			previewStreams: stNumOf(p.m, "previewStreams"), envelope: p.envelope, keys: keys,
		})
	}
	return out
}

func stAssertLayer(t *testing.T, name string, l stLayerPart, layer tiers.Tier, reason tiers.LayerReason, previewStreams int64) {
	t.Helper()
	if l.layer != string(layer) || l.reason != string(reason) {
		t.Fatalf("%s: layer %s %s, want %s %s", name, l.layer, l.reason, layer, reason)
	}
	if l.tickMs != stTickMs {
		t.Fatalf("%s: tickMs %d is not the current tick", name, l.tickMs)
	}
	if l.previewIntervalMs < l.tickMs {
		t.Fatalf("%s: previewIntervalMs %d under the tick", name, l.previewIntervalMs)
	}
	if previewStreams >= 0 && l.previewStreams != previewStreams {
		t.Fatalf("%s: previewStreams %d, want the tier's K %d", name, l.previewStreams, previewStreams)
	}
	if !reflect.DeepEqual(l.keys, []string{"layer", "previewIntervalMs", "previewStreams", "reason", "t", "tickMs"}) {
		t.Fatalf("%s: the keys of the layer frame: %v", name, l.keys)
	}
	if !l.envelope {
		t.Fatalf("%s: the layer goes in the personal message (an envelope)", name)
	}
}

// connectKeep is stJoin, hello and subscribe, keeping the tick items (the layer after the welcome).
func (h *harness) stConnectKeep(user string, caps *meeting.Caps) (*stClient, map[string]any) {
	h.t.Helper()
	c := h.stJoin(user, caps)
	w := c.hello()
	c.subscribed(page1)
	h.advance()
	h.advance()
	h.settle()
	return c, w
}

func TestM4WelcomeAndTheFirstLayer(t *testing.T) {
	h := m4Harness(t, func(o *meeting.Options) { o.Protocol.Tiers.KEditor = 5; o.Protocol.Tiers.KViewer = 3 })
	writer, w := h.stConnectKeep("writer", stViewCaps())
	if !reflect.DeepEqual(w["features"], []any{"batch", "preview-delta", "view"}) || w["tickMs"] != json.Number("50") || w["previewIntervalMs"] != json.Number("50") {
		t.Fatalf("the welcome of a view socket keeps tickMs and previewIntervalMs: %v", w)
	}
	wl := stLayersOf(stPartsOf(t, writer.peer.Ticks()))
	if len(wl) != 1 {
		t.Fatalf("one layer after the welcome: %v", stTypesOf(stPartsOf(t, writer.peer.Ticks())))
	}
	stAssertLayer(t, "writer", wl[0], tiers.Editor, tiers.WriteAccess, 5)
	if wl[0].previewIntervalMs != 50 {
		t.Fatalf("the editor's cadence hint is the one of the welcome: %d", wl[0].previewIntervalMs)
	}
	viewer, _ := h.stConnectKeep("viewer", stViewCaps())
	vl := stLayersOf(stPartsOf(t, viewer.peer.Ticks()))
	if len(vl) != 1 {
		t.Fatalf("one layer after the welcome: %v", stTypesOf(stPartsOf(t, viewer.peer.Ticks())))
	}
	stAssertLayer(t, "viewer", vl[0], tiers.Viewer, tiers.NoWriteAccess, 3)
	if vl[0].previewIntervalMs < wl[0].previewIntervalMs {
		t.Fatalf("a viewer's previews come no more often than an editor's")
	}
	// Without view: no layer, ever (a batch and preview-delta socket, and a legacy one).
	plain, _ := h.stConnectKeep("writer2", stDeltaCaps())
	if len(stLayersOf(stPartsOf(t, plain.peer.Ticks()))) != 0 {
		t.Fatalf("no layer without the view capability")
	}
	old, _ := h.stConnectKeep("mod", nil)
	for _, p := range stPartsOf(t, old.peer.Ticks()) {
		if p.t() == "layer" || p.envelope {
			t.Fatalf("a legacy socket gets v1 frames only: %s envelope %v", p.t(), p.envelope)
		}
	}
	// No second layer while nothing changes.
	writer.forget()
	viewer.forget()
	h.advance()
	h.advance()
	h.settle()
	if tk, ok := writer.peer.TryNextTick(meetingtest.Quiet); ok && len(stLayersOf(stPartsOf(t, []stTick{tk}))) != 0 {
		t.Fatalf("a second layer for the writer")
	}
	if tk, ok := viewer.peer.TryNextTick(meetingtest.Quiet); ok && len(stLayersOf(stPartsOf(t, []stTick{tk}))) != 0 {
		t.Fatalf("a second layer for the viewer")
	}
	if writer.sess.Tier() != tiers.Editor || viewer.sess.Tier() != tiers.Viewer || writer.peer.Tier() != tiers.Editor || viewer.peer.Tier() != tiers.Viewer {
		t.Fatalf("Session.Tier and SetTier: %s %s / %s %s", writer.sess.Tier(), viewer.sess.Tier(), writer.peer.Tier(), viewer.peer.Tier())
	}
}

func TestM4CadencePerTier(t *testing.T) {
	h := m4Harness(t)
	stWithViewers(h, "viewer2")
	writer := h.stConnect("writer", stViewCaps())
	editor := h.stConnect("writer2", stViewCaps())
	viewer := h.stConnect("viewer", stViewCaps())
	viewer2 := h.stConnect("viewer2", stViewCaps())
	writer.canPreview(page1)
	beforeCadence := stCounterWith(metrics.PreviewsDropped, "tier-cadence")
	writer.keyframe("f1", stBase)
	h.advance()
	first := editor.items()
	if len(first) != 1 || !stIsKF(first[0]) {
		t.Fatalf("the editor gets the keyframe in the tick after it: %s", stShape(first))
	}
	s := stHandle(first[0])
	writer.nextTick()
	viewerItems := stPreviewItems(stPartsOf(t, viewer.peer.TicksSince(0)))
	viewer.forget()
	viewer2.forget()
	have := stBase
	var viewerTicks []int
	for i := 1; i <= 2*stEvery; i++ {
		next := preview.Point{stBase[2][0] + float64(i), stBase[2][1] + float64(i)}
		pts := stEnc(append(append([]preview.Point(nil), have...), next), len(have))
		if r := writer.deltas("f1", len(have), pts); r != preview.DeltaOK {
			t.Fatalf("tick %d: %s", i, r)
		}
		have = append(have, next)
		ticks := h.tickAll(editor, writer, viewer, viewer2)
		if ticks[0] == nil || ticks[1] == nil {
			t.Fatalf("tick %d: the editors get the tick", i)
		}
		// The editor: this tick's point, and nothing else, every tick.
		if got := stPreviewItems(stPartsOf(t, []stTick{*ticks[0]})); len(got) != 1 || stItemJSON(got[0]) != stDeltaItem(s, len(have)-1, pts) {
			t.Fatalf("editor tick %d: %s", i, stShape(got))
		}
		if !bytes.Equal(ticks[0].msgs[0].data, ticks[1].msgs[0].data) {
			t.Fatalf("tick %d: every editor of the page gets the same text (the author included)", i)
		}
		// The viewers: the same text as each other, in the ticks that are due.
		if (ticks[2] == nil) != (ticks[3] == nil) {
			t.Fatalf("tick %d: one viewer got a tick and the other did not", i)
		}
		if ticks[2] != nil {
			if !bytes.Equal(ticks[2].msgs[0].data, ticks[3].msgs[0].data) {
				t.Fatalf("tick %d: every viewer of the page gets the same text", i)
			}
			parts := stPartsOf(t, []stTick{*ticks[2]})
			for _, p := range parts {
				if p.t() == "layer" {
					t.Fatalf("tick %d: no layer without a tier change", i)
				}
			}
			if v := stPreviewItems(parts); len(v) > 0 {
				viewerTicks = append(viewerTicks, i)
				viewerItems = append(viewerItems, v...)
			}
		}
	}
	if len(viewerTicks) != 2 || viewerTicks[1]-viewerTicks[0] != stEvery {
		t.Fatalf("the viewer gets previews in exactly 2 of %d ticks, every %dth: got %v", 2*stEvery, stEvery, viewerTicks)
	}
	r := newStStrictReader()
	r.apply(t, viewerItems)
	if r.outOfOrder != 0 {
		t.Fatalf("the viewer applies its items in order: %s", stShape(viewerItems))
	}
	got, ok := r.table[s]
	if !ok || len(got) < len(stBase)+stEvery+1 {
		t.Fatalf("the viewer has the points up to its last due tick: %d", len(got))
	}
	stAssertClose(t, got, have[:len(got)], "a prefix of the writer's points")
	var deltas []map[string]any
	for _, i := range viewerItems {
		if stHasPts(i) {
			deltas = append(deltas, i)
		}
	}
	if len(deltas) == 0 || len(stPtsOf(deltas[len(deltas)-1])) != 2*stEvery {
		t.Fatalf("the delta of a due tick carries the %d points of the ticks since the previous one: %s", stEvery, stShape(viewerItems))
	}
	if stCounterWith(metrics.PreviewsDropped, "tier-cadence") <= beforeCadence {
		t.Fatalf("wb_previews_dropped_total{reason=tier-cadence} counts the previews held by the cadence")
	}
	// Elements are not paced: a commit reaches the viewer in the very next tick.
	writer.commit("c-1", "a")
	h.st.WaitWrites(t, 1)
	h.flush()
	h.advance()
	if got := stElementIDsOf(stOfType(viewer.parts(), "elements")); !stEqualStrings(got, []string{"a"}) {
		t.Fatalf("elements every tick for a viewer: %v", got)
	}
}

func TestM4KPerTier(t *testing.T) {
	h := m4Harness(t, func(o *meeting.Options) { o.Protocol.Tiers.KEditor = 2; o.Protocol.Tiers.KViewer = 1 })
	writer := h.stConnect("writer", stViewCaps())
	editor := h.stConnect("writer2", stViewCaps())
	editor2 := h.stConnect("mod", stViewCaps())
	writer.canPreview(page1)
	beforeSkipped := stCounterWith(metrics.PreviewKeyframes, "skipped")
	beforeCap := stCounterWith(metrics.PreviewsDropped, "stream-cap")
	perCount, perSum := stHist(t, metrics.PreviewStreamsPerReceiver, "editor")
	handles := map[string]int{}
	var all []map[string]any
	previewTicks := 0
	tickItems := func() []map[string]any {
		t.Helper()
		ticks := h.tickAll(editor, editor2, writer)
		if ticks[0] == nil || ticks[1] == nil {
			t.Fatalf("the editors get the tick")
		}
		if !bytes.Equal(ticks[0].msgs[0].data, ticks[1].msgs[0].data) {
			t.Fatalf("one text for the editors of the page")
		}
		items := stPreviewItems(stPartsOf(t, []stTick{*ticks[0]}))
		seen := map[int]bool{}
		for _, i := range items {
			seen[stHandle(i)] = true
		}
		if len(seen) > 2 {
			t.Fatalf("at most kEditor (2) streams in one tick: %s", stShape(items))
		}
		if len(items) > 0 {
			previewTicks++
		}
		all = append(all, items...)
		return items
	}
	for _, id := range []string{"f1", "f2", "f3"} {
		writer.keyframe(id, stBase)
		items := tickItems()
		var kf []map[string]any
		for _, i := range items {
			if stIsKF(i) {
				kf = append(kf, i)
			}
		}
		if len(kf) != 1 || kf[0]["id"] != id {
			t.Fatalf("the new stream %s enters: %s", id, stShape(items))
		}
		handles[id] = stHandle(kf[0])
	}
	// The K is f3 and f2 (the most recent); f1 is out. Its input makes it the most recent again: it
	// re-enters with a keyframe carrying every point so far, never with a delta the reader could not place.
	d1 := stEnc(stCat(stBase, stMore), 3)
	if r := writer.deltas("f1", 3, d1); r != preview.DeltaOK {
		t.Fatalf("d1: %s", r)
	}
	back := tickItems()
	if stShape(back) != fmt.Sprintf("%d:k", handles["f1"]) {
		t.Fatalf("f1 re-enters with a keyframe only: %s", stShape(back))
	}
	stAssertClose(t, stPointsOf(t, back[0]), stCat(stBase, stMore), "the keyframe has every point so far")
	if back[0]["id"] != "f1" || back[0]["by"] != "writer" {
		t.Fatalf("keyframe %s", stItemJSON(back[0]))
	}
	if stCounterWith(metrics.PreviewKeyframes, "skipped") <= beforeSkipped {
		t.Fatalf("wb_preview_keyframes_total{reason=skipped} counts the entering keyframe")
	}
	// In the K now (f1, f3): a delta.
	d2 := stEnc(stAll, 5)
	if r := writer.deltas("f1", 5, d2); r != preview.DeltaOK {
		t.Fatalf("d2: %s", r)
	}
	if got := tickItems(); len(got) != 1 || stItemJSON(got[0]) != stDeltaItem(handles["f1"], 5, d2) {
		t.Fatalf("a stream in the K continues with deltas: %s", stShape(got))
	}
	// f2 left when f1 came back: its input brings it back with a keyframe (f3 leaves).
	if r := writer.deltas("f2", 3, stEnc(stCat(stBase, stMore), 3)); r != preview.DeltaOK {
		t.Fatalf("d3: %s", r)
	}
	back2 := tickItems()
	if stShape(back2) != fmt.Sprintf("%d:k", handles["f2"]) {
		t.Fatalf("f2 re-enters with a keyframe: %s", stShape(back2))
	}
	stAssertClose(t, stPointsOf(t, back2[0]), stCat(stBase, stMore), "f2: every point so far")
	// Input to all three in one tick: two reach the editors, the third is dropped by the limit.
	writer.deltas("f3", 3, stEnc(stCat(stBase, stMore), 3))
	writer.deltas("f1", 6, []int64{10, 10})
	writer.deltas("f2", 5, stEnc(stAll, 5))
	capped := tickItems()
	seen := map[int]bool{}
	for _, i := range capped {
		seen[stHandle(i)] = true
	}
	if len(seen) != 2 {
		t.Fatalf("exactly K streams when more had input: %s", stShape(capped))
	}
	if stCounterWith(metrics.PreviewsDropped, "stream-cap") <= beforeCap {
		t.Fatalf("wb_previews_dropped_total{reason=stream-cap} counts the stream over the limit")
	}
	r := newStStrictReader()
	r.apply(t, all)
	if r.outOfOrder != 0 {
		t.Fatalf("an editor applies its items in order (every re-entry came with a keyframe): %s", stShape(all))
	}
	// wb_preview_streams_per_receiver{tier=editor}: observed per receiver per tick with previews, never above K.
	afterCount, afterSum := stHist(t, metrics.PreviewStreamsPerReceiver, "editor")
	if int(afterCount-perCount) < previewTicks {
		t.Fatalf("wb_preview_streams_per_receiver{tier=editor} observed %d times for %d ticks with previews", afterCount-perCount, previewTicks)
	}
	if afterSum-perSum > 2*float64(afterCount-perCount) || afterSum-perSum <= 0 {
		t.Fatalf("no receiver got more than kEditor streams in a tick (and not all zero): sum %v over %d", afterSum-perSum, afterCount-perCount)
	}
}

func TestM4StickyKWithKEditorOne(t *testing.T) {
	h := m4Harness(t, func(o *meeting.Options) { o.Protocol.Tiers.KEditor = 1 })
	writer := h.stConnect("writer", stViewCaps())
	editor := h.stConnect("writer2", stViewCaps())
	writer.canPreview(page1)
	writer.keyframe("f1", stBase)
	h.advance()
	all := editor.items()
	writer.keyframe("f2", stBase)
	h.advance()
	if tk, ok := editor.peer.TryNextTick(meetingtest.Quiet); ok {
		all = append(all, stPreviewItems(stPartsOf(t, []stTick{tk}))...)
	}
	if len(all) != 1 || all[0]["id"] != "f1" || !stIsKF(all[0]) {
		t.Fatalf("f1 took the slot as it opened; f2 opened while f1 was active: %s", stShape(all))
	}
	s1 := stHandle(all[0])
	have := map[string][]preview.Point{"f1": stBase, "f2": stBase}
	step := func(id string, round int) []map[string]any {
		t.Helper()
		next := preview.Point{float64(len(have[id]) + round), float64(len(have[id]))}
		if r := writer.deltas(id, len(have[id]), stEnc(append(append([]preview.Point(nil), have[id]...), next), len(have[id]))); r != preview.DeltaOK {
			t.Fatalf("%s round %d: %s", id, round, r)
		}
		have[id] = append(have[id], next)
		h.advance()
		var items []map[string]any
		if tk, ok := editor.peer.TryNextTick(meetingtest.Quiet); ok {
			items = stPreviewItems(stPartsOf(t, []stTick{tk}))
		}
		all = append(all, items...)
		return items
	}
	for round := 0; round < 3; round++ {
		from := len(have["f1"])
		a := step("f1", round)
		if len(a) != 1 || (stNumOf(a[0], "s") != int64(s1) || stNumOf(a[0], "from") != int64(from) || !stHasPts(a[0])) {
			t.Fatalf("round %d f1: a delta, it keeps the slot: %s", round, stShape(a))
		}
		if b := step("f2", round); len(b) != 0 {
			t.Fatalf("round %d f2: f1 drew in the previous tick, so f2 waits: %s", round, stShape(b))
		}
	}
	// f1 stops (the last f2 tick of the rounds was its first without input): f2 gets the slot in the
	// tick in which f1 has had no input for KHoldDrains ticks, not before.
	var entered []map[string]any
	for idle := 2; idle <= preview.KHoldDrains; idle++ {
		items := step("f2", 10+idle)
		if idle < preview.KHoldDrains {
			if len(items) != 0 {
				t.Fatalf("f1 idle for %d tick(s): still its slot: %s", idle, stShape(items))
			}
		} else {
			entered = items
		}
	}
	if len(entered) != 1 || entered[0]["id"] != "f2" || !stIsKF(entered[0]) {
		t.Fatalf("f2 enters with a keyframe: %s", stShape(entered))
	}
	stAssertClose(t, stPointsOf(t, entered[0]), have["f2"], "every point so far, the ones sent while it waited included")
	s2 := stHandle(entered[0])
	// Now f2 holds the slot: f1's input reaches nothing, f2's next input is a delta.
	if got := step("f1", 20); len(got) != 0 {
		t.Fatalf("f1 is outside the K now: %s", stShape(got))
	}
	from := len(have["f2"])
	again := step("f2", 21)
	if len(again) != 1 || !stHasPts(again[0]) || stHandle(again[0]) != s2 || int(stNumOf(again[0], "from")) != from {
		t.Fatalf("f2 stayed in the K: a delta: %s", stShape(again))
	}
	r := newStStrictReader()
	r.apply(t, all)
	if r.outOfOrder != 0 {
		t.Fatalf("the reader stays in order: %s", stShape(all))
	}
	stAssertClose(t, r.table[s2], have["f2"], "the reader has every point of f2")
	if len(r.table[s1]) >= len(have["f1"]) {
		t.Fatalf("f1 only as far as it got while in the K")
	}
}

func TestM4ViewHiddenMakesTheSocketPassive(t *testing.T) {
	h := m4Harness(t)
	stWithViewers(h, "viewer2")
	writer := h.stConnect("writer", stViewCaps())
	viewer := h.stConnect("viewer", stViewCaps())
	other := h.stConnect("viewer2", stViewCaps())
	writer.canPreview(page1)
	beforeSeq := stCounterWith(metrics.FrameParts, "seq", "passive")
	writer.commit("c-0", "e0")
	h.st.WaitWrites(t, 1)
	h.flush()
	h.advance()
	seq0 := stOfType(viewer.parts(), "elements")[0].seq()
	if seq0 <= 0 {
		t.Fatalf("seq0 %d", seq0)
	}
	other.nextTick()
	writer.nextTick()
	// A view for a page the socket is not subscribed to is ignored: no layer, no error.
	viewer.send(`{"t":"view","pageId":"pres-9/9","visible":false}`)
	h.settle()
	h.advance()
	viewer.noTick("a view for an unsubscribed page brings nothing")
	// A visible view (with a rect) while visible: no tier change, so no layer.
	viewer.send(`{"t":"view","pageId":"slide-1/1","visible":true,"rect":{"x":0,"y":0,"width":800,"height":600}}`)
	h.settle()
	h.advance()
	viewer.noTick("no tier change, no layer")
	if n := len(viewer.peer.Unread()); n != 0 {
		t.Fatalf("an error or a frame on the lane: %d", n)
	}

	viewer.send(`{"t":"view","pageId":"slide-1/1","visible":false}`)
	h.settle()
	viewer.noTick("the layer waits for the tick (it is part of the personal message)")
	h.advance()
	hidden := viewer.parts()
	if !stEqualStrings(stTypesOf(hidden), []string{"layer"}) {
		t.Fatalf("only the layer in that tick: %v", stTypesOf(hidden))
	}
	stAssertLayer(t, "hidden", stLayersOf(hidden)[0], tiers.Passive, tiers.Hidden, 0)
	if viewer.sess.Tier() != tiers.Passive || viewer.peer.Tier() != tiers.Passive {
		t.Fatalf("Tier %s / %s, want passive", viewer.sess.Tier(), viewer.peer.Tier())
	}

	// A commit and a stroke in the same tick: the passive socket gets one seq item, nothing else; the
	// visible viewer gets the elements as before.
	writer.commit("c-1", "e1")
	writer.keyframe("f1", stBase)
	h.st.WaitWrites(t, 2)
	h.flush()
	h.advance()
	got1 := viewer.parts()
	if !stEqualStrings(stTypesOf(got1), []string{"seq"}) {
		t.Fatalf("a seq item only: %v", stTypesOf(got1))
	}
	ack1 := stOfType(writer.parts(), "ack")
	if len(ack1) != 1 || ack1[0].m["txId"] != "c-1" {
		t.Fatalf("the author got its ack")
	}
	if got1[0].seq() != ack1[0].seq() || got1[0].m["pageId"] != page1 || len(got1[0].m) != 3 || !got1[0].envelope {
		t.Fatalf("exactly {t, pageId, seq} of the page after the commit, in the envelope: %v", got1[0].m)
	}
	if got := stElementIDsOf(stOfType(other.parts(), "elements")); !stEqualStrings(got, []string{"e1"}) {
		t.Fatalf("the visible viewer still gets the elements: %v", got)
	}

	// Previews only, over more than a viewer cadence: a passive socket gets nothing at all.
	gotPreviews := false
	for i := 0; i < 2*stEvery+1; i++ {
		writer.deltas("f1", 3+i, []int64{10, 10})
		h.advance()
		viewer.noTick("no previews and no seq without a seq change")
		if tk, ok := other.peer.TryNextTick(meetingtest.Quiet); ok && len(stPreviewItems(stPartsOf(t, []stTick{tk}))) > 0 {
			gotPreviews = true
		}
	}
	if !gotPreviews {
		t.Fatalf("the visible viewer got no previews meanwhile")
	}

	// Two commits released in one tick: at most one seq item, the page's seq after both.
	writer.forget()
	writer.commit("c-2", "e2")
	writer.commit("c-3", "e3")
	h.st.WaitWrites(t, 4)
	h.flush()
	h.advance()
	got3 := viewer.parts()
	if !stEqualStrings(stTypesOf(got3), []string{"seq"}) {
		t.Fatalf("at most one seq item per tick: %v", stTypesOf(got3))
	}
	acks := stOfType(writer.parts(), "ack")
	var ack3 stPart
	for _, a := range acks {
		if a.m["txId"] == "c-3" {
			ack3 = a
		}
	}
	if got3[0].seq() != ack3.seq() || got3[0].seq() <= got1[0].seq() {
		t.Fatalf("the highest seq of the tick: %d vs ack %d", got3[0].seq(), ack3.seq())
	}
	if stCounterWith(metrics.FrameParts, "seq", "passive")-beforeSeq != 2 {
		t.Fatalf("wb_frame_parts_total{part=seq,tier=passive} counts the two seq items: %v", stCounterWith(metrics.FrameParts, "seq", "passive")-beforeSeq)
	}
	h.advance()
	viewer.noTick("an idle tick writes nothing to a passive socket either")

	// Shown again: the layer comes back (viewer by permission) in the next tick's personal message.
	// What it missed does not come by itself: the client re-subscribes with sinceSeq.
	viewer.send(`{"t":"view","pageId":"slide-1/1","visible":true}`)
	h.settle()
	h.advance()
	shown := viewer.parts()
	if len(stLayersOf(shown)) != 1 || len(stOfType(shown, "elements")) != 0 {
		t.Fatalf("one layer on show, the missed elements not pushed: %v", stTypesOf(shown))
	}
	stAssertLayer(t, "shown", stLayersOf(shown)[0], tiers.Viewer, tiers.NoWriteAccess, int64(stTiersOn().KViewer))
	viewer.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q,"sinceSeq":%d}`, page1, seq0))
	pages := viewer.pageAnswer()
	if pages[0].m["full"] != false {
		t.Fatalf("a catch-up from sinceSeq: %v", pages[0].m)
	}
	if got := stSortedStrings(stElementIDsOf(pages)); !stEqualStrings(got, []string{"e1", "e2", "e3"}) {
		t.Fatalf("everything committed while hidden: %v", got)
	}
	if pages[len(pages)-1].seq() != ack3.seq() {
		t.Fatalf("announced at %d, want %d", pages[len(pages)-1].seq(), ack3.seq())
	}
	// Elements flow again, no seq items while visible.
	writer.commit("c-4", "e4")
	h.st.WaitWrites(t, 5)
	h.flush()
	h.advance()
	got4 := viewer.parts()
	if !stEqualStrings(stElementIDsOf(stOfType(got4, "elements")), []string{"e4"}) || len(stOfType(got4, "seq")) != 0 {
		t.Fatalf("elements again, no seq: %v", stTypesOf(got4))
	}
	if viewer.sess.Tier() != tiers.Viewer {
		t.Fatalf("Tier %s", viewer.sess.Tier())
	}
}

func TestM4ViewerCadenceOfTwo(t *testing.T) {
	h := m4Harness(t, func(o *meeting.Options) { o.Protocol.Tiers.ViewerPreviewEvery = 2; o.Protocol.Tiers.KViewer = 3 })
	writer := h.stConnect("writer", stViewCaps())
	viewer, w := h.stConnectKeep("viewer", stViewCaps())
	writer.canPreview(page1)
	vl := stLayersOf(stPartsOf(t, viewer.peer.Ticks()))
	if len(vl) != 1 || vl[0].previewStreams != 3 {
		t.Fatalf("kViewer in the layer: %+v", vl)
	}
	base, _ := w["previewIntervalMs"].(json.Number)
	baseMs, _ := base.Int64()
	if vl[0].previewIntervalMs != 2*baseMs {
		t.Fatalf("the cadence of every 2nd tick: %d, want %d", vl[0].previewIntervalMs, 2*baseMs)
	}
	viewer.forget()
	writer.keyframe("f1", stBase)
	h.advance()
	h.settle()
	viewer.forget()
	due := 0
	for i := 0; i < 6; i++ {
		writer.deltas("f1", len(stBase)+i, []int64{10, 10})
		h.advance()
		if tk, ok := viewer.peer.TryNextTick(meetingtest.Quiet); ok && len(stPreviewItems(stPartsOf(t, []stTick{tk}))) > 0 {
			due++
		}
	}
	if due != 3 {
		t.Fatalf("previews in 3 of 6 ticks, got %d", due)
	}
}

func TestM4LayerOnAPermissionChange(t *testing.T) {
	h := m4Harness(t, func(o *meeting.Options) { o.Protocol.Tiers.KEditor = 5; o.Protocol.Tiers.KViewer = 3 })
	writer := h.stConnect("writer", stViewCaps())
	viewer := h.stConnect("viewer", stViewCaps())
	plain := h.stConnect("writer2", stDeltaCaps())
	// Write access granted to the viewer: permissions and the layer editor in the personal message of the next tick.
	h.route(akka.WriteAccess, map[string]any{"userId": "viewer", "whiteboardWriteAccess": true})
	h.settle()
	viewer.noTick("nothing leaves before the tick")
	h.advance()
	granted := viewer.parts()
	var perms []stPart
	for _, p := range granted {
		if p.t() == "permissions" && p.m["canWrite"] == true {
			perms = append(perms, p)
		}
	}
	if len(perms) != 1 {
		t.Fatalf("the permissions frame: %v", stTypesOf(granted))
	}
	l2 := stLayersOf(granted)
	if len(l2) != 1 {
		t.Fatalf("one layer on the tier change: %v", stTypesOf(granted))
	}
	stAssertLayer(t, "granted", l2[0], tiers.Editor, tiers.WriteAccess, 5)
	if l2[0].previewIntervalMs != 50 {
		t.Fatalf("an editor's hints now: %d", l2[0].previewIntervalMs)
	}
	// Permissions lead the personal message, before the layer.
	var pi, li int
	for n, p := range granted {
		if p.t() == "permissions" {
			pi = n
		}
		if p.t() == "layer" {
			li = n
		}
	}
	if pi > li {
		t.Fatalf("permissions first, then the layer: %v", stTypesOf(granted))
	}
	// The same change for the writer (unchanged) brings it no layer.
	if tk, ok := writer.peer.TryNextTick(meetingtest.Quiet); ok && len(stLayersOf(stPartsOf(t, []stTick{tk}))) != 0 {
		t.Fatalf("no layer for a socket whose tier did not change")
	}
	if viewer.sess.Tier() != tiers.Editor {
		t.Fatalf("Tier %s", viewer.sess.Tier())
	}
	// Revoked: back to viewer.
	h.route(akka.WriteAccess, map[string]any{"userId": "viewer", "whiteboardWriteAccess": false})
	h.settle()
	h.advance()
	l3 := stLayersOf(viewer.parts())
	if len(l3) != 1 {
		t.Fatalf("one layer on the revoke")
	}
	stAssertLayer(t, "revoked", l3[0], tiers.Viewer, tiers.NoWriteAccess, 3)
	// The socket without view got no layer through all this (its permissions still come).
	for _, p := range stPartsOf(t, plain.peer.Ticks()) {
		if p.t() == "layer" {
			t.Fatalf("a layer for a socket without view")
		}
	}
}

func TestM4WriteAccessGrantedToSeveralViewers(t *testing.T) {
	h := m4Harness(t)
	stWithViewers(h, "viewer2", "viewer3")
	writer := h.stConnect("writer", stViewCaps())
	users := []string{"viewer", "viewer2", "viewer3"}
	var readers []*stClient
	for _, u := range users {
		readers = append(readers, h.stConnect(u, stViewCaps()))
	}
	writer.canPreview(page1)
	writer.keyframe("f1", stBase)
	h.advance()
	for i := 0; i < stEvery; i++ {
		writer.deltas("f1", len(stBase)+i, []int64{10, 10})
		h.advance()
	}
	h.settle()
	for _, r := range readers {
		r.forget()
	}
	for _, u := range users {
		h.route(akka.WriteAccess, map[string]any{"userId": u, "whiteboardWriteAccess": true})
	}
	h.settle()
	writer.deltas("f1", len(stBase)+stEvery, []int64{10, 10})
	h.advance()
	texts := map[string]bool{}
	for n, r := range readers {
		parts := r.parts()
		items := stPreviewItems(parts)
		var kf []map[string]any
		for _, i := range items {
			if stIsKF(i) {
				kf = append(kf, i)
			}
		}
		if len(kf) != 1 || kf[0]["id"] != "f1" {
			t.Fatalf("%s: a keyframe of f1 from the editor tier: %s", users[n], stShape(items))
		}
		texts[stItemJSON(kf[0])] = true
		ls := stLayersOf(parts)
		if len(ls) != 1 {
			t.Fatalf("%s: the layer editor: %v", users[n], stTypesOf(parts))
		}
		stAssertLayer(t, users[n], ls[0], tiers.Editor, tiers.WriteAccess, -1)
	}
	if len(texts) != 1 {
		t.Fatalf("the same keyframe for all three: %d texts", len(texts))
	}
}

func TestM4PassiveAuthorAcksAndAckFloor(t *testing.T) {
	h := m4Harness(t)
	v0 := stCounterTotal(t, metrics.OrderViolations)
	author := h.stConnect("writer", stViewCaps())
	other := h.stConnect("writer2", stViewCaps())
	other.commit("o-0", "e0")
	h.st.WaitWrites(t, 1)
	h.flush()
	h.advance()
	seq0 := stOfType(author.parts(), "elements")[0].seq()
	other.nextTick()
	author.send(`{"t":"view","pageId":"slide-1/1","visible":false}`)
	h.settle()
	h.advance()
	author.parts()
	if author.sess.Tier() != tiers.Passive {
		t.Fatalf("Tier %s, want passive", author.sess.Tier())
	}
	// Another user commits, then the author's own commit is released in the same tick.
	passiveFrames, _ := stHist(t, metrics.TickFrames, "passive")
	other.commit("o-1", "e1")
	author.commit("a-1", "mine")
	h.st.WaitWrites(t, 3)
	h.flush()
	h.advance()
	got := author.parts()
	if len(stOfType(got, "elements")) != 0 {
		t.Fatalf("passive: no elements of others: %v", stTypesOf(got))
	}
	acks := stOfType(got, "ack")
	if len(acks) != 1 || acks[0].m["txId"] != "a-1" {
		t.Fatalf("the author gets its ack: %v", stTypesOf(got))
	}
	ackSeq := acks[0].seq()
	if after, _ := stHist(t, metrics.TickFrames, "passive"); after <= passiveFrames {
		t.Fatalf("wb_tick_frames{tier=passive} counts its messages")
	}
	// A client that took its seq from the ack re-subscribes with it on show.
	author.send(`{"t":"view","pageId":"slide-1/1","visible":true}`)
	h.settle()
	author.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q,"sinceSeq":%d}`, page1, ackSeq))
	pages := author.pageAnswer()
	if pages[0].m["full"] != false {
		t.Fatalf("a catch-up: %v", pages[0].m)
	}
	ids := stElementIDsOf(pages)
	hasE1, hasE0 := false, false
	for _, id := range ids {
		hasE1 = hasE1 || id == "e1"
		hasE0 = hasE0 || id == "e0"
	}
	if !hasE1 {
		t.Fatalf("e1 (committed while hidden, below the ack's seq) comes: %v", ids)
	}
	if hasE0 {
		t.Fatalf("not from the start: e0 (seq %d) the author had: %v", seq0, ids)
	}
	// Once: the next subscribe with a seq is taken as it is.
	author.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q,"sinceSeq":%d}`, page1, pages[len(pages)-1].seq()))
	if again := stElementIDsOf(author.pageAnswer()); len(again) != 0 {
		t.Fatalf("nothing more to catch up: %v", again)
	}
	if stCounterTotal(t, metrics.OrderViolations) != v0 {
		t.Fatalf("the order guard counted something")
	}
}

func TestM4UnsubscribeDuringAPageAnswer(t *testing.T) {
	h := m4Harness(t, func(o *meeting.Options) { o.PageChunkSize = 1 })
	v0 := stCounterTotal(t, metrics.OrderViolations)
	writer := h.stConnect("writer", stViewCaps())
	for _, id := range []string{"e1", "e2", "e3", "e4", "e5", "e6"} {
		writer.commit("w-"+id, id)
	}
	h.st.WaitWrites(t, 6)
	h.flush()
	h.advance()
	writer.forget()
	reader := h.stJoin("writer2", stViewCaps())
	reader.hello()
	// The answer is queued but not written (in progress) until the peer releases its ticks.
	reader.peer.HoldTicks(true)
	reader.send(`{"t":"subscribe","pageId":"slide-1/1"}`)
	h.settle()
	h.advance()
	h.settle()
	// Released while the answer is in progress: held behind it (the reader's own ack too).
	writer.commit("w-y", "y")
	reader.commit("r-1", "r")
	h.st.WaitWrites(t, 8)
	h.flush()
	h.advance()
	h.settle()
	reader.send(`{"t":"unsubscribe","pageId":"slide-1/1"}`)
	h.settle()
	reader.peer.ReleaseTicks()
	for i := 0; i < 4; i++ {
		h.advance()
	}
	h.settle()
	got := stPartsOf(t, reader.peer.Ticks())
	pages := stOfType(got, "page")
	if len(pages) == 0 || pages[len(pages)-1].m["complete"] != true {
		t.Fatalf("the answer: %v", stTypesOf(got))
	}
	if len(stOfType(got, "elements")) != 0 {
		t.Fatalf("the held elements of the page are dropped: %v", stTypesOf(got))
	}
	ackSeen := false
	for _, a := range stOfType(got, "ack") {
		ackSeen = ackSeen || a.m["txId"] == "r-1"
	}
	if !ackSeen {
		t.Fatalf("the reader's own ack still comes: %v", stTypesOf(got))
	}
	if n := len(reader.peer.Unread()); n != 0 {
		t.Fatalf("an error on the lane after the unsubscribe: %d frames", n)
	}
	// Subscribing again: a whole answer, and the elements flow behind it.
	reader.forget()
	reader.send(`{"t":"subscribe","pageId":"slide-1/1"}`)
	again := reader.pageAnswer()
	if got := stSortedStrings(stElementIDsOf(again)); !stEqualStrings(got, []string{"e1", "e2", "e3", "e4", "e5", "e6", "r", "y"}) {
		t.Fatalf("the whole page: %v", got)
	}
	writer.commit("w-z", "z")
	h.st.WaitWrites(t, 9)
	h.flush()
	h.advance()
	if got := stElementIDsOf(stOfType(reader.parts(), "elements")); !stEqualStrings(got, []string{"z"}) {
		t.Fatalf("not held behind a stale answer: %v", got)
	}
	if stCounterTotal(t, metrics.OrderViolations) != v0 {
		t.Fatalf("the order guard counted something")
	}
}

func TestM4PageChangeWritesNoLayer(t *testing.T) {
	h := m4Harness(t)
	viewer := h.stConnect("viewer", stViewCaps())
	// What stConnect let out (the first layer) is before the page change.
	mark := viewer.peer.Mark()
	viewer.send(`{"t":"view","pageId":"slide-1/1","visible":false}`)
	viewer.send(`{"t":"unsubscribe","pageId":"slide-1/1"}`)
	viewer.send(`{"t":"subscribe","pageId":"slide-1/2"}`)
	viewer.send(`{"t":"view","pageId":"slide-1/2","visible":true}`)
	viewer.pageAnswer()
	h.advance()
	h.settle()
	for _, p := range stPartsOf(t, viewer.peer.TicksSince(mark)) {
		if p.t() == "layer" {
			t.Fatalf("passive then viewer again in one tick: no layer")
		}
		if p.t() == "error" {
			t.Fatalf("an error: %v", p.m)
		}
	}
	if n := len(viewer.peer.Unread()); n != 0 {
		t.Fatalf("frames on the lane: %d", n)
	}
	// Hidden then shown, then hidden again in one tick: the last tier only.
	viewer.forget()
	viewer.send(`{"t":"view","pageId":"slide-1/2","visible":false}`)
	viewer.send(`{"t":"view","pageId":"slide-1/2","visible":true}`)
	viewer.send(`{"t":"view","pageId":"slide-1/2","visible":false}`)
	h.settle()
	h.advance()
	layers := stLayersOf(viewer.parts())
	if len(layers) != 1 {
		t.Fatalf("one layer: %+v", layers)
	}
	stAssertLayer(t, "hidden", layers[0], tiers.Passive, tiers.Hidden, 0)
}

func TestM4UnsubscribeRemovesThePage(t *testing.T) {
	h := m4Harness(t)
	stWithViewers(h, "viewer2")
	writer := h.stConnect("writer", stViewCaps())
	batchOnly := h.stConnect("viewer", stCaps("batch"))
	old := h.stConnect("viewer2", nil)
	view := h.stConnect("mod", stViewCaps())
	writer.canPreview(page1)
	// Accepted from any socket whose welcome carried features, while the tiers are on.
	batchOnly.send(`{"t":"unsubscribe","pageId":"slide-1/1"}`)
	h.settle()
	h.advance()
	if n := len(batchOnly.peer.Unread()); n != 0 {
		t.Fatalf("an error for an unsubscribe with features: %d frames", n)
	}
	if batchOnly.sess.ViewSubscribed(page1) || !view.sess.ViewSubscribed(page1) {
		t.Fatalf("the page is gone from its subscriptions")
	}
	// Traffic on the page: nothing for the unsubscribed socket, everything for the others.
	writer.commit("c-1", "a")
	writer.keyframe("f1", stBase)
	h.st.WaitWrites(t, 1)
	h.flush()
	h.advance()
	batchOnly.noTick("nothing for an unsubscribed page")
	oldParts := old.parts()
	if !stEqualStrings(stElementIDsOf(stOfType(oldParts, "elements")), []string{"a"}) {
		t.Fatalf("the legacy socket stays subscribed: %v", stTypesOf(oldParts))
	}
	if !stEqualStrings(stElementIDsOf(stOfType(view.parts(), "elements")), []string{"a"}) {
		t.Fatalf("the view socket gets the elements")
	}
	gotLegacyPreviews := len(stPreviewItems(oldParts)) > 0
	for i := 0; i < stEvery+1; i++ {
		writer.deltas("f1", 3+i, []int64{10, 10})
		h.advance()
		batchOnly.noTick("nothing for an unsubscribed page")
		if tk, ok := old.peer.TryNextTick(meetingtest.Quiet); ok && len(stPreviewItems(stPartsOf(t, []stTick{tk}))) > 0 {
			gotLegacyPreviews = true
		}
	}
	if !gotLegacyPreviews {
		t.Fatalf("the legacy socket gets previews")
	}
	// Hidden, then unsubscribed: no seq items either.
	view.forget()
	view.send(`{"t":"view","pageId":"slide-1/1","visible":false}`)
	h.settle()
	h.advance()
	if len(stLayersOf(view.parts())) != 1 {
		t.Fatalf("the layer passive")
	}
	view.send(`{"t":"unsubscribe","pageId":"slide-1/1"}`)
	h.settle()
	h.advance()
	if view.sess.ViewSubscribed(page1) {
		t.Fatalf("still subscribed")
	}
	// Without a subscribed page the socket is an editor again: that layer (as connection.ts
	// tierChanged writes it) is not what this check is about.
	h.settle()
	view.forget()
	writer.commit("c-2", "b")
	h.st.WaitWrites(t, 2)
	h.flush()
	h.advance()
	view.noTick("no seq for a page no longer subscribed")
	// Subscribing again restores the page: a page answer, then the flow.
	batchOnly.send(`{"t":"subscribe","pageId":"slide-1/1"}`)
	back := batchOnly.pageAnswer()
	if got := stSortedStrings(stElementIDsOf(back)); !stEqualStrings(got, []string{"a", "b"}) {
		t.Fatalf("the page answer: %v", got)
	}
	if !batchOnly.sess.ViewSubscribed(page1) {
		t.Fatalf("subscribed again")
	}
	writer.commit("c-3", "c")
	h.st.WaitWrites(t, 3)
	h.flush()
	h.advance()
	if got := stElementIDsOf(stOfType(batchOnly.parts(), "elements")); !stEqualStrings(got, []string{"c"}) {
		t.Fatalf("the flow: %v", got)
	}
}

// stickyK replays the K of a tier at the drain of tick last (stickyK of tick-fanout.test.ts):
// inputs[t] is the stream with input in tick t (one per tick; a stream opens at its first input,
// handles in that order), drains every `every` ticks ending at last. A member with input in the last
// KHoldDrains drains keeps its slot; the open ones go to the most recent by last input.
func stStickyK(inputs []string, last, stEvery, k int) []string {
	var inK []string
	quiet := map[string]int{}
	prev := -1
	for t := last % stEvery; t <= last; t += stEvery {
		lastAt := map[string]int{}
		for n := 0; n <= t && n < len(inputs); n++ {
			lastAt[inputs[n]] = n
		}
		if len(lastAt) == 0 {
			continue
		}
		changed := map[string]bool{}
		for n := prev + 1; n <= t && n < len(inputs); n++ {
			changed[inputs[n]] = true
		}
		prev = t
		for id := range lastAt {
			if changed[id] {
				quiet[id] = 0
			} else {
				quiet[id]++
			}
		}
		recent := func(ids []string) {
			sort.SliceStable(ids, func(a, b int) bool {
				if lastAt[ids[a]] != lastAt[ids[b]] {
					return lastAt[ids[a]] > lastAt[ids[b]]
				}
				return ids[a] < ids[b]
			})
		}
		var held []string
		for _, id := range inK {
			if quiet[id] < preview.KHoldDrains {
				held = append(held, id)
			}
		}
		recent(held)
		if len(held) > k {
			held = held[:k]
		}
		var rest []string
		for id := range lastAt {
			isHeld := false
			for _, h := range held {
				isHeld = isHeld || h == id
			}
			if !isHeld {
				rest = append(rest, id)
			}
		}
		recent(rest)
		inK = append(append([]string(nil), held...), rest[:min(len(rest), k-len(held))]...)
	}
	return inK
}

func TestM4LegacySocketsAreEditorOrViewerByPermission(t *testing.T) {
	h := m4Harness(t, func(o *meeting.Options) { o.Protocol.Tiers.KViewer = 2 })
	stWithViewers(h, "viewer2")
	writer := h.stConnect("writer", stViewCaps())
	oldEditor := h.stConnect("writer2", nil)
	oldViewer := h.stConnect("viewer", nil)
	batchViewer := h.stConnect("viewer2", stCaps("batch"))
	writer.canPreview(page1)
	ids := []string{"f1", "f2", "f3"}
	for _, id := range ids {
		writer.keyframe(id, stBase)
		h.advance()
		h.settle()
	}
	for _, c := range []*stClient{oldEditor, oldViewer, batchViewer} {
		c.forget()
	}
	have := map[string][]preview.Point{"f1": stBase, "f2": stBase, "f3": stBase}
	var sentAt []string
	var viewerTicks []int
	for i := 1; i <= 2*stEvery; i++ {
		id := ids[(i-1)%len(ids)]
		next := preview.Point{float64(len(have[id]) + i), float64(i)}
		writer.deltas(id, len(have[id]), stEnc(append(append([]preview.Point(nil), have[id]...), next), len(have[id])))
		have[id] = append(have[id], next)
		sentAt = append(sentAt, id)
		ticks := h.tickAll(oldEditor, oldViewer, batchViewer)
		if ticks[0] == nil {
			t.Fatalf("tick %d: the legacy editor gets the tick", i)
		}
		// The legacy editor: the whole element of the stream that changed, every tick, as v1 texts.
		editorParts := stPartsOf(t, []stTick{*ticks[0]})
		editorItems := stPreviewItems(editorParts)
		if len(editorItems) != 1 || editorItems[0]["element"].(map[string]any)["id"] != id || len(editorItems[0]) != 2 {
			t.Fatalf("tick %d: the legacy editor gets the changed element as the v1 item: %v", i, editorItems)
		}
		stAssertClose(t, stPointsOf(t, editorItems[0]), have[id], fmt.Sprintf("tick %d: every point so far", i))
		for _, p := range editorParts {
			if p.envelope || (p.t() != "previews" && p.t() != "elements" && p.t() != "ack" && p.t() != "page") {
				t.Fatalf("legacy editor: a v1 type outside an envelope, got %s envelope %v", p.t(), p.envelope)
			}
		}
		// The legacy viewer and the batch-only viewer: the same elements, only in the due ticks.
		if (ticks[1] == nil) != (ticks[2] == nil) {
			t.Fatalf("tick %d: a batch socket without preview-delta is a viewer of the same legacy form", i)
		}
		if ticks[1] == nil {
			continue
		}
		viewerItems := stPreviewItems(stPartsOf(t, []stTick{*ticks[1]}))
		batchItems := stPreviewItems(stPartsOf(t, []stTick{*ticks[2]}))
		idsOf := func(items []map[string]any) []string {
			var out []string
			for _, x := range items {
				out = append(out, x["element"].(map[string]any)["id"].(string))
			}
			sort.Strings(out)
			return out
		}
		if !stEqualStrings(idsOf(batchItems), idsOf(viewerItems)) {
			t.Fatalf("tick %d: the batch viewer and the legacy viewer differ: %v vs %v", i, idsOf(batchItems), idsOf(viewerItems))
		}
		for _, p := range stPartsOf(t, []stTick{*ticks[2]}) {
			if p.t() == "layer" || p.t() == "seq" {
				t.Fatalf("no layer or seq without view, got %s", p.t())
			}
		}
		if len(viewerItems) == 0 {
			continue
		}
		viewerTicks = append(viewerTicks, i)
		got := idsOf(viewerItems)
		if len(got) > 2 {
			t.Fatalf("tick %d: at most kViewer (2) elements, got %v", i, got)
		}
		// The keyframes before the loop are ticks -2, -1 and 0, one input per tick, so the order of
		// last input is exact: the input of loop tick i is inputs[i + 2].
		expected := stSortedStrings(stStickyK(append([]string{"f1", "f2", "f3"}, sentAt...), i+2, stEvery, 2))
		if !stEqualStrings(got, expected) {
			t.Fatalf("tick %d: the K of the viewer tier: %v, want %v", i, got, expected)
		}
		for _, item := range viewerItems {
			if len(item) != 2 || item["by"] != "writer" {
				t.Fatalf("the v1 item: %s", stItemJSON(item))
			}
			id := item["element"].(map[string]any)["id"].(string)
			stAssertClose(t, stPointsOf(t, item), have[id], fmt.Sprintf("tick %d: %s with every point so far", i, id))
		}
	}
	if len(viewerTicks) != 2 || viewerTicks[1]-viewerTicks[0] != stEvery {
		t.Fatalf("the legacy viewer gets previews in exactly 2 of %d ticks: %v", 2*stEvery, viewerTicks)
	}
	for _, c := range []*stClient{oldEditor, oldViewer} {
		for _, p := range stPartsOf(t, c.peer.Ticks()) {
			if p.t() == "layer" || p.t() == "seq" || p.envelope {
				t.Fatalf("%s: %s envelope %v", c.user, p.t(), p.envelope)
			}
		}
	}
}

func TestM4TiersOffKeepsM3(t *testing.T) {
	h := m4Harness(t, func(o *meeting.Options) { o.Protocol.Tiers = stTiersOff(); o.Protocol.Tiers.KViewer = 1 })
	seqBefore := stCounterWith(metrics.FrameParts, "seq", "passive")
	// With the tiers off the gateway does not grant view (lifecycle.Offer): the caps carry batch and preview-delta.
	writer, _ := h.stConnectKeep("writer", stDeltaCaps())
	viewer, w := h.stConnectKeep("viewer", stDeltaCaps())
	if !reflect.DeepEqual(w["features"], []any{"batch", "preview-delta"}) {
		t.Fatalf("features %v", w["features"])
	}
	if len(stLayersOf(stPartsOf(t, viewer.peer.Ticks()))) != 0 || len(stLayersOf(stPartsOf(t, writer.peer.Ticks()))) != 0 {
		t.Fatalf("no layer without the tiers")
	}
	writer.canPreview(page1)
	viewer.forget()
	writer.keyframe("f1", stBase)
	writer.keyframe("f2", stBase)
	h.advance()
	handles := map[string]int{}
	for _, i := range viewer.items() {
		if stIsKF(i) {
			handles[i["id"].(string)] = stHandle(i)
		}
	}
	if len(handles) != 2 {
		t.Fatalf("both streams reach the viewer in the next tick: no K: %v", handles)
	}
	n := 3
	for i := 1; i <= stEvery; i++ {
		writer.deltas("f1", n, []int64{10, 10})
		writer.deltas("f2", n, []int64{10, 10})
		n++
		h.advance()
		items := viewer.items()
		var got []int
		for _, it := range items {
			got = append(got, stHandle(it))
			if !stHasPts(it) || int(stNumOf(it, "from")) != n-1 {
				t.Fatalf("tick %d: deltas only, from this tick's count: %s", i, stShape(items))
			}
		}
		sort.Ints(got)
		want := []int{handles["f1"], handles["f2"]}
		sort.Ints(want)
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("tick %d: every tick, every stream, as in M3: %v", i, got)
		}
	}
	// A commit: still a reader of elements, never passive, no seq items.
	writer.commit("c-1", "a")
	h.st.WaitWrites(t, 1)
	h.flush()
	h.advance()
	got := viewer.parts()
	if !stEqualStrings(stElementIDsOf(stOfType(got, "elements")), []string{"a"}) || len(stOfType(got, "seq")) != 0 {
		t.Fatalf("still subscribed, not passive: %v", stTypesOf(got))
	}
	if stCounterWith(metrics.FrameParts, "seq", "passive") != seqBefore {
		t.Fatalf("a seq item counted with the tiers off")
	}
	if viewer.sess.Tier() != tiers.Viewer {
		t.Fatalf("Tier %s", viewer.sess.Tier())
	}
}
