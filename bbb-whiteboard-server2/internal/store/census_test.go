package store_test

// The B5 surface of the store: Census for /metrics and the flush families counted in the flusher
// (wb_flushed_rows_total, wb_flush_rows, wb_flush_commits, wb_flush_seconds,
// wb_persist_wait_seconds, wb_storage_errors_total).

import (
	"context"
	"math"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/store"
)

// family reads an unlabeled counter (value) or histogram (count and sum) from the registry.
func family(t *testing.T, name string) (count, sum float64) {
	t.Helper()
	got, err := metrics.Registry.Gather()
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range got {
		if f.GetName() != name {
			continue
		}
		for _, m := range f.GetMetric() {
			if len(m.GetLabel()) != 0 {
				continue
			}
			if h := m.GetHistogram(); h != nil {
				return float64(h.GetSampleCount()), h.GetSampleSum()
			}
			return m.GetCounter().GetValue(), 0
		}
	}
	t.Fatalf("%s is not registered", name)
	return 0, 0
}

func TestCensusAndFlushFamilies(t *testing.T) {
	h := newHarness(t, defaultCfg())
	st := store.Store{Flusher: h.f, Tracker: h.tr}
	if c := st.Census(); c.QueuedRows != 0 || !c.Healthy || c.OldestQueued != 0 {
		t.Fatalf("idle census %+v, want no rows, healthy, no age", c)
	}

	rowsBefore, _ := family(t, "wb_flushed_rows_total")
	commits, commitsSum := family(t, "wb_flush_commits")
	batchRows, batchRowsSum := family(t, "wb_flush_rows")
	flushes, _ := family(t, "wb_flush_seconds")
	waits, waitSum := family(t, "wb_persist_wait_seconds")

	h.write(t, "m-1", 2, "a", "b")
	h.clk.Advance(5 * time.Millisecond)
	h.write(t, "m-2", 1, "c")
	if c := st.Census(); c.QueuedRows != 3 || c.OldestQueued != 5*time.Millisecond {
		t.Errorf("census %+v, want 3 rows and the oldest queued 5 ms ago", c)
	}
	h.tick() // 20 ms later: the flush
	h.nextFlush(t)
	eventually(t, 2*time.Second, "the flush to end", func() bool { return h.f.QueuedRows() == 0 })

	if v, _ := family(t, "wb_flushed_rows_total"); v-rowsBefore != 3 {
		t.Errorf("wb_flushed_rows_total grew by %v, want 3", v-rowsBefore)
	}
	if n, s := family(t, "wb_flush_commits"); n-commits != 1 || s-commitsSum != 2 {
		t.Errorf("wb_flush_commits grew by %v observations of %v, want 1 of 2 writes", n-commits, s-commitsSum)
	}
	if n, s := family(t, "wb_flush_rows"); n-batchRows != 1 || s-batchRowsSum != 3 {
		t.Errorf("wb_flush_rows grew by %v observations of %v, want 1 of 3 rows", n-batchRows, s-batchRowsSum)
	}
	if n, _ := family(t, "wb_flush_seconds"); n-flushes != 1 {
		t.Errorf("wb_flush_seconds grew by %v, want 1", n-flushes)
	}
	// m-1 waited 25 ms (5 + 20), m-2 20 ms, on the fake clock.
	if n, s := family(t, "wb_persist_wait_seconds"); n-waits != 2 || math.Abs(s-waitSum-0.045) > 1e-9 {
		t.Errorf("wb_persist_wait_seconds grew by %v observations of %v s, want 2 of 0.045 s", n-waits, s-waitSum)
	}
	if c := st.Census(); c.QueuedRows != 0 || c.OldestQueued != 0 || !c.Healthy {
		t.Errorf("census after the flush %+v, want empty and healthy", c)
	}

	errorsBefore, _ := family(t, "wb_storage_errors_total")
	h.exec.failures.Store(1)
	h.write(t, "m-1", 3, "d")
	h.tick()
	h.nextFlush(t)
	eventually(t, 2*time.Second, "the failure to count", func() bool { return !h.f.Healthy() })
	if v, _ := family(t, "wb_storage_errors_total"); v-errorsBefore != 1 {
		t.Errorf("wb_storage_errors_total grew by %v, want 1", v-errorsBefore)
	}
	if c := st.Census(); c.Healthy || c.QueuedRows != 1 || c.OldestQueued != 20*time.Millisecond {
		t.Errorf("census during the outage %+v, want unhealthy, 1 row queued 20 ms ago", c)
	}
}

func TestMigrateSetsTheSchemaVersion(t *testing.T) {
	db := &censusMigrationDB{}
	if err := store.Migrate(t.Context(), db, store.Migrations); err != nil {
		t.Fatal(err)
	}
	if v := (store.Store{}).Census().SchemaVersion; v != 1 {
		t.Errorf("SchemaVersion %d after the migrations, want 1", v)
	}
}

type censusMigrationDB struct{ applied []int }

func (d *censusMigrationDB) EnsureTable(ctx context.Context) error      { return nil }
func (d *censusMigrationDB) Applied(ctx context.Context) ([]int, error) { return d.applied, nil }
func (d *censusMigrationDB) Apply(ctx context.Context, m store.Migration) error {
	d.applied = append(d.applied, m.Version)
	return nil
}
