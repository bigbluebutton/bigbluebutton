package preview_test

// The stream state of one page (M3-SPEC section 1 items 1, 3, 6 and section 2, M4-SPEC sections 1,
// 2 and 6; src/preview/streams.ts, test/preview-streams.test.ts): integer handles per page from 1,
// never reused; a keyframe opens or restarts the stream of an element id; a delta is accepted only
// when its from is the stream's point count; the bytes of a stream per second are capped (the stream
// ends); set takes the whitelist only; end, a sweep by timeout; Tick gives the items of one tick in
// both forms once, then resets; with the tiers a cursor per tier and a sticky K.

import (
	"encoding/json"
	"fmt"
	"math"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/config"
	"bbb-whiteboard-server2/internal/preview"
	"bbb-whiteboard-server2/internal/tiers"
)

var (
	opts = preview.Options{MaxBytesPerStreamPerSecond: 4096, Timeout: 2 * time.Second}
	t0   = time.UnixMilli(1_700_000_000_000)
)

func ms(n int64) time.Time { return t0.Add(time.Duration(n) * time.Millisecond) }

type item = map[string]any

func newPage(o preview.Options) *preview.PagePreviews[string] {
	return preview.NewPagePreviews[string](o)
}

func num(v float64) string { return strconv.FormatFloat(v, 'f', -1, 64) }

func pointsJSON(points []preview.Point) string {
	parts := make([]string, len(points))
	for i, p := range points {
		parts[i] = "[" + num(p[0]) + "," + num(p[1]) + "]"
	}
	return "[" + strings.Join(parts, ",") + "]"
}

// freedraw is the element of the Node test, as JSON.stringify writes it (the extra members after).
func freedraw(t *testing.T, id string, points []preview.Point, extra ...string) preview.Element {
	t.Helper()
	text := fmt.Sprintf(`{"id":%q,"type":"freedraw","x":100,"y":200,"width":10,"height":10,"angle":0,"strokeColor":"#1e1e1e","opacity":100,"version":1,"versionNonce":1,"isDeleted":false,"index":"a1","points":%s,"pressures":[],"simulatePressure":true`, id, pointsJSON(points))
	for _, e := range extra {
		text += "," + e
	}
	text += "}"
	return element(t, text)
}

func element(t *testing.T, text string) preview.Element {
	t.Helper()
	el, ok := preview.ParseElement([]byte(text))
	if !ok {
		t.Fatalf("ParseElement(%s) refused", text)
	}
	return el
}

func members(t *testing.T, text string) []preview.Member {
	t.Helper()
	m, ok := preview.ParseMembers([]byte(text))
	if !ok {
		t.Fatalf("ParseMembers(%s) refused", text)
	}
	return m
}

func parseText(t *testing.T, text []byte) item {
	t.Helper()
	dec := json.NewDecoder(strings.NewReader(string(text)))
	var m item
	if err := dec.Decode(&m); err != nil {
		t.Fatalf("item %s is not a JSON object: %v", text, err)
	}
	return m
}

func parseAll(t *testing.T, texts [][]byte) []item {
	t.Helper()
	out := make([]item, 0, len(texts))
	for _, text := range texts {
		out = append(out, parseText(t, text))
	}
	return out
}

func itemTexts(items []preview.Item[string]) [][]byte {
	out := make([][]byte, len(items))
	for i, it := range items {
		out[i] = it.Text
	}
	return out
}

func legacyTexts(items []preview.LegacyItem[string]) [][]byte {
	out := make([][]byte, len(items))
	for i, it := range items {
		out[i] = it.Text
	}
	return out
}

func handleOf(i item) int { return int(i["s"].(float64)) }

func isKeyframe(i item) bool { return i["k"] == float64(1) }
func isEnd(i item) bool      { return i["end"] == float64(1) }
func hasPts(i item) bool     { _, ok := i["pts"]; return ok }
func hasSet(i item) bool     { _, ok := i["set"]; return ok }

func keyframesIn(items []item) []item {
	var out []item
	for _, i := range items {
		if isKeyframe(i) {
			out = append(out, i)
		}
	}
	return out
}

func pointsOf(t *testing.T, el any) []preview.Point {
	t.Helper()
	m, _ := el.(item)
	raw, _ := m["points"].([]any)
	out := make([]preview.Point, 0, len(raw))
	for _, p := range raw {
		pair, _ := p.([]any)
		if len(pair) < 2 {
			t.Fatalf("not a point: %v", p)
		}
		out = append(out, preview.Point{pair[0].(float64), pair[1].(float64)})
	}
	return out
}

func ptsOf(i item) []int64 {
	raw, _ := i["pts"].([]any)
	out := make([]int64, len(raw))
	for n, v := range raw {
		out[n] = int64(v.(float64))
	}
	return out
}

func bytesOf(pts []int64) int {
	b, _ := json.Marshal(pts)
	return len(b)
}

// withDeltas is the points so far of one stream as a delta reader keeps them: keyframe points, then
// decoded deltas.
func withDeltas(points []preview.Point, chunks ...[]preview.Point) []preview.Point {
	all := points
	for _, chunk := range chunks {
		all = preview.DecodeDeltas(all, preview.EncodeDeltas(append(append([]preview.Point(nil), all...), chunk...), len(all)))
	}
	return all
}

// send sends the points of next as one delta from the stream's count; returns the deltas sent.
func send(p *preview.PagePreviews[string], id string, have, next []preview.Point, now time.Time) ([]int64, preview.DeltaResult) {
	pts := preview.EncodeDeltas(append(append([]preview.Point(nil), have...), next...), len(have))
	return pts, p.Delta(id, len(have), pts, bytesOf(pts), now)
}

// applyDeltaForm is a reader of the delta form as M3-SPEC describes the client: a table s -> points,
// a keyframe sets it, a delta appends when from is the count, set merges, end releases.
func applyDeltaForm(t *testing.T, items []item, table map[int]item) map[int]item {
	t.Helper()
	if table == nil {
		table = map[int]item{}
	}
	for _, it := range items {
		s := handleOf(it)
		switch {
		case isKeyframe(it):
			el := item{}
			for k, v := range it["element"].(item) {
				el[k] = v
			}
			table[s] = el
		case isEnd(it):
			delete(table, s)
		case hasSet(it):
			el, ok := table[s]
			if !ok {
				t.Fatalf("set for an unknown handle %d", s)
			}
			for k, v := range it["set"].(item) {
				el[k] = v
			}
		default:
			el, ok := table[s]
			if !ok {
				t.Fatalf("delta for an unknown handle %d", s)
			}
			have := pointsOf(t, el)
			if int(it["from"].(float64)) != len(have) {
				t.Fatalf("the delta of %d does not continue the points a reader has (from %v, has %d)", s, it["from"], len(have))
			}
			decoded := preview.DecodeDeltas(have, ptsOf(it))
			pts := make([]any, len(decoded))
			for n, p := range decoded {
				pts[n] = []any{p[0], p[1]}
			}
			el["points"] = pts
		}
	}
	return table
}

func assertPoints(t *testing.T, got, want []preview.Point, where string) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("%s: %d points, want %d (%v vs %v)", where, len(got), len(want), got, want)
	}
	for i := range want {
		if math.Abs(got[i][0]-want[i][0]) > maxError || math.Abs(got[i][1]-want[i][1]) > maxError {
			t.Fatalf("%s: point %d: %v vs %v", where, i, got[i], want[i])
		}
	}
}

