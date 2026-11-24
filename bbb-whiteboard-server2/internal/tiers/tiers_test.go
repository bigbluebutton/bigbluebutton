package tiers_test

// The pure tier module of M4-SPEC section 2 (src/tick/tiers.ts, test/tiers.test.ts): the tier of a
// socket for a page, whether its previews are due in a tick, the K most recent streams of a receiver
// (ties by handle) and the texts of the layer and seq frames; plus the settings (tierSettings and
// layerHints of ticker.ts) the Go port reads from the config.

import (
	"encoding/json"
	"fmt"
	"reflect"
	"sort"
	"strings"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/config"
	"bbb-whiteboard-server2/internal/tiers"
)

var reasons = []tiers.LayerReason{tiers.WriteAccess, tiers.NoWriteAccess, tiers.Hidden}

func at(ms int64) time.Time { return time.UnixMilli(ms) }

func TestTierLabels(t *testing.T) {
	if got := []tiers.Tier{tiers.Editor, tiers.Viewer, tiers.Passive}; !reflect.DeepEqual(tiers.All, got) {
		t.Fatalf("All = %v, want editor, viewer, passive in label order", tiers.All)
	}
	for _, c := range []struct {
		tier tiers.Tier
		want string
	}{{tiers.Editor, "editor"}, {tiers.Viewer, "viewer"}, {tiers.Passive, "passive"}} {
		if string(c.tier) != c.want {
			t.Fatalf("tier %q, want %q (the label value of every family with a tier label)", c.tier, c.want)
		}
	}
	for _, c := range []struct {
		r    tiers.LayerReason
		want string
	}{{tiers.WriteAccess, "write-access"}, {tiers.NoWriteAccess, "no-write-access"}, {tiers.Hidden, "hidden"}} {
		if string(c.r) != c.want {
			t.Fatalf("reason %q, want %q", c.r, c.want)
		}
	}
}

func TestOf(t *testing.T) {
	cases := []struct {
		canWrite, visible bool
		want              tiers.Tier
	}{
		{true, true, tiers.Editor},
		{false, true, tiers.Viewer},
		{true, false, tiers.Passive}, // a hidden page is passive even for a writer
		{false, false, tiers.Passive},
	}
	for _, c := range cases {
		if got := tiers.Of(c.canWrite, c.visible); got != c.want {
			t.Fatalf("Of(%v, %v) = %q, want %q", c.canWrite, c.visible, got, c.want)
		}
	}
}

func TestReasonOf(t *testing.T) {
	cases := map[tiers.Tier]tiers.LayerReason{tiers.Editor: tiers.WriteAccess, tiers.Viewer: tiers.NoWriteAccess, tiers.Passive: tiers.Hidden}
	for tier, want := range cases {
		if got := tiers.ReasonOf(tier); got != want {
			t.Fatalf("ReasonOf(%s) = %q, want %q", tier, got, want)
		}
	}
}

