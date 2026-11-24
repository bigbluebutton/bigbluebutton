// Package store is the Postgres side of the server (src/db/*.ts): the schema v1 and its shared
// schema_migrations table, the group commit (one Flusher per process), the committed seq of every
// meeting and its waiters, the page loads of residency and the loopback reads.
//
// Goroutines: the Flusher runs on its own goroutine (Run). Write, Overloaded, QueuedRows and Healthy
// are called by the meeting actors and never block. The loads and reads block on Postgres and are
// called on helper goroutines, never on an actor. Listener methods are called on the flusher
// goroutine and must not block.
package store

import (
	"context"
	"encoding/json"
	"errors"
	"time"
)

// Protocol is wb_meeting.protocol of the meetings this server creates.
const Protocol = 1

// InsertRows is the rows per INSERT statement of a flush (10 parameters each).
const InsertRows = 500

var (
	// ErrUnknownSchemaVersion: schema_migrations records a version this binary does not know (a newer
	// server ran on the database); the server refuses to start.
	ErrUnknownSchemaVersion = errors.New("store: schema_migrations has a version this server does not know")
	// ErrClosed: the flusher stopped (Run returned); a write after it is not queued.
	ErrClosed = errors.New("store: closed")
)

// Migration is one schema version.
type Migration struct {
	Version int
	SQL     string
}

// Migrations are src/db/migrations.ts MIGRATIONS, the same SQL, in version order.
var Migrations = []Migration{{Version: 1, SQL: migrationV1}}

const migrationV1 = `
      CREATE TABLE wb_meeting (
        meeting_id     varchar(100) PRIMARY KEY,
        protocol       smallint     NOT NULL,
        last_seq       bigint       NOT NULL DEFAULT 0,
        created_at     timestamptz  NOT NULL DEFAULT now(),
        ended_at       timestamptz
      );

      CREATE TABLE wb_element (
        meeting_id     varchar(100) NOT NULL REFERENCES wb_meeting ON DELETE CASCADE,
        element_id     varchar(64)  NOT NULL,
        page_id        varchar(100) NOT NULL,
        seq            bigint       NOT NULL,
        version        integer      NOT NULL,
        version_nonce  integer      NOT NULL,
        is_deleted     boolean      NOT NULL DEFAULT false,
        created_by     varchar(50)  NOT NULL,
        updated_by     varchar(50)  NOT NULL,
        element        jsonb        NOT NULL,
        updated_at     timestamptz  NOT NULL DEFAULT now(),
        PRIMARY KEY (meeting_id, element_id)
      );
      CREATE INDEX wb_element_page_seq ON wb_element (meeting_id, page_id, seq);
      CREATE INDEX wb_meeting_ended_at ON wb_meeting (ended_at) WHERE ended_at IS NOT NULL;
    `

// MigrationDB is what Migrate needs of the database (a fake in unit tests, *PG in production).
type MigrationDB interface {
	// EnsureTable is CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY,
	// applied_at timestamptz NOT NULL DEFAULT now()).
	EnsureTable(ctx context.Context) error
	// Applied lists the recorded versions.
	Applied(ctx context.Context) ([]int, error)
	// Apply runs m.SQL and records m.Version in one transaction (rolled back on any error).
	Apply(ctx context.Context, m Migration) error
}

// Row is one element row of a write: the columns of wb_element but meeting_id and updated_at.
type Row struct {
	ElementID    string
	PageID       string
	Seq          int64
	Version      int64
	VersionNonce int64
	IsDeleted    bool
	CreatedBy    string
	UpdatedBy    string
	// JSON is the element as model.AppendJSON writes it (the element column, cast to jsonb).
	JSON []byte
}

// PendingWrite is the rows of one commit (or poll result) of a meeting; Seq is the seq of its last
// row (the meeting's lastSeq after the commit).
type PendingWrite struct {
	MeetingID string
	Seq       int64
	Rows      []Row
}

// FlushRow is a row of a flush with its meeting.
type FlushRow struct {
	MeetingID string
	Row       Row
}

// MeetingSeq is one UPDATE wb_meeting SET last_seq = GREATEST(last_seq, Seq) of a flush.
type MeetingSeq struct {
	MeetingID string
	Seq       int64
}

// FlushExecutor runs one flush: in one transaction, with one pgx.Batch, the upserts of rows (the
// INSERT ... ON CONFLICT (meeting_id, element_id) DO UPDATE of store.ts, InsertRows rows per
// statement) and the last_seq updates, then COMMIT. nil only after the COMMIT succeeded; on any
// error the transaction is rolled back. A fake in unit tests, *PG in production.
type FlushExecutor interface {
	Flush(ctx context.Context, rows []FlushRow, meetings []MeetingSeq) error
}

// Listener hears the outcome of flushes. Called on the flusher goroutine; must not block (the
// meeting registry turns them into actor wake-ups).
type Listener interface {
	// Persisted: the meeting's writes up to seq are committed. Called once per meeting per
	// successful flush, after Tracker.MarkPersisted, in increasing seq for a meeting.
	Persisted(meetingID string, seq int64)
	// StorageFailed: a flush failed; the meetings with writes queued (in the failed flush or behind
	// it) that were not told yet in this outage (once per meeting per outage; an outage ends with
	// the next successful flush).
	StorageFailed(meetingIDs []string)
}

// FlusherConfig is the persistence section in durations.
type FlusherConfig struct {
	FlushInterval time.Duration // persistence.flushIntervalMs
	FlushMaxRows  int           // persistence.flushMaxRows
	RetryDelay    time.Duration // persistence.retryDelayMs
	MaxQueuedRows int           // persistence.maxQueuedRows
}

// PageElements is one page of the loopback route: the live elements in seq order.
type PageElements struct {
	PageID string
	// Elements are the element column of each row, as Postgres returns the jsonb text.
	Elements []json.RawMessage
}

// Store is the production store of the meeting actors: the Postgres access, the flusher and the
// tracker together (meeting.Store is the interface it satisfies).
type Store struct {
	*PG
	*Flusher
	*Tracker
}
