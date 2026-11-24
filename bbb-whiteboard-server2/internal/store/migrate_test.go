// The migration runner against a fake database (src/db/migrate.ts plus the refusal of B2B3-SPEC 2
// item 1): the table first, every version not recorded applied in version order, nothing applied when
// the table records a version this binary does not know, the first failure stops the run.
package store_test

import (
	"context"
	"errors"
	"os"
	"regexp"
	"strings"
	"sync"
	"testing"

	"bbb-whiteboard-server2/internal/store"
)

// fakeMigrationDB records what Migrate asks of it.
type fakeMigrationDB struct {
	mu          sync.Mutex
	applied     []int
	ensureCalls int
	appliedCall int
	applies     []int
	ensureErr   error
	appliedErr  error
	applyErr    map[int]error
	ctxSeen     []context.Context
}

func (f *fakeMigrationDB) EnsureTable(ctx context.Context) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.ensureCalls++
	f.ctxSeen = append(f.ctxSeen, ctx)
	if f.appliedCall > 0 || len(f.applies) > 0 {
		return errors.New("EnsureTable after Applied or Apply")
	}
	return f.ensureErr
}

func (f *fakeMigrationDB) Applied(ctx context.Context) ([]int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.appliedCall++
	if f.ensureCalls == 0 {
		return nil, errors.New("Applied before EnsureTable")
	}
	if f.appliedErr != nil {
		return nil, f.appliedErr
	}
	return append([]int(nil), f.applied...), nil
}

func (f *fakeMigrationDB) Apply(ctx context.Context, m store.Migration) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.appliedCall == 0 {
		return errors.New("Apply before Applied")
	}
	if err := f.applyErr[m.Version]; err != nil {
		return err
	}
	f.applies = append(f.applies, m.Version)
	f.applied = append(f.applied, m.Version)
	return nil
}

func migrations(versions ...int) []store.Migration {
	out := make([]store.Migration, 0, len(versions))
	for _, v := range versions {
		out = append(out, store.Migration{Version: v, SQL: "-- v" + string(rune('0'+v))})
	}
	return out
}

func TestMigrateAppliesEverythingOnAnEmptySchema(t *testing.T) {
	db := &fakeMigrationDB{}
	if err := store.Migrate(context.Background(), db, migrations(1, 2, 3)); err != nil {
		t.Fatalf("Migrate: %v", err)
	}
	if db.ensureCalls != 1 {
		t.Errorf("EnsureTable called %d times, want 1", db.ensureCalls)
	}
	if got, want := db.applies, []int{1, 2, 3}; !equalInts(got, want) {
		t.Errorf("applied %v, want %v", got, want)
	}
}

func TestMigrateSkipsRecordedVersions(t *testing.T) {
	db := &fakeMigrationDB{applied: []int{1}}
	if err := store.Migrate(context.Background(), db, migrations(1, 2, 3)); err != nil {
		t.Fatalf("Migrate: %v", err)
	}
	if got, want := db.applies, []int{2, 3}; !equalInts(got, want) {
		t.Errorf("applied %v, want %v", got, want)
	}
	// Everything recorded: nothing applied, no error (a restart).
	db = &fakeMigrationDB{applied: []int{1, 2, 3}}
	if err := store.Migrate(context.Background(), db, migrations(1, 2, 3)); err != nil {
		t.Fatalf("Migrate on a complete schema: %v", err)
	}
	if len(db.applies) != 0 {
		t.Errorf("applied %v on a complete schema", db.applies)
	}
	if db.ensureCalls != 1 {
		t.Errorf("EnsureTable called %d times, want 1 (CREATE TABLE IF NOT EXISTS is always run)", db.ensureCalls)
	}
	// Recorded out of order (the table has no order): still only the missing ones.
	db = &fakeMigrationDB{applied: []int{3, 1}}
	if err := store.Migrate(context.Background(), db, migrations(1, 2, 3)); err != nil {
		t.Fatalf("Migrate: %v", err)
	}
	if got, want := db.applies, []int{2}; !equalInts(got, want) {
		t.Errorf("applied %v, want %v", got, want)
	}
}

func TestMigrateAppliesInVersionOrder(t *testing.T) {
	db := &fakeMigrationDB{}
	list := []store.Migration{{Version: 3, SQL: "c"}, {Version: 1, SQL: "a"}, {Version: 2, SQL: "b"}}
	if err := store.Migrate(context.Background(), db, list); err != nil {
		t.Fatalf("Migrate: %v", err)
	}
	if got, want := db.applies, []int{1, 2, 3}; !equalInts(got, want) {
		t.Errorf("applied %v, want %v (version order, whatever the list order)", got, want)
	}
}