func TestPreviewsDue(t *testing.T) {
	for tickNo := uint64(0); tickNo < 20; tickNo++ {
		if !tiers.PreviewsDue(tiers.Editor, tickNo, 4) {
			t.Fatalf("editor at tick %d: not due", tickNo)
		}
		if tiers.PreviewsDue(tiers.Passive, tickNo, 4) {
			t.Fatalf("passive at tick %d: due", tickNo)
		}
		if got := tiers.PreviewsDue(tiers.Viewer, tickNo, 4); got != (tickNo%4 == 0) {
			t.Fatalf("viewer at tick %d: %v", tickNo, got)
		}
	}
	// The boundaries of the modulo: 0 is a multiple, 1 to 3 are not, 4 and 8 are, large counters too.
	for _, c := range []struct {
		tickNo uint64
		want   bool
	}{{0, true}, {1, false}, {3, false}, {4, true}, {8, true}, {1_000_000, true}, {1_000_001, false}} {
		if got := tiers.PreviewsDue(tiers.Viewer, c.tickNo, 4); got != c.want {
			t.Fatalf("viewer at %d every 4: %v, want %v", c.tickNo, got, c.want)
		}
	}
	// viewerEvery 1 (and below): a viewer every tick, like an editor; 2: every other tick.
	for tickNo := uint64(0); tickNo < 6; tickNo++ {
		if !tiers.PreviewsDue(tiers.Viewer, tickNo, 1) || !tiers.PreviewsDue(tiers.Viewer, tickNo, 0) {
			t.Fatalf("every 1 at %d: not due", tickNo)
		}
	}
	var got []bool
	for n := uint64(0); n < 6; n++ {
		got = append(got, tiers.PreviewsDue(tiers.Viewer, n, 2))
	}
	if !reflect.DeepEqual(got, []bool{true, false, true, false, true, false}) {
		t.Fatalf("every 2: %v", got)
	}
	// Passive never, not even where a viewer would be due.
	if tiers.PreviewsDue(tiers.Passive, 0, 1) || tiers.PreviewsDue(tiers.Passive, 4, 4) {
		t.Fatalf("passive is never due")
	}
}

func candidates() []tiers.Candidate {
	return []tiers.Candidate{
		{S: 1, LastInputAt: at(100)},
		{S: 2, LastInputAt: at(300)},
		{S: 3, LastInputAt: at(200)},
		{S: 4, LastInputAt: at(300)},
		{S: 5, LastInputAt: at(50)},
	}
}

func TestTopK(t *testing.T) {
	streams := candidates()
	cases := []struct {
		k    int
		want []int
	}{
		{3, []int{2, 4, 3}}, // most recent first; 2 before 4 on the tie at 300
		{1, []int{2}},
		{5, []int{2, 4, 3, 1, 5}},   // k equal to the count: all of them, sorted
		{100, []int{2, 4, 3, 1, 5}}, // k above the count: all of them
		{0, nil},                    // k 0: nothing
		{-1, nil},
	}
	for _, c := range cases {
		if got := tiers.TopK(streams, c.k); len(got) != len(c.want) || (len(got) > 0 && !reflect.DeepEqual(got, c.want)) {
			t.Fatalf("TopK(k=%d) = %v, want %v", c.k, got, c.want)
		}
	}
	if got := tiers.TopK(nil, 8); len(got) != 0 {
		t.Fatalf("no streams: %v", got)
	}
	if got := tiers.TopK(nil, 0); len(got) != 0 {
		t.Fatalf("no streams, k 0: %v", got)
	}
	// The input order does not matter and the input is not changed.
	reversed := candidates()
	for i, j := 0, len(reversed)-1; i < j; i, j = i+1, j-1 {
		reversed[i], reversed[j] = reversed[j], reversed[i]
	}
	copyOf := append([]tiers.Candidate(nil), reversed...)
	if got := tiers.TopK(reversed, 3); !reflect.DeepEqual(got, []int{2, 4, 3}) {
		t.Fatalf("reversed input: %v", got)
	}
	if !reflect.DeepEqual(reversed, copyOf) {
		t.Fatalf("TopK changed its input")
	}
	// All tied: ascending handles, cut at k.
	tied := []tiers.Candidate{{S: 9, LastInputAt: at(7)}, {S: 3, LastInputAt: at(7)}, {S: 6, LastInputAt: at(7)}}
	if got := tiers.TopK(tied, 2); !reflect.DeepEqual(got, []int{3, 6}) {
		t.Fatalf("tied k 2: %v", got)
	}
	if got := tiers.TopK(tied, 3); !reflect.DeepEqual(got, []int{3, 6, 9}) {
		t.Fatalf("tied k 3: %v", got)
	}
	// One stream.
	one := []tiers.Candidate{{S: 42, LastInputAt: at(0)}}
	if got := tiers.TopK(one, 1); !reflect.DeepEqual(got, []int{42}) {
		t.Fatalf("one stream: %v", got)
	}
	if got := tiers.TopK(one, 0); len(got) != 0 {
		t.Fatalf("one stream, k 0: %v", got)
	}
}

