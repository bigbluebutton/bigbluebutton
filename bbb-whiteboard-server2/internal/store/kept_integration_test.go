//go:build integration

package store_test

import (
	"bytes"
	"context"
	"encoding/json"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/store"
)

// TestIntegrationLoadedRowsKeepTheirText: every load (LoadMeeting, LoadPage, LoadElements) hands the
// meeting rows that already hold their element text, built on the loading goroutine, equal to the
// JSON column the flush wrote (the jsonb text itself is not used: Postgres reorders and spaces it).
func TestIntegrationLoadedRowsKeepTheirText(t *testing.T) {
	pg := openPG(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	meeting := newMeetingID("kept")
	if err := pg.EnsureMeeting(ctx, meeting); err != nil {
		t.Fatalf("EnsureMeeting: %v", err)
	}
	e1 := elementRow("e1", "pres-1/1", 1, "writer", map[string]any{"x": json.Number("12.50"), "points": []any{[]any{json.Number("0.1"), json.Number("1e2")}}})
	e2 := elementRow("e2", "pres-1/1", 2, "writer", map[string]any{"text": "héllo   \"q\" <b>"})
	written := map[string][]byte{}
	for _, s := range []model.Stored{e1, e2} {
		written[s.Element["id"].(string)] = store.RowOf(s).JSON
	}
	if err := pg.Flush(ctx, flushRows(meeting, e1, e2), []store.MeetingSeq{{MeetingID: meeting, Seq: 2}}); err != nil {
		t.Fatalf("Flush: %v", err)
	}
	check := func(who string, rows []model.Stored) {
		t.Helper()
		if len(rows) != 2 {
			t.Fatalf("%s: %d rows, want 2", who, len(rows))
		}
		for _, r := range rows {
			id := r.Element["id"].(string)
			before := model.JSONBuilds()
			got := r.JSON()
			if n := model.JSONBuilds() - before; n != 0 {
				t.Errorf("%s %s: reading the text built it, want it built at load", who, id)
			}
			if !bytes.Equal(got, written[id]) {
				t.Errorf("%s %s: text\n%s\nwant the flushed\n%s", who, id, got, written[id])
			}
		}
	}
	rows, _, err := pg.LoadMeeting(ctx, meeting)
	if err != nil {
		t.Fatal(err)
	}
	check("LoadMeeting", rows)
	load, err := pg.LoadPage(ctx, meeting, "pres-1/1", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	check("LoadPage", load.Rows)
	rows, err = pg.LoadElements(ctx, meeting, []string{"e1", "e2"})
	if err != nil {
		t.Fatal(err)
	}
	check("LoadElements", rows)
}
