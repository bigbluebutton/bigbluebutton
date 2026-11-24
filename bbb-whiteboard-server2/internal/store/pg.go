package store

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/model"
)

// connectTimeout bounds a connection attempt when the URL does not say (a Postgres that does not
// answer must fail the flush, not hold it).
const connectTimeout = 5 * time.Second

// PG is the Postgres access of the server: the loads, the loopback reads, the flush (FlushExecutor)
// and the migrations (MigrationDB). Safe for concurrent use; every method blocks on Postgres and is
// called on a helper goroutine.
//
// The flush has a pool of its own with one connection (spec B 6.3: one connection for the flusher,
// the others for reads), so reads that hold every read connection (a reconnect storm of joins, a
// slow export) never delay the acks.
type PG struct {
	pool  *pgxpool.Pool // reads, migrations, purge, ping
	flush *pgxpool.Pool // Flush only, MaxConns 1
}

var (
	_ MigrationDB   = (*PG)(nil)
	_ FlushExecutor = (*PG)(nil)
)

// Open is the pools (github.com/jackc/pgx/v5/pgxpool) of url, checked with a ping: poolSize
// connections at most in all, one of them for the flush and the rest (at least one) for reads. The
// pool types stay inside the package.
func Open(ctx context.Context, url string, poolSize int) (*PG, error) {
	readCfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, fmt.Errorf("store: %w", err)
	}
	if readCfg.ConnConfig.ConnectTimeout == 0 {
		readCfg.ConnConfig.ConnectTimeout = connectTimeout
	}
	flushCfg := readCfg.Copy()
	if poolSize > 0 {
		readCfg.MaxConns = int32(max(poolSize-1, 1))
	}
	flushCfg.MaxConns = 1
	flushCfg.MinConns = 0
	// The flush's INSERT text differs for every chunk size (1 to InsertRows rows); prepared and cached
	// per text it would cost a round trip per new size and fill the statement cache. Unnamed
	// statements with untyped text parameters, as node-postgres sends them.
	flushCfg.ConnConfig.DefaultQueryExecMode = pgx.QueryExecModeExec
	read, err := pgxpool.NewWithConfig(ctx, readCfg)
	if err != nil {
		return nil, fmt.Errorf("store: %w", err)
	}
	flush, err := pgxpool.NewWithConfig(ctx, flushCfg)
	if err != nil {
		read.Close()
		return nil, fmt.Errorf("store: %w", err)
	}
	p := &PG{pool: read, flush: flush}
	if err := read.Ping(ctx); err != nil {
		p.Close()
		return nil, fmt.Errorf("store: ping: %w", err)
	}
	return p, nil
}

// acquire is pool.Acquire timed into wb_pg_pool_acquire_seconds (the flush and the page loads, the
// paths an ack or a subscribe answer waits on).
func (p *PG) acquire(ctx context.Context, pool *pgxpool.Pool) (*pgxpool.Conn, error) {
	started := time.Now()
	conn, err := pool.Acquire(ctx)
	metrics.PgPoolAcquireSeconds.Observe(time.Since(started).Seconds())
	return conn, err
}

// poolConns is the connections of both pools by state.
func (p *PG) poolConns() map[string]int {
	c := map[string]int{}
	for _, pool := range []*pgxpool.Pool{p.pool, p.flush} {
		if pool == nil {
			continue
		}
		st := pool.Stat()
		c["idle"] += int(st.IdleConns())
		c["acquired"] += int(st.AcquiredConns())
		c["constructing"] += int(st.ConstructingConns())
	}
	return c
}

// Close closes the pools.
func (p *PG) Close() {
	p.pool.Close()
	p.flush.Close()
}

// EnsureTable implements MigrationDB.
func (p *PG) EnsureTable(ctx context.Context) error {
	_, err := p.pool.Exec(ctx, `CREATE TABLE IF NOT EXISTS schema_migrations (
    version integer PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`)
	return err
}

