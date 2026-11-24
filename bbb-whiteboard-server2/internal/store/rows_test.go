// RowOf: a stored element as a wb_element row, the columns read from the element the way the Node
// store passes them to pg (store.ts flush: row.element.version, versionNonce, isDeleted; the JSON as
// JSON.stringify writes it).
package store_test

import (
	"encoding/json"
	"testing"

	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/store"
)

func stored(id, page string, seq int64, fields map[string]any) model.Stored {
	el := model.Element{
		"id": id, "type": "rectangle", "x": json.Number("0"), "y": json.Number("1.5"), "version": json.Number("3"),
		"versionNonce": json.Number("1234567"), "isDeleted": false, "index": "a0",
		"customData": map[string]any{"bbb": map[string]any{"createdBy": "writer", "pageId": page}},
	}
	for k, v := range fields {
		if v == nil {
			delete(el, k)
		} else {
			el[k] = v
		}
	}
	return model.Stored{Element: el, PageID: page, Seq: seq, CreatedBy: "writer", UpdatedBy: "editor"}
}

func TestRowOfColumns(t *testing.T) {
	s := stored("e1", "pres-1/2", 42, nil)
	row := store.RowOf(s)
	if row.ElementID != "e1" || row.PageID != "pres-1/2" || row.Seq != 42 {
		t.Errorf("id/page/seq = %q/%q/%d", row.ElementID, row.PageID, row.Seq)
	}
	if row.Version != 3 || row.VersionNonce != 1234567 {
		t.Errorf("version %d nonce %d, want 3 and 1234567", row.Version, row.VersionNonce)
	}
	if row.IsDeleted {
		t.Errorf("isDeleted false became true")
	}
	if row.CreatedBy != "writer" || row.UpdatedBy != "editor" {
		t.Errorf("createdBy %q updatedBy %q", row.CreatedBy, row.UpdatedBy)
	}
	want := model.AppendJSON(nil, s.Element)
	if string(row.JSON) != string(want) {
		t.Errorf("JSON\n got %s\nwant %s", row.JSON, want)
	}
	if !json.Valid(row.JSON) {
		t.Errorf("JSON is not valid JSON: %s", row.JSON)
	}
	var back map[string]any
	if err := json.Unmarshal(row.JSON, &back); err != nil || back["id"] != "e1" || back["y"] != 1.5 {
		t.Errorf("JSON does not read back: %v %v", err, back)
	}
}

func TestRowOfIsDeletedOnlyForTrue(t *testing.T) {
	cases := []struct {
		name  string
		value any
		want  bool
	}{
		{"true", true, true},
		{"false", false, false},
		{"missing", nil, false},
		{"string true", "true", false},
		{"number 1", json.Number("1"), false},
	}
	for _, tc := range cases {
		fields := map[string]any{"isDeleted": tc.value}
		row := store.RowOf(stored("e", "p/1", 1, fields))
		if row.IsDeleted != tc.want {
			t.Errorf("isDeleted %s: %v, want %v", tc.name, row.IsDeleted, tc.want)
		}
	}
}

func TestRowOfVersionNumbers(t *testing.T) {
	cases := []struct {
		name    string
		version any
		nonce   any
		wantV   int64
		wantN   int64
	}{
		{"integers", json.Number("7"), json.Number("2147483646"), 7, 2147483646},
		{"integral doubles", json.Number("7.0"), json.Number("12.0"), 7, 12},
		{"zero", json.Number("0"), json.Number("0"), 0, 0},
	}
	for _, tc := range cases {
		row := store.RowOf(stored("e", "p/1", 1, map[string]any{"version": tc.version, "versionNonce": tc.nonce}))
		if row.Version != tc.wantV || row.VersionNonce != tc.wantN {
			t.Errorf("%s: version %d nonce %d, want %d and %d", tc.name, row.Version, row.VersionNonce, tc.wantV, tc.wantN)
		}
	}
}

func TestRowOfDoesNotChangeTheElement(t *testing.T) {
	s := stored("e1", "p/1", 1, map[string]any{"isDeleted": true})
	before := model.AppendJSON(nil, s.Element)
	row := store.RowOf(s)
	after := model.AppendJSON(nil, s.Element)
	if string(before) != string(after) {
		t.Errorf("RowOf changed the element")
	}
	if !row.IsDeleted {
		t.Errorf("tombstone row not deleted")
	}
	// The JSON is the row's own bytes: changing it does not reach a later RowOf.
	row.JSON[0] = 'X'
	if again := store.RowOf(s); again.JSON[0] != '{' {
		t.Errorf("RowOf shares its JSON buffer between calls")
	}
}

// TestPendingWriteShape: the write of one commit names the meeting, the seq of its last row and the
// rows (the actor builds it on its goroutine).
func TestPendingWriteShape(t *testing.T) {
	rows := []store.Row{store.RowOf(stored("a", "p/1", 5, nil)), store.RowOf(stored("b", "p/1", 6, nil))}
	w := store.PendingWrite{MeetingID: "m", Seq: rows[len(rows)-1].Seq, Rows: rows}
	if w.Seq != 6 || len(w.Rows) != 2 || w.MeetingID != "m" {
		t.Errorf("PendingWrite %+v", w)
	}
	if store.Protocol != 1 {
		t.Errorf("Protocol %d, want 1 (wb_meeting.protocol of the Node store)", store.Protocol)
	}
	if store.InsertRows != 500 {
		t.Errorf("InsertRows %d, want 500 (INSERT_ROWS of store.ts)", store.InsertRows)
	}
}
