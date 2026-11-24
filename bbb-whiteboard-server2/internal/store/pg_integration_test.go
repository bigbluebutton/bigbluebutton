//go:build integration

// The Postgres side against the environment's database (WB_TEST_PG_URL, the throwaway
// bbb_whiteboard_go_test): the migration on an empty schema and on one Node recorded, the group
// commit's upsert and last_seq, the loads of residency (shell, page with the horizon, elements), the
// loopback reads and their order, MarkEnded and PurgeEnded. The tables are dropped and recreated once
// at the start of the package run.
package store_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/store"
)

const pgURLEnv = "WB_TEST_PG_URL"

func pgURL(t testing.TB) string {
	t.Helper()
	url := os.Getenv(pgURLEnv)
	if url == "" {
		t.Skipf("%s not set", pgURLEnv)
	}
	if !strings.Contains(url, "bbb_whiteboard_go_test") {
		t.Fatalf("%s must name the throwaway database bbb_whiteboard_go_test, got %q", pgURLEnv, url)
	}
	return url
}

// direct is a plain connection for the test's own queries (never through the store).
func direct(t testing.TB) *pgx.Conn {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	conn, err := pgx.Connect(ctx, pgURL(t))
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(func() { conn.Close(context.Background()) })
	return conn
}

var (
	schemaOnce sync.Once
	schemaErr  error
)

// dropTables removes the whiteboard tables so the migration runs on an empty schema.
func dropTables(ctx context.Context, conn *pgx.Conn) error {
	_, err := conn.Exec(ctx, "DROP TABLE IF EXISTS wb_element, wb_meeting, schema_migrations CASCADE")
	return err
}

// freshSchema drops and recreates the tables once per package run through the store's own Migrate.
func freshSchema(t testing.TB) {
	t.Helper()
	url := pgURL(t)
	schemaOnce.Do(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		conn, err := pgx.Connect(ctx, url)
		if err != nil {
			schemaErr = err
			return
		}
		defer conn.Close(ctx)
		if err := dropTables(ctx, conn); err != nil {
			schemaErr = err
			return
		}
		pg, err := store.Open(ctx, url, 2)
		if err != nil {
			schemaErr = fmt.Errorf("Open: %w", err)
			return
		}
		defer pg.Close()
		schemaErr = store.Migrate(ctx, pg, store.Migrations)
	})
	if schemaErr != nil {
		t.Fatalf("fresh schema: %v", schemaErr)
	}
}