// Applied implements MigrationDB.
func (p *PG) Applied(ctx context.Context) ([]int, error) {
	rows, err := p.pool.Query(ctx, "SELECT version FROM schema_migrations")
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[int])
}

// Apply implements MigrationDB.
func (p *PG) Apply(ctx context.Context, m Migration) error {
	return pgx.BeginFunc(ctx, p.pool, func(tx pgx.Tx) error {
		// The simple protocol runs the several statements of one migration in one call.
		if _, err := tx.Exec(ctx, m.SQL, pgx.QueryExecModeSimpleProtocol); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, "INSERT INTO schema_migrations (version) VALUES ($1)", m.Version)
		return err
	})
}

const upsertHead = `INSERT INTO wb_element (meeting_id, element_id, page_id, seq, version, version_nonce, is_deleted,
             created_by, updated_by, element, updated_at)
           VALUES `

const upsertTail = `
           ON CONFLICT (meeting_id, element_id) DO UPDATE SET
             page_id = EXCLUDED.page_id, seq = EXCLUDED.seq, version = EXCLUDED.version,
             version_nonce = EXCLUDED.version_nonce, is_deleted = EXCLUDED.is_deleted,
             updated_by = EXCLUDED.updated_by, element = EXCLUDED.element, updated_at = now()`

// upsertSQL is the INSERT of store.ts flush for n rows.
func upsertSQL(n int) string {
	var b strings.Builder
	b.WriteString(upsertHead)
	for i := 0; i < n; i++ {
		if i > 0 {
			b.WriteString(", ")
		}
		p := i * 10
		b.WriteString("(")
		for j := 1; j <= 10; j++ {
			if j > 1 {
				b.WriteString(", ")
			}
			b.WriteByte('$')
			b.WriteString(strconv.Itoa(p + j))
			if j == 10 {
				b.WriteString("::jsonb")
			}
		}
		b.WriteString(", now())")
	}
	b.WriteString(upsertTail)
	return b.String()
}

// Flush implements FlushExecutor.
func (p *PG) Flush(ctx context.Context, rows []FlushRow, meetings []MeetingSeq) error {
	if len(rows) == 0 && len(meetings) == 0 {
		return nil
	}
	batch := &pgx.Batch{}
	for i := 0; i < len(rows); i += InsertRows {
		chunk := rows[i:min(i+InsertRows, len(rows))]
		args := make([]any, 0, len(chunk)*10)
		for _, r := range chunk {
			args = append(args, r.MeetingID, r.Row.ElementID, r.Row.PageID, r.Row.Seq, r.Row.Version, r.Row.VersionNonce,
				r.Row.IsDeleted, r.Row.CreatedBy, r.Row.UpdatedBy, string(r.Row.JSON))
		}
		batch.Queue(upsertSQL(len(chunk)), args...)
	}
	for _, m := range meetings {
		batch.Queue("UPDATE wb_meeting SET last_seq = GREATEST(last_seq, $2) WHERE meeting_id = $1", m.MeetingID, m.Seq)
	}
	conn, err := p.acquire(ctx, p.flush)
	if err != nil {
		return err
	}
	defer conn.Release()
	tx, err := conn.Begin(ctx)
	if err != nil {
		return err
	}
	// Rollback after a successful Commit is a no-op.
	defer func() { _ = tx.Rollback(context.WithoutCancel(ctx)) }()
	if err := tx.SendBatch(ctx, batch).Close(); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// EnsureMeeting is ensureMeeting: INSERT wb_meeting (meeting_id, protocol) ON CONFLICT DO UPDATE SET
// ended_at = NULL.
func (p *PG) EnsureMeeting(ctx context.Context, meetingID string) error {
	_, err := p.pool.Exec(ctx, `INSERT INTO wb_meeting (meeting_id, protocol) VALUES ($1, $2)
       ON CONFLICT (meeting_id) DO UPDATE SET ended_at = NULL`, meetingID, Protocol)
	return err
}

// lastSeq is wb_meeting.last_seq, 0 when the meeting has no row.
func (p *PG) lastSeq(ctx context.Context, meetingID string) (int64, error) {
	var seq int64
	err := p.pool.QueryRow(ctx, "SELECT last_seq FROM wb_meeting WHERE meeting_id = $1", meetingID).Scan(&seq)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, nil
	}
	return seq, err
}