func TestMigrateRefusesAnUnknownRecordedVersionBeforeApplyingAnything(t *testing.T) {
	db := &fakeMigrationDB{applied: []int{1, 7}}
	err := store.Migrate(context.Background(), db, migrations(1, 2))
	if !errors.Is(err, store.ErrUnknownSchemaVersion) {
		t.Fatalf("Migrate: %v, want ErrUnknownSchemaVersion", err)
	}
	if !strings.Contains(err.Error(), "7") {
		t.Errorf("the error does not name the version: %v", err)
	}
	if len(db.applies) != 0 {
		t.Errorf("applied %v although the schema is newer than this binary", db.applies)
	}
	// A known version above the unknown one changes nothing: still refused, still nothing applied.
	db = &fakeMigrationDB{applied: []int{5}}
	if err := store.Migrate(context.Background(), db, migrations(1, 2, 3)); !errors.Is(err, store.ErrUnknownSchemaVersion) {
		t.Errorf("Migrate: %v, want ErrUnknownSchemaVersion", err)
	}
	if len(db.applies) != 0 {
		t.Errorf("applied %v", db.applies)
	}
}

func TestMigrateStopsAtTheFirstFailure(t *testing.T) {
	boom := errors.New("relation already exists")
	db := &fakeMigrationDB{applyErr: map[int]error{2: boom}}
	err := store.Migrate(context.Background(), db, migrations(1, 2, 3))
	if !errors.Is(err, boom) {
		t.Fatalf("Migrate: %v, want the Apply error", err)
	}
	if got, want := db.applies, []int{1}; !equalInts(got, want) {
		t.Errorf("applied %v, want %v (2 failed and 3 was not tried)", got, want)
	}
	// A run after the fix (a new start on the same database) applies what is left.
	db = &fakeMigrationDB{applied: db.applied}
	if err := store.Migrate(context.Background(), db, migrations(1, 2, 3)); err != nil {
		t.Fatalf("Migrate after the fix: %v", err)
	}
	if got, want := db.applies, []int{2, 3}; !equalInts(got, want) {
		t.Errorf("applied %v, want %v", got, want)
	}
}

func TestMigrateReturnsTableAndListErrors(t *testing.T) {
	boom := errors.New("connection refused")
	db := &fakeMigrationDB{ensureErr: boom}
	if err := store.Migrate(context.Background(), db, migrations(1)); !errors.Is(err, boom) {
		t.Errorf("EnsureTable error: %v, want %v", err, boom)
	}
	if db.appliedCall != 0 || len(db.applies) != 0 {
		t.Errorf("Applied or Apply ran after EnsureTable failed")
	}
	db = &fakeMigrationDB{appliedErr: boom}
	if err := store.Migrate(context.Background(), db, migrations(1)); !errors.Is(err, boom) {
		t.Errorf("Applied error: %v, want %v", err, boom)
	}
	if len(db.applies) != 0 {
		t.Errorf("Apply ran after Applied failed")
	}
}

func TestMigrateWithNoMigrationsOnlyEnsuresTheTable(t *testing.T) {
	db := &fakeMigrationDB{}
	if err := store.Migrate(context.Background(), db, nil); err != nil {
		t.Fatalf("Migrate: %v", err)
	}
	if db.ensureCalls != 1 || len(db.applies) != 0 {
		t.Errorf("ensure %d applies %v", db.ensureCalls, db.applies)
	}
	// With nothing known, any recorded version is unknown.
	db = &fakeMigrationDB{applied: []int{1}}
	if err := store.Migrate(context.Background(), db, nil); !errors.Is(err, store.ErrUnknownSchemaVersion) {
		t.Errorf("Migrate: %v, want ErrUnknownSchemaVersion", err)
	}
}

// TestMigrationsAreTheNodeSchema: the one migration, version 1, is the SQL of src/db/migrations.ts
// (whitespace aside), so both servers build and recognize the same schema.
func TestMigrationsAreTheNodeSchema(t *testing.T) {
	if len(store.Migrations) != 1 || store.Migrations[0].Version != 1 {
		t.Fatalf("Migrations = %d entries, first version %d; want one, version 1", len(store.Migrations), store.Migrations[0].Version)
	}
	sql := store.Migrations[0].SQL
	for _, want := range []string{"CREATE TABLE wb_meeting", "CREATE TABLE wb_element", "wb_element_page_seq", "wb_meeting_ended_at", "PRIMARY KEY (meeting_id, element_id)"} {
		if !strings.Contains(sql, want) {
			t.Errorf("migration 1 lacks %q", want)
		}
	}
	nodeText, err := os.ReadFile("../../../bbb-whiteboard-server/src/db/migrations.ts")
	if err != nil {
		t.Skipf("the Node migrations are not beside this module: %v", err)
	}
	m := regexp.MustCompile("(?s)version: 1,\\s*sql: `(.*?)`").FindSubmatch(nodeText)
	if m == nil {
		t.Fatalf("could not find the version 1 SQL in migrations.ts")
	}
	norm := func(s string) string { return strings.Join(strings.Fields(s), " ") }
	if norm(string(m[1])) != norm(sql) {
		t.Errorf("migration 1 differs from the Node SQL:\n got: %s\nwant: %s", norm(sql), norm(string(m[1])))
	}
	// Only one version in the Node file too (B2 adds none).
	if n := len(regexp.MustCompile(`version: \d+,`).FindAll(nodeText, -1)); n != len(store.Migrations) {
		t.Errorf("the Node file has %d migrations, this binary %d", n, len(store.Migrations))
	}
}

func equalInts(a, b []int) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
