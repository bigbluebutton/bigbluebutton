package model_test

import (
	"strings"
	"testing"

	"bbb-whiteboard-server2/internal/model"
)

// Expected values in this file are the Node model's (src/model/indices.ts, board.ts, JSON.stringify)
// under Node 20 for the same input.

// TestNumbersWrittenAsECMAScript: an element keeps the client's number text (json.Number), but its
// JSON, and so jsonBytes and the too-large check, is what JSON.stringify writes of the parsed number:
// ECMAScript number text, -0 as 0, a literal past the float64 range (Infinity) as null (spec 2.2).
func TestNumbersWrittenAsECMAScript(t *testing.T) {
	sent := map[string]any{
		"x": num("1.0"), "y": num("1E2"), "z": num("-0"), "w": num("1e400"), "m": num("-1e400"),
		"v": num("100000000000000000000000"), "s": num("9007199254740993"), "t": num("1E-7"),
		"u": num("0.0000010"), "p": num("1e21"), "q": num("123456789012345680000"), "r": num("-0.0"),
	}
	want := `{"m":null,"p":1e+21,"q":123456789012345680000,"r":0,"s":9007199254740992,"t":1e-7,"u":0.000001,"v":1e+23,"w":null,"x":1,"y":100,"z":0}`
	if got := string(model.AppendJSON(nil, sent)); got != want {
		t.Errorf("AppendJSON\n got  %s\n want %s", got, want)
	}

	// The same element sent with the text JSON.stringify writes counts the same bytes.
	asWritten := map[string]any{
		"x": num("1"), "y": num("100"), "z": num("0"), "w": nil, "m": nil,
		"v": num("1e+23"), "s": num("9007199254740992"), "t": num("1e-7"),
		"u": num("0.000001"), "p": num("1e+21"), "q": num("123456789012345680000"), "r": num("0"),
	}
	createWith := func(fields map[string]any) model.Change {
		el := rect("e1", nil)
		for k, v := range fields {
			el[k] = v
		}
		return model.Change{Raw: map[string]any{"id": "e1", "baseVersion": nil, "element": el}}
	}
	ctx, _ := newCtx(ctxOptions{canWrite: true, maxBytes: 100000})
	reference := model.MergeChange(nil, createWith(asWritten), ctx)
	ctx, _ = newCtx(ctxOptions{canWrite: true, maxBytes: 100000})
	out := model.MergeChange(nil, createWith(sent), ctx)
	if reference.Status != "accepted" || out.Status != "accepted" {
		t.Fatalf("got %s/%s and %s/%s, want accepted", reference.Status, reference.Reason, out.Status, out.Reason)
	}
	if out.JSONBytes != reference.JSONBytes {
		t.Errorf("jsonBytes %d for the sent text, want %d (the bytes JSON.stringify writes)", out.JSONBytes, reference.JSONBytes)
	}
	ctx, _ = newCtx(ctxOptions{canWrite: true, maxBytes: reference.JSONBytes})
	if got := model.MergeChange(nil, createWith(sent), ctx); got.Status != "accepted" {
		t.Errorf("maxElementBytes = %d: got %s/%s, want accepted", reference.JSONBytes, got.Status, got.Reason)
	}
}

// TestIndexKeysInUTF16: index validity counts UTF-16 code units, as JavaScript `length` does.
func TestIndexKeysInUTF16(t *testing.T) {
	for key, want := range map[string]bool{"bé": false, "a0é": true, "a1\U0001F600": true, "b\U0001F600": true, "b\uFFFF\uFFFF": true, "b\uFFFF": false} {
		if got := model.IsValidKey(key); got != want {
			t.Errorf("IsValidKey(%q) = %v, want %v", key, got, want)
		}
	}
}

func repairString(repairs [][2]string) string {
	parts := make([]string, len(repairs))
	for i, r := range repairs {
		parts[i] = r[0] + "=" + r[1]
	}
	return strings.Join(parts, " ")
}

// TestRepairUTF16Order: the repair sorts indices and ids in UTF-16 order, where a character outside
// the BMP sorts below U+E000..U+FFFF.
func TestRepairUTF16Order(t *testing.T) {
	cases := []struct {
		name  string
		items []model.IndexedItem
		want  string
	}{
		{"indices", []model.IndexedItem{{ID: "x", Index: "a1\U0001F600"}, {ID: "y", Index: "a1\U0001F600"}, {ID: "w", Index: "a1\uFFFF"}}, "y=a1undefinedV"},
		{"ids", []model.IndexedItem{{ID: "\uFFFF", Index: nil}, {ID: "\U0001F600", Index: nil}}, "\U0001F600=a0 \uFFFF=a1"},
	}
	for _, c := range cases {
		if got := repairString(model.RepairIndices(c.items)); got != c.want {
			t.Errorf("%s: RepairIndices = %q, want %q", c.name, got, c.want)
		}
	}
}

// TestRepairBelowSmallestInteger: below "A" + 25 zeros + "1" the library gives the smallest integer,
// which it then refuses. With one element to place the Node repair returns that key (kept here for
// parity). With two it throws on the second and the commit fails; the Go repair instead gives every
// element a valid key in order (declared deviation).
func TestRepairBelowSmallestInteger(t *testing.T) {
	smallest := "A" + strings.Repeat("0", 26)
	next := "A" + strings.Repeat("0", 25) + "1"
	one := model.RepairIndices([]model.IndexedItem{{ID: "a", Index: nil}, {ID: "c", Index: next}})
	if got := repairString(one); got != "a="+smallest {
		t.Errorf("one element: %q, want a=%s as the Node repair", got, smallest)
	}
	two := model.RepairIndices([]model.IndexedItem{{ID: "a", Index: nil}, {ID: "b", Index: nil}, {ID: "c", Index: next}})
	if got, want := repairString(two), "a="+smallest+"V b="+smallest+"l"; got != want {
		t.Errorf("two elements: %q, want %q", got, want)
	}
	previous := ""
	for _, r := range two {
		if !model.IsValidKey(r[1]) || r[1] <= previous || r[1] >= next {
			t.Errorf("repaired %s=%q: want a valid key above %q and below %q", r[0], r[1], previous, next)
		}
		previous = r[1]
	}
}

// TestPollTopInUTF16Order: a poll goes above the page's top index, the largest in UTF-16 order (the
// Node board sorts the indices with Array.prototype.sort).
func TestPollTopInUTF16Order(t *testing.T) {
	board, _ := testBoard(t)
	mustAccept(t, board.Commit("writer", "writer-c1", "t0", page1, []model.Change{create("e1", "b\U0001F600"), create("e2", "b\uFFFF\uFFFF")}))
	written := board.CommitPoll("presenter", page1, poll("poll-1", "Yes", "No"))
	if len(written) == 0 {
		t.Fatalf("poll wrote nothing")
	}
	if got := written[0].Element["index"]; got != "b\uFFFF0" {
		t.Errorf("first poll index %q, want %q (above the top b\\uFFFF\\uFFFF)", got, "b\uFFFF0")
	}
}