func openPG(t testing.TB) *store.PG {
	t.Helper()
	freshSchema(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	pg, err := store.Open(ctx, pgURL(t), 3)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(pg.Close)
	return pg
}

func newMeetingID(prefix string) string {
	return fmt.Sprintf("wbtest-%s-%d-%04x", prefix, time.Now().UnixNano()%1_000_000, rand.Intn(0x10000))
}

func elementRow(id, page string, seq int64, owner string, fields map[string]any) model.Stored {
	el := model.Element{
		"id": id, "type": "rectangle", "x": json.Number("0"), "y": json.Number("1.5"), "version": json.Number("1"),
		"versionNonce": json.Number("1234"), "isDeleted": false, "index": "a" + id, "updated": json.Number("1700000000000"),
		"customData": map[string]any{"bbb": map[string]any{"createdBy": owner, "pageId": page}},
	}
	for k, v := range fields {
		el[k] = v
	}
	return model.Stored{Element: el, PageID: page, Seq: seq, CreatedBy: owner, UpdatedBy: owner}
}

func flushRows(meeting string, rows ...model.Stored) []store.FlushRow {
	out := make([]store.FlushRow, 0, len(rows))
	for _, r := range rows {
		out = append(out, store.FlushRow{MeetingID: meeting, Row: store.RowOf(r)})
	}
	return out
}

func TestIntegrationMigrateFreshAndIdempotent(t *testing.T) {
	url := pgURL(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	conn := direct(t)
	// Start from nothing, by hand, so this test stands whatever ran before.
	if err := dropTables(ctx, conn); err != nil {
		t.Fatalf("drop: %v", err)
	}
	pg, err := store.Open(ctx, url, 2)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer pg.Close()
	if err := store.Migrate(ctx, pg, store.Migrations); err != nil {
		t.Fatalf("Migrate on an empty schema: %v", err)
	}
	var n int
	if err := conn.QueryRow(ctx, "SELECT count(*) FROM information_schema.tables WHERE table_schema = current_schema() AND table_name IN ('wb_meeting', 'wb_element', 'schema_migrations')").Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 3 {
		t.Errorf("%d of the 3 tables exist", n)
	}
	var versions []int
	rows, err := conn.Query(ctx, "SELECT version FROM schema_migrations ORDER BY version")
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var v int
		if err := rows.Scan(&v); err != nil {
			t.Fatal(err)
		}
		versions = append(versions, v)
	}
	rows.Close()
	if !equalInts(versions, []int{1}) {
		t.Errorf("schema_migrations %v, want [1]", versions)
	}
	applied, err := pg.Applied(ctx)
	if err != nil || !equalInts(applied, []int{1}) {
		t.Errorf("Applied %v %v", applied, err)
	}
	// A second run applies nothing and fails on nothing.
	if err := store.Migrate(ctx, pg, store.Migrations); err != nil {
		t.Fatalf("Migrate again: %v", err)
	}
	if !pg.Ping(ctx) {
		t.Errorf("Ping false")
	}
	// The index of the Node schema exists (the page load relies on it).
	var idx int
	if err := conn.QueryRow(ctx, "SELECT count(*) FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'wb_element_page_seq'").Scan(&idx); err != nil || idx != 1 {
		t.Errorf("index wb_element_page_seq: %d %v", idx, err)
	}
	// A version this binary does not know stops the start.
	if _, err := conn.Exec(ctx, "INSERT INTO schema_migrations (version) VALUES (99)"); err != nil {
		t.Fatal(err)
	}
	if err := store.Migrate(ctx, pg, store.Migrations); !errors.Is(err, store.ErrUnknownSchemaVersion) {
		t.Errorf("Migrate with version 99 recorded: %v, want ErrUnknownSchemaVersion", err)
	}
	if _, err := conn.Exec(ctx, "DELETE FROM schema_migrations WHERE version = 99"); err != nil {
		t.Fatal(err)
	}
	// Leave the schema fresh for the rest of the package.
	schemaOnce.Do(func() {})
}

// TestIntegrationMigrateOnASchemaRecordedByNode: the Node server created the tables and recorded
// version 1 with its own migrate.ts; the Go binary finds nothing to do.
func TestIntegrationMigrateOnASchemaRecordedByNode(t *testing.T) {
	url := pgURL(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	conn := direct(t)
	if err := dropTables(ctx, conn); err != nil {
		t.Fatalf("drop: %v", err)
	}
	// What migrate.ts runs, statement by statement.
	for _, sql := range []string{
		"CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
		store.Migrations[0].SQL,
		"INSERT INTO schema_migrations (version) VALUES (1)",
	} {
		if _, err := conn.Exec(ctx, sql); err != nil {
			t.Fatalf("Node schema: %v\n%s", err, sql)
		}
	}
	pg, err := store.Open(ctx, url, 2)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer pg.Close()
	if err := store.Migrate(ctx, pg, store.Migrations); err != nil {
		t.Fatalf("Migrate on the Node schema: %v", err)
	}
	var n int
	if err := conn.QueryRow(ctx, "SELECT count(*) FROM schema_migrations").Scan(&n); err != nil || n != 1 {
		t.Errorf("schema_migrations has %d rows (%v), want 1", n, err)
	}
	schemaOnce.Do(func() {})
}

func TestIntegrationFlushAndReload(t *testing.T) {
	pg := openPG(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	meeting := newMeetingID("flush")
	if err := pg.EnsureMeeting(ctx, meeting); err != nil {
		t.Fatalf("EnsureMeeting: %v", err)
	}
	// A meeting with no rows loads empty with last_seq 0.
	rows, lastSeq, err := pg.LoadMeeting(ctx, meeting)
	if err != nil || len(rows) != 0 || lastSeq != 0 {
		t.Fatalf("LoadMeeting of an empty meeting: %d rows, last_seq %d, %v", len(rows), lastSeq, err)
	}
	if _, _, err := pg.LoadMeeting(ctx, "wbtest-never-created"); err != nil {
		t.Errorf("LoadMeeting of an unknown meeting: %v, want no error and last_seq 0", err)
	}

	// The flusher over the real executor: Write, then WhenPersisted through the tracker.
	tr := store.NewTracker()
	tr.SetPersisted(meeting, 0)
	f := store.NewFlusher(pg, tr, store.FlusherConfig{FlushInterval: 20 * time.Millisecond, FlushMaxRows: 500, RetryDelay: 200 * time.Millisecond, MaxQueuedRows: 50000}, clock.Real{})
	lis := &fakeListener{tracker: tr}
	f.SetListener(lis)
	runCtx, stop := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- f.Run(runCtx) }()
	defer func() {
		stop()
		<-done
	}()
	e1 := elementRow("e1", "pres-1/1", 1, "writer", nil)
	e2 := elementRow("e2", "pres-1/1", 2, "writer", map[string]any{"text": "héllo   \"q\""})
	e3 := elementRow("e3", "pres-1/2", 3, "presenter", nil)
	if err := f.Write(store.PendingWrite{MeetingID: meeting, Seq: 3, Rows: []store.Row{store.RowOf(e1), store.RowOf(e2), store.RowOf(e3)}}); err != nil {
		t.Fatalf("Write: %v", err)
	}
	if err := tr.WhenPersisted(ctx, meeting, 3); err != nil {
		t.Fatalf("WhenPersisted(3): %v", err)
	}
	if seq, _ := tr.PersistedSeq(meeting); seq != 3 {
		t.Errorf("PersistedSeq %d, want 3", seq)
	}
	// A second write updates e1 (the upsert) and adds e4.
	e1b := elementRow("e1", "pres-1/1", 4, "writer", map[string]any{"version": json.Number("2"), "x": json.Number("10")})
	e1b.UpdatedBy = "presenter"
	e4 := elementRow("e4", "pres-1/1", 5, "writer", map[string]any{"isDeleted": true})
	if err := f.Write(store.PendingWrite{MeetingID: meeting, Seq: 5, Rows: []store.Row{store.RowOf(e1b), store.RowOf(e4)}}); err != nil {
		t.Fatalf("Write: %v", err)
	}
	if err := tr.WhenPersisted(ctx, meeting, 5); err != nil {
		t.Fatalf("WhenPersisted(5): %v", err)
	}
	ev := lis.events()
	if len(ev) < 2 || ev[len(ev)-1].seq != 5 {
		t.Errorf("Persisted events %v", ev)
	}
	if len(lis.failures()) != 0 {
		t.Errorf("StorageFailed %v", lis.failures())
	}

	// Reload: every row in seq order, last_seq 5, elements as client JSON (numbers as json.Number).
	rows, lastSeq, err = pg.LoadMeeting(ctx, meeting)
	if err != nil {
		t.Fatalf("LoadMeeting: %v", err)
	}
	if lastSeq != 5 {
		t.Errorf("last_seq %d, want 5", lastSeq)
	}
	got := make([]string, 0, len(rows))
	for _, r := range rows {
		got = append(got, fmt.Sprintf("%s@%d/%s", r.Element["id"], r.Seq, r.PageID))
	}
	if want := "e2@2/pres-1/1,e3@3/pres-1/2,e1@4/pres-1/1,e4@5/pres-1/1"; strings.Join(got, ",") != want {
		t.Errorf("rows %s\nwant %s", strings.Join(got, ","), want)
	}
	for _, r := range rows {
		id := r.Element["id"].(string)
		var want model.Stored
		switch id {
		case "e1":
			want = e1b
		case "e2":
			want = e2
		case "e3":
			want = e3
		case "e4":
			want = e4
		}
		if w, g := string(model.AppendJSON(nil, want.Element)), string(model.AppendJSON(nil, r.Element)); w != g {
			t.Errorf("%s element\n got %s\nwant %s", id, g, w)
		}
		if r.CreatedBy != want.CreatedBy || r.UpdatedBy != want.UpdatedBy {
			t.Errorf("%s by %s/%s, want %s/%s", id, r.CreatedBy, r.UpdatedBy, want.CreatedBy, want.UpdatedBy)
		}
		if _, isNumber := r.Element["x"].(json.Number); !isNumber {
			t.Errorf("%s: numbers decode as json.Number, got %T", id, r.Element["x"])
		}
	}
	// The columns of the upsert.
	conn := direct(t)
	var version, nonce int
	var deleted bool
	var updatedBy string
	if err := conn.QueryRow(ctx, "SELECT version, version_nonce, is_deleted, updated_by FROM wb_element WHERE meeting_id = $1 AND element_id = 'e1'", meeting).Scan(&version, &nonce, &deleted, &updatedBy); err != nil {
		t.Fatal(err)
	}
	if version != 2 || nonce != 1234 || deleted || updatedBy != "presenter" {
		t.Errorf("e1 columns: version %d nonce %d deleted %v updated_by %s", version, nonce, deleted, updatedBy)
	}
	var count int
	if err := conn.QueryRow(ctx, "SELECT count(*) FROM wb_element WHERE meeting_id = $1", meeting).Scan(&count); err != nil || count != 4 {
		t.Errorf("%d rows (%v), want 4 (e1 upserted, not duplicated)", count, err)
	}
	// last_seq is GREATEST: a flush with a lower seq does not lower it.
	if err := pg.Flush(ctx, flushRows(meeting, elementRow("e5", "pres-1/1", 2, "writer", nil)), []store.MeetingSeq{{MeetingID: meeting, Seq: 2}}); err != nil {
		t.Fatalf("Flush: %v", err)
	}
	if _, lastSeq, _ = pg.LoadMeeting(ctx, meeting); lastSeq != 5 {
		t.Errorf("last_seq %d after a lower flush, want 5", lastSeq)
	}
	// EnsureMeeting on an existing meeting keeps its rows and clears ended_at.
	if err := pg.MarkEnded(ctx, meeting); err != nil {
		t.Fatalf("MarkEnded: %v", err)
	}
	if err := pg.EnsureMeeting(ctx, meeting); err != nil {
		t.Fatalf("EnsureMeeting again: %v", err)
	}
	var ended *time.Time
	if err := conn.QueryRow(ctx, "SELECT ended_at FROM wb_meeting WHERE meeting_id = $1", meeting).Scan(&ended); err != nil {
		t.Fatal(err)
	}
	if ended != nil {
		t.Errorf("ended_at %v after EnsureMeeting, want NULL", ended)
	}
	if _, lastSeq, _ = pg.LoadMeeting(ctx, meeting); lastSeq != 5 {
		t.Errorf("last_seq %d after EnsureMeeting, want 5", lastSeq)
	}
}

func TestIntegrationFlushIsOneTransaction(t *testing.T) {
	pg := openPG(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	meeting := newMeetingID("tx")
	if err := pg.EnsureMeeting(ctx, meeting); err != nil {
		t.Fatal(err)
	}
	// A row that violates the schema (created_by over 50 chars) fails the whole flush: nothing of it lands.
	long := strings.Repeat("u", 60)
	bad := elementRow("bad", "pres-1/1", 2, long, nil)
	rows := flushRows(meeting, elementRow("good", "pres-1/1", 1, "writer", nil), bad)
	if err := pg.Flush(ctx, rows, []store.MeetingSeq{{MeetingID: meeting, Seq: 2}}); err == nil {
		t.Fatalf("Flush with a bad row succeeded")
	}
	loaded, lastSeq, err := pg.LoadMeeting(ctx, meeting)
	if err != nil {
		t.Fatal(err)
	}
	if len(loaded) != 0 || lastSeq != 0 {
		t.Errorf("a failed flush left %d rows and last_seq %d (rolled back: want 0 and 0)", len(loaded), lastSeq)
	}
	// More rows than one INSERT statement holds go in one transaction too.
	many := make([]model.Stored, 0, store.InsertRows+7)
	for i := 0; i < store.InsertRows+7; i++ {
		many = append(many, elementRow(fmt.Sprintf("m%d", i), "pres-1/1", int64(i+1), "writer", nil))
	}
	if err := pg.Flush(ctx, flushRows(meeting, many...), []store.MeetingSeq{{MeetingID: meeting, Seq: int64(len(many))}}); err != nil {
		t.Fatalf("Flush of %d rows: %v", len(many), err)
	}
	loaded, lastSeq, err = pg.LoadMeeting(ctx, meeting)
	if err != nil || len(loaded) != len(many) || lastSeq != int64(len(many)) {
		t.Errorf("after the large flush: %d rows, last_seq %d, %v", len(loaded), lastSeq, err)
	}
	for i, r := range loaded {
		if r.Seq != int64(i+1) {
			t.Errorf("row %d at seq %d: not in seq order", i, r.Seq)
			break
		}
	}
	// A flush with no rows but a seq moves last_seq (an ack-only commit never does this; harmless).
	if err := pg.Flush(ctx, nil, nil); err != nil {
		t.Errorf("an empty Flush: %v", err)
	}
	// A cancelled context fails the flush and commits nothing.
	gone, gcancel := context.WithCancel(context.Background())
	gcancel()
	if err := pg.Flush(gone, flushRows(meeting, elementRow("late", "pres-1/1", 999, "writer", nil)), []store.MeetingSeq{{MeetingID: meeting, Seq: 999}}); err == nil {
		t.Errorf("Flush with a cancelled context succeeded")
	}
	if _, lastSeq, _ = pg.LoadMeeting(ctx, meeting); lastSeq == 999 {
		t.Errorf("a cancelled flush committed")
	}
}

func TestIntegrationResidencyLoads(t *testing.T) {
	pg := openPG(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	conn := direct(t)
	meeting := newMeetingID("res")
	if err := pg.EnsureMeeting(ctx, meeting); err != nil {
		t.Fatal(err)
	}
	// Page 1: a live element, an old tombstone, a recent tombstone. Page 2: two live. Page 3: one old tombstone.
	rows := []model.Stored{
		elementRow("l1", "pres-1/1", 1, "writer", nil),
		elementRow("t1", "pres-1/1", 2, "writer", map[string]any{"isDeleted": true, "version": json.Number("3")}),
		elementRow("t2", "pres-1/1", 3, "writer", map[string]any{"isDeleted": true}),
		elementRow("b1", "pres-1/2", 4, "presenter", nil),
		elementRow("b2", "pres-1/2", 5, "writer", nil),
		elementRow("t3", "pres-1/3", 6, "writer", map[string]any{"isDeleted": true}),
	}
	if err := pg.Flush(ctx, flushRows(meeting, rows...), []store.MeetingSeq{{MeetingID: meeting, Seq: 6}}); err != nil {
		t.Fatalf("Flush: %v", err)
	}
	if _, err := conn.Exec(ctx, "UPDATE wb_element SET updated_at = now() - interval '2 hours' WHERE meeting_id = $1 AND element_id IN ('t1', 't3')", meeting); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.Exec(ctx, "UPDATE wb_element SET updated_at = now() - interval '1 minute' WHERE meeting_id = $1 AND element_id = 't2'", meeting); err != nil {
		t.Fatal(err)
	}

	// The shell: last_seq and the directory of every row, tombstones included, no bodies.
	shell, err := pg.LoadShell(ctx, meeting)
	if err != nil {
		t.Fatalf("LoadShell: %v", err)
	}
	if shell.LastSeq != 6 {
		t.Errorf("shell last_seq %d, want 6", shell.LastSeq)
	}
	wantDir := map[string]string{"l1": "pres-1/1", "t1": "pres-1/1", "t2": "pres-1/1", "b1": "pres-1/2", "b2": "pres-1/2", "t3": "pres-1/3"}
	if len(shell.Directory) != len(wantDir) {
		t.Errorf("directory has %d entries, want %d: %v", len(shell.Directory), len(wantDir), shell.Directory)
	}
	for id, page := range wantDir {
		if shell.Directory[id] != page {
			t.Errorf("directory[%s] = %q, want %q", id, shell.Directory[id], page)
		}
	}
	// An unknown meeting: an empty shell, no error.
	empty, err := pg.LoadShell(ctx, "wbtest-never-created")
	if err != nil || empty.LastSeq != 0 || len(empty.Directory) != 0 {
		t.Errorf("LoadShell of an unknown meeting: %+v %v", empty, err)
	}

	// The page with a 1 h horizon: the old tombstone is skipped and its seq is the horizon.
	load, err := pg.LoadPage(ctx, meeting, "pres-1/1", time.Hour)
	if err != nil {
		t.Fatalf("LoadPage: %v", err)
	}
	ids := func(list []model.Stored) string {
		out := make([]string, 0, len(list))
		for _, s := range list {
			out = append(out, fmt.Sprintf("%s@%d", s.Element["id"], s.Seq))
		}
		return strings.Join(out, ",")
	}
	if got := ids(load.Rows); got != "l1@1,t2@3" {
		t.Errorf("LoadPage(1 h) rows %s, want l1@1,t2@3", got)
	}
	if load.CompactedBelowSeq != 2 {
		t.Errorf("CompactedBelowSeq %d, want 2 (the skipped tombstone)", load.CompactedBelowSeq)
	}
	for _, s := range load.Rows {
		if s.PageID != "pres-1/1" || s.CreatedBy != "writer" {
			t.Errorf("row %s: page %s by %s", s.Element["id"], s.PageID, s.CreatedBy)
		}
		if _, isNumber := s.Element["x"].(json.Number); !isNumber {
			t.Errorf("numbers decode as json.Number, got %T", s.Element["x"])
		}
	}
	// With a 3 h horizon the old tombstone is in and nothing was skipped.
	load, err = pg.LoadPage(ctx, meeting, "pres-1/1", 3*time.Hour)
	if err != nil {
		t.Fatalf("LoadPage: %v", err)
	}
	if got := ids(load.Rows); got != "l1@1,t1@2,t2@3" || load.CompactedBelowSeq != 0 {
		t.Errorf("LoadPage(3 h) rows %s horizon %d", got, load.CompactedBelowSeq)
	}
	// A zero horizon keeps only the live elements; a page of tombstones only is empty with its horizon.
	load, err = pg.LoadPage(ctx, meeting, "pres-1/1", 0)
	if err != nil || ids(load.Rows) != "l1@1" || load.CompactedBelowSeq != 3 {
		t.Errorf("LoadPage(0) rows %s horizon %d %v", ids(load.Rows), load.CompactedBelowSeq, err)
	}
	load, err = pg.LoadPage(ctx, meeting, "pres-1/3", time.Hour)
	if err != nil || len(load.Rows) != 0 || load.CompactedBelowSeq != 6 {
		t.Errorf("LoadPage of page 3: %d rows horizon %d %v", len(load.Rows), load.CompactedBelowSeq, err)
	}
	// A page with nothing: empty, horizon 0.
	load, err = pg.LoadPage(ctx, meeting, "pres-9/9", time.Hour)
	if err != nil || len(load.Rows) != 0 || load.CompactedBelowSeq != 0 {
		t.Errorf("LoadPage of an unknown page: %d rows horizon %d %v", len(load.Rows), load.CompactedBelowSeq, err)
	}
	// Page 2 in seq order whoever wrote it.
	load, err = pg.LoadPage(ctx, meeting, "pres-1/2", time.Hour)
	if err != nil || ids(load.Rows) != "b1@4,b2@5" {
		t.Errorf("LoadPage of page 2: %s %v", ids(load.Rows), err)
	}

	// LoadElements: the rows of ids whatever their page; unknown ids are absent; no ids, no rows.
	got, err := pg.LoadElements(ctx, meeting, []string{"t1", "b2", "nope", "t3"})
	if err != nil {
		t.Fatalf("LoadElements: %v", err)
	}
	byID := map[string]model.Stored{}
	for _, s := range got {
		byID[s.Element["id"].(string)] = s
	}
	if len(got) != 3 || byID["t1"].PageID != "pres-1/1" || byID["b2"].PageID != "pres-1/2" || byID["t3"].PageID != "pres-1/3" {
		t.Errorf("LoadElements %s", ids(got))
	}
	if byID["t1"].Seq != 2 || byID["t1"].Element["isDeleted"] != true || byID["t1"].Element["version"] != json.Number("3") {
		t.Errorf("t1 row %+v", byID["t1"])
	}
	if none, err := pg.LoadElements(ctx, meeting, nil); err != nil || len(none) != 0 {
		t.Errorf("LoadElements of no ids: %d %v", len(none), err)
	}
	if none, err := pg.LoadElements(ctx, "wbtest-other", []string{"t1"}); err != nil || len(none) != 0 {
		t.Errorf("LoadElements of another meeting: %d %v", len(none), err)
	}

	// Loopback reads: live elements only, in seq order; the meeting's pages ordered by page_id then seq.
	page, err := pg.PageElements(ctx, meeting, "pres-1/1")
	if err != nil || len(page) != 1 {
		t.Fatalf("PageElements: %d %v", len(page), err)
	}
	var el map[string]any
	if err := json.Unmarshal(page[0], &el); err != nil || el["id"] != "l1" {
		t.Errorf("PageElements[0] %s %v", page[0], err)
	}
	all, err := pg.MeetingElements(ctx, meeting)
	if err != nil {
		t.Fatalf("MeetingElements: %v", err)
	}
	pages := make([]string, 0, len(all))
	for _, p := range all {
		idsOf := make([]string, 0, len(p.Elements))
		for _, raw := range p.Elements {
			var e map[string]any
			if err := json.Unmarshal(raw, &e); err != nil {
				t.Fatal(err)
			}
			idsOf = append(idsOf, e["id"].(string))
		}
		pages = append(pages, p.PageID+"="+strings.Join(idsOf, "+"))
	}
	if got := strings.Join(pages, " "); got != "pres-1/1=l1 pres-1/2=b1+b2" {
		t.Errorf("MeetingElements %s, want pres-1/1=l1 pres-1/2=b1+b2 (page 3 has no live element)", got)
	}
	if none, err := pg.PageElements(ctx, meeting, "pres-1/3"); err != nil || len(none) != 0 {
		t.Errorf("PageElements of a page of tombstones: %d %v", len(none), err)
	}
	if none, err := pg.MeetingElements(ctx, "wbtest-never-created"); err != nil || len(none) != 0 {
		t.Errorf("MeetingElements of an unknown meeting: %d %v", len(none), err)
	}
}

func TestIntegrationMarkEndedAndPurge(t *testing.T) {
	pg := openPG(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	conn := direct(t)
	ended := newMeetingID("ended")
	live := newMeetingID("live")
	for _, m := range []string{ended, live} {
		if err := pg.EnsureMeeting(ctx, m); err != nil {
			t.Fatal(err)
		}
		if err := pg.Flush(ctx, flushRows(m, elementRow("e", "pres-1/1", 1, "writer", nil)), []store.MeetingSeq{{MeetingID: m, Seq: 1}}); err != nil {
			t.Fatal(err)
		}
	}
	if err := pg.MarkEnded(ctx, ended); err != nil {
		t.Fatalf("MarkEnded: %v", err)
	}
	var first *time.Time
	if err := conn.QueryRow(ctx, "SELECT ended_at FROM wb_meeting WHERE meeting_id = $1", ended).Scan(&first); err != nil || first == nil {
		t.Fatalf("ended_at after MarkEnded: %v %v", first, err)
	}
	// A second MarkEnded keeps the first time.
	time.Sleep(20 * time.Millisecond)
	if err := pg.MarkEnded(ctx, ended); err != nil {
		t.Fatal(err)
	}
	var second *time.Time
	if err := conn.QueryRow(ctx, "SELECT ended_at FROM wb_meeting WHERE meeting_id = $1", ended).Scan(&second); err != nil || second == nil || !second.Equal(*first) {
		t.Errorf("ended_at changed by a second MarkEnded: %v then %v", first, second)
	}
	if err := pg.MarkEnded(ctx, "wbtest-never-created"); err != nil {
		t.Errorf("MarkEnded of an unknown meeting: %v", err)
	}
	// Not old enough: nothing purged (this meeting ended just now; others may be older, so count ours).
	if _, err := pg.PurgeEnded(ctx, time.Hour); err != nil {
		t.Fatalf("PurgeEnded(1h): %v", err)
	}
	var n int
	if err := conn.QueryRow(ctx, "SELECT count(*) FROM wb_meeting WHERE meeting_id = $1", ended).Scan(&n); err != nil || n != 1 {
		t.Errorf("the meeting ended a moment ago was purged with after = 1 h")
	}
	// Old enough: the meeting and its rows (ON DELETE CASCADE) go; the live meeting stays.
	if _, err := conn.Exec(ctx, "UPDATE wb_meeting SET ended_at = now() - interval '2 hours' WHERE meeting_id = $1", ended); err != nil {
		t.Fatal(err)
	}
	purged, err := pg.PurgeEnded(ctx, time.Hour)
	if err != nil {
		t.Fatalf("PurgeEnded: %v", err)
	}
	if purged < 1 {
		t.Errorf("PurgeEnded returned %d, want at least 1", purged)
	}
	if err := conn.QueryRow(ctx, "SELECT count(*) FROM wb_meeting WHERE meeting_id = $1", ended).Scan(&n); err != nil || n != 0 {
		t.Errorf("the ended meeting is still there")
	}
	if err := conn.QueryRow(ctx, "SELECT count(*) FROM wb_element WHERE meeting_id = $1", ended).Scan(&n); err != nil || n != 0 {
		t.Errorf("the ended meeting's rows are still there")
	}
	if err := conn.QueryRow(ctx, "SELECT count(*) FROM wb_element WHERE meeting_id = $1", live).Scan(&n); err != nil || n != 1 {
		t.Errorf("the live meeting lost its rows")
	}
}

// TestIntegrationStoreSatisfiesTheMeetingInterface: the production triple is what the actors use.
func TestIntegrationStoreSatisfiesTheMeetingInterface(t *testing.T) {
	pg := openPG(t)
	tr := store.NewTracker()
	f := store.NewFlusher(pg, tr, store.FlusherConfig{FlushInterval: 20 * time.Millisecond, FlushMaxRows: 500, RetryDelay: time.Second, MaxQueuedRows: 50000}, clock.Real{})
	s := store.Store{PG: pg, Flusher: f, Tracker: tr}
	var _ interface {
		EnsureMeeting(ctx context.Context, meetingID string) error
		LoadShell(ctx context.Context, meetingID string) (model.Shell, error)
		Write(w store.PendingWrite) error
		Overloaded() bool
		SetPersisted(meetingID string, seq int64)
		PersistedSeq(meetingID string) (int64, bool)
		WhenPersisted(ctx context.Context, meetingID string, seq int64) error
		Forget(meetingID string)
	} = s
	if s.Overloaded() {
		t.Errorf("Overloaded with nothing queued")
	}
}