func TestTopKExactlyK(t *testing.T) {
	streams := make([]tiers.Candidate, 40)
	for i := range streams {
		streams[i] = tiers.Candidate{S: i + 1, LastInputAt: at(int64((i * 7919) % 13))}
	}
	lastOf := map[int]time.Time{}
	for _, s := range streams {
		lastOf[s.S] = s.LastInputAt
	}
	for _, k := range []int{1, 2, 8, 16, 39, 40} {
		out := tiers.TopK(streams, k)
		if len(out) != k {
			t.Fatalf("k %d: %d handles", k, len(out))
		}
		kept := map[int]time.Time{}
		for _, s := range out {
			if _, dup := kept[s]; dup {
				t.Fatalf("k %d: handle %d twice", k, s)
			}
			lastAt, known := lastOf[s]
			if !known {
				t.Fatalf("k %d: %d is not a handle of the input", k, s)
			}
			kept[s] = lastAt
		}
		// Nothing left out is more recent than anything kept; ties outside are larger handles.
		var minKept time.Time
		first := true
		for _, lastAt := range kept {
			if first || lastAt.Before(minKept) {
				minKept, first = lastAt, false
			}
		}
		for _, x := range streams {
			if _, in := kept[x.S]; in {
				continue
			}
			if x.LastInputAt.After(minKept) {
				t.Fatalf("k %d: stream %d (%v) left out while %v kept", k, x.S, x.LastInputAt, minKept)
			}
			if x.LastInputAt.Equal(minKept) {
				for s, lastAt := range kept {
					if lastAt.Equal(minKept) && s >= x.S {
						t.Fatalf("k %d: on the tie, %d kept over %d", k, s, x.S)
					}
				}
			}
		}
		// Ordered most recent first.
		for i := 1; i < len(out); i++ {
			a, b := kept[out[i-1]], kept[out[i]]
			if !(a.After(b) || (a.Equal(b) && out[i-1] < out[i])) {
				t.Fatalf("k %d: order at %d: %v", k, i, out)
			}
		}
	}
}

func parse(t *testing.T, text []byte) map[string]any {
	t.Helper()
	var m map[string]any
	dec := json.NewDecoder(strings.NewReader(string(text)))
	dec.UseNumber()
	if err := dec.Decode(&m); err != nil {
		t.Fatalf("%s is not a JSON object: %v", text, err)
	}
	return m
}

func keysOf(m map[string]any) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func TestLayerFrame(t *testing.T) {
	hints := tiers.Hints{TickMs: 50, PreviewIntervalMs: 50, PreviewStreams: 16}
	for _, tier := range tiers.All {
		for _, reason := range reasons {
			text := tiers.LayerFrame(tier, hints, reason)
			want := fmt.Sprintf(`{"t":"layer","layer":%q,"tickMs":50,"previewIntervalMs":50,"previewStreams":16,"reason":%q}`, tier, reason)
			if string(text) != want {
				t.Fatalf("LayerFrame(%s, %s):\n  %s\nwant\n  %s", tier, reason, text, want)
			}
			f := parse(t, text)
			if !reflect.DeepEqual(keysOf(f), []string{"layer", "previewIntervalMs", "previewStreams", "reason", "t", "tickMs"}) {
				t.Fatalf("keys %v", keysOf(f))
			}
		}
	}
	// The hints are copied as given: a viewer's cadence and limit.
	viewer := parse(t, tiers.LayerFrame(tiers.Viewer, tiers.Hints{TickMs: 60, PreviewIntervalMs: 240, PreviewStreams: 8}, tiers.NoWriteAccess))
	if viewer["layer"] != "viewer" || viewer["tickMs"] != json.Number("60") || viewer["previewIntervalMs"] != json.Number("240") || viewer["previewStreams"] != json.Number("8") || viewer["reason"] != "no-write-access" {
		t.Fatalf("viewer layer %v", viewer)
	}
	passive := parse(t, tiers.LayerFrame(tiers.Passive, tiers.Hints{TickMs: 50, PreviewIntervalMs: 50, PreviewStreams: 0}, tiers.Hidden))
	if passive["layer"] != "passive" || passive["previewStreams"] != json.Number("0") || passive["reason"] != "hidden" {
		t.Fatalf("passive layer %v", passive)
	}
	// The frame carries no seq (I7: only elements, acks and page answers announce one).
	if _, has := passive["seq"]; has {
		t.Fatalf("a layer frame carries a seq: %v", passive)
	}
}

