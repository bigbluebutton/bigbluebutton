package store

// The B5 surface of the store: what /metrics reads at scrape time. The flush, pool and migration
// families (wb_flush_seconds, wb_flush_rows, wb_flush_commits, wb_flushed_rows_total,
// wb_storage_errors_total, wb_persist_wait_seconds, wb_pg_pool_acquire_seconds,
// wb_page_load_seconds) are counted where they happen in this package.

import (
	"sync/atomic"

	"bbb-whiteboard-server2/internal/metrics"
)

// schemaVersion is the highest migration Migrate left applied (0 before it ran).
var schemaVersion atomic.Int64

// Census is the write queue (rows, the age of the oldest), the health of the last flush, the pool's
// connections by state (idle, acquired, constructing) and the highest schema migration applied.
func (s Store) Census() metrics.StoreCensus {
	c := metrics.StoreCensus{Healthy: true, SchemaVersion: int(schemaVersion.Load())}
	if s.Flusher != nil {
		c.QueuedRows, c.Healthy, c.OldestQueued = s.Flusher.census()
	}
	if s.PG != nil {
		c.PoolConns = s.PG.poolConns()
	}
	return c
}
