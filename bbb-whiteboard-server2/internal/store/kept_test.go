package store_test

import (
	"bytes"
	"encoding/json"
	"testing"

	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/store"
)

// Every test of this package reads kept element texts with the check on (model.VerifyJSON).
func init() { model.VerifyJSON(true) }

// TestRowOfSharesTheKeptText: the row's JSON column is the text the board kept for the version.
func TestRowOfSharesTheKeptText(t *testing.T) {
	access := model.NewAccess()
	access.EnsureUser("writer", false, true)
	board := model.NewBoard("m", access, model.Limits{MaxElementsPerPage: 10, MaxElementBytes: 1 << 20},
		func() int64 { return 77 }, func() int64 { return 1700000000000 })
	el := map[string]any{"id": "a", "type": "rectangle", "x": json.Number("10.50"), "y": json.Number("-0"), "index": "a1", "version": json.Number("4")}
	out := board.Commit("writer", "c", "t", "p1", []model.Change{{Raw: map[string]any{"id": "a", "baseVersion": nil, "element": el}}})
	if len(out.Written) != 1 {
		t.Fatalf("not written: %+v", out.Ack.Results)
	}
	s := out.Written[0]
	before := model.JSONBuilds()
	row := store.RowOf(s)
	if n := model.JSONBuilds() - before; n != 0 {
		t.Fatalf("RowOf built %d element texts, want the kept one", n)
	}
	if want := model.AppendJSON(nil, map[string]any(s.Element)); !bytes.Equal(row.JSON, want) {
		t.Fatalf("row JSON\n%s\nwant\n%s", row.JSON, want)
	}
	if row.Version != 4 || row.VersionNonce != 77 || row.ElementID != "a" || row.Seq != 1 {
		t.Fatalf("row %+v", row)
	}
}