func TestSeqFrame(t *testing.T) {
	if got := string(tiers.SeqFrame("pres-1/1", 12)); got != `{"t":"seq","pageId":"pres-1/1","seq":12}` {
		t.Fatalf("SeqFrame: %s", got)
	}
	if got := string(tiers.SeqFrame("p", 0)); got != `{"t":"seq","pageId":"p","seq":0}` {
		t.Fatalf("SeqFrame seq 0: %s", got)
	}
	parsed := parse(t, tiers.SeqFrame("pres-1/1", 12))
	if !reflect.DeepEqual(parsed, map[string]any{"t": "seq", "pageId": "pres-1/1", "seq": json.Number("12")}) {
		t.Fatalf("parsed %v", parsed)
	}
	// The key order is t, pageId, seq.
	text := string(tiers.SeqFrame("pres-1/1", 12))
	if !(strings.Index(text, `"t"`) < strings.Index(text, `"pageId"`) && strings.Index(text, `"pageId"`) < strings.Index(text, `"seq":`)) {
		t.Fatalf("key order of %s", text)
	}
	// The page id goes through JSON: a quote or a backslash inside it stays valid JSON.
	odd := `a"b\c`
	f := parse(t, tiers.SeqFrame(odd, 7))
	if f["pageId"] != odd || f["seq"] != json.Number("7") {
		t.Fatalf("odd page id: %v", f)
	}
	if got := string(tiers.SeqFrame(odd, 7)); got != `{"t":"seq","pageId":"a\"b\\c","seq":7}` {
		t.Fatalf("odd page id text: %s", got)
	}
	// Large seqs stay integers.
	if got := parse(t, tiers.SeqFrame("p", 9007199254740991))["seq"]; got != json.Number("9007199254740991") {
		t.Fatalf("large seq: %v", got)
	}
}

// Settings clamp like tierSettings of ticker.ts: kEditor and kViewer at least 0, viewerPreviewEvery
// at least 1 (2.5 would make the viewers' previews due only every fifth tick); the other values as
// given. The config holds whole numbers, so no rounding applies.
func TestSettingsFrom(t *testing.T) {
	got := tiers.SettingsFrom(config.Tiers{Enabled: true, KEditor: 16, KViewer: 8, ViewerPreviewEvery: 4, WriterCapacity: 25})
	want := tiers.Settings{Enabled: true, KEditor: 16, KViewer: 8, ViewerPreviewEvery: 4, WriterCapacity: 25}
	if got != want {
		t.Fatalf("SettingsFrom defaults: %+v, want %+v", got, want)
	}
	clamped := tiers.SettingsFrom(config.Tiers{Enabled: false, KEditor: -3, KViewer: -1, ViewerPreviewEvery: 0, WriterCapacity: 0})
	if clamped.KEditor != 0 || clamped.KViewer != 0 {
		t.Fatalf("negative K not clamped to 0: %+v", clamped)
	}
	if clamped.ViewerPreviewEvery != 1 {
		t.Fatalf("viewerPreviewEvery 0 not clamped to 1: %+v", clamped)
	}
	if clamped.Enabled {
		t.Fatalf("enabled false became true")
	}
	if below := tiers.SettingsFrom(config.Tiers{ViewerPreviewEvery: -4}); below.ViewerPreviewEvery != 1 {
		t.Fatalf("viewerPreviewEvery -4: %d, want 1", below.ViewerPreviewEvery)
	}
	if kept := tiers.SettingsFrom(config.Tiers{KEditor: 1, KViewer: 2, ViewerPreviewEvery: 2}); kept.KEditor != 1 || kept.KViewer != 2 || kept.ViewerPreviewEvery != 2 {
		t.Fatalf("values in range changed: %+v", kept)
	}
}