func handlesOf(items []item) []int {
	seen := map[int]bool{}
	var out []int
	for _, i := range items {
		s := handleOf(i)
		if !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	sort.Ints(out)
	return out
}

func shapeOf(items []item) []string {
	out := make([]string, len(items))
	for n, i := range items {
		switch {
		case isKeyframe(i):
			out[n] = fmt.Sprintf("%d:k", handleOf(i))
		case isEnd(i):
			out[n] = fmt.Sprintf("%d:end", handleOf(i))
		case hasPts(i):
			out[n] = fmt.Sprintf("%d:d", handleOf(i))
		case hasSet(i):
			out[n] = fmt.Sprintf("%d:set", handleOf(i))
		default:
			out[n] = fmt.Sprintf("%d:?", handleOf(i))
		}
	}
	return out
}

func TestKindsAndConstants(t *testing.T) {
	for _, c := range []struct {
		k    preview.Kind
		want string
	}{{preview.KindKeyframe, "keyframe"}, {preview.KindDelta, "delta"}, {preview.KindSet, "set"}, {preview.KindEnd, "end"}} {
		if c.k.String() != c.want {
			t.Fatalf("Kind %d String %q, want %q", c.k, c.k.String(), c.want)
		}
	}
	if preview.KHoldDrains != 2 {
		t.Fatalf("KHoldDrains %d, want 2", preview.KHoldDrains)
	}
	for _, c := range []struct {
		r    preview.DeltaResult
		want string
	}{{preview.DeltaOK, "ok"}, {preview.DeltaOutOfOrder, "out-of-order"}, {preview.DeltaBytesRate, "bytes-rate"}, {preview.DeltaTooLarge, "too-large"}, {preview.DeltaUnknown, "unknown"}} {
		if string(c.r) != c.want {
			t.Fatalf("DeltaResult %q, want %q", c.r, c.want)
		}
	}
	for _, c := range []struct {
		r    preview.KeyframeReason
		want string
	}{{preview.ReasonStart, "start"}, {preview.ReasonSubscribe, "subscribe"}, {preview.ReasonSkipped, "skipped"}, {preview.ReasonResync, "resync"}, {preview.ReasonFields, "fields"}} {
		if string(c.r) != c.want {
			t.Fatalf("KeyframeReason %q, want %q", c.r, c.want)
		}
	}
	s := preview.SettingsFrom(config.Preview{MaxBytesPerStreamPerSecond: 4096, TimeoutMs: 2000, ResyncMinIntervalMs: 1000})
	if s != (preview.Settings{MaxBytesPerStreamPerSecond: 4096, TimeoutMs: 2000, ResyncMinIntervalMs: 1000}) {
		t.Fatalf("SettingsFrom: %+v", s)
	}
}

func TestHandlesStartAtOneAndAreNeverReused(t *testing.T) {
	p := newPage(opts)
	if p.Size() != 0 {
		t.Fatalf("Size %d", p.Size())
	}
	if s, r := p.Keyframe(freedraw(t, "a", []preview.Point{{0, 0}}), "writer", t0, "w"); s != 1 || r {
		t.Fatalf("a: %d %v", s, r)
	}
	if s, r := p.Keyframe(freedraw(t, "b", []preview.Point{{0, 0}}), "writer2", t0, "w2"); s != 2 || r {
		t.Fatalf("b: %d %v", s, r)
	}
	if p.Size() != 2 {
		t.Fatalf("Size %d", p.Size())
	}
	if s, ok := p.End("a", ms(10), false, time.Time{}); !ok || s != 1 {
		t.Fatalf("end returns the handle: %d %v", s, ok)
	}
	if p.Size() != 1 {
		t.Fatalf("Size %d", p.Size())
	}
	if s, r := p.Keyframe(freedraw(t, "a", []preview.Point{{0, 0}}), "writer", ms(20), "w"); s != 3 || r {
		t.Fatalf("a new stream of the same id gets a fresh handle: %d %v", s, r)
	}
	if s, r := p.Keyframe(freedraw(t, "c", []preview.Point{{0, 0}}), "writer", ms(30), "w"); s != 4 || r {
		t.Fatalf("c: %d %v", s, r)
	}
	if !reflect.DeepEqual(p.Handles(), []int{2, 3, 4}) || !p.Has(3) || p.Has(1) {
		t.Fatalf("Handles %v Has(3) %v Has(1) %v", p.Handles(), p.Has(3), p.Has(1))
	}
	if st, ok := p.Get("a"); !ok || st.S != 3 || st.By != "writer" || st.Tag != "w" {
		t.Fatalf("Get(a): %+v %v", st, ok)
	}
	if _, ok := p.Get("zzz"); ok {
		t.Fatalf("Get of an unknown id")
	}
	by := map[string]int{}
	p.CountBy(func(tag string) string { return tag }, by)
	if !reflect.DeepEqual(by, map[string]int{"w": 2, "w2": 1}) {
		t.Fatalf("CountBy %v", by)
	}
	// Another page starts at 1 again.
	if s, _ := newPage(opts).Keyframe(freedraw(t, "a", []preview.Point{{0, 0}}), "writer", t0, "w"); s != 1 {
		t.Fatalf("another page: %d", s)
	}
}

func TestKeyframeRestartsALiveStream(t *testing.T) {
	p := newPage(opts)
	first := []preview.Point{{0, 0}, {1, 1}, {2, 2}}
	if s, r := p.Keyframe(freedraw(t, "a", first), "writer", t0, "w"); s != 1 || r {
		t.Fatalf("open: %d %v", s, r)
	}
	if _, r := send(p, "a", first, []preview.Point{{3, 3}}, ms(10)); r != preview.DeltaOK {
		t.Fatalf("delta: %s", r)
	}
	p.Drain()
	again := []preview.Point{{0, 0}, {5, 5}}
	if s, r := p.Keyframe(freedraw(t, "a", again), "writer", ms(20), "w"); s != 1 || !r {
		t.Fatalf("restart: %d %v, want 1 true", s, r)
	}
	if p.Size() != 1 {
		t.Fatalf("Size %d", p.Size())
	}
	// The count is the keyframe's again: a delta from the old count (4) is out of order, from 2 is fine.
	if r := p.Delta("a", 4, []int64{10, 10}, 7, ms(30)); r != preview.DeltaOutOfOrder {
		t.Fatalf("from 4: %s", r)
	}
	if _, r := send(p, "a", again, []preview.Point{{6, 6}}, ms(40)); r != preview.DeltaOK {
		t.Fatalf("from 2: %s", r)
	}
	delta, legacy := p.Drain()
	items := parseAll(t, delta)
	kf := keyframesIn(items)
	if len(kf) != 1 || handleOf(kf[0]) != 1 {
		t.Fatalf("a restart sends a keyframe to the readers: %s", delta)
	}
	assertPoints(t, pointsOf(t, kf[0]["element"]), again, "the keyframe's points")
	table := applyDeltaForm(t, items, nil)
	assertPoints(t, pointsOf(t, table[1]), []preview.Point{{0, 0}, {5, 5}, {6, 6}}, "after the restart")
	leg := parseAll(t, legacy)
	if len(leg) != 1 {
		t.Fatalf("legacy items %d", len(leg))
	}
	assertPoints(t, pointsOf(t, leg[0]["element"]), []preview.Point{{0, 0}, {5, 5}, {6, 6}}, "the legacy form after the restart")
}

func TestDeltaOrder(t *testing.T) {
	p := newPage(opts)
	points := []preview.Point{{0, 0}, {1, 1}, {2, 2}}
	if r := p.Delta("a", 0, []int64{0, 0}, 5, t0); r != preview.DeltaUnknown {
		t.Fatalf("no stream for the id yet: %s", r)
	}
	p.Keyframe(freedraw(t, "a", points), "writer", t0, "w")
	for _, c := range []struct {
		from int
		pts  []int64
		why  string
	}{{2, []int64{10, 10}, "a repeat of point 2"}, {4, []int64{10, 10}, "a gap"}, {0, []int64{0, 0}, "from 0 on a stream with points"}} {
		if r := p.Delta("a", c.from, c.pts, 7, ms(1)); r != preview.DeltaOutOfOrder {
			t.Fatalf("%s: %s", c.why, r)
		}
	}
	if r := p.Delta("b", 3, []int64{10, 10}, 7, ms(4)); r != preview.DeltaUnknown {
		t.Fatalf("unknown id: %s", r)
	}
	okPts, r := send(p, "a", points, []preview.Point{{3, 3}, {4, 4}}, ms(5))
	if r != preview.DeltaOK {
		t.Fatalf("in order: %s", r)
	}
	// The count is 5 now: 3 is stale, 5 continues.
	if r := p.Delta("a", 3, okPts, bytesOf(okPts), ms(6)); r != preview.DeltaOutOfOrder {
		t.Fatalf("stale: %s", r)
	}
	if _, r := send(p, "a", append(points, preview.Point{3, 3}, preview.Point{4, 4}), []preview.Point{{5, 5}}, ms(7)); r != preview.DeltaOK {
		t.Fatalf("from 5: %s", r)
	}
	delta, legacy := p.Drain()
	items := parseAll(t, delta)
	want := []preview.Point{{0, 0}, {1, 1}, {2, 2}, {3, 3}, {4, 4}, {5, 5}}
	assertPoints(t, pointsOf(t, applyDeltaForm(t, items, nil)[1]), want, "only the in-order deltas count")
	leg := parseAll(t, legacy)
	if len(leg) != 1 {
		t.Fatalf("legacy items %d", len(leg))
	}
	assertPoints(t, pointsOf(t, leg[0]["element"]), want, "legacy: only the in-order deltas")
	// The dropped deltas left nothing behind in the delta form.
	for _, d := range items {
		if hasPts(d) && d["from"].(float64) < 3 {
			t.Fatalf("an item for a dropped delta: %v", d)
		}
	}
}

func TestDeltasOfOneTickAreConcatenated(t *testing.T) {
	p := newPage(opts)
	base := []preview.Point{{0, 0}, {1, 1}}
	p.Keyframe(freedraw(t, "a", base), "writer", t0, "w")
	p.Drain()
	c1 := []preview.Point{{2, 2}, {3.04, 2.96}}
	c2 := []preview.Point{{4, 4}}
	c3 := []preview.Point{{5, 5}, {6, 6}}
	s1, r1 := send(p, "a", base, c1, ms(10))
	s2, r2 := send(p, "a", withDeltas(base, c1), c2, ms(20))
	s3, r3 := send(p, "a", withDeltas(base, c1, c2), c3, ms(30))
	if r1 != preview.DeltaOK || r2 != preview.DeltaOK || r3 != preview.DeltaOK {
		t.Fatalf("results %s %s %s", r1, r2, r3)
	}
	tk := p.Tick()
	items := parseAll(t, itemTexts(tk.Delta))
	var deltas []item
	for _, i := range items {
		if hasPts(i) {
			deltas = append(deltas, i)
		}
	}
	if len(deltas) != 1 {
		t.Fatalf("one delta item per stream per tick: %v", items)
	}
	all := append(append(append([]int64(nil), s1...), s2...), s3...)
	wantText := fmt.Sprintf(`{"s":1,"from":2,"pts":[%s]}`, joinInts(all))
	if string(tk.Delta[0].Text) != wantText {
		t.Fatalf("delta item\n  %s\nwant\n  %s", tk.Delta[0].Text, wantText)
	}
	if tk.Delta[0].Kind != preview.KindDelta || tk.Delta[0].S != 1 || tk.Delta[0].By != "writer" || tk.Delta[0].Tag != "w" {
		t.Fatalf("delta item fields: %+v", tk.Delta[0])
	}
	if len(keyframesIn(items)) != 0 {
		t.Fatalf("no keyframe for a stream the readers already have: %v", items)
	}
	assertPoints(t, preview.DecodeDeltas(base, ptsOf(deltas[0])), withDeltas(base, c1, c2, c3), "the concatenation decodes to all the points")
}

func TestBytesPerStreamPerSecond(t *testing.T) {
	p := newPage(preview.Options{MaxBytesPerStreamPerSecond: 100, Timeout: 2 * time.Second})
	p.Keyframe(freedraw(t, "a", []preview.Point{{0, 0}}), "writer", t0, "w")
	p.Keyframe(freedraw(t, "b", []preview.Point{{0, 0}}), "writer2", t0, "w2")
	p.Drain()
	if r := p.Delta("a", 1, []int64{10, 10}, 60, ms(10)); r != preview.DeltaOK {
		t.Fatalf("a: %s", r)
	}
	if r := p.Delta("b", 1, []int64{10, 10}, 60, ms(10)); r != preview.DeltaOK {
		t.Fatalf("the limit is per stream, b has its own budget: %s", r)
	}
	if r := p.Delta("a", 2, []int64{10, 10}, 60, ms(100)); r != preview.DeltaBytesRate {
		t.Fatalf("120 bytes within 100 ms: %s", r)
	}
	if p.Size() != 1 {
		t.Fatalf("the stream ended: Size %d", p.Size())
	}
	if r := p.Delta("a", 3, []int64{10, 10}, 5, ms(110)); r != preview.DeltaUnknown {
		t.Fatalf("further deltas of that element are ignored: %s", r)
	}
	if _, ok := p.End("a", ms(120), false, time.Time{}); ok {
		t.Fatalf("already ended")
	}
	delta, _ := p.Drain()
	items := parseAll(t, delta)
	var endOfA, bGoesOn bool
	for _, i := range items {
		if handleOf(i) == 1 {
			if !isEnd(i) {
				t.Fatalf("something else of the ended stream, the dropped delta included: %v", i)
			}
			endOfA = true
		}
		if handleOf(i) == 2 && hasPts(i) {
			bGoesOn = true
		}
	}
	if !endOfA || !bGoesOn {
		t.Fatalf("the readers get {s:1, end:1} and b goes on: %v", items)
	}
	// A new keyframe reopens the element with a fresh handle and a fresh budget.
	if s, r := p.Keyframe(freedraw(t, "a", []preview.Point{{0, 0}}), "writer", ms(200), "w"); s != 3 || r {
		t.Fatalf("reopen: %d %v", s, r)
	}
	if r := p.Delta("a", 1, []int64{10, 10}, 60, ms(210)); r != preview.DeltaOK {
		t.Fatalf("fresh budget: %s", r)
	}
	// A stream that spends under the limit per second never ends: 60 bytes, then 60 more a second later.
	if r := p.Delta("b", 2, []int64{10, 10}, 60, ms(1500)); r != preview.DeltaOK {
		t.Fatalf("b at +1500: %s", r)
	}
	if r := p.Delta("b", 3, []int64{10, 10}, 60, ms(3000)); r != preview.DeltaOK {
		t.Fatalf("b at +3000: %s", r)
	}
	if p.Size() != 2 {
		t.Fatalf("Size %d", p.Size())
	}
}

func TestSetWhitelist(t *testing.T) {
	p := newPage(opts)
	if r := p.Set("a", members(t, `{"x":1}`), t0); r != preview.SetUnknown {
		t.Fatalf("unknown id: %s", r)
	}
	p.Keyframe(freedraw(t, "a", []preview.Point{{0, 0}, {1, 1}}), "writer", t0, "w")
	p.Drain()
	allowed := `{"x":5,"y":6,"width":7,"height":8,"angle":0.5,"text":"hi","strokeColor":"#ff0000","opacity":50}`
	if r := p.Set("a", members(t, allowed), ms(10)); r != preview.SetOK {
		t.Fatalf("allowed: %s", r)
	}
	for _, c := range []string{`{"points":[[0,0]]}`, `{"type":"rectangle"}`, `{"id":"b"}`, `{"x":9,"isDeleted":true}`, `{}`} {
		if r := p.Set("a", members(t, c), ms(20)); r != preview.SetRejected {
			t.Fatalf("%s: %s, want rejected", c, r)
		}
	}
	delta, legacy := p.Drain()
	items := parseAll(t, delta)
	merged := item{}
	sets := 0
	for _, s := range items {
		if !hasSet(s) {
			continue
		}
		sets++
		if handleOf(s) != 1 {
			t.Fatalf("set of %d", handleOf(s))
		}
		for k, v := range s["set"].(item) {
			merged[k] = v
		}
	}
	if sets == 0 {
		t.Fatalf("a set item: %v", items)
	}
	if !reflect.DeepEqual(merged, parseText(t, []byte(allowed))) {
		t.Fatalf("the accepted fields reach the readers, the rejected ones do not: %v", merged)
	}
	leg := parseAll(t, legacy)
	if len(leg) != 1 {
		t.Fatalf("legacy items %d", len(leg))
	}
	el := leg[0]["element"].(item)
	for k, v := range parseText(t, []byte(allowed)) {
		if !reflect.DeepEqual(el[k], v) {
			t.Fatalf("legacy element %s: %v, want %v", k, el[k], v)
		}
	}
	if el["type"] != "freedraw" || el["isDeleted"] != false {
		t.Fatalf("legacy element %v", el)
	}
	assertPoints(t, pointsOf(t, el), []preview.Point{{0, 0}, {1, 1}}, "a rejected set changes nothing")
	// A delta after a set still continues from the point count.
	if r := p.Delta("a", 2, []int64{10, 10}, 7, ms(60)); r != preview.DeltaOK {
		t.Fatalf("delta after a set: %s", r)
	}
}

func TestSetValuesAreCheckedByType(t *testing.T) {
	p := newPage(opts)
	p.Keyframe(freedraw(t, "a", []preview.Point{{0, 0}}), "writer", t0, "w")
	for _, c := range []string{`{"x":"abc"}`, `{"text":{"a":1}}`, `{"strokeColor":5}`, `{"x":1,"y":"no"}`, `{"opacity":null}`, `{"x":true}`, `{"text":["hi"]}`} {
		if r := p.Set("a", members(t, c), t0); r != preview.SetRejected {
			t.Fatalf("%s: %s, want rejected (all or nothing)", c, r)
		}
	}
	if r := p.Set("a", members(t, `{"x":1,"y":2,"width":3,"height":4,"angle":0.5,"opacity":50,"text":"hi","strokeColor":"#ff0000"}`), t0); r != preview.SetOK {
		t.Fatalf("every allowed field: %s", r)
	}
}

func TestEndOnce(t *testing.T) {
	p := newPage(opts)
	if _, ok := p.End("a", t0, false, time.Time{}); ok {
		t.Fatalf("end of an unknown id")
	}
	p.Keyframe(freedraw(t, "a", []preview.Point{{0, 0}}), "writer", t0, "w")
	p.Keyframe(freedraw(t, "b", []preview.Point{{0, 0}}), "writer", t0, "w")
	p.Drain()
	if s, ok := p.End("b", ms(10), false, time.Time{}); !ok || s != 2 {
		t.Fatalf("end b: %d %v", s, ok)
	}
	if _, ok := p.End("b", ms(11), false, time.Time{}); ok {
		t.Fatalf("ended already")
	}
	if p.Size() != 1 {
		t.Fatalf("Size %d", p.Size())
	}
	if r := p.Delta("b", 1, []int64{10, 10}, 7, ms(12)); r != preview.DeltaUnknown {
		t.Fatalf("no stream after the end: %s", r)
	}
	tk := p.Tick()
	var ofB []string
	for _, i := range tk.Delta {
		if i.S == 2 {
			ofB = append(ofB, string(i.Text))
			if i.Kind != preview.KindEnd || i.By != "writer" || i.Tag != "w" {
				t.Fatalf("the end item: %+v", i)
			}
		}
	}
	if !reflect.DeepEqual(ofB, []string{`{"s":2,"end":1}`}) {
		t.Fatalf("items of b: %v", ofB)
	}
	if d, l := p.Drain(); len(d) != 0 || len(l) != 0 {
		t.Fatalf("the end was sent once: %s %s", d, l)
	}
}

func TestSweep(t *testing.T) {
	p := newPage(preview.Options{MaxBytesPerStreamPerSecond: 4096, Timeout: 2000 * time.Millisecond})
	for _, id := range []string{"a", "b", "c"} {
		p.Keyframe(freedraw(t, id, []preview.Point{{0, 0}}), "writer", t0, "w")
	}
	p.Drain()
	if got := p.Sweep(ms(1999)); len(got) != 0 {
		t.Fatalf("nothing before the timeout: %v", got)
	}
	if r := p.Delta("a", 1, []int64{10, 10}, 7, ms(1500)); r != preview.DeltaOK {
		t.Fatalf("a: %s", r)
	}
	if r := p.Set("b", members(t, `{"x":1}`), ms(1800)); r != preview.SetOK {
		t.Fatalf("b: %s", r)
	}
	if got := p.Sweep(ms(2001)); !reflect.DeepEqual(got, []int{3}) {
		t.Fatalf("c had no input for 2 s: %v", got)
	}
	if p.Size() != 2 {
		t.Fatalf("Size %d", p.Size())
	}
	if _, ok := p.End("c", ms(2002), false, time.Time{}); ok {
		t.Fatalf("ended by the sweep")
	}
	if got := p.Sweep(ms(3400)); len(got) != 0 {
		t.Fatalf("a had input at +1500: still alive at +3400: %v", got)
	}
	if got := p.Sweep(ms(3501)); !reflect.DeepEqual(got, []int{1}) {
		t.Fatalf("a times out at +3500, b at +3800: %v", got)
	}
	if got := p.Sweep(ms(3801)); !reflect.DeepEqual(got, []int{2}) {
		t.Fatalf("b: %v", got)
	}
	if p.Size() != 0 {
		t.Fatalf("Size %d", p.Size())
	}
	delta, _ := p.Drain()
	var ends []int
	for _, i := range parseAll(t, delta) {
		if isEnd(i) {
			ends = append(ends, handleOf(i))
		}
	}
	sort.Ints(ends)
	if !reflect.DeepEqual(ends, []int{1, 2, 3}) {
		t.Fatalf("every stream ended by the sweep reaches the readers as {s, end:1}: %v", ends)
	}
}

func TestDrainGivesTheItemsOfOneTickOnce(t *testing.T) {
	p := newPage(opts)
	base := []preview.Point{{0, 0}, {1.26, 2.34}}
	el := freedraw(t, "a", base)
	p.Keyframe(el, "writer", t0, "w")
	first := p.Tick()
	if len(first.Delta) != 1 || first.Delta[0].Kind != preview.KindKeyframe || first.Delta[0].Reason != preview.ReasonStart {
		t.Fatalf("the tick that opens a stream carries its keyframe (reason start): %+v", first.Delta)
	}
	kf := parseText(t, first.Delta[0].Text)
	if handleOf(kf) != 1 || kf["k"] != float64(1) || kf["id"] != "a" || kf["by"] != "writer" || kf["q"] != float64(preview.Quantum) {
		t.Fatalf("keyframe %v", kf)
	}
	if !reflect.DeepEqual(kf["element"], parseText(t, el.Text)) {
		t.Fatalf("the keyframe is the element as the writer sent it: %v", kf["element"])
	}
	wantKf := fmt.Sprintf(`{"s":1,"k":1,"id":"a","by":"writer","element":%s,"q":10}`, el.Text)
	if string(first.Delta[0].Text) != wantKf {
		t.Fatalf("keyframe text\n  %s\nwant\n  %s", first.Delta[0].Text, wantKf)
	}
	if len(first.Legacy) != 1 || string(first.Legacy[0].Text) != fmt.Sprintf(`{"by":"writer","element":%s}`, el.Text) {
		t.Fatalf("the legacy form is the v1 item: %+v", first.Legacy)
	}
	if first.Legacy[0].S != 1 || first.Legacy[0].By != "writer" || first.Legacy[0].Tag != "w" {
		t.Fatalf("legacy item fields %+v", first.Legacy[0])
	}
	for i := 0; i < 2; i++ {
		if d, l := p.Drain(); len(d) != 0 || len(l) != 0 {
			t.Fatalf("a second drain in the same tick has nothing, an idle stream sends nothing: %s %s", d, l)
		}
	}
	next := []preview.Point{{2.34, 3.42}, {3.42, 4.5}}
	sent, r := send(p, "a", base, next, ms(50))
	if r != preview.DeltaOK {
		t.Fatalf("delta: %s", r)
	}
	delta, legacy := p.Drain()
	items := parseAll(t, delta)
	if len(items) != 1 || !hasPts(items[0]) || items[0]["from"] != float64(2) || !reflect.DeepEqual(ptsOf(items[0]), sent) {
		t.Fatalf("only the deltas since the last drain, no keyframe again: %s", delta)
	}
	leg := parseAll(t, legacy)
	if len(leg) != 1 || leg[0]["by"] != "writer" {
		t.Fatalf("legacy %s", legacy)
	}
	assertPoints(t, pointsOf(t, leg[0]["element"]), append(base, next...), "legacy: base plus all points")
	if d, l := p.Drain(); len(d) != 0 || len(l) != 0 {
		t.Fatalf("drained twice")
	}
	if p.Size() != 1 {
		t.Fatalf("drain does not end anything: Size %d", p.Size())
	}
}

func TestLegacyItemIsTheBasePlusAllPoints(t *testing.T) {
	p := newPage(opts)
	base := []preview.Point{{0, 0}, {0.33, 0.66}, {1.01, 1.99}}
	el := freedraw(t, "a", base, `"strokeWidth":2`, `"roughness":0`, `"seed":12345`)
	p.Keyframe(el, "writer", t0, "w")
	c1 := []preview.Point{{2.04, 2.96}, {3.33, 3.33}}
	c2 := []preview.Point{{4.44, 4.44}}
	if _, r := send(p, "a", base, c1, ms(10)); r != preview.DeltaOK {
		t.Fatalf("c1: %s", r)
	}
	if _, r := send(p, "a", withDeltas(base, c1), c2, ms(20)); r != preview.DeltaOK {
		t.Fatalf("c2: %s", r)
	}
	if r := p.Set("a", members(t, `{"strokeColor":"#00ff00"}`), ms(30)); r != preview.SetOK {
		t.Fatalf("set: %s", r)
	}
	delta, legacy := p.Drain()
	leg := parseAll(t, legacy)
	if len(leg) != 1 {
		t.Fatalf("legacy items %d", len(leg))
	}
	it := leg[0]
	if len(it) != 2 || it["by"] != "writer" {
		t.Fatalf("exactly the v1 item {by, element}: %v", it)
	}
	got := it["element"].(item)
	want := parseText(t, el.Text)
	want["strokeColor"] = "#00ff00"
	for k, v := range want {
		if k == "points" {
			continue
		}
		if !reflect.DeepEqual(got[k], v) {
			t.Fatalf("every field of the base, the set applied: %s is %v, want %v", k, got[k], v)
		}
	}
	for k := range got {
		if _, known := want[k]; !known {
			t.Fatalf("no stream keys in the legacy element: %s", k)
		}
	}
	points := pointsOf(t, got)
	if len(points) != 6 {
		t.Fatalf("%d points", len(points))
	}
	if !reflect.DeepEqual(points[:3], base) {
		t.Fatalf("the keyframe points are kept as floats: %v", points[:3])
	}
	assertPoints(t, points, withDeltas(base, c1, c2), "the delta points within 0.05 px")
	if !reflect.DeepEqual(points[3:], withDeltas(base, c1, c2)[3:]) {
		t.Fatalf("the delta points are exactly what a delta reader reconstructs: %v", points[3:])
	}
	// The set keeps strokeColor in its place and the text embeds the floats as the writer sent them.
	if !strings.Contains(string(legacy[0]), `"strokeColor":"#00ff00","opacity":100`) || !strings.Contains(string(legacy[0]), `[0.33,0.66]`) {
		t.Fatalf("legacy text: %s", legacy[0])
	}
	// The delta form of the same tick reconstructs to the same element.
	via := applyDeltaForm(t, parseAll(t, delta), nil)[1]
	if !reflect.DeepEqual(pointsOf(t, via), points) || via["strokeColor"] != "#00ff00" {
		t.Fatalf("both forms of the tick are built from the same state: %v", via)
	}
}

func TestKeyframesPerLiveStream(t *testing.T) {
	p := newPage(opts)
	if got := p.Keyframes(); len(got) != 0 {
		t.Fatalf("keyframes of an empty page: %s", got)
	}
	baseA := []preview.Point{{0, 0}, {1, 1}}
	p.Keyframe(freedraw(t, "a", baseA), "writer", t0, "w")
	p.Keyframe(freedraw(t, "b", []preview.Point{{0, 0}}), "writer2", t0, "w2")
	p.Keyframe(freedraw(t, "c", []preview.Point{{0, 0}}), "writer", t0, "w")
	p.Drain()
	if _, r := send(p, "a", baseA, []preview.Point{{2, 2}, {3, 3}}, ms(10)); r != preview.DeltaOK {
		t.Fatalf("a: %s", r)
	}
	if s, ok := p.End("c", ms(20), false, time.Time{}); !ok || s != 3 {
		t.Fatalf("end c: %d %v", s, ok)
	}
	list := parseAll(t, p.Keyframes())
	if !reflect.DeepEqual(handlesOf(list), []int{1, 2}) {
		t.Fatalf("one per live stream, none for the ended one: %v", handlesOf(list))
	}
	for _, k := range list {
		if !isKeyframe(k) || k["q"] != float64(preview.Quantum) {
			t.Fatalf("keyframe %v", k)
		}
		keys := make([]string, 0, len(k))
		for key := range k {
			keys = append(keys, key)
		}
		sort.Strings(keys)
		if !reflect.DeepEqual(keys, []string{"by", "element", "id", "k", "q", "s"}) {
			t.Fatalf("keys %v", keys)
		}
	}
	var a, b item
	for _, k := range list {
		switch handleOf(k) {
		case 1:
			a = k
		case 2:
			b = k
		}
	}
	if a["id"] != "a" || a["by"] != "writer" || b["by"] != "writer2" {
		t.Fatalf("a %v b %v", a, b)
	}
	assertPoints(t, pointsOf(t, a["element"]), []preview.Point{{0, 0}, {1, 1}, {2, 2}, {3, 3}}, "a late reader gets every point so far")
	if a["element"].(item)["type"] != "freedraw" {
		t.Fatalf("element type")
	}
	items := p.KeyframeItems(nil, false)
	if len(items) != 2 || items[0].Kind != preview.KindKeyframe || items[0].By != "writer" || items[0].Tag != "w" || items[1].Tag != "w2" {
		t.Fatalf("KeyframeItems: %+v", items)
	}
	if only := p.KeyframeItems([]int{2, 3, 99}, false); len(only) != 1 || only[0].S != 2 {
		t.Fatalf("only these handles (an ended or unknown handle gives nothing): %+v", only)
	}
	// Keyframes are for one reader: the shared items of the tick are still there for the drain.
	delta, _ := p.Drain()
	shared := parseAll(t, delta)
	var gotDelta, gotEnd bool
	for _, i := range shared {
		if handleOf(i) == 1 && i["from"] == float64(2) && hasPts(i) {
			gotDelta = true
		}
		if handleOf(i) == 3 && isEnd(i) {
			gotEnd = true
		}
	}
	if !gotDelta || !gotEnd {
		t.Fatalf("the deltas of the tick and the end of c: %s", delta)
	}
	if len(p.Keyframes()) != 2 {
		t.Fatalf("still two live streams after the drain")
	}
}

func TestOpenAndGrowAppliesInOrder(t *testing.T) {
	p := newPage(opts)
	base := []preview.Point{{0, 0}, {1, 1}}
	p.Keyframe(freedraw(t, "a", base), "writer", t0, "w")
	c1 := []preview.Point{{2, 2}}
	c2 := []preview.Point{{3, 3}, {4, 4}}
	if _, r := send(p, "a", base, c1, ms(10)); r != preview.DeltaOK {
		t.Fatalf("c1: %s", r)
	}
	if _, r := send(p, "a", withDeltas(base, c1), c2, ms(20)); r != preview.DeltaOK {
		t.Fatalf("c2: %s", r)
	}
	delta, legacy := p.Drain()
	items := parseAll(t, delta)
	if len(items) == 0 || !isKeyframe(items[0]) {
		t.Fatalf("the keyframe of the new stream comes first: %s", delta)
	}
	table := applyDeltaForm(t, items, nil)
	assertPoints(t, pointsOf(t, table[1]), withDeltas(base, c1, c2), "the reader ends with every point")
	leg := parseAll(t, legacy)
	if !reflect.DeepEqual(pointsOf(t, table[1]), pointsOf(t, leg[0]["element"])) {
		t.Fatalf("the same as the legacy form")
	}
}

func TestKeyframeItemsAsSent(t *testing.T) {
	p := newPage(opts)
	base := []preview.Point{{0, 0}, {1, 1}}
	p.Keyframe(freedraw(t, "a", base), "writer", t0, "w")
	p.Drain()
	if _, r := send(p, "a", base, []preview.Point{{2, 2}}, ms(10)); r != preview.DeltaOK {
		t.Fatalf("one: %s", r)
	}
	tick, _ := p.Drain()
	if len(tick) == 0 {
		t.Fatalf("the tick")
	}
	// A delta that arrives after the drain, before a later personal keyframe.
	have := withDeltas(base, []preview.Point{{2, 2}})
	if _, r := send(p, "a", have, []preview.Point{{3, 3}}, ms(20)); r != preview.DeltaOK {
		t.Fatalf("two: %s", r)
	}
	asSent := keyframesIn(parseAll(t, itemTexts(p.KeyframeItems(nil, true))))
	if len(asSent) != 1 || len(pointsOf(t, asSent[0]["element"])) != 3 {
		t.Fatalf("the points the readers have after the drained tick: %v", asSent)
	}
	current := keyframesIn(parseAll(t, itemTexts(p.KeyframeItems(nil, false))))
	if len(current) != 1 || len(pointsOf(t, current[0]["element"])) != 4 {
		t.Fatalf("without asSent: the current state: %v", current)
	}
	next, _ := p.Drain()
	table := applyDeltaForm(t, append([]item{asSent[0]}, parseAll(t, next)...), nil)
	assertPoints(t, pointsOf(t, table[1]), withDeltas(base, []preview.Point{{2, 2}}, []preview.Point{{3, 3}}), "the keyframe and the next tick apply in order")
	// A stream whose start is not shared yet gets its current state (its shared keyframe resets it).
	p.Keyframe(freedraw(t, "b", []preview.Point{{0, 0}}), "writer", ms(30), "w")
	if _, r := send(p, "b", []preview.Point{{0, 0}}, []preview.Point{{1, 1}}, ms(31)); r != preview.DeltaOK {
		t.Fatalf("b: %s", r)
	}
	for _, k := range keyframesIn(parseAll(t, itemTexts(p.KeyframeItems(nil, true)))) {
		if k["id"] == "b" && len(pointsOf(t, k["element"])) != 2 {
			t.Fatalf("b as sent: %v", k)
		}
	}
}

func TestEndBeforeANewStreamOfTheSameID(t *testing.T) {
	p := newPage(opts)
	p.Keyframe(freedraw(t, "x", []preview.Point{{0, 0}}), "writer", t0, "w")
	p.Drain()
	if s, ok := p.End("x", ms(1), false, time.Time{}); !ok || s != 1 {
		t.Fatalf("end: %d %v", s, ok)
	}
	p.Keyframe(freedraw(t, "x", []preview.Point{{0, 0}}), "writer", ms(2), "w")
	delta, _ := p.Drain()
	if got := shapeOf(parseAll(t, delta)); !reflect.DeepEqual(got, []string{"1:end", "2:k"}) {
		t.Fatalf("the end first, then the new stream: %v", got)
	}
}

func TestEndWithOpenedBy(t *testing.T) {
	p := newPage(opts)
	p.Keyframe(freedraw(t, "x", []preview.Point{{0, 0}}), "writer", time.UnixMilli(100), "w")
	if s, ok := p.End("x", time.UnixMilli(150), true, time.UnixMilli(120)); !ok || s != 1 {
		t.Fatalf("opened before the commit arrived: ends: %d %v", s, ok)
	}
	p.Keyframe(freedraw(t, "y", []preview.Point{{0, 0}}), "writer", time.UnixMilli(100), "w")
	p.Keyframe(freedraw(t, "y", []preview.Point{{0, 0}}), "writer", time.UnixMilli(130), "w")
	if _, ok := p.End("y", time.UnixMilli(150), true, time.UnixMilli(120)); ok {
		t.Fatalf("restarted after the commit arrived: goes on")
	}
	if p.Size() != 1 {
		t.Fatalf("Size %d", p.Size())
	}
	// Opened exactly at openedBy ends.
	p.Keyframe(freedraw(t, "z", []preview.Point{{0, 0}}), "writer", time.UnixMilli(120), "w")
	if s, ok := p.End("z", time.UnixMilli(150), true, time.UnixMilli(120)); !ok || s != 3 {
		t.Fatalf("opened at openedBy: ends: %d %v", s, ok)
	}
	if s, ok := p.End("y", time.UnixMilli(150), true, time.Time{}); !ok || s != 2 {
		t.Fatalf("without openedBy it ends: %d %v", s, ok)
	}
	// Discarded: the readers get the end only, nothing the stream got in this tick.
	delta, legacy := p.Drain()
	for _, i := range parseAll(t, delta) {
		if !isEnd(i) {
			t.Fatalf("a discarded stream sent %v", i)
		}
	}
	if len(legacy) != 0 {
		t.Fatalf("a discarded stream sent legacy items %s", legacy)
	}
}

func TestTooLarge(t *testing.T) {
	p := newPage(preview.Options{MaxBytesPerStreamPerSecond: 1e9, Timeout: 2 * time.Second, MaxStreamBytes: 2000})
	have := []preview.Point{{0, 0}}
	p.Keyframe(freedraw(t, "a", have), "writer", t0, "w")
	opened, _ := p.Drain()
	reader := applyDeltaForm(t, parseAll(t, opened), nil)
	result := preview.DeltaOK
	n := 0
	for result == preview.DeltaOK && n < 1000 {
		next := make([]preview.Point, 10)
		for i := range next {
			next[i] = preview.Point{float64(len(have)+i) + 0.5, float64(len(have)+i) + 0.5}
		}
		var pts []int64
		pts, result = send(p, "a", have, next, ms(int64(n)))
		if result == preview.DeltaOK {
			have = preview.DecodeDeltas(have, pts)
		}
		n++
	}
	if result != preview.DeltaTooLarge {
		t.Fatalf("result %s after %d deltas", result, n)
	}
	delta, legacy := p.Drain()
	items := parseAll(t, delta)
	if len(items) == 0 || !reflect.DeepEqual(items[len(items)-1], item{"s": float64(1), "end": float64(1)}) {
		t.Fatalf("the last item is the end: %s", delta)
	}
	if p.Size() != 0 {
		t.Fatalf("Size %d", p.Size())
	}
	// What the readers got stays valid: the kept deltas then the end.
	table := applyDeltaForm(t, items, reader)
	if _, live := table[1]; live {
		t.Fatalf("the reader still has the stream")
	}
	if len(legacy) != 1 {
		t.Fatalf("the legacy form of the tick carries the element once before it ends: %d", len(legacy))
	}
	if d, l := p.Drain(); len(d) != 0 || len(l) != 0 {
		t.Fatalf("nothing more")
	}
	if n := len(freedraw(t, "a", have).Text); n > 2000+200 {
		t.Fatalf("the element stayed near the cap: %d bytes", n)
	}
}

// A keyframe with points that are not all pairs of finite numbers opens a stream that deltas cannot
// extend; its legacy element is the base as sent.
func TestNonNumericPoints(t *testing.T) {
	p := newPage(opts)
	rect := element(t, `{"id":"r","type":"rectangle","x":1,"y":2}`)
	p.Keyframe(rect, "writer", t0, "w")
	p.Keyframe(element(t, `{"id":"bad","type":"freedraw","points":[[0,0],["x",1]]}`), "writer", t0, "w")
	if r := p.Delta("r", 0, []int64{10, 10}, 7, ms(1)); r != preview.DeltaOutOfOrder {
		t.Fatalf("a delta on an element without points: %s", r)
	}
	if r := p.Delta("bad", 2, []int64{10, 10}, 7, ms(1)); r != preview.DeltaOutOfOrder {
		t.Fatalf("a delta on bad points: %s", r)
	}
	if r := p.Set("r", members(t, `{"x":10}`), ms(2)); r != preview.SetOK {
		t.Fatalf("set on a rectangle: %s", r)
	}
	tk := p.Tick()
	if len(tk.Legacy) != 2 {
		t.Fatalf("legacy items %d", len(tk.Legacy))
	}
	if string(tk.Legacy[0].Text) != `{"by":"writer","element":{"id":"r","type":"rectangle","x":10,"y":2}}` {
		t.Fatalf("the rectangle's legacy element (no points added, the set in place): %s", tk.Legacy[0].Text)
	}
	if string(tk.Legacy[1].Text) != `{"by":"writer","element":{"id":"bad","type":"freedraw","points":[[0,0],["x",1]]}}` {
		t.Fatalf("bad points stay as sent: %s", tk.Legacy[1].Text)
	}
}

// ---------------------------------------------------------------------------------------------
// M4 (M4-SPEC section 1 item 2 and section 2): a cursor per tier. TierTick(tier, k) gives the items
// since that tier's last drain for the K streams of the page; a stream that was not in that tier's K
// at its previous drain enters with a keyframe (every point so far) instead of a delta, and its
// handle is listed in Entered. A viewer, drained every fourth tick, gets the points of the four
// ticks in one delta item. The K is sticky: a member with input in the tier's last KHoldDrains drains
// keeps its slot; the other slots go to the most recent by last input, ties by handle.

// quietDrains are drains of a tier with no input, so the members of its K go idle.
func quietDrains(t *testing.T, p *preview.PagePreviews[string], tier tiers.Tier, k, n int) {
	t.Helper()
	for i := 0; i < n; i++ {
		if d, _, _ := p.DrainTier(tier, k); len(d) != 0 {
			t.Fatalf("quiet drain %d of the %s tier: %s", i+1, tier, d)
		}
	}
}

func drainTier(t *testing.T, p *preview.PagePreviews[string], tier tiers.Tier, k int) (items []item, legacy []item, entered []int) {
	t.Helper()
	d, l, e := p.DrainTier(tier, k)
	return parseAll(t, d), parseAll(t, l), e
}

func sortedInts(in []int) []int {
	out := append([]int(nil), in...)
	sort.Ints(out)
	return out
}

func legacyIDs(items []item) []string {
	out := make([]string, 0, len(items))
	for _, i := range items {
		out = append(out, i["element"].(item)["id"].(string))
	}
	sort.Strings(out)
	return out
}

func TestTierCursorPerTier(t *testing.T) {
	p := newPage(opts)
	base := []preview.Point{{0, 0}, {1, 1}}
	p.Keyframe(freedraw(t, "a", base), "writer", t0, "w")
	if !p.DirtyFor(tiers.Editor) || !p.DirtyFor(tiers.Viewer) {
		t.Fatalf("a live stream makes both tiers dirty before the first drain")
	}
	editor, legacy, _ := drainTier(t, p, tiers.Editor, 8)
	if len(keyframesIn(editor)) != 1 || len(legacy) != 1 {
		t.Fatalf("the editor tier gets the keyframe of the new stream and its legacy form: %v %v", editor, legacy)
	}
	if p.DirtyFor(tiers.Editor) || !p.DirtyFor(tiers.Viewer) {
		t.Fatalf("drained for the editor only: dirty editor %v viewer %v", p.DirtyFor(tiers.Editor), p.DirtyFor(tiers.Viewer))
	}
	if d, l, e := p.DrainTier(tiers.Editor, 8); len(d) != 0 || len(l) != 0 || len(e) != 0 {
		t.Fatalf("nothing twice for the editor tier: %s %s %v", d, l, e)
	}
	viewer, vlegacy, _ := drainTier(t, p, tiers.Viewer, 8)
	if len(keyframesIn(viewer)) != 1 || len(vlegacy) != 1 {
		t.Fatalf("the viewer tier has its own cursor: the keyframe is still there for it: %v", viewer)
	}
	if d, l, e := p.DrainTier(tiers.Viewer, 8); len(d) != 0 || len(l) != 0 || len(e) != 0 {
		t.Fatalf("nothing twice for the viewer tier")
	}
	sent, r := send(p, "a", base, []preview.Point{{2, 2}}, ms(10))
	if r != preview.DeltaOK {
		t.Fatalf("delta: %s", r)
	}
	wantDelta := fmt.Sprintf(`{"s":1,"from":2,"pts":[%d,%d]}`, sent[0], sent[1])
	e2, _, _ := p.DrainTier(tiers.Editor, 8)
	if len(e2) != 1 || string(e2[0]) != wantDelta {
		t.Fatalf("the editor gets the delta: %s", e2)
	}
	v2, _, _ := p.DrainTier(tiers.Viewer, 8)
	if len(v2) != 1 || string(v2[0]) != wantDelta {
		t.Fatalf("the viewer gets the same delta from its own cursor: %s", v2)
	}
	if d, _, _ := p.DrainTier(tiers.Editor, 8); len(d) != 0 {
		t.Fatalf("editor twice")
	}
	if d, _, _ := p.DrainTier(tiers.Viewer, 8); len(d) != 0 {
		t.Fatalf("viewer twice")
	}
	if p.Size() != 1 {
		t.Fatalf("draining ends nothing: Size %d", p.Size())
	}
	// The typed form carries the fields and the K.
	tt := p.TierTick(tiers.Editor, 8)
	if len(tt.Delta) != 0 || !reflect.DeepEqual(tt.InK, []int{1}) || len(tt.Entered) != 0 || tt.Capped != 0 {
		t.Fatalf("TierTick idle: %+v", tt)
	}
}

func TestEndReachesEachTierOnce(t *testing.T) {
	p := newPage(opts)
	p.Keyframe(freedraw(t, "a", []preview.Point{{0, 0}}), "writer", t0, "w")
	p.Keyframe(freedraw(t, "b", []preview.Point{{0, 0}}), "writer", ms(1), "w")
	p.DrainTier(tiers.Editor, 8)
	p.DrainTier(tiers.Viewer, 8)
	if s, ok := p.End("a", ms(10), false, time.Time{}); !ok || s != 1 {
		t.Fatalf("end: %d %v", s, ok)
	}
	ofHandle := func(items []item, s int) []item {
		var out []item
		for _, i := range items {
			if handleOf(i) == s {
				out = append(out, i)
			}
		}
		return out
	}
	editor, _, _ := drainTier(t, p, tiers.Editor, 8)
	if got := ofHandle(editor, 1); len(got) != 1 || !isEnd(got[0]) {
		t.Fatalf("the editor tier gets the end: %v", editor)
	}
	editor2, _, _ := drainTier(t, p, tiers.Editor, 8)
	if len(ofHandle(editor2, 1)) != 0 {
		t.Fatalf("once")
	}
	viewer, _, _ := drainTier(t, p, tiers.Viewer, 8)
	if got := ofHandle(viewer, 1); len(got) != 1 || !isEnd(got[0]) {
		t.Fatalf("the viewer tier gets the end from its own cursor: %v", viewer)
	}
	viewer2, _, _ := drainTier(t, p, tiers.Viewer, 8)
	if len(ofHandle(viewer2, 1)) != 0 {
		t.Fatalf("viewer once")
	}
	if p.Size() != 1 {
		t.Fatalf("Size %d", p.Size())
	}
}

func TestKPerTier(t *testing.T) {
	p := newPage(opts)
	// Four streams opened at the same time: handles 1 to 4, all tied.
	for _, id := range []string{"a", "b", "c", "d"} {
		p.Keyframe(freedraw(t, id, []preview.Point{{0, 0}}), "writer", t0, "w")
	}
	first, firstLegacy, entered := drainTier(t, p, tiers.Editor, 2)
	if !reflect.DeepEqual(handlesOf(first), []int{1, 2}) {
		t.Fatalf("tied: the two smaller handles: %v", first)
	}
	if len(keyframesIn(first)) != 2 || len(firstLegacy) != 2 {
		t.Fatalf("both enter with a keyframe, the legacy form limited to the same two")
	}
	if !reflect.DeepEqual(sortedInts(entered), []int{1, 2}) {
		t.Fatalf("both were not in the K before: %v", entered)
	}
	// The same page for the viewer tier with a larger K: all four.
	viewer, _, ventered := drainTier(t, p, tiers.Viewer, 8)
	if !reflect.DeepEqual(handlesOf(viewer), []int{1, 2, 3, 4}) || !reflect.DeepEqual(sortedInts(ventered), []int{1, 2, 3, 4}) {
		t.Fatalf("viewer: %v %v", handlesOf(viewer), ventered)
	}
	// b goes idle for the editor tier (no input for KHoldDrains drains), so its slot is open.
	quietDrains(t, p, tiers.Editor, 2, preview.KHoldDrains-1)
	// Input: c at +30 (most recent), a at +20 (a member: it keeps its slot), d at +10, b none.
	one := []preview.Point{{0, 0}}
	for _, c := range []struct {
		id string
		at int64
	}{{"d", 10}, {"a", 20}, {"c", 30}} {
		if _, r := send(p, c.id, one, []preview.Point{{1, 1}}, ms(c.at)); r != preview.DeltaOK {
			t.Fatalf("%s: %s", c.id, r)
		}
	}
	second, secondLegacy, entered2 := drainTier(t, p, tiers.Editor, 2)
	if !reflect.DeepEqual(handlesOf(second), []int{1, 3}) {
		t.Fatalf("a, and c the most recent of the rest: %v", second)
	}
	var a, c []string
	for _, i := range second {
		switch handleOf(i) {
		case 1:
			a = append(a, shapeOf([]item{i})[0])
			if i["from"] != float64(1) {
				t.Fatalf("a continues from 1: %v", i)
			}
		case 3:
			c = append(c, shapeOf([]item{i})[0])
			assertPoints(t, pointsOf(t, i["element"]), []preview.Point{{0, 0}, {1, 1}}, "the keyframe of c has every point so far")
		}
	}
	if !reflect.DeepEqual(a, []string{"1:d"}) || !reflect.DeepEqual(c, []string{"3:k"}) {
		t.Fatalf("a continues with a delta, c enters with a keyframe: %v %v", a, c)
	}
	if !reflect.DeepEqual(entered2, []int{3}) {
		t.Fatalf("entered lists c only: %v", entered2)
	}
	if !reflect.DeepEqual(legacyIDs(secondLegacy), []string{"a", "c"}) {
		t.Fatalf("the legacy form: the same two, whole elements: %v", legacyIDs(secondLegacy))
	}
	// The viewer tier (K 8) gets the three that changed, all as deltas (they were in its K).
	v2, _, _ := drainTier(t, p, tiers.Viewer, 8)
	if !reflect.DeepEqual(handlesOf(v2), []int{1, 3, 4}) {
		t.Fatalf("viewer: %v", handlesOf(v2))
	}
	for _, i := range v2 {
		if !hasPts(i) {
			t.Fatalf("all deltas for the viewer tier: %v", i)
		}
	}
	// Sticky: a got no input in this drain but had some in the previous one, so it keeps its slot even
	// though d (+50) is more recent; d gets nothing and is counted as capped.
	cd := withDeltas(one, []preview.Point{{1, 1}})
	if _, r := send(p, "c", cd, []preview.Point{{2, 2}}, ms(40)); r != preview.DeltaOK {
		t.Fatalf("c: %s", r)
	}
	if _, r := send(p, "d", cd, []preview.Point{{2, 2}}, ms(50)); r != preview.DeltaOK {
		t.Fatalf("d: %s", r)
	}
	third := p.TierTick(tiers.Editor, 2)
	if got := handlesOf(parseAll(t, itemTexts(third.Delta))); !reflect.DeepEqual(got, []int{3}) {
		t.Fatalf("c's delta only: %v", got)
	}
	if !reflect.DeepEqual(sortedInts(third.InK), []int{1, 3}) {
		t.Fatalf("a and c stay the K: %v", third.InK)
	}
	if len(third.Entered) != 0 || third.Capped != 1 {
		t.Fatalf("entered %v capped %d", third.Entered, third.Capped)
	}
	// The items carry the author and the tag of the writer, and the entering keyframe its reason.
	for _, i := range third.Delta {
		if i.By != "writer" || i.Tag != "w" {
			t.Fatalf("item %+v", i)
		}
	}
}

func TestKIsSticky(t *testing.T) {
	p := newPage(opts)
	ids := []string{"a", "b", "c", "d", "e"}
	have := map[string][]preview.Point{}
	for n, id := range ids {
		have[id] = []preview.Point{{0, 0}}
		p.Keyframe(freedraw(t, id, have[id]), "writer", ms(int64(n)), "w")
	}
	first := p.TierTick(tiers.Editor, 3)
	if !reflect.DeepEqual(sortedInts(first.InK), []int{3, 4, 5}) {
		t.Fatalf("the three most recent at the start: %v", first.InK)
	}
	// The entering keyframes of the first drain are starts.
	for _, i := range first.Delta {
		if i.Kind != preview.KindKeyframe || i.Reason != preview.ReasonStart {
			t.Fatalf("first drain item %+v, want a keyframe with reason start", i)
		}
	}
	members := sortedInts(first.InK)
	now := int64(10)
	// Twenty ticks of input to every stream, in an order that changes every tick: the K never changes.
	for tick := 0; tick < 20; tick++ {
		order := append([]string(nil), ids...)
		if tick%2 == 1 {
			for i, j := 0, len(order)-1; i < j; i, j = i+1, j-1 {
				order[i], order[j] = order[j], order[i]
			}
		}
		for _, id := range order {
			now++
			next := preview.Point{float64(len(have[id])), float64(tick)}
			if _, r := send(p, id, have[id], []preview.Point{next}, ms(now)); r != preview.DeltaOK {
				t.Fatalf("tick %d %s: %s", tick, id, r)
			}
			have[id] = withDeltas(have[id], []preview.Point{next})
		}
		tt := p.TierTick(tiers.Editor, 3)
		if len(tt.Entered) != 0 {
			t.Fatalf("tick %d: nothing enters while the members draw: %v", tick, tt.Entered)
		}
		if !reflect.DeepEqual(sortedInts(tt.InK), members) {
			t.Fatalf("tick %d: the same K: %v", tick, tt.InK)
		}
		if len(keyframesIn(parseAll(t, itemTexts(tt.Delta)))) != 0 {
			t.Fatalf("tick %d: no keyframe", tick)
		}
		if tt.Capped != 2 {
			t.Fatalf("tick %d: the two outsiders are capped: %d", tick, tt.Capped)
		}
	}
	// A member ends: its slot goes to the most recent of the outsiders, with every point so far.
	if s, ok := p.End("c", ms(now), false, time.Time{}); !ok || s != 3 {
		t.Fatalf("end c: %d %v", s, ok)
	}
	for _, id := range []string{"a", "d", "e"} {
		now++
		if _, r := send(p, id, have[id], []preview.Point{{99, 99}}, ms(now)); r != preview.DeltaOK {
			t.Fatalf("%s: %s", id, r)
		}
		have[id] = withDeltas(have[id], []preview.Point{{99, 99}})
	}
	after := p.TierTick(tiers.Editor, 3)
	items := parseAll(t, itemTexts(after.Delta))
	if !reflect.DeepEqual(after.Entered, []int{1}) {
		t.Fatalf("a (the most recent outsider; b had no input) enters: %v", items)
	}
	for _, i := range after.Delta {
		// The editor tier never had a (it was capped since its start): its first keyframe there is
		// still a start, as tierTick of streams.ts gives it.
		if i.S == 1 && (i.Kind != preview.KindKeyframe || i.Reason != preview.ReasonStart) {
			t.Fatalf("a enters with a keyframe of reason start: %+v", i)
		}
	}
	for _, k := range keyframesIn(items) {
		if handleOf(k) == 1 {
			assertPoints(t, pointsOf(t, k["element"]), have["a"], "a enters with every point so far")
		}
	}
	var ofC []item
	for _, i := range items {
		if handleOf(i) == 3 {
			ofC = append(ofC, i)
		}
	}
	if len(ofC) != 1 || !isEnd(ofC[0]) {
		t.Fatalf("c ends: %v", ofC)
	}
	// A member that stops drawing for KHoldDrains drains loses its slot to an outsider with input.
	hold := sortedInts(after.InK)
	for i := 0; i < preview.KHoldDrains; i++ {
		for _, id := range []string{"a", "d", "b"} {
			now++
			next := preview.Point{float64(len(have[id])), float64(i)}
			if _, r := send(p, id, have[id], []preview.Point{next}, ms(now)); r != preview.DeltaOK {
				t.Fatalf("%s: %s", id, r)
			}
			have[id] = withDeltas(have[id], []preview.Point{next})
		}
		tt := p.TierTick(tiers.Editor, 3)
		if i < preview.KHoldDrains-1 {
			if !reflect.DeepEqual(sortedInts(tt.InK), hold) {
				t.Fatalf("idle drain %d: e keeps its slot: %v", i+1, tt.InK)
			}
		} else {
			if !reflect.DeepEqual(tt.Entered, []int{2}) || !reflect.DeepEqual(sortedInts(tt.InK), []int{1, 2, 4}) {
				t.Fatalf("b takes the slot of e, idle for KHoldDrains drains: entered %v inK %v", tt.Entered, tt.InK)
			}
		}
	}
}

func TestLeaveTheKAndComeBack(t *testing.T) {
	p := newPage(opts)
	base := []preview.Point{{0, 0}, {1, 1}}
	p.Keyframe(freedraw(t, "a", base), "writer", t0, "w")
	p.Keyframe(freedraw(t, "b", base), "writer", ms(1), "w")
	first, _, _ := drainTier(t, p, tiers.Editor, 2)
	if !reflect.DeepEqual(handlesOf(first), []int{1, 2}) {
		t.Fatalf("first: %v", handlesOf(first))
	}
	quietDrains(t, p, tiers.Editor, 2, preview.KHoldDrains-1)
	// c opens and a gets input: the K of 2 is now a (most recent) and c; b (idle) leaves.
	p.Keyframe(freedraw(t, "c", base), "writer", ms(10), "w")
	a1, r := send(p, "a", base, []preview.Point{{2, 2}}, ms(20))
	if r != preview.DeltaOK {
		t.Fatalf("a1: %s", r)
	}
	second, _, entered2 := drainTier(t, p, tiers.Editor, 2)
	if !reflect.DeepEqual(handlesOf(second), []int{1, 3}) {
		t.Fatalf("a and c: %v", second)
	}
	for _, i := range second {
		if handleOf(i) == 1 && (!hasPts(i) || i["from"] != float64(2) || !reflect.DeepEqual(ptsOf(i), a1)) {
			t.Fatalf("a stayed in the K: a delta: %v", i)
		}
		if handleOf(i) == 3 && !isKeyframe(i) {
			t.Fatalf("c enters with its keyframe: %v", i)
		}
	}
	if !reflect.DeepEqual(entered2, []int{3}) {
		t.Fatalf("entered %v", entered2)
	}
	// b gets input while outside the K: still nothing for it in a drain where it does not make the K.
	if _, r := send(p, "b", base, []preview.Point{{2, 2}}, ms(30)); r != preview.DeltaOK {
		t.Fatalf("b1: %s", r)
	}
	if _, r := send(p, "a", withDeltas(base, []preview.Point{{2, 2}}), []preview.Point{{3, 3}}, ms(40)); r != preview.DeltaOK {
		t.Fatalf("a2: %s", r)
	}
	if _, r := send(p, "c", base, []preview.Point{{2, 2}}, ms(50)); r != preview.DeltaOK {
		t.Fatalf("c1: %s", r)
	}
	third, _, entered3 := drainTier(t, p, tiers.Editor, 2)
	if !reflect.DeepEqual(handlesOf(third), []int{1, 3}) || len(entered3) != 0 {
		t.Fatalf("c (+50) and a (+40) are the most recent; b (+30) is out: %v %v", handlesOf(third), entered3)
	}
	for _, i := range third {
		if !hasPts(i) {
			t.Fatalf("deltas only: %v", i)
		}
	}
	// b comes back as the most recent once a and c are idle: a keyframe with every point so far (the
	// delta it sent outside the K is in it), listed in entered; the stream that leaves sends nothing.
	quietDrains(t, p, tiers.Editor, 2, preview.KHoldDrains-1)
	if _, r := send(p, "b", withDeltas(base, []preview.Point{{2, 2}}), []preview.Point{{3, 3}}, ms(60)); r != preview.DeltaOK {
		t.Fatalf("b2: %s", r)
	}
	fourth, _, entered4 := drainTier(t, p, tiers.Editor, 2)
	var ofB []string
	for _, i := range fourth {
		if handleOf(i) == 2 {
			ofB = append(ofB, shapeOf([]item{i})[0])
			if isKeyframe(i) {
				assertPoints(t, pointsOf(t, i["element"]), withDeltas(base, []preview.Point{{2, 2}}, []preview.Point{{3, 3}}), "the keyframe carries the points sent while b was out of the K")
			}
		}
		if handleOf(i) == 1 {
			t.Fatalf("a (+40) is the oldest of the three: out")
		}
	}
	if !reflect.DeepEqual(ofB, []string{"2:k"}) || !reflect.DeepEqual(entered4, []int{2}) {
		t.Fatalf("b re-enters with a keyframe: %v entered %v", fourth, entered4)
	}
	if len(handlesOf(fourth)) > 2 {
		t.Fatalf("at most K streams")
	}
	// From here b continues with deltas, applied cleanly by a reader that only ever saw the editor tier's items.
	b3, r := send(p, "b", withDeltas(base, []preview.Point{{2, 2}}, []preview.Point{{3, 3}}), []preview.Point{{4, 4}}, ms(70))
	if r != preview.DeltaOK {
		t.Fatalf("b3: %s", r)
	}
	fifth, _, _ := drainTier(t, p, tiers.Editor, 2)
	var fifthB []item
	for _, i := range fifth {
		if handleOf(i) == 2 {
			fifthB = append(fifthB, i)
		}
	}
	if len(fifthB) != 1 || fifthB[0]["from"] != float64(4) || !reflect.DeepEqual(ptsOf(fifthB[0]), b3) {
		t.Fatalf("b continues with a delta from 4: %v", fifthB)
	}
	var all []item
	for _, list := range [][]item{first, second, third, fourth, fifth} {
		for _, i := range list {
			if handleOf(i) == 2 {
				all = append(all, i)
			}
		}
	}
	table := applyDeltaForm(t, all, nil)
	assertPoints(t, pointsOf(t, table[2]), withDeltas(base, []preview.Point{{2, 2}}, []preview.Point{{3, 3}}, []preview.Point{{4, 4}}), "the reader of the editor tier has every point of b")
}

func TestViewerGetsFourTicksInOneItem(t *testing.T) {
	p := newPage(opts)
	base := []preview.Point{{0, 0}, {1, 1}}
	p.Keyframe(freedraw(t, "a", base), "writer", t0, "w")
	p.DrainTier(tiers.Editor, 16)
	viewerStart, _, _ := drainTier(t, p, tiers.Viewer, 8)
	if len(keyframesIn(viewerStart)) != 1 {
		t.Fatalf("the viewer tier gets the keyframe at its first drain: %v", viewerStart)
	}
	have := base
	chunks := [][]preview.Point{{{2, 2}}, {{3, 3}, {4, 4}}, {{5, 5}}, {{6, 6}, {7, 7}}}
	var sentPts []int64
	for tick, chunk := range chunks {
		sent, r := send(p, "a", have, chunk, ms(int64(10*(tick+1))))
		if r != preview.DeltaOK {
			t.Fatalf("tick %d: %s", tick+1, r)
		}
		sentPts = append(sentPts, sent...)
		// The editor tier is drained every tick: one delta item with this tick's points only.
		editor, _, _ := p.DrainTier(tiers.Editor, 16)
		wantText := fmt.Sprintf(`{"s":1,"from":%d,"pts":[%s]}`, len(have), joinInts(sent))
		if len(editor) != 1 || string(editor[0]) != wantText {
			t.Fatalf("editor tick %d: %s, want %s", tick+1, editor, wantText)
		}
		have = preview.DecodeDeltas(have, sent)
	}
	// The viewer's fourth tick: one item, from the count the viewer has (2), with every delta of the four ticks.
	viewer, _, _ := p.DrainTier(tiers.Viewer, 8)
	wantText := fmt.Sprintf(`{"s":1,"from":2,"pts":[%s]}`, joinInts(sentPts))
	if len(viewer) != 1 || string(viewer[0]) != wantText {
		t.Fatalf("one delta item for the viewer: %s, want %s", viewer, wantText)
	}
	assertPoints(t, preview.DecodeDeltas(base, sentPts), have, "the viewer reconstructs every point of the four ticks")
	if _, l, _ := p.DrainTier(tiers.Viewer, 8); len(l) != 0 {
		t.Fatalf("nothing left after the drain: %s", l)
	}
	if d, _, _ := p.DrainTier(tiers.Editor, 16); len(d) != 0 {
		t.Fatalf("editor: %s", d)
	}
}

func joinInts(v []int64) string {
	parts := make([]string, len(v))
	for i, n := range v {
		parts[i] = strconv.FormatInt(n, 10)
	}
	return strings.Join(parts, ",")
}

func TestTierLegacyForm(t *testing.T) {
	p := newPage(opts)
	p.Keyframe(freedraw(t, "a", []preview.Point{{0, 0}}), "writer", t0, "w")
	p.Keyframe(freedraw(t, "b", []preview.Point{{0, 0}}), "writer2", ms(1), "w2")
	p.Keyframe(freedraw(t, "c", []preview.Point{{0, 0}}), "writer", ms(2), "w")
	_, legacy1, _ := drainTier(t, p, tiers.Viewer, 2)
	if !reflect.DeepEqual(legacyIDs(legacy1), []string{"b", "c"}) {
		t.Fatalf("the two most recent (c, b): %v", legacyIDs(legacy1))
	}
	for _, i := range legacy1 {
		if len(i) != 2 {
			t.Fatalf("exactly the v1 item: %v", i)
		}
		if i["element"].(item)["id"] == "b" && i["by"] != "writer2" {
			t.Fatalf("b by %v", i["by"])
		}
	}
	quietDrains(t, p, tiers.Viewer, 2, preview.KHoldDrains-1)
	// Two ticks of input to a (out of the K, then back in), nothing to b (idle): the viewer tier gets a and c.
	one := []preview.Point{{0, 0}}
	if _, r := send(p, "a", one, []preview.Point{{1, 1}}, ms(10)); r != preview.DeltaOK {
		t.Fatalf("a: %s", r)
	}
	if _, r := send(p, "c", one, []preview.Point{{1, 1}}, ms(20)); r != preview.DeltaOK {
		t.Fatalf("c: %s", r)
	}
	if _, r := send(p, "a", []preview.Point{{0, 0}, {1, 1}}, []preview.Point{{2, 2}}, ms(30)); r != preview.DeltaOK {
		t.Fatalf("a again: %s", r)
	}
	_, legacy2, entered := drainTier(t, p, tiers.Viewer, 2)
	if !reflect.DeepEqual(legacyIDs(legacy2), []string{"a", "c"}) {
		t.Fatalf("a and c: %v", legacyIDs(legacy2))
	}
	for _, i := range legacy2 {
		switch i["element"].(item)["id"] {
		case "a":
			assertPoints(t, pointsOf(t, i["element"]), []preview.Point{{0, 0}, {1, 1}, {2, 2}}, "every point so far, the ones sent outside the K included")
		case "c":
			assertPoints(t, pointsOf(t, i["element"]), []preview.Point{{0, 0}, {1, 1}}, "c")
		}
	}
	if !reflect.DeepEqual(entered, []int{1}) {
		t.Fatalf("a re-entered the viewer tier's K: %v", entered)
	}
	// The typed legacy items carry the author's tag.
	tt := p.TierTick(tiers.Editor, 8)
	for _, l := range tt.Legacy {
		if (l.By == "writer" && l.Tag != "w") || (l.By == "writer2" && l.Tag != "w2") {
			t.Fatalf("legacy item %+v", l)
		}
	}
}

func TestKRanksByTheLastAcceptedInput(t *testing.T) {
	p := newPage(opts)
	for n, id := range []string{"a", "b", "c", "d"} {
		p.Keyframe(freedraw(t, id, []preview.Point{{0, 0}}), "writer", ms(int64(n)), "w")
	}
	first := p.TierTick(tiers.Editor, 1)
	if !reflect.DeepEqual(first.InK, []int{4}) {
		t.Fatalf("d, the most recent: %v", first.InK)
	}
	quietDrains(t, p, tiers.Editor, 1, preview.KHoldDrains)
	// a: an accepted delta at +10; b: an out-of-order delta at +20; c: a rejected set at +30.
	if _, r := send(p, "a", []preview.Point{{0, 0}}, []preview.Point{{1, 1}}, ms(10)); r != preview.DeltaOK {
		t.Fatalf("a: %s", r)
	}
	if r := p.Delta("b", 5, []int64{10, 10}, 4, ms(20)); r != preview.DeltaOutOfOrder {
		t.Fatalf("b: %s", r)
	}
	if r := p.Set("c", members(t, `{"points":[]}`), ms(30)); r != preview.SetRejected {
		t.Fatalf("c: %s", r)
	}
	second := p.TierTick(tiers.Editor, 1)
	if !reflect.DeepEqual(second.InK, []int{1}) || !reflect.DeepEqual(second.Entered, []int{1}) {
		t.Fatalf("a, the most recent accepted input: inK %v entered %v", second.InK, second.Entered)
	}
	// The timeout still counts any input (M3): b and c are alive after a sweep past their keyframes' timeout.
	if got := p.Sweep(ms(3 + 2000 + 1)); !reflect.DeepEqual(got, []int{4}) {
		t.Fatalf("only d, without input since its keyframe, times out: %v", got)
	}
}

// TierKeyframeItems: a keyframe per stream in the tier's K as its last drain left it, for one reader
// (write access granted to a viewer: the editor tier's K); only these handles when asked.
func TestTierKeyframeItems(t *testing.T) {
	p := newPage(opts)
	base := []preview.Point{{0, 0}, {1, 1}}
	p.Keyframe(freedraw(t, "a", base), "writer", t0, "w")
	p.Keyframe(freedraw(t, "b", base), "writer2", ms(1), "w2")
	p.Keyframe(freedraw(t, "c", base), "writer", ms(2), "w")
	if got := p.TierKeyframeItems(tiers.Editor, nil); len(got) != 0 {
		t.Fatalf("before any drain nothing is in the K: %+v", got)
	}
	p.TierTick(tiers.Editor, 2)
	items := p.TierKeyframeItems(tiers.Editor, nil)
	if got := handlesOf(parseAll(t, itemTexts(items))); !reflect.DeepEqual(got, []int{2, 3}) {
		t.Fatalf("the editor tier's K (the two most recent): %v", got)
	}
	for _, i := range items {
		if i.Kind != preview.KindKeyframe || i.Reason != "" {
			t.Fatalf("item %+v", i)
		}
	}
	if got := p.TierKeyframeItems(tiers.Viewer, nil); len(got) != 0 {
		t.Fatalf("the viewer tier has no K yet: %+v", got)
	}
	// Input after the drain: the keyframe is the element as the drain left it, so the tier's next
	// delta continues it.
	if _, r := send(p, "c", base, []preview.Point{{2, 2}}, ms(10)); r != preview.DeltaOK {
		t.Fatalf("c: %s", r)
	}
	kf := keyframesIn(parseAll(t, itemTexts(p.TierKeyframeItems(tiers.Editor, []int{3, 99}))))
	if len(kf) != 1 || len(pointsOf(t, kf[0]["element"])) != 2 {
		t.Fatalf("c as the last editor drain left it: %v", kf)
	}
	next := p.TierTick(tiers.Editor, 2)
	table := applyDeltaForm(t, append(kf, parseAll(t, itemTexts(next.Delta))...), nil)
	assertPoints(t, pointsOf(t, table[3]), withDeltas(base, []preview.Point{{2, 2}}), "the keyframe and the next tier drain apply in order")
}