// decodeElement reads the jsonb text as client JSON (numbers as json.Number).
func decodeElement(raw []byte) (model.Element, error) {
	d := json.NewDecoder(bytes.NewReader(raw))
	d.UseNumber()
	var el model.Element
	if err := d.Decode(&el); err != nil {
		return nil, err
	}
	return el, nil
}

const rowColumns = "SELECT element_id, page_id, seq, created_by, updated_by, element FROM wb_element "

// storedRows scans rows of rowColumns; page, when not empty, is the interned page id of every row.
// Each row holds its element's text (Stored.Encoded), built here on the loading goroutine rather than
// on the meeting's.
func storedRows(rows pgx.Rows, page string) ([]model.Stored, error) {
	defer rows.Close()
	out := []model.Stored{}
	for rows.Next() {
		var id, pageID, createdBy, updatedBy string
		var seq int64
		var raw []byte
		if err := rows.Scan(&id, &pageID, &seq, &createdBy, &updatedBy, &raw); err != nil {
			return nil, err
		}
		el, err := decodeElement(raw)
		if err != nil {
			return nil, fmt.Errorf("store: element %s: %w", id, err)
		}
		if page != "" {
			pageID = page
		}
		out = append(out, model.Stored{Element: el, PageID: pageID, Seq: seq, CreatedBy: createdBy, UpdatedBy: updatedBy}.Encoded())
	}
	return out, rows.Err()
}

// LoadMeeting is loadMeeting (memory.enabled false): every row in seq order and last_seq (0 when the
// meeting has no wb_meeting row).
func (p *PG) LoadMeeting(ctx context.Context, meetingID string) (rows []model.Stored, lastSeq int64, err error) {
	lastSeq, err = p.lastSeq(ctx, meetingID)
	if err != nil {
		return nil, 0, err
	}
	q, err := p.pool.Query(ctx, rowColumns+"WHERE meeting_id = $1 ORDER BY seq", meetingID)
	if err != nil {
		return nil, 0, err
	}
	rows, err = storedRows(q, "")
	if err != nil {
		return nil, 0, err
	}
	return rows, lastSeq, nil
}

// LoadShell is loadShell: last_seq and element_id -> page_id of every row (page ids interned).
func (p *PG) LoadShell(ctx context.Context, meetingID string) (model.Shell, error) {
	lastSeq, err := p.lastSeq(ctx, meetingID)
	if err != nil {
		return model.Shell{}, err
	}
	rows, err := p.pool.Query(ctx, "SELECT element_id, page_id FROM wb_element WHERE meeting_id = $1", meetingID)
	if err != nil {
		return model.Shell{}, err
	}
	defer rows.Close()
	pages := map[string]string{}
	directory := map[string]string{}
	for rows.Next() {
		var id, page string
		if err := rows.Scan(&id, &page); err != nil {
			return model.Shell{}, err
		}
		interned, ok := pages[page]
		if !ok {
			interned = page
			pages[page] = page
		}
		directory[id] = interned
	}
	if err := rows.Err(); err != nil {
		return model.Shell{}, err
	}
	return model.Shell{LastSeq: lastSeq, Directory: directory}, nil
}