// PreviewIntervalMs is the cadence hint of the welcome (M3-SPEC section 1 item 7): the tick, at
// least 50 ms.
func TestPreviewIntervalMs(t *testing.T) {
	for _, c := range []struct{ tick, want int }{{50, 50}, {60, 60}, {250, 250}, {20, 50}, {0, 50}, {49, 50}, {51, 51}} {
		if got := tiers.PreviewIntervalMs(c.tick); got != c.want {
			t.Fatalf("PreviewIntervalMs(%d) = %d, want %d", c.tick, got, c.want)
		}
	}
}

// HintsFor is layerHints of ticker.ts: the viewer's cadence is the base interval times
// viewerPreviewEvery and its K is kViewer; the editor's the base and kEditor; a passive socket the
// base and 0 streams.
func TestHintsFor(t *testing.T) {
	s := tiers.Settings{Enabled: true, KEditor: 16, KViewer: 8, ViewerPreviewEvery: 4, WriterCapacity: 25}
	cases := []struct {
		tier tiers.Tier
		tick int
		want tiers.Hints
	}{
		{tiers.Editor, 50, tiers.Hints{TickMs: 50, PreviewIntervalMs: 50, PreviewStreams: 16}},
		{tiers.Viewer, 50, tiers.Hints{TickMs: 50, PreviewIntervalMs: 200, PreviewStreams: 8}},
		{tiers.Passive, 50, tiers.Hints{TickMs: 50, PreviewIntervalMs: 50, PreviewStreams: 0}},
		// A longer tick moves every interval; a tick under 50 ms keeps the 50 ms floor.
		{tiers.Viewer, 60, tiers.Hints{TickMs: 60, PreviewIntervalMs: 240, PreviewStreams: 8}},
		{tiers.Editor, 250, tiers.Hints{TickMs: 250, PreviewIntervalMs: 250, PreviewStreams: 16}},
		{tiers.Editor, 20, tiers.Hints{TickMs: 20, PreviewIntervalMs: 50, PreviewStreams: 16}},
		{tiers.Viewer, 20, tiers.Hints{TickMs: 20, PreviewIntervalMs: 200, PreviewStreams: 8}},
	}
	for _, c := range cases {
		if got := tiers.HintsFor(c.tier, c.tick, s); got != c.want {
			t.Fatalf("HintsFor(%s, %d) = %+v, want %+v", c.tier, c.tick, got, c.want)
		}
	}
	other := tiers.Settings{KEditor: 5, KViewer: 3, ViewerPreviewEvery: 2}
	if got := tiers.HintsFor(tiers.Viewer, 50, other); got != (tiers.Hints{TickMs: 50, PreviewIntervalMs: 100, PreviewStreams: 3}) {
		t.Fatalf("viewer with every 2 and kViewer 3: %+v", got)
	}
	if got := tiers.HintsFor(tiers.Editor, 50, other); got != (tiers.Hints{TickMs: 50, PreviewIntervalMs: 50, PreviewStreams: 5}) {
		t.Fatalf("editor with kEditor 5: %+v", got)
	}
	// The hints go into the layer frame as they are.
	f := parse(t, tiers.LayerFrame(tiers.Viewer, tiers.HintsFor(tiers.Viewer, 50, s), tiers.ReasonOf(tiers.Viewer)))
	if f["previewIntervalMs"] != json.Number("200") || f["previewStreams"] != json.Number("8") || f["reason"] != "no-write-access" {
		t.Fatalf("viewer layer from HintsFor: %v", f)
	}
}
