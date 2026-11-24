package tick_test

import (
	"encoding/json"
	"strings"
	"testing"

	"bbb-whiteboard-server2/internal/frame"
	"bbb-whiteboard-server2/internal/tick"
)

// The texts of one tick (M2-SPEC sections 1 and 3), ported from test/tick-packet.test.ts: the batch
// envelope (frame.BatchEnvelope: exact text, the v1 items inserted verbatim, a numeric ts), the I1
// order of the items of a tick per page (page chunks, elements by seq, acks by seq, previews, seq
// items; pages in first-seen order, stable within equal seq) and the per socket order guard that
// reports, by kind, any frame announcing a seq lower than the last announced for the page, forgotten
// on a full page.

const (
	ackText      = `{"t":"ack","txId":"u9-41","seq":4820,"results":[{"id":"e1","status":"accepted","version":3}]}`
	elementsText = `{"t":"elements","pageId":"p7","seq":4820,"by":"u9","elements":[{"id":"e1","type":"rectangle","version":3}]}`
	previewsText = `{"t":"previews","pageId":"p7","previews":[{"by":"u9","element":{"id":"s1","type":"freedraw"}}]}`
	pageText     = `{"t":"page","pageId":"p7","seq":4819,"full":true,"complete":false,"elements":[]}`
	ts           = int64(1700000000123)
)

func texts(list ...string) [][]byte {
	out := make([][]byte, len(list))
	for i, s := range list {
		out[i] = []byte(s)
	}
	return out
}

func TestBatchEnvelopeText(t *testing.T) {
	cases := []struct {
		items []string
		ts    int64
		want  string
	}{
		{[]string{elementsText, ackText}, ts, `{"t":"batch","ts":1700000000123,"items":[` + elementsText + `,` + ackText + `]}`},
		{[]string{previewsText}, ts, `{"t":"batch","ts":1700000000123,"items":[` + previewsText + `]}`},
		{[]string{}, 7, `{"t":"batch","ts":7,"items":[]}`},
		{nil, 7, `{"t":"batch","ts":7,"items":[]}`},
	}
	for _, c := range cases {
		if got := string(frame.BatchEnvelope(texts(c.items...), c.ts)); got != c.want {
			t.Fatalf("BatchEnvelope(%d items, %d) = %s, want %s", len(c.items), c.ts, got, c.want)
		}
	}
}

func TestBatchEnvelopeIsJSON(t *testing.T) {
	raw := frame.BatchEnvelope(texts(pageText, elementsText, ackText, previewsText), ts)
	dec := json.NewDecoder(strings.NewReader(string(raw)))
	dec.UseNumber()
	var parsed struct {
		T     string            `json:"t"`
		TS    json.Number       `json:"ts"`
		Items []json.RawMessage `json:"items"`
	}
	if err := dec.Decode(&parsed); err != nil {
		t.Fatalf("envelope %s is not JSON: %v", raw, err)
	}
	if parsed.T != "batch" || parsed.TS.String() != "1700000000123" || len(parsed.Items) != 4 {
		t.Fatalf("envelope parsed to %+v", parsed)
	}
	for i, want := range []string{pageText, elementsText, ackText, previewsText} {
		if string(parsed.Items[i]) != want {
			t.Fatalf("item %d is %s, want %s", i, parsed.Items[i], want)
		}
	}
	// The keys, in order: t, ts, items.
	if !strings.HasPrefix(string(raw), `{"t":"batch","ts":`) || !strings.HasSuffix(string(raw), `]}`) {
		t.Fatalf("key order of %s", raw)
	}
}

