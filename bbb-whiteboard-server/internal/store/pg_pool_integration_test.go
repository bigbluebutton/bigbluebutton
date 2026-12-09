//go:build integration

// The connections of PG (spec B 6.3: one connection for the flusher, the others for reads): a flush
// does not wait for reads that hold every read connection, and the flush prepares no statement per
// row count (each chunk size is its own SQL text).
package store

import (
	"context"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func internalPG(t *testing.T, poolSize int) *PG {
	t.Helper()
	url := os.Getenv("WB_TEST_PG_URL")
	if url == "" {
		t.Skip("WB_TEST_PG_URL not set")
	}
	if !strings.Contains(url, "bbb_whiteboard_go_test") {
		t.Fatalf("WB_TEST_PG_URL must name the throwaway database bbb_whiteboard_go_test, got %q", url)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	p, err := Open(ctx, url, poolSize)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(p.Close)
	if err := Migrate(ctx, p, Migrations); err != nil {
		t.Fatalf("Migrate: %v", err)
	}
	return p
}

func internalRows(meeting string, n int) []FlushRow {
	out := make([]FlushRow, 0, n)
	for i := 0; i < n; i++ {
		id := fmt.Sprintf("e%d", i)
		out = append(out, FlushRow{MeetingID: meeting, Row: Row{
			ElementID: id, PageID: "pres-1/1", Seq: int64(i + 1), Version: 1, VersionNonce: 7,
			CreatedBy: "writer", UpdatedBy: "writer", JSON: []byte(`{"id":"` + id + `","version":1}`),
		}})
	}
	return out
}

func TestIntegrationFlushHasItsOwnConnection(t *testing.T) {
	p := internalPG(t, 3)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	meeting := fmt.Sprintf("pool-%d", time.Now().UnixNano())
	if err := p.EnsureMeeting(ctx, meeting); err != nil {
		t.Fatal(err)
	}
	// Reads hold every connection the read pool has (a reconnect storm, a slow export).
	var held []*pgxpool.Conn
	for range p.pool.Stat().MaxConns() {
		c, err := p.pool.Acquire(ctx)
		if err != nil {
			t.Fatal(err)
		}
		held = append(held, c)
	}
	defer func() {
		for _, c := range held {
			c.Release()
		}
	}()
	fctx, fcancel := context.WithTimeout(ctx, 3*time.Second)
	defer fcancel()
	if err := p.Flush(fctx, internalRows(meeting, 2), []MeetingSeq{{MeetingID: meeting, Seq: 2}}); err != nil {
		t.Fatalf("Flush with every read connection taken: %v", err)
	}
}

func TestIntegrationFlushPreparesNoStatementPerRowCount(t *testing.T) {
	p := internalPG(t, 3)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	meeting := fmt.Sprintf("prep-%d", time.Now().UnixNano())
	if err := p.EnsureMeeting(ctx, meeting); err != nil {
		t.Fatal(err)
	}
	for n := 1; n <= 5; n++ {
		if err := p.Flush(ctx, internalRows(meeting, n), []MeetingSeq{{MeetingID: meeting, Seq: int64(n)}}); err != nil {
			t.Fatalf("Flush of %d rows: %v", n, err)
		}
	}
	var prepared int
	if err := p.flush.QueryRow(ctx, "SELECT count(*) FROM pg_prepared_statements").Scan(&prepared); err != nil {
		t.Fatal(err)
	}
	if prepared != 0 {
		t.Errorf("the flush connection holds %d prepared statements, want 0", prepared)
	}
	var lastSeq int64
	if err := p.pool.QueryRow(ctx, "SELECT last_seq FROM wb_meeting WHERE meeting_id = $1", meeting).Scan(&lastSeq); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := p.pool.QueryRow(ctx, "SELECT count(*) FROM wb_element WHERE meeting_id = $1", meeting).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if lastSeq != 5 || count != 5 {
		t.Errorf("last_seq %d, %d rows; want 5 and 5", lastSeq, count)
	}
}