// LoadPage is loadPage: the page's rows that are live or whose updated_at is within horizon of now(),
// in seq order, and the max seq of the tombstones it skipped (0: none). Elements are decoded with
// UseNumber, as client JSON.
func (p *PG) LoadPage(ctx context.Context, meetingID, pageID string, horizon time.Duration) (model.PageLoad, error) {
	started := time.Now()
	conn, err := p.acquire(ctx, p.pool)
	if err != nil {
		return model.PageLoad{}, err
	}
	defer conn.Release()
	secs := max(0, horizon.Seconds())
	q, err := conn.Query(ctx, rowColumns+`WHERE meeting_id = $1 AND page_id = $2
         AND (NOT is_deleted OR updated_at >= now() - make_interval(secs => $3))
       ORDER BY seq`, meetingID, pageID, secs)
	if err != nil {
		return model.PageLoad{}, err
	}
	rows, err := storedRows(q, pageID)
	if err != nil {
		return model.PageLoad{}, err
	}
	var skipped *int64
	if err := conn.QueryRow(ctx, `SELECT max(seq) AS max FROM wb_element WHERE meeting_id = $1 AND page_id = $2
         AND is_deleted AND updated_at < now() - make_interval(secs => $3)`, meetingID, pageID, secs).Scan(&skipped); err != nil {
		return model.PageLoad{}, err
	}
	load := model.PageLoad{Rows: rows}
	if skipped != nil {
		load.CompactedBelowSeq = *skipped
	}
	metrics.PageLoadSeconds.Observe(time.Since(started).Seconds())
	return load, nil
}

// LoadElements is loadElements: the rows of ids, whatever their page (none for no ids, no query).
func (p *PG) LoadElements(ctx context.Context, meetingID string, ids []string) ([]model.Stored, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	q, err := p.pool.Query(ctx, rowColumns+"WHERE meeting_id = $1 AND element_id = ANY($2::text[])", meetingID, ids)
	if err != nil {
		return nil, err
	}
	return storedRows(q, "")
}

// MarkEnded is markEnded: ended_at = now() where it is NULL.
func (p *PG) MarkEnded(ctx context.Context, meetingID string) error {
	_, err := p.pool.Exec(ctx, "UPDATE wb_meeting SET ended_at = now() WHERE meeting_id = $1 AND ended_at IS NULL", meetingID)
	return err
}

// PurgeEnded is purgeEnded: deletes the meetings ended more than after ago; returns how many.
// (store.ts gives minutes to make_interval; a duration is given in seconds, the same interval.)
func (p *PG) PurgeEnded(ctx context.Context, after time.Duration) (int64, error) {
	tag, err := p.pool.Exec(ctx, `DELETE FROM wb_meeting WHERE ended_at IS NOT NULL AND ended_at < now() - make_interval(secs => $1)`,
		max(0, after.Seconds()))
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

// PageElements is pageElements: SELECT element ... AND NOT is_deleted ORDER BY seq.
func (p *PG) PageElements(ctx context.Context, meetingID, pageID string) ([]json.RawMessage, error) {
	rows, err := p.pool.Query(ctx, `SELECT element FROM wb_element WHERE meeting_id = $1 AND page_id = $2 AND NOT is_deleted ORDER BY seq`,
		meetingID, pageID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []json.RawMessage{}
	for rows.Next() {
		var raw []byte
		if err := rows.Scan(&raw); err != nil {
			return nil, err
		}
		out = append(out, json.RawMessage(raw))
	}
	return out, rows.Err()
}

// MeetingElements is meetingElements: the live elements of every page, ORDER BY page_id, seq; pages
// in that order (the key order of the Node answer).
func (p *PG) MeetingElements(ctx context.Context, meetingID string) ([]PageElements, error) {
	rows, err := p.pool.Query(ctx, `SELECT page_id, element FROM wb_element WHERE meeting_id = $1 AND NOT is_deleted ORDER BY page_id, seq`,
		meetingID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PageElements{}
	for rows.Next() {
		var page string
		var raw []byte
		if err := rows.Scan(&page, &raw); err != nil {
			return nil, err
		}
		if n := len(out); n == 0 || out[n-1].PageID != page {
			out = append(out, PageElements{PageID: page})
		}
		last := &out[len(out)-1]
		last.Elements = append(last.Elements, json.RawMessage(raw))
	}
	return out, rows.Err()
}

// Ping is SELECT 1 (true when it answered).
func (p *PG) Ping(ctx context.Context) bool {
	var one int
	return p.pool.QueryRow(ctx, "SELECT 1").Scan(&one) == nil
}