func TestBatchEnvelopeVerbatim(t *testing.T) {
	item, _ := json.Marshal(map[string]any{"t": "elements", "pageId": "p", "seq": 1, "by": "u", "elements": []map[string]any{{"id": "x", "text": "café \"q\" \\ \n", "emoji": "\U0001F600"}}})
	raw := frame.BatchEnvelope([][]byte{item}, ts)
	if !strings.Contains(string(raw), string(item)) {
		t.Fatalf("the item text is not inside verbatim: %s", raw)
	}
	var parsed struct {
		Items []json.RawMessage `json:"items"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil || len(parsed.Items) != 1 || string(parsed.Items[0]) != string(item) {
		t.Fatalf("items %v (%v), want the item as given", parsed.Items, err)
	}
}

// --- OrderItems ---

func item(kind tick.Kind, pageID string, seq int64, text string) tick.Item {
	return tick.Item{Kind: kind, PageID: pageID, Seq: seq, Text: []byte(text)}
}

func textsOf(items []tick.Item) string {
	parts := make([]string, len(items))
	for i, it := range items {
		parts[i] = string(it.Text)
	}
	return strings.Join(parts, ",")
}

func TestKindString(t *testing.T) {
	want := map[tick.Kind]string{tick.KindPage: "page", tick.KindElements: "elements", tick.KindAck: "ack", tick.KindPreviews: "previews", tick.KindSeq: "seq"}
	for k, s := range want {
		if k.String() != s {
			t.Fatalf("Kind %d is %q, want %q", k, k.String(), s)
		}
	}
	if !(tick.KindPage < tick.KindElements && tick.KindElements < tick.KindAck && tick.KindAck < tick.KindPreviews && tick.KindPreviews < tick.KindSeq) {
		t.Fatalf("the kinds are not in their I1 rank")
	}
}

func TestOrderItemsPerPage(t *testing.T) {
	input := []tick.Item{
		item(tick.KindPreviews, "p", 0, "pv1"),
		item(tick.KindAck, "p", 12, "ack12"),
		item(tick.KindElements, "p", 12, "el12"),
		item(tick.KindPage, "p", 10, "chunk1"),
		item(tick.KindAck, "p", 11, "ack11"),
		item(tick.KindElements, "p", 11, "el11"),
		item(tick.KindPage, "p", 10, "chunk2"),
		item(tick.KindElements, "p", 10, "el10"),
	}
	got := textsOf(tick.OrderItems(input))
	if want := "chunk1,chunk2,el10,el11,el12,ack11,ack12,pv1"; got != want {
		t.Fatalf("order %s, want %s", got, want)
	}
}

func TestOrderItemsPagesFirstSeen(t *testing.T) {
	input := []tick.Item{
		item(tick.KindAck, "b", 5, "b-ack5"),
		item(tick.KindElements, "a", 3, "a-el3"),
		item(tick.KindPreviews, "b", 0, "b-pv"),
		item(tick.KindElements, "b", 4, "b-el4"),
		item(tick.KindPage, "c", 9, "c-chunk"),
		item(tick.KindElements, "a", 2, "a-el2"),
		item(tick.KindAck, "a", 3, "a-ack3"),
		item(tick.KindElements, "c", 10, "c-el10"),
		item(tick.KindElements, "b", 5, "b-el5"),
		item(tick.KindSeq, "a", 3, "a-seq3"),
	}
	out := tick.OrderItems(input)
	got := textsOf(out)
	want := "b-el4,b-el5,b-ack5,b-pv,a-el2,a-el3,a-ack3,a-seq3,c-chunk,c-el10"
	if got != want {
		t.Fatalf("order %s, want %s", got, want)
	}
	if len(out) != len(input) {
		t.Fatalf("%d items out of %d", len(out), len(input))
	}
	// The input is not modified.
	if textsOf(input) != "b-ack5,a-el3,b-pv,b-el4,c-chunk,a-el2,a-ack3,c-el10,b-el5,a-seq3" {
		t.Fatalf("OrderItems modified its input: %s", textsOf(input))
	}
}

func TestOrderItemsStable(t *testing.T) {
	first := []tick.Item{item(tick.KindElements, "p", 7, "el7-first"), item(tick.KindPage, "p", 5, "chunk-A")}
	input := []tick.Item{
		item(tick.KindPreviews, "p", 0, "pv-first"),
		item(tick.KindElements, "p", 7, "el7-second"),
		item(tick.KindPage, "p", 5, "chunk-B"),
		item(tick.KindAck, "p", 7, "ack7-dup-a"),
		item(tick.KindElements, "p", 7, "el7-third"),
		item(tick.KindPage, "p", 5, "chunk-C"),
		item(tick.KindAck, "p", 7, "ack7-dup-b"),
		item(tick.KindPreviews, "p", 0, "pv-second"),
	}
	got := textsOf(tick.OrderItems(append(first, input...)))
	want := "chunk-A,chunk-B,chunk-C,el7-first,el7-second,el7-third,ack7-dup-a,ack7-dup-b,pv-first,pv-second"
	if got != want {
		t.Fatalf("order %s, want %s", got, want)
	}
}

func TestOrderItemsAckAfterSameSeq(t *testing.T) {
	got := textsOf(tick.OrderItems([]tick.Item{item(tick.KindAck, "p", 3, "ack3"), item(tick.KindElements, "p", 3, "el3")}))
	if got != "el3,ack3" {
		t.Fatalf("order %s, want el3,ack3", got)
	}
	if out := tick.OrderItems([]tick.Item{}); len(out) != 0 {
		t.Fatalf("empty in, %d out", len(out))
	}
	if out := tick.OrderItems([]tick.Item(nil)); len(out) != 0 {
		t.Fatalf("nil in, %d out", len(out))
	}
	// One item comes back as a copy, not the input slice.
	one := []tick.Item{item(tick.KindAck, "p", 3, "ack3")}
	out := tick.OrderItems(one)
	out[0].Text = []byte("changed")
	if string(one[0].Text) != "ack3" {
		t.Fatalf("OrderItems returned its input slice")
	}
}

// ownItem is the actor's own item type, embedding Item (OrderItems is generic over Ordered).
type ownItem struct {
	tick.Item
	extra string
}

func TestOrderItemsGeneric(t *testing.T) {
	in := []ownItem{
		{item(tick.KindAck, "p", 2, "ack2"), "x"},
		{item(tick.KindElements, "p", 1, "el1"), "y"},
	}
	out := tick.OrderItems(in)
	if len(out) != 2 || string(out[0].Text) != "el1" || out[0].extra != "y" || string(out[1].Text) != "ack2" {
		t.Fatalf("generic order %v", out)
	}
}

// --- Guard ---

type recorder struct{ counts map[string]int }

func newRecorder() *recorder { return &recorder{counts: map[string]int{}} }

func (r *recorder) inc(kind string) { r.counts[kind]++ }

func wantAnnounce(t *testing.T, what string, got, want bool) {
	t.Helper()
	if got != want {
		t.Fatalf("%s: announce %v, want %v", what, got, want)
	}
}

func TestGuardNonDecreasing(t *testing.T) {
	r := newRecorder()
	g := tick.NewGuard(r.inc)
	wantAnnounce(t, "first", g.Announce("p", 1, "elements"), true)
	wantAnnounce(t, "the same seq again (the ack of those elements)", g.Announce("p", 1, "ack"), true)
	wantAnnounce(t, "2", g.Announce("p", 2, "elements"), true)
	wantAnnounce(t, "5", g.Announce("p", 5, "ack"), true)
	wantAnnounce(t, "a duplicate re-send answered from memory", g.Announce("p", 5, "ack"), true)
	if len(r.counts) != 0 {
		t.Fatalf("violations %v in normal traffic", r.counts)
	}
}

func TestGuardLowerSeqRefused(t *testing.T) {
	r := newRecorder()
	g := tick.NewGuard(r.inc)
	g.Announce("p", 5, "elements")
	wantAnnounce(t, "ack 3 after 5", g.Announce("p", 3, "ack"), false)
	if r.counts["ack"] != 1 || r.counts["elements"] != 0 {
		t.Fatalf("counted %v, want one under ack only", r.counts)
	}
	wantAnnounce(t, "elements 4 after 5", g.Announce("p", 4, "elements"), false)
	if r.counts["elements"] != 1 {
		t.Fatalf("counted %v, want one under elements", r.counts)
	}
	wantAnnounce(t, "back at the announced seq", g.Announce("p", 5, "elements"), true)
	wantAnnounce(t, "6", g.Announce("p", 6, "ack"), true)
	if r.counts["elements"] != 1 || r.counts["ack"] != 1 {
		t.Fatalf("counted %v after the good announces", r.counts)
	}
}

func TestGuardPagesAndSocketsIndependent(t *testing.T) {
	r := newRecorder()
	g := tick.NewGuard(r.inc)
	other := tick.NewGuard(r.inc)
	wantAnnounce(t, "p 10", g.Announce("p", 10, "elements"), true)
	wantAnnounce(t, "another page starts from its own seq", g.Announce("q", 2, "elements"), true)
	wantAnnounce(t, "q 1", g.Announce("q", 1, "elements"), false)
	wantAnnounce(t, "another socket has not seen seq 10", other.Announce("p", 1, "elements"), true)
	if r.counts["elements"] != 1 {
		t.Fatalf("counted %v, want 1", r.counts)
	}
}

func TestGuardReset(t *testing.T) {
	r := newRecorder()
	g := tick.NewGuard(r.inc)
	g.Announce("p", 10, "elements")
	g.Announce("q", 10, "elements")
	g.Reset("p")
	if _, ok := g.High("p"); ok {
		t.Fatalf("High after a reset")
	}
	wantAnnounce(t, "the snapshot replaced what the socket had", g.Announce("p", 2, "elements"), true)
	wantAnnounce(t, "the guard is live again after the reset", g.Announce("p", 1, "elements"), false)
	wantAnnounce(t, "q was not reset", g.Announce("q", 3, "elements"), false)
	if r.counts["elements"] != 2 {
		t.Fatalf("counted %v, want 2", r.counts)
	}
	g.Reset("never-announced")
	wantAnnounce(t, "a page never announced", g.Announce("never-announced", 0, "elements"), true)
}

func TestGuardTop(t *testing.T) {
	r := newRecorder()
	g := tick.NewGuard(r.inc)
	wantAnnounce(t, "a frame carrying 10 to 20", g.AnnounceTop("p", 10, 20, "elements"), true)
	if high, ok := g.High("p"); !ok || high != 20 {
		t.Fatalf("High %d (%v), want 20", high, ok)
	}
	wantAnnounce(t, "the ack of 12 after the frame that carried it (I1)", g.Announce("p", 12, "ack"), true)
	wantAnnounce(t, "element 15 after a frame that reached 20", g.AnnounceTop("p", 15, 15, "elements"), false)
	if r.counts["elements"] != 1 {
		t.Fatalf("counted %v, want 1 under elements", r.counts)
	}
	wantAnnounce(t, "21 to 25", g.AnnounceTop("p", 21, 25, "elements"), true)
	if high, ok := g.High("p"); !ok || high != 25 {
		t.Fatalf("High %d (%v), want 25", high, ok)
	}
	g.Reset("p")
	wantAnnounce(t, "a full answer forgets the top too", g.AnnounceTop("p", 3, 4, "elements"), true)
}

func TestGuardHigh(t *testing.T) {
	g := tick.NewGuard(nil)
	if _, ok := g.High("p"); ok {
		t.Fatalf("High before any announce")
	}
	g.Announce("p", 5, "ack")
	if high, ok := g.High("p"); !ok || high != 5 {
		t.Fatalf("High %d (%v), want 5 (last only)", high, ok)
	}
	g.AnnounceTop("p", 6, 9, "elements")
	if high, ok := g.High("p"); !ok || high != 9 {
		t.Fatalf("High %d (%v), want 9 (the top)", high, ok)
	}
	g.Announce("p", 12, "ack")
	if high, ok := g.High("p"); !ok || high != 12 {
		t.Fatalf("High %d (%v), want 12 (the larger of last and top)", high, ok)
	}
	// A nil onViolation counts nothing and does not panic.
	if g.Announce("p", 1, "ack") {
		t.Fatalf("1 after 12 accepted")
	}
}
