package frame_test

import (
	"bytes"
	"encoding/json"
	"testing"

	"bbb-whiteboard-server2/internal/frame"
	"bbb-whiteboard-server2/internal/model"
)

// Every test of this package reads kept element texts with the check on (model.VerifyJSON).
func init() { model.VerifyJSON(true) }

func keptBoard(t *testing.T) []model.Stored {
	t.Helper()
	access := model.NewAccess()
	access.EnsureUser("writer", false, true)
	nonce := int64(0)
	board := model.NewBoard("m", access, model.Limits{MaxElementsPerPage: 10, MaxElementBytes: 1 << 20},
		func() int64 { nonce++; return nonce }, func() int64 { return 1700000000000 })
	el := func(id, index, x string) map[string]any {
		return map[string]any{"id": id, "type": "freedraw", "x": json.Number(x), "y": json.Number("0.5"), "index": index,
			"points": []any{[]any{json.Number("0"), json.Number("0")}, []any{json.Number("1.25"), json.Number("-3.000")}}}
	}
	out := board.Commit("writer", "c", "t", "p1", []model.Change{
		{Raw: map[string]any{"id": "a", "baseVersion": nil, "element": el("a", "a1", "12.5")}},
		{Raw: map[string]any{"id": "b", "baseVersion": nil, "element": el("b", "a2", "1e2")}},
	})
	if len(out.Written) != 2 {
		t.Fatalf("written %d, want 2: %+v", len(out.Written), out.Ack.Results)
	}
	return out.Written
}

// TestEncodeElementsWritesKeptTexts: the frame inserts each stored version's kept text, the bytes
// AppendJSON writes for it, without building them again.
func TestEncodeElementsWritesKeptTexts(t *testing.T) {
	written := keptBoard(t)
	meta := map[string]any{"pageId": "p1", "seq": int64(2), "by": "writer"}
	before := model.JSONBuilds()
	got := frame.EncodeElements("elements", meta, written)
	if n := model.JSONBuilds() - before; n != 0 {
		t.Fatalf("EncodeElements built %d element texts, want the kept ones", n)
	}
	want := `{"t":"elements","pageId":"p1","seq":2,"by":"writer","elements":[` +
		string(model.AppendJSON(nil, map[string]any(written[0].Element))) + "," +
		string(model.AppendJSON(nil, map[string]any(written[1].Element))) + `]}`
	if string(got) != want {
		t.Fatalf("frame\n%s\nwant\n%s", got, want)
	}
	// A Stored built by hand (no kept text) is encoded on the spot, the same way.
	plain := model.Stored{Element: written[0].Element, PageID: "p1", Seq: 1}
	if got, want := frame.EncodeElements("page", nil, []model.Stored{plain}), frame.EncodeElements("page", nil, written[:1]); !bytes.Equal(got, want) {
		t.Fatalf("hand-built Stored\n%s\nwant\n%s", got, want)
	}
}
